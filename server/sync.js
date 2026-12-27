// Realtime sync service: speaks the y-websocket protocol at /sync/<boardId>?token=...
import { WebSocketServer } from 'ws'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import { userFromToken, boardRole, canWrite } from './auth.js'
import { getRoom, send, onKick, MSG_SYNC, MSG_AWARENESS } from './rooms.js'

const sockets = new Set()

// Called when someone's role changes: they reconnect and get the new permissions.
export function disconnectUser(boardId, userId) {
  for (const ws of sockets) if (ws.boardId === boardId && ws.userId === userId) ws.close(4001, 'role changed')
}

export function attachSync(server) {
  onKick(disconnectUser) // role changes made on another sync instance
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 })

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url, 'http://x')
      const match = url.pathname.match(/^\/sync\/([\w-]+)$/)
      const user = match && (await userFromToken(url.searchParams.get('token')))
      const role = user && (await boardRole(user.id, match[1]))
      if (!role) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return socket.destroy()
      }
      const room = await getRoom(match[1])
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, room, user, role))
    } catch (e) {
      console.error('upgrade', e)
      socket.destroy()
    }
  })

  // Drop dead connections so their cursors disappear.
  setInterval(() => {
    for (const ws of sockets) {
      if (!ws.alive) ws.terminate()
      ws.alive = false
      ws.ping()
    }
  }, 20_000).unref()
}

function connect(ws, room, user, role) {
  Object.assign(ws, { boardId: room.id, userId: user.id, alive: true })
  sockets.add(ws)
  room.conns.set(ws, new Set())
  ws.on('pong', () => (ws.alive = true))
  ws.on('error', () => ws.terminate())

  ws.on('message', (data) => {
    try {
      const dec = decoding.createDecoder(new Uint8Array(data))
      const type = decoding.readVarUint(dec)
      if (type === MSG_SYNC) {
        const enc = encoding.createEncoder()
        encoding.writeVarUint(enc, MSG_SYNC)
        const step = decoding.readVarUint(dec)
        if (step === syncProtocol.messageYjsSyncStep1) syncProtocol.readSyncStep1(dec, enc, room.doc)
        // Permission check: only owners and editors may change the document.
        else if (canWrite(role)) {
          if (step === syncProtocol.messageYjsSyncStep2) syncProtocol.readSyncStep2(dec, room.doc, ws)
          else if (step === syncProtocol.messageYjsUpdate) syncProtocol.readUpdate(dec, room.doc, ws)
        }
        if (encoding.length(enc) > 1) send(ws, enc)
      } else if (type === MSG_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), ws)
      }
    } catch (e) {
      console.error('bad message', e.message)
      ws.close(1003, 'bad message')
    }
  })

  ws.on('close', () => {
    const ids = [...(room.conns.get(ws) || [])]
    room.conns.delete(ws)
    sockets.delete(ws)
    awarenessProtocol.removeAwarenessStates(room.awareness, ids, null)
    room.flush()
  })

  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, MSG_SYNC)
  syncProtocol.writeSyncStep1(enc, room.doc)
  send(ws, enc)
  const states = [...room.awareness.getStates().keys()]
  if (states.length) {
    const a = encoding.createEncoder()
    encoding.writeVarUint(a, MSG_AWARENESS)
    encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(room.awareness, states))
    send(ws, a)
  }
}