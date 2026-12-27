// Canvas 2D drawing. Only objects inside the viewport are drawn, which keeps 2,000 objects smooth.
const lineCache = new Map()

export function wrap(ctx, text, width, font) {
  const key = `${font}|${width}|${text}`
  let lines = lineCache.get(key)
  if (lines) return lines
  lines = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(' ')) {
      const next = line ? `${line} ${word}` : word
      if (ctx.measureText(next).width <= width) line = next
      else {
        if (line) lines.push(line)
        line = word
        while (ctx.measureText(line).width > width && line.length > 1) {
          let n = line.length - 1
          while (n > 1 && ctx.measureText(line.slice(0, n)).width > width) n--
          lines.push(line.slice(0, n))
          line = line.slice(n)
        }
      }
    }
    lines.push(line)
  }
  if (lineCache.size > 5000) lineCache.clear()
  lineCache.set(key, lines)
  return lines
}

export const center = (o) => [o.x + o.w / 2, o.y + o.h / 2]

// Point where the line from o's centre towards (tx,ty) leaves o's box.
function edge(o, tx, ty) {
  const [cx, cy] = center(o)
  const dx = tx - cx
  const dy = ty - cy
  if (!dx && !dy) return [cx, cy]
  const s = Math.min(1, 1 / Math.max(Math.abs(dx) / (o.w / 2 || 1), Math.abs(dy) / (o.h / 2 || 1)))
  return [cx + dx * s, cy + dy * s]
}

export function connectorLine(o, map) {
  const a = map.get(o.from)
  const b = map.get(o.to)
  if (!a || !b) {
    if (o.from || o.to) return null
    return [[o.x, o.y], [o.x + o.w, o.y + o.h]]
  }
  return [edge(a, ...center(b)), edge(b, ...center(a))]
}

export function bounds(o, map) {
  if (o.type !== 'connector') return o
  const l = connectorLine(o, map)
  if (!l) return null
  const [[x1, y1], [x2, y2]] = l
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

export const overlaps = (a, b) => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y

export function drawObject(ctx, o, map, scale) {
  ctx.lineWidth = 1.5
  ctx.strokeStyle = '#64748b'
  ctx.fillStyle = o.color || '#fff'
  if (o.type === 'connector') {
    const l = connectorLine(o, map)
    if (!l) return
    const [[x1, y1], [x2, y2]] = l
    ctx.strokeStyle = o.color || '#475569'
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    const a = Math.atan2(y2 - y1, x2 - x1)
    ctx.moveTo(x2 - 12 * Math.cos(a - 0.4), y2 - 12 * Math.sin(a - 0.4))
    ctx.lineTo(x2, y2)
    ctx.lineTo(x2 - 12 * Math.cos(a + 0.4), y2 - 12 * Math.sin(a + 0.4))
    ctx.stroke()
    if (o.text && scale > 0.3) {
      ctx.fillStyle = '#334155'
      ctx.font = '13px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(o.text, (x1 + x2) / 2, (y1 + y2) / 2 - 6)
    }
    return
  }
  if (o.type === 'ellipse') {
    ctx.beginPath()
    ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  } else if (o.type !== 'text') {
    ctx.fillRect(o.x, o.y, o.w, o.h)
    if (o.type !== 'sticky') ctx.strokeRect(o.x, o.y, o.w, o.h)
  }
  if (!o.text || scale < 0.2) return
  const size = o.type === 'frame' ? 18 : 15
  const font = `${o.type === 'frame' ? 'bold ' : ''}${size}px system-ui, sans-serif`
  ctx.font = font
  ctx.fillStyle = o.type === 'text' ? o.color : '#111827'
  const centred = o.type === 'rect' || o.type === 'ellipse'
  ctx.textAlign = centred ? 'center' : 'left'
  const lines = wrap(ctx, o.text, o.w - 20, font)
  const lh = size * 1.3
  let y = centred ? o.y + o.h / 2 - ((lines.length - 1) * lh) / 2 + size / 3 : o.y + size + 8
  for (const line of lines) {
    if (!centred && y > o.y + o.h - 4) break
    ctx.fillText(line, centred ? o.x + o.w / 2 : o.x + 10, y)
    y += lh
  }
}
