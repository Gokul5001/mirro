// Postgres in production (DATABASE_URL). Without it, PGlite (Postgres compiled to
// WebAssembly) stores data in DATA_DIR so local development needs no setup.
import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { config } from './config.js'

const SCHEMA = `
create table if not exists users (id text primary key, email text unique not null, name text not null, password text not null);
create table if not exists workspaces (id text primary key, name text not null);
create table if not exists workspace_members (workspace_id text references workspaces on delete cascade, user_id text references users on delete cascade, role text not null, primary key (workspace_id, user_id));
create table if not exists boards (id text primary key, workspace_id text references workspaces on delete cascade, name text not null, created_at timestamptz default now());
create table if not exists board_members (board_id text references boards on delete cascade, user_id text references users on delete cascade, role text not null, primary key (board_id, user_id));
create table if not exists share_links (token text primary key, board_id text references boards on delete cascade, role text not null);
create table if not exists board_state (board_id text primary key references boards on delete cascade, snapshot bytea not null, updated_at timestamptz default now());
create table if not exists board_updates (id bigserial primary key, board_id text references boards on delete cascade, data bytea not null);
create index if not exists board_updates_board on board_updates (board_id, id);
create table if not exists versions (id bigserial primary key, board_id text references boards on delete cascade, state bytea not null, label text, created_at timestamptz default now());
create table if not exists comments (id text primary key, board_id text references boards on delete cascade, object_id text, parent_id text, author_id text references users, body text not null, resolved boolean default false, created_at timestamptz default now());
create table if not exists notifications (id bigserial primary key, user_id text references users on delete cascade, board_id text references boards on delete cascade, comment_id text, body text not null, read boolean default false, created_at timestamptz default now());
create table if not exists jobs (id text primary key, board_id text references boards on delete cascade, user_id text, kind text not null, input text not null, status text not null default 'queued', progress int default 0, message text, changes text, created_at timestamptz default now());
`

let impl

export async function initDb() {
  if (config.databaseUrl) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 })
    pool.on('error', (e) => console.error('db pool', e.message))
    await pool.query(SCHEMA)
    impl = {
      query: async (sql, p) => (await pool.query(sql, p)).rows,
      tx: async (fn) => {
        const c = await pool.connect()
        try {
          await c.query('begin')
          const out = await fn(async (sql, p) => (await c.query(sql, p)).rows)
          await c.query('commit')
          return out
        } catch (e) {
          await c.query('rollback')
          throw e
        } finally {
          c.release()
        }
      },
    }
  } else {
    console.warn(`DATABASE_URL not set: using local PGlite in ${config.dataDir}`)
    const lite = new PGlite(config.dataDir)
    await lite.exec(SCHEMA)
    impl = {
      query: async (sql, p) => (await lite.query(sql, p)).rows,
      tx: (fn) => lite.transaction((t) => fn(async (sql, p) => (await t.query(sql, p)).rows)),
    }
  }
}

export const query = (sql, params = []) => impl.query(sql, params)
export const one = async (sql, params = []) => (await query(sql, params))[0]
export const tx = (fn) => impl.tx(fn)
