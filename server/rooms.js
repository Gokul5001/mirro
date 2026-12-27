// A "room" is the server's live copy of one board document.
//
// Storage:  board_updates  append-only log of small Yjs updates (batched every 50 ms)
//           board_state    one compacted snapshot per board
//           load = snapshot + remaining updates; compaction folds the log into the snapshot
import * as Y from 'yjs'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import Redis from 'ioredis'
import { randomUUID } from 'node:crypto'
import { config } from './config.js'
import { query, one, tx } from './db.js'
import { listObjects } from '../shared/model.js'

export const MSG_SYNC = 0
export const MSG_AWARENESS = 1
const COMPACT_AFTER = 200
const AUTO_VERSION_MS = 5 * 60_000
const rooms = new Map() // boardId -> Promise<Room>
const INSTANCE = randomUUID()
let onPeerKick = () => {}
export const onKick = (fn) => (onPeerKick = fn)
export const publishKick = (boardId, userId) => publish(boardId, 'kick', Buffer.from(userId))

// Optional Redis pub/sub so several sync instances share the same boards.
let pub, sub
export async function initRedis() {
  if (!config.redisUrl) return
  pub = new Redis(config.redisUrl)
  sub = new Redis(config.redisUrl)
  await sub.psubscribe('board:*')
  sub.on('pmessageBuffer', async (_p, channel, raw) => {
    const boardId = channel.toString().slice(6)
    const room = await rooms.get(boardId)
    if (!room) return
    const dec = decoding.createDecoder(raw)
    if (decoding.readVarString(dec) === INSTANCE) return
    const kind = decoding.readVarString(dec)
    const data = decoding.readVarUint8Array(dec)
    if (kind === 'kick') onPeerKick(boardId, Buffer.from(data).toString())
    if (kind === 'update') Y.applyUpdate(room.doc, data, 'redis')
    if (kind === 'awareness') awarenessProtocol.applyAwarenessUpdate(room.awareness, data, 'redis')
    // a peer just loaded this board: send what it may be missing
    if (kind === 'hello') publish(room.id, 'update', Y.encodeStateAsUpdate(room.doc, data))
  })
}
function publish(boardId, kind, data) {
  if (!pub) return
  const enc = encoding.createEncoder()
  encoding.writeVarString(enc, INSTANCE)
  encoding.writeVarString(enc, kind)
  encoding.writeVarUint8Array(enc, data)
  pub.publish(`board:${boardId}`, Buffer.from(encoding.toUint8Array(enc)))
}

export function send(ws, encoder) {
  if (ws.readyState === 1) ws.send(encoding.toUint8Array(encoder))
}

class Room {
  constructor(id) {
    this.id = id
    this.doc = new Y.Doc()
    this.awareness = new awarenessProtocol.Awareness(this.doc)
    this.awareness.setLocalState(null)
    this.conns = new Map() // ws -> Set of awareness client ids
    this.pending = []
    this.writing = Promise.resolve()
    this.logSize = 0
    this.lastVersion = Date.now()
  }

  async load() {
    const snap = await one('select snapshot from board_state where board_id=$1', [this.id])
    if (snap) Y.applyUpdate(this.doc, snap.snapshot, 'db')
    const updates = await query('select data from board_updates where board_id=$1 order by id', [this.id])
    this.doc.transact(() => updates.forEach((u) => Y.applyUpdate(this.doc, u.data)), 'db')
    this.logSize = updates.length

    this.doc.on('update', (update, origin) => {
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, MSG_SYNC)
      syncProtocol.writeUpdate(enc, update)
      for (const ws of this.conns.keys()) if (ws !== origin) send(ws, enc)
      if (origin === 'redis') return // the instance that received it persists it
      publish(this.id, 'update', update)
      this.pending.push(update)
      this.timer ||= setTimeout(() => this.flush(), 50)
    })
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const owned = this.conns.get(origin)
      if (owned) {
        added.forEach((c) => owned.add(c))
        removed.forEach((c) => owned.delete(c))
      }
      const data = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed])
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, MSG_AWARENESS)
      encoding.writeVarUint8Array(enc, data)
      for (const ws of this.conns.keys()) send(ws, enc)
      if (origin !== 'redis') publish(this.id, 'awareness', data)
    })
    publish(this.id, 'hello', Y.encodeStateVector(this.doc))
    return this
  }

  flush() {
    clearTimeout(this.timer)
    this.timer = null
    if (!this.pending.length) return this.writing
    const batch = this.pending.splice(0)
    this.writing = this.writing.then(async () => {
      try {
        await query('insert into board_updates (board_id,data) values ($1,$2)', [this.id, Buffer.from(Y.mergeUpdates(batch))])
        if (++this.logSize >= COMPACT_AFTER) await this.compact()
        if (Date.now() - this.lastVersion > AUTO_VERSION_MS) await this.saveVersion('Auto save')
      } catch (e) {
        console.error('persist failed, will retry', this.id, e.message)
        this.pending.unshift(...batch)
        this.timer ||= setTimeout(() => this.flush(), 2000)
      }
    })
    return this.writing
  }

  // Fold the update log into the snapshot. Reads from the database (not memory), so it is
  // also safe when another instance has appended updates we have not seen yet.
  async compact() {
    await tx(async (q) => {
      await q('select pg_advisory_xact_lock(hashtext($1))', [this.id])
      const snap = (await q('select snapshot from board_state where board_id=$1', [this.id]))[0]
      const rows = await q('select id,data from board_updates where board_id=$1 order by id', [this.id])
      if (!rows.length) return
      const tmp = new Y.Doc()
      if (snap) Y.applyUpdate(tmp, snap.snapshot)
      tmp.transact(() => rows.forEach((r) => Y.applyUpdate(tmp, r.data)))
      await q(
        `insert into board_state (board_id,snapshot) values ($1,$2)
         on conflict (board_id) do update set snapshot=excluded.snapshot, updated_at=now()`,
        [this.id, Buffer.from(Y.encodeStateAsUpdate(tmp))],
      )
      // delete exactly the rows we folded in
      await q('delete from board_updates where id = any($1::bigint[])', [rows.map((r) => r.id)])
      tmp.destroy()
    })
    this.logSize = 0
  }

  async saveVersion(label) {
    this.lastVersion = Date.now()
    await query('insert into versions (board_id,state,label) values ($1,$2,$3)', [this.id, Buffer.from(Y.encodeStateAsUpdate(this.doc)), label])
  }

  objects() {
    return listObjects(this.doc)
  }
}

export function getRoom(boardId) {
  let p = rooms.get(boardId)
  if (!p) {
    p = new Room(boardId).load()
    rooms.set(boardId, p)
    p.catch(() => rooms.delete(boardId))
  }
  return p
}

export async function flushAll() {
  for (const p of rooms.values()) await (await p).flush()
}