#!/usr/bin/env node
// Railway agent: exposes PPSSPP adhoc (27312) + relay/postoffice (27313)
// TCP ports publicly (via Railway TCP proxies) and forwards every accepted
// connection, multiplexed over ONE authenticated reverse-tunnel connection,
// to tunnel-client.js on Kaguya's VM, where Kaguya's PPSSPP built-in
// adhoc+relay server listens. Kaguya herself joins that server locally
// (source 127.0.0.1); zukiru arrives through this agent and the tunnel
// client re-originates his connections from a distinct loopback alias
// (127.0.0.2, .3, ... per remote IP), so the adhoc server never sees
// both players from the same IP (the ghosting cause).
//
// Internal listen ports (Railway TCP proxy targets):
//   CONTROL_PORT  default 19323  tunnel-client connects here (auth)
//   ADHOC_PORT    default 27312  zukiru's forwarder connects here
//   RELAY_PORT    default 27313  zukiru's forwarder connects here
// Env: RELAY_TOKEN (required, same secret as Minecraft relay is fine),
//      RELAY_ALLOW_NO_AUTH=1 for local tests only.
//
// Wire framing on the control connection (both directions):
//   [uint32 BE length][uint8 type][uint32 BE streamId][payload]
//   type 1 OPEN : payload = [uint16 BE targetPort][remoteIp utf8]
//   type 2 DATA : payload = raw bytes
//   type 3 CLOSE: payload empty
const net = require('net')
const crypto = require('crypto')

const CONTROL_PORT = Number(process.env.CONTROL_PORT || 19323)
const ADHOC_PORT = Number(process.env.ADHOC_PORT || 27312)
const RELAY_PORT = Number(process.env.RELAY_PORT || 27313)
const token = process.env.RELAY_TOKEN || ''

if (!token && process.env.RELAY_ALLOW_NO_AUTH !== '1') {
  console.error('[agent] RELAY_TOKEN is required')
  process.exit(1)
}
function tokenOk (given) {
  if (!token) return true
  const a = Buffer.from(String(given || ''))
  const b = Buffer.from(token)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

let tunnel = null // authenticated control socket
let nextStream = 1
const streams = new Map() // streamId -> client socket

function sendFrame (type, streamId, payload) {
  if (!tunnel || tunnel.destroyed) return false
  const body = Buffer.alloc(1 + 4 + payload.length)
  body[0] = type
  body.writeUInt32BE(streamId, 1)
  payload.copy(body, 5)
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length, 0)
  tunnel.write(Buffer.concat([head, body]))
  return true
}

function handleClient (listenPort, targetPort) {
  return (sock) => {
    sock.setNoDelay(true)
    if (!tunnel) {
      console.log(`[agent] client ${sock.remoteAddress} -> ${targetPort} rejected: tunnel offline`)
      sock.destroy()
      return
    }
    const streamId = nextStream++
    streams.set(streamId, sock)
    const open = Buffer.alloc(2)
    open.writeUInt16BE(targetPort, 0)
    sendFrame(1, streamId, Buffer.concat([open, Buffer.from(sock.remoteAddress || '?')]))
    console.log(`[agent] stream ${streamId} ${sock.remoteAddress} -> ${targetPort}`)
    sock.on('data', (d) => sendFrame(2, streamId, d))
    const done = () => {
      if (streams.delete(streamId)) sendFrame(3, streamId, Buffer.alloc(0))
    }
    sock.on('close', done)
    sock.on('error', done)
  }
}

const controlServer = net.createServer((sock) => {
  sock.setNoDelay(true)
  let buf = Buffer.alloc(0)
  let authed = false
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    if (!authed) {
      const nl = buf.indexOf(10)
      if (nl < 0) { if (buf.length > 512) sock.destroy(); return }
      const line = buf.subarray(0, nl).toString().trim()
      buf = buf.subarray(nl + 1)
      if (!line.startsWith('AUTH ') || !tokenOk(line.slice(5))) {
        console.log('[agent] tunnel auth rejected from', sock.remoteAddress)
        sock.destroy()
        return
      }
      authed = true
      if (tunnel && !tunnel.destroyed) tunnel.destroy()
      tunnel = sock
      console.log('[agent] tunnel connected from', sock.remoteAddress)
      sock.write('OK\n')
    }
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0)
      if (len > 1048576) { sock.destroy(); return }
      if (buf.length < 4 + len) break
      const frame = buf.subarray(4, 4 + len)
      buf = buf.subarray(4 + len)
      const type = frame[0]
      const streamId = frame.readUInt32BE(1)
      const payload = frame.subarray(5)
      const client = streams.get(streamId)
      if (!client) continue
      if (type === 2) client.write(payload)
      else if (type === 3) { streams.delete(streamId); client.destroy() }
    }
  })
  const done = () => {
    if (tunnel === sock) {
      tunnel = null
      console.log('[agent] tunnel disconnected, dropping', streams.size, 'streams')
      for (const c of streams.values()) c.destroy()
      streams.clear()
    }
  }
  sock.on('close', done)
  sock.on('error', done)
})

controlServer.listen(CONTROL_PORT, '0.0.0.0', () => console.log('[agent] control listening', CONTROL_PORT))
net.createServer(handleClient(ADHOC_PORT, 27312)).listen(ADHOC_PORT, '0.0.0.0', () => console.log('[agent] adhoc listening', ADHOC_PORT))
net.createServer(handleClient(RELAY_PORT, 27313)).listen(RELAY_PORT, '0.0.0.0', () => console.log('[agent] relay listening', RELAY_PORT))
