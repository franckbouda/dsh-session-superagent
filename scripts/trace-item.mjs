// Retracer les observations et les tentatives de réveil d’un élément. La commande node scripts/trace-item.mjs
// <numéro> lit l’état courant. Avec --demo, elle utilise uniquement les données d’exemple.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { itemTrace } from '../lib/watch.js'

const args = process.argv.slice(2)
const number = args.find((a) => !a.startsWith('--') && !a.endsWith('.json'))
const demo = args.includes('--demo')
const stateFlag = args.indexOf('--state')
const explicitState = stateFlag >= 0 ? args[stateFlag + 1] : null

if (!number) {
  console.log('Usage, node scripts/trace-item.mjs <numéro> [--demo] [--state <watchers.json>]')
  process.exit(2)
}

const DEMO = {
  repo: 'acme/widgets',
  seen: { 42: '2026-11-02T09:55:00.000Z', 43: '2026-11-02T09:40:00.000Z' },
  lastReported: { 42: '2026-11-02T09:55:00.000Z' },
  filteredLog: [{ at: '2026-11-02T09:30:00.000Z', number: 51, title: 'Ancien ticket fermé', reason: 'fermé' }],
  history: [
    { at: '2026-11-02T09:55:00.000Z', numbers: [42, 43], ok: true, reason: null },
    { at: '2026-11-02T09:41:00.000Z', numbers: [43], ok: false, reason: 'agent busy (running)' },
  ],
}

function statePath() {
  if (explicitState) return explicitState
  const dir = process.env.DSH_SUPERAGENT_STATE || join(homedir(), '.dsh', 'state', 'session-superagent')
  return join(dir, 'watchers.json')
}

let watchers = []
if (demo) {
  watchers = [DEMO]
  console.log('Démonstration avec des données fictives.')
} else {
  const file = statePath()
  if (!existsSync(file)) {
    console.log('État introuvable dans ' + file)
    console.log('Utiliser --demo ou indiquer un fichier avec --state.')
    process.exit(1)
  }
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  watchers = Object.values(raw.watchers || {})
  console.log('État lu dans ' + file + ' (' + watchers.length + ' veilles)')
}

let found = 0
for (const watcher of watchers) {
  const trace = itemTrace(watcher, number)
  if (!trace) continue
  const touches = trace.seen || trace.reported || trace.filtered.length || trace.wakes.length
  if (!touches) continue
  found += 1
  console.log('')
  console.log('=== #' + trace.number + ' @ ' + (trace.repo || '?') + ' ===')
  console.log('Résultat, ' + trace.verdict)
  if (trace.seen) console.log('Position de lecture (seen) ' + trace.seen + ' (seules les modifications ultérieures peuvent réveiller la session)')
  if (trace.reported) console.log('Dernier signalement (lastReported) ' + trace.reported)
  for (const item of trace.filtered) console.log('Filtrage, ' + item.at + ' ' + item.reason + ' ' + String(item.title || '').slice(0, 40))
  for (const item of trace.wakes) console.log('Tentative de réveil, ' + item.at + ' ' + (item.ok ? 'réussite' : 'échec (' + (item.reason || 'inconnu') + ')'))
}

if (found === 0) {
  console.log('')
  console.log('#' + number + ' ne figure dans aucune veille. Vérifier le numéro et le dernier sondage.')
  process.exitCode = 1
}
