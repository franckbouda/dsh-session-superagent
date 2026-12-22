// Générer docs/regressions.fr.md à partir des cas de scripts/regression-list.mjs, également exécutés par
// scripts/regression-cases.mjs. Chaque cas documente le défaut injecté et la vérification attendue.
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
  console.log('Mise à jour de docs/regressions.fr.md (' + CASES.length + ' cas)')
} else if (process.argv.includes('--check')) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch {}
  if (current !== body) {
    console.log('FAIL Régénérez le document avec node scripts/render-regression-doc.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS Liste des régressions conforme (' + CASES.length + ' cas)')
  }
} else {
  console.log(body)
}
