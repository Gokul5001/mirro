import React, { useEffect, useRef, useState } from 'react'
import { objectsOf, toPlain, createObject, updateObject, setText } from '../../shared/model.js'
import { drawObject, bounds, overlaps, connectorLine } from './draw.js'

function distanceToLine([x1, y1], [x2, y2], x, y) {
  const dx = x2 - x1
  const dy = y2 - y1
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy)
}

export default function Canvas(props) {
  const { doc, provider, view } = props
  const canvas = useRef(null)
  const latest = useRef(props)
  latest.current = props
  const state = useRef({ map: new Map(), sorted: [], dirty: true, drag: null, pointers: new Map(), space: false })
  const [editing, setEditing] = useState(null)
  const redraw = () => { state.current.dirty = true }
  useEffect(redraw)

  // Keep a plain copy of the objects and update only the ones that changed.
  useEffect(() => {
    const s = state.current
    const objects = objectsOf(doc)
    const resort = () => {
      s.sorted = [...s.map.values()].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1))
      redraw()
    }
    s.map = new Map([...objects].map(([id, m]) => [id, toPlain(id, m)]))
    resort()
    const onChange = (events) => {
      const changed = new Set()
      for (const e of events) {
        if (e.path.length) changed.add(e.path[0])
        else e.keysChanged.forEach((k) => changed.add(k))
      }
      for (const id of changed) {
        const m = objects.get(id)
        if (m) s.map.set(id, toPlain(id, m))
        else s.map.delete(id)
      }
      resort()
      setEditing((id) => (id && !objects.has(id) ? null : id))
    }
    objects.observeDeep(onChange)
    provider.awareness.on('change', redraw)
    return () => {
      objects.unobserveDeep(onChange)
      provider.awareness.off('change', redraw)
    }
  }, [doc])

  // Render loop: draws only when something changed.
  useEffect(() => {
    let frame
    const render = () => {
      frame = requestAnimationFrame(render)
      const s = state.current
      const el = canvas.current
      const dpr = devicePixelRatio || 1
      if (el.width !== Math.round(el.clientWidth * dpr) || el.height !== Math.round(el.clientHeight * dpr)) {
        el.width = Math.round(el.clientWidth * dpr)
        el.height = Math.round(el.clientHeight * dpr)
        s.dirty = true
      }
      if (!s.dirty) return
      s.dirty = false
      const { x, y, scale } = view.current
      const ctx = el.getContext('2d')
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, el.width, el.height)
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * x, dpr * y)
      const screen = { x: -x / scale, y: -y / scale, w: el.clientWidth / scale, h: el.clientHeight / scale }
      const selected = new Set(latest.current.selection)
      const commented = new Set(latest.current.comments.filter((c) => !c.resolved && c.object_id).map((c) => c.object_id))
      for (const o of s.sorted) {
        const b = bounds(o, s.map)
        if (!b || !overlaps(b, screen)) continue
        drawObject(ctx, o, s.map, scale)
        if (commented.has(o.id)) {
          ctx.font = '18px system-ui'
          ctx.textAlign = 'center'
          ctx.fillText('💬', b.x + b.w, b.y)
        }
        if (selected.has(o.id)) {
          ctx.strokeStyle = '#2563eb'
          ctx.lineWidth = 2 / scale
          ctx.strokeRect(b.x, b.y, b.w, b.h)
          if (o.type !== 'connector' && selected.size === 1) {
            ctx.fillStyle = '#2563eb'
            ctx.fillRect(b.x + b.w - 6 / scale, b.y + b.h - 6 / scale, 12 / scale, 12 / scale)
          }
        }
      }
      const d = s.drag
      if (d?.type === 'marquee' || d?.type === 'create') {
        ctx.strokeStyle = '#2563eb'
        ctx.lineWidth = 1 / scale
        ctx.strokeRect(d.x, d.y, d.cx - d.x, d.cy - d.y)
      }
      if (d?.type === 'connect') {
        ctx.beginPath()
        ctx.moveTo(d.x, d.y)
        ctx.lineTo(d.cx, d.cy)
        ctx.stroke()
      }
      // other people's cursors
      for (const [client, peer] of provider.awareness.getStates()) {
        if (client === doc.clientID || !peer.cursor || !peer.user) continue
        const { x: px, y: py } = peer.cursor
        ctx.save()
        ctx.translate(px, py)
        ctx.scale(1 / scale, 1 / scale)
        ctx.fillStyle = peer.user.color
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(0, 16)
        ctx.lineTo(11, 11)
        ctx.fill()
        ctx.font = '12px system-ui'
        ctx.textAlign = 'left'
        ctx.fillRect(10, 16, ctx.measureText(peer.user.name).width + 10, 18)
        ctx.fillStyle = '#fff'
        ctx.fillText(peer.user.name, 15, 29)
        ctx.restore()
      }
    }
    frame = requestAnimationFrame(render)
    return () => cancelAnimationFrame(frame)
  }, [doc])

  const world = (e) => {
    const r = canvas.current.getBoundingClientRect()
    const v = view.current
    return [(e.clientX - r.left - v.x) / v.scale, (e.clientY - r.top - v.y) / v.scale]
  }

  const hit = (x, y) => {
    const s = state.current
    for (let i = s.sorted.length - 1; i >= 0; i--) {
      const o = s.sorted[i]
      if (o.type === 'connector') {
        const l = connectorLine(o, s.map)
        if (l && distanceToLine(l[0], l[1], x, y) < 8 / view.current.scale) return o
      } else if (x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h) return o
    }
  }

  const zoom = (factor, sx, sy) => {
    const v = view.current
    const scale = Math.max(0.05, Math.min(4, v.scale * factor))
    v.x = sx - ((sx - v.x) * scale) / v.scale
    v.y = sy - ((sy - v.y) * scale) / v.scale
    v.scale = scale
    setEditing(null)
    redraw()
  }

  function down(e) {
    const { tool, selection, setSelection, canEdit, undo } = latest.current
    const s = state.current
    canvas.current.setPointerCapture(e.pointerId)
    s.pointers.set(e.pointerId, [e.clientX, e.clientY])
    if (s.pointers.size > 1) return (s.drag = { type: 'pinch' })
    setEditing(null)
    const [x, y] = world(e)
    undo.stopCapturing()
    const pan = () => (s.drag = { type: 'pan', sx: e.clientX, sy: e.clientY })
    if (s.space || e.button === 1) return pan()
    const target = hit(x, y)
    // viewers and commenters cannot edit, but can still click an object to read or add comments
    if (!canEdit) {
      setSelection(target ? [target.id] : [])
      return pan()
    }
    if (tool === 'hand') return pan()
    if (tool === 'connector') {
      if (target && target.type !== 'connector') s.drag = { type: 'connect', from: target.id, x, y, cx: x, cy: y }
    } else if (tool !== 'select') {
      s.drag = { type: 'create', x, y, cx: x, cy: y }
    } else {
      const only = selection.length === 1 && s.map.get(selection[0])
      const grip = 12 / view.current.scale
      if (canEdit && only && only.type !== 'connector' && Math.abs(x - only.x - only.w) < grip && Math.abs(y - only.y - only.h) < grip)
        return (s.drag = { type: 'resize', id: only.id, x, y, w: only.w, h: only.h })
      if (!target) {
        if (!e.shiftKey) setSelection([])
        return (s.drag = { type: 'marquee', x, y, cx: x, cy: y })
      }
      const ids = e.shiftKey ? [...new Set([...selection, target.id])] : selection.includes(target.id) ? selection : [target.id]
      setSelection(ids)
      // dragging a frame also moves what sits inside it
      const moving = new Map()
      for (const id of ids) {
        const o = s.map.get(id)
        if (!o) continue
        moving.set(id, [o.x, o.y])
        if (o.type === 'frame')
          for (const c of s.sorted)
            if (c.type !== 'connector' && c.x >= o.x && c.y >= o.y && c.x + c.w <= o.x + o.w && c.y + c.h <= o.y + o.h) moving.set(c.id, [c.x, c.y])
      }
      s.drag = { type: 'move', x, y, moving }
    }
  }

  function move(e) {
    const { canEdit } = latest.current
    const s = state.current
    const [x, y] = world(e)
    const now = performance.now()
    if (now - (s.cursorSent || 0) > 40) {
      s.cursorSent = now
      provider.awareness.setLocalStateField('cursor', { x, y })
    }
    const prev = s.pointers.get(e.pointerId)
    if (prev) s.pointers.set(e.pointerId, [e.clientX, e.clientY])
    const d = s.drag
    if (!d) return
    if (d.type === 'pinch') {
      const [a, b] = [...s.pointers.values()]
      if (!a || !b) return
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1])
      const r = canvas.current.getBoundingClientRect()
      if (d.dist) zoom(dist / d.dist, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top)
      d.dist = dist
      return
    }
    if (d.type === 'pan') {
      view.current.x += e.clientX - d.sx
      view.current.y += e.clientY - d.sy
      d.sx = e.clientX
      d.sy = e.clientY
    } else if (d.type === 'move' && canEdit) {
      const dx = x - d.x
      const dy = y - d.y
      if (!d.moved && Math.hypot(dx, dy) * view.current.scale < 3) return
      d.moved = true
      doc.transact(() => d.moving.forEach(([ox, oy], id) => s.map.get(id)?.type !== 'connector' && updateObject(doc, id, { x: ox + dx, y: oy + dy }, 'local')), 'local')
    } else if (d.type === 'resize') {
      updateObject(doc, d.id, { w: Math.max(30, d.w + x - d.x), h: Math.max(30, d.h + y - d.y) }, 'local')
    } else {
      d.cx = x
      d.cy = y
    }
    redraw()
  }

  function up(e) {
    const { tool, setTool, setSelection, undo } = latest.current
    const s = state.current
    s.pointers.delete(e.pointerId)
    const d = s.drag
    s.drag = null
    redraw()
    if (!d) return
    const [x, y] = world(e)
    if (d.type === 'connect') {
      const target = hit(x, y)
      if (target && target.id !== d.from && target.type !== 'connector') createObject(doc, { type: 'connector', from: d.from, to: target.id }, 'local')
    } else if (d.type === 'create') {
      const w = Math.abs(x - d.x)
      const h = Math.abs(y - d.y)
      const big = w > 20 && h > 20
      const id = createObject(doc, { type: tool, x: big ? Math.min(x, d.x) : d.x, y: big ? Math.min(y, d.y) : d.y, ...(big && { w, h }), ...(tool === 'frame' && { text: 'Frame', z: 1 }) }, 'local')
      setSelection([id])
      setTool('select')
      if (tool === 'sticky' || tool === 'text') setTimeout(() => setEditing(id))
    } else if (d.type === 'marquee') {
      const box = { x: Math.min(x, d.x), y: Math.min(y, d.y), w: Math.abs(x - d.x), h: Math.abs(y - d.y) }
      if (box.w > 3 || box.h > 3) setSelection(s.sorted.filter((o) => { const b = bounds(o, s.map); return b && overlaps(b, box) }).map((o) => o.id))
    }
    undo.stopCapturing()
  }

  useEffect(() => {
    const el = canvas.current
    const wheel = (e) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.005), e.clientX - r.left, e.clientY - r.top)
      else {
        view.current.x -= e.deltaX
        view.current.y -= e.deltaY
        setEditing(null)
        redraw()
      }
    }
    const typing = (e) => /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)
    const keydown = (e) => {
      if (typing(e)) return
      const { canEdit, undo, onUndo, onDelete, setSelection, selection, setTool } = latest.current
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (key === ' ') state.current.space = true
      if (key === 'escape') { setSelection([]); setTool('select') }
      if (!canEdit) return
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? undo.redo() : onUndo() }
      else if (mod && key === 'y') { e.preventDefault(); undo.redo() }
      else if ((key === 'delete' || key === 'backspace') && selection.length) { e.preventDefault(); onDelete() }
      else if (mod && key === 'a') { e.preventDefault(); setSelection(state.current.sorted.map((o) => o.id)) }
    }
    const keyup = (e) => e.key === ' ' && (state.current.space = false)
    el.addEventListener('wheel', wheel, { passive: false })
    addEventListener('keydown', keydown)
    addEventListener('keyup', keyup)
    addEventListener('resize', redraw)
    return () => {
      el.removeEventListener('wheel', wheel)
      removeEventListener('keydown', keydown)
      removeEventListener('keyup', keyup)
      removeEventListener('resize', redraw)
    }
  }, [])

  return (
    <div className="stage">
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onDoubleClick={(e) => { const o = hit(...world(e)); if (o && props.canEdit) setEditing(o.id) }} />
      {editing && <Editor key={editing} id={editing} doc={doc} object={state.current.map.get(editing)} view={view.current} close={() => setEditing(null)} />}
    </div>
  )
}

function Editor({ id, doc, object, view, close }) {
  const [value, setValue] = useState(object?.text || '')
  useEffect(() => {
    const ytext = objectsOf(doc).get(id)?.get('text')
    const sync = () => setValue(ytext.toString())
    ytext?.observe(sync)
    return () => ytext?.unobserve(sync)
  }, [id])
  if (!object) return null
  return (
    <textarea autoFocus value={value}
      style={{ left: object.x * view.scale + view.x, top: object.y * view.scale + view.y, width: Math.max(140, object.w * view.scale), height: Math.max(40, object.h * view.scale) }}
      onChange={(e) => {
        const m = objectsOf(doc).get(id)
        if (m) doc.transact(() => setText(m.get('text'), e.target.value), 'local')
        setValue(e.target.value)
      }}
      onBlur={close}
      onKeyDown={(e) => e.key === 'Escape' && close()} />
  )
}