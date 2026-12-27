import React, { useEffect, useState } from 'react'
import { api } from './api.js'

export default function Panel({ kind, board, close, ...rest }) {
  return (
    <aside>
      <button className="close" onClick={close} aria-label="close">×</button>
      {kind === 'ai' && <Ai board={board} {...rest} />}
      {kind === 'comments' && <Comments board={board} {...rest} />}
      {kind === 'history' && <History board={board} {...rest} />}
      {kind === 'share' && <Share board={board} />}
    </aside>
  )
}

function Ai({ board, selection, jobs, runAi, refresh }) {
  const [prompt, setPrompt] = useState('')
  return (
    <>
      <h3>AI facilitator</h3>
      <button onClick={() => runAi('cluster')}>Cluster {selection.length ? 'selected' : 'all'} sticky notes</button>
      <textarea placeholder="Draw the architecture of a URL shortener" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <button disabled={!prompt.trim()} onClick={() => runAi('diagram', prompt)}>Text to diagram</button>
      <button onClick={() => runAi('summary')}>Summarise board</button>
      <button onClick={() => runAi('critique')}>Critique system design</button>
      <h4>Recent jobs</h4>
      {jobs.map((j) => (
        <div className="item" key={j.id}>
          <b>{j.kind}</b> {j.status}
          <div>{j.message}</div>
          {j.status === 'done' && j.kind !== 'critique' && (
            <button onClick={() => api('POST', `/boards/${board.id}/ai/${j.id}/undo`).then(refresh, (e) => alert(e.message))}>Undo this AI edit</button>
          )}
        </div>
      ))}
    </>
  )
}

function Comments({ board, canComment, selection, comments, refresh }) {
  const [body, setBody] = useState('')
  const [replyTo, setReplyTo] = useState(null)
  const target = selection.length === 1 ? selection[0] : null
  const roots = comments.filter((c) => !c.parent_id && !c.resolved && (!target || c.object_id === target))
  async function send(e) {
    e.preventDefault()
    if (!body.trim()) return
    await api('POST', `/boards/${board.id}/comments`, { body, object_id: target, parent_id: replyTo }).catch((e) => alert(e.message))
    setBody('')
    setReplyTo(null)
    refresh()
  }
  return (
    <>
      <h3>Comments {target && 'on this object'}</h3>
      {roots.map((c) => (
        <div className="item" key={c.id}>
          <b>{c.author}</b> {c.body}
          {comments.filter((r) => r.parent_id === c.id).map((r) => <div className="reply" key={r.id}><b>{r.author}</b> {r.body}</div>)}
          {canComment && <>
            <button onClick={() => setReplyTo(c.id)}>Reply</button>
            <button onClick={() => api('POST', `/boards/${board.id}/comments/${c.id}/resolve`).then(refresh)}>Resolve</button>
          </>}
        </div>
      ))}
      {!roots.length && <p>No open comments.</p>}
      {canComment && (
        <form onSubmit={send}>
          <textarea placeholder={replyTo ? 'Reply…' : 'Comment… use @name to mention'} value={body} onChange={(e) => setBody(e.target.value)} />
          <div>Mention: {board.members.map((m) => <a key={m.id} onClick={() => setBody(`${body}@${m.name.replace(/\s+/g, '')} `)}>@{m.name.replace(/\s+/g, '')} </a>)}</div>
          <button>Post</button>
          {replyTo && <button type="button" onClick={() => setReplyTo(null)}>Cancel reply</button>}
        </form>
      )}
    </>
  )
}

function History({ board, canEdit }) {
  const [versions, setVersions] = useState([])
  const load = () => api('GET', `/boards/${board.id}/versions`).then((d) => setVersions(d.versions))
  useEffect(() => { load() }, [])
  return (
    <>
      <h3>Version history</h3>
      {canEdit && <button onClick={() => api('POST', `/boards/${board.id}/versions`, {}).then(load)}>Save version now</button>}
      {versions.map((v) => (
        <div className="item" key={v.id}>
          {v.label}
          <div>{new Date(v.created_at).toLocaleString()}</div>
          {canEdit && <button onClick={() => confirm('Restore this version for everyone?') && api('POST', `/boards/${board.id}/versions/${v.id}/restore`).then(load)}>Restore</button>}
        </div>
      ))}
    </>
  )
}

function Share({ board }) {
  const [role, setRole] = useState('editor')
  const [link, setLink] = useState('')
  const [members, setMembers] = useState(board.members)
  return (
    <>
      <h3>Share</h3>
      <select value={role} onChange={(e) => setRole(e.target.value)}>
        <option>editor</option><option>commenter</option><option>viewer</option>
      </select>
      <button onClick={() => api('POST', `/boards/${board.id}/share`, { role }).then((d) => setLink(`${location.origin}/share/${d.token}`))}>Create link</button>
      <button onClick={() => api('DELETE', `/boards/${board.id}/share`).then(() => setLink('All links disabled'))}>Disable all links</button>
      {link && <input readOnly value={link} onFocus={(e) => e.target.select()} />}
      <h4>Members</h4>
      {members.map((m) => (
        <div className="item" key={m.id}>
          {m.name} <small>{m.email}</small>
          {m.role === 'owner' ? <div>owner</div> : (
            <select value={m.role} onChange={(e) => api('PUT', `/boards/${board.id}/members/${m.id}`, { role: e.target.value }).then(() => setMembers(members.map((x) => (x.id === m.id ? { ...x, role: e.target.value } : x))), (err) => alert(err.message))}>
              <option>editor</option><option>commenter</option><option>viewer</option><option value="none">remove</option>
            </select>
          )}
        </div>
      ))}
    </>
  )
}