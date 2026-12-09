// 生成 docs/preflight-modes.md：两种模式差在哪、跳过什么、风险是什么。
//
// 清单来自 scripts/preflight-modes.mjs（preflight 自己也读它），所以文档不会和实际行为漂开。
//
// 用法：
//   node scripts/render-preflight-modes.mjs          # 打印
//   node scripts/render-preflight-modes.mjs --write  # 写文件
//   node scripts/render-preflight-modes.mjs --check  # 与文件比对
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FAST_SKIPS } from './preflight-modes.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'docs', 'preflight-modes.md')

const lines = [
  '# Modes du preflight',
  '',
  'Exécutez `node scripts/preflight.mjs --fast` pendant le développement. Lancez `node scripts/preflight.mjs` avant une publication ou après une modification des contrôles.',
  '',
  '## Contrôles omis en mode rapide',
  '',
  '| Contrôle | Raison | Risque |',
  '|---|---|---|',
  ...FAST_SKIPS.map(({ label, why, risk }) => `| ${label} | ${why} | ${risk} |`),
  '',
  'Ce document est généré à partir de la liste utilisée par le preflight. Pour l’actualiser, exécutez `node scripts/render-preflight-modes.mjs --write`.',
  '',
]

const body = lines.join('\n')
if (process.argv.includes('--write')) {
  writeFileSync(OUT, body)
  console.log('已写入 docs/preflight-modes.md（' + FAST_SKIPS.length + ' 项差异）')
} else if (process.argv.includes('--check')) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch {}
  if (current !== body) {
    console.log('FAIL 模式差异文档与清单不一致 —— 跑 node scripts/render-preflight-modes.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS 模式差异文档与清单一致（' + FAST_SKIPS.length + ' 项）')
  }
} else {
  console.log(body)
}
