// Two servers sharing Postgres and Redis must show each other's edits.
// Usage: A=http://localhost:3001 B=http://localhost:3002 node test/two-instances.mjs
import assert from 'node:assert/strict'
const { A, B } = process.env
const req = async (base, method, url, token, body) => (await fetch(`${base}/api${url}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })).json()
const s = await req(A, 'POST', '/eval/session')
const url = `/boards/${s.board_id}/objects`
await req(A, 'GET', url, s.owner_token)
await req(B, 'GET', url, s.owner_token)
await req(A, 'POST', url, s.owner_token, { type: 'rect', text: 'from A' })
await req(B, 'POST', url, s.owner_token, { type: 'rect', text: 'from B' })
await new Promise((r) => setTimeout(r, 500))
for (const base of [A, B]) assert.equal((await req(base, 'GET', url, s.owner_token)).objects.length, 2)
console.log('two instances in sync')
