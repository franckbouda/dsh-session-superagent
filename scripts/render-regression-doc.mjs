// 生成 docs/regressions.fr.md：最容易退化的五项 + 每项的"改坏会红"验证。
//
// 清单来自 scripts/regression-list.mjs（regression-cases.mjs 也读它）。
//
// 用法：--write / --check / 无参数打印
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASES } from './regression-list.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'docs', 'regressions.fr.md')

const lines = [
  '# Cas de régression du preflight',
  '',
  'Chaque cas injecte un défaut et vérifie que le contrôle correspondant échoue. Pour lancer ces cas seuls, exécutez `node scripts/regression-cases.mjs`.',
  '',
  '| Contrôle | Défaut simulé | Référence |',
  '|---|---|---|',
  ...CASES.map(({ label, what, kb }) => `| ${label} | ${what} | [Fiche technique](kb/${kb}) |`),
  '',
  'Pour régénérer ce document, exécutez `node scripts/render-regression-doc.mjs --write`.',
  '',
]

const body = lines.join('\n')
if (process.argv.includes('--write')) {
  writeFileSync(OUT, body)
  console.log('已写入 docs/regressions.fr.md（' + CASES.length + ' 项）')
} else if (process.argv.includes('--check')) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch {}
  if (current !== body) {
    console.log('FAIL 回归清单与用例清单不一致 —— 跑 node scripts/render-regression-doc.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS 回归清单与用例一致（' + CASES.length + ' 项）')
  }
} else {
  console.log(body)
}
