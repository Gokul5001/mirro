import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, token, signIn, signOut } from './api.js'
import Board from './Board.jsx'
import './style.css'

function Login() {
  const [register, setRegister] = useState(false)
  const [form, setForm] = useState({ email: '', name: '', password: '' })
  const [error, setError] = useState('')
  const field = (name, type, label) => (
    <input type={type} placeholder={label} required value={form[name]} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
  )
  async function submit(e) {
    e.preventDefault()
    try {
      const { token } = await api('POST', `/auth/${register ? 'register' : 'login'}`, form)
      signIn(token)
      location.reload()
    } catch (e) {
      setError(e.message)
    }
  }
  return (
    <div className="login"><form className="card" onSubmit={submit}>
      <h1><span className="logo" />Mirro</h1>
      <p className="sub">Brainstorm, plan and design together, in real time.</p>
      {field('email', 'email', 'Email')}
      {register && field('name', 'text', 'Name')}
      {field('password', 'password', 'Password (8+ characters)')}
      {error && <p className="error">{error}</p>}
      <button>{register ? 'Create account' : 'Sign in'}</button>
      <a onClick={() => setRegister(!register)}>{register ? 'I have an account' : 'Create an account'}</a>
    </form></div>
  )
}

function Home() {
  const [data, setData] = useState(null)
  const [notes, setNotes] = useState([])
  const load = () => Promise.all([api('GET', '/workspaces'), api('GET', '/notifications')])
    .then(([d, n]) => { setData(d); setNotes(n.notifications) })
    .catch((e) => e.status === 401 && signOut())
  useEffect(() => { load() }, [])
  if (!data) return <p className="center">Loading…</p>
  const create = async (url, what) => {
    const name = prompt(`${what} name`)
    if (name) await api('POST', url, { name }).then(load, (e) => alert(e.message))
  }
  const invite = async (id) => {
    const email = prompt('Email of an existing account')
    const role = email && prompt('Role: editor, commenter or viewer', 'editor')
    if (role) await api('POST', `/workspaces/${id}/members`, { email, role }).then(load, (e) => alert(e.message))
  }
  const unread = notes.filter((n) => !n.read).length
  return (
    <main>
      <header><h1><span className="logo" />Mirro</h1><button onClick={signOut}>Sign out</button></header>
      {notes.length > 0 && (
        <section>
          <h2>Notifications {unread > 0 && `(${unread} new)`}</h2>
          {unread > 0 && <button onClick={() => api('POST', '/notifications/read').then(load)}>Mark read</button>}
          {notes.slice(0, 8).map((n) => <a className="row" key={n.id} href={`/board/${n.board_id}`}>{n.read ? '' : '● '}{n.body}</a>)}
        </section>
      )}
      {data.workspaces.map((w) => (
        <section key={w.id}>
          <h2>{w.name} <small>{w.role}</small></h2>
          <div className="grid">{w.boards.map((b) => <a className="row" key={b.id} href={`/board/${b.id}`}>{b.name}</a>)}</div>
          {['owner', 'editor'].includes(w.role) && <button onClick={() => create(`/workspaces/${w.id}/boards`, 'Board')}>New board</button>}
          {w.role === 'owner' && <button onClick={() => invite(w.id)}>Add member</button>}
        </section>
      ))}
      {data.shared.length > 0 && (
        <section>
          <h2>Boards shared with you</h2>
          {data.shared.map((b) => <a className="row" key={b.id} href={`/board/${b.id}`}>{b.name} <small>{b.role}</small></a>)}
        </section>
      )}
      <button onClick={() => create('/workspaces', 'Workspace')}>New workspace</button>
    </main>
  )
}

function Join({ link }) {
  const [error, setError] = useState('')
  useEffect(() => {
    api('POST', `/share/${link}`).then((d) => location.replace(`/board/${d.boardId}`), (e) => setError(e.message))
  }, [])
  return <p className="center">{error || 'Joining…'}</p>
}

function App() {
  const [, page, id] = location.pathname.split('/')
  if (!token()) return <Login />
  if (page === 'board' && id) return <Board id={id} />
  if (page === 'share' && id) return <Join link={id} />
  return <Home />
}

createRoot(document.getElementById('root')).render(<App />)
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js')