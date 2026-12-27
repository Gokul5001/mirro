// Each task turns board objects into ops: { create: [...], update: [...] }.
import { randomUUID } from 'node:crypto'
import { config } from '../config.js'
import { askJson } from './llm.js'

const list = (v) => (Array.isArray(v) ? v : [])
const describe = (objects) =>
  objects.filter((o) => o.text || o.type === 'connector').slice(0, 400)
    .map((o) => JSON.stringify({ id: o.id, type: o.type, text: o.text.slice(0, 300), ...(o.from && { from: o.from, to: o.to }) })).join('\n')

// AI results must not land on top of what is already there. Keep the wanted position if the
// area is free, otherwise move the whole result below the existing content.
function freeSpot(objects, at, w, h) {
  const boxes = objects.filter((o) => o.type !== 'connector')
  const taken = boxes.some((o) => at.x < o.x + o.w && at.x + w > o.x && at.y < o.y + o.h && at.y + h > o.y)
  if (!taken) return at
  return { x: Math.min(...boxes.map((o) => o.x)), y: Math.max(...boxes.map((o) => o.y + o.h)) + 80 }
}

// Canned replies for automated tests only (LLM_MOCK=1).
const MOCK = {
  cluster: (notes) => ({ themes: [{ label: 'Theme A', ids: notes.filter((_, i) => i % 2 === 0).map((n) => n.id) }, { label: 'Theme B', ids: notes.filter((_, i) => i % 2).map((n) => n.id) }] }),
  diagram: () => ({ nodes: [{ key: 'c', label: 'Client' }, { key: 'a', label: 'API' }, { key: 'd', label: 'Database', shape: 'ellipse' }], edges: [{ from: 'c', to: 'a' }, { from: 'a', to: 'd' }] }),
  summary: () => ({ summary: 'Mock summary.', actions: ['Mock action'] }),
  critique: (objects) => ({ comments: [{ object_id: objects[0]?.id, text: 'Mock critique: consider a cache.' }] }),
}

export async function cluster(objects, input) {
  const notes = objects.filter((o) => o.type === 'sticky' && o.text.trim() && (!input.ids.length || input.ids.includes(o.id)))
  if (notes.length < 2) throw new Error('select at least 2 sticky notes with text')
  const out = config.llmMock ? MOCK.cluster(notes) : await askJson(
    'Group the sticky notes into 2-6 themes. Shape: {"themes":[{"label":"short name","ids":["note id"]}]}. Use every id exactly once.',
    describe(notes))
  const byId = new Map(notes.map((n) => [n.id, n]))
  const themes = list(out.themes).map((t) => ({ label: String(t.label), notes: list(t.ids).map((id) => { const n = byId.get(id); byId.delete(id); return n }).filter(Boolean) }))
  if (byId.size) themes.push({ label: 'Other', notes: [...byId.values()] })

  const ops = { create: [], update: [] }
  const startY = Math.min(...notes.map((n) => n.y))
  let x = Math.min(...notes.map((n) => n.x))
  const gap = 20
  for (const t of themes.filter((t) => t.notes.length)) {
    const cw = Math.max(...t.notes.map((n) => n.w))
    const ch = Math.max(...t.notes.map((n) => n.h))
    const cols = Math.ceil(Math.sqrt(t.notes.length / 2))
    const rows = Math.ceil(t.notes.length / cols)
    const w = Math.max(300, cols * (cw + gap) + gap)
    ops.create.push({ type: 'frame', x, y: startY - 80, w, h: rows * (ch + gap) + 100, text: t.label, z: 1 })
    t.notes.forEach((n, i) => ops.update.push({ id: n.id, x: x + gap + (i % cols) * (cw + gap), y: startY + Math.floor(i / cols) * (ch + gap) }))
    x += w + 60
  }
  return { ops, message: `Grouped ${notes.length} notes into ${ops.create.length} themes` }
}

export async function diagram(_objects, input) {
  if (!input.prompt.trim()) throw new Error('describe the diagram you want')
  const out = config.llmMock ? MOCK.diagram() : await askJson(
    'Design a diagram. Shape: {"nodes":[{"key":"id","label":"short label","shape":"rect"|"ellipse"}],"edges":[{"from":"key","to":"key","label":""}]}. Use ellipse for data stores. At most 20 nodes.',
    input.prompt)
  const nodes = list(out.nodes).slice(0, 40)
  if (!nodes.length) throw new Error('AI returned an empty diagram')
  const edges = list(out.edges).filter((e) => nodes.some((n) => n.key === e.from) && nodes.some((n) => n.key === e.to))

  // Layered left-to-right layout: a node sits one column after its deepest parent.
  const level = new Map(nodes.map((n) => [n.key, 0]))
  for (let pass = 0; pass < nodes.length; pass++)
    for (const e of edges) if (level.get(e.to) <= level.get(e.from) && level.get(e.from) + 1 < nodes.length) level.set(e.to, level.get(e.from) + 1)
  const columns = [...new Set(level.values())].sort((a, b) => a - b)
  const column = new Map(nodes.map((n) => [n.key, columns.indexOf(level.get(n.key))]))
  const rowOf = new Map()
  const taken = new Set()
  for (const n of [...nodes].sort((a, b) => column.get(a.key) - column.get(b.key))) {
    const col = column.get(n.key)
    // an arrow that skips columns in one row would run through the node in between
    const blocked = (row) => edges.some((e) => e.to === n.key && rowOf.get(e.from) === row &&
      Array.from({ length: Math.max(0, col - column.get(e.from) - 1) }, (_, i) => column.get(e.from) + 1 + i).some((c) => taken.has(`${c}:${row}`)))
    let row = 0
    while (taken.has(`${col}:${row}`) || blocked(row)) row++
    rowOf.set(n.key, row)
    taken.add(`${col}:${row}`)
  }
  const width = (columns.length - 1) * 300 + 180
  const height = Math.max(...rowOf.values()) * 150 + 90
  const at = freeSpot(_objects, input.at, width, height)
  const ids = new Map()
  const create = nodes.map((n) => {
    const col = column.get(n.key)
    const row = rowOf.get(n.key)
    const id = randomUUID()
    ids.set(n.key, id)
    return { id, type: n.shape === 'ellipse' ? 'ellipse' : 'rect', x: at.x + col * 300, y: at.y + row * 150, w: 180, h: 90, text: String(n.label || n.key) }
  })
  for (const e of edges) create.push({ type: 'connector', from: ids.get(e.from), to: ids.get(e.to), text: String(e.label || '') })
  return { ops: { create }, message: `Drew ${nodes.length} components` }
}

export async function summary(objects, input) {
  const source = describe(objects)
  if (!source) throw new Error('the board has no text to summarise')
  const out = config.llmMock ? MOCK.summary() : await askJson(
    'Summarise this whiteboard. Shape: {"summary":"3-5 sentences","actions":["action item, with owner if the board names one"]}. Give 2 to 6 concrete actions: include those written on the board, and propose a next step for each problem or risk it raises. Use an empty list only if the board raises nothing to act on. Do not invent owners.', source)
  const actions = list(out.actions).map((a) => `☐ ${a}`)
  const text = `Summary\n${out.summary}\n\nAction items\n${actions.join('\n') || 'None found'}`
  const h = 140 + actions.length * 36 + Math.ceil(String(out.summary).length / 50) * 20
  const at = freeSpot(objects, input.at, 420, h)
  return { ops: { create: [{ type: 'sticky', x: at.x, y: at.y, w: 420, h, color: '#e9d5ff', text }] }, message: 'Summary added to the board' }
}

export async function critique(objects) {
  if (!describe(objects)) throw new Error('the board has no design to review')
  const out = config.llmMock ? MOCK.critique(objects) : await askJson(
    'You review system designs. Point out the most important risks. Shape: {"comments":[{"object_id":"id of the related object","text":"specific problem and fix"}]}. At most 6.', describe(objects))
  const known = new Set(objects.map((o) => o.id))
  const comments = list(out.comments).slice(0, 8).filter((c) => c.text).map((c) => ({ object_id: known.has(c.object_id) ? c.object_id : null, body: String(c.text).slice(0, 2000) }))
  return { comments, message: `Left ${comments.length} review comments` }
}