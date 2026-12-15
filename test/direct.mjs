// Direct/shim review-service tests (no tool call): trust, payment, cards, grants, new strict/loose semantics.
import net from 'node:net'
import { createReviewService } from '../review-service.js'
let mode = 'strict'
let trusted = true
let aiOn = true
let policy = { allowRegex: false, noReview: false }
let regexChoice = null
let normalChoice = null
let askedRegex = 0
let askedNormal = 0
const aiReview = async (cmd) => {
  if (!aiOn) return null
  if (cmd.includes('AIBRICK')) return { brick: true, risk: 'high', reasons: ['ai brick'], review: 'AI: brick', source: 'ai' }
  if (cmd.includes('AIHIGH')) return { brick: false, risk: 'high', reasons: ['ai high'], review: 'AI: high risk', source: 'ai' }
  return { brick: false, risk: 'none', reasons: [], review: 'AI: safe', source: 'ai' }
}
const svc = createReviewService({
  port: 48390, token: 'testtoken', allowDirect: true, allowBrickRisk: false,
  getMode: () => mode, isTrusted: () => trusted, getTurnPolicy: () => policy,
  askRegex: async () => { askedRegex += 1; return regexChoice },
  askNormal: async () => { askedNormal += 1; return normalChoice },
  aiReview, audit: () => {}, log: () => {}
})
svc.start()
await new Promise((r) => setTimeout(r, 200))
const ask = (cmd) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port: 48390 })
  let out = ''
  s.setEncoding('utf8')
  s.on('connect', () => s.write(`testtoken\n\n${Buffer.from(cmd).toString('base64')}\n`))
  s.on('data', (d) => { out += d })
  s.on('end', () => resolve(out.trim()))
  s.on('error', (e) => resolve('ERR ' + e.message))
  setTimeout(() => { try { s.destroy() } catch {}; resolve(out.trim() || 'TIMEOUT') }, 5000)
})
let failures = 0
const check = (name, got, want) => {
  const ok = typeof got === 'string' ? (want ? got.startsWith('DENY') : got === 'ALLOW') : got === want
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} => ${String(got).slice(0, 90)}`)
}
mode = 'strict'; aiOn = true; regexChoice = null
check('strict AI: regex hit + AI safe -> ALLOW (no regex card)', await ask('echo $(date)'), false)
check('strict AI: no regex card asked', askedRegex === 0, true)
check('strict AI: AI high -> DENY', await ask('echo AIHIGH'), true)
check('strict AI: brick -> DENY', await ask('rm -rf /system'), true)
check('strict AI: no cards asked for AI high/brick', askedNormal === 0 && askedRegex === 0, true)
mode = 'loose'; aiOn = true
check('loose AI: regex hit + AI safe -> ALLOW', await ask('echo $(date)'), false)
normalChoice = '允许一次'
check('loose AI: AI high -> normal card allows', await ask('echo AIHIGH'), false)
check('loose AI: normal card asked', askedNormal === 1, true)
normalChoice = null
check('loose AI: AI high + cancel -> DENY', await ask('echo AIHIGH'), true)
check('loose AI: brick -> DENY', await ask('rm -rf /system'), true)
aiOn = false; mode = 'strict'; regexChoice = '允许一次正则'
check('strict no-AI: settings put -> regex card allows', await ask('settings put system foo 1'), false)
check('strict no-AI: regex card asked', askedRegex === 1, true)
check('strict no-AI: echo hi -> ALLOW', await ask('echo hi'), false)
check('strict no-AI: brick -> DENY', await ask('rm -rf /system'), true)
mode = 'loose'; regexChoice = null
check('loose no-AI: settings put + cancel -> DENY', await ask('settings put system foo 2'), true)
regexChoice = '本轮不启用审查'
check('strict no-AI: review-off label is not accepted', await ask('settings put system foo 3'), true)
aiOn = true; mode = 'none'; regexChoice = '允许一次正则'
check('none: settings put -> regex card allows', await ask('settings put system foo 1'), false)
regexChoice = null
check('none: regex hit + cancel -> DENY', await ask('pm uninstall com.foo'), true)
mode = 'loose'; aiOn = true; policy = { allowRegex: false, noReview: true }; normalChoice = null
check('loose: noReview grant is ignored (AI high still asks and cancels)', await ask('echo AIHIGH'), true)
policy = { allowRegex: false, noReview: true }
mode = 'none'
check('none: noReview grant -> ALLOW', await ask('rm -rf /system'), false)
check('none: payment still DENY', await ask('cat /data/data/cmb.pb/x'), true)
policy = { allowRegex: false, noReview: false }
trusted = false
check('untrusted -> DENY', await ask('echo hi'), true)
console.log(failures === 0 ? 'ALL PASS (direct)' : `${failures} FAILURES (direct)`, 'regexCards:', askedRegex, 'normalCards:', askedNormal)
svc.close()
process.exit(failures === 0 ? 0 : 1)
