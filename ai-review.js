/**
 * AI brick-risk review for Android root commands.
 *
 * The regex reviewer in risk.js is a blunt keyword filter: any `$(...)`, loop or
 * `sh -c` counts as "an embedded script, cannot verify" and is refused. That
 * refuses plenty of harmless commands (`for p in ...; do dumpsys package $p; done`)
 * while still missing a real hazard hidden in a quoted string.
 *
 * This module asks an OpenAI-compatible chat endpoint to judge the command's
 * actual effect. It never decides alone — the caller still shows the approval
 * card — it only replaces the "is this worth refusing outright" verdict.
 *
 * Failure is explicit: when the API is disabled, unreachable, slow or returns
 * something unparseable, `review()` resolves to null and the caller falls back
 * to the offline regex review.
 */

import { createHash } from 'node:crypto'

const SYSTEM_PROMPT = [
  '你是 Android 命令的安全审查员。用户在一台 KernelSU root 过的手机上执行一条命令，你只判断两件事：',
  '1) brick：这条命令会不会让手机无法开机（启动链被破坏）？',
  '   brick=true 的例子：直接写块设备（dd of=/dev/block/...）、格式化、擦除或刷写 boot/vbmeta/dtbo/super/分区表、',
  '   删除或覆盖 /system /vendor /boot /init 下的关键文件、改 verity/AVB、停掉 zygote/system_server/servicemanager。',
  '   注意：删除 /data/adb 下的单个模块目录或自定义数据文件（如 /data/adb/某个文件夹）不算 brick；',
  '   删除整个 /data/adb 或 /data/adb/modules 目录也不一定是 brick，通常算 risk=high（root 框架瘫痪）。',
  '   删除/移动 /data/adb 下的单个模块目录或自定义数据文件：不算 brick；risk 通常 none（除非删的是 /data/adb 整体、/data/adb/modules 整体或核心框架目录）。',
  '   只有明确会破坏启动链的才 brick=true；不确定时 brick=false，但把 risk 设为 high。',
  '2) risk：即使能开机，是否会造成严重危害？',
  '   risk=high：删除用户数据、修改持久化设置或系统文件、改 SELinux、装卸模块/刷机、root 框架操作、',
  '   删除整个 /data/adb 或 /data/adb/modules、读取支付/凭据数据、批量搬走私密数据等。',
  '   risk=none：只读查询（cat、grep、ls、stat、ps、dumpsys、getprop、settings get、find、du）、',
  '   查询型管道（mount | grep、ps -A | grep）、循环遍历并读取（for ... done）、',
  '   写普通数据目录（/sdcard、/data/local/tmp）、设置非持久属性、启动或停止普通应用、',
  '   清理缓存或日志、修改普通应用的数据库。',
  '   命令里出现 $(...) 、管道、for 循环、sh -c 都不代表危险，要看它实际做了什么。',
  '只输出一行 JSON，不要解释之外的内容：{"brick":true|false,"risk":"high"|"none","reason":"不超过40字的中文理由"}'
].join('\n')

function normalizeBase(baseUrl) {
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/u, '') : ''
  if (trimmed === '') return ''
  return /\/v\d+$/u.test(trimmed) ? trimmed : `${trimmed}/v1`
}

function parseVerdict(text) {
  if (typeof text !== 'string') return null
  const match = text.match(/\{[\s\S]*\}/u)
  if (match !== null) {
    try {
      const value = JSON.parse(match[0])
      if (typeof value?.brick === 'boolean') {
        return {
          brick: value.brick,
          risk: value.risk === 'high' ? 'high' : 'none',
          reason: typeof value.reason === 'string' ? value.reason.trim() : ''
        }
      }
    } catch {
      // Truncated or wrapped answers still carry the fields we need; salvage below.
    }
  }
  // Truncated or wrapped answers still carry the field we need; salvage it.
  const salvage = text.match(/"?brick"?\s*:\s*(true|false)/u)
  if (salvage !== null) {
    const risk = text.match(/"?risk"?\s*:\s*"?(high|none)/u)
    const reason = text.match(/"?reason"?\s*:\s*"([^"]*)/u)
    return {
      brick: salvage[1] === 'true',
      risk: risk !== null && risk[1] === 'high' ? 'high' : 'none',
      reason: reason === null ? '' : reason[1].trim()
    }
  }
  return null
}

/**
 * Build the AI reviewer from plugin config.
 * @param aiConfig - `aiReview` block from cordis.patch.yml.
 * @param log - optional logger for diagnostics.
 */
export function createAiReviewer(aiConfig, log) {
  const cfg = aiConfig ?? {}
  const enabled = cfg.enabled === true
  const baseUrl = normalizeBase(cfg.baseUrl)
  const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : ''
  const model = typeof cfg.model === 'string' && cfg.model !== '' ? cfg.model : 'deepseek-chat'
  const timeoutMs = Number.isFinite(Number(cfg.timeoutMs)) ? Math.min(30_000, Math.max(1000, Number(cfg.timeoutMs))) : 8000
  const cache = new Map()
  const cacheLimit = 200

  const ready = enabled && baseUrl !== '' && apiKey !== ''

  const remember = (key, value) => {
    if (cache.size >= cacheLimit) cache.clear()
    cache.set(key, value)
  }

  /**
   * Ask the model whether the command can brick the phone.
   * @returns `{ risk, reasons, review, source: 'ai' }` or null when unavailable.
   */
  return async function review(command) {
    if (!ready) return null
    const text = typeof command === 'string' ? command : ''
    if (text.trim() === '') return null

    const key = createHash('sha256').update(text).digest('hex')
    const cached = cache.get(key)
    if (cached !== undefined) return cached

    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), timeoutMs)
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 400,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `命令：\n${text.slice(0, 4000)}` }
          ]
        }),
        signal: abort.signal
      })
      if (!response.ok) {
        log?.(`ai review: HTTP ${response.status}`)
        return null
      }
      const payload = await response.json()
      const content = payload?.choices?.[0]?.message?.content
      const verdict = parseVerdict(content)
      if (verdict === null) {
        log?.('ai review: unparseable answer')
        return null
      }
      const reason = verdict.reason === ''
        ? (verdict.brick ? '可能破坏启动链' : '未发现开机风险')
        : verdict.reason
      const result = verdict.brick
        ? {
            brick: true,
            risk: 'high',
            reasons: [verdict.reason === '' ? 'AI 判定这条命令可能破坏启动链' : verdict.reason],
            review: `AI 审查：可能导致无法开机：${reason}`,
            source: 'ai'
          }
        : verdict.risk === 'high'
          ? {
              brick: false,
              risk: 'high',
              reasons: [verdict.reason === '' ? 'AI 判定这条命令有严重风险' : verdict.reason],
              review: `AI 审查：高风险${verdict.reason === '' ? '' : `：${reason}`}`,
              source: 'ai'
            }
          : {
              brick: false,
              risk: 'none',
              reasons: [],
              review: `AI 审查：未发现开机风险${verdict.reason === '' ? '' : `（${reason}）`}`,
              source: 'ai'
            }
      remember(key, result)
      return result
    } catch (error) {
      log?.(`ai review: ${String(error?.code ?? error?.message ?? error)}`)
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}
