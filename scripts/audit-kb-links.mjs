// Vérifier les renvois KB du code vers les fiches de la base de connaissances. Une fiche renommée ou un
// commentaire supprimé peut dissocier une règle du comportement qu’elle explique.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const KB = join(ROOT, 'docs', 'kb')

// Conserver au moins le nombre de renvois établi lors de l’audit de référence.
const BASELINE = 19

// Exiger les renvois essentiels sur le choix des priorités, les notifications et les permissions.
const MUST_COVER = ['priority-configurable.md', 'assignment-signal.md', 'filter-explainability.md', 'triage-signal-table.md', 'error-must-have-next-step.md', 'windows-secrets-perms.md', 'token-scopes.md']

const SOURCES = ['client.js', ...readdirSync(join(ROOT, 'lib')).filter((n) => n.endsWith('.js')).map((n) => join('lib', n))]

const refs = []
for (const rel of SOURCES) {
  const text = readFileSync(join(ROOT, rel), 'utf8')
  for (const m of text.matchAll(/\/\/\s*KB:\s*([\w.-]+\.md)/g)) refs.push({ rel, name: m[1] })
}

const names = new Set(refs.map((r) => r.name))
const missing = [...names].filter((name) => !existsSync(join(KB, name)))
const uncovered = MUST_COVER.filter((name) => !names.has(name))

console.log('Renvois vers la base, ' + refs.length + ' dans ' + names.size + ' fiches')
console.log('Fichiers concernés ' + [...new Set(refs.map((r) => r.rel))].join(', '))
console.log('---')

let bad = 0
if (missing.length > 0) {
  console.log('FAIL Fiches introuvables dans la base.')
  for (const name of missing) console.log('  ' + name + ' ← ' + refs.filter((r) => r.name === name).map((r) => r.rel).join(', '))
  bad += 1
} else {
  console.log('PASS Chaque renvoi mène à une fiche existante.')
}

if (refs.length < BASELINE) {
  console.log('FAIL Nombre de renvois en baisse, ' + refs.length + ' contre ' + BASELINE + ' au minimum.')
  bad += 1
} else {
  console.log('PASS Nombre de renvois suffisant (' + refs.length + ' ≥ ' + BASELINE + ')')
}

if (uncovered.length > 0) {
  console.log('FAIL Les fiches suivantes restent sans référence dans le code.' + uncovered.join(', '))
  bad += 1
} else {
  console.log('PASS Le code cite chaque comportement essentiel (' + MUST_COVER.length + ' fiches)')
}

if (bad > 0) process.exitCode = 1
