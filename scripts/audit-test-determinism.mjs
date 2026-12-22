// Recenser les dépendances possibles au réseau, à l’heure et aux outils réels gh ou git. Une relecture distingue
// les appels à simuler des tests d’intégration délibérés. Référence historique de la base de connaissances,
// flaky-gate.md.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(root, 'test')
const files = readdirSync(testDir).filter((name) => name.endsWith('.test.mjs'))

// Rechercher les appels effectifs. Les URL présentes dans les jeux de données ne suffisent pas à établir un accès
// réseau.
const SIGNALS = [
  { key: 'network', pattern: /\bfetch\(|execFileSync\('curl'|https?\.request\(/, why: 'Appel réseau réel' },
  { key: 'gh', pattern: /execFileSync\('gh'|spawnSync\('gh'/, why: 'Appel de gh' },
  { key: 'git', pattern: /execFileSync\('git'|spawnSync\('git'/, why: 'Appel de Git' },
  { key: 'clock', pattern: /Date\.now\(\)|new Date\(\)/, why: 'Dépendance à la date courante' },
  { key: 'temp', pattern: /mkdtempSync\(/, why: 'Répertoire temporaire' },
]

const findings = []
for (const name of files) {
  const text = readFileSync(join(testDir, name), 'utf8')
  const lines = text.split(String.fromCharCode(10))
  for (const signal of SIGNALS) {
    lines.forEach((line, index) => {
      if (/^\s*(\/\/|\*)/.test(line)) return // Ignorer les commentaires.
      if (signal.pattern.test(line)) findings.push({ file: name, line: index + 1, kind: signal.key, why: signal.why, text: line.trim().slice(0, 80) })
    })
  }
}

const byKind = {}
for (const item of findings) (byKind[item.kind] ||= []).push(item)

console.log('Analyse de ' + files.length + ' fichiers de test, ' + findings.length + ' sources à vérifier.')
console.log('---')
for (const [kind, items] of Object.entries(byKind)) {
  console.log(kind + ' (' + items.length + ') —  ' + items[0].why)
  const seen = new Set()
  for (const item of items) {
    const key = item.file + ':' + item.line
    if (seen.has(key)) continue
    seen.add(key)
    if (seen.size <= 6) console.log('  ' + key + '  ' + item.text)
  }
  if (items.length > 6) console.log('  Autres cas, ' + (items.length - 6) + ' occurrences')
}
console.log('---')
console.log('Les tests d’intégration peuvent légitimement utiliser un environnement réel. Examiner chaque cas.')
