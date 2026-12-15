// Run the committed tests sequentially (each uses its own loopback ports).
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const dir = dirname(fileURLToPath(import.meta.url))
let failed = 0
for (const args of [['tool-path.mjs', 'strict'], ['tool-path.mjs', 'loose'], ['tool-path.mjs', 'none'], ['direct.mjs'], ['risk.mjs']]) {
  const [file, ...rest] = args
  const r = spawnSync(process.execPath, [join(dir, file), ...rest], { stdio: 'inherit' })
  if (r.status !== 0) failed += 1
}
console.log(failed === 0 ? '\nAll test files passed.' : `\n${failed} test file(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
