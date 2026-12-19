// Décomposer le temps avant un réveil à l’aide des calculs de lib/watch.js. À l’intervalle de suivi et au
// décalage initial s’ajoutent, selon la configuration, les horaires actifs, le délai de reprise et le plafond
// horaire.
import {
  inActiveHours,
  jitterMs,
  msUntilActiveWindow,
  nextDelayMs,
  nextWaketimeAt,
  pruneWakeTimes,
} from '../lib/watch.js'

const intervalSec = Math.max(30, Number(process.argv[2]) || 60)
const every = intervalSec * 1000

const t0 = Date.UTC(2026, 10, 2, 2, 0, 0) // 10 h à Pékin
const fmt = (ms) => {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return (m > 0 ? m + ' min ' : '') + s + ' s'
}

const rows = []
let cumulative = 0
const add = (label, cost, note) => {
  cumulative += Math.max(0, cost)
  rows.push({ label, cost: Math.max(0, cost), cumulative, note })
}

console.log('Un ticket est ouvert à 10 h. La session est libre et le délai entre deux vérifications vaut ' + intervalSec + ' s.')
console.log('')

add('1. Ouverture', 0, 'Action initiale')

const phase = jitterMs('repo#session', Math.min(5000, every * 0.1))
// Un événement arrivant juste après un contrôle peut attendre tout un intervalle plus le décalage initial.
add('2. Détection', every + phase, 'Au plus un cycle (' + fmt(every) + ') et un décalage de ' + Math.round(phase) + ' ms stable dans une même session.')

add('3. Délai de reprise', 0, 'Seules les actions récentes du compte courant déclenchent ce délai.')

const hours = '09:00-23:00'
const hoursOpen = inActiveHours(hours, new Date(t0))
add('4. Plages actives', hoursOpen ? 0 : msUntilActiveWindow(hours, new Date(t0)),
  hoursOpen ? 'Heure comprise dans ' + hours + ', envoi immédiat' : 'Hors de ' + hours + ', attendre l’ouverture')

// Pour illustrer le plafond, supposer une intervention toutes les cinq minutes jusqu’à cinq minutes avant le
// calcul.
const cap = 6
const wakeTimes = Array.from({ length: cap }, (_, i) => t0 - (cap - i) * 5 * 60_000)
const freeAt = nextWaketimeAt(pruneWakeTimes(wakeTimes, t0), cap, t0)
add('5. Quota horaire', Math.max(0, freeAt - t0), 'Supposons que la session ait déjà reçu ' + cap + ' réveils. Attendre la prochaine place.')

console.log('Étape                     Durée          Cumul       Explication')
console.log('--------------------------  ------------  ----------  ------------------------------------------')
for (const row of rows) {
  console.log(row.label.padEnd(28) + fmt(row.cost).padEnd(14) + fmt(row.cumulative).padEnd(12) + row.note)
}
console.log('')
console.log('Délai courant avec les deux premières étapes, environ ' + fmt(every + phase) + '.')
console.log('Délai maximal avec la file pleine, environ ' + fmt(cumulative) + '.')
console.log('')
console.log('Réglages conseillés')
console.log('  · Réduire l’intervalle accélère la détection et augmente le nombre de requêtes.')
console.log('  · Réduire le quota évite les interruptions et augmente l’attente.')
console.log('  · Consulter le compteur de réveils par dépôt avant de modifier les seuils.')
console.log('')
const backoff = [1, 2, 3, 4].map((n) => fmt(nextDelayMs({ consecutiveFailures: n }, every)))
console.log('Délai entre tentatives après plusieurs échecs, ' + backoff.join(' → ') + ', ramené au premier succès à ' + fmt(every) + '.')
