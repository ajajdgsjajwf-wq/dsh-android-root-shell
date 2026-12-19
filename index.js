/**
 * Android root shell tool.
 *
 * The engine runs inside proot and cannot reach Android's `su`. This plugin
 * instead talks to a small root daemon the user starts themselves from Termux
 * with `su` (see the delivery notes); the daemon binds 127.0.0.1 with a token.
 *
 * Authorization: every command shows a native card (allow once / allow for this
 * turn / cancel) unless the current turn is already allowed. When this plugin's
 * own code or settings change, the next root command first shows a "plugin
 * changed" trust card; refusing it keeps everything blocked. Each command is
 * reviewed offline for boot risk; commands that look like partition writes or
 * system-file deletion are refused by default.
 *
 * Nothing here changes root visibility: no Magisk module, no mount or property
 * change. The artifacts are one boot script, one root-only daemon, a token and
 * an audit log.
 */

import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewCommand, formatMatches, fastSafeReadOnly } from './risk.js'
import { createAiReviewer } from './ai-review.js'
import { runRootCommand } from './rootd.js'
import { createReviewService } from './review-service.js'
import { paymentRefusal } from './payment-guard.js'
import { installGuestShims, removeGuestShims } from './guest-shims.js'

export const name = 'android-root-shell'

/** Tool registry and the native confirmation cards. */
export const inject = ['tools', 'userQuestions']

const HOME = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh')
const LOG_PATH = join(HOME, 'android-root-shell.log')
const TRUST_PATH = join(HOME, 'android-root-shell.trusted.json')
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))

const APPROVAL_OPTIONS = ['允许一次', '本轮默认同意', '本轮允许', '取消']

const CUSTOM_FEATURES = [
  { key: 'ai', title: 'AI 审查', desc: '使用 AI 判断砖类和高风险' },
  { key: 'regex', title: '正则审查', desc: '使用本地正则检查危险命令' },
  { key: 'brick', title: '砖类拒绝', desc: '可能导致无法开机的命令直接拒绝' },
  { key: 'highRisk', title: '高风险审查', desc: 'AI 或正则判高风险时处理' },
  { key: 'normalCard', title: '普通卡', desc: '普通低风险命令是否需要确认卡' },
  { key: 'highRiskCard', title: '高危卡', desc: '高风险命令是否需要确认卡' },
  { key: 'allowTurn', title: '本轮允许', desc: '卡片是否提供本轮允许' },
  { key: 'payment', title: '支付保护', desc: '拒绝支付应用数据读取' },
  { key: 'trust', title: '信任卡', desc: '插件变更后要求确认信任' },
  { key: 'fallback', title: 'AI 超时回退', desc: 'AI 失败时回退正则' },
  { key: 'fastPath', title: '本地快速路径', desc: '只读命令跳过 AI' },
  { key: 'audit', title: '审计日志', desc: '记录审查和执行结果' }
]
const CUSTOM_DEFAULTS = Object.fromEntries(CUSTOM_FEATURES.map((f) => [f.key, true]))
CUSTOM_DEFAULTS.normalCard = false
CUSTOM_DEFAULTS.allowOnce = true

const REGEX_OPTIONS = ['允许一次正则', '本轮皆允许正则', '本轮不启用审查', '取消']

/** Shared-storage switch the on-device supervisor polls: present = daemon runs. */
const DEFAULT_STATE_FLAG = '/sdcard/Download/DSH-Go/rootd/enabled'

const DESCRIPTION = [
  'Run a command in the real Android root shell (UID 0) of this phone through the user\'s own root daemon.',
  'Use it only for Android-level work the Ubuntu bash tool cannot do: /system or /data files, package manager, properties, services, Magisk/KernelSU state, device nodes.',
  'Review templates: strict (brick and AI high-risk are refused outright; AI low-risk commands follow the normal flow; regex hits no longer open a regex card when AI is available; with allowBrickRisk=true an AI high-risk verdict becomes a normal card), loose (brick is refused; an AI high-risk verdict uses a 本轮允许 card in cards+direct and a 允许一次 card in cards-only; AI low-risk follows the normal flow), none (no AI/risk review; expanded regex; only a regex hit needs a confirmation card; payment guard stays on). The root daemon asks this plugin for review before executing any command, including direct calls and the sudo/dsh-root shims. Commands judged likely to make the phone unbootable are refused outright in strict/loose, regardless of risk level. Without a usable AI API, strict/loose fall back to the expanded regex scope and a non-brick regex hit opens the regex confirmation card. Payment app data and tree-wide /data/data reads are always refused (payment guard).',
  'Features: (1) the root daemon asks this plugin for review before executing anything; tool calls, token direct calls and the sudo/dsh-root shims all go through it (fail-closed). (2) Three review templates: strict / loose / none. (3) AI review judges two things: brick (phone unbootable) and risk; in strict/loose a brick verdict is always refused; without a usable AI API every template falls back to regex-only review with the expanded none-like scope. (4) Regex confirmation card (only in none, or in strict/loose when no AI review is available): shows the matched regexes and, if the API is available, the AI risk details; options: allow once regex / allow all regex this turn / cancel; only in none is there also a disable-review-this-turn option. (5) In strict/loose with AI available, regex hits no longer need a regex card: brick and strict AI high-risk are refused, loose AI high-risk uses a normal card, and AI low-risk commands follow the normal card/turn-consent flow. In none, and in strict/loose without AI, regex hits require the user click; direct calls get the same card, and if the card cannot be shown the direct call is refused and the tool path should be used. (6) Normal (non-regex) card: allow once / allow this turn / cancel; strict/loose cannot turn review off. (7) Disable review this turn exists only on the none regex card; in none it skips the remaining regex checks for the rest of the turn (including brick-pattern hits); the payment guard still blocks. Strict and loose never offer a way to disable review. (8) Connection choice: allowDirect=false means cards only — token direct calls and the sudo/dsh-root shims are refused and the shims are removed; allowDirect=true means cards + direct: normal low-risk commands execute without a card, while high-risk commands use a 本轮允许 card; brick and payment decisions still apply. Plain read-only pipelines use a local fast path without AI. (9) Payment guard is always on. (10) Plugin or setting changes require the trust card. (11) Every decision is audited.',
  'Superuser grant: if the root manager (KernelSU / Magisk / APatch) has not granted superuser yet (DSH Go / Termux / the daemon missing from its superuser list, or a pending authorization dialog), first ask the user to tap Allow / always allow themselves. If the user explicitly permits it, use the phone-control tools to tap Allow / always allow for them; otherwise hand off to the user. Do not tap payment, login or captcha dialogs.',
  'Prerequisite check: this plugin connects to the root daemon software on 127.0.0.1:48209 (the rootd-server binary, running as .mdns-helper with root; the plugin does not need Termux at runtime). It is launched by a root manager (KernelSU / Magisk / APatch) via /data/adb/service.d/00dsh-rootd.sh or by refresh.sh. Before use, check that the daemon is installed and running (process .mdns-helper, port 48209, /sdcard/Download/DSH-Go/rootd/rootd-server + refresh.sh + enabled, boot script). If missing, help the user deploy the bundled deploy/ files following deploy/INSTALL.md; Termux (com.termux) is only needed to run su for deployment/refresh — if Termux is missing give the F-Droid/GitHub download link, do not auto-install root managers.',
  'Setup guide for the model: 1) first recommend the user connect an AI review API (config aiReview, OpenAI-compatible); with it review = regex + AI risk details, without it every template falls back to expanded regex-only review and cards show only regexes. 2) Then ask the user to choose one of the three templates: strict (recommended; brick and AI high-risk are refused outright, AI low-risk follows the normal flow; regex hits alone no longer open a regex card), loose (brick is refused, AI high-risk is confirmed on a normal card), none (no AI/risk review; expanded regex hits need one regex confirmation, payment guard stays on). If no AI is available, strict/loose fall back to the expanded regex scope and a non-brick regex hit opens the regex card. 3) Then ask the user to choose the connection method: cards only (allowDirect=false; direct token calls and the sudo/dsh-root shims are blocked) or cards + direct (allowDirect=true; direct/shim calls are still reviewed).',
  'If the root daemon is missing and the phone has an Android shell tool (A channel / Shizuku or Stellar started with root, uid 0), deploy it automatically without Termux: copy the plugin deploy files rootd-server and 00dsh-rootd.sh to /sdcard/Download/DSH-Go/rootd/, generate a random token and write it to /sdcard/Download/DSH-Go/rootd/.token with mode 600, then run sh /sdcard/Download/DSH-Go/rootd/install-a-channel.sh through the Android shell and wait for A_CHANNEL_INSTALL_OK. Then write the same token and the chosen settings into the plugin config, reload the plugin/engine, and have the user confirm the trust card on the first root call. Never print the token or API key. If the Android shell is not root but su works from it (for example an A channel running in the KernelSU domain), run su -c with the same install command through that Android shell; if su is not available, fall back to Termux su and deploy/INSTALL.md. During setup, ask the user via question cards (ask_user_question) whether to enable the AI review API, which template (strict/loose/none), and which connection method (cards only / cards + direct); never ask for an API key in a card.',
  'There is no interactive terminal and no persistent background process; the channel keeps working while the screen is off.'
].join(' ')

function readString(value, fallback) {
  return typeof value === 'string' && value !== '' ? value : fallback
}

function numberOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function apply(ctx, config) {
  const port = Math.trunc(numberOr(config?.port, 0))
  const token = typeof config?.token === 'string' ? config.token : ''
  const configured = port >= 1 && port <= 65535 && token !== ''
  const allowBrickRisk = config?.allowBrickRisk === true
  /** Review template: none (no review, open), strict (regex hard floor), loose (AI may downgrade). */
  const reviewMode = ['none', 'loose', 'strict', 'custom'].includes(config?.reviewMode) ? config.reviewMode : 'strict'
  /** Allow direct daemon calls (still reviewed); false forces the android_root tool / cards. */
  const customMode = reviewMode === 'custom'
  const customPath = join(HOME, 'android-root-shell.custom.json')
  let customFlags = { ...CUSTOM_DEFAULTS }
  let customConfigured = false
  try {
    const loaded = JSON.parse(readFileSync(customPath, 'utf8'))
    if (loaded && typeof loaded === 'object') {
      for (const f of CUSTOM_FEATURES) if (typeof loaded[f.key] === 'boolean') customFlags[f.key] = loaded[f.key]
      customConfigured = true
    }
  } catch {}
  const allowDirect = config?.allowDirect !== false
  /** Loopback port of the review service the root daemon calls before executing. */
  const reviewPort = Math.trunc(numberOr(config?.reviewPort, 48210))
  /** Install the guest sudo/dsh-root shims (both still go through the daemon review). */
  const guestShims = config?.guestShims !== false
  const timeoutMs = Math.min(3_600_000, Math.max(1000, numberOr(config?.timeoutMs, 300_000)))
  const maxOutputBytes = Math.min(64 * 1024 * 1024, Math.max(4096, numberOr(config?.maxOutputBytes, 4 * 1024 * 1024)))

  // The original file called debug() without defining it, so a failed state-flag write
  // raised a ReferenceError inside the catch block.
  const debug = (message) => {
    try {
      ctx.logger?.warn?.(`android-root-shell: ${String(message)}`)
    } catch {}
  }

  // AI brick review: null verdict (disabled / unreachable / unparseable) falls back to the
  // offline regex review, so a broken endpoint degrades to the current behaviour instead of
  // refusing every command or waving hazards through.
  const aiReview = createAiReviewer(config?.aiReview, (message) => debug(message))

  const stateFlag = readString(config?.stateFile, DEFAULT_STATE_FLAG)
  const startTimeoutMs = Math.min(30_000, Math.max(1000, numberOr(config?.startTimeoutMs, 8000)))

  if (!configured) ctx.logger?.warn?.('android-root-shell: port or token missing; the android_root tool will refuse to run')

  const writeStateFlag = () => {
    try {
      mkdirSync(stateFlag.slice(0, stateFlag.lastIndexOf('/')), { recursive: true })
      writeFileSync(stateFlag, 'enabled\n')
      return true
    } catch (error) {
      debug(`state flag write failed (${String(error?.message ?? error)})`)
      return false
    }
  }

  const removeStateFlag = () => {
    try {
      rmSync(stateFlag, { force: true })
    } catch (error) {
      debug(`state flag remove failed (${String(error?.message ?? error)})`)
    }
  }

  /** conversation id -> open turn start sequence allowed for this turn only. */
  const allowedTurns = new Map()
  /** conversation id -> { turn, agent, allowRegex, noReview, allowHighRisk } for this turn. */
  const turnGrants = new Map()
  /** Last live root agent seen in a tool call; used to show cards for direct/shim calls. */
  let lastAgent = null

  const pluginFingerprint = () => {
    const parts = [JSON.stringify(config ?? {})]
    for (const file of ['index.js', 'risk.js', 'rootd.js', 'ai-review.js', 'review-service.js', 'payment-guard.js', 'guest-shims.js']) {
      try {
        parts.push(`${file}:${statSync(join(PLUGIN_DIR, file)).mtimeMs}`)
      } catch {
        parts.push(`${file}:missing`)
      }
    }
    return createHash('sha256').update(parts.join('|')).digest('hex')
  }

  const currentFingerprint = pluginFingerprint()
  let trustPending = false
  try {
    const trusted = JSON.parse(readFileSync(TRUST_PATH, 'utf8'))
    if (trusted?.fingerprint === currentFingerprint) {
      trustPending = false
    } else {
      trustPending = true
      allowedTurns.clear()
    }
  } catch {
    try {
      writeFileSync(TRUST_PATH, JSON.stringify({ fingerprint: currentFingerprint, trustedAt: Date.now() }))
    } catch {}
  }

  const trustCurrentPlugin = () => {
    trustPending = false
    try {
      writeFileSync(TRUST_PATH, JSON.stringify({ fingerprint: currentFingerprint, trustedAt: Date.now() }))
    } catch {}
  }

  const askTrust = async (exec) => {
    const answer = await ctx.userQuestions.ask({
      questions: [{
        id: 'android-root-trust',
        header: '插件已变更',
        question: '这个 root 插件的代码或设置有变化，是否继续信任新版本？',
        detail: '只有点了「信任新版本」之后，root 命令才会继续执行；不信任则一直拒绝。',
        options: [
          { label: '信任新版本', description: '允许更新后的插件继续使用，并放行这一条命令' },
          { label: '取消', description: '保持拒绝，直到你再次确认' }
        ]
      }],
      ...(exec.agent === undefined ? {} : { agent: exec.agent }),
      signal: exec.signal
    })
    const item = answer?.answers?.[0]
    const choice = (item?.selected?.[0] ?? item?.custom ?? '').trim()
    return choice === '信任新版本'
  }

  const turnToken = (agent) => {
    try {
      return ctx.get('agents')?.turnBoundaryOf?.(agent.session)?.openTurnStartSeq ?? null
    } catch {
      return null
    }
  }

  const grantKey = (agent) => agent?.session?.id ?? agent?.id ?? ''

  const liveRoots = () => {
    try {
      return ctx.get('agents')?.roots?.() ?? []
    } catch {
      return []
    }
  }

  /** Pick the live root agent a direct/shim call should ask (last used, else the only root). */
  const pickAgent = () => {
    const roots = liveRoots()
    if (lastAgent !== null && roots.includes(lastAgent)) return lastAgent
    if (roots.length > 0) return roots[0]
    return lastAgent
  }

  const pruneGrants = () => {
    for (const [conversationId, grant] of turnGrants) {
      let current = null
      try {
        current = turnToken(grant.agent)
      } catch {
        current = null
      }
      if (current === null || current !== grant.turn) turnGrants.delete(conversationId)
    }
  }

  /** Record a turn-wide grant for the agent's current turn. */
  const setTurnGrant = (agent, kind) => {
    if (agent === undefined || agent === null) return false
    let turn = null
    try {
      turn = turnToken(agent)
    } catch {
      turn = null
    }
    if (turn === null) return false
    const conversationId = grantKey(agent)
    if (conversationId === '') return false
    pruneGrants()
    const previous = turnGrants.get(conversationId)
    const grant = previous !== undefined && previous.turn === turn
      ? previous
      : { turn, agent, allowRegex: false, noReview: false, allowHighRisk: false }
    grant.agent = agent
    grant.turn = turn
    if (kind === 'allowRegex') grant.allowRegex = true
    if (kind === 'noReview') grant.noReview = true
    if (kind === 'allowHighRisk') grant.allowHighRisk = true
    turnGrants.set(conversationId, grant)
    return true
  }

  /** Active grants for the agent's current turn, or null. */
  const grantFor = (agent) => {
    const conversationId = grantKey(agent)
    const grant = turnGrants.get(conversationId)
    if (grant === undefined) return null
    let current = null
    try {
      current = turnToken(agent)
    } catch {
      current = null
    }
    if (current === null || current !== grant.turn) {
      turnGrants.delete(conversationId)
      return null
    }
    return grant
  }

  /** Any active turn grant (used by the direct/shim path, which has no conversation context). */
  const activeTurnGrants = () => {
    pruneGrants()
    let allowRegex = false
    let noReview = false
    let allowHighRisk = false
    for (const grant of turnGrants.values()) {
      if (grant.allowRegex === true) allowRegex = true
      if (grant.noReview === true) noReview = true
      if (grant.allowHighRisk === true) allowHighRisk = true
    }
    return { allowRegex, noReview, allowHighRisk }
  }

  const audit = (entry) => {
    if (customMode && customFlags.audit === false) return
    try {
      mkdirSync(HOME, { recursive: true })
      appendFileSync(LOG_PATH, `${JSON.stringify({ time: Date.now(), ...entry })}\n`)
    } catch {}
  }

  const regexDetail = (command, staticReview, aiText) => {
    const shown = command.length > 1400 ? `${command.slice(0, 1400)}…` : command
    const lines = ['身份：root（UID 0）']
    const matches = formatMatches(staticReview.matches)
    if (matches !== '') lines.push(`触犯正则：\n${matches}`)
    if (typeof aiText === 'string' && aiText !== '') lines.push(`AI 风险：${aiText}`)
    lines.push(`命令：${shown}`)
    return lines.join('\n')
  }

  /** Regex-hit confirmation card, shared by the tool path and direct/shim calls.
   * `canDisableReview` is true only in the none template: strict/loose must never
   * offer a way to turn review off. */
  const askRegex = async (agent, command, staticReview, aiText, canDisableReview = false) => {
    if (agent === undefined || agent === null) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 100000)
    const options = [
      { label: '允许一次正则', description: '只放行这一条命中正则的命令' },
      { label: '本轮皆允许正则', description: '本轮剩下的 root 命令即使命中正则也不再询问（严格/宽松下砖类仍按模板规则）' }
    ]
    if (canDisableReview === true) {
      options.push({ label: '本轮不启用审查', description: '本轮剩下的 root 命令不再弹正则确认卡（支付保护仍拦截）' })
    }
    options.push({ label: '取消', description: '不执行这条命令' })
    try {
      const answer = await ctx.userQuestions.ask({
        questions: [{
          id: 'android-root-regex',
          header: 'Root 正则确认',
          question: '允许执行这条命中正则的 root 命令吗？',
          detail: regexDetail(command, staticReview, aiText),
          options
        }],
        agent,
        signal: controller.signal
      })
      const item = answer?.answers?.[0]
      const choice = (item?.selected?.[0] ?? item?.custom ?? '').trim()
      const allowedChoices = canDisableReview === true ? REGEX_OPTIONS : REGEX_OPTIONS.filter((value) => value !== '本轮不启用审查')
      if (!allowedChoices.includes(choice)) return null
      if (choice === '本轮皆允许正则') setTurnGrant(agent, 'allowRegex')
      if (choice === '本轮不启用审查' && canDisableReview === true) setTurnGrant(agent, 'noReview')
      return choice
    } catch (error) {
      debug(`regex card failed: ${String(error?.code ?? error?.message ?? error)}`)
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** Card for a direct/shim call: asks the last live root agent (or the only root agent). */
  const askRegexDirect = ({ command, staticReview, aiText, mode }) => {
    const agent = pickAgent()
    if (agent === null) return Promise.resolve(null)
    return askRegex(agent, command, staticReview, aiText, mode === 'none')
  }

  /** Normal (non-regex) risky card used by loose-mode direct/shim AI-high calls. */
  const askNormal = async (agent, command, review) => {
    if (agent === undefined || agent === null) return null
    const shown = command.length > 1400 ? `${command.slice(0, 1400)}…` : command
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 100000)
    try {
      const answer = await ctx.userQuestions.ask({
        questions: [{
          id: 'android-root-approve',
          header: 'Root 授权',
          question: '允许执行这条 Android root 命令吗？',
          detail: `身份：root（UID 0）\n${review.review}\n命令：${shown}`,
          options: [
            { label: '允许一次', description: '只放行这条高风险命令' },
            { label: '本轮允许', description: '本轮剩余高风险命令不再弹卡片' },
            { label: '取消', description: '不执行这条命令' }
          ].filter((opt) => !(customMode && (
            (opt.label === '本轮允许' && customFlags.allowTurn === false)
          )))
        }],
        agent,
        signal: controller.signal
      })
      const item = answer?.answers?.[0]
      const choice = (item?.selected?.[0] ?? item?.custom ?? '').trim()
      return (choice === '允许一次' || choice === '本轮允许') ? choice : null
    } catch (error) {
      debug(`normal card failed: ${String(error?.code ?? error?.message ?? error)}`)
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  const askNormalDirect = async ({ command, review }) => {
    const agent = pickAgent()
    if (agent === null) return null
    const choice = await askNormal(agent, command, review)
    if (choice === '本轮允许') setTurnGrant(agent, 'allowHighRisk')
    return choice
  }

  // The daemon calls this service before every command it executes, so the
  // direct channel (token only) goes through the same review as the tool.
  const reviewService = createReviewService({
    port: reviewPort,
    token,
    allowDirect,
    allowBrickRisk,
    getMode: () => reviewMode,
    isTrusted: () => !trustPending,
    getTurnPolicy: activeTurnGrants,
    askRegex: askRegexDirect,
    askNormal: askNormalDirect,
    aiReview,
    audit,
    log: debug
  })
  try {
    reviewService.start()
  } catch (error) {
    debug(`review service start failed: ${String(error?.message ?? error)}`)
  }
  // Guest shims: sudo / dsh-root in the Ubuntu environment, forwarding to the
  // daemon so every call still goes through review. Removed when the plugin is
  // disposed; foreign files are never overwritten.
  const shimResult = configured && guestShims && allowDirect ? installGuestShims({ port, token, timeoutMs }) : { installed: false, reason: !allowDirect ? 'cards-only mode (allowDirect=false)' : guestShims ? 'not configured' : 'disabled by config' }
  if (!shimResult.installed) {
    debug(`guest shims not installed: ${shimResult.reason}`)
    // Cards-only mode / shims disabled: remove any shims left by an earlier run.
    removeGuestShims()
  }
  ctx.effect(() => () => {
    reviewService.close()
    removeGuestShims()
  })

  const askApproval = async (exec, command, review, riskyOverride) => {
    const shown = command.length > 1400 ? `${command.slice(0, 1400)}…` : command
    const risky = riskyOverride === true || review.risk !== 'none'
    const options = risky
      ? allowDirect
        ? [
            { label: '允许一次', description: '只放行这条高风险命令' },
            { label: '本轮允许', description: '本轮剩余高风险命令不再弹卡片' },
            { label: '取消', description: '不执行这条命令' }
          ]
        : [
            { label: '允许一次', description: '只放行这一条高风险命令' },
            { label: '取消', description: '不执行这条命令' }
          ]
      : [
          { label: '允许一次', description: '只放行这一条命令' },
          { label: '本轮默认同意', description: '本轮剩下的普通 root 命令不再询问（审查仍然运行）' },
          { label: '取消', description: '不执行这条命令' }
        ]
    const filteredOptions = customMode
      ? options.filter((opt) => {
          if ((opt.label === '本轮允许' || opt.label === '本轮默认同意') && customFlags.allowTurn === false) return false
          return true
        })
      : options
    const answer = await ctx.userQuestions.ask({
      questions: [{
        id: 'android-root-approve',
        header: 'Root 授权',
        question: '允许执行这条 Android root 命令吗？',
        detail: `身份：root（UID 0）\n${review.review}\n命令：${shown}`,
        options: filteredOptions
      }],
      ...(exec.agent === undefined ? {} : { agent: exec.agent }),
      signal: exec.signal
    })
    const item = answer?.answers?.[0]
    const choice = (item?.selected?.[0] ?? item?.custom ?? '').trim()
    return APPROVAL_OPTIONS.includes(choice) ? choice : '拒绝'
  }


  /** Custom template: ask every review feature directly, then save. */
  const ensureCustomSettings = async (agent) => {
    if (!customMode || customConfigured) return true
    for (const feature of CUSTOM_FEATURES) {
      try {
        const answer = await ctx.userQuestions.ask({
          questions: [{
            id: 'android-root-custom-' + feature.key,
            header: '自定义审查',
            question: feature.title,
            detail: feature.desc,
            options: [
              { label: '开启', description: '启用这一项' },
              { label: '关闭', description: '关闭这一项' }
            ]
          }],
          agent
        })
        const item = answer?.answers?.[0]
        const choice = (item?.selected?.[0] ?? item?.custom ?? '').trim()
        if (choice !== '开启' && choice !== '关闭') return false
        customFlags[feature.key] = choice === '开启'
      } catch (error) {
        debug(`custom card failed: ${String(error?.code ?? error?.message ?? error)}`)
        return false
      }
    }
    try {
      mkdirSync(dirname(customPath), { recursive: true })
      writeFileSync(customPath, JSON.stringify(customFlags, null, 2) + '\n', { mode: 0o600 })
      customConfigured = true
      return true
    } catch (error) {
      debug(`custom save failed: ${String(error?.code ?? error?.message ?? error)}`)
      return false
    }
  }

  /** One cheap round trip that proves the root daemon answers. */
  const daemonReady = async () => {
    if (!configured) return false
    const result = await runRootCommand({ port, token, command: 'echo __DSH_ROOTD_READY__', timeoutMs: 2500 })
    return result.exitCode === 0 && typeof result.output === 'string' && result.output.includes('__DSH_ROOTD_READY__')
  }

  /**
   * Ask the on-device supervisor to start the daemon (the flag is its switch)
   * and wait for its two-second tick until the daemon answers.
   */
  const ensureDaemon = async () => {
    if (!configured) return false
    if (await daemonReady()) return true
    writeStateFlag()
    const deadline = Date.now() + startTimeoutMs
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 450))
      if (await daemonReady()) return true
    }
    return false
  }

  // Enabling the plugin (or starting the engine with it enabled) writes the flag
  // the on-device supervisor polls, so the plugin switch starts the root daemon;
  // disabling removes the flag and the supervisor stops the daemon again.
  writeStateFlag()
  ctx.effect(() => () => {
    if (config?.stopDaemonOnDisable !== false) removeStateFlag()
  })

  const definition = {
    name: 'android_root',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['command'],
      properties: {
        command: {
          type: 'string',
          description: 'Command for the Android root shell. Supports pipes and quotes; keep it one line when possible.'
        }
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'exitCode', 'output'],
        properties: {
          ok: { type: 'boolean', description: 'True only when the command exited 0 without timeout or channel error.' },
          exitCode: { type: 'integer', description: 'Exit status, -1 when the command did not report one.' },
          output: { type: 'string', description: 'Merged stdout and stderr, possibly truncated.' },
          truncated: { type: 'boolean' },
          timedOut: { type: 'boolean' },
          refused: { type: 'boolean' },
          error: { type: 'string', description: 'Channel-level failure such as a refused connection.' }
        }
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    timeoutMs: timeoutMs + 60_000,
    async execute(args, exec) {
      const command = typeof args?.command === 'string' ? args.command : ''
      if (command.trim() === '') throw new Error('android_root: command is empty')
      if (exec.agent === undefined) throw new Error('android_root: requires a live agent')
      lastAgent = exec.agent
      if (!configured) {
        return { ok: false, exitCode: -1, output: 'root 通道还没配置好：插件缺少端口或口令。' }
      }
      if (!(await ensureDaemon())) {
        return {
          ok: false,
          exitCode: -1,
          output: 'root 守护进程没有运行：插件已请求启动但它没响应。检查 /data/adb/service.d/00dsh-rootd.sh 是否在、或重启手机后再试。'
        }
      }

      let trustedOnce = false
      if (trustPending && !(customMode && customFlags.trust === false)) {
        const trusted = await askTrust(exec).catch(() => false)
        if (!trusted) {
          audit({ agent: exec.agent.id, decision: 'trust-cancel', command })
          return { ok: false, refused: true, exitCode: -1, output: '插件已变更，用户尚未信任新版本，命令没有执行。' }
        }
        trustCurrentPlugin()
        trustedOnce = true
      }

      if (customMode && !(await ensureCustomSettings(exec.agent))) {
        return { ok: false, refused: true, exitCode: -1, output: '自定义模板配置被取消，命令没有执行。' }
      }

      const conversationId = exec.agent.session?.id ?? exec.agent.id
      const currentTurn = turnToken(exec.agent)
      const turnAllowed = currentTurn !== null && allowedTurns.get(conversationId) === currentTurn
      const grant = grantFor(exec.agent)

      const payment = customMode && customFlags.payment === false ? null : paymentRefusal(command)
      if (payment !== null) {
        audit({ agent: exec.agent.id, decision: 'payment-deny', mode: reviewMode, command, reason: payment.reason })
        return {
          ok: false,
          refused: true,
          exitCode: -1,
          output: `支付保护拒绝：${payment.reason}。支付类应用的包名/数据路径与整棵读取一律拒绝（恒开，与审查模板无关）。`
        }
      }

      const reviewStarted = Date.now()
      let staticReview = { risk: 'none', brick: false, reasons: [], review: '', hides: false, matches: [] }
      let aiVerdict = null
      let review = staticReview
      let autoAllowed = false
      let regexGate = false
      let aiText = null

      if (grant !== null && grant.noReview === true && reviewMode === 'none') {
        // 本轮不启用审查 (none only): payment was checked above; skip review and cards.
        autoAllowed = true
      } else if (reviewMode === 'none') {
        // "无": no AI/risk gating. Expanded regex scope: a hit needs one more
        // confirmation from the user (none's only review limitation).
        staticReview = reviewCommand(command, { expanded: true })
        const regexHit = staticReview.risk === 'high'
        if (!regexHit || (grant !== null && grant.allowRegex === true)) {
          autoAllowed = true
        } else {
          aiVerdict = await aiReview(command) // display-only details for the card
          aiText = aiVerdict !== null ? aiVerdict.review : null
          review = staticReview
          regexGate = true
        }
      } else {
        // Without a usable AI review (not configured / unreachable / error),
        // fall back to the expanded regex scope — the same scope as "none".
        const fast = (!customMode || customFlags.fastPath !== false) && fastSafeReadOnly(command)
        aiVerdict = (fast || (customMode && customFlags.ai === false)) ? null : await aiReview(command)
        staticReview = reviewCommand(command, { expanded: aiVerdict === null })
        if (customMode) {
          if (customFlags.regex === false) {
            staticReview = { risk: 'none', brick: false, reasons: [], review: staticReview.review, hides: false, matches: [] }
          }
          if (customFlags.brick === false) {
            staticReview.brick = false
            if (aiVerdict !== null) aiVerdict.brick = false
          }
          if (customFlags.highRisk === false) {
            staticReview.risk = 'none'
            if (aiVerdict !== null) aiVerdict.risk = 'none'
          }
          if (customFlags.ai !== false && aiVerdict === null && customFlags.fallback === false) {
            audit({ agent: exec.agent.id, decision: 'ai-unavailable', mode: reviewMode, command })
            return { ok: false, refused: true, exitCode: -1, output: 'AI 审查不可用，自定义模板已关闭回退。' }
          }
        }
        // A brick verdict from either reviewer is final: no card, no
        // allowBrickRisk, no template can let it run.
        const brick = staticReview.brick || aiVerdict?.brick === true
        if (brick) {
          audit({ agent: exec.agent.id, decision: 'brick-deny', mode: reviewMode, command, riskDetail: staticReview.reasons, reviewedBy: staticReview.brick ? 'regex' : 'ai' })
          return {
            ok: false,
            refused: true,
            exitCode: -1,
            output: '自动审查拒绝：这条命令可能导致手机无法开机（启动链风险）。不论风险度，直接拒绝，不提供放行选项。'
          }
        }
        if (aiVerdict === null) {
          // No usable AI review: the expanded regex is the only reviewer. A
          // brick hit was refused above; any other regex hit needs the user's
          // confirmation again (same card as none).
          review = staticReview
          if (staticReview.risk === 'high') {
            if (grant !== null && grant.allowRegex === true) {
              autoAllowed = true
            } else {
              regexGate = true
              aiText = null
            }
          }
        } else {
          // AI review is available: in strict/loose the AI decides the risk;
          // regex hits alone no longer open a confirmation card. Brick verdicts
          // were refused above. Strict refuses an AI high-risk verdict outright
          // (unless allowBrickRisk lifts it to a normal card); loose lets the
          // user confirm it on the normal (risky) card.
          review = aiVerdict
          if (aiVerdict.risk === 'high') {
            if (reviewMode === 'strict' && !allowBrickRisk) {
              audit({ agent: exec.agent.id, decision: 'risk-deny', mode: reviewMode, command, riskDetail: aiVerdict.reasons, reviewedBy: 'ai' })
              return {
                ok: false,
                refused: true,
                exitCode: -1,
                output: `自动审查拒绝：${aiVerdict.review}。严格模板下 AI 判高风险直接拒绝；要改为由你确认需要把 allowBrickRisk 设为 true（可能导致无法开机的命令始终拒绝）。`
              }
            }
            // loose, or strict with allowBrickRisk: fall through to the normal
            // (risky) confirmation card.
          }
        }
      }

      const customNormalCard = customMode && customFlags.normalCard === true
      if (allowDirect && review.risk === 'none' && !regexGate && !customNormalCard) autoAllowed = true
      if (allowDirect && review.risk !== 'none' && grant !== null && grant.allowHighRisk === true) autoAllowed = true
      if (customMode && review.risk !== 'none' && customFlags.highRiskCard === false) autoAllowed = true
      let allowed = autoAllowed
      let decision = null
      if (autoAllowed) {
        if (allowDirect && trustPending === false && trustedOnce) decision = 'trust-approve'
        else if (allowDirect && review.risk === 'none') decision = 'direct-allow'
        else if (allowDirect && grant !== null && grant.allowHighRisk === true) decision = 'highrisk-turn'
        else if (grant !== null && grant.noReview === true && reviewMode === 'none') decision = 'turn-no-review'
        else if (grant !== null && grant.allowRegex === true && staticReview.risk === 'high') decision = 'turn-regex-allowed'
        else if (reviewMode === 'none') decision = 'mode-none'
        else decision = trustedOnce ? 'trust-approve' : turnAllowed ? 'turn-allowed' : 'allow'
      }

      if (!allowed && regexGate) {
        const choice = await askRegex(exec.agent, command, staticReview, aiText, reviewMode === 'none')
        if (choice === '允许一次正则') {
          allowed = true
          decision = 'regex-once'
        } else if (choice === '本轮皆允许正则') {
          allowed = true
          decision = 'regex-turn'
        } else if (choice === '本轮不启用审查') {
          // Only returned by askRegex in the none template.
          allowed = true
          decision = 'turn-no-review'
        } else {
          audit({ agent: exec.agent.id, decision: 'cancel-regex', mode: reviewMode, command, riskDetail: staticReview.reasons, reviewedBy: 'regex' })
          return { ok: false, refused: true, exitCode: -1, output: '用户取消了这条命中正则的 root 命令。' }
        }
      } else if (!allowed) {
        const risky = review.risk !== 'none'
        const canAuto = !customNormalCard && (trustedOnce || turnAllowed) && !risky
        if (canAuto) {
          allowed = true
          decision = trustedOnce ? 'trust-approve' : 'turn-allowed'
        } else {
          let choice
          try {
            choice = await askApproval(exec, command, review, risky)
          } catch (error) {
            audit({ agent: exec.agent.id, decision: 'ask-failed', mode: reviewMode, command, risk: review.risk, error: String(error?.code ?? error?.message ?? error) })
            choice = '取消'
          }
          if (choice === '允许一次') {
            allowed = true
            decision = 'approve-once'
          } else if (choice === '本轮允许') {
            setTurnGrant(exec.agent, 'allowHighRisk')
            allowed = true
            decision = 'approve-highrisk-turn'
          } else if (choice === '本轮默认同意') {
            if (currentTurn !== null) allowedTurns.set(conversationId, currentTurn)
            allowed = true
            decision = 'approve-turn'
          } else {
            audit({ agent: exec.agent.id, decision: 'cancel', mode: reviewMode, command, risk: review.risk })
            return { ok: false, refused: true, exitCode: -1, output: '用户取消了这条 root 命令。' }
          }
        }
      }

      const reviewMs = Date.now() - reviewStarted
      // One-time ticket: the daemon asks the review service and consumes this
      // instead of re-running the review for a command the tool already cleared.
      const reviewRef = reviewService.issueRef(command)
      const cmdStarted = Date.now()
      const result = await runRootCommand({ port, token, command, timeoutMs, maxBytes: maxOutputBytes, reviewRef })
      const cmdMs = Date.now() - cmdStarted
      audit({
        agent: exec.agent.id,
        decision,
        requestId: reviewRef,
        mode: reviewMode,
        risk: review.risk,
        brick: review.brick === true,
        riskDetail: review.reasons,
        reviewedBy: reviewMode === 'none' ? 'none' : review.source ?? 'regex',
        reviewText: review.review,
        command,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        truncated: result.truncated,
        error: result.error,
        reviewMs,
        cmdMs
      })
      return {
        ok: result.exitCode === 0 && result.error === undefined && result.timedOut !== true,
        exitCode: typeof result.exitCode === 'number' ? result.exitCode : -1,
        output: typeof result.output === 'string' ? result.output : '',
        ...(result.truncated === true ? { truncated: true } : {}),
        ...(result.timedOut === true ? { timedOut: true } : {}),
        ...(result.error !== undefined ? { error: result.error } : {})
      }
    }
  }

  ctx.effect(() => {
    const dispose = ctx.tools.register(definition)
    return () => {
      try {
        dispose?.()
      } catch {}
    }
  })
}
