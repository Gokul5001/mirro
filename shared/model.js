// The board data model, shared by the browser, the API and the AI worker.
//
// doc.getMap('objects') : id -> Y.Map of fields
//   type, z, color, from, to   plain values (last writer wins, per field)
//   pos  [x, y]                one value, so two concurrent moves never mix x from one and y from the other
//   size [w, h]                same idea for resize
//   text Y.Text                merges concurrent typing character by character
import * as Y from 'yjs'

export const TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']
export const objectsOf = (doc) => doc.getMap('objects')
export const newId = () => globalThis.crypto.randomUUID()

const DEFAULTS = {
  sticky: [160, 160, '#fde68a'],
  rect: [180, 100, '#bfdbfe'],
  ellipse: [160, 100, '#bbf7d0'],
  text: [220, 40, '#111827'],
  connector: [0, 0, '#475569'],
  frame: [600, 400, '#f1f5f9'],
}

const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback)

export function toPlain(id, m) {
  const [x, y] = m.get('pos') || [0, 0]
  const [w, h] = m.get('size') || [0, 0]
  const o = { id, type: m.get('type'), x, y, w, h, text: m.get('text')?.toString() || '', z: m.get('z') || 0, color: m.get('color') }
  if (m.get('from')) o.from = m.get('from')
  if (m.get('to')) o.to = m.get('to')
  return o
}

export function listObjects(doc) {
  const out = []
  objectsOf(doc).forEach((m, id) => out.push(toPlain(id, m)))
  return out.sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1))
}

export function createObject(doc, data, origin) {
  if (!TYPES.includes(data.type)) throw new Error('invalid type')
  const id = data.id || newId()
  const [dw, dh, color] = DEFAULTS[data.type]
  doc.transact(() => {
    const m = new Y.Map()
    m.set('type', data.type)
    m.set('pos', [num(data.x, 0), num(data.y, 0)])
    m.set('size', [num(data.w, dw), num(data.h, dh)])
    m.set('z', num(data.z, Date.now()))
    m.set('color', String(data.color || color))
    if (data.from) m.set('from', String(data.from))
    if (data.to) m.set('to', String(data.to))
    m.set('text', new Y.Text(String(data.text ?? '')))
    objectsOf(doc).set(id, m)
  }, origin)
  return id
}

// Change only the part of the text that differs, so other people's edits elsewhere survive.
export function setText(ytext, next) {
  const prev = ytext.toString()
  let start = 0
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++
  let end = 0
  while (end < prev.length - start && end < next.length - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++
  if (prev.length - start - end > 0) ytext.delete(start, prev.length - start - end)
  if (next.length - start - end > 0) ytext.insert(start, next.slice(start, next.length - end))
}

export function updateObject(doc, id, fields, origin) {
  const m = objectsOf(doc).get(id)
  if (!m) return false
  doc.transact(() => {
    if ('x' in fields || 'y' in fields) {
      const [x, y] = m.get('pos')
      m.set('pos', [num(fields.x, x), num(fields.y, y)])
    }
    if ('w' in fields || 'h' in fields) {
      const [w, h] = m.get('size')
      m.set('size', [num(fields.w, w), num(fields.h, h)])
    }
    if ('text' in fields) setText(m.get('text'), String(fields.text ?? ''))
    for (const k of ['color', 'z', 'from', 'to']) if (k in fields) m.set(k, fields[k])
  }, origin)
  return true
}

export function deleteObjects(doc, ids, origin) {
  doc.transact(() => ids.forEach((id) => objectsOf(doc).delete(id)), origin)
}

// Make the live document look like `target`. Used by "restore version": a CRDT cannot
// rewind, so restoring is a new forward edit that everyone receives.
export function replaceAll(doc, target, origin) {
  doc.transact(() => {
    const keep = new Set(target.map((o) => o.id))
    for (const id of [...objectsOf(doc).keys()]) if (!keep.has(id)) objectsOf(doc).delete(id)
    for (const o of target) if (!updateObject(doc, o.id, o, origin)) createObject(doc, o, origin)
  }, origin)
}

// Apply an AI result in one transaction and remember enough to reverse it later.
export function applyOps(doc, ops, origin) {
  const changes = { created: [], updated: [] }
  doc.transact(() => {
    for (const data of ops.create || []) changes.created.push(createObject(doc, data, origin))
    for (const { id, ...fields } of ops.update || []) {
      const m = objectsOf(doc).get(id)
      if (!m) continue
      const before = toPlain(id, m)
      updateObject(doc, id, fields, origin)
      const after = toPlain(id, m)
      changes.updated.push({
        id,
        before: Object.fromEntries(Object.keys(fields).map((k) => [k, before[k]])),
        after: Object.fromEntries(Object.keys(fields).map((k) => [k, after[k]])),
      })
    }
  }, origin)
  return changes
}

// Reverse an AI edit without wiping later human edits: a field is rolled back
// only if it still holds the value the AI wrote.
export function revertOps(doc, changes, origin) {
  doc.transact(() => {
    deleteObjects(doc, changes.created, origin)
    for (const { id, before, after } of changes.updated) {
      const m = objectsOf(doc).get(id)
      if (!m) continue
      const now = toPlain(id, m)
      const back = {}
      for (const k of Object.keys(after)) if (now[k] === after[k]) back[k] = before[k]
      updateObject(doc, id, back, origin)
    }
  }, origin)
}
