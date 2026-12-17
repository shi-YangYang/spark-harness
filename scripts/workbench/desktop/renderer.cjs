const { once } = require('node:events')
const { createServer, request } = require('node:http')

// Chromium won't load port 6666. Present only this session's signed-in
// workbench at a private loopback origin; the host still checks every request.
async function serveRenderer(target, cookie) {
  const port = new URL(target).port
  const hostname = '127.0.0.1'
  const server = createServer()
  const sockets = new Set()
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.listen(0, hostname)
  await once(server, 'listening')
  const host = hostname + ':' + server.address().port
  const origin = 'http://' + host

  function forward(req, upgrade) {
    const { method, url: path, headers } = req
    const needsOrigin = upgrade || (method !== 'GET' && method !== 'HEAD')
    if (headers.host !== host || !/^\/(?![/\\])/.test(path) ||
        !headers.cookie?.split(';').some(pair => pair.trim() === cookie) ||
        ((needsOrigin || headers.origin !== undefined) && headers.origin !== origin) ||
        (headers['sec-fetch-site'] && !['same-origin', 'none'].includes(headers['sec-fetch-site']))) return
    // Never derive the destination from the request, add missing credentials,
    // or manufacture an Origin for requests that didn't supply one.
    return request({
      hostname, port, path, method, agent: false,
      headers: {
        ...headers, host: hostname + ':' + port, connection: upgrade ? 'Upgrade' : 'close',
        ...(headers.origin ? { origin: target } : {}),
      },
    })
  }

  server.on('request', (req, res) => {
    const upstream = forward(req, false)
    if (!upstream) return res.writeHead(403).end()
    res.once('close', () => upstream.destroy())
    req.on('error', () => upstream.destroy())
    upstream.on('error', () => res.destroy())
    upstream.on('response', reply => {
      reply.on('error', () => res.destroy())
      res.writeHead(reply.statusCode, reply.headers)
      reply.pipe(res)
    })
    req.pipe(upstream)
  })

  server.on('upgrade', (req, socket, head) => {
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return socket.destroy()
    const upstream = forward(req, true)
    if (!upstream) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.on('error', () => socket.destroy())
    socket.once('close', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    upstream.on('response', reply => {
      reply.resume()
      socket.end('HTTP/1.1 ' + reply.statusCode + ' ' + reply.statusMessage + '\r\nConnection: close\r\n\r\n')
    })
    upstream.on('upgrade', (reply, peer, first) => {
      if (socket.destroyed || reply.statusCode !== 101) return peer.destroy()
      peer.on('error', () => peer.destroy())
      peer.once('close', () => socket.destroy())
      socket.once('close', () => peer.destroy())
      socket.write('HTTP/1.1 101 Switching Protocols\r\n')
      const headers = reply.rawHeaders
      for (let i = 0; i < headers.length; i += 2) socket.write(headers[i] + ': ' + headers[i + 1] + '\r\n')
      socket.write('\r\n')
      if (first.length) socket.write(first)
      if (head.length) peer.write(head)
      peer.pipe(socket).pipe(peer)
    })
    upstream.end()
  })

  return {
    origin,
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}

module.exports = { serveRenderer }
