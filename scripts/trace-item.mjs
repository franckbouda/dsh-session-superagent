// Retracer les observations et les tentatives de réveil d’un élément. La commande node scripts/trace-item.mjs
// <numéro> lit l’état courant. Avec --demo, elle utilise uniquement les données d’exemple.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { itemTrace, formatTraceText, noTraceText } from '../lib/watch.js'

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

const traces = watchers.map((watcher) => itemTrace(watcher, number)).filter((trace) => trace
  && Boolean(trace.seen || trace.reported || trace.filtered.length || trace.absorbed.length || trace.wakes.length))
console.log('')
console.log(traces.length ? formatTraceText(traces) : noTraceText(number))
if (!traces.length) process.exitCode = 1
