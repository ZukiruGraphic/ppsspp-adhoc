#!/usr/bin/env node
// Runs in Termux on zukiru's phone (node forwarder.js). PPSSPP always
// dials server ports 27312 (adhoc) + 27313 (relay) and cannot take a
// custom port, while Railway TCP proxies use random external ports.
// This listens on 27312/27313 locally and forwards to the Railway proxy
// endpoints, so in PPSSPP zukiru sets server address = localhost with
// Relay server mode checked, built-in adhoc server OFF.
// Env/args: ADHOC_TARGET=host:port RELAY_TARGET=host:port
const net = require('net')

function parseTarget (v, name) {
  const i = (v || '').lastIndexOf(':')
  if (i < 0) { console.error(`set ${name}=host:port`); process.exit(1) }
  return { host: v.slice(0, i), port: Number(v.slice(i + 1)) }
}
const adhoc = parseTarget(process.env.ADHOC_TARGET, 'ADHOC_TARGET')
const relay = parseTarget(process.env.RELAY_TARGET, 'RELAY_TARGET')

function forward (listenPort, target) {
  net.createServer((client) => {
    client.setNoDelay(true)
    const upstream = net.connect(target.port, target.host)
    upstream.setNoDelay(true)
    client.pipe(upstream)
    upstream.pipe(client)
    const done = () => { client.destroy(); upstream.destroy() }
    client.on('error', done)
    upstream.on('error', (e) => { console.log(`[fwd] ${listenPort} upstream error`, e.code); done() })
  }).listen(listenPort, '127.0.0.1', () => console.log(`[fwd] 127.0.0.1:${listenPort} -> ${target.host}:${target.port}`))
}
forward(27312, adhoc)
forward(27313, relay)
