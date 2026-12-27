// End-to-end tests against a real server process: node --test
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import WebSocket from 'ws'
import { createObject, updateObject, listObjects } from '../shared/model.js'

const PORT = 3900 + Math.floor(Math.random() * 90)
const BASE = `http://localhost:${PORT}`
let server, dir, s

const env = () => ({ ...process.env, PORT: String(PORT), DATA_DIR: dir, EVAL_HOOKS: '1', LLM_MOCK: '1' })
async function start() {
  server = spawn('node', ['server/index.js'], { env: env(), stdio: 'ignore' })
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return } catch {}
    await sleep(200)
  }
  throw new Error('server did not start')
}
const stop = () => new Promise((r) => { server.once('exit', r); server.kill('SIGTERM') })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const call = async (method, url, token, body) => {
  const res = await fetch(`${BASE}/api${url}`, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}
function client(token, doc = new Y.Doc()) {
  const p = new WebsocketProvider(`ws://localhost:${PORT}/sync`, s.board_id, doc, { params: { token }, WebSocketPolyfill: WebSocket, disableBc: true })
  return { doc, p, synced: () => new Promise((r) => (p.synced ? r() : p.once('sync', r))) }
}
const objects = async () => (await call('GET', `/boards/${s.board_id}/objects`, s.viewer_token)).body.objects

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'mirro-'))
  await start()
  s = (await call('POST', '/eval/session')).body
})
after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }) })

test('roles are enforced over REST', async () => {
  const url = `/boards/${s.board_id}/objects`
  for (const t of [s.viewer_token, s.commenter_token]) assert.equal((await call('POST', url, t, { type: 'rect' })).status, 403)
  assert.equal((await call('GET', url)).status, 401)
  assert.equal((await call('POST', url, s.editor_token, { type: 'rect', x: 1, y: 2 })).status, 200)
  const other = (await call('POST', '/eval/session')).body
  assert.equal((await call('GET', url, other.owner_token)).status, 404)
})

test('viewer edits over websocket are ignored', async () => {
  const v = client(s.viewer_token)
  await v.synced()
  createObject(v.doc, { type: 'sticky', text: 'sneaky' })
  await sleep(300)
  assert.ok(!(await objects()).some((o) => o.text === 'sneaky'))
  v.p.destroy()
})

test('12 editors at once: no lost edits', async () => {
  const before = (await objects()).length
  const clients = Array.from({ length: 12 }, () => client(s.editor_token))
  await Promise.all(clients.map((c) => c.synced()))
  await Promise.all(clients.flatMap((c, i) => [
    (async () => { for (let j = 0; j < 20; j++) { createObject(c.doc, { type: 'sticky', text: `${i}-${j}` }); await sleep(5) } })(),
    call('POST', `/boards/${s.board_id}/objects`, s.owner_token, { type: 'rect', text: `api-${i}` }),
  ]))
  await sleep(800)
  assert.equal((await objects()).length, before + 12 * 20 + 12)
  for (const c of clients) assert.equal(listObjects(c.doc).length, before + 252)
  clients.forEach((c) => c.p.destroy())
})

test('offline edits merge with edits made meanwhile', async () => {
  const id = (await call('POST', `/boards/${s.board_id}/objects`, s.editor_token, { type: 'sticky', text: 'hello', x: 0, y: 0 })).body.id
  const c = client(s.editor_token)
  await c.synced()
  c.p.disconnect()
  updateObject(c.doc, id, { text: 'hello offline' })
  await call('PATCH', `/boards/${s.board_id}/objects/${id}`, s.owner_token, { x: 500 })
  c.p.connect()
  await sleep(1500)
  const o = (await objects()).find((o) => o.id === id)
  assert.deepEqual([o.text, o.x], ['hello offline', 500])
  c.p.destroy()
})

test('data survives a restart, and versions restore', async () => {
  const count = (await objects()).length
  await stop()
  await start()
  assert.equal((await objects()).length, count)
  await call('POST', `/boards/${s.board_id}/versions`, s.editor_token, { label: 'keep' })
  const { versions } = (await call('GET', `/boards/${s.board_id}/versions`, s.viewer_token)).body
  await call('POST', `/boards/${s.board_id}/objects`, s.editor_token, { type: 'text', text: 'later' })
  await call('POST', `/boards/${s.board_id}/versions/${versions[0].id}/restore`, s.editor_token)
  assert.equal((await objects()).length, count)
})

async function job(kind, extra = {}) {
  const { id } = (await call('POST', `/boards/${s.board_id}/ai`, s.editor_token, { kind, ...extra })).body
  for (let i = 0; i < 50; i++) {
    await sleep(300)
    const j = (await call('GET', `/boards/${s.board_id}/ai`, s.editor_token)).body.jobs.find((j) => j.id === id)
    if (['done', 'failed'].includes(j.status)) return j
  }
}

test('AI edit lands on the board and can be undone without losing later edits', async () => {
  const before = await objects()
  const j = await job('cluster')
  assert.equal(j.status, 'done', j.message)
  const after = await objects()
  assert.equal(after.length, before.length + 2)
  const moved = after.find((o) => o.type === 'sticky' && o.text)
  await call('PATCH', `/boards/${s.board_id}/objects/${moved.id}`, s.editor_token, { text: 'human edit' })
  assert.equal((await call('POST', `/boards/${s.board_id}/ai/${j.id}/undo`, s.owner_token)).status, 200)
  const undone = await objects()
  assert.equal(undone.length, before.length)
  assert.equal(undone.find((o) => o.id === moved.id).text, 'human edit')
  assert.equal((await job('diagram', { prompt: 'url shortener' })).status, 'done')
  assert.equal((await job('summary')).status, 'done')
})

test('AI results do not cover existing objects', async () => {
  const before = await objects()
  assert.equal((await job('diagram', { prompt: 'url shortener', at: { x: 0, y: 0 } })).status, 'done')
  const old = new Set(before.map((o) => o.id))
  const added = (await objects()).filter((o) => !old.has(o.id) && o.type !== 'connector')
  for (const a of added)
    for (const b of before.filter((o) => o.type !== 'connector'))
      assert.ok(a.x >= b.x + b.w || a.x + a.w <= b.x || a.y >= b.y + b.h || a.y + a.h <= b.y)
})

test('mentions create notifications', async () => {
  const me = (await call('GET', '/me', s.editor_token)).body
  assert.equal((await call('POST', `/boards/${s.board_id}/comments`, s.viewer_token, { body: 'x' })).status, 403)
  await call('POST', `/boards/${s.board_id}/comments`, s.commenter_token, { body: `@${me.name} please check` })
  assert.equal((await call('GET', '/notifications', s.editor_token)).body.notifications.length, 1)
})