// 把字段稳定性清单渲染成对外文档：契约要出现在客户看得见的地方，
// 不能只躺在 test/fixtures 里。
//
// 用法：
//   node scripts/render-contract.mjs           # 打印
//   node scripts/render-contract.mjs --write   # 写入 docs/json-契约.md
//   node scripts/render-contract.mjs --check   # 与文件比对（不一致退出码 1）
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'contract-stability.json'), 'utf8'))
const copy = {
  zh: {
    file: 'json-契约.md',
    intro: [
      '# JSON 契约（由 `scripts/render-contract.mjs` 生成，不要手改）',
      "**除 `repo_here` 与 `github` 外的工具**都支持 `format: 'json'`，返回带 `schemaVersion` 的对象（当前 `1`）。",
      "这两个例外是**给人读的原始文本**，不是 JSON：它们既没有 `format` 参数，输出末尾还会追加一行 `[exit code: N]` —— 直接 `JSON.parse` 会报 `Unexpected non-whitespace character after JSON`。要结构化数据请直接用 `gh api`。",
      '**稳定性**：`稳定` = 不会无故改名或删除；`实验` = 可能变化，请容忍缺失；`可选` = 只在特定状态出现，出现时名称固定。',
    ],
    groups: { root: '顶层', watcher: '`watchers[]` 每条', check: '`checks[]` 每条', result: '`results[]` 每条' },
    columns: '| 字段 | 稳定性 |',
    levels: { stable: '稳定', experimental: '实验', optional: '可选' },
    footer: ['新增字段必须登记在 `test/fixtures/contract-stability.json`，否则 `node --test` 会红；',
      '这份文档由清单生成，跑 `node scripts/render-contract.mjs --write` 刷新。'],
  },
  fr: {
    file: 'json-契约.fr.md',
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
      'Pour actualiser les deux versions de ce document, exécutez `node scripts/render-contract.mjs --write`.'],
  },
}

function render(locale) {
  const language = copy[locale]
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
if (write || check) {
  for (const [locale, language] of Object.entries(copy)) {
    const target = join(root, 'docs', language.file)
    const text = render(locale)
    if (write) writeFileSync(target, text)
    if (check && (!existsSync(target) || readFileSync(target, 'utf8') !== text)) {
      console.error('FAIL ' + language.file + ' — node scripts/render-contract.mjs --write')
      process.exitCode = 1
    }
  }
  if (!process.exitCode) console.log('PASS JSON — zh / fr')
} else {
  console.log(render(process.argv.includes('--fr') ? 'fr' : 'zh'))
}
