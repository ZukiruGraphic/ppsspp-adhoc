#!/usr/bin/env node
// Local proof: dummy adhoc+relay servers echo "src=<ip> port=<p> <data>".
// Starts agent.js + tunnel-client.js, then connects two fake players from
// different source IPs (127.0.0.1 and 127.0.0.9) to agent adhoc+relay
// ports and asserts the dummy server sees distinct loopback aliases
// (127.0.0.2 / 127.0.0.3), same alias across both ports per player.
const net = require('net')
const { spawn } = require('child_process')

const env = { ...process.env, RELAY_TOKEN: 'test-token', NO_PROXY_CONNECT: '1' }
const procs = []
function start (file, extra) {
  const p = spawn('node', [file], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  p.stdout.on('data', (d) => process.stdout.write(`[${file}] ${d}`))
  p.stderr.on('data', (d) => process.stdout.write(`[${file}!] ${d}`))
  procs.push(p)
  return p
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function dummy (port) {
  return new Promise((resolve) => {
    net.createServer((s) => {
      s.on('data', (d) => s.write(`src=${s.remoteAddress} port=${port} ${d}`))
    }).listen(port, '127.0.0.1', resolve)
  })
}
function ask (port, localAddress, msg) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ port, host: '127.0.0.1', localAddress })
    s.once('error', reject)
    s.once('connect', () => s.write(msg))
    s.once('data', (d) => { s.destroy(); resolve(d.toString()) })
    setTimeout(() => reject(new Error('timeout port ' + port)), 5000)
  })
}

;(async () => {
  await dummy(27312)
  await dummy(27313)
  start('agent.js', { CONTROL_PORT: '39323', ADHOC_PORT: '37312', RELAY_PORT: '37313' })
  await sleep(500)
  start('tunnel-client.js', { AGENT_PORT: '39323' })
  await sleep(800)
  const a1 = await ask(37312, '127.0.0.1', 'hello-adhoc-A')
  const a2 = await ask(37313, '127.0.0.1', 'hello-relay-A')
  const b1 = await ask(37312, '127.0.0.9', 'hello-adhoc-B')
  const b2 = await ask(37313, '127.0.0.9', 'hello-relay-B')
  console.log('A adhoc:', a1)
  console.log('A relay:', a2)
  console.log('B adhoc:', b1)
  console.log('B relay:', b2)
  const src = (s) => s.match(/src=(\S+)/)[1]
  const ok = src(a1) === '127.0.0.2' && src(a2) === '127.0.0.2' &&
    src(b1) === '127.0.0.3' && src(b2) === '127.0.0.3' &&
    a1.includes('hello-adhoc-A') && b2.includes('hello-relay-B')
  console.log(ok ? 'TEST PASS: distinct source IPs, same alias per player across adhoc+relay' : 'TEST FAIL')
  procs.forEach((p) => p.kill())
  process.exit(ok ? 0 : 1)
})().catch((e) => { console.error('TEST FAIL', e); procs.forEach((p) => p.kill()); process.exit(1) })
