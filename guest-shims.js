/**
 * Guest-side shims for the root channel.
 *
 * Installs `dsh-root` and `sudo` into the Ubuntu environment. They do NOT
 * execute anything locally: each call is sent to the Android root daemon as a
 * direct command, so the same review service (strict / loose / none + payment
 * guard) runs before anything happens. There is no sidestep around review.
 *
 * Files written:
 *   /var/lib/dsh-root/bridge.json  (0600, daemon port + token)
 *   /usr/local/bin/dsh-root        (node client; exec / read / write / list / stat / info)
 *   /usr/local/bin/sudo            (shim -> dsh-root exec)
 *
 * Existing foreign files with the same names are left untouched (and the
 * install reports a conflict) so nothing of the user's is clobbered.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'

const MARK = 'managed by android-root-shell'
const BIN_DIR = '/usr/local/bin'
const STATE_DIR = '/var/lib/dsh-root'
const BRIDGE_FILE = `${STATE_DIR}/bridge.json`
const DSH_ROOT = `${BIN_DIR}/dsh-root`
const SUDO = `${BIN_DIR}/sudo`

const DSH_ROOT_SCRIPT = `#!/usr/bin/env node
// ${MARK} (dsh-root shim)
'use strict'
const fs = require('fs')
const net = require('net')
const CFG = '${BRIDGE_FILE}'
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8')) } catch (e) { return null }
}
function quote(s) { return "'" + String(s).replace(/'/g, "'\\\\''") + "'" }
function send(command) {
  return new Promise((resolve) => {
    const cfg = readConfig()
    if (!cfg || !cfg.port || !cfg.token) {
      resolve({ code: 97, output: 'dsh-root: bridge config missing (${BRIDGE_FILE})\\n' })
      return
    }
    const socket = net.connect({ host: '127.0.0.1', port: cfg.port })
    const chunks = []
    let size = 0
    let done = false
    const timerMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 300000
    const finish = (extra) => {
      if (done) return
      done = true
      try { socket.destroy() } catch (e) {}
      const raw = Buffer.concat(chunks).toString('utf8')
      const m = /\\n?__ROOTD_EXIT__(-?\\d+)\\s*$/.exec(raw)
      const output = (m === null ? raw : raw.slice(0, m.index)).replace(/^\\n/, '')
      resolve({ code: m === null ? -1 : Number(m[1]), output, ...extra })
    }
    const timer = setTimeout(() => finish({ timedOut: true }), timerMs)
    socket.setTimeout(timerMs)
    socket.on('connect', () => socket.write(cfg.token + '\\n' + Buffer.from(command, 'utf8').toString('base64') + '\\n'))
    socket.on('data', (d) => {
      size += d.length
      if (size > 64 * 1024 * 1024) { finish({ error: 'output too large' }); return }
      chunks.push(d)
    })
    socket.on('timeout', () => finish({ timedOut: true }))
    socket.on('error', (e) => { clearTimeout(timer); finish({ error: String(e.code || e.message), code: -1 }) })
    socket.on('end', () => { clearTimeout(timer); finish({}) })
    socket.on('close', () => { clearTimeout(timer); finish({}) })
  })
}
function printResult(r) {
  if (r.output) process.stdout.write(r.output)
  if (r.error) process.stderr.write('dsh-root: ' + r.error + '\\n')
  if (r.timedOut) process.stderr.write('dsh-root: timed out\\n')
}
async function main() {
  const args = process.argv.slice(2)
  const cmd = args[0] || 'info'
  if (cmd === 'info') {
    const cfg = readConfig()
    console.log('dsh-root: Android root via the DSH root daemon' + (cfg ? ' (127.0.0.1:' + cfg.port + ')' : ' (bridge config missing)'))
    console.log('review: every command is reviewed by the root daemon review service before it runs;')
    console.log('        in strict/loose a brick-risk command is refused, and a high-risk one may need the android_root tool card.')
    console.log('usage: dsh-root exec <command> | read <path> | write <path> | list <path> | stat <path>')
    return 0
  }
  if (cmd === 'exec') {
    const command = args.slice(1).join(' ')
    if (!command.trim()) { console.error('dsh-root: empty command'); return 2 }
    const r = await send(command)
    printResult(r)
    return r.code
  }
  if (cmd === 'read' || cmd === 'list' || cmd === 'stat' || cmd === 'write') {
    const target = args[1]
    if (!target) { console.error('dsh-root ' + cmd + ': missing path'); return 2 }
    const p = quote(target)
    if (cmd === 'list') { const r = await send('ls -la -- ' + p); printResult(r); return r.code }
    if (cmd === 'stat') { const r = await send('stat -- ' + p + ' 2>&1'); printResult(r); return r.code }
    if (cmd === 'read') {
      const r = await send('base64 -- ' + p)
      if (r.code === 0) process.stdout.write(Buffer.from(r.output.replace(/\\s+/g, ''), 'base64'))
      else printResult(r)
      return r.code
    }
    const data = fs.readFileSync(0)
    const b64 = data.toString('base64')
    const r = await send('printf %s ' + quote(b64) + ' | base64 -d > ' + p)
    printResult(r)
    return r.code
  }
  console.error('dsh-root: unknown command ' + cmd)
  return 2
}
main().then((code) => process.exit(typeof code === 'number' ? code : 0)).catch((e) => {
  console.error('dsh-root: ' + (e && e.message ? e.message : e))
  process.exit(1)
})
`

const SUDO_SCRIPT = `#!/bin/sh
# ${MARK} (sudo shim -> dsh-root exec)
exec /usr/local/bin/dsh-root exec "$@"
`

const foreign = (file) => {
  if (!existsSync(file)) return false
  try {
    return !readFileSync(file, 'utf8').includes(MARK)
  } catch {
    return true
  }
}

/** Install (or refresh) the shims. Returns { installed, reason? }. */
export function installGuestShims({ port, token, timeoutMs = 300000 }) {
  if (foreign(DSH_ROOT) || foreign(SUDO)) {
    return { installed: false, reason: 'a /usr/local/bin/dsh-root or sudo file exists that this plugin did not create' }
  }
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
    try { chmodSync(STATE_DIR, 0o700) } catch {}
    writeFileSync(BRIDGE_FILE, `${JSON.stringify({ port, token, timeoutMs })}\n`, { mode: 0o600 })
    try { chmodSync(BRIDGE_FILE, 0o600) } catch {}
    writeFileSync(DSH_ROOT, DSH_ROOT_SCRIPT, { mode: 0o755 })
    writeFileSync(SUDO, SUDO_SCRIPT, { mode: 0o755 })
    try { chmodSync(DSH_ROOT, 0o755) } catch {}
    try { chmodSync(SUDO, 0o755) } catch {}
    return { installed: true }
  } catch (error) {
    return { installed: false, reason: String(error?.message ?? error) }
  }
}

/** Remove only the files this plugin created. */
export function removeGuestShims() {
  for (const file of [DSH_ROOT, SUDO]) {
    try {
      if (existsSync(file) && readFileSync(file, 'utf8').includes(MARK)) rmSync(file, { force: true })
    } catch {}
  }
  try { rmSync(BRIDGE_FILE, { force: true }) } catch {}
  try { rmdirSync(STATE_DIR) } catch {}
}
