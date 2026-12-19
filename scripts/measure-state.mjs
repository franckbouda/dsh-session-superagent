// Mesurer la taille des réponses /state pour plusieurs volumes de veilles. Le budget réel du contrôle figure dans
// LIMIT_KB et s’applique aux scénarios représentatifs du panneau de session.
import { statusView } from '../lib/watch.js'

const counts = process.argv.slice(2).map(Number).filter((n) => n > 0)
const sizes = counts.length > 0 ? counts : [1, 5, 20, 50, 100]

function makeWatcher(index, titleUnit) {
  const now = Date.now()
  return {
    id: 'acme/repo-' + index + '#session-1',
    repo: 'acme/repo-' + index,
    sessionId: 'session-1',
    intervalSec: 60,
    enabled: true,
    observe: index % 7 === 0,
    isolated: index % 5 === 0,
    activeHours: index % 4 === 0 ? '09:00-23:00' : null,
    filters: { labels: index % 3 === 0 ? ['ai-fix', 'bug'] : [], onlyAssigned: index % 2 === 0 },
    deferReason: index % 9 === 0 ? 'cap-session' : null,
    lastDeferred: index % 9 === 0 ? 'Douze réveils dans l’heure pour cette session.' : null,
    silentWakes: index % 11 === 0 ? 2 : 0,
    cursor: new Date(now - index * 60000).toISOString(),
    lastPoll: new Date(now - index * 30000).toISOString(),
    lastWake: index % 2 === 0 ? new Date(now - index * 120000).toISOString() : null,
    lastError: index % 13 === 0 ? 'GitHub a interrompu la réponse. Une nouvelle tentative est programmée.' : null,
    lastReopened: index % 17 === 0 ? 42 : null,
    repoAccess: { push: index % 6 !== 0, archived: false, hasIssues: true },
    filteredLog: Array.from({ length: 5 }, (_, k) => ({ at: new Date(now - k * 1000).toISOString(), number: 100 + k, title: 'Exemple ' + k, reason: 'fermé' })),
    absorbedLog: Array.from({ length: 5 }, (_, k) => ({ at: new Date(now - k * 1000).toISOString(), number: 200 + k, title: 'Élément regroupé ' + k })),
    history: Array.from({ length: 10 }, (_, k) => ({ at: new Date(now - k * 60000).toISOString(), numbers: [100 + k], ok: true, reason: null })),
  }
}

console.log('Surveillances / Titre / JSON statusView / Moyenne')
console.log('---|---|---|---')
const rows = []
const GROUPS = [['UTF-8', '€'], ['emoji', '😀']]
for (const count of sizes) {
  for (const [group, titleUnit] of GROUPS) {
  const list = Array.from({ length: count }, (_, i) => makeWatcher(i, titleUnit))
  // Reproduire les journaux de filtrage, l’historique et les événements joints à la projection de /state.
  const view = statusView(list)
  view.watchers = view.watchers.map((w, index) => ({
    ...w,
    // La route /state omet onlyNewComments quand il vaut false, tandis que statusView expose la valeur booléenne.
    // JSON.stringify ignore les valeurs undefined.
    ...(w.onlyNewComments === true ? {} : { onlyNewComments: undefined }),
    // La projection ne précise executionMode qu’en mode worker. Le mode inline reste implicite.
    ...(w.executionMode === 'worker' ? {} : { executionMode: undefined }),
    // Inclure l’élément du dernier réveil affiché dans la fenêtre du panneau. Ce champ particulier à /state doit
    // couvrir une entrée de taille maximale autorisée.
    lastWakeItem: {
      number: String(100 + index),
      title: titleUnit.repeat(60),
      kind: index % 3 === 0 ? 'pr' : 'issue',
    },
    filteredLog: list[index].filteredLog.slice(-5),
    history: list[index].history.slice(-5),
    // Limiter les événements par veille en fonction du nombre de veilles, avec un plafond de six et un budget
    // global de 240.
    events: Array.from({ length: Math.max(1, Math.min(6, Math.floor(240 / count))) }, (_, k) => ({
      at: new Date(Date.now() - k * 60000).toISOString(),
      kind: k % 3 === 0 ? 'wake' : (k % 3 === 1 ? 'filter' : 'poll'),
      text: 'Événement ' + k + ' avec une description de longueur habituelle',
    })),
  }))
  const t0 = performance.now()
  const json = JSON.stringify(view)
  const ms = performance.now() - t0
  const bytes = Buffer.byteLength(json, 'utf8')
  rows.push({ count, group, bytes, ms })
  console.log(count + ' | ' + group + ' | ' + (bytes / 1024).toFixed(1) + ' KB | ' + (bytes / count / 1024).toFixed(2) + ' KB')
  }
}

// Mesurer vingt veilles pour le scénario de session soumis au budget. La série à cent veilles sert à observer
// l’évolution de la charge lorsque le nombre d’événements par veille diminue.
const LIMIT_KB = 50
const REALISTIC = 20
// Comparer au plafond le scénario le plus volumineux, y compris celui avec des émojis dans les titres.
const realisticRows = rows.filter((row) => row.count === REALISTIC)
const worst = realisticRows.reduce((a, b) => (b.bytes > a.bytes ? b : a), realisticRows[0] || rows[rows.length - 1])
const label = worst.count + ' surveillances (' + worst.group + ' dans le titre)'
if (worst.bytes / 1024 > LIMIT_KB) {
  console.log('---')
  console.log('FAIL ' + label + ' ' + (worst.bytes / 1024).toFixed(1) + ' ko, plus de ' + LIMIT_KB + ' ko. Réduire les champs exposés.')
  process.exitCode = 1
} else {
  console.log('---')
  console.log('PASS ' + label + ' ' + (worst.bytes / 1024).toFixed(1) + ' KB ≤ ' + LIMIT_KB + ' KB · ' +
    'Durée de génération ' + worst.ms.toFixed(1) + ' ms')
}
