// Every server-side change to a board goes through these functions, so REST calls,
// restores and AI results all use the same CRDT document as the browsers.
// If the sync service runs separately (SYNC_URL), calls are forwarded to it over HTTP.
import * as Y from 'yjs'
import { createHmac } from 'node:crypto'
import { config } from './config.js'
import { one } from './db.js'
import { getRoom, publishKick } from './rooms.js'
import { disconnectUser } from './sync.js'
import { createObject, updateObject, deleteObjects, replaceAll, applyOps, revertOps, listObjects, objectsOf } from '../shared/model.js'

export const internalKey = createHmac('sha256', config.jwtSecret).update('internal').digest('hex')

export const local = {
  async list(boardId) {
    return (await getRoom(boardId)).objects()
  },
  async create(boardId, data) {
    const room = await getRoom(boardId)
    const id = createObject(room.doc, { ...data, id: undefined, z: undefined }, 'api')
    await room.flush()
    return id
  },
  async update(boardId, id, fields) {
    const room = await getRoom(boardId)
    const ok = updateObject(room.doc, id, fields, 'api')
    await room.flush()
    return ok
  },
  async remove(boardId, id) {
    const room = await getRoom(boardId)
    if (!objectsOf(room.doc).has(id)) return false
    deleteObjects(room.doc, [id], 'api')
    await room.flush()
    return true
  },
  async saveVersion(boardId, label) {
    await (await getRoom(boardId)).saveVersion(label)
  },
  async restore(boardId, versionId) {
    const v = await one('select state from versions where id=$1 and board_id=$2', [versionId, boardId])
    if (!v) return false
    const room = await getRoom(boardId)
    await room.saveVersion('Before restore')
    const old = new Y.Doc()
    Y.applyUpdate(old, v.state)
    replaceAll(room.doc, listObjects(old), 'restore')
    await room.flush()
    return true
  },
  async apply(boardId, ops) {
    const room = await getRoom(boardId)
    await room.saveVersion('Before AI edit')
    const changes = applyOps(room.doc, ops, 'ai')
    await room.flush()
    return changes
  },
  async revert(boardId, changes) {
    const room = await getRoom(boardId)
    revertOps(room.doc, changes, 'ai-revert')
    await room.flush()
    return true
  },
  async kick(boardId, userId) {
    disconnectUser(boardId, userId)
    publishKick(boardId, userId)
    return true
  },
}

const remote = Object.fromEntries(
  Object.keys(local).map((name) => [
    name,
    async (...args) => {
      const res = await fetch(`${config.syncUrl}/internal/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-key': internalKey },
        body: JSON.stringify(args),
      })
      if (!res.ok) throw new Error(`sync service: ${res.status}`)
      return (await res.json()).result
    },
  ]),
)

export const boards = config.services.includes('sync') ? local : remote