import { drawObject, bounds, connectorLine, wrap } from './draw.js'

function extent(objects, map) {
  const boxes = objects.map((o) => bounds(o, map)).filter(Boolean)
  if (!boxes.length) return { x: 0, y: 0, w: 800, h: 600 }
  const x = Math.min(...boxes.map((b) => b.x)) - 40
  const y = Math.min(...boxes.map((b) => b.y)) - 40
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) + 40 - x, h: Math.max(...boxes.map((b) => b.y + b.h)) + 40 - y }
}

function toCanvas(objects, map) {
  const e = extent(objects, map)
  const scale = Math.min(2, 8000 / Math.max(e.w, e.h))
  const c = document.createElement('canvas')
  c.width = e.w * scale
  c.height = e.h * scale
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.scale(scale, scale)
  ctx.translate(-e.x, -e.y)
  objects.forEach((o) => drawObject(ctx, o, map, 1))
  return c
}

const download = (href, name) => Object.assign(document.createElement('a'), { href, download: name }).click()
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function toSvg(objects, map) {
  const e = extent(objects, map)
  const ctx = document.createElement('canvas').getContext('2d')
  const parts = objects.map((o) => {
    const fill = esc(o.color || '#fff')
    let shape = ''
    if (o.type === 'connector') {
      const l = connectorLine(o, map)
      if (!l) return ''
      const [[x1, y1], [x2, y2]] = l
      const label = o.text ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" font-size="13">${esc(o.text)}</text>` : ''
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${fill}" stroke-width="1.5" marker-end="url(#a)"/>${label}`
    }
    if (o.type === 'ellipse') shape = `<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${fill}" stroke="#64748b"/>`
    else if (o.type !== 'text') shape = `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${fill}"${o.type === 'sticky' ? '' : ' stroke="#64748b"'}/>`
    ctx.font = '15px system-ui, sans-serif'
    const centred = o.type === 'rect' || o.type === 'ellipse'
    const lines = o.text ? wrap(ctx, o.text, o.w - 20, ctx.font) : []
    const top = centred ? o.y + o.h / 2 - ((lines.length - 1) * 19.5) / 2 + 5 : o.y + 23
    const text = lines
      .map((l, i) => `<text x="${centred ? o.x + o.w / 2 : o.x + 10}" y="${top + i * 19.5}" font-size="15"${centred ? ' text-anchor="middle"' : ''}${o.type === 'text' ? ` fill="${fill}"` : ''}>${esc(l)}</text>`)
      .join('')
    return shape + text
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${e.x} ${e.y} ${e.w} ${e.h}" width="${e.w}" height="${e.h}" font-family="system-ui,sans-serif"><defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0L10 5L0 10" fill="none" stroke="#475569"/></marker></defs>${parts.join('')}</svg>`
}

export async function exportBoard(format, objects, map) {
  if (format === 'svg') {
    const url = URL.createObjectURL(new Blob([toSvg(objects, map)], { type: 'image/svg+xml' }))
    return download(url, 'board.svg')
  }
  const c = toCanvas(objects, map)
  if (format === 'png') return download(c.toDataURL('image/png'), 'board.png')
  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: c.width > c.height ? 'landscape' : 'portrait', unit: 'px', format: [c.width / 2, c.height / 2] })
  pdf.addImage(c, 'PNG', 0, 0, c.width / 2, c.height / 2)
  pdf.save('board.pdf')
}
