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
  'Le mode complet lance les injections. Le scénario connecté demande une activation explicite avec `DSH_SMOKE_HOST=1 node scripts/preflight.mjs`. Il simule les services de DSH et requiert une connexion GitHub via `gh`. La vérification interactive des profils Desktop et Web reste distincte.',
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
  console.log('Mise à jour de docs/preflight-modes.md (' + FAST_SKIPS.length + ' différences)')
} else if (process.argv.includes('--check')) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch {}
  if (current !== body) {
    console.log('FAIL Documentation des modes différente du catalogue. Exécuter node scripts/render-preflight-modes.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS Documentation des modes conforme au catalogue (' + FAST_SKIPS.length + ' contrôles)')
  }
} else {
  console.log(body)
}
