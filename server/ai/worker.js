// Async AI worker. The jobs table is the queue; SKIP LOCKED lets several workers run safely.
import { randomUUID } from 'node:crypto'
import { query, one } from '../db.js'
import { boards } from '../boardService.js'
import * as tasks from './tasks.js'

const progress = (id, pct, message) => query('update jobs set progress=$2, message=$3 where id=$1', [id, pct, message])

async function run(job) {
  try {
    await progress(job.id, 15, 'Reading the board')
    const objects = await boards.list(job.board_id)
    await progress(job.id, 40, 'Thinking')
    const result = await tasks[job.kind](objects, JSON.parse(job.input))
    await progress(job.id, 85, 'Updating the board')
    let changes = { created: [], updated: [] }
    if (result.ops) changes = await boards.apply(job.board_id, result.ops)
    for (const c of result.comments || [])
      await query('insert into comments (id,board_id,object_id,body) values ($1,$2,$3,$4)', [randomUUID(), job.board_id, c.object_id, c.body])
    await query(`update jobs set status='done', progress=100, message=$2, changes=$3 where id=$1`, [job.id, result.message, JSON.stringify(changes)])
  } catch (e) {
    console.error('job failed', job.kind, e.message)
    await query(`update jobs set status='failed', message=$2 where id=$1`, [job.id, e.message.slice(0, 200)])
  }
}

export function startWorker() {
  let running = 0
  const poll = async () => {
    try {
      while (running < 3) {
        const job = await one(
          `update jobs set status='running' where id=(select id from jobs where status='queued' order by created_at for update skip locked limit 1) returning *`)
        if (!job) break
        running++
        run(job).finally(() => running--)
      }
    } catch (e) {
      console.error('worker poll', e.message)
    }
    setTimeout(poll, 700)
  }
  // jobs interrupted by a restart are reported as failed rather than applied twice
  query(`update jobs set status='failed', message='interrupted, please retry' where status='running' and created_at < now() - interval '5 minutes'`)
    .then(poll, (e) => { console.error(e); poll() })
}
