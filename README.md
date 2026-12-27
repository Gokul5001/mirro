# Mirro

A realtime collaborative whiteboard with an AI facilitator. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Run locally

```sh
npm install
npm run build
EVAL_HOOKS=1 npm start        # http://localhost:3000
```

Without `DATABASE_URL`, data is stored in `./data` using PGlite.

## Environment

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string (required for hosting) |
| `JWT_SECRET` | long random string (required in production) |
| `EVAL_HOOKS` | `1` enables `POST /api/eval/session` |
| `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL` | any OpenAI-compatible provider |
| `REDIS_URL` | only needed with more than one sync instance |
| `SERVICES` | `api,sync,worker` (default all) |

## Deploy

1. Create a Postgres database (for example on Neon) and copy its connection string.
2. Create a web service from this repo on a host that supports Docker and websockets
   (Render, Railway, Fly). Host the server as one always-running process: on Vercel Functions websockets close at the function time limit, and the in-memory rooms and AI worker need a long-running process.
3. Set the variables above. Health check path: `/healthz`.
4. Use a plan that does not sleep.

## Test

```sh
npm test                          # API, roles, 12 editors, offline merge, restore, AI undo
python3 test/browser.py           # 6 browsers, 2,000 objects (needs Playwright; server with EVAL_HOOKS=1 LLM_MOCK=1)
```

`LLM_MOCK=1` returns canned AI replies for tests. Never set it on a live deployment.

## Test users

`?token=<token>` signs a tab in: `/board/<board_id>?token=<editor_token>`.

## Controls

Space or Pan tool to move, Ctrl/⌘ + scroll to zoom, double-click to edit text, Ctrl+Z / Ctrl+Shift+Z
to undo and redo, Delete to remove, Shift-click to multi-select.

## Test logins

Accounts are free to create on the sign-in page. For one board with all four roles (needs `EVAL_HOOKS=1`):

```sh
curl -X POST https://mirro-anho.onrender.com/api/eval/session
```

Open `/board/<board_id>?token=<token>` with any of the four tokens, each in its own tab.

## Feature status

| Item | Status |
|---|---|
| M1 auth, workspaces, roles, share links | Done |
| M2 canvas, shapes, connectors, frames, per-user undo/redo | Done |
| M3 CRDT sync, cursors, offline merge | Done |
| M4 snapshots, version history and restore | Done |
| M5 comments, mentions, notifications | Done (polled every 2 s on a board) |
| M6 cluster, text to diagram, summary | Done |
| G1 PNG/SVG/PDF export, templates | Done |
| G2 2,000 objects | Done (viewport culling) |
| Bonus: voice to sticky | Done, in browsers with speech recognition |
| Bonus: design critique | Done |
| Bonus: 2 sync instances over Redis | In `docker-compose.yml`; the live deployment runs one instance |

## AI usage log

- Claude: helped write and review the code and tests, and fixed bugs found in review (commenter object
  selection, AI results overlapping content, diagram arrows crossing nodes).
- The deployed AI facilitator calls an OpenAI-compatible model set by `LLM_MODEL`.