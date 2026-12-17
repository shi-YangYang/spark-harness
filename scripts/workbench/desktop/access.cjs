function workbenchOrigin(login) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?token=[\w-]+$/.test(login)) throw new Error('无效的工作台入口')
  return new URL(login).origin
}

function allowed(origin, address, navigation = false) {
  const url = URL.parse(address)
  if (!url || url.username || url.password) return false
  if (url.protocol === 'http:') return url.origin === origin
  if (navigation) return false
  if (url.protocol === 'ws:') return url.origin === origin.replace('http:', 'ws:')
  return url.protocol === 'data:' || (url.protocol === 'blob:' && url.origin === origin)
}

module.exports = { workbenchOrigin, allowed }
