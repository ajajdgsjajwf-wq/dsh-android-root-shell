// Tool-path tests with a mock root daemon and a mock OpenAI-compatible reviewer.
import net from 'node:net'
import http from 'node:http'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
const mode = process.argv[2] || 'strict'
const base = { strict: 48360, loose: 48370, none: 48380 }[mode]
const [PORT, REVIEW_PORT, AI_PORT] = [base, base + 1, base + 2]
const HOME = `/tmp/dsh-root-shell-test-${mode}`
process.env.DSH_HOME = HOME
rmSync(HOME, { recursive: true, force: true })
mkdirSync(HOME, { recursive: true })
writeFileSync(`${HOME}/android-root-shell.trusted.json`, JSON.stringify({ fingerprint: 'stale', trustedAt: 0 }))
let failures = 0
const check = (name, ok) => { if (!ok) failures += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`) }
const daemonRecords = []
const daemonServer = net.createServer((socket) => {
  let buffer = ''; let lines = []; let done = false
  socket.setEncoding('utf8')
  socket.on('data', (d) => {
    if (done) return
    buffer += d
    let i
    while ((i = buffer.indexOf('\n')) >= 0 && lines.length < 3) { lines.push(buffer.slice(0, i)); buffer = buffer.slice(i + 1) }
    if (lines.length < 2) return
    let ref = '', encoded = lines[1]
    if (lines[1].startsWith('ref ')) {
      if (lines.length < 3) return
      ref = lines[1].slice(4); encoded = lines[2]
    }
    done = true
    const command = Buffer.from(encoded, 'base64').toString('utf8')
    daemonRecords.push({ ref, command })
    const out = command === 'echo __DSH_ROOTD_READY__' ? '__DSH_ROOTD_READY__' : `MOCK:${command}`
    socket.end(`${out}\n\n__ROOTD_EXIT__0\n`)
  })
  socket.on('error', () => {})
})
await new Promise((r) => daemonServer.listen(PORT, '127.0.0.1', r))
const aiServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let cmd = ''
    try { cmd = JSON.parse(body).messages[1].content } catch {}
    let verdict = { brick: false, risk: 'none', reason: 'test: safe' }
    if (cmd.includes('AIBRICK')) verdict = { brick: true, risk: 'high', reason: 'test: brick' }
    else if (cmd.includes('AIHIGH')) verdict = { brick: false, risk: 'high', reason: 'test: high risk' }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }))
  })
})
await new Promise((r) => aiServer.listen(AI_PORT, '127.0.0.1', r))
const { apply } = await import('../index.js')
const agent = { id: 'agent1', session: { id: 'sess-1' } }
let currentTurn = 1
const queue = []
const asks = []
const tools = []
const ctx = {
  logger: { warn: () => {} },
  get: (name) => (name === 'agents'
    ? { turnBoundaryOf: () => ({ openTurnStartSeq: currentTurn }), roots: () => [agent], get: (id) => (id === 'agent1' ? agent : undefined) }
    : undefined),
  userQuestions: {
    ask: async ({ questions }) => {
      const q = questions[0]
      asks.push({ header: q.header, options: (q.options ?? []).map((o) => o.label), detail: q.detail })
      return { answers: [{ selected: [queue.shift() ?? '取消'] }] }
    }
  },
  tools: { register: (def) => { tools.push(def); return () => {} } },
  effect: (fn) => { fn() }
}
apply(ctx, {
  port: PORT, token: 'test-token', allowBrickRisk: false, reviewMode: mode,
  allowDirect: true, reviewPort: REVIEW_PORT, guestShims: false,
  timeoutMs: 5000, maxOutputBytes: 100000, stateFile: `${HOME}/enabled`, startTimeoutMs: 2000,
  stopDaemonOnDisable: false,
  aiReview: { enabled: true, baseUrl: `http://127.0.0.1:${AI_PORT}`, apiKey: 'test', model: 'mock', timeoutMs: 2000 }
})
const run = async (command, labels = []) => {
  queue.push(...labels)
  const beforeD = daemonRecords.length, beforeA = asks.length
  const r = await tools[0].execute({ command }, { agent })
  return {
    r,
    ran: daemonRecords.slice(beforeD).some((x) => x.command === command),
    cards: asks.slice(beforeA),
  }
}
if (mode === 'strict') {
  let x = await run('echo hello', ['信任新版本'])
  check('strict: trust card then runs', x.cards.length === 1 && x.cards[0].header === '插件已变更' && x.ran && !x.r.refused)
  x = await run('echo $(date)', ['允许一次'])
  check('strict: regex hit without AI card gets normal card', x.cards.length === 1 && x.cards[0].header === 'Root 授权' && x.cards[0].options.includes('本轮默认同意') && !x.cards[0].options.includes('本轮不启用审查') && x.ran)
  x = await run('echo $(date)', ['本轮默认同意'])
  check('strict: turn consent then normal card', x.cards.length === 1 && x.cards[0].header === 'Root 授权' && x.ran)
  x = await run('setprop persist.x 1')
  check('strict: AI-safe regex hit runs without card in turn', x.cards.length === 0 && x.ran)
  x = await run('echo AIHIGH')
  check('strict: AI high is refused without card', x.cards.length === 0 && x.r.refused)
  x = await run('rm -rf /system')
  check('strict: brick is refused without card', x.cards.length === 0 && x.r.refused)
} else if (mode === 'loose') {
  let x = await run('echo hello', ['信任新版本'])
  check('loose: trust card then runs', x.cards.length === 1 && x.ran)
  x = await run('echo $(date)', ['本轮默认同意'])
  check('loose: regex hit gets normal card', x.cards.length === 1 && x.cards[0].header === 'Root 授权' && x.ran)
  x = await run('echo AIHIGH', ['允许一次'])
  check('loose: AI high gets risky normal card without review-off option', x.cards.length === 1 && x.cards[0].header === 'Root 授权' && !x.cards[0].options.includes('本轮默认同意') && !x.cards[0].options.includes('本轮不启用审查') && x.ran)
  x = await run('rm -rf /system')
  check('loose: brick is refused', x.cards.length === 0 && x.r.refused)
  x = await run('echo AIHIGH', ['本轮不启用审查'])
  check('loose: no-review label is not accepted', x.cards.length === 1 && x.r.refused && !x.ran)
  x = await run('echo AIHIGH', ['取消'])
  check('loose: risky card cancel refuses', x.cards.length === 1 && x.r.refused && !x.ran)
} else {
  let x = await run('echo hello', ['信任新版本'])
  check('none: trust card then runs', x.cards.length === 1 && x.ran)
  x = await run('settings put system foo 1', ['允许一次正则'])
  check('none: expanded regex opens regex card with review-off option', x.cards.length === 1 && x.cards[0].header === 'Root 正则确认' && x.cards[0].options.includes('本轮不启用审查') && x.ran)
  x = await run('echo $(date)', ['本轮皆允许正则'])
  check('none: allow regex this turn', x.cards.length === 1 && x.ran)
  x = await run('pm uninstall com.foo')
  check('none: turn regex grant applies', x.cards.length === 0 && x.ran)
  x = await run('cp -r /data/data /sdcard/x')
  check('none: payment guard still blocks', x.cards.length === 0 && x.r.refused)
  currentTurn = 2
  x = await run('settings put system foo 2', ['本轮不启用审查'])
  check('none: no-review choice', x.cards.length === 1 && x.ran)
  x = await run('rm -rf /system')
  check('none: no-review skips brick', x.cards.length === 0 && x.ran)
}
console.log(failures === 0 ? `ALL PASS (${mode})` : `${failures} FAILURES (${mode})`)
process.exit(failures === 0 ? 0 : 1)
