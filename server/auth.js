import { randomBytes, scrypt, timingSafeEqual, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import jwt from 'jsonwebtoken'
import { config } from './config.js'
import { one, query } from './db.js'

const kdf = promisify(scrypt)
export const RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
export const canWrite = (role) => RANK[role] >= RANK.editor
export const canComment = (role) => RANK[role] >= RANK.commenter

export async function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await kdf(pw, salt, 32)).toString('hex')}`
}
export async function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':')
  return timingSafeEqual(await kdf(pw, salt, 32), Buffer.from(hash, 'hex'))
}

export async function createUser(email, name, password) {
  const id = randomUUID()
  await query('insert into users (id,email,name,password) values ($1,$2,$3,$4)', [id, email.toLowerCase(), name, await hashPassword(password)])
  return { id, email: email.toLowerCase(), name }
}

export const sign = (userId) => jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '60d' })

export async function userFromToken(token) {
  try {
    const { sub } = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] })
    return (await one('select id,email,name from users where id=$1', [sub])) || null
  } catch (e) {
    if (e.name?.includes('Token') || e.name === 'JsonWebTokenError') return null
    throw e
  }
}

// The role is read from the database on every request, never from the token,
// so removing someone takes effect immediately. Highest of workspace and board role wins.
export async function boardRole(userId, boardId) {
  const rows = await query(
    `select role from board_members where board_id=$2 and user_id=$1
     union all
     select m.role from workspace_members m join boards b on b.workspace_id=m.workspace_id where b.id=$2 and m.user_id=$1`,
    [userId, boardId],
  )
  return rows.map((r) => r.role).sort((a, b) => RANK[b] - RANK[a])[0] || null
}
