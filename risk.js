/**
 * Offline review for Android root commands.
 *
 * Two separate questions:
 *  - brick: could the command make the phone unable to boot?
 *  - risk: even when bootable, could it cause serious harm (deleting data,
 *    changing system settings, SELinux, modules, ...)?
 *
 * A brick hit is always refused outright in strict/loose. A plain risk hit can
 * be confirmed by the user; `hides` (an embedded script) is high risk but not
 * itself a brick. The `none` template ignores brick/risk gating and only uses
 * the regex as a "confirm again" gate; it also enables SYSTEM_PATTERNS (an
 * expanded set for system-modifying commands).
 *
 * Payment protection lives in payment-guard.js and is checked separately.
 */

const BRICK_PATTERNS = [
  [/\bdd\b[^\n]*of=\/dev\/block/i, '直接写块设备（分区数据）'],
  [/>\s*\/dev\/block\//i, '写入块设备节点'],
  [/\b(of|to)=?\/dev\/block\//i, '写入块设备节点'],
  [/\/dev\/block\/by-name/i, '直接访问分区表'],
  [/\b(mkfs|mke2fs|make_ext4fs)\b/i, '格式化文件系统'],
  [/\b(fastboot|edl|sideload)\b/i, '刷机/救援模式操作'],
  [/\b(fastboot|flashing|flash)\b[^\n]*\b(flash|boot|system|vendor|vbmeta|dtbo|super|recovery|partition|abl|xbl|modem)\b/i, '刷写分区'],
  [/\b(wipe|format)\b[^\n]*\b(data|partition|system|cache)\b/i, '擦除分区'],
  [/>\s*\/(system|vendor|product|odm|boot|init|init\.rc|acct|config)\b/i, '写入系统分区路径'],
  [/\b(avbctl|disable-verity|enable-verity)\b/i, '修改 verity/AVB 校验'],
  [/\b(magisk)\b[^\n]*--?install/i, '安装/修改 Magisk'],
  [/\b(insmod|rmmod|modprobe)\b/i, '加载/卸载内核模块'],
  [/\b(rm|rmdir|mv)\b[^\n]*\s\/(system|vendor|boot|init|product|odm)(\/|\s|$|[;|&])/i, '删除或移动系统/引导相关路径'],
  [/\b(rm|rmdir)\b[^\n]*\s\/\s*($|[;|&])/i, '删除根目录内容'],
  [/\b(ifwi|xbl|abl|aboot|tz|hyp|modem)\b[^\n]*\b(flash|write|dd)\b/i, '操作引导/基带分区'],
  [/\b(stop|start)\s+(zygote|system_server|servicemanager)\b/i, '启停关键系统服务']
]

// Real system modifications that do not by themselves destroy the boot chain.
const RISK_PATTERNS = [
  [/\bsetprop\s+persist\./i, '修改持久化系统属性'],
  [/\b(mount|remount)\b[^\n]*\b(rw|remount)\b/i, '以可写方式挂载系统分区'],
  [/\bsetenforce\b/i, '修改 SELinux 强制状态'],
  [/\b(rm|rmdir|mv)\b[^\n]*\s\/data\/adb(\/|\s|$|[;|&])/i, '删除或移动 /data/adb 下的文件（root 框架/模块数据）'],
  [/\b(chmod|chown)\b[^\n]*\/(system|vendor|boot|init)\b/i, '修改系统分区权限']
]

// Extra regex used only by the "none" template (expanded scope): system
// modification commands that "headstrong" users still run. Each hit becomes a
// confirm-again card in none mode.
const SYSTEM_PATTERNS = [
  [/\bsettings\s+(put|delete)\b/i, '修改系统设置（settings put/delete）'],
  [/\bpm\s+(install|uninstall|clear|disable|enable|grant|revoke)\b/i, '包管理修改（pm）'],
  [/\bcmd\s+package\s+(install|uninstall|clear|set-|disable|enable|grant|revoke)/i, '包管理修改（cmd package）'],
  [/\bsetprop\b/i, '修改系统属性（setprop）'],
  [/\b(reboot|shutdown|poweroff|halt)\b/i, '重启/关机'],
  [/\b(ksud|magisk)\b[^\n]*\b(module|--install-module|--remove-modules)\b/i, '模块管理（ksud/magisk）'],
  [/\b(curl|wget)\b[^\n]*\|\s*(sh|bash|su)\b/i, '下载并执行脚本'],
  [/\b(shred|truncate\s+-s\s*0)\b/i, '擦除/清空文件'],
  [/\bappops\s+set\b/i, '修改应用权限（appops）'],
  [/\b(rm|rmdir)\b[^\n]*\s\/data(\s|$|[;|&])/i, '删除 /data 目录'],
  [/>\s*\/data\/(system|misc)\b/i, '写入系统数据目录（/data/system 或 /data/misc）'],
  [/\b(iptables|ip6tables)\b/i, '修改防火墙规则'],
  [/\b(am|cmd)\s+(force-stop|kill|startservice|broadcast)\b/i, '应用/服务控制（am/cmd）']
]

const HIDES_LABEL = '命令内嵌脚本，无法确认是否会改动分区或系统文件'
const HIDES_SOURCE = 'sh -c / 管道给 shell / $(...) / heredoc'

function find(patterns, command) {
  const hits = []
  for (const [pattern, label] of patterns) {
    if (pattern.test(command) && !hits.some((hit) => hit.label === label)) {
      hits.push({ label, source: String(pattern.source) })
    }
  }
  return hits
}


// A deliberately small, conservative local fast path. It only recognizes a
// plain pipeline of read-only commands and never interprets shell syntax.
const FAST_READ_ONLY = new Set([
  'cat', 'ls', 'stat', 'head', 'tail', 'grep', 'wc', 'du', 'df', 'ps', 'id',
  'date', 'getprop', 'mount', 'dumpsys', 'logcat', 'find'
])

export function fastSafeReadOnly(command) {
  const text = typeof command === 'string' ? command.trim() : ''
  if (text === '' || /[\n\r]/.test(text)) return false
  if (/[;&<>()$`\\"']/.test(text)) return false
  if (/\/dev\/block\b/i.test(text)) return false
  if (/\b(find)\b[^\n|]*\s-(delete|exec|execdir|ok)\b/i.test(text)) return false
  const parts = text.split('|').map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part === '')) return false
  for (const part of parts) {
    const argv = part.split(/\s+/)
    const rawCmd = argv[0]
    const pathMatch = /^\/(?:system|system_ext|vendor|product|xbin)\/(?:bin\/)?([A-Za-z0-9._-]+)$/.exec(rawCmd)
    const cmd = pathMatch ? pathMatch[1] : rawCmd
    if (cmd === 'settings') {
      if (argv[1] !== 'get' || argv.length < 4) return false
      continue
    }
    if (cmd === 'content') {
      if (argv[1] !== 'query') return false
      continue
    }
    if (cmd === 'am') {
      if (argv[1] !== 'get-current-user') return false
      continue
    }
    if (!FAST_READ_ONLY.has(cmd)) return false
  }
  return true
}

/**
 * Review one command offline.
 * @param command - command destined for the Android root shell.
 * @param options - `{ expanded: true }` adds the none-only SYSTEM_PATTERNS.
 * @returns risk level, brick flag, reasons, review text and the matched regexes.
 */
export function reviewCommand(command, options = {}) {
  const text = typeof command === 'string' ? command : ''
  const expanded = options?.expanded === true
  const brickHits = find(BRICK_PATTERNS, text)
  const riskHits = find(RISK_PATTERNS, text)
  const extraHits = expanded ? find(SYSTEM_PATTERNS, text) : []
  const reasons = []
  for (const hit of [...brickHits, ...riskHits, ...extraHits]) {
    if (!reasons.includes(hit.label)) reasons.push(hit.label)
  }
  // An embedded script can hide anything; treat it as high risk by default
  // (the AI may downgrade it in loose mode; in strict/none the user confirms it).
  const hides = /\b(sh|ash|mksh|bash)\s+-c\b/u.test(text) || /[|;]\s*(sh|ash|mksh|bash)\b/u.test(text) || /\$\(/u.test(text) || /<<-?\s*[A-Za-z_]/u.test(text)
  const brick = brickHits.length > 0
  const risk = brick || riskHits.length > 0 || extraHits.length > 0 || hides ? 'high' : 'none'
  const matches = [
    ...brickHits.map((hit) => ({ ...hit, brick: true })),
    ...riskHits.map((hit) => ({ ...hit, brick: false })),
    ...extraHits.map((hit) => ({ ...hit, brick: false, expanded: true })),
    ...(hides ? [{ label: HIDES_LABEL, source: HIDES_SOURCE, brick: false, hides: true }] : [])
  ]
  const lines = []
  if (brick) lines.push(`可能导致无法开机：${brickHits.map((hit) => hit.label).join('；')}`)
  else if (riskHits.length > 0 || extraHits.length > 0) lines.push(`系统风险：${[...riskHits, ...extraHits].map((hit) => hit.label).join('；')}`)
  if (hides) lines.push('命令内嵌脚本，无法确认是否会改动分区或系统文件')
  if (lines.length === 0) lines.push('自动审查：未发现会修改分区或删除系统文件的风险')
  return { risk, brick, reasons, review: lines.join('\n'), hides, matches }
}

/** Render the matched regexes for a confirmation card (one line per match). */
export function formatMatches(matches) {
  if (!Array.isArray(matches) || matches.length === 0) return ''
  return matches.map((hit) => `· ${hit.label}（/${hit.source}/）`).join('\n')
}
