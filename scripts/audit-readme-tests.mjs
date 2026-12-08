// README 里写的「N 项单测」和实际用例数对得上吗？
//
// 用例数由调用方传进来（preflight 刚跑完 node --test，它知道真实数字）——
// 这样这条检查本身是零成本的；单独跑时才自己去数。
//
// 用法：node scripts/audit-readme-tests.mjs [实际用例数]
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = [
  ['README.md', /(\d+)\s*tests? unitaires?\b/g],
  ['README.zh.md', /(\d+)\s*项单测/g],
]
let actual = process.argv[2]
if (!actual) {
  // The CI entry point selects the root suite and sets its offline environment.
  const result = spawnSync(process.execPath, ['scripts/test.mjs'], {
    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024,
  })
  const out = result.stdout || ''
  if (result.status !== 0) {
    // Surface the runner's failure summary instead of reporting a stale README count.
    const summaryAt = out.indexOf('✖ failing tests:')
    process.stderr.write(summaryAt >= 0 ? out.slice(summaryAt) : out)
    if (result.error) console.error(result.error.message)
    process.exit(result.status || 1)
  }
  actual = (out.match(/^ℹ tests (\d+)/m) || out.match(/# tests (\d+)/) || [])[1]
}

const errors = []
for (const [file, pattern] of files) {
  const text = readFileSync(join(ROOT, file), 'utf8')
  const claims = [...text.matchAll(pattern)].map((match) => match[1])
  if (!claims.length || claims.some((claim) => claim !== String(actual))) {
    errors.push(file + ' : ' + (claims.join(' / ') || 'absent') + ' ; attendu ' + actual)
  }
}
if (errors.length) {
  console.log('FAIL README 单测数  ' + errors.join(' | '))
  process.exitCode = 1
} else {
  console.log('PASS README 单测数  README.md / README.zh.md : ' + actual)
}
