/**
 * Payment protection: a hard, always-on guard for payment apps and their data.
 *
 * Ported from the dsh-go-root Root mode's PaymentGuard. This is a gate on the
 * command/path text handed to the root channel, not a sandbox: an agent that
 * writes its own binary could still call openat() directly. The goal is that
 * the normal paths never touch payment data.
 *
 * Rules (same as the original):
 *  1. A protected package name anywhere in the command -> refuse.
 *  2. A tree-wide read of /data/data (or /data/user/0, /data/user_de/0) using a
 *     content-moving tool -> refuse, unless the command is metadata-only
 *     (ls/du/stat/find/tree) and does not use find -exec/-delete.
 */

const EXACT = new Set([
  // payment channels and wallets
  'com.eg.android.AlipayGphone', 'com.eg.android.AlipayGphoneRC', 'com.alipay.android.app',
  'com.tencent.mm', 'com.tencent.mobileqq', 'com.unionpay', 'com.unionpay.mobilepay',
  'cn.gov.pbc.dcep', 'com.antfortune.wealth', 'com.jd.jrapp', 'com.duxiaoman.wallet',
  'com.paypal.android.p2pmobile', 'com.google.android.apps.walletnfcrel',
  'com.samsung.android.spay', 'com.samsung.android.spayfw', 'com.miui.wallet',
  'com.huawei.wallet', 'com.huawei.android.hwpay', 'com.tenpay.android',
  // bank apps
  'cmb.pb', 'com.android.bankabc', 'com.bankcomm.Bankcomm', 'com.chinamworld.main',
  'com.chinamworld.bocmbci', 'com.yitong.mbank.psbc', 'com.ecitic.bank.mobile',
  'com.cmbc.cc.mbank', 'com.cib.xyk', 'com.pingan.paces.ccms', 'com.cebbank.mobile.cemb',
  'com.cgbchina.xpt', 'com.hxb.mobile.client', 'com.spdbccc.app'
])

const PREFIX = [
  'com.tencent.mm.', 'com.eg.android.AlipayGphone.', 'com.unionpay.',
  'com.icbc.', 'com.chinamworld.', 'com.bankcomm.', 'com.spdbccc.', 'com.ecitic.',
  'com.cmbc.', 'com.cib.', 'com.pingan.paces.', 'com.cebbank.', 'com.cgbchina.',
  'com.hxb.', 'com.yitong.mbank.', 'com.antfortune.', 'com.jd.jr', 'com.paypal.',
  'com.samsung.android.spay.'
]

/** Package-shaped token: at least one dot, starts with a letter. */
const TOKEN = /[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+/g

/** Metadata-only commands that are allowed on the whole tree (unless they run -exec/-delete). */
const METADATA_ONLY = /(^|[\s;&|(])(ls|ll|du|df|stat|find|tree)\b/
/** Tools that can move content out of the tree. */
const BULK_TOOL = /(^|[\s;&|(])(tar|zip|unzip|cp|rsync|scp|dd|grep|rg|strings|sqlite3|base64|xxd|od|cat|less|more|split|pull)\b/
/** /data/data itself, or a wildcard below it. */
const TREE = /\/data\/(data|user\/0|user_de\/0)(\/\*[^\s]*)?(\s|$|["';|&)])/
const EXEC = /\s-(exec|execdir|ok|delete)\b/

export function isProtectedPackage(pkg) {
  if (typeof pkg !== 'string' || pkg === '') return false
  if (EXACT.has(pkg)) return true
  return PREFIX.some((prefix) => pkg.startsWith(prefix))
}

/** Protected package names that appear in one command line, de-duplicated. */
export function protectedPackagesIn(text) {
  const found = []
  for (const match of String(text ?? '').matchAll(TOKEN)) {
    const pkg = match[0].replace(/\.+$/u, '')
    if (isProtectedPackage(pkg) && !found.includes(pkg)) found.push(pkg)
  }
  return found
}

/**
 * Check one command string.
 * @returns `{ code, reason }` when refused, or null when allowed.
 */
export function paymentRefusal(command) {
  const text = String(command ?? '').replace(/\n/gu, ' ')
  const pkg = protectedPackagesIn(text)[0]
  if (pkg !== undefined) {
    return { code: 'payment_guard', reason: `支付保护：${pkg} 不允许访问` }
  }
  const metadataOnly = METADATA_ONLY.test(text) && !EXEC.test(text)
  if (TREE.test(text) && BULK_TOOL.test(text) && !metadataOnly) {
    return { code: 'payment_guard_bulk', reason: '支付保护：整棵 /data/data（或 /data/user/0）会被一起读走，其中包含支付应用' }
  }
  return null
}

export default { EXACT, PREFIX, isProtectedPackage, protectedPackagesIn, paymentRefusal }
