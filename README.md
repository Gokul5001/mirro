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
