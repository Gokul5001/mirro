// One codebase, three services. SERVICES=api,sync,worker (default: all in one process).
import express from 'express'
import compression from 'compression'
import http from 'node:http'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { initDb } from './db.js'
import { initRedis, flushAll } from './rooms.js'
import { attachSync } from './sync.js'
import { local, internalKey } from './boardService.js'
import { buildApi } from './api.js'
import { startWorker } from './ai/worker.js'

await initDb()
const app = express()
app.disable('x-powered-by')
app.use(compression())
const server = http.createServer(app)
app.get('/healthz', (_req, res) => res.send('ok'))

if (config.services.includes('sync')) {
  await initRedis()
  attachSync(server)
  app.post('/internal/:name', express.json({ limit: '10mb' }), async (req, res) => {
    const fn = local[req.params.name]
    if (req.headers['x-internal-key'] !== internalKey || !Object.hasOwn(local, req.params.name)) return res.sendStatus(403)
    try {
      res.json({ result: await fn(...req.body) })
    } catch (e) {
      console.error(e)
      res.sendStatus(500)
    }
  })
}

if (config.services.includes('api')) {
  buildApi(app)
  const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../web/dist')
  if (existsSync(dist)) {
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' })) // file names are hashed
    app.use(express.static(dist))
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(dist, 'index.html')) : next()))
  }
}

if (config.services.includes('worker')) startWorker()

server.listen(config.port, () => console.log(`mirro [${config.services}] on :${config.port}`))

for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, async () => {
    await flushAll()
    process.exit(0)
  })