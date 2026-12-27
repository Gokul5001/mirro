// A token in the URL (?token= or #token=) signs this tab in; useful for opening test users.
const fromUrl = new URLSearchParams(location.search).get('token') || new URLSearchParams(location.hash.slice(1)).get('token')
if (fromUrl) {
  sessionStorage.setItem('token', fromUrl)
  history.replaceState(null, '', location.pathname)
}
export const token = () => sessionStorage.getItem('token') || localStorage.getItem('token')
export const signIn = (t) => {
  sessionStorage.removeItem('token')
  localStorage.setItem('token', t)
}
export const signOut = () => {
  sessionStorage.removeItem('token')
  localStorage.removeItem('token')
  location.href = '/'
}

export async function api(method, url, body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token() && { authorization: `Bearer ${token()}` }) },
    body: body && JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status })
  return data
}
