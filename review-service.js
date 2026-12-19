/**
 * Review service for the Android root daemon.
 *
 * The daemon calls this service over loopback before executing any command, so
 * commands sent straight to the daemon (with only the token) pass the same
 * review as commands sent through the android_root tool.
 *
 * Three review templates (config `reviewMode`):
 *   none   - no review. The direct channel is fully open.
 *   strict - the offline regex is a hard floor: the AI may add risk but can
 *            never downgrade a regex high-risk hit. Direct calls are refused
 *            when either the regex or the AI flags risk (the user then confirms
 *            through the tool).
 *   loose  - the AI verdict replaces the regex verdict (the original behavior);
 *            the AI may downgrade a regex hit. Direct calls are refused only
 *            when the final verdict is high-risk.
 *
 * Wire protocol (one TCP connection per review, loopback only):
 *   <- "<token>\n<ref or empty>\n<base64(command)>\n"
 *   -> "ALLOW\n" or "DENY <reason>\n"
 * A non-empty ref is a one-time ticket issued by the android_root tool after
 * its own review and user confirmation; the daemon presents it here and the
 * ticket is consumed. Direct callers cannot mint one.
 */
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { reviewCommand, fastSafeReadOnly } from './risk.js'
import { paymentRefusal } from './payment-guard.js'

const MAX_BYTES = 2 * 1024 * 1024
const REF_TTL_MS = 120_000
const READY_COMMAND = 'echo __DSH_ROOTD_READY__'

/** Collapse a reason into one line the daemon can send back to the client. */
export function oneLine(reason, limit = 600) {
  const text = String(reason ?? '').replace(/[\r\n\t]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * @param options - service dependencies (all closures so live state is read).
 * @returns the review service handle.
 */
export function createReviewService({ port, token, allowDirect, allowBrickRisk, getMode, isTrusted, getTurnPolicy, askRegex, askNormal, aiReview, audit, log }) {
  const refs = new Map()

  const cleanRefs = () => {
    const now = Date.now()
    for (const [key, value] of refs) {
      if (value.expiresAt <= now) refs.delete(key)
    }
  }

  /** The tool path calls this after its own review and consent, right before running the command. */
  const issueRef = (command) => {
    cleanRefs()
    const ref = randomBytes(16).toString('hex')
    refs.set(ref, { command, expiresAt: Date.now() + REF_TTL_MS })
    return ref
  }

  const modeOf = () => {
    const mode = getMode()
    return mode === 'none' || mode === 'loose' || mode === 'strict' ? mode : 'strict'
  }

  /** Decide a direct call (no ref): trust -> direct switch -> payment -> grants -> mode review. */
  const decideDirect = async (command) => {
    if (!isTrusted()) {
      return {
        allow: false, reviewedBy: 'none', risk: 'none',
        reason: '插件代码或设置已变更，尚未确认信任：请先用 android_root 工具确认「插件已更改」信任卡片'
      }
    }
    if (!allowDirect) {
      return { allow: false, reviewedBy: 'none', risk: 'none', reason: '直连未开启：请使用 android_root 工具（会弹出确认卡片）' }
    }
    const payment = paymentRefusal(command)
    if (payment !== null) {
      return { allow: false, reviewedBy: 'payment', risk: 'high', reason: payment.reason }
    }
    const mode = modeOf()
    if (mode === 'custom') {
      return { allow: false, reviewedBy: 'none', risk: 'none', reason: '自定义模板请使用 android_root 工具执行，直连和 shim 暂不接入自定义配置' }
    }
    if (fastSafeReadOnly(command)) {
      return { allow: true, reviewedBy: 'fast', risk: 'none', review: '本地快速审查：只读命令' }
    }
    const policy = typeof getTurnPolicy === 'function' ? getTurnPolicy() : { allowRegex: false, noReview: false }
    // "Disable review this turn" exists only in the none template. Strict/loose
    // must never skip review, even if a stale/noReview grant somehow exists.
    if (policy.noReview === true && mode === 'none') {
      return { allow: true, reviewedBy: 'user', risk: 'none', review: '本轮不启用审查（支付保护仍生效）' }
    }
    // Without a usable AI review, strict/loose fall back to the expanded regex
    // scope (same as none): regex-only review with the larger pattern set.
    let aiPre = null
    let staticReview
    if (mode === 'none') {
      staticReview = reviewCommand(command, { expanded: true })
    } else {
      aiPre = await aiReview(command)
      staticReview = reviewCommand(command, { expanded: aiPre === null })
    }
    const ask = async (aiText) => {
      if (typeof askRegex !== 'function') return null
      try {
        return await askRegex({ command, staticReview, aiText: aiText ?? null, mode })
      } catch (error) {
        log?.(`review service: ask card failed: ${String(error?.message ?? error)}`)
        return null
      }
    }
    if (mode === 'none') {
      // none: no AI/risk gating, only the expanded regex needs a user click.
      if (staticReview.risk !== 'high') {
        return { allow: true, reviewedBy: 'none', risk: 'none', review: '审查模板：无（未做 AI 审查，正则未命中）' }
      }
      if (policy.allowRegex === true) {
        return { allow: true, reviewedBy: 'user', risk: 'high', brick: staticReview.brick === true, review: '本轮皆允许正则' }
      }
      const aiVerdict = await aiReview(command)
      const choice = await ask(aiVerdict?.review ?? null)
      if (choice === '允许一次正则' || choice === '本轮皆允许正则' || choice === '本轮不启用审查') {
        return { allow: true, reviewedBy: 'user', risk: staticReview.risk, brick: staticReview.brick === true, review: `用户确认正则命中：${choice}` }
      }
      return {
        allow: false, reviewedBy: 'regex', risk: 'high', brick: staticReview.brick === true,
        reason: `无审查模板：正则命中（${staticReview.reasons.join('；') || '内嵌脚本无法确认'}），需要用户确认；直连弹卡未完成或已取消，请改用 android_root 工具再试`
      }
    }
    const aiVerdict = aiPre
    const brick = staticReview.brick || aiVerdict?.brick === true
    if (brick) {
      return { allow: false, reviewedBy: staticReview.brick ? 'regex' : 'ai', risk: 'high', brick: true, reason: '可能导致无法开机：直接拒绝' }
    }
    if (aiVerdict === null) {
      // No usable AI review: expanded regex is the only reviewer; a non-brick
      // regex hit gets the same regex confirmation card as none.
      if (staticReview.risk !== 'high') {
        return { allow: true, reviewedBy: 'regex', risk: 'none', review: staticReview.review }
      }
      if (policy.allowRegex === true) {
        return { allow: true, reviewedBy: 'user', risk: 'none', review: '本轮皆允许正则' }
      }
      const choice = await ask(null)
      if (choice === '允许一次正则' || choice === '本轮皆允许正则' || (mode === 'none' && choice === '本轮不启用审查')) {
        return { allow: true, reviewedBy: 'user', risk: staticReview.risk, brick: false, review: `用户确认正则命中：${choice}` }
      }
      return {
        allow: false, reviewedBy: 'regex', risk: 'high',
        reason: `没有可用的 AI 审查：正则命中（${staticReview.reasons.join('；') || '内嵌脚本无法确认'}），需要用户确认；直连弹卡未完成或已取消，请改用 android_root 工具再试`
      }
    }
    // AI review is available: in strict/loose regex hits alone no longer gate.
    if (aiVerdict.risk === 'high') {
      if (mode === 'strict') {
        return {
          allow: false, reviewedBy: 'ai', risk: 'high',
          reason: `严格审查：AI 判定高风险（${aiVerdict.reasons.join('；')}）：请改用 android_root 工具（allowBrickRisk=true 时可由你确认）`
        }
      }
      // Loose: a previous high-risk turn grant skips the card.
      if (policy.allowHighRisk === true) {
        return { allow: true, reviewedBy: 'user', risk: 'high', review: '本轮允许高风险命令' }
      }
      // Loose: let the user confirm on the normal (risky) card.
      const askCard = typeof askNormal === 'function' ? askNormal : null
      if (askCard === null) {
        return { allow: false, reviewedBy: 'ai', risk: 'high', reason: `宽松审查：AI 判定高风险（${aiVerdict.reasons.join('；')}）：直连弹卡不可用，请改用 android_root 工具再试` }
      }
      let choice = null
      try {
        choice = await askCard({ command, review: aiVerdict })
      } catch (error) {
        log?.(`review service: normal card failed: ${String(error?.message ?? error)}`)
      }
      if (choice === '本轮允许' || choice === '允许一次') {
        return { allow: true, reviewedBy: 'user', risk: 'high', review: `用户确认高风险：${choice}` }
      }
      return {
        allow: false, reviewedBy: 'ai', risk: 'high',
        reason: `宽松审查：AI 判定高风险（${aiVerdict.reasons.join('；')}），需要用户确认；直连弹卡未完成或已取消，请改用 android_root 工具再试`
      }
    }
    return { allow: true, reviewedBy: aiVerdict.source ?? 'ai', risk: 'none', review: aiVerdict.review }
  }

  const respond = (socket, text) => {
    try {
      socket.end(`${text}\n`)
    } catch {}
  }

  const server = net.createServer((socket) => {
    let buffer = ''
    let lines = []
    let handled = false
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      if (handled) return
      buffer += chunk
      if (buffer.length > MAX_BYTES) {
        handled = true
        respond(socket, 'DENY 审查请求过大')
        return
      }
      let index
      while ((index = buffer.indexOf('\n')) >= 0 && lines.length < 3) {
        lines.push(buffer.slice(0, index))
        buffer = buffer.slice(index + 1)
      }
      if (lines.length < 3) return
      handled = true
      const [header, ref, encoded] = lines
      if (token === '' || header !== token) {
        respond(socket, 'DENY 审查认证失败')
        return
      }
      const command = Buffer.from(encoded, 'base64').toString('utf8')
      if (command === READY_COMMAND) {
        respond(socket, 'ALLOW')
        return
      }
      if (ref !== '') {
        cleanRefs()
        const ticket = refs.get(ref)
        if (ticket === undefined || ticket.command !== command) {
          respond(socket, 'DENY 审查票据无效或已过期，请改用 android_root 工具')
          return
        }
        refs.delete(ref)
        respond(socket, 'ALLOW')
        return
      }
      const mode = modeOf()
      const reviewStarted = Date.now()
      decideDirect(command).then((verdict) => {
        const reviewMs = Date.now() - reviewStarted
        const reason = verdict.allow ? '' : oneLine(verdict.reason)
        if (!verdict.allow) {
          audit({
            source: 'direct', decision: 'direct-deny', mode, command,
            risk: verdict.risk, brick: verdict.brick === true, reviewedBy: verdict.reviewedBy, reason, reviewMs
          })
        } else {
          audit({
            source: 'direct', decision: 'direct-allow', mode, command,
            risk: verdict.risk, brick: verdict.brick === true, reviewedBy: verdict.reviewedBy,
            reviewText: verdict.review, reviewMs
          })
        }
        respond(socket, verdict.allow ? 'ALLOW' : `DENY ${reason}`)
      }).catch((error) => {
        log?.(`review service: ${String(error?.message ?? error)}`)
        respond(socket, 'DENY 审查服务内部错误（fail-closed）')
      })
    })
    socket.on('end', () => {})
  })

  let started = false
  const start = () => {
    if (started) return
    started = true
    server.on('error', (error) => log?.(`review service listen failed: ${String(error?.message ?? error)}`))
    server.listen(port, '127.0.0.1')
  }
  const close = () => {
    try {
      server.close()
    } catch {}
  }

  return { start, close, issueRef, modeOf }
}
