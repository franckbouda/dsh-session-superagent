// Simuler la croissance du fichier watchers.json sur plusieurs jours avec les calculs du suivi. Une croissance
// persistante signale notamment un historique insuffisamment borné.
// node scripts/measure-growth.mjs [jours]
import { pruneWakeTimes, pushEvent, pushFiltered, pushHistory } from '../lib/watch.js'
import { bumpDailyWakes, pruneSeen, pushAbsorbed } from '../test/fixtures/legacy-watermark.mjs'

const DAYS = Number(process.argv[2]) || 30
const WATCHERS = 20
// Un cycle simulé toutes les dix minutes suffit pour atteindre rapidement les plafonds des historiques. La
// fréquence influence surtout la vitesse de remplissage.
const POLLS_PER_DAY = 144
const DAY_MS = 24 * 3600 * 1000
const now0 = Date.now() - DAYS * DAY_MS

const state = {}
for (let w = 0; w < WATCHERS; w += 1) {
  state['acme/r' + w + '#s'] = { repo: 'acme/r' + w, events: [], history: [], filteredLog: [], absorbedLog: [], seen: {}, wakeTimes: [], dailyWakes: null, lastWakeItem: null }
}

const kb = (value) => (Buffer.byteLength(JSON.stringify(value)) / 1024).toFixed(1)

function row(label) {
  const first = Object.values(state)[0]
  const sizes = {
    events: first.events.length, history: first.history.length, filtered: first.filteredLog.length,
    absorbed: first.absorbedLog.length, seen: Object.keys(first.seen).length, wakeTimes: first.wakeTimes.length,
  }
  console.log(label.padEnd(7), (kb(state) + ' KB').padStart(9), JSON.stringify(sizes))
}

row('Jour 0')
let issue = 1000
for (let day = 1; day <= DAYS; day += 1) {
  for (let poll = 0; poll < POLLS_PER_DAY; poll += 1) {
    const now = now0 + day * DAY_MS + poll * 60000
    const at = new Date(now).toISOString()
    for (const key of Object.keys(state)) {
      const entry = state[key]
      entry.events = pushEvent(entry.events, { kind: 'poll', text: 'Un événement simulé par cycle', at })
      // Introduire un nouvel élément toutes les trente itérations pour faire avancer le curseur.
      if (poll % 30 === 0) {
        issue += 1
        entry.seen[String(issue)] = at
      }
      entry.seen = pruneSeen(entry.seen, { now })
      if (poll % 20 === 0) entry.filteredLog = pushFiltered(entry.filteredLog, { at, number: issue, title: 'Titre', reason: 'fermé' })
      if (poll % 30 === 0) entry.absorbedLog = pushAbsorbed(entry.absorbedLog, [{ number: issue, title: 'Titre' }], at)
      if (poll % 60 === 0) {
        entry.history = pushHistory(entry.history, { at, numbers: [issue], ok: true })
        entry.dailyWakes = bumpDailyWakes(entry.dailyWakes, at)
        entry.wakeTimes = pruneWakeTimes([...entry.wakeTimes, at], at)
        // Le dernier réveil remplace le précédent. Sa taille reste indépendante de la durée de la simulation.
        entry.lastWakeItem = { number: String(issue), title: '€'.repeat(60), kind: 'issue' }
      }
    }
  }
  if ([1, 7, 30].includes(day) || day === DAYS) row('Jour ' + day + ' ')
}

const totalKb = Number(kb(state))
const LIMIT_KB = 200
if (totalKb > LIMIT_KB) {
  console.log('---')
  console.log('FAIL ' + WATCHERS + ' surveillances pendant ' + DAYS + ' jours, ' + totalKb + ' ko, plus de ' + LIMIT_KB + ' ko. Vérifiez les limites des listes.')
  process.exitCode = 1
} else {
  console.log('---')
  console.log('PASS ' + WATCHERS + ' surveillances pendant ' + DAYS + ' jours, ' + totalKb + ' KB ≤ ' + LIMIT_KB + ' KB (' +
    (totalKb / WATCHERS).toFixed(1) + ' ko par surveillance)')
}
