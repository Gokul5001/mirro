import express from 'express'
import { randomUUID, randomBytes } from 'node:crypto'
import { config } from './config.js'
import { query, one } from './db.js'
import { createUser, checkPassword, sign, userFromToken, boardRole, RANK, hashPassword } from './auth.js'
import { boards } from './boardService.js'
import { TYPES } from '../shared/model.js'

const fail = (status, message) => Object.assign(new Error(message), { status })
const str = (v, name, max = 200) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw fail(400, `invalid ${name}`)
  return v.trim()
}

// Express 4/5 safe async wrapper
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((out) => out !== undefined && res.json(out)).catch(next)

const authed = h2(async (req) => {
  req.user = await userFromToken((req.headers.authorization || '').replace(/^Bearer /, ''))
  if (!req.user) throw fail(401, 'not signed in')
})
// Server-side permission check used by every board route.
const need = (min) =>
  h2(async (req) => {
    req.role = await boardRole(req.user.id, req.params.boardId)
    if (!req.role) throw fail(404, 'board not found')
    if (RANK[req.role] < RANK[min]) throw fail(403, `${min} role required`)
  })
function h2(fn) {
  return (req, _res, next) => fn(req).then(() => next(), next)
}

async function createBoard(workspaceId, name) {
  const id = randomUUID()
  await query('insert into boards (id,workspace_id,name) values ($1,$2,$3)', [id, workspaceId, name])
  return id
}
async function createWorkspace(userId, name) {
  const id = randomUUID()
  await query('insert into workspaces (id,name) values ($1,$2)', [id, name])
  await query('insert into workspace_members values ($1,$2,$3)', [id, userId, 'owner'])
  return id
}

export function buildApi(app) {
  const r = express.Router()
  r.use(express.json({ limit: '1mb' }))

  if (config.evalHooks) {
    r.post('/eval/session', h(async () => {
      const users = {}
      for (const role of ['owner', 'editor', 'commenter', 'viewer']) {
        const tag = randomBytes(5).toString('hex')
        users[role] = await createUser(`${role}-${tag}@eval.test`, `${role}-${tag.slice(0, 4)}`, randomBytes(16).toString('hex'))
      }
      const ws = await createWorkspace(users.owner.id, 'Eval workspace')
      const boardId = await createBoard(ws, 'Eval board')
      for (const role of ['editor', 'commenter', 'viewer'])
        await query('insert into board_members values ($1,$2,$3)', [boardId, users[role].id, role])
      return { board_id: boardId, owner_token: sign(users.owner.id), editor_token: sign(users.editor.id), commenter_token: sign(users.commenter.id), viewer_token: sign(users.viewer.id) }
    }))
  }

  r.post('/auth/register', h(async (req) => {
    const email = str(req.body.email, 'email').toLowerCase()
    const name = str(req.body.name, 'name', 40)
    const password = str(req.body.password, 'password')
    if (password.length < 8) throw fail(400, 'password must be at least 8 characters')
    if (await one('select 1 from users where email=$1', [email])) throw fail(409, 'email already registered')
    const user = await createUser(email, name, password)
    const ws = await createWorkspace(user.id, `${name}'s workspace`)
    await createBoard(ws, 'My first board')
    return { token: sign(user.id), user }
  }))

  const dummyHash = hashPassword('dummy')
  r.post('/auth/login', h(async (req) => {
    const u = await one('select * from users where email=$1', [str(req.body.email, 'email').toLowerCase()])
    const ok = await checkPassword(str(req.body.password, 'password'), u ? u.password : await dummyHash)
    if (!u || !ok) throw fail(401, 'wrong email or password')
    return { token: sign(u.id), user: { id: u.id, email: u.email, name: u.name } }
  }))

  r.get('/config', h(async () => ({ syncUrl: config.publicSyncUrl })))
  r.use(authed)
  r.get('/me', h(async (req) => req.user))

  r.get('/workspaces', h(async (req) => {
    const spaces = await query(
      'select w.id,w.name,m.role from workspaces w join workspace_members m on m.workspace_id=w.id where m.user_id=$1 order by w.name', [req.user.id])
    for (const w of spaces) w.boards = await query('select id,name from boards where workspace_id=$1 order by created_at', [w.id])
    const shared = await query(
      'select b.id,b.name,m.role from boards b join board_members m on m.board_id=b.id where m.user_id=$1 order by b.name', [req.user.id])
    return { workspaces: spaces, shared }
  }))
  r.post('/workspaces', h(async (req) => ({ id: await createWorkspace(req.user.id, str(req.body.name, 'name', 80)) })))
  r.post('/workspaces/:wsId/boards', h(async (req) => {
    const m = await one('select role from workspace_members where workspace_id=$1 and user_id=$2', [req.params.wsId, req.user.id])
    if (!m || RANK[m.role] < RANK.editor) throw fail(403, 'editor role required')
    return { id: await createBoard(req.params.wsId, str(req.body.name, 'name', 80)) }
  }))
  r.post('/workspaces/:wsId/members', h(async (req) => {
    const m = await one('select role from workspace_members where workspace_id=$1 and user_id=$2', [req.params.wsId, req.user.id])
    if (m?.role !== 'owner') throw fail(403, 'owner role required')
    const role = req.body.role
    if (!['editor', 'commenter', 'viewer'].includes(role)) throw fail(400, 'invalid role')
    const u = await one('select id from users where email=$1', [str(req.body.email, 'email').toLowerCase()])
    if (!u) throw fail(404, 'no account with that email')
    if (u.id === req.user.id) throw fail(400, 'you are the owner')
    await query('insert into workspace_members values ($1,$2,$3) on conflict (workspace_id,user_id) do update set role=$3', [req.params.wsId, u.id, role])
    for (const b of await query('select id from boards where workspace_id=$1', [req.params.wsId])) await boards.kick(b.id, u.id)
    return { ok: true }
  }))

  r.post('/share/:token', h(async (req) => {
    const link = await one('select * from share_links where token=$1', [req.params.token])
    if (!link) throw fail(404, 'link is not valid')
    const current = await boardRole(req.user.id, link.board_id)
    if (!current || RANK[link.role] > RANK[current])
      await query('insert into board_members values ($1,$2,$3) on conflict (board_id,user_id) do update set role=$3', [link.board_id, req.user.id, link.role])
    return { boardId: link.board_id }
  }))

  const b = express.Router({ mergeParams: true })
  r.use('/boards/:boardId', b)

  b.get('/', need('viewer'), h(async (req) => {
    const board = await one('select id,name from boards where id=$1', [req.params.boardId])
    const members = await query(
      `select u.id,u.name,u.email,m.role from board_members m join users u on u.id=m.user_id where m.board_id=$1
       union select u.id,u.name,u.email,m.role from workspace_members m join boards bb on bb.workspace_id=m.workspace_id join users u on u.id=m.user_id where bb.id=$1`,
      [req.params.boardId])
    return { ...board, role: req.role, members: req.role === 'owner' ? members : members.map(({ email, ...m }) => m) }
  }))

  // ---- objects (same CRDT as the canvas)
  b.get('/objects', need('viewer'), h(async (req) => ({ objects: await boards.list(req.params.boardId) })))
  b.post('/objects', need('editor'), h(async (req) => {
    if (!TYPES.includes(req.body?.type)) throw fail(400, `type must be one of ${TYPES.join(', ')}`)
    return { id: await boards.create(req.params.boardId, req.body) }
  }))
  b.patch('/objects/:id', need('editor'), h(async (req) => {
    const fields = {}
    for (const k of ['x', 'y', 'w', 'h', 'text', 'color', 'from', 'to']) if (k in (req.body || {})) fields[k] = req.body[k]
    if (!(await boards.update(req.params.boardId, req.params.id, fields))) throw fail(404, 'object not found')
    return { id: req.params.id, ok: true }
  }))
  b.delete('/objects/:id', need('editor'), h(async (req) => {
    if (!(await boards.remove(req.params.boardId, req.params.id))) throw fail(404, 'object not found')
    return { ok: true }
  }))

  // ---- sharing and members
  b.post('/share', need('owner'), h(async (req) => {
    if (!['editor', 'commenter', 'viewer'].includes(req.body.role)) throw fail(400, 'invalid role')
    const token = randomBytes(18).toString('base64url')
    await query('insert into share_links values ($1,$2,$3)', [token, req.params.boardId, req.body.role])
    return { token }
  }))
  b.delete('/share', need('owner'), h(async (req) => {
    await query('delete from share_links where board_id=$1', [req.params.boardId])
    return { ok: true }
  }))
  b.put('/members/:userId', need('owner'), h(async (req) => {
    const { boardId, userId } = req.params
    if (!['editor', 'commenter', 'viewer', 'none'].includes(req.body.role)) throw fail(400, 'invalid role')
    if (!(await one('select 1 from board_members where board_id=$1 and user_id=$2', [boardId, userId])))
      throw fail(400, 'this role comes from the workspace; change it with Add member')
    if (req.body.role === 'none') await query('delete from board_members where board_id=$1 and user_id=$2', [boardId, userId])
    else await query('update board_members set role=$3 where board_id=$1 and user_id=$2', [boardId, userId, req.body.role])
    await boards.kick(boardId, userId)
    return { ok: true }
  }))

  // ---- version history
  b.get('/versions', need('viewer'), h(async (req) => ({
    versions: await query('select id,label,created_at from versions where board_id=$1 order by id desc limit 50', [req.params.boardId]),
  })))
  b.post('/versions', need('editor'), h(async (req) => {
    await boards.saveVersion(req.params.boardId, str(req.body.label || 'Manual save', 'label', 80))
    return { ok: true }
  }))
  b.post('/versions/:versionId/restore', need('editor'), h(async (req) => {
    if (!/^\d+$/.test(req.params.versionId) || !(await boards.restore(req.params.boardId, req.params.versionId))) throw fail(404, 'version not found')
    return { ok: true }
  }))

  // ---- comments and notifications
  b.get('/comments', need('viewer'), h(async (req) => ({
    comments: await query(
      `select c.*, coalesce(u.name,'AI facilitator') as author from comments c left join users u on u.id=c.author_id
       where c.board_id=$1 order by c.created_at`, [req.params.boardId]),
  })))
  b.post('/comments', need('commenter'), h(async (req) => {
    const body = str(req.body.body, 'body', 2000)
    const id = randomUUID()
    const parent = req.body.parent_id ? await one('select * from comments where id=$1 and board_id=$2', [req.body.parent_id, req.params.boardId]) : null
    await query('insert into comments (id,board_id,object_id,parent_id,author_id,body) values ($1,$2,$3,$4,$5,$6)',
      [id, req.params.boardId, parent ? parent.object_id : req.body.object_id || null, parent?.id || null, req.user.id, body])
    // Notify people mentioned as @name, and the author of the thread being replied to.
    const members = await query(
      `select u.id,u.name from users u where u.id in (
         select user_id from board_members where board_id=$1
         union select m.user_id from workspace_members m join boards bb on bb.workspace_id=m.workspace_id where bb.id=$1)`,
      [req.params.boardId])
    const mentioned = [...body.matchAll(/@([\p{L}\p{M}\p{N}_.-]+)/gu)].map((m) => m[1].replace(/\.+$/, '').toLowerCase())
    const notify = new Set(members.filter((m) => mentioned.includes(m.name.replace(/\s+/g, '').toLowerCase())).map((m) => m.id))
    if (parent?.author_id) notify.add(parent.author_id)
    notify.delete(req.user.id)
    for (const userId of notify)
      await query('insert into notifications (user_id,board_id,comment_id,body) values ($1,$2,$3,$4)',
        [userId, req.params.boardId, id, `${req.user.name}: ${body.slice(0, 120)}`])
    return { id }
  }))
  b.post('/comments/:commentId/resolve', need('commenter'), h(async (req) => {
    await query('update comments set resolved=true where id=$1 and board_id=$2', [req.params.commentId, req.params.boardId])
    return { ok: true }
  }))
  r.get('/notifications', h(async (req) => ({
    notifications: await query('select id,board_id,body,read,created_at from notifications where user_id=$1 order by id desc limit 30', [req.user.id]),
  })))
  r.post('/notifications/read', h(async (req) => {
    await query('update notifications set read=true where user_id=$1', [req.user.id])
    return { ok: true }
  }))

  // ---- AI jobs (processed by the worker service)
  b.post('/ai', need('editor'), h(async (req) => {
    const { kind } = req.body
    if (!['cluster', 'diagram', 'summary', 'critique'].includes(kind)) throw fail(400, 'invalid kind')
    const input = { prompt: String(req.body.prompt || '').slice(0, 2000), ids: (req.body.ids || []).slice(0, 300), at: req.body.at || { x: 0, y: 0 } }
    const busy = await one(`select count(*)::int as n from jobs where user_id=$1 and status in ('queued','running')`, [req.user.id])
    if (busy.n >= 3) throw fail(429, 'wait for your current AI jobs to finish')
    const id = randomUUID()
    await query('insert into jobs (id,board_id,user_id,kind,input) values ($1,$2,$3,$4,$5)', [id, req.params.boardId, req.user.id, kind, JSON.stringify(input)])
    return { id }
  }))
  b.get('/ai', need('viewer'), h(async (req) => ({
    jobs: await query('select id,kind,status,progress,message from jobs where board_id=$1 order by created_at desc limit 10', [req.params.boardId]),
  })))
  b.post('/ai/:jobId/undo', need('editor'), h(async (req) => {
    // the status change is the lock, so two people pressing Undo cannot both revert
    const job = await one(`update jobs set status='undone' where id=$1 and board_id=$2 and status='done' returning changes`, [req.params.jobId, req.params.boardId])
    if (!job) throw fail(409, 'nothing to undo')
    await boards.revert(req.params.boardId, JSON.parse(job.changes))
    return { ok: true }
  }))

  r.use((_req, _res, next) => next(fail(404, 'not found')))
  app.use('/api', r)
  app.use('/api', (err, _req, res, _next) => {
    const status = err.status || 500
    if (status >= 500) console.error(err)
    res.status(status).json({ error: status >= 500 ? 'server error' : err.message })
  })
}