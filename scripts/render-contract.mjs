// Produire la documentation du contrat public à partir des données de stabilité des champs utilisées dans les
// tests. Les utilisateurs doivent pouvoir consulter ces garanties sans lire les jeux de tests.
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
  lines.push(
    "## Modification depuis le panneau",
    "",
    "Dans `GET /state`, `sessionUsage` vaut `null` sans session ciblée ou si aucun suivi ne lui est associé. Avec `?sessionId=…`, les compteurs horaires et le plafond concernent uniquement cette session.",
    "",
    "Sur `GET /state` et dans les veilles de `watch_status`, `nextPollAt` donne l'échéance estimée en UTC, au format ISO 8601. Elle tient compte du premier passage et d'un délai imposé par la forge. Sa valeur est `null` lorsqu'aucun passage automatique n'est prévu. Une collecte en cours ou la suspension de l'ordinateur peut retarder le passage effectif.",
    "",
    "Lors de la modification d'une surveillance de dépôt, `POST /watch` accepte `expectedRepositoryRule`, la règle affichée à l'ouverture du formulaire, avec `repositoryRule`, la règle souhaitée. Le serveur compare les valeurs normalisées et renvoie HTTP 409 avec le code `watcher_changed` si la règle a changé. Il faut relire la surveillance avant d'enregistrer à nouveau. Une règle de comparaison invalide renvoie HTTP 400. La création peut imposer `createOnly: true` pour refuser tout remplacement.",
    '',
  )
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
