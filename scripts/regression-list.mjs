// 最容易退化的五项 —— 每一项都配一个"改坏它，检查必须红"的反向用例。
//
// 这份清单同时被：
//   scripts/regression-cases.mjs    —— 真跑一遍（preflight 第 35 项）
//   scripts/render-regression-doc.mjs —— 生成 docs/regressions.fr.md
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CASES = [
  {
    name: 'README 数字漂移',
    label: 'Décompte des tests',
    files: ['README.md'],
    kb: 'readme-numbers-come-from-code.md',
    what: 'Fausser le nombre de tests dans le README.',
    fault: (root) => {
      const path = join(root, 'README.md')
      const original = readFileSync(path, 'utf8')
      const testCount = /(\d+)(?=\s+tests? unitaires?\b)/
      const claimed = original.match(testCount)?.[1]
      const broken = original.replace(testCount, '9999')
      writeFileSync(path, broken)
      return {
        restore: () => writeFileSync(path, original),
        check: ['scripts/audit-readme-tests.mjs', claimed || '0'],
      }
    },
  },
  {
    name: '整句文案重复',
    label: 'Textes dupliqués',
    files: ['client.js'],
    kb: 'recurring-theme-means-missing-check.md',
    what: 'Ajouter deux chaînes chinoises identiques au client.',
    fault: (root) => {
      const path = join(root, 'client.js')
      const original = readFileSync(path, 'utf8')
      const dup = '这是一个足够长的重复文案用来验证检查确实会红'
      const q = String.fromCharCode(39)
      const nl = String.fromCharCode(10)
      // 拼出两行完全相同的字面量（带引号！第一版忘了引号，拼出来的 JS 本身就不合法）
      const injected = nl + 'const ZZ_DUP = ' + q + dup + q + nl + 'const ZZ_DUP2 = ' + q + dup + q + nl
      writeFileSync(path, original + injected)
      return () => writeFileSync(path, original)
    },
    check: ['scripts/audit-duplicate-copy.mjs'],
  },
  {
    name: '打包缺必需文件',
    label: 'Contenu du paquet',
    files: ['package.json'],
    kb: 'pack-check-both-directions.md',
    what: 'Retirer un fichier requis de la liste de publication.',
    fault: (root) => {
      const path = join(root, 'package.json')
      const original = readFileSync(path, 'utf8')
      const data = JSON.parse(original)
      // 从**当前清单**里删一条，而不是硬编码一份「正确清单」——
      // 硬编码那份一旦落后于 package.json，还原时就会把过期的清单写回去（真机踩过：跑完门禁 files 少了两项）。
      data.files = data.files.filter((item) => item !== 'lib/gitee.js')
      writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
      return () => writeFileSync(path, original)
    },
    check: ['scripts/audit-pack.mjs'],
  },
  {
    name: '模式差异文档漂移',
    label: 'Modes du preflight',
    files: ['docs/preflight-modes.md'],
    kb: 'cheap-mode-needs-a-contract.md',
    what: 'Introduire un écart dans le document des modes.',
    fault: (root) => {
      const path = join(root, 'docs', 'preflight-modes.md')
      const original = readFileSync(path, 'utf8')
      writeFileSync(path, original + '\n手工加一行：这条说明文档被手改了\n')
      return () => writeFileSync(path, original)
    },
    check: ['scripts/render-preflight-modes.mjs', '--check'],
  },
  {
    name: '计数加不上总数',
    label: 'Compteurs d’état',
    files: ['scripts/lib-counts.mjs'],
    kb: 'counters-must-partition.md',
    what: 'Forcer le nombre de veilles hors plage à zéro.',
    fault: (root) => {
      const path = join(root, 'client.js')
      const original = readFileSync(path, 'utf8')
      // 把异步的 dormant 计数写死为 0 —— 和 0.9.104 修之前一模一样的病
      writeFileSync(path, original.replace('const dormant = byState.dormant', 'const dormant = 0'))
      return () => writeFileSync(path, original)
    },
    check: ['--test', '--test-name-pattern=Les quatre compteurs du haut', 'test/client.test.mjs'],
  },
]
