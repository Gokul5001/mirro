import React, { useEffect, useRef, useState } from 'react'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import { objectsOf, toPlain, createObject, updateObject, deleteObjects, setText } from '../../shared/model.js'
import { api, token } from './api.js'
import Canvas from './Canvas.jsx'
import Panel from './Panel.jsx'
import { exportBoard } from './export.js'
import { TEMPLATES } from './templates.js'

const TOOLS = [['select', '↖ Select'], ['hand', '✋ Pan'], ['sticky', '🗒 Sticky'], ['rect', '▭ Box'], ['ellipse', '◯ Ellipse'], ['text', 'T Text'], ['connector', '↗ Connect'], ['frame', '⬚ Frame']]
const COLORS = ['#fde68a', '#fecaca', '#bbf7d0', '#bfdbfe', '#e9d5ff', '#ffffff']
const CURSORS = ['#e11d48', '#7c3aed', '#0891b2', '#ea580c', '#16a34a', '#2563eb', '#c026d3']

// Loads board info, keeping a copy so the board still opens while offline.
export default function BoardLoader({ id }) {
  const [state, setState] = useState(null)
  useEffect(() => {
    const key = `board:${id}:${token()?.slice(-24)}`
    Promise.all([api('GET', '/me'), api('GET', `/boards/${id}`), api('GET', '/config')])
      .then(([me, board, config]) => {
        localStorage.setItem(key, JSON.stringify({ me, board, config }))
        setState({ me, board, config })
      })
      .catch((e) => {
        const cached = !e.status && localStorage.getItem(key)
        setState(cached ? JSON.parse(cached) : { error: e.message })
      })
  }, [id])
  if (!state) return <p className="center">Loading…</p>
  if (state.error) return <p className="center">{state.error}. <a href="/">Back</a></p>
  return <Board {...state} />
}

function Board({ me, board, config }) {
  const [session, setSession] = useState(null)
  const [status, setStatus] = useState('connecting')
  const [tool, setTool] = useState('select')
  const [selection, setSelection] = useState([])
  const [people, setPeople] = useState([])
  const [panel, setPanel] = useState(null)
  const [comments, setComments] = useState([])
  const [jobs, setJobs] = useState([])
  const [unread, setUnread] = useState(0)
  const view = useRef({ x: 0, y: 0, scale: 1 })
  const myJobs = useRef([])
  const canEdit = board.role === 'owner' || board.role === 'editor'
  const canComment = board.role !== 'viewer'

  useEffect(() => {
    const doc = new Y.Doc()
    const local = new IndexeddbPersistence(`mirro:${me.id}:${board.id}`, doc)
    const url = config.syncUrl || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`
    const provider = new WebsocketProvider(url, board.id, doc, { params: { token: token() }, disableBc: true })
    provider.on('status', ({ status }) => setStatus(status))
    const color = CURSORS[Math.floor(Math.random() * CURSORS.length)]
    provider.awareness.setLocalStateField('user', { name: me.name, color })
    const onAwareness = () => setPeople([...provider.awareness.getStates()].filter(([, s]) => s.user).map(([client, s]) => ({ client, ...s.user })))
    provider.awareness.on('change', onAwareness)
    // Undo tracks only this user's own edits.
    const undo = new Y.UndoManager(objectsOf(doc), { trackedOrigins: new Set(['local']), captureTimeout: 400 })
    undo.on('stack-item-added', (e) => e.stackItem.meta.set('at', Date.now()))
    setSession({ doc, provider, undo })
    return () => {
      provider.destroy()
      local.destroy()
      doc.destroy()
    }
  }, [board.id])

  const refresh = async () => {
    try {
      const [c, j] = await Promise.all([api('GET', `/boards/${board.id}/comments`), api('GET', `/boards/${board.id}/ai`)])
      setComments(c.comments)
      setJobs(j.jobs)
      const n = await api('GET', '/notifications')
      setUnread(n.notifications.filter((x) => !x.read).length)
    } catch {}
  }
  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 2000)
    return () => clearInterval(t)
  }, [board.id])

  const shown = useRef(new Set())
  useEffect(() => {
    const done = jobs.filter((j) => j.status === 'done' && j.kind !== 'critique' && !shown.current.has(j.id) && myJobs.current.some((m) => m.id === j.id))
    if (!done.length || !session) return
    done.forEach((j) => shown.current.add(j.id))
    const all = [...objectsOf(session.doc)].map(([id, m]) => toPlain(id, m)).filter((o) => o.type !== 'connector')
    if (!all.length) return
    const x = Math.min(...all.map((o) => o.x)), y = Math.min(...all.map((o) => o.y))
    const w = Math.max(...all.map((o) => o.x + o.w)) - x, h = Math.max(...all.map((o) => o.y + o.h)) - y
    const scale = Math.max(0.05, Math.min(1, (innerWidth - 400) / w, (innerHeight - 200) / h))
    Object.assign(view.current, { scale, x: 40 - x * scale, y: 40 - y * scale })
    setSelection([])
  }, [jobs])

  if (!session) return null
  const { doc, provider, undo } = session
  const map = objectsOf(doc)

  // Ctrl+Z reverses whichever came last: my own canvas edit or an AI job I started.
  async function doUndo() {
    const mine = undo.undoStack.at(-1)?.meta.get('at') || 0
    const job = [...myJobs.current].reverse().map((m) => ({ m, j: jobs.find((j) => j.id === m.id) })).find(({ j }) => j?.status === 'done')
    if (job && job.m.at > mine) {
      await api('POST', `/boards/${board.id}/ai/${job.m.id}/undo`).catch(() => {})
      myJobs.current = myJobs.current.filter((m) => m !== job.m)
      refresh()
    } else undo.undo()
  }

  async function runAi(kind, prompt = '') {
    const v = view.current
    const at = { x: (80 - v.x) / v.scale, y: (120 - v.y) / v.scale }
    try {
      const { id } = await api('POST', `/boards/${board.id}/ai`, { kind, prompt, at, ids: selection })
      myJobs.current.push({ id, at: Date.now() })
      refresh()
    } catch (e) {
      alert(e.message)
    }
  }

  function addTemplate(name) {
    if (!name) return
    const v = view.current
    undo.stopCapturing()
    doc.transact(() => TEMPLATES[name]((80 - v.x) / v.scale, (120 - v.y) / v.scale).forEach((o) => createObject(doc, o, 'local')), 'local')
  }

  function voiceNote() {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Speech) return alert('Voice input needs Chrome, Edge or Safari')
    const rec = new Speech()
    rec.onresult = (e) => {
      const v = view.current
      createObject(doc, { type: 'sticky', text: e.results[0][0].transcript, x: (innerWidth / 2 - v.x) / v.scale, y: (innerHeight / 2 - v.y) / v.scale }, 'local')
    }
    rec.onerror = (e) => alert(`Voice input failed: ${e.error}`)
    rec.start()
  }

  const remove = () => {
    undo.stopCapturing()
    const gone = new Set(selection)
    map.forEach((m, id) => (gone.has(m.get('from')) || gone.has(m.get('to'))) && gone.add(id))
    deleteObjects(doc, [...gone], 'local')
    setSelection([])
  }
  const paint = (color) => doc.transact(() => selection.forEach((id) => updateObject(doc, id, { color }, 'local')), 'local')
  const running = jobs.filter((j) => j.status === 'queued' || j.status === 'running')

  return (
    <div className="board">
      <header>
        <a href="/">← Boards{unread > 0 && ` (🔔 ${unread})`}</a>
        <b>{board.name}</b>
        <span className={`pill ${status}`}>{status === 'connected' ? 'Live' : 'Offline, changes saved here'}</span>
        <span className="pill">{board.role}</span>
        <span className="people">
          {people.map((p) => <i key={p.client} title={p.name} style={{ background: p.color }}>{p.name.slice(0, 2)}</i>)}
        </span>
        <select value="" onChange={(e) => exportBoard(e.target.value, [...map].map(([id, m]) => toPlain(id, m)).sort((a, b) => a.z - b.z), new Map([...map].map(([id, m]) => [id, toPlain(id, m)])))}>
          <option value="" disabled>Export</option>
          <option value="png">PNG</option>
          <option value="svg">SVG</option>
          <option value="pdf">PDF</option>
        </select>
        {canEdit && (
          <select value="" onChange={(e) => addTemplate(e.target.value)}>
            <option value="" disabled>Template</option>
            {Object.keys(TEMPLATES).map((n) => <option key={n}>{n}</option>)}
          </select>
        )}
        {['ai', 'comments', 'history', 'share'].filter((p) => (p !== 'ai' || canEdit) && (p !== 'share' || board.role === 'owner')).map((p) => (
          <button key={p} onClick={() => setPanel(panel === p ? null : p)}>
            {p === 'ai' ? '✨ AI' : p[0].toUpperCase() + p.slice(1)}
          </button>
        ))}
      </header>
      {canEdit && (
        <nav>
          {TOOLS.map(([t, label]) => <button key={t} className={tool === t ? 'on' : ''} onClick={() => setTool(t)}>{label}</button>)}
          <button onClick={doUndo}>↶ Undo</button>
          <button onClick={() => undo.redo()}>↷ Redo</button>
          <button onClick={voiceNote}>🎤 Voice</button>
          {selection.length > 0 && <>
            {COLORS.map((c) => <button key={c} className="swatch" style={{ background: c }} onClick={() => paint(c)} aria-label={`colour ${c}`} />)}
            <button onClick={remove}>Delete</button>
          </>}
        </nav>
      )}
      <Canvas doc={doc} provider={provider} undo={undo} onUndo={doUndo} onDelete={remove} view={view} tool={canEdit ? tool : 'hand'} setTool={setTool}
        selection={selection} setSelection={setSelection} canEdit={canEdit} comments={comments} />
      {running.length > 0 && (
        <div className="toast">
          {running.map((j) => <div key={j.id}>✨ {j.kind}: {j.message || 'Queued'} <progress value={j.progress} max="100" /></div>)}
        </div>
      )}
      {panel && <Panel kind={panel} board={board} canEdit={canEdit} canComment={canComment} selection={selection} comments={comments} jobs={jobs} runAi={runAi} refresh={refresh} close={() => setPanel(null)} />}
    </div>
  )
}