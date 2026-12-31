#!/usr/bin/env node
// Runs on Kaguya's VM. Connects OUT to the Railway agent's control port
// (through the VM's HTTP CONNECT proxy when HTTPS_PROXY is set, since the
// VM has no direct TCP egress), authenticates, then re-originates every
// forwarded stream to Kaguya's local PPSSPP built-in adhoc/relay server
// (127.0.0.1:27312 / :27313), binding a distinct loopback alias per
// remote player IP: first remote IP -> 127.0.0.2, next -> 127.0.0.3, ...
// Kaguya's own PPSSPP client joins locally from 127.0.0.1, so the adhoc
// server always sees distinct player IPs. Same remote IP keeps the same
// alias for both adhoc and relay streams (correlation the relay needs).
//
// Env:
//   AGENT_HOST, AGENT_PORT   Railway TCP proxy host/port for CONTROL_PORT
//   RELAY_TOKEN              same secret as agent (never commit it)
//   LOCAL_HOST               default 127.0.0.1 (PPSSPP server host)
//   NO_PROXY_CONNECT=1       dial AGENT directly (local tests)
const net = require('net')

const AGENT_HOST = process.env.AGENT_HOST || '127.0.0.1'
const AGENT_PORT = Number(process.env.AGENT_PORT || 19323)
const LOCAL_HOST = process.env.LOCAL_HOST || '127.0.0.1'
const token = process.env.RELAY_TOKEN || ''

const slots = new Map() // remoteIp -> loopback alias
function aliasFor (remoteIp) {
  if (!slots.has(remoteIp)) {
    const alias = `127.0.0.${2 + (slots.size % 250)}`
    slots.set(remoteIp, alias)
    console.log(`[tunnel] ${remoteIp} -> source ${alias}`)
  }
  return slots.get(remoteIp)
}

function dialAgent (cb) {
  if (process.env.NO_PROXY_CONNECT === '1' || !process.env.HTTPS_PROXY) {
    const s = net.connect(AGENT_PORT, AGENT_HOST)
    s.once('connect', () => cb(null, s))
    s.once('error', cb)
    return
  }
  // VM egress: HTTP CONNECT through the tunnel proxy on port 3130.
  const proxyHost = new URL(process.env.HTTPS_PROXY).hostname
  const s = net.connect(3130, proxyHost)
  s.once('error', cb)
  s.once('connect', () => {
    s.write(`CONNECT ${AGENT_HOST}:${AGENT_PORT} HTTP/1.1\r\nHost: ${AGENT_HOST}:${AGENT_PORT}\r\n\r\n`)
    let buf = Buffer.alloc(0)
    const onData = (d) => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) return
      s.removeListener('data', onData)
      const status = buf.subarray(0, buf.indexOf('\r\n')).toString()
      if (!/ 200 /.test(status)) return cb(new Error('CONNECT failed: ' + status))
      const rest = buf.subarray(end + 4)
      if (rest.length) s.unshift(rest)
      cb(null, s)
    }
    s.on('data', onData)
  })
}

function run () {
  dialAgent((err, sock) => {
    if (err) {
      console.log('[tunnel] dial failed:', err.message, '- retry in 5s')
      setTimeout(run, 5000)
      return
    }
    sock.setNoDelay(true)
    sock.write(`AUTH ${token}\n`)
    const streams = new Map() // streamId -> local socket
    let buf = Buffer.alloc(0)
    let greeted = false

    const sendFrame = (type, streamId, payload) => {
      const body = Buffer.alloc(1 + 4 + payload.length)
      body[0] = type
      body.writeUInt32BE(streamId, 1)
      payload.copy(body, 5)
      const head = Buffer.alloc(4)
      head.writeUInt32BE(body.length, 0)
      if (!sock.destroyed) sock.write(Buffer.concat([head, body]))
    }

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (!greeted) {
        const nl = buf.indexOf(10)
        if (nl < 0) return
        const line = buf.subarray(0, nl).toString().trim()
        buf = buf.subarray(nl + 1)
        if (line !== 'OK') { console.log('[tunnel] auth rejected'); sock.destroy(); return }
        greeted = true
        console.log('[tunnel] connected to agent, PPSSPP server at', LOCAL_HOST)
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
        if (type === 1) {
          const targetPort = payload.readUInt16BE(0)
          const remoteIp = payload.subarray(2).toString()
          const local = net.connect({ port: targetPort, host: LOCAL_HOST, localAddress: aliasFor(remoteIp) })
          local.setNoDelay(true)
          streams.set(streamId, local)
          local.on('data', (d) => sendFrame(2, streamId, d))
          const done = () => { if (streams.delete(streamId)) sendFrame(3, streamId, Buffer.alloc(0)) }
          local.on('close', done)
          local.on('error', (e) => { console.log(`[tunnel] stream ${streamId} local error`, e.code); done() })
          console.log(`[tunnel] stream ${streamId} -> ${LOCAL_HOST}:${targetPort} from ${aliasFor(remoteIp)}`)
        } else if (type === 2) {
          const local = streams.get(streamId)
          if (local) local.write(payload)
        } else if (type === 3) {
          const local = streams.get(streamId)
          if (local) { streams.delete(streamId); local.destroy() }
        }
      }
    })
    const done = () => {
      for (const l of streams.values()) l.destroy()
      streams.clear()
      console.log('[tunnel] disconnected - retry in 5s')
      setTimeout(run, 5000)
    }
    sock.once('close', done)
    sock.once('error', (e) => console.log('[tunnel] socket error', e.code))
  })
}
run()
