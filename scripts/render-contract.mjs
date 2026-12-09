// 把字段稳定性清单渲染成对外文档：契约要出现在客户看得见的地方，
// 不能只躺在 test/fixtures 里。
//
// 用法：
//   node scripts/render-contract.mjs           # 打印
//   node scripts/render-contract.mjs --write   # 写入 docs/contrat-json.fr.md
//   node scripts/render-contract.mjs --check   # 与文件比对（不一致退出码 1）
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'contract-stability.json'), 'utf8'))
const language = {
  file: 'contrat-json.fr.md',
  intro: [
    '# Contrat JSON des outils de SuperAgent',
    "Les outils proposant `format: 'json'` renvoient un objet qui contient `schemaVersion`. Sa valeur actuelle est `1`.",
    'Les outils `repo_here` et `github` renvoient du texte brut et ajoutent une ligne `[exit code: N]`. Pour obtenir directement les données JSON de GitHub, utilisez `gh api`.',
    '**Stabilité des champs.** Un champ stable conserve son nom et son rôle. Un champ expérimental peut changer ou disparaître. Un champ facultatif conserve son nom et apparaît dans certaines situations.',
  ],
  groups: { root: 'Racine', watcher: 'Chaque entrée de `watchers[]`', check: 'Chaque entrée de `checks[]`', result: 'Chaque entrée de `results[]`' },
  columns: '| Champ | Stabilité |',
  levels: { stable: 'Stable', experimental: 'Expérimental', optional: 'Facultatif' },
  footer: ['Chaque nouveau champ doit être déclaré dans `test/fixtures/contract-stability.json`.',
    'Pour actualiser ce document, exécutez `node scripts/render-contract.mjs --write`.'],
}

function render() {
  const lines = language.intro.flatMap((paragraph) => [paragraph, ''])
  for (const [tool, groups] of Object.entries(manifest)) {
    if (tool.startsWith('_')) continue
    lines.push('## ' + tool)
    lines.push('')
    for (const [group, fields] of Object.entries(groups)) {
      const where = language.groups[group] || '`' + group + '`'
      lines.push('**' + where + '**')
      lines.push('')
      lines.push(language.columns)
      lines.push('|---|---|')
      for (const [field, level] of Object.entries(fields)) {
        lines.push('| `' + field + '` | ' + (language.levels[level] || level) + ' |')
      }
      lines.push('')
    }
  }
  lines.push('---')
  lines.push('')
  lines.push(...language.footer)
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10)
}

const write = process.argv.includes('--write')
const check = process.argv.includes('--check')
const target = join(root, 'docs', language.file)
const text = render()
if (write) writeFileSync(target, text)
if (check) {
  if (!existsSync(target) || readFileSync(target, 'utf8') !== text) {
    console.error('FAIL ' + language.file + ' — node scripts/render-contract.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS JSON — fr')
  }
}
if (!write && !check) console.log(text)
