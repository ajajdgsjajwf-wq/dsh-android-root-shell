// Risk table regression: brick vs high-risk vs high-risk-only-in-none (expanded).
import { reviewCommand, formatMatches } from '../risk.js'
let failures = 0
const check = (name, ok) => { if (!ok) failures += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`) }
const r = (c, expanded = false) => reviewCommand(c, { expanded })
check('echo hi is clean', r('echo hi').risk === 'none' && !r('echo hi').brick)
check('rm -rf /system is brick', r('rm -rf /system').brick)
check('rm -rf /data/adb/<file> is high, not brick', r('rm -rf /data/adb/满血文件').risk === 'high' && !r('rm -rf /data/adb/满血文件').brick)
check('setprop persist is high, not brick', r('setprop persist.x 1').risk === 'high' && !r('setprop persist.x 1').brick)
check('echo $(date) is high (hidden script), not brick', r('echo $(date)').risk === 'high' && !r('echo $(date)').brick)
check('settings put is clean in normal regex scope', r('settings put system foo 1').risk === 'none')
check('settings put is high in expanded (none) scope', r('settings put system foo 1', true).risk === 'high')
check('pm uninstall is high in expanded scope', r('pm uninstall com.foo', true).risk === 'high')
check('reboot is high in expanded scope', r('reboot', true).risk === 'high')
check('rm -rf /data is high in expanded scope', r('rm -rf /data', true).risk === 'high')
check('formatMatches lists a label and source', formatMatches(r('settings put system foo 1', true).matches).includes('/'))
console.log(failures === 0 ? 'ALL PASS (risk)' : `${failures} FAILURES (risk)`)
process.exit(failures === 0 ? 0 : 1)
