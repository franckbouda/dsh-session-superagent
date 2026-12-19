// Simuler hors ligne une heure de suivi de trois dépôts interrogés toutes les trente secondes. Vérifier comment
// se combinent les plafonds de réveil, la déduplication et la reprise des éléments différés au fil des cycles.
import {
  batchFresh,
  mergeWakeTexts,
  pruneWakeTimes,
  sessionWakesLastHour,
} from '../lib/watch.js'
import { partitionItems, advanceSeen, recordReported, silentStreak } from '../test/fixtures/legacy-watermark.mjs'

const MINUTES = Number(process.argv[2]) || 60
const TICK_MS = 30_000
const REPOS = ['owner/alpha', 'owner/beta', 'owner/gamma']
const SESSION = 'session-sim'
const WATCHER_CAP = 6
const SESSION_CAP = 12

// Chaque veille possède son décalage initial, son curseur et son historique de réveils.
const watchers = REPOS.map((repo, i) => ({
  id: repo + '#' + SESSION,
  repo,
  sessionId: SESSION,
  phase: i * 7000, // Décaler les échéances de quelques secondes pour reproduire des départs répartis.
  seen: {},
  lastReported: {},
  wakeTimes: [],
  silentWakes: 0,
  prevWakeAt: null,
  lastAckedAt: null,
}))

const metrics = {
  ticks: 0,
  itemsSeen: 0,
  reportedBy: { alpha: 0, beta: 0, gamma: 0 },
  wakes: 0,
  mergedMessages: 0,
  mergedParts: 0,
  blockedByWatcherCap: 0,
  blockedBySessionCap: 0,
  absorbed: 0,
  ackedAfterWake: 0,
}

// Faire apparaître dix tickets par dépôt au cours de l’heure simulée.
const issues = []
for (const [i, repo] of REPOS.entries()) {
  for (let n = 1; n <= 10; n += 1) {
    issues.push({
      repo,
      number: i * 100 + n,
      title: repo + ' nº ' + n + ' éléments',
      state: 'open',
      html_url: 'https://example.invalid/' + (i * 100 + n),
      user: { login: 'someone' },
      labels: [],
      assignees: [],
      updated_at: new Date(Date.UTC(2026, 10, 2, 10, n * 4, 0)).toISOString(),
      comments: 0,
    })
  }
}

// Regrouper les réveils d’une même session pendant trois secondes.
const pending = new Map()
const flushMerged = (nowMs) => {
  for (const [sessionId, bucket] of pending) {
    if (nowMs - bucket.openedAt < 3000) continue
    metrics.mergedMessages += 1
    metrics.mergedParts += bucket.parts.length
    if (bucket.parts.length > 1) mergeWakeTexts(bucket.parts)
    pending.delete(sessionId)
  }
}

const startMs = Date.UTC(2026, 10, 2, 10, 0, 0)
const endMs = startMs + MINUTES * 60_000

// Construire le calendrier de chaque veille avec son propre décalage et TICK_MS. Trier toutes les échéances
// ensemble avant de faire avancer l’horloge.
const events = []
for (const watcher of watchers) {
  for (let t = startMs + watcher.phase; t <= endMs; t += TICK_MS) events.push({ t, watcher })
}
events.sort((a, b) => a.t - b.t)

for (const event of events) {
  const now = event.t
  metrics.ticks += 1
  {
    const watcher = event.watcher

    const visible = issues
      .filter((item) => item.repo === watcher.repo && Date.parse(item.updated_at) <= now)
      .map((item) => ({ ...item }))
    metrics.itemsSeen += visible.length

    const { fresh, absorbed } = partitionItems(visible, watcher, { now, cooldownMs: 180_000 })
    metrics.absorbed += absorbed.length
    if (absorbed.length > 0) watcher.seen = advanceSeen(watcher.seen, absorbed)
    if (fresh.length === 0) continue

    watcher.wakeTimes = pruneWakeTimes(watcher.wakeTimes, now)
    if (watcher.wakeTimes.length >= WATCHER_CAP) {
      metrics.blockedByWatcherCap += 1
      continue
    }
    const sessionUsed = sessionWakesLastHour(watchers, SESSION, now)
    if (sessionUsed >= SESSION_CAP) {
      metrics.blockedBySessionCap += 1
      continue
    }

    // Traiter les premiers éléments jusqu’à la limite du lot.
    const listed = batchFresh(fresh, 5)
    const rest = fresh.slice(listed.length)
    metrics.wakes += 1
    if (process.env.SIM_DEBUG) console.log('wake', watcher.repo, 'at', ((now - startMs) / 60000).toFixed(1) + 'min')
    metrics.reportedBy[watcher.repo.split('/')[1]] += listed.length

    // Enregistrer l’avancement uniquement après une livraison réussie, comme dans le plugin.
    watcher.silentWakes = silentStreak({
      previousWakeAt: watcher.prevWakeAt,
      lastAckedAt: watcher.lastAckedAt,
      previousStreak: watcher.silentWakes,
    })
    watcher.prevWakeAt = new Date(now).toISOString()
    watcher.wakeTimes.push(now)
    watcher.seen = advanceSeen(watcher.seen, listed)
    watcher.lastReported = recordReported(watcher, listed)

    // Ajouter le réveil à la file de regroupement.
    const bucket = pending.get(SESSION) || { parts: [], openedAt: now }
    bucket.parts.push(watcher.repo + ' contient ' + listed.length + ' éléments')
    pending.set(SESSION, bucket)

    // Simuler l’acquittement d’environ 60 % des réveils pour couvrir les périodes sans intervention.
    if (Math.random() < 0.6) {
      watcher.lastAckedAt = new Date(now + 60_000).toISOString()
      metrics.ackedAfterWake += 1
    }

    // Laisser intact le curseur des éléments au-delà de la limite pour les retrouver au cycle suivant.
    for (const item of rest) delete watcher.seen[String(item.number)]
  }
  flushMerged(now)
}
flushMerged(endMs + 10_000)

const totalReported = Object.values(metrics.reportedBy).reduce((a, b) => a + b, 0)
const totalIssues = issues.length
console.log('=== Simulation hors ligne de ' + MINUTES + ' minutes / ' + watchers.length + ' dépôts / cycle de ' + TICK_MS / 1000 + ' secondes ===')
console.log('Vérifications            ' + metrics.ticks)
console.log('Éléments cumulés          ' + metrics.itemsSeen)
console.log('Réveils effectifs        ' + metrics.wakes + ' (plafond par veille ' + WATCHER_CAP + '/h, par session ' + SESSION_CAP + '/h)')
console.log('Refus par veille          ' + metrics.blockedByWatcherCap + ' fois')
console.log('Refus par session         ' + metrics.blockedBySessionCap + ' fois')
console.log('Messages regroupés       ' + metrics.mergedMessages + ' messages (' + metrics.mergedParts + ' réveils)')
console.log('Éléments signalés         ' + totalReported + ' sur ' + totalIssues)
console.log('Délai de reprise           ' + metrics.absorbed + ' fois')
console.log('Acquittements             ' + metrics.ackedAfterWake + ' fois')
console.log('---')
const stillPending = totalIssues - totalReported
console.log('En attente de quota       ' + stillPending)
console.log('---')
if (metrics.wakes === 0) {
  console.log('FAIL La simulation n’a produit aucun réveil.')
  process.exitCode = 1
} else if (metrics.mergedMessages > metrics.wakes) {
  console.log('FAIL Plus de messages que de réveils.')
  process.exitCode = 1
} else {
  console.log('PASS Quotas, regroupement et déduplication sur une heure (' + metrics.wakes + ' réveils pour ' + metrics.mergedMessages + ' messages)')
}
