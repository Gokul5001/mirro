# Architecture

```
Browser (React + canvas, Yjs, IndexedDB)
   | websocket /sync/:boardId        | REST /api
   v                                 v
Sync service  <--- internal HTTP --- API service        AI worker
   |  \                              |                   |
   |   Redis pub/sub (2+ instances)  |                   |
   v                                 v                   v
                    Postgres (updates, snapshots, versions, users, jobs)
```

One codebase. `SERVICES=api,sync,worker` picks what a process runs; the default is all three.
`docker-compose.yml` runs them separately with two sync instances.

## 1. How the CRDT resolves a conflict (`shared/model.js`)

A board is a `Y.Map` of objects; each object is its own `Y.Map`.

| Concurrent edits | Result |
|---|---|
| Different fields (one moves, one recolours) | both survive |
| Same field | one value wins, the same one on every client (Yjs orders by client ID and causality, not wall clock) |
| Typing in the same note | both merge, because text is a `Y.Text` |
| Two moves | one whole position wins: `pos = [x, y]` is a single field, so x and y never mix |
| Delete while someone edits | delete wins |

Offline: edits go into the local doc and IndexedDB. On reconnect, client and server exchange
state vectors and send each other only what is missing. The order of arrival does not matter.

## 2. How snapshots and updates are stored (`server/rooms.js`)

- `board_updates`: append-only binary Yjs updates, merged in 50 ms batches.
- `board_state`: one snapshot per board. After 200 log rows the log is folded into it, in one
  transaction under an advisory lock, deleting only the rows that were folded in.
- Load = snapshot + remaining log rows.
- `versions`: full states saved manually, every 5 minutes of activity, and before a restore or AI edit.
- Restore is a new forward edit that makes the live doc match the old state. A CRDT cannot rewind.

A crash can lose at most the last batch on the server. The browser that made those edits still
holds them in IndexedDB and sends them again on reconnect.

## 3. How an AI edit stays undoable for everyone (`server/ai/`, `applyOps` / `revertOps`)

1. The API inserts a row in `jobs`. The worker claims it with `FOR UPDATE SKIP LOCKED`.
2. The model returns JSON. Code, not the model, does the layout and checks IDs.
3. The result is applied in **one Yjs transaction** on the server doc, so everyone gets it at once.
4. The job stores what was created, and before/after values of what changed.
5. Any owner or editor can press **Undo this AI edit**. It works from any browser and after a restart.
   A field is rolled back only if it still holds the AI's value, so later human edits are kept.
6. Ctrl+Z undoes the AI job too, for the person who started it, if it is their latest action.

Per-user undo for normal edits is a `Y.UndoManager` that tracks only the local origin.

## Permissions

The role is looked up in the database on every REST request and websocket connection, never read
from the token. For viewers and commenters the sync server drops document updates. Changing a role
closes that user's sockets so they reconnect with the new one.

## Known limits

- Comments, job progress and notifications are polled, not pushed.
- Auth tokens last 60 days and cannot be revoked one by one. The websocket token is in the URL,
  so keep it out of proxy logs.
- No rate limit on login or registration.
- A share link stays valid until the owner disables links. Disabling does not remove people who joined.
- The eval hook lets anyone create test users while `EVAL_HOOKS=1`.
