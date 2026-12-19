import test from 'node:test'
// Audit T30 : ces cas modifiaient process.env.DSH_SUPERAGENT_STATE sans jamais le restaurer —
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

import { decodeBody } from '../lib/body.js'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import * as watchModule from '../lib/watch.js'
import {
  linkedPrNote,
  pickLinkedPullRequests,
  TRIAGE_SIGNALS,
  assignmentNote,
  priorityScore,
  classifyGhError,
  parseGhInclude,
  accessNote,
  pickSuggestion,
  mergeWakeTexts,
  msUntilActiveWindow,
  nextWaketimeAt,
  bumpDailyWakes,
  busierThanUsual,
  countCapped,
  dailySummary,
  durationText,
  pushEvent,
  repoBadges,
  stalenessNote,
  sessionWakesLastHour,
  splitBatch,
  statusView,
  silentStreak,
  shouldRunCleanup,
  suggestSessionCap,
  summarizeByRepo,
  stateReasonNote,
  repoStructureNote,
  buildCommentBatchQuery,
  commentSummaryLine,
  parseCommentBatch,
  countReasons,
  jitterMs,
  retryAfterMs,
  scheduleNextPollIso,
  throttleDelayMs,
  applyWatcherAction, batchFresh, decideWake, formatWatchText,
  hasAckLabel,
  itemTrace, nextDelayMs, normalizeFilters, passesFilters, pruneWakeTimes, isUnsafePattern, resolveTarget,
  inActiveHours, mergePollResult, filterReason, pushFiltered, DEFAULT_FILTERS,
  staleWorktrees, worktreePlan,
} from '../lib/watch.js'
import { partitionItems, splitFresh, advanceSeen, recordReported, pruneSeen, newestUpdatedAt } from './fixtures/legacy-watermark.mjs'

const item = (number, updatedAt) => ({ number, updated_at: updatedAt, state: 'open', title: `t${number}`, html_url: `https://x/${number}`, user: { login: 'me' } })

test('Quand l’état est vide, tous les éléments sont signalés comme nouveaux', () => {
  const items = [item(1, '2026-01-01T00:00:00Z'), item(2, '2026-01-02T00:00:00Z')]
  assert.equal(splitFresh(items, {}).length, 2)
})

test('La date enregistrée pour chaque élément évite de signaler deux fois la même mise à jour', () => {
  const items = [item(2, '2026-01-02T00:00:00Z')]
  const state = { seen: { 2: '2026-01-02T00:00:00Z' } }
  assert.equal(splitFresh(items, state).length, 0, 'une date updated_at identique ne signale aucun changement')
})

test('Une mise à jour plus récente d’un élément connu est signalée à son tour', () => {
  const items = [item(2, '2026-01-03T00:00:00Z')]
  const state = { seen: { 2: '2026-01-02T00:00:00Z' } }
  assert.equal(splitFresh(items, state).length, 1)
})

test('Le curseur global fixe une date minimale uniquement pour les éléments jamais vus', () => {
  const items = [item(5, '2026-01-05T00:00:00Z')]
  assert.equal(splitFresh(items, { cursor: '2026-01-06T00:00:00Z' }).length, 0)
  assert.equal(splitFresh(items, { cursor: '2026-01-04T00:00:00Z' }).length, 1)
})

test('advanceSeen enregistre chaque élément signalé et conserve les clés existantes', () => {
  const next = advanceSeen({ 1: 'a' }, [item(2, 'b'), item(3, 'c')])
  assert.deepEqual(next, { 1: 'a', 2: 'b', 3: 'c' })
})

test('decideWake refuse de réveiller un agent occupé et autorise le réveil d’un agent inactif', () => {
  assert.equal(decideWake('running').ok, false)
  assert.match(decideWake('running').reason, /Session occupée/)
  assert.equal(decideWake('idle').ok, true)
  assert.equal(decideWake(undefined).ok, true, 'un état inconnu ne bloque pas le réveil')
  // quand l’agent principal attend une sous-tâche, son status reste idle (le status ne reflète que sa propre phase) —
  // seul la sonde de sous-tâches peut bloquer ce chemin (test utilisateur du 2026-11-15 : tâche principale sans conversation, deux sous-tâches en cours).
  const busySub = decideWake('idle', { known: true, running: 2 })
  assert.equal(busySub.ok, false, 'quand une sous-tâche tourne, le réveil doit être refusé')
  assert.match(busySub.reason, /Sous-tâches en cours : 2/)
  assert.equal(decideWake('idle', { known: true, running: 0 }).ok, true, 'quand toutes les sous-tâches sont terminées, réveil normal')
  assert.equal(decideWake('idle', { known: false, running: 0 }).ok, true, 'quand la sonde est injoignable, continuer selon l’ancien comportement')
})

test('formatWatchText est le bon de tâche : type/étiquettes/assignation/lien complets', () => {
  const rich = {
    number: 7, updated_at: '2026-01-07T00:00:00Z', state: 'open', title: 't7',
    html_url: 'https://x/7', user: { login: 'me' },
    labels: [{ name: 'bug' }, { name: 'ai-fix' }],
    assignees: [{ login: 'alice' }],
  }
  const text = formatWatchText('o/r', [rich])
  assert.match(text, /^\[SuperAgent\] o\/r — 1 nouvelle activité\./)
  assert.match(text, /#7 \[ouvert\] t7 — @me \(ticket\) Étiquettes : bug, ai-fix Assignés : @alice https:\/\/x\/7/)
  assert.match(text, /AGENTS\.md/)
  assert.match(text, /respecte AGENTS\.md et le périmètre/)
})

test('formatWatchText donne les entrées non dépliées sous forme de numéros, sans perdre d’information', () => {
  const text = formatWatchText('o/r', [item(1, '2026-01-01T00:00:00Z')], { more: 3, restNumbers: [2, 3, 4] })
  assert.match(text, /3 autres : #2 #3 #4/)
})

test('newestUpdatedAt renvoie la date de mise à jour la plus récente', () => {
  const fresh = [item(1, '2026-01-01T00:00:00Z'), item(2, '2026-03-01T00:00:00Z')]
  assert.equal(newestUpdatedAt(fresh), '2026-03-01T00:00:00Z')
  assert.equal(newestUpdatedAt([]), null)
})

test('Le délai de refroidissement évite de signaler les changements dus à notre propre intervention', () => {
  const now = Date.parse('2026-01-01T00:00:30Z')
  const items = [item(9, '2026-01-01T00:00:20Z')]
  const state = { seen: { 9: '2026-01-01T00:00:10Z' }, lastReported: { 9: now - 20_000 } }
  assert.equal(splitFresh(items, state, { now, cooldownMs: 180_000 }).length, 0)
})

test('Le signalement des mises à jour reprend après le délai de refroidissement', () => {
  const now = Date.parse('2026-01-01T00:10:00Z')
  const items = [item(9, '2026-01-01T00:09:50Z')]
  const state = { seen: { 9: '2026-01-01T00:09:40Z' }, lastReported: { 9: now - 200_000 } }
  assert.equal(splitFresh(items, state, { now, cooldownMs: 180_000 }).length, 1)
})

test('recordReported tamponne chaque élément signalé (et jette les périmés)', () => {
  const now = 1_700_000_000_000
  const recent = now - 60 * 1000          // il y a une minute : encore dans la fenêtre
  const ancient = now - 40 * 24 * 3600 * 1000  // il y a 40 jours : devrait depuis longtemps être jeté
  const next = recordReported({ lastReported: { 1: recent, 2: ancient } }, [item(3, 'x')], now)
  assert.equal(next[1], recent, 'celui qui est dans la fenêtre doit être conservé (le jugement de cooldown en a encore besoin)')
  assert.equal(next[2], undefined, 'celui qui est hors fenêtre doit être jeté (T36 M1 : auparavant, ça ne faisait qu’augmenter ; 30 jours pouvaient atteindre 14 Mo)')
  assert.equal(next[3], now)
})

test('partitionItems absorbe notre propre mise à jour sans la mettre en attente', () => {
  const now = Date.parse('2026-01-01T00:00:30Z')
  const items = [item(9, '2026-01-01T00:00:20Z')]
  const state = { seen: { 9: '2026-01-01T00:00:10Z' }, lastReported: { 9: now - 20_000 } }
  const { fresh, absorbed } = partitionItems(items, state, { now, cooldownMs: 180_000 })
  assert.equal(fresh.length, 0)
  assert.equal(absorbed.length, 1)
})

test('Les mises à jour déjà absorbées ne réapparaissent pas à la fin du délai de refroidissement', () => {
  const t0 = Date.parse('2026-01-01T00:00:30Z')
  const items = [item(9, '2026-01-01T00:00:20Z')]
  let state = { seen: { 9: '2026-01-01T00:00:10Z' }, lastReported: { 9: t0 - 20_000 } }
  const first = partitionItems(items, state, { now: t0, cooldownMs: 180_000 })
  state = { ...state, seen: advanceSeen(state.seen, first.absorbed) }
  const later = partitionItems(items, { ...state, lastReported: {} }, { now: t0 + 600_000, cooldownMs: 180_000 })
  assert.equal(later.fresh.length, 0, 'le curseur avait déjà enregistré cette modification')
  assert.equal(later.absorbed.length, 0)
})

test('applyWatcherAction : pause / resume / delete ne touchent que la ligne cible', () => {
  const makeState = () => ({
    watchers: {
      'a/b#s1': { id: 'a/b#s1', repo: 'a/b', sessionId: 's1', enabled: true, lastError: 'boom' },
      'c/d#s2': { id: 'c/d#s2', repo: 'c/d', sessionId: 's2', enabled: true, lastError: null },
    },
  })

  let state = makeState()
  assert.deepEqual(applyWatcherAction(state, { action: 'pause', id: 'a/b#s1' }), { ok: true, action: 'pause', id: 'a/b#s1', enabled: false })
  assert.equal(state.watchers['a/b#s1'].enabled, false)
  assert.equal(state.watchers['c/d#s2'].enabled, true, 'ne doit pas toucher aux autres entrées en passant')

  state = makeState()
  state.watchers['a/b#s1'].enabled = false
  // avant la pause, on était en backoff d’échecs consécutifs : nextAt est dans le futur. À la reprise, s’il n’est pas effacé,
  // la première instruction du tick du minuteur sautera en silence — l’utilisateur voit « après la reprise, rien ne se déclenche jamais ».
  state.watchers['a/b#s1'].nextAt = new Date(Date.now() + 25 * 60 * 1000).toISOString()
  state.watchers['a/b#s1'].deferReason = 'backoff'
  // le compteur d’échecs se nettoie aussi : `bumpFailure` s’en sert pour le backoff exponentiel ; le laisser haut revient à dire qu’un retry manuel
  // qui échoue une fois retombe immédiatement sur le maximum de 30 minutes (PR #65 review Low 2).
  state.watchers['a/b#s1'].consecutiveFailures = 4
  assert.deepEqual(applyWatcherAction(state, { action: 'resume', id: 'a/b#s1' }), { ok: true, action: 'resume', id: 'a/b#s1', enabled: true })
  assert.equal(state.watchers['a/b#s1'].lastError, null, 'à la reprise, effacer l’ancienne erreur ; ne pas laisser le satellite rouge dès le départ')
  assert.equal(state.watchers['a/b#s1'].nextAt, null, 'à la reprise, la fenêtre de backoff doit être effacée, sinon le tick sautera en silence (rapport utilisateur du 2026-11-17)')
  assert.equal(state.watchers['a/b#s1'].deferReason, null, 'à la reprise, effacer l’ancienne raison de report')
  assert.equal(state.watchers['a/b#s1'].consecutiveFailures, 0, 'à la reprise, effacer le compteur d’échecs et recalculer le backoff depuis l’intervalle le plus court')
  assert.equal(state.watchers['c/d#s2'].nextAt, undefined, 'ne doit pas toucher aux autres entrées')
  assert.equal(state.watchers['c/d#s2'].consecutiveFailures, undefined, 'ne doit pas toucher aux autres entrées')

  state = makeState()
  assert.deepEqual(applyWatcherAction(state, { action: 'delete', id: 'a/b#s1' }), { ok: true, action: 'delete', id: 'a/b#s1', deleted: true })
  assert.equal(state.watchers['a/b#s1'], undefined)
  assert.ok(state.watchers['c/d#s2'], 'la suppression ne doit pas emporter les autres entrées')

  state = makeState()
  assert.equal(applyWatcherAction(state, { action: 'nope', id: 'a/b#s1' }).ok, false, 'une action inconnue doit être refusée')
  assert.equal(applyWatcherAction(state, { action: 'pause', id: 'x/y#zz' }).ok, false, 'un id inconnu doit être refusé')
  assert.equal(applyWatcherAction({}, { action: 'pause', id: 'a/b#s1' }).ok, false, 'un état vide doit être refusé')
  assert.equal(Object.keys(makeState().watchers).length, 2, 'un appel refusé ne doit pas changer l’état')
})

// ── distillation concurrentielle : filtres / lot / backoff / limite horaire ──────────────────────────

test('passesFilters : saute par défaut les bots, les brouillons et les non-open', () => {
  const bot = { number: 1, state: 'open', user: { login: 'dependabot[bot]', type: 'Bot' } }
  const draft = { number: 2, state: 'open', user: { login: 'me' }, draft: true, pull_request: {} }
  const closed = { number: 3, state: 'closed', user: { login: 'me' } }
  const ok = { number: 4, state: 'open', user: { login: 'me' } }
  assert.equal(passesFilters(bot), false)
  assert.equal(passesFilters(draft), false)
  assert.equal(passesFilters(closed), false)
  assert.equal(passesFilters(ok), true)
  // si ces vannes sont explicitement désactivées, ne pas bloquer
  assert.equal(passesFilters(bot, { skipBots: false }), true)
  assert.equal(passesFilters(closed, { skipClosed: false }), true)
})

test('passesFilters : liste blanche/noire de labels et « assignés uniquement »', () => {
  const withLabels = (names) => ({ number: 9, state: 'open', user: { login: 'me' }, labels: names.map((name) => ({ name })) })
  assert.equal(passesFilters(withLabels(['bug']), normalizeFilters({ labels: ['AI-Fix'] })), false, 'casse différente mais ce label n’est pas là')
  assert.equal(passesFilters(withLabels(['ai-fix']), normalizeFilters({ labels: ['AI-Fix'] })), true, 'la correspondance des labels ignore la casse')
  assert.equal(passesFilters(withLabels(['bug', 'wontfix']), normalizeFilters({ ignoreLabels: ['wontfix'] })), false)
  assert.equal(passesFilters(withLabels(['bug']), normalizeFilters({ ignoreLabels: ['wontfix'] })), true)

  const assigned = { number: 10, state: 'open', user: { login: 'me' }, assignees: [{ login: 'Alice' }] }
  assert.equal(passesFilters(assigned, normalizeFilters({ onlyAssigned: true })), true)
  assert.equal(passesFilters(assigned, normalizeFilters({ onlyAssigned: true, assignee: 'alice' })), true)
  assert.equal(passesFilters(assigned, normalizeFilters({ onlyAssigned: true, assignee: 'bob' })), false)
  assert.equal(passesFilters(withLabels(['bug']), normalizeFilters({ onlyAssigned: true })), false, 'sans assignation, sauter')
})

test('normalizeFilters traite avec indulgence les entrées sales', () => {
  const f = normalizeFilters({ labels: [' a ', '', 'b'], skipBots: false, assignee: '  ' })
  assert.deepEqual(f.labels, ['a', 'b'])
  assert.equal(f.skipBots, false)
  assert.equal(f.assignee, null)
  assert.equal(normalizeFilters(null).skipDrafts, true)
})

test('batchFresh ne prend que les N premières ; N invalide retombe sur 3', () => {
  const list = [1, 2, 3, 4, 5]
  assert.deepEqual(batchFresh(list, 2), [1, 2])
  assert.deepEqual(batchFresh(list, 0), [1, 2, 3])
  assert.deepEqual(batchFresh([], 5), [])
})

test('nextDelayMs : les échecs doublent ; dans le budget, maximum 30 minutes ; au-delà du budget, maximum 2 heures', () => {
  const base = 30000
  assert.equal(nextDelayMs({ consecutiveFailures: 0 }, base), base)
  assert.equal(nextDelayMs({ consecutiveFailures: 1 }, base), 60000)
  assert.equal(nextDelayMs({ consecutiveFailures: 3 }, base), 240000)
  // le 5ᵉ est encore dans le budget : 30 minutes maximum
  // avec base=30 s : 5 échecs = 30 s×32 = 16 minutes (pas encore le maximum de 30 minutes)
  assert.equal(nextDelayMs({ consecutiveFailures: 5 }, base), 16 * 60 * 1000)
  // avec une base de 60 s, le maximum devient visible : 5 fois → coupé à 30 minutes
  assert.equal(nextDelayMs({ consecutiveFailures: 5 }, 60000), 30 * 60 * 1000, 'dans le budget, maximum 30 minutes')
  // à partir du 6ᵉ, on dépasse le budget : une fois toutes les 2 heures (auparavant, 30 minutes en retry jusqu’à la fin des temps)
  // base 30 s : 20 fois = 30 s×120 = 1 heure (plafond du multiplicateur hors budget : 120)
  assert.equal(nextDelayMs({ consecutiveFailures: 20 }, base), 60 * 60 * 1000)
  // avec base 60 s, on atteint vraiment le maximum de 2 heures
  assert.equal(nextDelayMs({ consecutiveFailures: 20 }, 60000), 2 * 60 * 60 * 1000, 'au-delà du budget, maximum 2 heures')
})

test('pruneWakeTimes ne conserve que les réveils de la dernière heure', () => {
  const now = Date.parse('2026-11-01T12:00:00Z')
  const times = [
    Date.parse('2026-11-01T10:00:00Z'),
    Date.parse('2026-11-01T11:30:00Z'),
    Date.parse('2026-11-01T11:59:00Z'),
  ]
  assert.deepEqual(pruneWakeTimes(times, now), [times[1], times[2]])
  assert.deepEqual(pruneWakeTimes(undefined, now), [])
})

test('hasAckLabel : insensible à la casse, reconnaît l’étiquette', () => {
  const done = { labels: [{ name: 'bug' }, { name: 'SuperAgent:traité' }] }
  const nope = { labels: [{ name: 'bug' }] }
  assert.equal(hasAckLabel(done), true)
  assert.equal(hasAckLabel(done, 'SuperAgent:traité'), true)
  assert.equal(hasAckLabel(nope), false)
  assert.equal(hasAckLabel({}), false)
  assert.equal(hasAckLabel({ labels: ['SuperAgent:traité'] }), true, 'les étiquettes sous forme de chaîne doivent aussi être reconnues')
})

test('pruneSeen : les enregistrements trop âgés et trop nombreux sont jetés ; les restants du plus récent au plus ancien', () => {
  const now = Date.parse('2026-11-01T12:00:00Z')
  const seen = {
    1: '2026-08-01T00:00:00Z',   // il y a plus de 90 jours, trop âgé
    2: '2026-10-31T12:00:00Z',   // il y a 1 jour
    3: '2026-10-20T12:00:00Z',   // il y a 12 jours
    4: 'date invalide',
  }
  const kept = pruneSeen(seen, { now })
  assert.deepEqual(Object.keys(kept).sort(), ['2', '3'])
  assert.equal(kept['2'], '2026-10-31T12:00:00.000Z')

  const capped = pruneSeen(seen, { now, maxEntries: 1 })
  assert.deepEqual(Object.keys(capped), ['2'], 'quand il y en a trop, seul le plus récent reste')
  assert.deepEqual(pruneSeen(undefined, { now }), {})
})

test('worktreePlan : chemins sûrs, branches par paires, différents à chaque fois', () => {
  const a = worktreePlan({ workdir: 'D:/repo/', repo: 'MYCF711/dsh-session-superagent', sessionTag: 'session-1e82afca-8be2', stamp: 1730000000000 })
  assert.ok(a.dir.startsWith('D:/repo/.dsh-zhuli/MYCF711-dsh-session-superagent-1e82afca-'), a.dir)
  assert.equal(a.branch, 'zhuli/' + a.id)
  const b = worktreePlan({ workdir: 'D:/repo', repo: 'MYCF711/dsh-session-superagent', sessionTag: 'session-1e82afca-8be2', stamp: 1730000001000 })
  assert.notEqual(a.id, b.id, 'des horodatages différents doivent donner des worktrees différents')
  const odd = worktreePlan({ workdir: 'D:/repo', repo: 'a b/c!d', sessionTag: 'session-!!!', stamp: 1 })
  assert.ok(!odd.id.includes(' '), 'les espaces doivent être nettoyés : ' + odd.id)
  assert.ok(!odd.id.includes('!'), 'les caractères spéciaux doivent être nettoyés : ' + odd.id)
})

test('formatWatchText avec explication de l’espace de travail isolé / de l’échec d’isolation', () => {
  const one = [item(1, '2026-01-01T00:00:00Z')]
  const ok = formatWatchText('o/r', one, { isolation: { dir: 'D:/x/.dsh-zhuli/a', branch: 'zhuli/a' } })
  assert.ok(ok.includes('[Espace de travail isolé] D:/x/.dsh-zhuli/a'), ok)
  assert.ok(ok.includes('zhuli/a'))
  assert.ok(ok.includes('travaille dans ce répertoire'))
  const bad = formatWatchText('o/r', one, { isolation: { error: 'not a git repo' } })
  assert.ok(bad.includes('[Échec de l\'isolation] not a git repo'), bad)
  const plain = formatWatchText('o/r', one)
  assert.ok(!plain.includes('isolé'), 'sans option d’isolement, ce passage ne doit pas apparaître')
})

test('decodeBody : UTF-8 décodé normalement, les octets GBK pris en charge en secours automatique', () => {
  const utf8 = Buffer.from('D:/étude/x', 'utf8')
  assert.equal(decodeBody(utf8), 'D:/étude/x')
  // La séquence GBK A8 A6 représente « é » et ne constitue pas un préfixe UTF-8 valide.
  const gbk = Buffer.from([0x44, 0x3a, 0x2f, 0xa8, 0xa6, 0x74, 0x75, 0x64, 0x65])
  assert.equal(decodeBody(gbk), 'D:/étude')
  assert.equal(decodeBody(Buffer.alloc(0)), '')
})

test('staleWorktrees : ne choisit que les trop âgés ; les entrées sales sont sautées', () => {
  const now = Date.parse('2026-11-01T12:00:00Z')
  const entries = [
    { name: 'old', mtimeMs: now - 5 * 24 * 3600 * 1000 },
    { name: 'fresh', mtimeMs: now - 3600 * 1000 },
    { name: 'bad', mtimeMs: 'x' },
    null,
  ]
  assert.deepEqual(staleWorktrees(entries, { now }).map((e) => e.name), ['old'])
  assert.deepEqual(staleWorktrees(entries, { now, keepMs: 0 }).map((e) => e.name), ['old', 'fresh'])
  assert.equal(staleWorktrees([]).length, 0)
  assert.equal(staleWorktrees(undefined).length, 0)
})

test('chaque nom que lib/index.js importe de watch.js doit vraiment être exporté', () => {
  // déjà vécu : en ajoutant une fonction à watch.js, on a oublié d’écrire le fichier, alors que index.js l’importait déjà — node --check ne le détecte pas,
  // c’est au redémarrage de l’hôte que tout le plugin échoue au chargement. Ce cas garde précisément ce trou.
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const marker = "} from './watch.js'"
  const end = src.indexOf(marker)
  assert.ok(end > 0, 'le bloc d’import de watch.js dans index.js est introuvable')
  const start = src.lastIndexOf('import {', end) + 'import {'.length
  const names = src.slice(start, end).split(',').map((v) => v.trim()).filter(Boolean)
  assert.ok(names.length > 5, 'seulement ' + names.length + ' noms analysés ; la logique d’analyse est peut-être fausse')
  const missing = names.filter((n) => !(n in watchModule))
  assert.deepEqual(missing, [], 'ces noms ne sont pas exportés depuis watch.js : ' + missing.join(', '))
})

test('inActiveHours : plage ordinaire / traversée de nuit / valeur vide', () => {
  const at = (h, m = 0) => new Date(2026, 10, 1, h, m)
  assert.equal(inActiveHours('09:00-23:00', at(12)), true)
  assert.equal(inActiveHours('09:00-23:00', at(3)), false)
  assert.equal(inActiveHours('09:00-23:00', at(23, 0)), false, 'intervalle ouvert à droite ; 23:00 ne compte plus')
  assert.equal(inActiveHours('22:00-06:00', at(2)), true, 'la traversée de nuit doit tenir')
  assert.equal(inActiveHours('22:00-06:00', at(12)), false)
  assert.equal(inActiveHours('', at(3)), true, 'vide = toujours actif')
  assert.equal(inActiveHours('invalide', at(3)), true, 'un format incorrect dégénère en toujours actif')
  assert.equal(inActiveHours('09:00-09:00', at(3)), true, 'des bornes identiques sont aussi traitées comme toujours actif')
})

test('inActiveHours : n’importe quelle plage multi-segments hit, points-virgules et nuit mixte actifs, chaîne entière invalide toujours fail-open', () => {
  const at = (h, m = 0) => new Date(2026, 10, 1, h, m)
  const office = '09:00-12:00,14:00-23:00'
  assert.equal(inActiveHours(office, at(13)), false)
  assert.equal(inActiveHours(office, at(13, 59)), false)
  assert.equal(inActiveHours(office, at(14)), true)
  assert.equal(inActiveHours(office, at(22, 59)), true)
  assert.equal(inActiveHours(office, at(23)), false, 'conserver l’intervalle ouvert à droite d’un segment ; 23:00 est terminé')
  assert.equal(inActiveHours(office, at(23, 59)), false, '14:00-23:00 ne contient pas 23:59')

  const mixed = '22:00-02:00;09:00-10:00'
  assert.equal(inActiveHours(mixed, at(23, 59)), true, 'le segment de nuit traverse couvre 23:59')
  assert.equal(inActiveHours(mixed, at(1, 59)), true)
  assert.equal(inActiveHours(mixed, at(2)), false)
  assert.equal(inActiveHours(mixed, at(9, 30)), true, 'le deuxième segment doit aussi participer au some')
  assert.equal(inActiveHours(mixed, at(10)), false)
  assert.equal(inActiveHours(mixed, at(12)), false)

  for (const bad of ['09:00-12:00,', ',09:00-12:00', '09:00-12:00,,14:00-23:00', '09:00-12:00; ;14:00-23:00', '09:00-12:00,bad']) {
    assert.equal(inActiveHours(bad, at(13)), true, 'compatibilité avec les anciennes valeurs invalides : échec d’analyse de la chaîne entière, toujours fail-open : ' + bad)
  }
  assert.equal(inActiveHours('09:00-12:00,00:00-00:00', at(13)), true, 'n’importe quelle plage toute la journée reste toute la journée')
})

test('mergePollResult : les champs de config font foi depuis le disque ; seuls les résultats de sondage sont réécrits', () => {
  const stored = { id: 'a/b#s1', enabled: false, intervalSec: 30, filters: { labels: ['x'] }, seen: {}, lastPoll: 'old' }
  const polled = { id: 'a/b#s1', enabled: true, intervalSec: 999, seen: { 1: 'now' }, lastPoll: 'new', lastWake: 'w', extraGarbage: 1 }
  const merged = mergePollResult(stored, polled)
  assert.equal(merged.enabled, false, 'la pause ne doit pas être réécrite en « en cours » par la fin du tick')
  assert.equal(merged.intervalSec, 30, 'l’intervalle appartient à la config ; il n’est pas écrasé depuis la mémoire')
  assert.deepEqual(merged.filters, { labels: ['x'] }, 'les filtres appartiennent à la config')
  assert.deepEqual(merged.seen, { 1: 'now' }, 'seen est un résultat de sondage ; il doit être réécrit')
  assert.equal(merged.lastPoll, 'new')
  assert.equal(merged.lastWake, 'w')
  assert.equal(merged.extraGarbage, undefined, 'les champs mémoire hors liste blanche ne vont pas sur le disque')
})

test('filterReason : chaque filtrage donne une raison en langage humain', () => {
  const base = { number: 1, state: 'open', user: { login: 'me' } }
  assert.equal(filterReason(base), null, 'quand rien n’est configuré, cela doit passer')
  assert.equal(filterReason({ ...base, state: 'closed' }), 'élément fermé')
  assert.equal(filterReason({ ...base, draft: true }), 'PR en brouillon')
  assert.equal(filterReason({ ...base, user: { login: 'x[bot]' } }), 'robot')
  assert.equal(filterReason({ ...base, labels: [{ name: 'wontfix' }] }, normalizeFilters({ ignoreLabels: ['wontfix'] })), 'étiquette exclue : wontfix')
  assert.equal(filterReason({ ...base, labels: [{ name: 'bug' }] }, normalizeFilters({ labels: ['ai-fix'] })), 'étiquettes attendues : ai-fix')
  assert.equal(filterReason(base, normalizeFilters({ onlyAssigned: true })), 'sans responsable')
  assert.equal(filterReason({ ...base, assignees: [{ login: 'bob' }] }, normalizeFilters({ onlyAssigned: true, assignee: 'alice' })), 'non attribué à @alice')
})

test('pushFiltered : le tampon circulaire ne garde que les max plus récents', () => {
  let log
  for (let i = 0; i < 8; i += 1) log = pushFiltered(log, { number: i, reason: 'r' + i }, 5)
  assert.equal(log.length, 5)
  assert.deepEqual(log.map((x) => x.number), [3, 4, 5, 6, 7])
})

test('formatWatchText apporte le « goal/règles » du watcher dans le message, et aplatit les retours à la ligne', () => {
  const one = [item(1, '2026-01-01T00:00:00Z')]
  const without = formatWatchText('o/r', one)
  const withGoal = formatWatchText('o/r', one, { goal: 'Traiter les tickets de widget' + String.fromCharCode(10) + 'Deuxième ligne' })
  assert.notEqual(without, withGoal, 'le message avec goal doit différer de celui sans (0.8.8 avait oublié la concaténation)')
  assert.ok(withGoal.includes('Objectif : Traiter les tickets de widget Deuxième ligne'), withGoal)
})

test('mergePollResult doit préserver filteredLog (le « récemment filtré » du panneau s’appuie sur lui pour atterrir sur le disque)', () => {
  const stored = { id: 'a/b#s1', enabled: true, filters: { labels: [] } }
  const polled = { id: 'a/b#s1', filteredLog: [{ at: 'now', number: 7, title: 't', reason: 'robot' }] }
  const merged = mergePollResult(stored, polled)
  assert.deepEqual(merged.filteredLog, polled.filteredLog, 'si filteredLog fuit la liste blanche, il sera illisible pour toujours')
})

test('classifyGhError : transforme les erreurs brutes de gh en langage humain (EOF déjà vécu en vrai)', () => {
  const cases = [
    ['Get "https://api.github.com/repos/a/b/issues?per_page=20": EOF', 'network', 'Connexion à GitHub interrompue'],
    ['HTTP 401: Bad credentials', 'auth', 'gh auth login'],
    ['HTTP 404: Not Found', 'notfound', 'Vérifiez le chemin du dépôt et les droits du compte'],
    ['gh: command not found', 'nogh', 'PATH'],
    ['HTTP 403: API rate limit exceeded', 'ratelimit', 'Limite de requêtes'],
    ['something odd', 'other', ''],
  ]
  for (const [input, kind, hintPart] of cases) {
    const got = classifyGhError(input)
    assert.equal(got.kind, kind, input)
    assert.equal(typeof got.hint, 'string', input + ' : le hint doit être une chaîne')
    if (hintPart) {
      assert.ok(got.hint.includes(hintPart), `${input} -> ${got.hint}`)
    } else {
      // « other » a maintenant aussi une indication de secours : il doit y avoir une « prochaine étape », sans cibler une cause précise
      assert.ok(got.hint.length > 0, `${input} : l’indication de secours ne peut pas être vide`)
      assert.ok(got.hint.includes('watch_doctor') || got.hint.includes('nouvelle tentative'), `${input} : le secours doit donner la prochaine étape : ${got.hint}`)
    }
  }
  // les URL longues doivent être comprimées, sinon le panneau sera envahi par une adresse API entière
  const short = classifyGhError('Get "https://api.github.com/repos/a/b/issues?state=all&per_page=20": EOF').short
  assert.ok(!short.includes('api.github.com'), short)
  assert.ok(short.length <= 60, short)
})

test('parseGhInclude : analyse de la ligne de statut / ETag / corps de --include', () => {
  const LF = String.fromCharCode(10)
  const sample = [
    'HTTP/2.0 200 OK',
    'etag: W/"abc123"',
    'content-type: application/json',
    '',
    '[{"number":1}]',
  ].join(LF)
  const parsed = parseGhInclude(sample)
  assert.equal(parsed.status, 200)
  assert.equal(parsed.etag, 'W/"abc123"')
  assert.equal(parsed.body, '[{"number":1}]')

  // 304 : pas de corps, mais le statut doit être reconnaissable (ce chemin ne compte pas dans la limite de débit)
  const notModified = ['HTTP/2.0 304 Not Modified', 'etag: W/"abc123"', '', ''].join(LF)
  assert.equal(parseGhInclude(notModified).status, 304)

  // corps pur (ancien gh ou changement de format futur) : ne pas casser, traiter comme 0
  const plain = parseGhInclude('[1,2,3]')
  assert.equal(plain.status, 0)
  assert.equal(plain.body, '[1,2,3]')
})

test('l’ETag n’avance qu’après la réelle consommation de ce cycle (pas d’avance en report, sinon le 304 avalerait le reste à faire)', async () => {
  const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const lines = source.split(/\r?\n/)

  // 1) la forme « etag analysé = écrit dans entry immédiatement » ne doit plus exister
  const eager = lines.filter((line) => /entry\.etag\s*=/.test(line) && !/\bcommitEtag\b/.test(line))
  assert.equal(eager.length, 0, 'l’ETag doit être soumis via commitEtag, pas assigné sur place : ' + eager.join(' | '))

  // 2) commitEtag doit exister et n’écrire que quand pendingEtag a une valeur
  assert.ok(/const pendingEtag = parsed\.etag/.test(source), 'pendingEtag doit venir du résultat d’analyse de ce cycle')
  assert.ok(/const commitEtag = \(\) => \{ if \(pendingEtag\) entry\.etag = pendingEtag \}/.test(source),
    'commitEtag n’écrit que quand il y a une valeur')

  // 3) aucune soumission d’ETag avant le return de chaque branche « report » — ces branches laissent volontairement seen/cursor intacts,
  //    si l’ETag avançait, la requête conditionnelle suivante recevrait 304 et repartirait directement, fresh ne serait pas recalculé — perte d’événements.
  const poll = source.slice(source.indexOf('async function pollWithItems')).split('\n}\n')[0]
  const deferred = poll.split(/entry\.lastDeferred\s*=\s*say\('fr\./).slice(1)
    .filter((block) => !block.startsWith('observation_seule_'))
  assert.ok(deferred.length >= 5, 'On doit retrouver les reports de quota, de session et d’admission.')
  for (const block of deferred) {
    const beforeReturn = block.split(/\breturn\b/)[0]
    assert.doesNotMatch(beforeReturn, /commitEtag\(\)/, 'Pas de validation de l’ETag lors d’un report.')
  }

  // 4) le module se charge toujours normalement, l’interface __test n’a pas changé
  const mod = await import('../lib/index.js?etag=' + Date.now())
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof mod.__test.readState, 'function')
})

test('au-delà de 10 minutes, un 304 n’est plus censé faire confiance à l’ETag (en vrai, le commentaire #11 avait été avalé par un 304)', async () => {
  const mod = await import('../lib/index.js?etag-behavior=' + Date.now())
  const stale = { etag: 'W/"old"', lastFreshAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() }
  assert.equal(mod.__test.settleNotModified(stale, Date.now()), 'etag-stale')
  assert.equal(stale.etag, undefined, 'après expiration, l’ETag doit être jeté ; le cycle suivant re-récupère tout')
  assert.equal(stale.deferReason, 'etag-stale')
  const fresh = { etag: 'W/"new"', lastFreshAt: new Date().toISOString() }
  assert.equal(mod.__test.settleNotModified(fresh, Date.now()), 'unchanged')
  assert.equal(fresh.etag, 'W/"new"', 'un ETag frais ne doit pas être effacé par erreur')
})

test('jitterMs : une même veille a toujours le même décalage, et il reste dans la fenêtre', () => {
  const a = jitterMs('owner/repo#session-1', 5000)
  const b = jitterMs('owner/repo#session-1', 5000)
  assert.equal(a, b, 'la même clé doit être stable, sinon le débogage n’y retrouve pas son compte')
  assert.ok(a >= 0 && a < 5000, 'le décalage doit tomber dans la fenêtre : ' + a)
  // des clés différentes ne doivent pas s’entasser au même point (prendre 20 entrées pour voir la distribution)
  const offsets = new Set(Array.from({ length: 20 }, (_, i) => jitterMs('repo#' + i, 5000)))
  assert.ok(offsets.size > 8, '20 veilles doivent se disperser ; en réalité, seulement ' + offsets.size + ' décalages ont été utilisés')
  assert.equal(jitterMs('x', 0), 0, 'quand la fenêtre est 0, pas de gigue')
})

test('parseGhInclude lit les en-têtes de limite de débit (format de sortie gh réel)', () => {
  const LF = String.fromCharCode(10)
  const sample = [
    'HTTP/2.0 200 OK',
    'ETag: W/"e1"',
    'X-Ratelimit-Limit: 5000',
    'X-Ratelimit-Remaining: 120',
    'X-Ratelimit-Reset: 1793608466',
    '',
    '[]',
  ].join(LF)
  const parsed = parseGhInclude(sample)
  assert.equal(parsed.remaining, 120)
  assert.equal(parsed.limit, 5000)
  assert.equal(parsed.resetAt, new Date(1793608466 * 1000).toISOString())
})

test('throttleDelayMs : quota suffisant = on n’y touche pas ; quota serré = on repousse jusqu’à la réinitialisation (1 heure max)', () => {
  const now = Date.parse('2026-11-02T08:00:00.000Z')
  // suffisant : pas de report
  assert.equal(throttleDelayMs({ remaining: 4000, resetAt: '2026-11-02T09:00:00.000Z', now }), 0)
  // en-tête absent : pas de report
  assert.equal(throttleDelayMs({ remaining: null, now }), 0)
  // serré : attendre la réinitialisation (+1 s de marge)
  const wait = throttleDelayMs({ remaining: 10, resetAt: '2026-11-02T08:10:00.000Z', now })
  assert.equal(wait, 10 * 60 * 1000 + 1000)
  // réinitialisation au-delà de 1 heure : maximum 1 heure
  assert.equal(throttleDelayMs({ remaining: 10, resetAt: '2026-11-02T12:00:00.000Z', now }), 3600 * 1000)
  // réinitialisation déjà passée : pas de report
  assert.equal(throttleDelayMs({ remaining: 10, resetAt: '2026-11-02T07:00:00.000Z', now }), 0)
})

test('Retry-After : en limite de débit stage 2, on attend ce que dit le serveur, sans deviner', () => {
  const LF = String.fromCharCode(10)
  const sample = ['HTTP/2.0 403 Forbidden', 'Retry-After: 42', '', ''].join(LF)
  assert.equal(parseGhInclude(sample).retryAfter, 42)
  assert.equal(retryAfterMs(42), 42000)
  assert.equal(retryAfterMs(0), 0, 's’il n’en donne pas, ne pas reporter')
  assert.equal(retryAfterMs('abc'), 0, 'quand il ne se parse pas, traiter comme absent')
  // Issue #76 : on ne bride plus Retry-After — au minimum le délai communiqué par GitHub.
  assert.equal(retryAfterMs(3599), 3599 * 1000, 'sous 1 h')
  assert.equal(retryAfterMs(3600), 3600 * 1000, 'égal à 1 h')
  assert.equal(retryAfterMs(7200), 7200 * 1000, '2 h de pause -> 2 h d\'attente (issue #76)')
  assert.equal(retryAfterMs(99999), 99999 * 1000, 'au-dessus de 1 h')
  assert.equal(retryAfterMs(7200, { capMs: 3600 * 1000 }), 3600 * 1000, 'plafond explicite toujours disponible')
  // Horloge contrôlée : échéance du prochain sondage = now + attente (même échéance que le panneau).
  const T0 = Date.parse('2026-12-09T00:00:00Z')
  assert.equal(scheduleNextPollIso(T0, retryAfterMs(7200)), new Date(T0 + 7200 * 1000).toISOString())
  assert.equal(scheduleNextPollIso(T0, retryAfterMs('abc')), new Date(T0).toISOString(), 'en-tête absent -> aucun report')
})

test('countReasons : cumule par raison et trie par nombre (quand le client demande « pourquoi pas de réveil », il faut une réponse)', () => {
  let counts = {}
  counts = countReasons(counts, 'étiquettes attendues : ai-fix')
  counts = countReasons(counts, 'étiquettes attendues : ai-fix')
  counts = countReasons(counts, 'robot')
  assert.deepEqual(counts, { 'étiquettes attendues : ai-fix': 2, robot: 1 })
  assert.deepEqual(countReasons(counts, ''), counts, 'une raison vide n’est pas comptée')
  // les kinds ont une limite, et ce sont les plus nombreux qui sont conservés
  let many = {}
  for (let i = 0; i < 30; i += 1) many = countReasons(many, 'Motif' + i, { maxKinds: 5 })
  assert.equal(Object.keys(many).length, 5)
  assert.deepEqual(Object.keys(countReasons({}, 'x', { maxKinds: 5 })), ['x'])
})

test('le message de réveil apporte « pourquoi ces entrées » (donner seulement le résultat sans les bases empêche le destinataire de régler les filtres)', () => {
  const items = [{ number: 7, title: 'Corriger la connexion', state: 'open', html_url: 'https://x/7', user: { login: 'a' }, labels: [], assignees: [] }]
  const text = formatWatchText('o/r', items, {
    changedTotal: 9,
    batchLimit: 1,
    skippedReasons: { 'étiquettes attendues : ai-fix': 5, 'robot': 3, 'brouillon': 0 },
  })
  assert.ok(text.includes('[Pourquoi ces éléments]'), text.slice(0, 120))
  assert.ok(text.includes('9 changements'), 'il doit être dit combien de changements au total')
  assert.ok(text.includes('1 prioritaire'), 'il doit être dit comment ce lot a été tronqué')
  assert.ok(text.includes('étiquettes attendues : ai-fix × 5') && text.includes('robot × 3'), 'il doit être dit ce qui a été sauté')
  assert.ok(!text.includes('brouillon × 0'), 'ne pas gonfler avec les comptes à 0')

  // sans information de base, ne pas ajouter une ligne sortie de nulle part
  const plain = formatWatchText('o/r', items, {})
  assert.ok(!plain.includes('[Pourquoi ces éléments]'), 'sans information, ne pas inventer')
})

test('les critères d’achèvement du message de réveil sont trois observations (esprit Given-When-Then)', () => {
  const items = [{ number: 1, title: 'x', state: 'open', html_url: 'https://x/1', user: { login: 'u' }, labels: [], assignees: [] }]
  const text = formatWatchText('o/r', items, { criteria: ['Changements', 'Vérification', 'Compte rendu', 'Quatrième à conserver', 'Cinquième à écarter'] })
  assert.ok(text.includes('[Critères d\'achèvement]'), 'un bloc de critères d’achèvement indépendant doit exister')
  assert.ok(text.includes('1. Changements') && text.includes('3. Compte rendu'), 'listés par numéro d’ordre')
  assert.ok(text.includes('Quatrième à conserver') && !text.includes('Cinquième'), '4 au maximum ; à partir de la 5ᵉ, on jette')
  // sans critères fournis, retour à la phrase d’origine
  const plain = formatWatchText('o/r', items, {})
  assert.ok(!plain.includes('[Critères d\'achèvement]'))
  // sans standard explicite, la fin doit quand même contenir une exigence de recette observable (désormais répartie sur trois lignes numérotées)
  assert.ok(plain.includes('Note les résultats des tests'), 'il faut préserver la ligne de fond « Note les résultats des tests »')
})

test('un dépôt en lecture seule doit être dit franchement dans le bon de tâche (sinon la session tente d’écrire et prend 403)', () => {
  assert.equal(accessNote({ push: true }), '', 'avec le droit d’écrire, aucun avertissement ne doit apparaître')
  assert.equal(accessNote(null), '')
  assert.equal(accessNote({}), '', 'quand c’est inconnu, ne pas deviner')
  const note = accessNote({ repo: 'o/r', push: false })
  assert.ok(note.includes('accessible en lecture seule'), note)
  assert.ok(note.includes('compte autorisé pour commenter'), note)

  const items = [{ number: 1, title: 'x', state: 'open', html_url: 'https://x/1', user: { login: 'u' }, labels: [], assignees: [] }]
  const text = formatWatchText('o/r', items, { access: note })
  assert.ok(text.includes('[Note d\'accès]'), 'doit tenir sa propre ligne, pas mélangé au corps')
})

test('note de structure du dépôt : Issues désactivées / fork — il faut le dire à l’avance (sinon on surveille un dépôt qui n’aura jamais d’entrées)', () => {
  assert.equal(repoStructureNote(null), '')
  assert.equal(repoStructureNote({ hasIssues: true, fork: false }), '')
  const closed = repoStructureNote({ repo: 'o/r', hasIssues: false })
  assert.ok(closed.includes('Les issues sont désactivées'), closed)
  const fork = repoStructureNote({ repo: 'me/r', fork: true, parent: 'up/r' })
  assert.ok(fork.includes('fork') && fork.includes('up/r'), fork)
  // un fork avec des issues (ouvertes par l’utilisateur lui-même) : pas d’avertissement
  assert.equal(repoStructureNote({ repo: 'me/r', fork: true, parent: 'up/r', hasIssues: true }), '')
})

test("#108 : avertissement « Issues désactivées » selon le type de veille — issues oui, PR non", () => {
  // Veille d'issues sur un dépôt sans Issues → avertissement (comportement attendu).
  assert.ok(repoStructureNote({ repo: "o/r", hasIssues: false, watchKind: "issue" }).includes("Les issues sont désactivées"),
    "veille d'issues sans Issues → avertissement")
  // watchKind absent (veille historique) → avertissement (compatibilité ascendante).
  assert.ok(repoStructureNote({ repo: "o/r", hasIssues: false }).includes("Les issues sont désactivées"),
    "watchKind absent → avertissement (compat)")
  // Veille de PR sur un dépôt sans Issues → PAS d'avertissement : les PR passent par une
  // requête distincte (l'option GitHub « Issues » ne les empêche pas).
  assert.equal(repoStructureNote({ repo: "o/r", hasIssues: false, watchKind: "pr" }), "",
    "veille de PR sans Issues → pas d'avertissement (PR suivies séparément)")
  // Dépôt AVEC Issues → pas d'avertissement quel que soit le type.
  assert.equal(repoStructureNote({ repo: "o/r", hasIssues: true, watchKind: "pr" }), "",
    "dépôt avec Issues → pas d'avertissement")
})

test('badges de capacité du dépôt : archivé/désactivé/sans Issues/fork/lecture seule/privé', () => {
  assert.deepEqual(repoBadges(null), [])
  assert.deepEqual(repoBadges({ push: true, hasIssues: true }), [], 'un dépôt normal ne doit pas avoir de badge')
  const archived = repoBadges({ archived: true })
  assert.ok(archived.some((b) => b.text === 'Archivé' && b.tone === 'warning'))
  const full = repoBadges({ archived: true, disabled: true, hasIssues: false, fork: true, parent: 'up/r', push: false, private: true })
  assert.equal(full.length, 6, full.map((b) => b.text).join('|'))
  assert.ok(full.some((b) => b.tone === 'danger'), 'désactivé doit utiliser la couleur dangereuse')
  // un fork qui a ouvert lui-même ses Issues : pas de badge fork (éviter les faux positifs)
  assert.ok(!repoBadges({ fork: true, parent: 'up/r', hasIssues: true }).some((b) => b.text.startsWith('fork')))
})

test('correction du nom de dépôt : priorité au nom identique, puis au contenu, sans deviner', () => {
  const candidates = ['MYCF711/dsh-session-superagent', 'someone/dsh-session-superagent-fork', 'other/unrelated']
  assert.equal(pickSuggestion('me/dsh-session-superagent', candidates), 'MYCF711/dsh-session-superagent', 'Nom de dépôt identique : c’est lui')
  assert.equal(pickSuggestion('me/dsh-session', candidates), 'MYCF711/dsh-session-superagent', 'la relation de contenu permet aussi de déduire')
  assert.equal(pickSuggestion('me/zzz', candidates), null, 'totalement sans rapport : ne pas proposer n’importe quoi')
  assert.equal(pickSuggestion('', candidates), null)
  assert.equal(pickSuggestion('me/x', null), null, 'sans candidats, ne pas casser')
  assert.equal(pickSuggestion('me/abc', ['x/abc']), 'x/abc', 'un nom court reste utilisable s’il est identique')
})

test('« qui a parlé en dernier » : une ligne si connu, vide sinon (interdit d’inventer)', () => {
  assert.equal(commentSummaryLine(null), '')
  assert.equal(commentSummaryLine({}), '')
  assert.equal(commentSummaryLine({ login: 'octocat' }), '@octocat')
  assert.equal(commentSummaryLine({ login: 'octocat', at: '2026-11-02T08:00:00Z' }), '@octocat 2026-11-02T08:00:00Z')

  const items = [{
    number: 5, title: 'Déjà en cours de traitement', state: 'open', html_url: 'https://x/5',
    user: { login: 'author' }, labels: [], assignees: [], comments: 2,
    lastComment: { login: 'helper', at: '2026-11-02T07:00:00Z' },
  }]
  const text = formatWatchText('o/r', items, {})
  assert.ok(text.includes('Dernier commentaire : @helper'), text.slice(0, 200))
})

test('Quand le dernier commentaire est « le mien », il faut le dire clairement (ce n’est pas que quelqu’un traite : c’est la trace du tour précédent)', () => {
  assert.equal(commentSummaryLine({ login: 'helper', at: 't' }, 'me'), '@helper t')
  assert.equal(commentSummaryLine({ login: 'ME', at: 't' }, 'me'), 'moi (laissé au tour précédent) t', 'insensible à la casse')
  assert.equal(commentSummaryLine({ login: 'helper', at: 't' }, null), '@helper t', 'quand on ne sait pas qui « moi » est, afficher normalement')

  const items = [{
    number: 6, title: 'Mon commentaire précédent', state: 'open', html_url: 'https://x/6',
    user: { login: 'author' }, labels: [], assignees: [], comments: 1,
    lastComment: { login: 'me', at: '2026-11-02T06:00:00Z', self: true },
  }]
  const text = formatWatchText('o/r', items, {})
  assert.ok(text.includes('laissé par moi au tour précédent'), text.slice(0, 200))
})

test('GraphQL en lot : plusieurs entrées d’un coup, un NOT_FOUND isolé n’affecte pas les autres', () => {
  const q3 = buildCommentBatchQuery(3)
  assert.ok(q3.includes('i0:') && q3.includes('i2:'), '3 alias doivent exister')
  assert.ok(q3.includes('$n0: Int!') && q3.includes('$n2: Int!'), 'les déclarations de variables doivent être complètes')
  assert.equal(buildCommentBatchQuery(0).includes('i0:'), false, 'avec 0 entrée, ne pas générer d’alias')
  assert.equal(buildCommentBatchQuery(99).match(/i\d+:/g).length, 10, 'limite 10')

  const payload = {
    data: { repository: {
      i0: { number: 7, comments: { nodes: [{ author: { login: 'helper' }, createdAt: '2026-11-02T07:00:00Z' }] } },
      i1: null, // NOT_FOUND
      i2: { number: 9, comments: { nodes: [] } },
    } },
    errors: [{ type: 'NOT_FOUND', path: ['repository', 'i1'] }],
  }
  const parsed = parseCommentBatch(payload)
  assert.deepEqual(parsed['7'], { login: 'helper', at: '2026-11-02T07:00:00Z', images: [], linked: [] },
    'sans PR associée, tableau vide ; quand le corps des commentaires n’a pas d’image, images est un tableau vide')
  assert.equal(parsed['9'], undefined, 'sans commentaire, ne pas l’inclure')
  assert.equal(parseCommentBatch(null) && Object.keys(parseCommentBatch(null)).length, 0)
})

test('raison de fermeture et « réouvertures à répétition » : seule la réouverture alerte dans le message', () => {
  assert.equal(stateReasonNote(null), '')
  assert.equal(stateReasonNote({ state: 'open' }), '', 'sans raison, ne rien dire')
  assert.match(stateReasonNote({ state: 'open', state_reason: 'reopened' }), /rouvert/)
  assert.match(stateReasonNote({ state: 'closed', state_reason: 'not_planned' }), /non prévu/)
  assert.match(stateReasonNote({ state: 'closed', state_reason: 'completed' }), /terminé/)

  const base = { number: 11, title: 'x', html_url: 'https://x/11', user: { login: 'u' }, labels: [], assignees: [] }
  const reopened = formatWatchText('o/r', [{ ...base, state: 'open', state_reason: 'reopened' }], {})
  assert.ok(reopened.includes('⚠'), 'la réouverture doit être bien visible')
  const closedFine = formatWatchText('o/r', [{ ...base, state: 'closed', state_reason: 'not_planned' }], {})
  assert.ok(!closedFine.includes('⚠'), 'une raison de fermeture normale ne fait pas de bruit')
})

test('quand on ne peut traiter que N entrées à la fois, traiter d’abord celles qui le méritent (réouverture > commentaires > labels > autres)', () => {
  assert.equal(priorityScore(null), 0)
  assert.equal(priorityScore({}), 0)
  assert.equal(priorityScore({ state_reason: 'reopened' }), 100)
  assert.equal(priorityScore({ comments: 3 }), 10)
  assert.equal(priorityScore({ labels: [{ name: 'ai-fix' }] }), 5)
  assert.equal(priorityScore({ state_reason: 'reopened', comments: 2, labels: [{ name: 'x' }] }), 115)

  const plain = { number: 1, title: 'a' }
  const tagged = { number: 2, title: 'b', labels: [{ name: 'x' }] }
  const commented = { number: 3, title: 'c', comments: 4 }
  const reopened = { number: 4, title: 'd', state_reason: 'reopened' }
  const picked = batchFresh([plain, tagged, commented, reopened], 2)
  assert.deepEqual(picked.map((i) => i.number), [4, 3], 'réouverture première, commentaires deuxième')

  // à score égal, on garde l’ordre updated de GitHub (stable)
  const a = { number: 11 }, b = { number: 12 }, c = { number: 13 }
  assert.deepEqual(batchFresh([a, b, c], 3).map((i) => i.number), [11, 12, 13])
  assert.deepEqual(batchFresh([a, b, c], 3).map((i) => i.number), [11, 12, 13], 'ordre identique aux appels répétés')
})

test('interrupteurs de priorité : une fois une pondération désactivée, on traite selon l’ordre « mis à jour récemment »', () => {
  const reopened = { number: 1, state_reason: 'reopened' }
  const plain = { number: 2 }
  // tout activé : les réouvertures d’abord
  assert.deepEqual(batchFresh([plain, reopened], 2).map((i) => i.number), [1, 2])
  // pondération des réouvertures désactivée : retour à l’ordre d’origine (stable)
  assert.deepEqual(batchFresh([plain, reopened], 2, { reopened: false }).map((i) => i.number), [2, 1])
  // les trois désactivés == ordre d’origine
  assert.deepEqual(batchFresh([plain, reopened], 2, { reopened: false, comments: false, labels: false }).map((i) => i.number), [2, 1])
  // les poids eux-mêmes ne sont pas affectés
  assert.equal(priorityScore(reopened, { reopened: false }), 0)
  assert.equal(priorityScore({ comments: 1, labels: [{}] }, { comments: false }), 5)
})

test('état d’assignation : sans assignation, le dire franchement ; pondération désactivée par défaut', () => {
  assert.equal(assignmentNote(null), '')
  assert.equal(assignmentNote({ assignees: [{ login: 'a' }] }), '')
  assert.equal(assignmentNote({ assignees: [] }), 'Non assigné')
  assert.equal(assignmentNote({}), 'Non assigné')

  const item = { number: 9, title: 'x', state: 'open', html_url: 'https://x/9', user: { login: 'u' }, labels: [], assignees: [] }
  const text = formatWatchText('o/r', [item], {})
  assert.ok(text.includes('Non assigné'), 'le message doit le dire franchement')

  // pas de pondération par défaut ; seulement si activée explicitement
  assert.equal(priorityScore(item), 0)
  assert.equal(priorityScore(item, { unassigned: true }), 3)
  // les déjà assignés ne sont pas touchés par unassigned
  assert.equal(priorityScore({ assignees: [{ login: 'a' }] }, { unassigned: true }), 0)
})

test('table des signaux de triage : chaque entrée doit dire « fait ou jugement » et « activé par défaut ou non »', () => {
  assert.ok(Array.isArray(TRIAGE_SIGNALS) && TRIAGE_SIGNALS.length >= 4)
  for (const sig of TRIAGE_SIGNALS) {
    for (const field of ['key', 'label', 'kind', 'weight', 'default', 'why']) {
      assert.ok(sig[field] !== undefined, sig.key + ' : champ manquant ' + field)
    }
    assert.ok(['fact', 'judgment'].includes(sig.kind), sig.key + ' : le kind ne peut être que fact/judgment')
    assert.equal(typeof sig.default, 'boolean')
  }
  // le défaut des kinds jugement doit être désactivé : nos jugements ne doivent pas s’appliquer par défaut
  for (const sig of TRIAGE_SIGNALS.filter((item) => item.kind === 'judgment')) {
    assert.equal(sig.default, false, sig.key + ' est de type jugement : le défaut doit être désactivé')
  }
  // les poids de la table doivent concorder avec le score réel (empêcher document et code de dériver)
  const reopened = { state_reason: 'reopened' }
  assert.equal(priorityScore(reopened), TRIAGE_SIGNALS.find((s) => s.key === 'reopened').weight)
  const commented = { comments: 1 }
  assert.equal(priorityScore(commented), TRIAGE_SIGNALS.find((s) => s.key === 'comments').weight)
})

test('depuis combien de temps c’est à l’abandon : open et au-delà du seuil seulement ; closed ne fait pas de bruit', () => {
  const now = Date.parse('2026-11-02T00:00:00Z')
  const old = { state: 'open', updated_at: '2026-09-01T00:00:00Z' } // 62 jours
  assert.match(stalenessNote(old, { now }), /Inactif depuis 62 jours/)
  assert.equal(stalenessNote({ state: 'open', updated_at: '2026-11-01T00:00:00Z' }, { now }), '', 'récemment mis à jour ne compte pas comme à l’abandon')
  assert.equal(stalenessNote({ state: 'closed', updated_at: '2026-09-01T00:00:00Z' }, { now }), '', 'closed : pas de marque')
  assert.equal(stalenessNote({ state: 'open' }, { now }), '', 'sans horodatage, ne pas deviner')
  assert.equal(stalenessNote({ state: 'open', updated_at: '2026-09-01T00:00:00Z' }, { now, thresholdDays: 90 }), '', 'le seuil est réglable')

  const item = { number: 3, title: 'x', state: 'open', html_url: 'https://x/3', user: { login: 'u' }, labels: [], assignees: [], updated_at: new Date(Date.now() - 40 * 86400000).toISOString() }
  assert.ok(formatWatchText('o/r', [item], {}).includes('Inactif depuis 40 jours'), 'le message doit le marquer')
  assert.equal(priorityScore(item), 0, 'par défaut, ne participe pas au tri')
  assert.equal(priorityScore(item, { stale: true }), 2, 'une fois activé : +2')
})

test('PR associées : open d’abord, déduplication, et le message rappelle « une PR est déjà en cours »', () => {
  const nodes = [
    { __typename: 'CrossReferencedEvent', source: { __typename: 'PullRequest', number: 21, state: 'CLOSED', url: 'u21' } },
    { __typename: 'CrossReferencedEvent', source: { __typename: 'PullRequest', number: 20, state: 'OPEN', url: 'u20' } },
    { __typename: 'CrossReferencedEvent', source: { __typename: 'PullRequest', number: 20, state: 'OPEN', url: 'u20' } },
    { __typename: 'CrossReferencedEvent', source: { __typename: 'Issue', number: 99 } },
    { __typename: 'CrossReferencedEvent', source: null },
  ]
  const picked = pickLinkedPullRequests(nodes)
  assert.deepEqual(picked.map((p) => p.number), [20, 21], 'open d’abord, déduplication, non-PR ignorées')
  assert.equal(pickLinkedPullRequests(null).length, 0)

  assert.equal(linkedPrNote(null), '')
  assert.equal(linkedPrNote([]), '')
  assert.equal(linkedPrNote([{ number: 20, state: 'OPEN' }]), 'Une PR existe : #20 (en cours)')
  assert.equal(linkedPrNote([{ number: 20, state: 'OPEN', draft: true }]), 'Une PR existe : #20 (en cours·brouillon)', 'le brouillon doit être clairement dit')
  assert.equal(linkedPrNote([{ number: 21, state: 'MERGED', draft: true }]), 'Une PR existe : #21 (fusionnée)', 'Une fusionnée ne peut pas être un brouillon ; pas de suffixe')
  assert.equal(linkedPrNote([{ number: 22, state: 'OPEN', mergeable: 'CONFLICTING' }]), 'Une PR existe : #22 (en cours·conflit)', 'le conflit doit être dit')
  assert.equal(linkedPrNote([{ number: 23, state: 'OPEN', review: 'REVIEW_REQUIRED' }]), 'Une PR existe : #23 (en cours·en attente de revue)')
  assert.equal(linkedPrNote([{ number: 26, state: 'OPEN', ci: 'FAILURE' }]), 'Une PR existe : #26 (en cours·CI en échec)')
  assert.equal(linkedPrNote([{ number: 26, state: 'OPEN', ci: 'PENDING' }]), 'Une PR existe : #26 (en cours·CI en cours)')
  assert.equal(linkedPrNote([{ number: 26, state: 'OPEN', ci: 'SUCCESS' }]), 'Une PR existe : #26 (en cours)', 'CI au vert : inutile de le mentionner')
  assert.equal(linkedPrNote([{ number: 24, state: 'OPEN', review: 'CHANGES_REQUESTED' }]), 'Une PR existe : #24 (en cours·modifications demandées)')
  assert.equal(
    linkedPrNote([{ number: 25, state: 'OPEN', mergeable: 'CONFLICTING', review: 'REVIEW_REQUIRED', draft: true }]),
    'Une PR existe : #25 (en cours·brouillon·conflit·en attente de revue)',
    'plusieurs statuts peuvent se cumuler',
  )
  assert.equal(linkedPrNote([{ number: 21, state: 'MERGED' }]), 'Une PR existe : #21 (fusionnée)')
  assert.match(linkedPrNote([{ number: 20, state: 'OPEN' }, { number: 21, state: 'CLOSED' }]), /etc\. 2/)

  const item = { number: 7, title: 'x', state: 'open', html_url: 'u7', user: { login: 'u' }, labels: [], assignees: [], linkedPr: [{ number: 20, state: 'OPEN' }] }
  assert.ok(formatWatchText('o/r', [item], {}).includes('Une PR existe : #20'), 'le message doit le rappeler')
})

test('la classification des erreurs couvre les 12 cas réellement vus (ne pas retomber sur other)', () => {
  const cases = [
    ['unexpected EOF', 'network'],
    ['HTTP 403: API rate limit exceeded for user ID 1.', 'ratelimit'],
    ['gh: Not Found (HTTP 404)', 'notfound'],
    ['dial tcp 140.82.114.6:443: i/o timeout', 'network'],
    ['Bad credentials', 'auth'],
    ['error: unable to get local issuer certificate', 'network'],
    ['HTTP 502 Bad Gateway', 'gateway'],
    ['secondary rate limit', 'ratelimit'],
    ['repository "o/r" not found', 'notfound'],
    ['gh: command not found', 'nogh'],
    ['context deadline exceeded', 'network'],
    ['You have exceeded a secondary rate limit', 'ratelimit'],
  ]
  for (const [text, kind] of cases) {
    const r = classifyGhError(text)
    assert.equal(r.kind, kind, `« ${text} » devrait être classé en ${kind} ; réel ${r.kind}`)
    assert.ok(r.hint && r.hint.length > 4, `« ${text} » doit apporter une indication en langage humain`)
  }
  // « command not found » ne doit pas être pris pour un dépôt notfound
  assert.equal(classifyGhError('gh: command not found').kind, 'nogh')
})

test('hors plage horaire, il faut calculer « combien de temps avant l’ouverture » (et y planifier le sondage)', () => {
  const at = (h, m) => new Date(2026, 10, 2, h, m, 0)
  // dans la plage : 0
  assert.equal(msUntilActiveWindow('09:00-18:00', at(10, 0)), 0)
  // la nuit 23:30, ouverture le lendemain à 09:00 → 9,5 heures
  assert.equal(msUntilActiveWindow('09:00-18:00', at(23, 30)), (9 * 60 + 30) * 60 * 1000)
  // le matin 07:00 → 2 heures
  assert.equal(msUntilActiveWindow('09:00-18:00', at(7, 0)), 2 * 60 * 60 * 1000)
  // plage de nuit 22:00-06:00 : 3 h du matin est dans la plage
  assert.equal(msUntilActiveWindow('22:00-06:00', at(3, 0)), 0)
  // plage de nuit : 15:00 → encore 7 heures jusqu’à 22:00
  assert.equal(msUntilActiveWindow('22:00-06:00', at(15, 0)), 7 * 60 * 60 * 1000)
  // invalide/vide → 0 (considéré comme toujours actif)
  assert.equal(msUntilActiveWindow('', at(3, 0)), 0)
  assert.equal(msUntilActiveWindow('invalide', at(3, 0)), 0)
  // toujours >= 1 seconde, pour éviter la boucle infinie à délai 0
  assert.ok(msUntilActiveWindow('09:00-18:00', at(8, 59)) >= 1000)
})

test('msUntilActiveWindow : multi-segments, on prend la plus petite attente positive et on déduit exactement la seconde courante', () => {
  const at = (h, m, s = 0) => new Date(2026, 10, 2, h, m, s)
  const office = '09:00-12:00,14:00-23:00'
  assert.equal(msUntilActiveWindow(office, at(12, 30)), 90 * 60 * 1000)
  assert.equal(msUntilActiveWindow(office, at(12, 30, 45)), (90 * 60 - 45) * 1000)
  assert.equal(msUntilActiveWindow(office, at(13, 59, 59)), 1000)
  assert.equal(msUntilActiveWindow(office, at(14, 0, 30)), 0, 'déjà dans un segment : directement 0')

  const mixed = '22:00-02:00;09:00-10:00'
  assert.equal(msUntilActiveWindow(mixed, at(2, 30)), 390 * 60 * 1000)
  assert.equal(msUntilActiveWindow(mixed, at(2, 30, 30)), (390 * 60 - 30) * 1000)
  assert.equal(msUntilActiveWindow(mixed, at(12, 30)), 570 * 60 * 1000, 'la prochaine ouverture de la plage de nuit doit aussi participer au minimum')
  assert.equal(msUntilActiveWindow(mixed, at(23, 0)), 0)
  assert.equal(msUntilActiveWindow('09:00-18:00', at(8, 59, 59)), 1000, 'la précision à la seconde d’un segment unique reste inchangée')
  assert.equal(msUntilActiveWindow('09:00-12:00,', at(13, 0, 30)), 0, 'chaîne entière invalide : toujours fail-open')
})

test('quand la limite horaire bloque, il faut savoir calculer « combien de temps avant une place »', () => {
  const now = Date.UTC(2026, 10, 2, 10, 0, 0)
  // places pas pleines -> tout de suite
  assert.equal(nextWaketimeAt([now - 60_000], 6, now), now)
  // 6 fois pleines, la plus ancienne il y a 30 min -> encore 30 minutes d’attente
  const times = [30, 25, 20, 15, 10, 5].map((min) => now - min * 60_000)
  assert.equal(nextWaketimeAt(times, 6, now), now - 30 * 60_000 + 60 * 60_000)
  // les expirés ne comptent pas (ceux de plus d’1 heure sont retirés automatiquement)
  assert.equal(nextWaketimeAt([now - 70 * 60_000], 6, now), now)
  // cap invalide/0 : repli sur 6, sans casser
  // audit T23 : n’assertion typeof est trop faible — n’importe quel nombre passerait. Le vrai critère : « 0 équivalent au 6 par défaut ».
  assert.equal(nextWaketimeAt(times, 0, now), nextWaketimeAt(times, 6, now), 'cap=0 doit retomber sur 6')
  assert.equal(typeof nextWaketimeAt(times, 0, now), 'number')
})

test('recyclage des isolats : en plus de la ligne d’âge, une ligne de quantité (sinon 6 fois/heure × 3 jours = 432 copies)', () => {
  const now = Date.UTC(2026, 10, 2, 12, 0, 0)
  const mk = (name, minsAgo) => ({ name, mtimeMs: now - minsAgo * 60_000 })
  const entries = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => mk('wt' + i, i)) // wt1 la plus récente

  // toutes dans les 3 jours (la ligne d’âge ne recyclage pas), mais la ligne de quantité ne garde que 5 -> recyclage des 3 plus anciennes
  const out = staleWorktrees(entries, { now, keepMs: 3 * 86400_000, keepCount: 5 })
  assert.deepEqual(out.map((e) => e.name).sort(), ['wt6', 'wt7', 'wt8'])

  // quand keepCount est assez grand, seule la ligne d’âge agit
  assert.equal(staleWorktrees(entries, { now, keepMs: 3 * 86400_000, keepCount: 100 }).length, 0)

  // les trop âgées se recyclent même si fraîches (wt1 date de 3 jours ? non : on en fabrique une trop ici)
  const oldOne = [mk('old', 60 * 24 * 60)] // il y a 60 jours
  const aged = staleWorktrees([...entries, ...oldOne], { now, keepMs: 3 * 86400_000, keepCount: 100 })
  assert.deepEqual(aged.map((e) => e.name), ['old'])

  // une entrée invalide ne doit pas le faire casser
  assert.equal(staleWorktrees([null, {}, { name: 'x' }], { now }).length, 0)
})

test('limite au niveau de la session : les réveils de plusieurs veilles s’additionnent (la limite par veille ne suffit pas contre l’accumulation)', () => {
  const now = Date.now()
  const mk = (id, sessionId, times) => ({ id, sessionId, wakeTimes: times })
  const entries = [
    mk('a#s1', 's1', [now - 60_000, now - 120_000, now - 180_000]),
    mk('b#s1', 's1', [now - 90_000, now - 200_000]),
    mk('c#s2', 's2', [now - 60_000]),
    mk('d#s1', 's1', [now - 2 * 3600_000]), // plus d’1 heure, non comptée
  ]
  assert.equal(sessionWakesLastHour(entries, 's1', now), 5, 'a 3 fois + b 2 fois ; les expirés ne comptent pas')
  assert.equal(sessionWakesLastHour(entries, 's2', now), 1)
  assert.equal(sessionWakesLastHour(entries, 'nope', now), 0)
  // accepter aussi un objet (forme de readState().watchers)
  const asObject = Object.fromEntries(entries.map((e) => [e.id, e]))
  assert.equal(sessionWakesLastHour(asObject, 's1', now), 5)
  // vide / mauvaises données : ne pas casser
  assert.equal(sessionWakesLastHour(null, 's1', now), 0)
  assert.equal(sessionWakesLastHour([null, {}], 's1', now), 0)
  assert.equal(sessionWakesLastHour(entries, '', now), 0)
})

test('plusieurs réveils d’une même session fusionnés en un seul (mesuré : trois veilles avec à peine 1 s d’écart)', () => {
  assert.equal(mergeWakeTexts([]), '')
  assert.equal(mergeWakeTexts(['Un seul message']), 'Un seul message', 'une seule : pas d’emballage')
  assert.equal(mergeWakeTexts(['', '   ']), '', 'contenu vide jeté')
  const merged = mergeWakeTexts(['Dépôt A (2)', 'Dépôt B (1)', 'Dépôt C (3)'])
  assert.ok(merged.includes('3 changements'), 'il doit être dit combien d’endroits ont été fusionnés : ' + merged.slice(0, 60))
  assert.ok(merged.includes('Changement 1') && merged.includes('Changement 3'), 'chaque endroit doit avoir son séparateur')
  assert.ok(merged.includes('Dépôt A (2)') && merged.includes('Dépôt C (3)'), 'le contenu ne doit pas se perdre')
})

test('à la fusion, le même bloc [Critères d\'achèvement] ne reste qu’une seule fois (mesuré : jusqu’à presque la moitié de la longueur en moins)', () => {
  const item = (n, repo) => ({ number: n, title: repo + ' — titre', state: 'open', html_url: 'https://x/' + n, user: { login: 'u' }, labels: [], assignees: [] })
  const opts = {
    criteria: ['Changements · …', 'Vérification · …', 'Compte rendu · …'],
    goal: 'Répondre le jour même',
  }
  const a = formatWatchText('o/repoA', [item(1, 'repoA')], opts)
  const b = formatWatchText('o/repoB', [item(2, 'repoB')], opts)
  const merged = mergeWakeTexts([a, b])
  const count = (needle) => merged.split(needle).length - 1
  assert.equal(count('[Critères d\'achèvement]'), 1, 'les critères d’achèvement ne doivent apparaître qu’une fois')
  assert.equal(count('Objectif :'), 1, 'la ligne de goal ne doit apparaître qu’une fois')
  assert.ok(merged.includes('repoA') && merged.includes('repoB'), 'le contenu des deux dépôts doit être là')
  assert.ok(merged.length < a.length * 2, 'après fusion, ce doit être nettement plus court qu’une simple concaténation : ' + merged.length + ' vs ' + a.length * 2)

  // des critères d’achèvement différents sont chacun conservés (ne pas supprimer par erreur)
  const c = formatWatchText('o/repoC', [item(3, 'c')], { criteria: ['Autre critère'] })
  const mixed = mergeWakeTexts([a, c])
  assert.equal(mixed.split('[Critères d\'achèvement]').length - 1, 2, 'des critères d’achèvement différents doivent tous être conservés')
})

test('bridage du recyclage : sans dépassement et tout juste exécuté, on saute ; en dépassement, exécution immédiate', () => {
  const now = Date.UTC(2026, 10, 2, 12, 0, 0)
  // tout juste exécuté (il y a 1 min), quantité sans dépassement -> sauter
  assert.equal(shouldRunCleanup({ count: 3, keepCount: 5, lastRunAt: now - 60_000, now, intervalMs: 600_000 }).run, false)
  // plus de 10 minutes -> exécuter
  assert.equal(shouldRunCleanup({ count: 3, keepCount: 5, lastRunAt: now - 11 * 60_000, now, intervalMs: 600_000 }).run, true)
  // dépassement : exécuter qu’il vient d’être exécuté ou non (sinon ça s’accumule)
  const over = shouldRunCleanup({ count: 9, keepCount: 5, lastRunAt: now - 1000, now, intervalMs: 600_000 })
  assert.equal(over.run, true)
  assert.equal(over.reason, 'over-cap')
  // jamais exécuté -> exécuter
  assert.equal(shouldRunCleanup({ count: 1, keepCount: 5, lastRunAt: 0, now }).run, true)
  // mauvaises données : ne pas casser
  assert.equal(typeof shouldRunCleanup({}).run, 'boolean')
  assert.equal(typeof shouldRunCleanup().run, 'boolean')
})

test('mini timeline : bornée, ne garde que les N plus récentes, ne casse pas avec de mauvaises données', () => {
  assert.deepEqual(pushEvent(null, { kind: 'wake', text: 'x' }).length, 1)
  assert.deepEqual(pushEvent([], null), [], 'les événements sans kind sont jetés')
  let events = []
  for (let i = 0; i < 30; i += 1) events = pushEvent(events, { kind: 'wake', text: 'e' + i }, 20)
  assert.equal(events.length, 20, 'doit être bornée')
  assert.ok(events[19].text === 'e29', 'les plus récentes sont conservées : ' + events[19].text)
  assert.ok(!events.some((e) => e.text === 'e0'), 'la plus ancienne est éjectée')
  // les champs sont tronqués, pour éviter que de sales données gonflent le fichier d’état
  const long = pushEvent([], { kind: 'x'.repeat(80), text: 'y'.repeat(400) })
  assert.ok(long[0].kind.length <= 24 && long[0].text.length <= 160)
  assert.ok(/T/.test(long[0].at), 'un horodatage doit être présent')
})

test('les mêmes événements consécutifs fusionnés en un avec un compteur (sinon des enregistrements identiques à chaque cycle rempliraient les 20 entrées)', () => {
  let events = []
  for (let i = 0; i < 10; i += 1) events = pushEvent(events, { kind: 'cap-watcher', text: 'Au plus 6 réveils par heure' })
  assert.equal(events.length, 1, '10 fois de suite doivent fusionner en 1')
  assert.equal(events[0].count, 10, 'le comptage doit être noté : ' + JSON.stringify(events[0]))

  // un autre événement intercalé empêche la fusion, et le compteur repart après fusion
  events = pushEvent(events, { kind: 'wake', text: 'Deux réveils pour #1 et #2' })
  events = pushEvent(events, { kind: 'cap-watcher', text: 'Au plus 6 réveils par heure' })
  assert.equal(events.length, 3, 'non consécutifs : ne pas fusionner : ' + JSON.stringify(events.map((e) => e.kind)))
  assert.equal(events[2].count, undefined, 'la nouvelle entrée n’a pas de comptage')

  // même kind mais texte différent : pas de fusion non plus (des raisons différentes doivent se voir séparément)
  events = pushEvent(events, { kind: 'cap-watcher', text: 'Cette session a reçu 12 réveils en une heure' })
  assert.equal(events.length, 4)

  // après fusion, toujours bornée
  let many = []
  for (let i = 0; i < 50; i += 1) many = pushEvent(many, { kind: 'k' + (i % 3), text: 't' + i })
  assert.equal(many.length, 20)
})

test('les événements fusionnés doivent répondre « cela a duré combien de temps » (at = le plus récent, since = le premier)', () => {
  const t0 = '2026-11-02T10:00:00.000Z'
  const t1 = '2026-11-02T10:42:00.000Z'
  let events = pushEvent([], { kind: 'cap-watcher', text: 'x', at: t0 })
  assert.equal(events[0].since, t0, 'l’heure de la première occurrence doit être notée')
  events = pushEvent(events, { kind: 'cap-watcher', text: 'x', at: t1 })
  assert.equal(events.length, 1)
  assert.equal(events[0].since, t0, 'since ne doit pas être écrasé par l’heure la plus récente')
  assert.equal(events[0].at, t1, 'at doit être mis à jour avec la plus récente')
  assert.equal(events[0].count, 2)

  assert.equal(durationText(t0, t1), '42 min')
  assert.equal(durationText(t0, '2026-11-02T12:05:00.000Z'), '2 h 5 min')
  assert.equal(durationText(t0, '2026-11-02T12:00:00.000Z'), '2 h')
  assert.equal(durationText(t0, t0), 'moins de 1 min')
  assert.equal(durationText(null, t1), '', 'entrée manquante : vide')
  assert.equal(durationText(t1, t0), '', 'temps inversé : vide')
})

test('réveillé mais sans réponse : un ack réinitialise le compteur, sinon il s’incrémente', () => {
  const wake = '2026-11-02T10:00:00.000Z'
  // jamais réveillé : rester tel quel
  assert.equal(silentStreak({ previousWakeAt: null, lastAckedAt: null, previousStreak: 0 }), 0)
  // réveillé, pas d’ack -> incrémenter
  assert.equal(silentStreak({ previousWakeAt: wake, lastAckedAt: null, previousStreak: 0 }), 1)
  assert.equal(silentStreak({ previousWakeAt: wake, lastAckedAt: null, previousStreak: 2 }), 3)
  // ack apparu après le réveil -> réinitialiser
  assert.equal(silentStreak({ previousWakeAt: wake, lastAckedAt: '2026-11-02T10:05:00.000Z', previousStreak: 4 }), 0)
  // ack antérieur au réveil (ack du tour précédent) -> ne compte pas comme la réponse de celui-ci
  assert.equal(silentStreak({ previousWakeAt: wake, lastAckedAt: '2026-11-02T09:00:00.000Z', previousStreak: 1 }), 2)
  // mauvaises données : ne pas casser
  assert.equal(silentStreak({ previousWakeAt: 'invalide', previousStreak: 2 }), 2)
  assert.equal(typeof silentStreak(), 'number')
})

test('agrégation par dépôt : même dépôt fusionné, ceux qui ont des problèmes d’abord, badges dédupliqués', () => {
  const list = [
    { repo: 'ok/one', enabled: true, lastWake: '2026-11-02T09:00:00Z', silentWakes: 0 },
    { repo: 'bad/two', enabled: false, lastWake: '2026-11-02T10:00:00Z', silentWakes: 0, lastError: 'boom' },
    { repo: 'silent/three', enabled: true, lastWake: null, silentWakes: 3 },
    { repo: 'ok/one', enabled: true, lastWake: '2026-11-02T11:00:00Z', silentWakes: 1, repoAccess: { repo: 'ok/one', push: false } },
    { repo: 'ok/one', enabled: true, silentWakes: 0, repoAccess: { repo: 'ok/one', push: false } },
  ]
  const groups = summarizeByRepo(list)
  assert.deepEqual(groups.map((g) => g.repo), ['bad/two', 'silent/three', 'ok/one'], 'erreurs d’abord, puis sans réponse, puis normales')
  const one = groups.find((g) => g.repo === 'ok/one')
  assert.equal(one.count, 3, 'trois veilles regroupées en une')
  assert.equal(one.enabled, 3)
  assert.equal(one.lastWake, '2026-11-02T11:00:00Z', 'prendre l’heure du réveil la plus récente')
  assert.equal(one.silentWakes, 1, 'prendre le plus grand nombre de réveils sans réponse')
  assert.equal(one.badges.length, 1, 'le même badge ne reste qu’une seule fois : ' + JSON.stringify(one.badges))
  const bad = groups.find((g) => g.repo === 'bad/two')
  assert.equal(bad.errors, 1)
  assert.deepEqual(summarizeByRepo(null), [])
  assert.deepEqual(summarizeByRepo([null, {}]), [])
})

test('le nombre bloqué par la limite est compté par champ, sans correspondance de texte', () => {
  const list = [
    { id: 'a#s', deferReason: 'cap-session' },
    { id: 'b#s', deferReason: 'cap-watcher' },
    { id: 'c#s', deferReason: 'ratelimit' },
    { id: 'd#s', deferReason: null },
    { id: 'e#s' },
    null,
  ]
  assert.equal(countCapped(list), 2)
  // même si le texte écrit « limite », sans champ cela ne compte pas (c’est exactement la source des faux jugements de l’ancienne implémentation)
  assert.equal(countCapped([{ id: 'x', lastDeferred: 'Au plus 6 réveils par heure' }]), 0)
  assert.equal(countCapped({ a: { deferReason: 'cap-session' } }), 1, 'accepte un objet en argument')
  assert.equal(countCapped(null), 0)
})

test('découpe du lot : le reste ne doit jamais contenir d’entrée déjà sélectionnée (des doublons sont apparus dans de vrais messages)', () => {
  // sur trois, la priorité choisirait #42 et #77 (#77 en dernier dans l’ordre d’origine)
  const fresh = [
    { number: 42, updated_at: '2026-11-02T09:58:00Z', labels: [] },
    { number: 43, updated_at: '2026-11-02T09:20:00Z', labels: [] },
    { number: 77, updated_at: '2026-11-02T08:30:00Z', labels: [], pull_request: {} },
  ]
  const { listed, rest } = splitBatch(fresh, 2)
  const listedNumbers = listed.map((i) => i.number)
  const restNumbers = rest.map((i) => i.number)
  assert.equal(listed.length + rest.length, fresh.length, 'l’addition des deux côtés doit faire le tout')
  for (const n of restNumbers) assert.ok(!listedNumbers.includes(n), '#' + n + ' apparaît des deux côtés : ' + JSON.stringify({ listedNumbers, restNumbers }))
  assert.deepEqual([...listedNumbers, ...restNumbers].sort(), [42, 43, 77])
})

test('traçabilité unitaire : assembler « pourquoi pas de réveil » en une conclusion', () => {
  const watcher = {
    repo: 'acme/x',
    seen: { 42: '2026-11-02T09:55:00.000Z' },
    lastReported: { 42: '2026-11-02T09:55:00.000Z' },
    filteredLog: [{ at: '2026-11-02T09:30:00.000Z', number: 51, title: 'x', reason: 'élément fermé' }],
    history: [
      { at: '2026-11-02T09:55:00.000Z', numbers: [42], ok: true, reason: null },
      { at: '2026-11-02T09:41:00.000Z', numbers: [43], ok: false, reason: 'agent busy (running)' },
    ],
  }
  const hit = itemTrace(watcher, 42)
  assert.match(hit.verdict, /Réveils réussis : 1/)
  assert.equal(hit.seen, '2026-11-02T09:55:00.000Z')
  assert.equal(hit.wakes.length, 1)

  const filtered = itemTrace(watcher, 51)
  assert.match(filtered.verdict, /Élément filtré : élément fermé/)
  assert.equal(filtered.wakes.length, 0)

  const pending = itemTrace(watcher, 43)
  assert.match(pending.verdict, /En attente/)
  assert.equal(pending.wakes[0].ok, false)
  assert.equal(pending.wakes[0].reason, 'agent busy (running)')

  const unknown = itemTrace(watcher, 999)
  assert.match(unknown.verdict, /Élément en attente/)
  assert.equal(itemTrace(watcher, null), null)
  assert.equal(itemTrace(null, 1), null)
})

test('quand le quota est plein, donner un conseil chiffré (ne pas laisser le client calculer)', () => {
  // pas plein -> pas de conseil
  assert.equal(suggestSessionCap({ used: 3, cap: 12, capped: 0 }), null)
  // plein mais aucune veille bloquée -> hausse modérée (×1,5)
  assert.equal(suggestSessionCap({ used: 12, cap: 12, capped: 0 }), 18)
  // plein et une veille bloquée -> double
  assert.equal(suggestSessionCap({ used: 12, cap: 12, capped: 3 }), 24)
  // maximum 60
  assert.equal(suggestSessionCap({ used: 40, cap: 40, capped: 2 }), 60)
  // mauvaises données : ne pas casser, et jamais en dessous de 1
  const weird = suggestSessionCap({ used: 'x', cap: 'y', capped: 'z' })
  assert.equal(weird, null)
  assert.ok(suggestSessionCap({ used: 99, cap: 1, capped: 1 }) >= 1)
})

test('cumul par jour : même jour additionné, ne garde que les N derniers jours, ne casse pas avec de mauvaises données', () => {
  let daily = {}
  daily = bumpDailyWakes(daily, '2026-11-02T10:00:00Z')
  daily = bumpDailyWakes(daily, '2026-11-02T11:00:00Z')
  assert.equal(daily['2026-11-02'], 2, 'le même jour doit additionner')

  for (let i = 1; i <= 9; i += 1) {
    daily = bumpDailyWakes(daily, '2026-10-' + String(i).padStart(2, '0') + 'T10:00:00Z')
  }
  assert.ok(Object.keys(daily).length <= 7, '7 jours conservés au maximum : ' + Object.keys(daily).length)
  assert.ok(!('2026-10-01' in daily), 'le jour le plus ancien doit être éjecté')

  assert.deepEqual(bumpDailyWakes(null, 'bad-input'), {}, 'mauvaise date : ne pas écrire')
  assert.equal(dailySummary({}), null)
  assert.deepEqual(dailySummary({ a: '3', b: 2 }), { days: 2, total: 5, avg: 2.5, today: 0 })
  // today prend la case du jour
  assert.equal(dailySummary({ '2026-11-02': 4, '2026-11-01': 2 }, '2026-11-02T09:00:00Z').today, 4)
})

test('« aujourd’hui nettement plus occupé qu’à l’habitude » doit être prudent : historique insuffisant ou hausse modeste = pas d’alerte', () => {
  // historique de moins de 3 jours -> pas d’alerte
  assert.equal(busierThanUsual({ days: 2, avg: 3, today: 99 }), false)
  // historique à 0 -> pas de baseline, pas d’alerte
  assert.equal(busierThanUsual({ days: 5, avg: 0, today: 10 }), false)
  // hausse inférieure à 2 fois -> pas d’alerte
  assert.equal(busierThanUsual({ days: 4, avg: 5, today: 9 }), false)
  // exactement 2 fois -> alerte
  assert.equal(busierThanUsual({ days: 4, avg: 5, today: 10 }), true)
  // nettement plus occupé -> alerte
  assert.equal(busierThanUsual({ days: 7, avg: 3, today: 20 }), true)
  // entrée invalide : ne pas casser
  assert.equal(busierThanUsual(null), false)
  assert.equal(busierThanUsual({}), false)
})

test('vue d’état structurée : le texte et le JSON proviennent des mêmes données', () => {
  const entries = [
    { repo: 'a/x', sessionId: 's1', intervalSec: 60, enabled: true, deferReason: 'cap-session', silentWakes: 2, wakeTimes: [], sessionMaxWakes: 12 },
    { repo: 'b/y', sessionId: 's1', intervalSec: 120, enabled: false, observe: true, filters: { labels: ['bug'], onlyAssigned: true }, wakeTimes: [] },
  ]
  const view = statusView(entries)
  assert.equal(view.watchers.length, 2)
  assert.equal(view.session.id, 's1')
  assert.equal(view.session.cap, 12)
  assert.equal(view.watchers[0].deferReason, 'cap-session')
  assert.equal(view.watchers[0].silentWakes, 2)
  assert.equal(view.watchers[1].enabled, false, 'la pause doit être reflétée franchement')
  assert.equal(view.watchers[1].observe, true)
  assert.deepEqual(view.watchers[1].labels, ['bug'])
  assert.equal(view.watchers[1].onlyAssigned, true)
  // entrée vide : ne pas casser
  const empty = statusView([])
  assert.equal(empty.watchers.length, 0)
  assert.equal(empty.session.used, 0)
})

test('la ligne des sauts doit donner le total (ne citer que les trois premières raisons ferait croire qu’il n’y en a pas d’autres)', () => {
  const items = [{ number: 1, title: 'x', state: 'open', html_url: 'https://x/1', user: { login: 'u' }, labels: [], assignees: [] }]
  const text = formatWatchText('o/r', items, {
    changedTotal: 9, batchLimit: 1,
    skippedReasons: { 'élément fermé': 5, 'robot': 2, 'PR en brouillon': 1, 'déjà traité': 1 },
  })
  assert.ok(text.includes('9 ignorés'), 'le total doit faire 5+2+1+1=9 : ' + text.split(String.fromCharCode(10)).find((l) => l.includes('ignorés')))
  assert.ok(text.includes('élément fermé × 5'), 'les trois premières raisons doivent être listées')
  assert.ok(text.includes('PR en brouillon × 1'), 'la troisième raison est dans la liste')
  assert.ok(!text.includes('déjà traité × 1'), 'la quatrième raison n’est plus listée (les trois premières seulement)')
  assert.ok(text.includes('etc.)'), 'quand c’est tronqué, il faut marquer « etc. »')

  // sans saut, cette ligne ne doit pas apparaître
  const none = formatWatchText('o/r', items, { changedTotal: 1, batchLimit: 1, skippedReasons: {} })
  assert.ok(!none.includes('ignoré'), 'sans saut, ne pas en parler')
})

test('chaque catégorie d’erreur doit donner la « prochaine étape » (ce que le client redoute le plus face à une erreur, c’est de ne pas savoir quoi faire)', () => {
  const samples = [
    'HTTP 401: Bad credentials',
    'HTTP 403: API rate limit exceeded',
    'HTTP 502: Bad Gateway',
    'gh: command not found',
    'HTTP 404: Not Found',
    'Get "https://api.github.com/x": EOF',
    'something totally unexpected',
  ]
  for (const raw of samples) {
    const got = classifyGhError(raw)
    assert.ok(got.hint && got.hint.length > 0, got.kind + ' : prochaine étape manquante : ' + raw)
    assert.ok(got.short.length > 0, got.kind + ' : description lisible manquante')
  }
  // la catégorie de secours doit pointer vers une action exécutable
  const fallback = classifyGhError('something totally unexpected')
  assert.equal(fallback.kind, 'other')
  assert.match(fallback.hint, /watch_doctor|nouvelle tentative/)
})

test('avec une seule modification, ne plus expliquer « pourquoi ces entrées » (c’est du bruit)', () => {
  const one = [{ number: 7, title: 'x', state: 'open', html_url: 'https://x/7', user: { login: 'u' }, labels: [], assignees: [] }]
  const single = formatWatchText('o/r', one, { changedTotal: 1, batchLimit: 5 })
  assert.ok(!single.includes('[Pourquoi ces éléments]'), 'une seule entrée ne doit pas expliquer le tri : ' + single.slice(0, 120))
  assert.ok(single.includes('#7'), 'l’entrée elle-même doit encore être là')

  // avec plusieurs entrées, l’explication doit être conservée (le client doit savoir pourquoi elles ne sont pas dépliées)
  const many = [one[0], { ...one[0], number: 8 }]
  const multi = formatWatchText('o/r', many, { changedTotal: 9, batchLimit: 5 })
  assert.ok(multi.includes('[Pourquoi ces éléments]'), 'avec plusieurs entrées, il faut une explication')
  assert.ok(multi.includes('9 changements'), 'l’explication doit apporter le total')

  // une seule entrée mais avec sauts : l’information de saut doit quand même être dite (ce n’est pas une explication de tri, c’est « j’ai aussi regardé autre chose »)
  const withSkip = formatWatchText('o/r', one, { changedTotal: 1, batchLimit: 5, skippedReasons: { 'élément fermé': 2 } })
  assert.ok(withSkip.includes('2 ignorés'), 'l’information de saut ne doit pas se perdre')
})

test('les entrées déjà réveillées auparavant doivent être marquées dans le message (ce n’est pas un nouveau problème)', () => {
  const item = (n) => ({ number: n, title: 't' + n, state: 'open', html_url: 'https://x/' + n, user: { login: 'u' }, labels: [], assignees: [], updated_at: '2026-11-01T10:00:00Z' })
  const text = formatWatchText('o/r', [item(7), item(8)], {
    changedTotal: 4, batchLimit: 5,
    seenBefore: { 7: '2026-10-30T08:00:00Z' },
  })
  const line7 = text.split(String.fromCharCode(10)).find((l) => l.startsWith('#7')) || ''
  const line8 = text.split(String.fromCharCode(10)).find((l) => l.startsWith('#8')) || ''
  assert.ok(line7.includes('Déjà réveillé'), 'les déjà réveillés doivent être marqués : ' + line7)
  assert.ok(line7.includes('2026-10-30'), 'la date doit être présente')
  assert.ok(!line8.includes('Déjà réveillé'), 'ceux qui n’ont pas été réveillés ne doivent pas être marqués')

  // sans seenBefore, comportement inchangé
  const plain = formatWatchText('o/r', [item(7)], { changedTotal: 1, batchLimit: 5 })
  assert.ok(!plain.includes('Déjà réveillé'))
})

test('l’étiquette ack supprimée à la main : le watermark local bloque toujours les réveils en double (les trois cas vérifiés)', () => {
  const item = (over = {}) => ({
    number: 12, title: 't', state: 'open', html_url: 'https://x/12',
    user: { login: 'u' }, labels: [], assignees: [],
    updated_at: '2026-11-02T10:00:00.000Z', ...over,
  })
  const labelled = item({ labels: [{ name: 'SuperAgent:traité' }] })

  // ① étiquette présente : sauter, et laisser un enregistrement traçable
  assert.equal(hasAckLabel(labelled), true, 'avec étiquette, elle doit être reconnue')
  assert.equal(hasAckLabel(item()), false)

  // ② étiquette supprimée mais watermark local encore là : pas de réveil en double (updated_at pas devenu plus récent)
  const state = { seen: { 12: '2026-11-02T10:00:00.000Z' }, cursor: '2026-11-01T00:00:00.000Z' }
  const afterDelete = partitionItems([item()], state, { cooldownMs: 180000 })
  assert.equal(afterDelete.fresh.length, 0, 'le watermark bloque le réveil en double')

  // ③ étiquette supprimée et watermark perdu (changement de machine / état reconstruit) : un réveil aura lieu — c’est un choix de conception
  const afterLoss = partitionItems([item()], { seen: {}, cursor: '2026-11-01T00:00:00.000Z' })
  assert.equal(afterLoss.fresh.length, 1, 'sans trace des deux côtés, un réveil aura lieu (acceptable)')

  // limite : quand l’entrée a été éditée (updated devenu plus récent), le réveil a lieu même avec watermark — le client a modifié le contenu
  const edited = item({ updated_at: '2026-11-03T00:00:00.000Z' })
  const afterEdit = partitionItems([edited], state, { cooldownMs: 180000 })
  assert.equal(afterEdit.fresh.length, 1, 'contenu modifié : à traiter à nouveau')
})

test('erreurs permanentes (404 / renommage) : attendre au moins une demi-heure avant de réessayer — ne pas heter encore et encore une ressource inexistante', () => {
  // base : meilleure pratique GitHub « wait much longer before you check again »
  assert.equal(watchModule.permanentBackoffMs('notfound', 60000), 30 * 60 * 1000)
  assert.equal(watchModule.permanentBackoffMs('moved', 60000), 30 * 60 * 1000)
  assert.equal(watchModule.permanentBackoffMs('network', 60000), 0, 'les problèmes réseau ne doivent pas être pris pour des erreurs permanentes')
  assert.equal(watchModule.permanentBackoffMs('ratelimit', 60000), 0)
  // quand l’intervalle configuré est plus long, c’est lui qui prime
  assert.equal(watchModule.permanentBackoffMs('notfound', 45 * 60 * 1000), 45 * 60 * 1000)
})

test('à l’entrée en attente hors plage, effacer les anciennes erreurs (sinon le panneau affichera « anomalie » en permanence)', () => {
  const entry = {
    activeHours: '09:00-23:00',
    lastError: 'gh: HTTP 304 (erreur non classée)',
    lastErrorAt: '2026-11-02T14:30:50.655Z',
    consecutiveFailures: 4,
  }
  watchModule.enterActiveHoursDefer(entry, 597 * 60000, '09:00-23:00')
  assert.equal(entry.deferReason, 'active-hours')
  assert.equal(entry.lastError, null, 'l’ancienne erreur doit être effacée')
  assert.equal(entry.lastErrorAt, null)
  assert.equal(entry.consecutiveFailures, 0, 'le compteur d’échecs doit aussi revenir à zéro')
  assert.ok(entry.lastDeferred.includes('597 min'), 'il doit être dit après combien de temps commencer : ' + entry.lastDeferred)
  assert.ok(Date.parse(entry.nextAt) > Date.now(), 'nextAt doit pointer vers le futur')
})

test('identifiants invalides : backoff de 30 minutes (l’auth ne guérit pas toute seule)', () => {
  // base : réessayer un 401 est inutile ; des 401 répétés peuvent même être pris pour une anomalie par la détection de risque
  assert.equal(watchModule.permanentBackoffMs('auth', 60000), 30 * 60 * 1000)
  assert.equal(watchModule.permanentBackoffMs('network', 60000), 0, 'les soubresauts réseau restent en backoff exponentiel')
})

test('fusion des messages de réveil : le « ensuite » final ne reste qu’une seule fois (les critères d’achèvement au contenu différent sont chacun conservés)', () => {
  const tail = String.fromCharCode(10, 10) + 'Ensuite :' + String.fromCharCode(10)
    + '1. Consulte les règles du dépôt dans AGENTS.md.' + String.fromCharCode(10)
    + '2. Note les résultats des tests.' + String.fromCharCode(10)
    + '3. Réponds sur GitHub après le traitement de chaque issue.'
  const items = [1, 2, 3].map((n) => '[SuperAgent] o/r — 1 nouvelle activité.' + String.fromCharCode(10)
    + '# ' + n + ' Titre' + String.fromCharCode(10) + '[Critères d\'achèvement]' + String.fromCharCode(10)
    + '1. Critère du ticket ' + n + tail)
  const merged = watchModule.mergeWakeTexts(items)
  const tailCount = (merged.match(/Ensuite :/g) || []).length
  assert.equal(tailCount, 1, 'la fin ne doit apparaître qu’une fois (réel ' + tailCount + ')')
  for (const n of [1, 2, 3]) {
    assert.ok(merged.includes('Critère du ticket ' + n), 'les critères d’achèvement propres à chaque entrée doivent être conservés')
  }
  // assertions surtout structurelles : la fusion ajoute des lignes de séparation « —— Nᵉ endroit —— », donc la longueur n’exige qu’une petite économie nette
  const saved = items.join('').length - merged.length
  assert.ok(saved > 30, 'la fusion doit économiser de la longueur nette (économie réelle ' + saved + ')')
})

test('budget de retry : au 6ᵉ échec consécutif, ralentir à une fois toutes les 2 heures (fini les retries denses)', () => {
  const base = 60000
  const at = (f) => Math.round(watchModule.nextDelayMs({ consecutiveFailures: f }, base) / 60000)
  assert.equal(at(0), 1, 'sans échec, l’intervalle configuré')
  assert.equal(at(1), 2)
  assert.equal(at(3), 8)
  assert.ok(at(5) <= 30, 'dans le budget, pas plus de 30 minutes')
  assert.ok(at(6) >= 60, 'au-delà du budget, ralentissement net (réel ' + at(6) + ' minutes)')
  assert.equal(at(20), 120, 'au maximum une fois toutes les 2 heures')
})

test('les formulations « gh introuvable » doivent toutes être reconnues (libellé cmd de Windows et ENOENT de Node)', () => {
  // source : https://nodejs.org/api/errors.html#common-system-errors
  const cases = [
    'spawn gh ENOENT',
    'gh: command not found',
    "'gh' is not recognized as an internal or external command,",
  ]
  for (const text of cases) {
    const why = watchModule.classifyGhError(text)
    assert.equal(why.kind, 'nogh', text + ' → ' + why.kind)
    assert.ok(why.hint.includes('PATH'), 'doit pointer vers PATH : ' + why.hint)
  }
})

test('403 à diviser en deux choses : limite de débit (attendre) et droits insuffisants (modifier le token / les droits du dépôt)', () => {
  const rate = watchModule.classifyGhError('gh: HTTP 403: API rate limit exceeded for 1.2.3.4')
  assert.equal(rate.kind, 'ratelimit')
  assert.ok(rate.hint.includes('Patientez'), 'la limite de débit demande seulement d’attendre : ' + rate.hint)

  const perm = watchModule.classifyGhError('HTTP 403: Resource not accessible by integration')
  assert.equal(perm.kind, 'permission', 'un problème de droits ne compte pas comme limite de débit')
  assert.ok(/jeton|autorisations/.test(perm.hint), 'doit pointer vers le token / les droits : ' + perm.hint)

  const admin = watchModule.classifyGhError('HTTP 403: Must have admin rights to Repository.')
  assert.equal(admin.kind, 'permission')
})

test('les erreurs non classées doivent laisser un échantillon dans le flux d’événements (sinon la classification ne pourra jamais être complétée)', () => {
  const entry = { events: [] }
  watchModule.recordOtherError(entry, 'something nobody has seen before: xyz-123')
  assert.equal(entry.events.length, 1)
  assert.equal(entry.events[0].kind, 'other')
  assert.ok(entry.events[0].text.includes('xyz-123'), 'la formulation d’origine doit être laissée')

  // contenu vide non enregistré (éviter le bruit)
  watchModule.recordOtherError(entry, '   ')
  assert.equal(entry.events.length, 1)

  // 3 au maximum : tout enregistrer remplirait la liste d’événements
  for (let i = 0; i < 6; i += 1) watchModule.recordOtherError(entry, 'sample-' + i)
  // audit T23 : l’assertion <= 22 d’auparavant — toujours vraie (7 au maximum en réalité) — revenait à ne pas tester. On asserte la vraie limite.
  assert.ok(entry.events.length <= 8, 'la limite du flux d’événements devrait être de 8 au maximum : ' + entry.events.length)
  assert.ok(entry.events.length >= 1, 'les dernières entrées enregistrées ne doivent pas être vidées')
})

test('les codes d’erreur système vont chacun à leur catégorie : EACCES = droits, EPIPE/ETIMEDOUT = réseau', () => {
  assert.equal(watchModule.classifyGhError('spawn gh EACCES').kind, 'permfile')
  assert.equal(watchModule.classifyGhError('spawn gh EPERM').kind, 'permfile')
  assert.equal(watchModule.classifyGhError('EPIPE: broken pipe, write').kind, 'network')
  assert.equal(watchModule.classifyGhError('ETIMEDOUT connect').kind, 'network')
})

test('critères d’achèvement du message de réveil : corrects avec et sans isolat (une version référençait autrefois un iso inexistant)', async () => {
  const { wakeCriteria } = await import('../lib/watch.js')
  const plain = wakeCriteria({})
  assert.equal(plain.length, 3)
  assert.ok(plain[2].includes('Commente le ticket'), 'sans isolat, il ne faut pas parler de branche : ' + plain[2])
  assert.ok(!plain[2].includes('Pousse la branche'), 'dire « pousser la branche » sans isolat = mentir : ' + plain[2])

  const isolated = wakeCriteria({ isolation: { dir: '/tmp/wt', branch: 'b' } })
  assert.ok(isolated[2].includes('Pousse la branche, ouvre une demande de fusion'), 'avec isolat, il faut lui apprendre à pousser la branche : ' + isolated[2])

  assert.ok(wakeCriteria()[2].includes('Commente le ticket'))
})

test('lib/index.js ne référence plus d’iso non déclaré (cette ReferenceError n’éclatait que lorsqu’une session inerte envoie vraiment un message)', () => {
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const bad = src.split(/\r?\n/).filter((line) => {
    if (!/\biso\b/.test(line)) return false
    if (/isolation|iso\.|isoLine|const iso|let iso/.test(line)) return false
    if (/^\s*(\/\/|\*)/.test(line)) return false
    return true
  })
  assert.deepEqual(bad, [], 'références iso non déclarées trouvées : ' + bad.join(' | '))
})

test('« session introuvable » : d’abord un délai de grâce — après un redémarrage, le client ne doit pas voir « veuillez supprimer ou reconstruire »', async () => {
  const { sessionMissingVerdict, SESSION_MISSING_GRACE_MS } = await import('../lib/watch.js')
  const now = Date.parse('2026-11-04T12:00:00Z')

  // première découverte : entrée en grâce, avec point de départ noté
  const first = sessionMissingVerdict({ now })
  assert.equal(first.grace, true, 'la première fois ne doit pas condamner directement')
  assert.equal(first.justNow, true)
  assert.ok(first.startedAt, 'le point de départ doit être noté pour savoir combien de temps s’est écoulé au cycle suivant')

  // dans la grâce : toujours grâce
  const inside = sessionMissingVerdict({ missingSince: new Date(now - 2 * 60000).toISOString(), now })
  assert.equal(inside.grace, true, 'à deux minutes, toujours dans la grâce')
  assert.ok(inside.waitMin >= 1)

  // au-delà de la grâce : jugé réellement disparu
  const expired = sessionMissingVerdict({ missingSince: new Date(now - SESSION_MISSING_GRACE_MS - 60000).toISOString(), now })
  assert.equal(expired.grace, false, 'au-delà de la grâce, il faut condamner')
  assert.ok(expired.waitedMin >= 11, 'il faut annoncer combien de temps on a attendu : ' + expired.waitedMin)

  // horodatage cassé ne doit pas bloquer : traiter comme découvert à l’instant
  assert.equal(sessionMissingVerdict({ missingSince: 'not-a-date', now }).justNow, true)
})

test('dans lib/index.js, « la session n’est plus là » doit passer par le jugement de grâce, pas par une condamnation directe', () => {
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.ok(src.includes('sessionMissingVerdict('), 'le jugement de grâce doit être appelé')
  assert.doesNotMatch(src, /setEntryError\(entry, '[^'\n]*(?:supprimez|recréez) cette veille/i, 'Une absence temporaire ne doit pas imposer de suppression.')
})

test('la première synchronisation ne doit pas dire « nouvelle activité » : les entrées déjà là avant doivent être dites franchement', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const item = { number: 7, title: 'x', user: { login: 'a' }, html_url: 'u', state: 'open' }

  const first = formatWatchText('o/r', [item], { firstSync: true }).split(String.fromCharCode(10))[0]
  assert.ok(first.includes('première synchronisation'), 'la première fois doit expliquer qu’il s’agit de la première synchronisation : ' + first)
  assert.ok(!first.includes('nouvelle activité'), 'la première synchronisation ne doit pas dire « nouvelle activité » : ' + first)

  const normal = formatWatchText('o/r', [item], {}).split(String.fromCharCode(10))[0]
  assert.ok(normal.includes('nouvelle activité'), 'd’habitude, c’est bien « nouvelle activité » : ' + normal)
})

test('compte d’agent lié : le message de réveil doit mentionner l’identité, mais **ne doit pas contenir de chemin** (la conception d’origine de la PR #7 laissait fuir le répertoire local)', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const item = { number: 7, title: 'x', user: { login: 'a' }, html_url: 'u', state: 'open' }

  const bound = formatWatchText('o/r', [item], { identityBound: true })
  assert.ok(bound.includes('[Identité de commit]'), 'il doit rappeler que l’identité de session peut différer')
  assert.ok(bound.includes('Demande à l’utilisateur'), 'il doit être dit d’où vient le chemin')
  assert.ok(!bound.includes('GH_CONFIG_DIR='), 'ne pas fourrer l’assignation complète de la variable d’environnement dans le message : ' + bound.slice(0, 120))
  assert.ok(!/AppData|Users\\|\/home\//.test(bound), 'aucun chemin local ne doit apparaître')

  assert.ok(!formatWatchText('o/r', [item], {}).includes('[Identité de commit]'), 'sans liaison, il ne faut pas en parler')
})

test('lastReopened / lastStates doivent survivre entre les cycles (un oubli de la liste blanche = le panneau ne verrait jamais « rouvert »)', async () => {
  const { mergePollResult, POLL_RESULT_FIELDS } = await import('../lib/watch.js')
  assert.ok(POLL_RESULT_FIELDS.includes('lastReopened'), 'lastReopened doit être dans la liste blanche')
  assert.ok(POLL_RESULT_FIELDS.includes('lastStates'), 'lastStates doit être dans la liste blanche')

  const merged = mergePollResult({ id: 'x', lastPoll: '2026-11-05T00:00:00Z' }, {
    lastReopened: 'IK1', lastStates: { IK1: 'open' }, lastPoll: '2026-11-05T01:00:00Z',
  })
  assert.equal(merged.lastReopened, 'IK1')
  assert.deepEqual(merged.lastStates, { IK1: 'open' })
})

test('la liste blanche doit couvrir tous les champs « résultat de sondage » (M1 : un oubli = « calculé mais non stocké »)', async () => {
  const { POLL_RESULT_FIELDS, mergePollResult } = await import('../lib/watch.js')
  // ces champs sont tous calculés par le sondage : un oubli et la fonction correspondante cesse silencieusement
  const must = [
    'etag', 'needsReauth', 'lastErrorAt', 'deferReason', 'silentWakes', 'prevWakeAt',
    'dailyWakes', 'absorbedLog', 'filterCounts', 'repoAccess', 'sessionMissingSince', 'sessionRecoveredAt',
    'minIntervalSec', 'lastCleanupAt', 'lastReopened', 'lastStates',
    // la bulle « quelle a été la dernière entrée réveillée » : calculé seulement en mémoire ; hors liste blanche, il ne sera jamais écrit dans le fichier d’état
    'lastWakeItem',
  ]
  const missing = must.filter((f) => !POLL_RESULT_FIELDS.includes(f))
  assert.deepEqual(missing, [], 'oubli de la liste blanche : ' + missing.join(','))

  // vérifier champ par champ que « cela passe vraiment »
  const polled = {}; for (const f of must) polled[f] = 'x'
  const merged = mergePollResult({ id: 'r#s' }, polled)
  const dropped = must.filter((f) => merged[f] === undefined)
  assert.deepEqual(dropped, [], 'ces champs sont jetés à la fusion : ' + dropped.join(','))
})

test('wakeTimes écrit en non-tableau ne doit pas faire casser (le prix d’une mauvaise donnée ne doit pas être un 500 de tout le panneau)', async () => {
  const { pruneWakeTimes } = await import('../lib/watch.js')
  for (const bad of ['abc', {}, 0, true, { a: 1 }]) {
    assert.doesNotThrow(() => pruneWakeTimes(bad), 'Entrée ' + JSON.stringify(bad) + ' ne doit pas lever')
    assert.deepEqual(pruneWakeTimes(bad), [], 'Entrée ' + JSON.stringify(bad) + ' doit donner un tableau vide')
  }
  // entrée normale : comme avant
  const now = Date.now()
  assert.equal(pruneWakeTimes([now - 1000, now - 7200_000], now).length, 1)
})

test('le watermark ne recule pas : un vieux snapshot dans les mains d’un tick concurrent ne doit pas réécrire le seen avancé par watch_ack', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  // simuler la fusion de writeState : sur le disque c’est déjà 05:00 (écrit par l’ack), dans les mains du tick mémoire c’est 04:59
  const disk = { id: 'r#s', lastPoll: '2026-11-05T05:00:00.000Z', seen: { 42: '2026-11-05T05:00:00.000Z', 41: '2026-11-05T04:00:00.000Z' } }
  const mem = { id: 'r#s', lastPoll: '2026-11-05T04:59:00.000Z', seen: { 42: '2026-11-05T04:59:00.000Z' } }
  // mergePollResult « fusionne le résultat de sondage dans le disque », direction disk ← mem ; on vérifie ici qu’il ne fait pas reculer 42
  const merged = mergePollResult(disk, mem)
  assert.ok(
    Date.parse(merged.seen[42]) >= Date.parse(disk.seen[42]),
    'seen[42] a reculé : ' + merged.seen[42] + ' < ' + disk.seen[42],
  )
})

test('partitionItems recevant un non-tableau ne doit pas lever (un mauvais état mettrait la veille en backoff permanent)', async () => {
  const { partitionItems } = await import('./fixtures/legacy-watermark.mjs')
  for (const bad of ['abc', {}, 0, true, undefined, null]) {
    assert.doesNotThrow(() => partitionItems(bad, {}), 'Entrée ' + JSON.stringify(bad) + ' ne doit pas lever')
    const { fresh, absorbed } = partitionItems(bad, {})
    assert.deepEqual(fresh, [])
    assert.deepEqual(absorbed, [])
  }
  // entrée normale : comme avant
  const { fresh } = partitionItems([{ number: 1, updated_at: '2026-11-05T00:00:00Z' }], {})
  assert.equal(fresh.length, 1)
})

test('repo ne doit pas être . ou .. (cela passe la classe de caractères, mais atterrit dans les URL et les chemins disque)', async () => {
  const { parseRepoSpec } = await import('../lib/watch.js')
  for (const bad of ['../..', 'o/..', '../name', './name']) {
    const res = parseRepoSpec(bad)
    assert.equal(res.ok, false, bad + ' devrait être refusé')
  }
  assert.equal(parseRepoSpec('o/r').ok, true)
  assert.equal(parseRepoSpec('gitee:o/r').provider, 'gitee')
})

test('id=__proto__ ne doit pas polluer le prototype (T19 : une seule requête modifiait Object.prototype.enabled)', async () => {
  const { applyWatcherAction } = await import('../lib/watch.js')
  const state = { watchers: { 'a#b': { enabled: true } } }
  const res = applyWatcherAction(state, { action: 'pause', id: '__proto__' })
  assert.equal(res.ok, false, '__proto__ doit être refusé')
  assert.equal(({}).enabled, undefined, 'Object.prototype a été pollué')
  assert.equal(state.watchers['a#b'].enabled, true, 'les entrées normales ne doivent pas être touchées')
})

test('Un réveil différé par une session dédiée occupée conserve ses repères dans les deux langues', async () => {
  const { planWakeSettlement } = await import('../lib/watch.js')
  const entry = { history: [], cursor: 'v1' }
  for (const reason of ['Session dédiée occupée · thinking', 'worker busy: thinking']) {
    const report = planWakeSettlement(entry, { ok: false, reason, fresh: [{ number: 42 }] })
    assert.equal(report.bumpBackoff, false)
    assert.equal(report.commitEtag, false)
    assert.equal(report.advanceWatermark, false)
    assert.match(report.lastDeferred, /occupée/)
    assert.equal(report.error, null)
  }
  const failure = planWakeSettlement(entry, { ok: false, reason: 'Session dédiée introuvable' })
  assert.equal(failure.bumpBackoff, true)
  assert.match(failure.error, /introuvable/)
})

test('quand la session est occupée, **ne pas** avancer le watermark (T20 : sinon le 304 du cycle suivant ferait taire ce commentaire pour toujours)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const entry = { seen: { 1: 'x' }, wakeTimes: [], history: [], silentWakes: 0, cursor: 'c0' }
  const busy = planWakeSettlement(entry, { ok: false, reason: 'session busy', fresh: [{ number: 42 }] })
  assert.equal(busy.advanceWatermark, false, 'la branche d’échec ne doit pas avancer le watermark')
  assert.equal(busy.commitEtag, false, 'la branche d’échec ne doit pas soumettre l’ETag (sinon le 304 du suivant repart directement)')
  assert.equal(busy.seen, undefined, 'aucun nouveau seen ne doit être produit')
  assert.equal(busy.cursor, undefined, 'aucun nouveau cursor ne doit être produit')
  assert.equal(busy.deferReason, 'busy')
  assert.ok(!busy.bumpBackoff, 'la session occupée est temporaire ; pas de backoff')
})

test('avancer le watermark seulement après l’envoi réel, et comptabiliser (T20 : comptabiliser à la mise en file ferait perdre les messages)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const entry = { seen: { 1: 'x' }, wakeTimes: [], history: [], silentWakes: 0 }
  const ok = planWakeSettlement(entry, {
    ok: true,
    fresh: [{ number: 42, updated_at: '2026-11-05T00:00:00.000Z' }],
    now: 1770000000000,
  })
  assert.equal(ok.advanceWatermark, true)
  assert.equal(ok.commitEtag, true)
  assert.ok(ok.seen['42'], 'le watermark doit contenir ce lot')
  assert.equal(ok.wakeTimes.length, 1, 'le nombre de réveils doit être noté')
  assert.ok(ok.dailyWakes, 'le nombre de réveils du jour doit être noté')
  assert.equal(ok.deferReason, null)
  assert.match(ok.eventText, /#42/)
})

test('le watermark ne pousse que « ce qui est listé cette fois » : les entrées non listées doivent encore pouvoir être proposées au cycle suivant (T38 : tout le lot fresh dans le watermark = rejet silencieux)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const fresh = [
    { number: 11, updated_at: '2026-11-05T00:01:00.000Z' },
    { number: 12, updated_at: '2026-11-05T00:02:00.000Z' },
    { number: 13, updated_at: '2026-11-05T00:03:00.000Z' },
  ]
  const listed = fresh.slice(0, 2)
  const entry = { seen: {}, cursor: '2026-11-01T00:00:00.000Z', wakeTimes: [], history: [], silentWakes: 0 }
  const ok = planWakeSettlement(entry, { ok: true, fresh, listed, now: 1770000000000 })
  assert.deepEqual(Object.keys(ok.seen).sort(), ['11', '12'], 'seul ce qui est listé entre dans seen')
  assert.equal(ok.cursor, entry.cursor, 'quand tout n’est pas listé, le watermark global ne doit pas avancer (sinon #13 se fait bloquer par le floor)')
  // ce n’est qu’à tout lister que le watermark global est poussé
  const all = planWakeSettlement(entry, { ok: true, fresh: listed, listed, now: 1770000000000 })
  assert.equal(all.cursor, '2026-11-05T00:02:00.000Z', 'à tout lister, le watermark est poussé jusqu’au plus récent du lot')
})

test('régression du « rejet silencieux » : quand 2/3 entrées sont listées, la 3ᵉ reste fresh au cycle suivant', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
    const { partitionItems } = await import('./fixtures/legacy-watermark.mjs')
  const items = [
    { number: 21, updated_at: '2026-11-05T00:01:00.000Z' },
    { number: 22, updated_at: '2026-11-05T00:02:00.000Z' },
    { number: 23, updated_at: '2026-11-05T00:03:00.000Z' },
  ]
  const entry = { seen: {}, cursor: '2026-11-01T00:00:00.000Z', wakeTimes: [], history: [], silentWakes: 0 }
  const settled = planWakeSettlement(entry, { ok: true, fresh: items, listed: items.slice(0, 2), now: 1770000000000 })
  const { fresh } = partitionItems(items, { seen: settled.seen, cursor: settled.cursor }, {})
  assert.deepEqual(fresh.map((item) => item.number), [23], '#23 non listé doit encore pouvoir être proposé ; il ne doit pas disparaître en silence')
})

test('les réveils échoués doivent aussi entrer dans l’historique (le client doit voir « appelé mais pas réveillé »)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const res = planWakeSettlement({ history: [] }, { ok: false, reason: 'session not live', fresh: [{ number: 7 }] })
  assert.equal(res.history.length, 1)
  assert.equal(res.history[0].ok, false)
  assert.match(res.history[0].reason, /session not live/)
  assert.deepEqual(res.lastBatch, [7])
})

test('quand fresh est vide, le watermark ne doit pas être vidé (T39 : pending non vide mais aucun ajout ce cycle → cursor écrit null, réveil en double au suivant)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const entry = { cursor: '2026-11-01T00:00:00.000Z', seen: {}, wakeTimes: [], history: [], silentWakes: 0 }
  const out = planWakeSettlement(entry, {
    ok: true,
    fresh: [],
    listed: [{ number: 41, updated_at: '2026-10-01T00:00:00.000Z' }],
  })
  // défense au niveau fonction pure : le chemin normal n’arrive jamais ici (l’appelant sort déjà sur `fresh.length === 0`),
  // mais si quelqu’un relâche à nouveau cette sortie anticipée, cela doit bloquer ici — newestUpdatedAt([]) vaut null,
  // réécrire revient à vider le watermark ; au cycle suivant, l’ancien contenu serait représenté comme « première synchronisation ».
  assert.equal(out.cursor, entry.cursor, 'quand fresh est vide, newestUpdatedAt renvoie null ; ne pas réécrire')
  assert.deepEqual(Object.keys(out.seen), ['41'], 'les entrées de listed entrent dans seen normalement')
})

test('batchLimit=1 sur deux cycles : d’abord la 1ʳᵉ, puis la 2ᵉ au suivant, sans répéter la 1ʳᵉ', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
    const { partitionItems } = await import('./fixtures/legacy-watermark.mjs')
  // la vraie API est sort=updated&direction=desc (récent→ancien) : la fixture doit être en ordre décroissant,
  // sinon « quelle entrée le premier cycle liste avec batchLimit=1 » irait à l’envers de la machine réelle (en desc, #32 d’abord).
  const items = [
    { number: 32, updated_at: '2026-11-05T00:02:00.000Z' },
    { number: 31, updated_at: '2026-11-05T00:01:00.000Z' },
  ]
  // l’ancien watermark doit être **non null** : `cursor: null` donnerait « conserver » et « vider » la même valeur ; l’assertion tournerait à vide.
  const entry = { seen: {}, cursor: '2026-10-01T00:00:00.000Z', wakeTimes: [], history: [], silentWakes: 0 }
  // premier cycle : lister seulement la 1ʳᵉ (forme équivalente de batchLimit=1)
  const round1 = planWakeSettlement(entry, { ok: true, fresh: items, listed: items.slice(0, 1) })
  assert.deepEqual(Object.keys(round1.seen), ['32'], 'le premier cycle ne note que la 1ʳᵉ listée')
  assert.equal(round1.cursor, entry.cursor, 'quand tout n’est pas listé, le watermark global ne bouge pas (garde l’ancien, pas null)')
  // deuxième cycle : la 2ᵉ est toujours fresh, la 1ʳᵉ ne doit pas se répéter
  const r2 = partitionItems(items, { seen: round1.seen, cursor: round1.cursor }, {})
  assert.deepEqual(r2.fresh.map((i) => i.number), [31], 'la 2ᵉ doit pouvoir être proposée, la 1ʳᵉ ne doit pas se répéter')
  const round2 = planWakeSettlement(
    { ...entry, seen: round1.seen, cursor: round1.cursor },
    { ok: true, fresh: r2.fresh, listed: r2.fresh },
  )
  assert.deepEqual(Object.keys(round2.seen).sort(), ['31', '32'], 'après deux cycles, les deux ont été notées')
  assert.equal(round2.cursor, '2026-11-05T00:01:00.000Z', 'ce n’est qu’à tout lister que le watermark global est poussé')
})

test('l’intervalle réel = le plus grand entre la config et x-poll-interval (T23 : le test calculait sa propre arithmétique)', async () => {
  const { effectiveIntervalMs } = await import('../lib/watch.js')
  // pas de plancher : c’est le sien qui est utilisé
  assert.equal(effectiveIntervalMs({ minIntervalSec: 0 }, 60000), 60000)
  // plancher plus grand : c’est le plancher qui est utilisé (**et multiplié par 1000** — l’oublier, c’est 60 ms, et le sondage se met à tourner à l’excès)
  assert.equal(effectiveIntervalMs({ minIntervalSec: 120 }, 60000), 120000)
  // le sien plus grand : c’est le sien qui est utilisé
  assert.equal(effectiveIntervalMs({ minIntervalSec: 10 }, 300000), 300000)
  // les valeurs cassées ne doivent pas produire NaN / négatif
  assert.equal(effectiveIntervalMs({ minIntervalSec: 'abc' }, 60000), 60000)
  assert.equal(effectiveIntervalMs(null, 60000), 60000)
  assert.ok(effectiveIntervalMs({ minIntervalSec: -99 }, 60000) > 0)
})

test('à la fusion de plusieurs réveils, le « ensuite » doit rester (T31 M2 : la déduplication avalait toute la série d’instructions)', async () => {
  const { mergeWakeTexts } = await import('../lib/watch.js')
  const one = 'Changement 1\n[Critères d\'achèvement]\n- Avec acquittement\nEnsuite :\n1. Lis AGENTS.md\n2. Corrige\n3. Réponds'
  const two = 'Changement 2\n[Critères d\'achèvement]\n- Avec acquittement\nEnsuite :\n1. Lis AGENTS.md\n2. Corrige\n3. Réponds'
  const merged = mergeWakeTexts([one, two])
  const tails = (merged.match(/Ensuite :/g) || []).length
  assert.equal(tails, 1, 'après fusion, le « ensuite » doit apparaître exactement 1 fois ; réel ' + tails)
  assert.match(merged, /Lis AGENTS\.md/, 'la série d’instructions suivantes ne doit pas se perdre')
  // les critères d’achèvement doivent être dédupliqués (une seule copie)
  assert.equal((merged.match(/\[Critères d\'achèvement\]/g) || []).length, 1, 'les critères d’achèvement ne doivent rester qu’en une copie')
})

test('« prendre les N premières » veut dire priorité, pas « mis à jour récemment » (T31 M3 : le texte ne concordait pas avec le tri réel)', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const list = [1, 2, 3, 4, 5].map((n) => ({ number: n, title: 't' + n, state: 'open', html_url: 'u' + n, updated_at: '2026-11-05T00:00:00Z' }))
  const text = formatWatchText('o/r', list, { batchLimit: 3, changedTotal: 9 })
  assert.ok(!text.includes('mis à jour récemment'), 'ne plus écrire « par mis à jour récemment » — le tri réel est par priorityScore')
  assert.match(text, /3 prioritaires/)
})

test('un titre très long ne fait pas dépasser 120 caractères aux lignes (T31 M1 : une ligne de 175 caractères fait un mur dans la fenêtre de chat)', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const huge = '[Titre très long]' + 'Description très longue'.repeat(30)
  const text = formatWatchText('o/r', [{ number: 55, title: huge, state: 'open', html_url: 'https://example.invalid/55' }], {})
  const over = text.split(String.fromCharCode(10)).filter((line) => [...line].length > 120)
  assert.equal(over.length, 0, 'des lignes dépassent 120 caractères : ' + over.map((l) => [...l].length).join(','))
  assert.match(text, /…/, 'le titre très long doit porter des points de suspension, pas une coupe nette')
})

test('un activeHours mal formaté doit être refusé, sans devenir silencieusement valable toute la journée (T32 : l’accusé de réception affichait [activeHours=9-23])', async () => {
  const { validateActiveHours } = await import('../lib/watch.js')
  assert.equal(validateActiveHours('09:00-23:00').ok, true)
  assert.equal(validateActiveHours('').ok, true, 'vide = aucune limite horaire')
  assert.equal(validateActiveHours(null).ok, true)
  for (const bad of ['9-23', '09:00~23:00', '9:00-25:00', '25:00-26:00', 'ab:cd-ef:gh']) {
    const res = validateActiveHours(bad)
    assert.equal(res.ok, false, bad + ' devrait être refusé')
    assert.ok(res.reason && res.reason.includes('HH:MM'), bad + ' : le format correct doit être expliqué')
  }
})

test('validateActiveHours : validation stricte segment par segment, normalisation virgules/points-virgules et espaces internes conservés', async () => {
  const { validateActiveHours } = await import('../lib/watch.js')
  assert.deepEqual(validateActiveHours('09:00-12:00, 14:00 - 23:00'), {
    ok: true, normalized: '09:00-12:00,14:00 - 23:00',
  })
  assert.deepEqual(validateActiveHours('22:00 - 02:00; 09:00-10:00'), {
    ok: true, normalized: '22:00 - 02:00,09:00-10:00',
  })
  assert.equal(validateActiveHours(' 09:00 - 23:00 ').normalized, '09:00 - 23:00', 'un segment unique ne tronque que les bords ; les espaces internes sont inchangés')
  assert.equal(validateActiveHours('').empty, true)
  assert.equal(validateActiveHours(null).empty, true)

  for (const bad of [
    '09:00-12:00,24:00-23:00', '09:00-12:00;14:60-23:00',
    '09:00-12:00,', '09:00-12:00;', ',09:00-12:00', ';09:00-12:00',
    '09:00-12:00,,14:00-23:00', '09:00-12:00;;14:00-23:00',
    '09:00-12:00, ,14:00-23:00', '09:00-12:00; ;14:00-23:00', ',', ';',
    '09:00-12:00,bad', '09:00~12:00,14:00-23:00',
  ]) {
    const result = validateActiveHours(bad)
    assert.equal(result.ok, false, 'tout segment invalide ou vide fait refuser la chaîne entière : ' + JSON.stringify(bad))
    assert.match(result.reason, /HH:MM/, bad)
  }
})

test('la raison d’échec du réveil doit être compréhensible du client (T33 M3 : c’était du jargon interne anglais comme session not live)', async () => {
  const { decideWake } = await import('../lib/watch.js')
  const busy = decideWake('running').reason
  assert.doesNotMatch(busy, /\p{Script=Han}/u, 'une explication en français doit être présente : ' + busy)
  assert.match(busy, /différé/, 'la prochaine étape doit être dite : ' + busy)
  assert.match(busy, /running/, 'la valeur d’état anglaise servant au dépannage doit être conservée : ' + busy)
})

test('lastReported doit être borné (T36 M1 : auparavant ça ne faisait qu’augmenter ; 20 veilles sur 30 jours ≈ 14 Mo)', async () => {
  const { recordReported } = await import('./fixtures/legacy-watermark.mjs')
  const now = Date.now()
  let state = { lastReported: {} }
  // simuler 20 veilles sur 400 cycles (une nouvelle entrée par heure)
  for (let round = 0; round < 400; round += 1) {
    const fresh = Array.from({ length: 20 }, (_, i) => ({ number: round * 20 + i }))
    state.lastReported = recordReported(state, fresh, now + round * 3600 * 1000)
  }
  const count = Object.keys(state.lastReported).length
  assert.ok(count <= 200, 'le nombre doit avoir une limite ; réel ' + count)
  assert.ok(JSON.stringify(state.lastReported).length < 8000, 'le volume doit rester petit ; réel ' + JSON.stringify(state.lastReported).length)
})

test('ne traiter que les gens de la liste (version minimale de la Policy du prototype officiel : qui peut vous confier du travail)', async () => {
  const { filterReason, normalizeFilters } = await import('../lib/watch.js')
  const by = (login, allow) => filterReason({ number: 1, state: 'open', user: { login }, labels: [], assignees: [] }, { allowAuthors: allow })
  assert.equal(by('alice', []), null, 'liste vide = tout le monde compte (ancien comportement conservé)')
  assert.equal(by('alice', ['alice']), null, 'elle est dans la liste')
  assert.equal(by('Alice', ['alice']), null, 'insensible à la casse')
  assert.equal(by('alice', ['@alice']), null, 'le préfixe @ est autorisé')
  assert.match(String(by('bob', ['alice'])), /auteur hors sélection/, 'hors liste : la raison doit être expliquée (visible via /state et trace)')
  // normalizeFilters doit retirer le @, sinon les valeurs enregistrées par le panneau ne correspondront pas
  assert.deepEqual(normalizeFilters({ allowAuthors: ['@Alice', ' bob '] }).allowAuthors, ['Alice', 'bob'])
})

test('quand le même numéro est réveillé à nouveau, il faut rapporter les mots laissés par l’ack précédent (demande 2 : ne pas laisser de fils pendant)', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const items = [{ number: 7, title: 'Réparer la connexion', state: 'open', user: { login: 'alice' }, labels: [], assignees: [], html_url: 'https://x/7' }]
  const withNote = formatWatchText('o/r', items, { acked: { 7: { at: '2026-11-01T10:00:00Z', note: 'Résolu, voir #57' } } })
  assert.match(withNote, /Traité la dernière fois/, 'il faut indiquer que cette entrée a déjà été traitée')
  assert.match(withNote, /Résolu, voir #57/, 'les mots laissés la dernière fois doivent être rapportés tels quels')
  assert.match(withNote, /2026-11-01/, 'la date doit être présente, pour juger de l’ancienneté')
  const without = formatWatchText('o/r', items, {})
  assert.ok(!without.includes('Traité la dernière fois'), 'jamais enregistré : ne pas inventer')
})

test('les entrées proposées sans accusé de réception sont représentées au cycle suivant (version minimale du Ticket « open »)', async () => {
  const { recordPendingWake, clearPending, pendingRetry } = await import('./fixtures/legacy-watermark.mjs')
  const t0 = '2026-11-05T00:00:00.000Z'
  const pending = recordPendingWake({}, [7, 8], t0)
  assert.equal(pending['7'].tries, 1)

  const items = [{ number: 7, state: 'open' }, { number: 8, state: 'open' }]
  // pendant le cooldown : ne pas proposer (ne pas interrompre)
  assert.equal(pendingRetry(pending, items, { now: Date.parse('2026-11-05T00:05:00Z') }).retry.length, 0, 'juste proposé : ne pas enchaîner immédiatement')
  // après le cooldown : proposer, avec « à quelle itération »
  const later = pendingRetry(pending, items, { now: Date.parse('2026-11-05T00:20:00Z') })
  assert.equal(later.retry.length, 2)
  assert.equal(later.retry[0].retryOf.tries, 1)
  // essais épuisés : abandonner (ne pas déranger)
  const twice = recordPendingWake(pending, [7], '2026-11-05T00:20:00Z')
  assert.equal(pendingRetry(twice, items, { now: Date.parse('2026-11-05T00:40:00Z') }).retry.length, 1, '8 peut encore être proposé une fois ; 7 est à épuisement')
  // désactivé : ne pas proposer
  assert.equal(pendingRetry(pending, [{ number: 7, state: 'closed' }], { now: Date.parse('2026-11-05T00:20:00Z') }).retry.length, 0)
  // après l’ack : plus jamais proposer
  assert.equal(pendingRetry(clearPending(pending, [7, 8]), items, { now: Date.parse('2026-11-05T00:20:00Z') }).retry.length, 0)
})

test('★★★ après que l’ack a vidé pending, un vieux snapshot de sondage ne doit pas le ressusciter (auto-réveil, machine réelle #97 du 2026-11-16)', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  // chronologie machine réelle : 15:13:36 watch_ack vide pending et écrit lastAcked / acked ;
  // le tick concurrent tient encore le snapshot **d’avant** l’ack (celui du recordPendingWake de 15:09:09).
  const stored = {
    pending: {},
    lastAcked: { numbers: [97], at: '2026-11-16T15:13:36.271Z' },
    acked: { 97: { at: '2026-11-16T15:13:36.271Z' } },
  }
  const polled = {
    pending: { 97: { tries: 1, at: '2026-11-16T15:09:09.558Z' } },
    lastAcked: null,
    acked: null,
  }

  const merged = mergePollResult(stored, polled)

  assert.deepEqual(merged.pending, {},
    'les vieux pending d’après l’ack (at <= ackAt) doivent être jetés, sinon ils seront représentés encore une fois au cycle suivant')
  assert.deepEqual(merged.acked, { 97: { at: '2026-11-16T15:13:36.271Z' } },
    'acked s’ajoute sans se supprimer — le null d’un vieux snapshot ne doit pas l’effacer')
  assert.deepEqual(merged.lastAcked, stored.lastAcked,
    'lastAcked ne recule pas')
})

test('★★★ à l’ack #7, le #8 non acké doit être conservé même si son heure est plus ancienne (2026-11-17, deuxième revue externe)', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  // la version précédente prenait le lastAcked.at global (le plus tardif de tous les acks, 00:20) comme seuil ; le 00:10 de #8 était
  // jugé « antérieur à l’ack » et supprimé d’office — or #8 n’a pas d’ack ; au cycle suivant, ce qu’il fallait représenter ne pouvait pas l’être.
  const stored = {
    pending: { 8: { tries: 1, at: '2026-11-05T00:10:00.000Z' } },
    lastAcked: { numbers: [7], at: '2026-11-05T00:20:00.000Z' },
    acked: { 7: { at: '2026-11-05T00:20:00.000Z' } },
  }
  const polled = {
    pending: {
      7: { tries: 1, at: '2026-11-05T00:00:00.000Z' },
      8: { tries: 1, at: '2026-11-05T00:10:00.000Z' },
    },
    lastAcked: null,
    acked: null,
  }

  const merged = mergePollResult(stored, polled)

  assert.deepEqual(merged.pending, { 8: { tries: 1, at: '2026-11-05T00:10:00.000Z' } },
    '#7 acké (00:00 <= 00:20) doit être supprimé ; #8 non acké, 00:10 n’est pas son heure d’ack — il doit rester')
})

test('★★★ quand l’ancien fichier d’état n’a que lastAcked.numbers sans le détail acked, repli sur lastAcked.at', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  const stored = {
    pending: { 7: { tries: 1, at: '2026-11-05T00:00:00.000Z' } },
    lastAcked: { numbers: [7], at: '2026-11-05T00:20:00.000Z' },
    // acked absent (fichier d’état d’avant la mise à niveau)
  }
  const polled = { pending: {}, lastAcked: null, acked: null }

  const merged = mergePollResult(stored, polled)

  assert.deepEqual(merged.pending, {}, '#7 est dans lastAcked.numbers ; 00:00 <= 00:20 : à supprimer')
})

test('un pending normal « réveillé mais pas encore acké » est quand même repassé (seen n’est pas un justificatif d’ack)', async () => {
  const { recordPendingWake, pendingRetry } = await import('./fixtures/legacy-watermark.mjs')
  // entrée réelle fournie par le relecteur : après un réveil réussi, seen[number] est de toute façon poussé jusqu’à item.updated_at,
  // sans exiger d’ack — donc updated_at <= seen est la norme ; à ne pas prendre pour « consommé ».
  const pending = recordPendingWake({}, [7, 8], '2026-11-05T00:00:00Z')
  const items = [
    { number: 7, state: 'open', updated_at: '2026-11-05T00:00:00Z' },
    { number: 8, state: 'open', updated_at: '2026-11-05T00:20:00Z' },
  ]

  const { retry, stillPending } = pendingRetry(pending, items, {
    now: Date.parse('2026-11-05T00:20:00Z'),
  })

  assert.equal(retry.length, 2, '#7 n’est que réveillé, pas encore acké ; une fois le cooldown passé, il faut continuer à le représenter')
  assert.equal(retry[0].number, 7)
  assert.equal(retry[0].retryOf.tries, 1)
  assert.equal(stillPending[7] !== undefined, true, 'ce qui a été représenté reste dans pending')
})

test('les pending apparaissant après l’ack doivent être conservés (ne pas les avaler avec l’ack)', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  const stored = {
    pending: {},
    lastAcked: { numbers: [7], at: '2026-11-05T00:20:00Z' },
    acked: { 7: { at: '2026-11-05T00:20:00Z' } },
  }
  const polled = {
    pending: { 8: { tries: 1, at: '2026-11-05T00:30:00Z' } },
    lastAcked: null,
    acked: null,
  }

  const merged = mergePollResult(stored, polled)

  assert.deepEqual(merged.pending, { 8: { tries: 1, at: '2026-11-05T00:30:00Z' } },
    'les pending d’après l’ack (at > ackAt) sont de nouveaux accusés ; ils doivent rester')
})

test('le message de réveil doit marquer « proposé au tour précédent, pas encore d’accusé de réception »', async () => {
  const { formatWatchText } = await import('../lib/watch.js')
  const item = { number: 7, title: 'x', state: 'open', user: { login: 'a' }, labels: [], assignees: [], html_url: 'https://x/7', retryOf: { tries: 1, first: '2026-11-05T00:00:00Z', at: '2026-11-05T00:00:00Z' } }
  const text = formatWatchText('o/r', [item], {})
  assert.match(text, /Signalé au tour précédent/, 'doit être marqué, sinon la session croit à un nouvel événement')
  assert.match(text, /essai 2/, 'il doit être dit à quelle itération')
})

test('acked / pending doivent vraiment être écrits dans le fichier d’état (la liste blanche est maintenue à la main ; un oubli = perte silencieuse)', async () => {
  const { POLL_RESULT_FIELDS } = await import('../lib/watch.js')
  // seenComments est le watermark de la garde PR : son oubli = réveil réussi mais écrasé par l’ancienne valeur à l’écriture → le même commentaire réveillé à chaque cycle
  for (const key of ['acked', 'pending', 'seenComments']) {
    assert.ok(POLL_RESULT_FIELDS.includes(key), key + ' doit être dans la liste blanche d’écriture, sinon « calculé mais non stocké »')
  }
})

test('qualité du réveil : taux d’action / délai de démarrage / accusés manquants (les trois chiffres de « Pourquoi faire ce produit »)', async () => {
  const { wakeQuality } = await import('../lib/watch.js')
  const entry = {
    history: [
      { at: '2026-11-05T10:03:00Z', numbers: [1, 2], ok: true, oldest: '2026-11-05T10:00:00Z' },
      { at: '2026-11-05T10:33:00Z', numbers: [3], ok: true, oldest: '2026-11-05T10:30:00Z' },
      { at: '2026-11-05T11:00:00Z', numbers: [], ok: false, reason: 'busy' },
    ],
    acked: { 1: { at: '2026-11-05T10:10:00Z', note: 'done' } },
    lastAcked: { numbers: [3] },
    silentWakes: 0,
  }
  const q = wakeQuality(entry)
  assert.equal(q.wakeCount, 2, 'celle qui a échoué ne compte pas comme réveil réussi')
  assert.equal(q.itemsWoken, 3)
  assert.equal(q.itemsAcked, 2, 'les 1 de acked et les 3 de lastAcked comptent tous comme action')
  assert.equal(q.actionRate, 0.67)
  assert.equal(q.medianLatencyMs, 180000, 'les deux sont à 3 minutes')
  assert.match(q.verdict, /Peu de suites données/, '2/3 sous 0,7 doit être dit')
  // jamais réveillé = pas de données, pas 0
  const empty = wakeQuality({ history: [] })
  assert.equal(empty.actionRate, null, 'jamais réveillé ne doit pas afficher 0 %')
  // **clé** : pas d’horodatage changeant à chaque appel, sinon l’ETag de /state ne touchera jamais
  assert.ok(!('computedAt' in q), 'dans quality, aucun horodatage changeant à chaque appel')
})

// ─────────────────────────────────────────────────────────────────────────────
// Task 5 : sondage des réponses PR (pollPrOnce) et outils watch_pr_*
// ─────────────────────────────────────────────────────────────────────────────

/** Un commentaire PR (forme alignée sur le contrat normalisé de parsePrSearch). */
const prComment = (id, author, body = 'body ' + id) => ({
  id,
  author,
  body,
  createdAt: '2026-11-13T00:00:0' + (id % 10) + 'Z',
})

/** Réponse brute de gh api graphql (entrée de parsePrSearch). */
function prGraphql(rows) {
  return {
    data: {
      search: {
        nodes: rows.map((row) => ({
          number: row.number,
          title: row.title || 'PR ' + row.number,
          isDraft: false,
          headRefName: row.headRef || 'feature/' + row.number,
          headRepository: { nameWithOwner: row.headRepo || 'fork/r' },
          baseRepository: { nameWithOwner: row.baseRepo || 'o/r' },
          comments: {
            nodes: (row.comments || []).map((comment) => ({
              databaseId: comment.id,
              author: { login: comment.author },
              createdAt: comment.createdAt,
              body: comment.body,
            })),
          },
        })),
      },
    },
  }
}

function prEntry(over = {}) {
  return {
    id: 'pr:o/r#session-pr',
    repo: 'o/r',
    provider: 'github',
    sessionId: 'session-pr',
    kind: 'pr',
    intervalSec: 300,
    seenComments: {},
    enabled: true,
    audit: false,
    adversarialAudit: false,
    auditMode: 'subagent',
    observe: false,
    goal: null,
    ...over,
  }
}

/** gh runner d’injection : renvoie une charge GraphQL fixe et journalise les appels. */
function prDeps(rows, over = {}) {
  const calls = []
  return {
    calls,
    selfLogin: 'me',
    ghRun: async (file, args) => {
      calls.push({ file, args })
      const joined = (args || []).join(' ')
      // la première synchronisation (cette PR n’est pas encore dans seenComments) passe par la pagination REST pour tout récupérer :
      // `repos/o/r/issues/7/comments?per_page=100&page=1`. Il doit renvoyer un tableau ici,
      // renvoyer une forme GraphQL ferait juger à pollPrOnce « la liste de commentaires n’est pas un tableau » → tour entier sauté.
      const rest = joined.match(/repos\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)\/comments/)
      if (rest) {
        const number = Number(rest[3])
        const row = rows.find((item) => item.number === number)
        const list = (row && row.comments) || []
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify(list.map((c) => ({
            id: c.id,
            user: { login: c.author },
            body: c.body || '',
            created_at: c.createdAt || '',
          }))),
        }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify(prGraphql(rows)) }
    },
    ...over,
  }
}

/** faux wakeMerged : règle immédiatement avec le résultat donné et journalise les messages envoyés. */
function fakeWake(result) {
  const calls = []
  const wake = (ctx, sessionId, text, onSettled) => {
    calls.push({ sessionId, text })
    if (onSettled) onSettled(result)
    return { ok: Boolean(result && result.ok) }
  }
  wake.calls = calls
  return wake
}

/** chaque cas pollPrOnce a besoin d’un répertoire d’état temporaire : persistEntry écrit vraiment des fichiers. */
async function withPrState(fn) {
  const previous = process.env.DSH_SUPERAGENT_STATE
  process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-pr-')
  assertTempStateDir('pollPrOnce')
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_SUPERAGENT_STATE
    else process.env.DSH_SUPERAGENT_STATE = previous
  }
}


/** exécuter un cycle pollPrOnce : fabrique un nouveau commentaire sur PR#7, renvoie `{ entry, wake }`. */
async function prModule(tag) {
  return import('../lib/index.js?pr=' + tag + '=' + Date.now())
}

test('pollPrOnce sans nouveau commentaire : ni réveil ni avancée du watermark', async () => {
  await withPrState(async () => {
    const mod = await prModule('no-new')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ seenComments: { 7: 100, 99: 5 } })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, comments: [prComment(100, 'alice')] }]),
      wake,
    })
    assert.equal(wake.calls.length, 0, 'aucun commentaire d’id supérieur au watermark : ne pas réveiller')
    assert.deepEqual(entry.seenComments, { 7: 100 }, 'le watermark doit être préservé tel quel, et la PR fermée taillée')
    assert.ok(entry.lastPoll, 'un sondage réussi doit journaliser lastPoll')
    assert.equal(entry.deferReason, 'unchanged')
  })
})

test('pollPrOnce ne réveille pas sur le dernier message envoyé par soi-même', async () => {
  await withPrState(async () => {
    const mod = await prModule('self')
    const wake = fakeWake({ ok: true })
    const entry = prEntry()
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, comments: [prComment(1, 'me'), prComment(2, 'Me')] }]),
      wake,
    })
    assert.equal(wake.calls.length, 0, 'commentaire de soi (casse différente comprise) : ne pas réveiller')
    assert.deepEqual(entry.seenComments, {}, 'sans consommation, pas d’avancée du watermark')
  })
})

test('pollPrOnce : après un réveil réussi, le watermark avance jusqu’au dernier commentaire', async () => {
  await withPrState(async () => {
    const mod = await prModule('advance')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ goal: 'Corriger la CI', audit: true })
    // en production, cette veille est déjà dans le fichier d’état (le tick tient le même objet que le disque) ; ici on écrit d’abord puis on sonde
    mod.__test.writeState({ watchers: { [entry.id]: entry } })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, title: 'T7', headRef: 'feat/x', comments: [prComment(11, 'alice'), prComment(12, 'bob')] }]),
      wake,
    })
    assert.equal(wake.calls.length, 1)
    const text = wake.calls[0].text
    assert.match(text, /^\[Suivi PR\] o\/r#7 — 2 nouveaux commentaires/)
    assert.match(text, /PR : T7/)
    assert.match(text, /Branche : feat\/x/)
    assert.match(text, /Auteur du commentaire : alice/)
    assert.match(text, /Objectif : Corriger la CI/)
    assert.match(text, /Contrôles demandés : audit par un sous-agent/, 'le paragraphe d’explication d’audit doit être ajouté à la fin du message')
    assert.deepEqual(entry.seenComments, { 7: 12 }, 'le watermark n’avance qu’après l’envoi réel')
    // avancer en mémoire ne suffit pas : persistEntry passe par la liste blanche de mergePollResult ; un champ oublié = « calculé mais non stocké »
    const stored = mod.__test.readState().watchers['pr:o/r#session-pr']
    assert.deepEqual(stored.seenComments, { 7: 12 }, 'le watermark doit vraiment atterrir sur le disque')
    assert.ok(entry.lastWake)
  })
})

test('pollPrOnce : quand l’audit et l’audit adversarial sont tous activés, les deux explications sont présentes (l’ancienne implémentation à else if n’en gardait qu’une)', async () => {
  await withPrState(async () => {
    const mod = await prModule('both-audits')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ audit: true, adversarialAudit: true, auditMode: 'inline' })
    mod.__test.writeState({ watchers: { [entry.id]: entry } })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, title: 'T7', headRef: 'feat/x', comments: [prComment(11, 'alice')] }]),
      wake,
    })
    assert.equal(wake.calls.length, 1)
    const text = wake.calls[0].text
    const auditLines = text.split('\n').filter((line) => line.startsWith('Contrôles demandés :'))
    // égalité stricte : mesuré le 2026-11-13, quand les deux sont activés, le message ne contenait que « audit adversarial » —
    // c’était alors `if (adversarialAudit) ... else if (audit) ...` ; l’audit adversarial avalait l’audit.
    assert.deepEqual(auditLines, [
      'Contrôles demandés : audit et audit contradictoire dans cette session.',
    ], 'les deux contrôles doivent être mentionnés, dans l’ordre « audit d’abord, puis adversarial »')
  })
})

test('pollPrOnce : échec du réveil, pas d’avancée du watermark', async () => {
  await withPrState(async () => {
    const mod = await prModule('failed')
    const rows = [{ number: 7, comments: [prComment(11, 'alice')] }]

    // session occupée : ce cycle ne doit de toute façon pas consommer ; le watermark ne bouge pas et pas de backoff non plus (retry immédiat au suivant)
    const busyEntry = prEntry()
    await mod.__test.pollPrOnce({}, busyEntry, 300_000, null, { ...prDeps(rows), wake: fakeWake({ ok: false, busy: true, reason: 'Session occupée' }) })
    assert.deepEqual(busyEntry.seenComments, {})
    assert.equal(busyEntry.consecutiveFailures || 0, 0, 'session occupée n’est pas un échec ; pas de backoff')
    assert.match(String(busyEntry.lastDeferred), /Session occupée/)

    // vrai échec de livraison : backoff requis, mais l’avancée du watermark reste interdite
    const brokenEntry = prEntry()
    await mod.__test.pollPrOnce({}, brokenEntry, 300_000, null, { ...prDeps(rows), wake: fakeWake({ ok: false, reason: 'Aucun canal de livraison proposé par l’hôte' }) })
    assert.deepEqual(brokenEntry.seenComments, {})
    assert.equal(brokenEntry.consecutiveFailures, 1)
    assert.ok(brokenEntry.nextAt, 'un échec doit planifier la prochaine heure de backoff')
  })
})

test('pollPrOnce saute les PR non fork', async () => {
  await withPrState(async () => {
    const mod = await prModule('fork')
    const wake = fakeWake({ ok: true })
    const entry = prEntry()
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([
        { number: 8, headRepo: 'o/r', baseRepo: 'o/r', comments: [prComment(1, 'alice')] },
        { number: 9, headRepo: 'fork/r', baseRepo: 'o/r', comments: [prComment(2, 'alice')] },
      ]),
      wake,
    })
    const text = wake.calls[0].text
    assert.match(text, /#9/)
    assert.doesNotMatch(text, /#8/, 'une branche du même dépôt n’est pas une PR fork : on ne suit pas')
    assert.deepEqual(entry.seenComments, { 9: 2 })
  })
})

test('pollPrOnce : en mode observation seule, pas d’avancée du watermark', async () => {
  await withPrState(async () => {
    const mod = await prModule('observe')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ observe: true })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, comments: [prComment(11, 'alice')] }]),
      wake,
    })
    assert.equal(wake.calls.length, 0, 'observation seule : pas de vrai réveil')
    assert.deepEqual(entry.seenComments, {}, 'observation seule : pas d’avancée du watermark')
    assert.equal(entry.deferReason, 'observe')
    assert.match(String(entry.lastDeferred), /Observation seule/)
  })
})

test('pollPrOnce : au-delà de 10 commentaires, le message est tronqué et le watermark ne progresse que jusqu’au dernier réellement déplié', async () => {
  await withPrState(async () => {
    const mod = await prModule('truncate')
    const wake = fakeWake({ ok: true })
    const entry = prEntry()
    const comments = Array.from({ length: 12 }, (_, i) => prComment(i + 1, 'alice'))
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps([{ number: 7, comments }]), wake })
    const text = wake.calls[0].text
    assert.equal(text.split('Auteur du commentaire :').length - 1, 10, '10 commentaires au plus par message')
    assert.match(text, /2 commentaires supplémentaires/, 'le reste doit donner son nombre ; impossible de le perdre en silence')
    assert.deepEqual(entry.seenComments, { 7: 10 }, 'le watermark ne progresse que jusqu’au 10ᵉ déplié : les 11/12 non dépliés ne doivent pas être jugés lus')

    // deuxième cycle : les deux non dépliées au cycle précédent doivent être re-signalées — la garde PR n’a pas de pending de secours ; pousser le watermark trop loin, c’est le silence permanent.
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps([{ number: 7, comments }]), wake })
    assert.equal(wake.calls.length, 2, 'les commentaires non dépliés doivent être re-signalés au cycle suivant')
    assert.deepEqual(entry.seenComments, { 7: 12 }, 'ce n’est qu’au deuxième cycle, une fois 11/12 dépliés, que le watermark atteint 12')
  })
})

test('mergePollResult : le v1Migrated=false jetable doit pouvoir atterrir sur le disque', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  const merged = mergePollResult({ watermarkVersion: 2, v1Migrated: true }, { watermarkVersion: 2, v1Migrated: false })
  assert.equal(merged.v1Migrated, false)
})

test('mergePollResult : le tour de traitement obs n’est pas fait reculer par un vieux sondage', async () => {
  const { mergeLegacyPollResult: mergePollResult } = await import('./fixtures/legacy-merge.mjs')
  const merged = mergePollResult(
    { watermarkVersion: 2, round: 3, obs: { 'pr:7/comment': { cursor: 12, delivered: null, handled: { cursor: 12, round: 3, at: 'a' }, retries: 0, round: 3 } } },
    { watermarkVersion: 2, round: 2, obs: { 'pr:7/comment': { cursor: 10, delivered: { cursor: 10, round: 2, at: 'b' }, handled: null, retries: 1, round: 2 } } },
  )
  assert.equal(merged.obs['pr:7/comment'].handled.cursor, 12)
})

test('pollPrOnce v2 natif : commentaires 11/12 livrés en deux cycles, obs avance à chaque cycle', async () => {
  await withPrState(async () => {
    const mod = await prModule('truncate-v2')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ watermarkVersion: 2, round: 0, obs: {} })
    const comments = Array.from({ length: 12 }, (_, i) => prComment(i + 1, 'alice'))
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps([{ number: 7, comments }]), wake })
    // le cursor est une valeur composite p1:commentaire:review:sha (review / commit font aussi partie du watermark),
    // d’où l’assertion de **sémantique** : le canal commentaires ne progresse que jusqu’au 10ᵉ déplié.
    const { parsePrCursor } = await import('../lib/pr-watch.js')
    assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).commentId, 10)
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps([{ number: 7, comments }]), wake })
    assert.equal(wake.calls.length, 2)
    assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).commentId, 12)
    assert.equal(entry.round >= 2, true)
  })
})

test('pollPrOnce legacy seen=10 : 11 livré immédiatement, 12 au cycle suivant sans embarquer 11', async () => {
  await withPrState(async () => {
    const mod = await prModule('legacy-pr-seen')
    const wake = fakeWake({ ok: true })
    const original = prEntry({ seenComments: { 7: 10 } })
    mod.__test.writeState({ watchers: { [original.id]: original } })
    const entry = mod.__test.readState().watchers[original.id]
    assert.equal(entry.watermarkVersion, 2)
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, comments: Array.from({ length: 11 }, (_, i) => prComment(i + 1, 'alice')) }]), wake,
    })
    assert.equal(wake.calls.length, 1, 'l’alignement legacy ne doit pas avaler 11')
    assert.match(wake.calls[0].text, /body 11/)
    const { parsePrCursor } = await import('../lib/pr-watch.js')
    assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).commentId, 11)
    await mod.__test.pollPrOnce({}, entry, 300_000, null, {
      ...prDeps([{ number: 7, comments: Array.from({ length: 12 }, (_, i) => prComment(i + 1, 'alice')) }]), wake,
    })
    assert.equal(wake.calls.length, 2)
    assert.match(wake.calls[1].text, /body 12/)
    assert.doesNotMatch(wake.calls[1].text, /body 11/)
  })
})

test('pollPrOnce via Gitee : fetchImpl injecté, commentaires normalisés par id', async () => {
  await withPrState(async () => {
    const mod = await prModule('gitee')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ provider: 'gitee', id: 'pr:gitee:o/r#session-pr' })
    const fetchImpl = async (url) => ({
      ok: true,
      status: 200,
      text: async () => (String(url).includes('/comments')
        ? JSON.stringify([{ id: '31', user: { login: 'alice' }, body: 'Encore un problème ici', created_at: '2026-11-13T02:00:00Z' }])
        : JSON.stringify([{
          number: 5,
          title: 'Gitee PR',
          draft: false,
          head: { repo: { full_name: 'fork/r' }, user: { login: 'me' }, ref: 'b1' },
          base: { repo: { full_name: 'o/r' } },
        }])),
    })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { fetchImpl, selfLogin: 'me', wake })
    const text = wake.calls[0].text
    assert.match(text, /o\/r#5/)
    assert.match(text, /Auteur du commentaire : alice/)
    assert.deepEqual(entry.seenComments, { 5: 31 }, 'les id sous forme de chaîne doivent être convertis en nombres avant la comparaison du watermark')
  })
})

test('watch_pr_start stocke kind:pr et seenComments, et enregistre avec le préfixe pr:', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('start')
      const tools = []
      const ctx = {
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      }
      mod.apply(ctx)
      const start = tools.find((tool) => tool.name === 'watch_pr_start')
      assert.ok(start, 'watch_pr_start n’est pas enregistré')
      const out = JSON.parse(await start.execute({ repo: 'o/r', format: 'json' }))
      assert.equal(out.ok, true)
      assert.equal(out.id, 'pr:o/r#session-pr')
      assert.equal(out.kind, 'pr')
      assert.deepEqual(out.seenComments, {})
      const state = mod.__test.readState()
      assert.equal(state.watchers['pr:o/r#session-pr'].kind, 'pr')
      assert.deepEqual(state.watchers['pr:o/r#session-pr'].seenComments, {})
      assert.equal(state.watchers['pr:o/r#session-pr'].auditMode, 'subagent')
      // finalisation : nettoyer le minuteur, ne pas laisser le processus de test pendouiller
      const stop = tools.find((tool) => tool.name === 'watch_pr_stop')
      await stop.execute({ repo: 'o/r', delete: true })
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_start refuse les valeurs invalides de auditMode', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('audit-mode')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const start = tools.find((tool) => tool.name === 'watch_pr_start')
      const out = await start.execute({ repo: 'o/r', auditMode: 'parallel' })
      assert.match(out, /auditMode/)
      assert.match(out, /inline/)
      assert.match(out, /subagent/)
      assert.equal(mod.__test.readState().watchers['pr:o/r#session-pr'], undefined, 'les paramètres invalides ne doivent pas atterrir dans l’état')
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// Tests complémentaires de la review de la Task 5 : Minor 3 (watch_pr_status sans test), Minor 6 (activeHours /
// sortie anticipée nextAt), Important 1c (troncature reformulée en vraie forme Gitee), journalisation wakeTimes,
// normalisation d’URL de watch_pr_stop
// ─────────────────────────────────────────────────────────────────────────────

/** Fabrique une plage active « la minute suivante » : maintenant est forcément hors fenêtre, et la traversée de minuit tient aussi. */
function nextMinuteWindow() {
  const now = new Date()
  const start = (now.getHours() * 60 + now.getMinutes() + 1) % 1440
  const fmt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
  return fmt(start) + '-' + fmt((start + 1) % 1440)
}

test('pollPrOnce : au-delà de 10 commentaires sur une seule PR, le message est tronqué mais le watermark avance jusqu’au dernier (forme Gitee)', async () => {
  // le `comments(last:10)` de GitHub donne 10 au maximum d’un coup ; il ne produit pas la forme tronquée à 12 ;
  // ce chemin ne peut être déclenché que par Gitee (per_page=100 récupère tout) : on utilise le provider Gitee.
  await withPrState(async () => {
    const mod = await prModule('truncate-gitee')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ provider: 'gitee', id: 'pr:gitee:o/r#session-pr' })
    // le vrai Gitee ajoute `direction=desc` : id décroissants, le plus récent en **première position**.
    // ici il faut absolument décroissant — un mock croissant avait autrefois fait « passer » ce bug :
    // prendre le dernier donnait l’id le plus ancien ; le watermark n’avançait que d’un cran et le même lot de commentaires était re-signalé à chaque cycle.
    const comments = Array.from({ length: 12 }, (_, i) => ({
      id: String(12 - i),
      user: { login: 'alice' },
      body: 'body ' + (12 - i),
      created_at: '2026-11-13T00:00:0' + (i % 10) + 'Z',
    }))
    const fetchImpl = async (url) => ({
      ok: true,
      status: 200,
      text: async () => (String(url).includes('/comments')
        ? JSON.stringify(comments)
        : JSON.stringify([{
          number: 7,
          title: 'Gitee PR',
          draft: false,
          head: { repo: { full_name: 'fork/r' }, user: { login: 'me' }, ref: 'b1' },
          base: { repo: { full_name: 'o/r' } },
        }])),
    })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { fetchImpl, selfLogin: 'me', wake })
    const text = wake.calls[0].text
    assert.equal(text.split('Auteur du commentaire :').length - 1, 10, '10 commentaires au plus par message')
    assert.match(text, /2 commentaires supplémentaires/, 'le reste doit donner son nombre ; impossible de le perdre en silence')
    assert.deepEqual(entry.seenComments, { 7: 10 }, 'entrée décroissante : d’abord trier par id croissant, puis ne pousser que jusqu’au 10ᵉ déplié')
  })
})

test('pollPrOnce hors plage active sort en avance : pas de requête, pas de réveil, pas d’avancée du watermark', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-active-hours')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ activeHours: nextMinuteWindow() })
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }])
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(deps.calls.length, 0, 'hors plage active : aucune requête gh')
    assert.equal(wake.calls.length, 0, 'hors plage active : pas de réveil')
    assert.deepEqual(entry.seenComments, {}, 'hors plage active : pas d’avancée du watermark')
    assert.equal(entry.deferReason, 'active-hours')
    assert.match(String(entry.lastDeferred), /En dehors de la plage active/)
    // au passage, noter la prochaine heure de fenêtre : enterActiveHoursDefer doit écrire nextAt, sinon le tick réessaie immédiatement
    assert.ok(entry.nextAt, 'la prochaine doit être planifiée')
  })
})

test('pollPrOnce : timeout gh sur la liste = attente d’environ 30 s puis retry, pas de backoff de 30 minutes (PR #65 review Medium)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-gh-timeout')
    const entry = prEntry()
    mod.__test.writeState({ watchers: { [entry.id]: entry } })
    // forme réelle au timeout de `run()` : `resolve({ code: 'timeout', stdout, stderr })`
    const ghRun = async () => ({ code: 'timeout', stdout: '', stderr: '' })
    const before = Date.now()
    // `pollPrOnce` ne modifie que l’entry en mémoire ; l’écriture disque revient à l’appelant (tick / runManualPoll) —
    // l’assertion doit donc regarder cet objet lui-même ; un readState ensuite renvoie les anciennes valeurs du cycle précédent.
    const target = mod.__test.readState().watchers[entry.id]
    await mod.__test.pollPrOnce({ get: () => undefined }, target, 300_000, null, { ghRun, selfLogin: 'me' })
    const after = target
    // clé : un timeout ne doit pas compter comme « problème de dépôt ». Auparavant, classifyGhError le classait en network,
    // avec permanentBackoffMs / backoff exponentiel, jusqu’à 30 minutes — exactement ce que les utilisateurs plaignaient : « le réseau tremble et plus rien ne s’appelle pendant longtemps ».
    assert.equal(Number(after.consecutiveFailures) || 0, 0, 'un timeout n’est pas un échec ; les niveaux de backoff ne doivent pas s’additionner')
    assert.equal(after.deferReason, 'timeout', 'la raison de report doit distinguer le timeout des vraies erreurs')
    assert.match(String(after.lastError), /dépassé le délai/, 'le texte d’erreur doit parler en langage humain : ' + after.lastError)
    const waitMs = Date.parse(after.nextAt) - before
    assert.ok(waitMs > 0 && waitMs <= 40_000, 'environ 30 s d’attente, pas 30 minutes : ' + waitMs)
  })
})

test('pollPrOnce en période de backoff : pas de requête, pas de réveil, pas d’avancée du watermark', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-backoff')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ nextAt: new Date(Date.now() + 60_000).toISOString() })
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }])
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(deps.calls.length, 0, 'en backoff : l’API n’est pas touchée')
    assert.equal(wake.calls.length, 0, 'en backoff : pas de réveil')
    assert.deepEqual(entry.seenComments, {}, 'en backoff : pas d’avancée du watermark')
    assert.equal(entry.consecutiveFailures || 0, 0, 'le backoff n’est pas un nouvel échec ; il ne doit pas s’additionner')
  })
})

test('pollPrOnce : un réveil réussi journalise un wakeTimes (le « used » du panneau n’est alors pas 0)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-waketimes')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ wakeTimes: [] })
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }])
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(wake.calls.length, 1)
    assert.equal(entry.wakeTimes.length, 1, 'un réveil réussi journalise une fois')
    assert.ok(Number.isFinite(entry.wakeTimes[0]), 'ce qui est journalisé, c’est un horodatage')
  })
})

test('pollPrOnce : busy / échec de livraison / observation seule ne journalisent pas wakeTimes', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-waketimes-no')
    const rows = [{ number: 7, comments: [prComment(1, 'alice')] }]
    for (const [tag, over, result] of [
      ['busy', {}, { ok: false, reason: 'Session occupée' }],
      ['deliver', {}, { ok: false, reason: 'Aucun canal de livraison proposé par l’hôte' }],
      ['observe', { observe: true }, { ok: true }],
    ]) {
      const entry = prEntry({ id: 'pr:o/r#' + tag, wakeTimes: [], ...over })
      const wake = fakeWake(result)
      await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps(rows), wake })
      assert.deepEqual(entry.wakeTimes, [], tag + ' ne doit pas compter comme réveil')
    }
  })
})

test('watch_pr_status ne rapporte que les gardes PR, avec watermark et interrupteurs d’audit', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-status')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      // écrire directement l’état : une garde PR + une garde issue ; status ne doit rapporter que la première
      const state = mod.__test.readState()
      state.watchers = {
        'pr:o/r#session-pr': prEntry({ seenComments: { 7: 12, 9: 3 }, audit: true, auditMode: 'inline', wakeTimes: [Date.now()] }),
        'o/r#session-pr': { id: 'o/r#session-pr', repo: 'o/r', sessionId: 'session-pr', enabled: true, seen: [] },
      }
      mod.__test.writeState(state)
      const status = tools.find((tool) => tool.name === 'watch_pr_status')
      assert.ok(status, 'watch_pr_status n’est pas enregistré')
      const view = JSON.parse(await status.execute({ format: 'json' }))
      assert.equal(view.schemaVersion, 1)
      assert.equal(view.session.id, 'session-pr')
      assert.equal(view.session.used, 1, '1 fois dans wakeTimes')
      assert.equal(view.watchers.length, 1, 'la garde issue ne doit pas apparaître')
      const w = view.watchers[0]
      assert.equal(w.id, 'pr:o/r#session-pr')
      assert.equal(w.kind, 'pr')
      assert.equal(w.tracked, 2, 'suit 2 PR')
      assert.deepEqual(w.seenComments, { 7: 12, 9: 3 })
      assert.equal(w.audit, true)
      assert.equal(w.auditMode, 'inline')
      assert.equal(w.intervalSec, 300)
      // mode texte : une ligne par garde
      const text = await status.execute({})
      assert.match(text, /o\/r → session-pr \| toutes les 300 s \| PR suivies : 2/)
      assert.match(text, /audit=inline/)
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_status renvoie une vue vide quand il n’y a pas de garde PR', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-status-empty')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const status = tools.find((tool) => tool.name === 'watch_pr_status')
      const view = JSON.parse(await status.execute({ format: 'json' }))
      assert.deepEqual(view.watchers, [])
      assert.equal(view.session.used, 0)
      assert.equal(await status.execute({}), '(Aucune veille de PR)')
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_stop peut arrêter par URL gitee.com la veille créée par start', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-stop-url')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      // la veille créée par start via URL a pour id pr:gitee:o/r#... ; stop doit aussi pouvoir la trouver par URL
      const state = mod.__test.readState()
      state.watchers = { 'pr:gitee:o/r#session-pr': prEntry({ id: 'pr:gitee:o/r#session-pr', provider: 'gitee' }) }
      mod.__test.writeState(state)
      const stop = tools.find((tool) => tool.name === 'watch_pr_stop')
      assert.ok(stop, 'watch_pr_stop n’est pas enregistré')
      // attention, le protocole est obligatoire : sans protocole, parseRepoSpec prend `gitee.com` pour owner (comportement existant),
      // ce n’est pas ce que ce cas doit couvrir.
      const out = JSON.parse(await stop.execute({ repo: 'https://gitee.com/o/r', delete: true, format: 'json' }))
      assert.equal(out.ok, true, 'la veille créée par URL doit pouvoir être arrêtée')
      assert.equal(mod.__test.readState().watchers['pr:gitee:o/r#session-pr'], undefined)
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('pollPrOnce : commentaires en désordre, le watermark prend le plus grand id (indépendant de l’ordre de réponse de l’API)', async () => {
  // GitHub croissant, Gitee décroissant, pagination assemblée potentiellement en désordre global — aucun des trois ne doit faire reculer le watermark
  await withPrState(async () => {
    const mod = await prModule('out-of-order')
    const wake = fakeWake({ ok: true })
    const entry = prEntry()
    const comments = [prComment(5, 'alice'), prComment(9, 'bob'), prComment(2, 'carol')]
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...prDeps([{ number: 7, comments }]), wake })
    assert.deepEqual(entry.seenComments, { 7: 9 }, 'prendre le plus grand id, pas l’id du dernier')
    assert.equal(wake.calls.length, 1)
  })
})

test('pollPrOnce ne parvenant pas à obtenir le compte courant : sortie en avance, pas de PR récupérée, pas de réveil, pas d’avancée du watermark', async () => {
  // quand self est vide, le filtre author de Gitee est sauté (toutes les PR open du dépôt reviennent),
  // et le jugement « non-soi » est toujours vrai quand me='' — cela enverrait la session commenter les PR d’inconnus.
  await withPrState(async () => {
    const mod = await prModule('no-self')
    const wake = fakeWake({ ok: true })
    const entry = prEntry()
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }], { selfLogin: '' })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(deps.calls.length, 0, 'ne pas se reconnaître : aucune requête ne doit partir')
    assert.equal(wake.calls.length, 0, 'pas de réveil')
    assert.deepEqual(entry.seenComments, {}, 'pas d’avancée du watermark')
    assert.match(String(entry.lastError), /Compte courant indisponible/)
    assert.ok(entry.consecutiveFailures > 0, 'compter comme un échec, avec backoff')
  })
})

test('pollPrOnce : limite horaire par veille atteinte, seul defer est journalisé ; le watermark ne bouge jamais', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-cap-watcher')
    const wake = fakeWake({ ok: true })
    // 6 fois toutes dans la dernière heure → limite par défaut 6 atteinte
    const recent = Array.from({ length: 6 }, (_, i) => Date.now() - i * 1000)
    const entry = prEntry({ wakeTimes: recent })
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }])
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(wake.calls.length, 0, 'limite atteinte : pas de réveil')
    assert.deepEqual(entry.seenComments, {}, 'accumuler ne doit pas vouloir dire jeter')
    assert.equal(entry.deferReason, 'cap-watcher')
    assert.match(String(entry.lastDeferred), /Limite de 6 réveil\(s\) par heure/)
    assert.match(String(entry.lastDeferred), /Éléments en attente : 1/)
  })
})

test('pollPrOnce : limite au niveau de la session atteinte, seul defer est journalisé ; le watermark ne bouge jamais', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-cap-session')
    const wake = fakeWake({ ok: true })
    // une autre veille de la même session a déjà consommé 12 fois (sessionMaxWakes=12 par défaut) — le budget session se cumule entre les gardes
    const state = mod.__test.readState()
    state.watchers = {
      'pr:other/r#session-pr': prEntry({
        id: 'pr:other/r#session-pr',
        repo: 'other/r',
        wakeTimes: Array.from({ length: 12 }, (_, i) => Date.now() - i * 1000),
      }),
    }
    mod.__test.writeState(state)
    const entry = prEntry()
    const deps = prDeps([{ number: 7, comments: [prComment(1, 'alice')] }])
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps, wake })
    assert.equal(wake.calls.length, 0, 'budget de session épuisé : pas de réveil')
    assert.deepEqual(entry.seenComments, {}, 'le watermark ne bouge pas')
    assert.equal(entry.deferReason, 'cap-session')
    assert.match(String(entry.lastDeferred), /limite de 12/)
  })
})

// watch_pr_ack : pousser manuellement le watermark de commentaires d’une PR jusqu’à un id donné (« j’ai lu celle-ci, ne m’appelle plus »)
test('watch_pr_ack : un commentId explicite pousse directement le watermark, sans appeler l’API', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-explicit')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const state = mod.__test.readState()
      state.watchers = { 'pr:o/r#session-pr': prEntry({ seenComments: { 7: 3, 9: 5 } }) }
      mod.__test.writeState(state)
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      assert.ok(ack, 'watch_pr_ack n’est pas enregistré')
      const out = JSON.parse(await ack.execute({ repo: 'o/r', pr: 7, commentId: 12, format: 'json' }))
      assert.equal(out.ok, true)
      assert.equal(out.pr, 7)
      assert.equal(out.before, 3)
      assert.equal(out.seenCommentId, 12)
      assert.equal(out.moved, true)
      const after = mod.__test.readState().watchers['pr:o/r#session-pr']
      assert.deepEqual(after.seenComments, { 7: 12, 9: 5 }, 'seul le watermark de la PR indiquée bouge')
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_ack : un id plus ancien ne fait pas reculer (advanceSeen ne recule pas)', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-backwards')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const state = mod.__test.readState()
      state.watchers = { 'pr:o/r#session-pr': prEntry({ seenComments: { 7: 12 } }) }
      mod.__test.writeState(state)
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      const out = JSON.parse(await ack.execute({ repo: 'o/r', pr: 7, commentId: 5, format: 'json' }))
      assert.equal(out.ok, true)
      assert.equal(out.before, 12)
      assert.equal(out.seenCommentId, 12, 'reste à 12, sans recul')
      assert.equal(out.moved, false)
      assert.deepEqual(mod.__test.readState().watchers['pr:o/r#session-pr'].seenComments, { 7: 12 })
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_ack : repo omis et une seule veille PR, correspondance automatique', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-autorepo')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const state = mod.__test.readState()
      state.watchers = {
        'pr:o/r#session-pr': prEntry({ seenComments: {} }),
        'o/r#session-pr': { id: 'o/r#session-pr', repo: 'o/r', sessionId: 'session-pr', enabled: true, seen: [] },
      }
      mod.__test.writeState(state)
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      const out = JSON.parse(await ack.execute({ pr: 41, commentId: 6844038761, format: 'json' }))
      assert.equal(out.ok, true)
      assert.equal(out.repo, 'o/r')
      assert.deepEqual(mod.__test.readState().watchers['pr:o/r#session-pr'].seenComments, { 41: 6844038761 })
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_ack : plusieurs gardes PR sans repo → demande de précision', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-ambiguous')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const state = mod.__test.readState()
      state.watchers = {
        'pr:o/r#session-pr': prEntry({ seenComments: {} }),
        'pr:o/r2#session-pr': prEntry({ id: 'pr:o/r2#session-pr', repo: 'o/r2', seenComments: {} }),
      }
      mod.__test.writeState(state)
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      const out = JSON.parse(await ack.execute({ pr: 1, commentId: 9, format: 'json' }))
      assert.equal(out.ok, false)
      assert.match(String(out.error), /repo/)
      assert.match(String(out.error), /o\/r/)
      assert.match(String(out.error), /o\/r2/)
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_ack : aucune garde PR → erreur', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-noagent')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      const out = JSON.parse(await ack.execute({ repo: 'o/r', pr: 1, commentId: 9, format: 'json' }))
      assert.equal(out.ok, false)
      assert.match(String(out.error), /veille de PR/)
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('watch_pr_ack : sans commentId et sans accès au plus récent → erreur au lieu de pousser à l’aveugle', async () => {
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  try {
    await withPrState(async () => {
      const mod = await prModule('pr-ack-nofetch')
      const tools = []
      mod.apply({
        tools: { register: (tool) => tools.push(tool) },
        webServer: { register: () => () => {} },
        agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
        get: () => null,
        effect: (fn) => fn(),
        inject: () => {},
      })
      const state = mod.__test.readState()
      state.watchers = { 'pr:o/r#session-pr': prEntry({ seenComments: { 7: 3 } }) }
      mod.__test.writeState(state)
      const ack = tools.find((tool) => tool.name === 'watch_pr_ack')
      // hors ligne, l’objet renvoyé par gh n’est pas un tableau → pas de dernier commentaire → une erreur est obligatoire ; le watermark ne doit pas être poussé à undefined
      const out = JSON.parse(await ack.execute({ repo: 'o/r', pr: 7, format: 'json' }))
      assert.equal(out.ok, false)
      assert.match(String(out.error), /dernier commentaire/)
      assert.deepEqual(mod.__test.readState().watchers['pr:o/r#session-pr'].seenComments, { 7: 3 }, 'en cas d’échec, le watermark ne bouge pas')
    })
  } finally {
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  }
})

test('pollPrOnce : chez Gitee, l’échec commentaires d’une seule PR ne saute que cette PR ; les autres sont réveillées normalement (A2)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-gitee-one-fail')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ provider: 'gitee' })
    const list = [
      { number: 7, title: 'Sept', state: 'open', head: { repo: { full_name: 'x/r' }, user: { login: 'me' }, ref: 'b7' }, base: { repo: { full_name: 'o/r' } } },
      { number: 8, title: 'Huit', state: 'open', head: { repo: { full_name: 'x/r' }, user: { login: 'me' }, ref: 'b8' }, base: { repo: { full_name: 'o/r' } } },
    ]
    const fetchImpl = async (url) => {
      if (/\/pulls\?/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify(list) }
      if (/\/pulls\/7\/comments/.test(url)) return { ok: false, status: 500, text: async () => 'boom' }
      if (/\/pulls\/8\/comments/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 200, user: { login: 'bob' }, body: 'Nouvel avis', created_at: '2026-01-01T00:00:00Z' }]) }
      return { ok: false, status: 404, text: async () => '' }
    }
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { fetchImpl, wake, selfLogin: 'me' })
    assert.equal(wake.calls.length, 1, 'le 500 de PR#7 ne doit pas traîner les nouveaux commentaires de PR#8')
    assert.match(wake.calls[0].text, /#8/, 'le message de réveil doit pointer vers PR#8')
    assert.deepEqual(entry.seenComments, { 8: 200 }, 'le watermark de PR#7 ne doit pas bouger ; PR#8 avance jusqu’à 200')
    assert.equal(entry.consecutiveFailures, 0, 'l’erreur d’une seule PR ne doit pas mettre tout le watcher en backoff')
  })
})

test('pollPrOnce : quand la liste Gitee remplit une page (troncature possible), le watermark n’est pas taillé (A4)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-gitee-truncated')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ provider: 'gitee', seenComments: { 7: 10, 200: 20 } })
    const list = []
    for (let i = 1; i <= 100; i += 1) {
      list.push({ number: i, title: 't' + i, state: 'open', head: { repo: { full_name: 'x/r' }, user: { login: 'me' }, ref: 'b' + i }, base: { repo: { full_name: 'o/r' } } })
    }
    const fetchImpl = async (url) => {
      if (/\/pulls\?/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify(list) }
      if (/\/pulls\/\d+\/comments/.test(url)) return { ok: true, status: 200, text: async () => '[]' }
      return { ok: false, status: 404, text: async () => '' }
    }
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { fetchImpl, wake, selfLogin: 'me' })
    assert.deepEqual(entry.seenComments, { 7: 10, 200: 20 }, 'quand la liste peut être tronquée, le watermark de PR#200 hors fenêtre doit être préservé (sinon, au retour en fenêtre, les anciens commentaires sont re-signalés)')
    assert.equal(wake.calls.length, 0, 'pas de nouveau commentaire')
  })
})

test('pollPrOnce : réponse GraphQL partielle (errors + nodes=[null]) — le watermark n’est pas taillé, la reprise ne re-signalera pas l’historique (#58)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-graphql-partial')
    const wake = fakeWake({ ok: true })
    // watermark existant : PR#7 a lu le commentaire 14 (forme de projection, sans ligne obs — état légal de la v2 ;
    // le migrateV1Watermark en tête de pollPrOnce le migrera en ligne obs legacy).
    const entry = prEntry({ seenComments: { 7: 14 } })
    // cycle 1 : charge exacte de l’issue #58 — errors non vides + nodes=[null] + hasNextPage=false.
    // cycle 2 : réponse complète, toujours le seul commentaire 14 (déjà lu).
    let round = 0
    const restCalls = []
    const ghRun = async (file, args) => {
      const joined = (args || []).join(' ')
      const rest = joined.match(/repos\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)\/comments/)
      if (rest) {
        // seul la première synchronisation (seenId=0) passe par le REST complet : s’il est appelé ici, c’est que le watermark a été taillé.
        restCalls.push(Number(rest[3]))
        return { code: 0, stderr: '', stdout: JSON.stringify([{ id: 14, user: { login: 'alice' }, body: 'ancien commentaire', created_at: '2026-11-13T00:00:00Z' }]) }
      }
      round += 1
      const payload = round === 1
        ? { errors: [{ message: 'Could not resolve to a PullRequest.' }], data: { search: { nodes: [null], pageInfo: { hasNextPage: false } } } }
        : { data: { search: { pageInfo: { hasNextPage: false }, nodes: [{
            number: 7, title: 'PR 7', isDraft: false, headRefName: 'b7',
            headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' },
            comments: { nodes: [{ databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' }] },
          }] } } }
      return { code: 0, stderr: '', stdout: JSON.stringify(payload) }
    }
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ghRun, wake, selfLogin: 'me' })
    // réponse partielle : la discipline « ce cycle ne taille pas le watermark » doit couvrir de la même façon les errors GraphQL (GitLab truncated l’a déjà).
    assert.equal(entry.seenComments[7], 14, 'en réponse GraphQL partielle, le watermark de PR#7 doit être préservé (sinon la reprise re-signalera les anciens commentaires avec seenId=0)')
    assert.ok((entry.events || []).some((event) => event.kind === 'defer'), 'un cycle en réponse partielle doit journaliser un événement defer (ce cycle ne taille pas le watermark)')
    assert.equal(wake.calls.length, 0, 'réponse partielle sans liste exploitable : pas de réveil')
    // cycle 2 : réponse complète, commentaire 14 déjà lu → pas de réveil, plus de passage par le REST complet de la première synchronisation.
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ghRun, wake, selfLogin: 'me' })
    assert.equal(wake.calls.length, 0, 'en reprise, les commentaires historiques ne doivent pas déclencher de réveil')
    assert.deepEqual(restCalls, [], 'watermark préservé → ne pas repasser par la pagination REST complète de la première synchronisation')
    assert.equal(entry.seenComments[7], 14, 'le watermark reste à 14')
  })
})

test('pollPrOnce : troncature de la fenêtre de commentaires (commentsTruncated) — ce cycle ne taille pas le watermark, événement defer (#35)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-comments-truncated')
    const wake = fakeWake({ ok: true })
    // watermark existant : PR#7 → 14, PR#8 → 20 (forme de projection ; le migrateV1Watermark en tête de pollPrOnce
    // le migrera en lignes obs legacy).
    const entry = prEntry({ seenComments: { 7: 14, 8: 20 } })
    // charge : la liste elle-même est complète (hasNextPage=false, pas d’errors), mais la fenêtre de commentaires de PR#7 est
    // tronquée par comments(last:100) (hasPreviousPage=true — il y a des commentaires plus anciens hors fenêtre),
    // et PR#8 n’est pas dans la liste (fusionnée/fermée).
    // avant #35 : listComplete ne regardait que hasNextPage → ce cycle était déclaré « complet » → la ligne de PR#8 était taillée →
    // au retour de PR#8 en fenêtre, tous les anciens commentaires étaient re-signalés avec seenId=0 (bug de la même famille que #58).
    const payload = { data: { search: { pageInfo: { hasNextPage: false }, nodes: [
      { number: 7, title: 'PR 7', isDraft: false, headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' },
        comments: { pageInfo: { hasPreviousPage: true }, nodes: [
          { databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' },
        ] },
      },
    ] } } }
    const ghRun = async () => ({ code: 0, stderr: '', stdout: JSON.stringify(payload) })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ghRun, wake, selfLogin: 'me' })
    assert.equal(entry.seenComments[8], 20, 'un cycle avec fenêtre de commentaires tronquée ne doit pas tailler le watermark de PR#8 hors fenêtre (#35)')
    assert.ok((entry.events || []).some((event) => event.kind === 'defer'), 'un cycle avec fenêtre tronquée doit journaliser un événement defer (ce cycle ne taille pas le watermark)')
    assert.equal(wake.calls.length, 0, 'la fenêtre ne contient que des commentaires lus : pas de réveil')

    // variante : fenêtre tronquée + hasNextPage=true au niveau de la liste → de même, pas de taille du watermark, defer journalisé (avant #35,
    // hasNextPage seul suffisait à déclencher ; ici on cloue l’invariance de la discipline dans la combinaison « signal de sous-liste + troncature de liste »).
    const entry2 = prEntry({ seenComments: { 7: 14, 8: 20 } })
    const payload2 = { data: { search: { pageInfo: { hasNextPage: true }, nodes: [
      { number: 7, title: 'PR 7', isDraft: false, headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' },
        comments: { pageInfo: { hasPreviousPage: true }, nodes: [
          { databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' },
        ] },
      },
    ] } } }
    await mod.__test.pollPrOnce({}, entry2, 300_000, null, {
      ghRun: async () => ({ code: 0, stderr: '', stdout: JSON.stringify(payload2) }),
      wake: fakeWake({ ok: true }), selfLogin: 'me',
    })
    assert.equal(entry2.seenComments[8], 20, 'hasNextPage + troncature de la fenêtre de commentaires : le watermark de PR#8 doit aussi être préservé')
    assert.ok((entry2.events || []).some((event) => event.kind === 'defer'), 'la troncature combinée doit aussi journaliser un événement defer')
  })
})

test('pollPrOnce : troncature de la fenêtre de revues (reviewsTruncated) — ce cycle ne taille pas le watermark, événement defer (#35)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-reviews-truncated')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ seenComments: { 7: 14, 8: 20 } })
    // charge : liste complète, fenêtre de commentaires complète, mais la fenêtre de revues de PR#7 est tronquée par reviews(last:5)
    //(hasPreviousPage=true — il y a des revues plus anciennes hors fenêtre). La revue dans la fenêtre est émise par soi-même
    //(filtre self) ; l’accent est mis sur « watermark préservé + defer », sans faire entrer de réveil.
    const payload = { data: { search: { pageInfo: { hasNextPage: false }, nodes: [
      { number: 7, title: 'PR 7', isDraft: false, headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' },
        comments: { pageInfo: { hasPreviousPage: false }, nodes: [
          { databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' },
        ] },
        reviews: { pageInfo: { hasPreviousPage: true }, nodes: [
          { databaseId: 21, state: 'APPROVED', submittedAt: '2026-11-13T00:00:00Z', author: { login: 'me' }, comments: { totalCount: 0 } },
        ] },
      },
    ] } } }
    const ghRun = async () => ({ code: 0, stderr: '', stdout: JSON.stringify(payload) })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ghRun, wake, selfLogin: 'me' })
    assert.equal(entry.seenComments[8], 20, 'un cycle avec fenêtre de revues tronquée ne doit pas tailler le watermark de PR#8 hors fenêtre (#35)')
    assert.ok((entry.events || []).some((event) => event.kind === 'defer'), 'un cycle avec fenêtre de revues tronquée doit journaliser un événement defer (ce cycle ne taille pas le watermark)')
    assert.equal(wake.calls.length, 0, 'une revue de soi-même ne déclenche pas de réveil')
  })
})

test('pollPrOnce : liste complète (fenêtres de sous-listes complètes) — le watermark est taillé comme avant (contre-exemple #35)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-complete-list')
    const wake = fakeWake({ ok: true })
    const entry = prEntry({ seenComments: { 7: 14, 8: 20 } })
    // charge : liste complète + fenêtres commentaires/revues complètes (hasPreviousPage=false).
    // contre-exemple : les signaux de troncature de #35 ne doivent pas malmener la « réponse complète » — la ligne de PR#8 hors fenêtre est taillée comme avant.
    const payload = { data: { search: { pageInfo: { hasNextPage: false }, nodes: [
      { number: 7, title: 'PR 7', isDraft: false, headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' },
        comments: { pageInfo: { hasPreviousPage: false }, nodes: [
          { databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' },
        ] },
        reviews: { pageInfo: { hasPreviousPage: false }, nodes: [] },
      },
    ] } } }
    const ghRun = async () => ({ code: 0, stderr: '', stdout: JSON.stringify(payload) })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { ghRun, wake, selfLogin: 'me' })
    assert.equal(entry.seenComments[8], undefined, 'la liste complète taille toujours le watermark de la PR hors fenêtre (comportement existant ; #35 ne doit pas le changer)')
    assert.equal(entry.seenComments[7], 14, 'le watermark de PR#7 dans la fenêtre est préservé')
    assert.ok(!(entry.events || []).some((event) => event.kind === 'defer'), 'la liste complète ne doit pas journaliser d’événement defer')
    assert.equal(wake.calls.length, 0, 'pas de nouveau commentaire : pas de réveil')
  })
})

test('watch_pr_status : ne renvoie que les gardes PR de cette session, sans débusquer celles des autres sessions (B8)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-status-session')
    const tools = []
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { currentInitiator: () => ({ id: 'session-a' }), get: () => null },
      get: () => null,
      effect: (fn) => fn(),
      inject: () => {},
    })
    const state = mod.__test.readState()
    state.watchers = {
      'pr:o/r#session-a': prEntry({ id: 'pr:o/r#session-a', sessionId: 'session-a', seenComments: { 7: 3 } }),
      'pr:o/r#session-b': prEntry({ id: 'pr:o/r#session-b', sessionId: 'session-b', repo: 'other/private', goal: 'Objectif privé de B', seenComments: { 8: 5 } }),
    }
    mod.__test.writeState(state)
    const status = tools.find((tool) => tool.name === 'watch_pr_status')
    const out = JSON.parse(await status.execute({ format: 'json' }))
    assert.equal(out.schemaVersion, 1)
    const ids = out.watchers.map((w) => w.id)
    assert.deepEqual(ids, ['pr:o/r#session-a'], 'les gardes PR des autres sessions ne doivent pas apparaître')
    assert.equal(out.session.id, 'session-a')
    assert.ok(!JSON.stringify(out).includes('Objectif privé de B'), 'le goal d’une autre session ne doit pas fuiter')
  })
})

test('watch_ack : quand il n’y a que des gardes PR, il dit clairement « c’est une garde PR » et ne va pas modifier le watermark issue (B9)', async () => {
  await withPrState(async () => {
    const mod = await prModule('ack-pr-only')
    const tools = []
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { currentInitiator: () => ({ id: 'session-pr' }), get: () => null },
      get: () => null,
      effect: (fn) => fn(),
      inject: () => {},
    })
    const state = mod.__test.readState()
    state.watchers = { 'pr:o/r#session-pr': prEntry({ seenComments: { 7: 3 } }) }
    mod.__test.writeState(state)
    const ack = tools.find((tool) => tool.name === 'watch_ack')
    const out = JSON.parse(await ack.execute({ repo: 'o/r', numbers: 7, format: 'json' }))
    assert.equal(out.ok, false, 'quand il n’y a que des gardes PR, watch_ack doit refuser')
    assert.match(String(out.error), /suit les PR/, 'l’erreur doit dire clairement qu’il s’agit d’une garde PR, pas « aucune veille »')
    assert.deepEqual(mod.__test.readState().watchers['pr:o/r#session-pr'].seenComments, { 7: 3 }, 'le watermark de commentaires PR ne doit pas être écrit dans le watermark issue')
  })
})

function issueAckEntry(over = {}) {
  return {
    id: 'o/r#session-a',
    repo: 'o/r',
    provider: 'github',
    sessionId: 'session-a',
    enabled: true,
    ackLabel: 'A:done',
    seen: {},
    cursor: null,
    lastAcked: null,
    ...over,
  }
}

async function callIssueAck(tag, { sessionId = 'session-a', watchers, args = {} }) {
  let result
  await withPrState(async () => {
    const mod = await prModule(tag)
    const tools = []
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { currentInitiator: () => sessionId ? ({ id: sessionId }) : null, get: () => null },
      get: () => null,
      effect: (fn) => fn(),
      inject: () => {},
    })
    const state = mod.__test.readState()
    state.watchers = watchers
    mod.__test.writeState(state)
    const before = mod.__test.readState()
    const ack = tools.find((tool) => tool.name === 'watch_ack')
    const out = JSON.parse(await ack.execute({ number: 54, format: 'json', ...args }))
    result = { out, before, after: mod.__test.readState() }
  })
  return result
}

test('issue #54 : deux sessions du même repo — seul le ackLabel et le watermark de currentInitiator=A sont renvoyés et avancés', async () => {
  const a = issueAckEntry({
    seen: { 54: '2026-01-01T00:00:00.000Z' },
    cursor: '2026-01-01T00:00:00.000Z',
    lastAcked: { numbers: ['1'], label: 'A:done', at: '2026-01-01T00:00:00.000Z' },
  })
  // B est placé exprès en première position : l’ancienne implémentation qui faisait find par repo le sélectionnait à tort.
  const b = issueAckEntry({
    id: 'o/r#session-b', sessionId: 'session-b', ackLabel: 'B:done',
    seen: { 54: '2026-02-01T00:00:00.000Z' },
    cursor: '2026-02-01T00:00:00.000Z',
    lastAcked: { numbers: ['2'], label: 'B:done', at: '2026-02-01T00:00:00.000Z' },
  })
  const { out, before, after } = await callIssueAck('issue-54-session-isolation', {
    watchers: { [b.id]: b, [a.id]: a },
    args: { repo: 'o/r' },
  })
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.equal(out.label, 'A:done', 'l’étiquette renvoyée doit venir de A, pas de B du même repo')
  const afterA = after.watchers[a.id]
  assert.ok(afterA.obs['issue:54'].handled, 'l’obs de A doit journaliser le post-cursor de cet ack')
  assert.equal(afterA.obs['issue:54'].handled.at, out.at)
  assert.equal(afterA.cursor, '2026-01-01T00:00:00.000Z', 'l’ack n’écrit que sa propre ligne ; il ne soulève pas le cursor partagé par tout le repo')
  assert.deepEqual(afterA.lastAcked, { numbers: ['54'], label: 'A:done', at: out.at })
  assert.deepEqual(after.watchers[b.id], before.watchers[b.id], 'tous les champs de B (seen/cursor/lastAcked etc.) doivent rester tels quels')
})

test('issue #54 : sans session vivante, refus explicite, pas de repli sur la première veille', async () => {
  const b = issueAckEntry({ id: 'o/r#session-b', sessionId: 'session-b', ackLabel: 'B:done' })
  const { out, before, after } = await callIssueAck('issue-54-no-session', {
    sessionId: null,
    watchers: { [b.id]: b },
  })
  assert.equal(out.ok, false)
  assert.match(String(out.error), /session active/)
  assert.match(String(out.error), /watch_ack/)
  assert.deepEqual(after, before, 'au refus, l’état d’aucune session ne doit changer')
})

test('issue #54 : repo omis et plusieurs gardes issue actives dans cette session — le repo doit être précisé', async () => {
  const other = issueAckEntry({ id: 'o/other#session-b', repo: 'o/other', sessionId: 'session-b', ackLabel: 'B:done' })
  const one = issueAckEntry({ id: 'o/one#session-a', repo: 'o/one' })
  const two = issueAckEntry({ id: 'o/two#session-a', repo: 'o/two' })
  const { out, before, after } = await callIssueAck('issue-54-ambiguous', {
    watchers: { [other.id]: other, [one.id]: one, [two.id]: two },
  })
  assert.equal(out.ok, false)
  assert.match(String(out.error), /repo/)
  assert.match(String(out.error), /o\/one/)
  assert.match(String(out.error), /o\/two/)
  assert.doesNotMatch(String(out.error), /o\/other/, 'la liste d’ambiguïté ne liste que les veilles de cette session')
  assert.deepEqual(after, before, 'en cas d’ambiguïté, la première ne doit pas être avancée en silence')
})

test('issue #54 : les gardes PR d’une autre session ne déclenchent pas le message PR-only de cette session', async () => {
  const otherPr = prEntry({ id: 'pr:o/r#session-b', sessionId: 'session-b', seenComments: { 54: 3 } })
  const { out, before, after } = await callIssueAck('issue-54-other-pr', {
    watchers: { [otherPr.id]: otherPr },
    args: { repo: 'o/r' },
  })
  assert.equal(out.ok, false)
  assert.match(String(out.error), /Cette session/)
  assert.match(String(out.error), /autre session/)
  assert.doesNotMatch(String(out.error), /suit les PR/, 'une autre session ayant des gardes PR ne rend pas cette session PR-only')
  assert.deepEqual(after, before)
})

test('issue #54 : repo explicite avec des gardes uniquement dans une autre session — erreur explicite et l’état ne bouge pas', async () => {
  const b = issueAckEntry({ id: 'o/r#session-b', sessionId: 'session-b', ackLabel: 'B:done' })
  const { out, before, after } = await callIssueAck('issue-54-other-repo', {
    watchers: { [b.id]: b },
    args: { repo: 'o/r' },
  })
  assert.equal(out.ok, false)
  assert.match(String(out.error), /Cette session/)
  assert.match(String(out.error), /autre session/)
  assert.deepEqual(after, before, 'ni étiquetage de B ni avancée de son watermark ne doivent être faits')
})

test('issue #54 : suppression de la veille pendant l’await distant — renvoie clairement l’échec « watermark local non avancé »', async () => {
  await withPrState(async () => {
    const mod = await prModule('issue-54-ack-delete-race')
    const tools = []
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { currentInitiator: () => ({ id: 'session-a' }), get: () => null },
      get: () => null,
      effect: (fn) => fn(),
      inject: () => {},
    })
    const original = issueAckEntry({
      seen: { 54: '2026-01-01T00:00:00.000Z' },
      cursor: '2026-01-01T00:00:00.000Z',
    })
    mod.__test.writeState({ watchers: { [original.id]: original } })
    const ack = tools.find((tool) => tool.name === 'watch_ack')
    const stop = tools.find((tool) => tool.name === 'watch_stop')

    // execute cède au premier await gh ; la suppression passe par le vrai outil watch_stop et écrit une tombstone officielle.
    const pending = ack.execute({ repo: 'o/r', number: 54, format: 'json' })
    const stopped = JSON.parse(await stop.execute({ repo: 'o/r', delete: true, format: 'json' }))
    assert.equal(stopped.ok, true)
    assert.equal(stopped.deleted, true)
    const out = JSON.parse(await pending)

    assert.equal(out.ok, false, 'quand la veille locale est supprimée, un ack non soldé ne doit pas être rapporté comme ok:true')
    assert.match(String(out.error), /Le marquage distant a pu réussir/)
    assert.match(String(out.error), /Le curseur local n’a pas avancé/)
    assert.match(String(out.error), /supprimée ou remplacée/)
    const after = mod.__test.readState()
    assert.deepEqual(after.watchers, {}, 'la suppression concurrente ne doit pas être ressuscitée par le solde de l’ack')
    assert.equal(typeof after.deleted[original.id], 'string', 'la tombstone officielle doit être préservée')
  })
})

test('issue #54 : après suppression et reconstruction d’une veille de même ID, l’ancien ack ne doit pas écrire dans la nouvelle génération', async () => {
  await withPrState(async () => {
    const mod = await prModule('issue-54-ack-recreated')
    const tools = []
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { currentInitiator: () => ({ id: 'session-a' }), get: () => null },
      get: () => null, effect: (fn) => fn(), inject: () => {},
    })
    const original = issueAckEntry({
      createdAt: '2026-01-01T00:00:00.000Z',
      seen: { 54: '2026-01-01T00:00:00.000Z' },
      cursor: '2026-01-01T00:00:00.000Z',
    })
    mod.__test.writeState({ watchers: { [original.id]: original } })
    const pending = tools.find((tool) => tool.name === 'watch_ack').execute({ repo: 'o/r', number: 54, format: 'json' })
    JSON.parse(await tools.find((tool) => tool.name === 'watch_stop').execute({ repo: 'o/r', delete: true, format: 'json' }))
    await tools.find((tool) => tool.name === 'watch_start').execute({ repo: 'o/r' })
    const out = JSON.parse(await pending)
    assert.equal(out.ok, false)
    assert.match(String(out.error), /supprimée ou remplacée/)
    const current = mod.__test.readState().watchers[original.id]
    assert.equal(current.lastAcked, undefined)
    assert.equal(current.obs['issue:54'], undefined)
  })
})

test('pollPrOnce : la première synchronisation récupère les commentaires en REST complet, ensuite c’est les comments embarqués dans la liste (A3)', async () => {
  await withPrState(async () => {
    const mod = await prModule('pr-a3-rest')
    const wake = fakeWake({ ok: true })
    const rows = [{ number: 7, comments: [{ id: 100, author: 'me' }, { id: 101, author: 'alice' }] }]
    const deps = prDeps(rows, { selfLogin: 'me', wake })
    const entry = prEntry({ seenComments: {} })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, deps)
    const firstRest = deps.calls.filter((c) => (c.args || []).join(' ').includes('issues/7/comments'))
    assert.equal(firstRest.length, 1, 'la première synchronisation (seenId=0) doit tout récupérer via la pagination REST, sinon les commentaires plus anciens sont manquants pour toujours')
    assert.deepEqual(entry.seenComments, { 7: 101 })
    assert.equal(wake.calls.length, 1)

    // deuxième cycle : watermark déjà établi ; on utilise les comments embarqués dans la liste, plus de REST
    deps.calls.length = 0
    await mod.__test.pollPrOnce({}, entry, 300_000, null, deps)
    const secondRest = deps.calls.filter((c) => (c.args || []).join(' ').includes('issues/7/comments'))
    assert.equal(secondRest.length, 0, 'un cycle incrémental ne doit plus taper le REST')
    assert.equal(wake.calls.length, 1, 'pas de nouveau commentaire : pas de réveil en double')
  })
})

test('pollPrOnce : le réveil mis en file au cycle précédent part d’abord ; ce cycle ne re-livre pas selon l’ancien watermark (A1)', async () => {
  await withPrState(async () => {
    // WAKE_WINDOW_MS est lu au chargement du module : une nouvelle instance avec query donne une fenêtre de fusion de 20 ms
    const previousWindow = process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
    process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '20'
    const mod = await prModule('flush-before-read')
    if (previousWindow === undefined) delete process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
    else process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = previousWindow
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    // la session est d’abord occupée puis libre : pendant l’occupation le réveil part en file ; une fois libre (début du cycle suivant), flush l’envoie et le watermark avance
    let busy = true
    const followed = []
    const ctx = {
      get: (name) => name === 'agents' ? {
        get: () => ({
          status: busy ? 'busy' : 'idle',
          followup: async (text) => { followed.push(text) },
        }),
      } : undefined,
    }

    const rows = [{
      number: 7,
      title: 'PR 7',
      isDraft: false,
      headRefName: 'b7',
      headRepository: { nameWithOwner: 'me/r' },
      baseRepository: { nameWithOwner: 'o/r' },
      comments: [{ id: 14, author: { login: 'someone' }, createdAt: '2026-11-13T00:00:00Z', body: 'avis de revue' }],
    }]
    const ghRun = async (file, args) => {
      const joined = (args || []).join(' ')
      // la première synchronisation (seenId=0) passe par le REST complet : un tableau est obligatoire, sinon c’est jugé « la liste de commentaires n’est pas un tableau »
      if (joined.includes('/issues/7/comments')) {
        return { code: 0, stderr: '', stdout: JSON.stringify([{ id: 14, user: { login: 'someone' }, body: 'avis de revue', created_at: '2026-11-13T00:00:00Z' }]) }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: rows } } }) }
    }

    const entry = prEntry()
    mod.__test.writeState({ watchers: { [entry.id]: entry } })

    // premier cycle : session occupée → mise en file, le watermark ne bouge pas
    await mod.__test.pollPrOnce(ctx, mod.__test.readState().watchers[entry.id], 300000, null, { ghRun, selfLogin: 'me' })
    await sleep(150)
    const afterFirst = mod.__test.readState().watchers[entry.id]
    assert.equal(mod.__test.wakeQueueCount('session-pr'), 1, 'pendant l’occupation, le réveil doit partir en file')
    assert.equal(afterFirst.seenComments[7], undefined, 'pendant l’occupation, le watermark ne doit pas avancer')
    assert.equal(afterFirst.deferReason, 'busy', 'pendant l’occupation, busy est journalisé')

    // deuxième cycle : session libre → le début de cycle vide l’ancienne file → envoi → le callback fait avancer le watermark → aucun nouveau commentaire ce cycle
    busy = false
    await mod.__test.pollPrOnce(ctx, mod.__test.readState().watchers[entry.id], 300000, null, { ghRun, selfLogin: 'me' })
    await sleep(150)
    const afterSecond = mod.__test.readState().watchers[entry.id]
    assert.equal(followed.length, 1, 'le même commentaire ne doit être livré qu’une seule fois ; livré ' + followed.length + ' fois en réalité')
    assert.equal(afterSecond.seenComments[7], 14, 'le watermark doit avancer jusqu’à 14')
    mod.__test.clearWakeQueues()
  })
})

test('pollPrOnce : la tâche principale est inactive mais une sous-tâche tourne — pas de réveil (seul defer est journalisé, le watermark ne bouge pas)', async () => {
  await withPrState(async () => {
    const mod = await prModule('subagent-gate')
    const followed = []
    // l’agent principal se déclare idle lui-même (son status ne regarde pas les sous-tâches), mais sessionQuery contient encore deux enfants en cours.
    const ctx = {
      get: (name) => {
        if (name === 'agents') {
          return { get: () => ({ status: 'idle', followup: async (text) => { followed.push(text) } }) }
        }
        if (name === 'sessionQuery') {
          return {
            observeSession: async () => ({
              projections: { values: { subagentCatalog: [{ id: 'child-1' }, { id: 'child-2' }] } },
            }),
          }
        }
        if (name === 'sessions') {
          return { get: (id) => (id === 'child-1' || id === 'child-2' ? { id } : undefined) }
        }
        return undefined
      },
    }

    const rows = [{
      number: 7,
      title: 'PR 7',
      isDraft: false,
      headRefName: 'b7',
      headRepository: { nameWithOwner: 'me/r' },
      baseRepository: { nameWithOwner: 'o/r' },
      comments: [{ id: 14, author: { login: 'someone' }, createdAt: '2026-11-13T00:00:00Z', body: 'avis de revue' }],
    }]
    const ghRun = async (file, args) => {
      const joined = (args || []).join(' ')
      if (joined.includes('/issues/7/comments')) {
        return { code: 0, stderr: '', stdout: JSON.stringify([{ id: 14, user: { login: 'someone' }, body: 'avis de revue', created_at: '2026-11-13T00:00:00Z' }]) }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: rows } } }) }
    }

    const entry = prEntry()
    mod.__test.writeState({ watchers: { [entry.id]: entry } })
    // piloter directement cet objet entry : l’écriture disque se fait dans le finally du tick ; le test asserte sur la copie en mémoire.
    await mod.__test.pollPrOnce(ctx, entry, 300000, null, { ghRun, selfLogin: 'me' })

    assert.equal(followed.length, 0, 'tant qu’une sous-tâche tourne, la tâche principale ne doit pas être réveillée')
    assert.equal(entry.seenComments[7], undefined, 'pas de réveil = pas d’avancée du watermark (sinon les commentaires seraient traités comme déjà pris en charge)')
    assert.equal(entry.deferReason, 'busy', 'busy journalisé ; une fois la sous-tâche terminée, ce cycle réessaie naturellement')
    assert.match(String(entry.lastDeferred), /Sous-tâches en cours : 2/, 'il doit être écrit clairement pourquoi c’est reporté')
  })
})


test('pollPrOnce : un petit-enfant running bloque aussi le réveil (preuve de revue 1)', async () => {
  await withPrState(async () => {
    const mod = await prModule('grandchild')
    const followed = []
    // le catalog réel n’a que des enfants directs par niveau : root → child-1 → grandchild-1.
    // seul grandchild-1 est live — observeSession(root) seul le manquerait.
    const catalogs = {
      'session-pr': [{ id: 'child-1', mode: 'subagent' }],
      'child-1': [{ id: 'grandchild-1', mode: 'subagent' }],
    }
    const ctx = {
      get: (name) => {
        if (name === 'agents') {
          return { get: () => ({ status: 'idle', followup: async (text) => { followed.push(text) } }) }
        }
        if (name === 'sessionQuery') {
          return {
            observeSession: async (id) => ({
              projections: { values: { subagentCatalog: catalogs[id] || [] } },
            }),
          }
        }
        if (name === 'sessions') return { get: (id) => (id === 'grandchild-1' ? { id } : undefined) }
        return undefined
      },
    }
    const rows = [{
      number: 7,
      title: 'PR 7',
      isDraft: false,
      headRefName: 'b7',
      headRepository: { nameWithOwner: 'me/r' },
      baseRepository: { nameWithOwner: 'o/r' },
      comments: [{ id: 14, author: { login: 'someone' }, createdAt: '2026-11-13T00:00:00Z', body: 'avis de revue' }],
    }]
    const ghRun = async (file, args) => {
      const joined = (args || []).join(' ')
      if (joined.includes('/issues/7/comments')) {
        return { code: 0, stderr: '', stdout: JSON.stringify([{ id: 14, user: { login: 'someone' }, body: 'avis de revue', created_at: '2026-11-13T00:00:00Z' }]) }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: rows } } }) }
    }

    const entry = prEntry()
    mod.__test.writeState({ watchers: { [entry.id]: entry } })
    await mod.__test.pollPrOnce(ctx, entry, 300000, null, { ghRun, selfLogin: 'me' })

    assert.equal(followed.length, 0, 'tant que le petit-enfant tourne, il ne faut pas non plus s’interposer (ne regarder que les enfants directs le manquerait)')
    assert.equal(entry.seenComments[7], undefined, 'pas de réveil = pas d’avancée du watermark')
    assert.equal(entry.deferReason, 'busy', 'le refus du petit-enfant doit aussi journaliser busy')
    assert.match(String(entry.lastDeferred), /Sous-tâches en cours : 1/, 'il faut compter jusqu’au petit-enfant')
  })
})

test('pollPrOnce : le réveil déjà mis en file ne doit pas partir tant que la sous-tâche tourne (preuve de revue 2)', async () => {
  const previousWindow = process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
  process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '20'
  try {
    await withPrState(async () => {
      const mod = await prModule('flush-gate')
      const deps = prDeps([{
        number: 7,
        title: 'PR 7',
        isDraft: false,
        headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' },
        baseRepository: { nameWithOwner: 'o/r' },
        comments: [{ id: 14, author: { login: 'someone' }, createdAt: '2026-11-13T00:00:00Z', body: 'avis de revue' }],
      }], { selfLogin: 'me' })

      const followed = []
      let running = false
      let agentStatus = 'running'
      const ctx = {
        get: (name) => {
          if (name === 'agents') {
            // le premier cycle « session occupée » met le message en file ; ensuite la session se libère, mais la sous-tâche tourne.
            return { get: () => ({ status: agentStatus, followup: async (text) => { followed.push(text) } }) }
          }
          if (name === 'sessionQuery') {
            return {
              observeSession: async () => ({
                projections: { values: { subagentCatalog: running ? [{ id: 'child-1', mode: 'subagent' }] : [] } },
              }),
            }
          }
          if (name === 'sessions') return { get: (id) => (running && id === 'child-1' ? { id } : undefined) }
          return undefined
        },
      }

      const entry = prEntry()
      mod.__test.writeState({ watchers: { [entry.id]: entry } })
      // premier cycle : session occupée → un élément s’accumule dans la file (fenêtre de fusion 20 ms ; il faut attendre le timer)
      await mod.__test.pollPrOnce(ctx, entry, 300000, null, deps)
      await new Promise((resolve) => setTimeout(resolve, 80))
      assert.equal(mod.__test.wakeQueueCount(entry.sessionId), 1, 'le premier cycle doit mettre en file')

      // cycle suivant : la session est libre, mais la sous-tâche **tourne toujours** — le flush déjà mis en file ne doit pas envoyer le message
      agentStatus = 'idle'
      running = true
      await mod.__test.pollPrOnce(ctx, entry, 300000, null, deps)
      await new Promise((resolve) => setTimeout(resolve, 80))
      assert.equal(followed.length, 0, 'tant que la sous-tâche tourne, le réveil en file ne doit pas partir non plus')
      assert.equal(entry.seenComments[7], undefined, 'pas d’envoi = pas d’avancée du watermark')
      assert.equal(mod.__test.wakeQueueCount(entry.sessionId), 1, 'la file doit être conservée ; l’envoi attendra la fin de la sous-tâche')

      // une fois la sous-tâche terminée : ce message en file peut enfin partir
      running = false
      await mod.__test.pollPrOnce(ctx, entry, 300000, null, deps)
      await new Promise((resolve) => setTimeout(resolve, 80))
      assert.equal(followed.length, 1, 'une fois la sous-tâche terminée, celui qui était en file doit être livré')
    })
  } finally {
    if (previousWindow === undefined) delete process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
    else process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = previousWindow
  }
})

test('pollPrOnce : inactive au moment du contrôle, l’enfant démarre avant l’envoi → busy journalisé, pas de backoff (preuve de revue 3)', async () => {
  const previousWindow = process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
  process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '20'
  try {
    await withPrState(async () => {
      const mod = await prModule('merge-window')
      const deps = prDeps([{
        number: 7,
        title: 'PR 7',
        isDraft: false,
        headRefName: 'b7',
        headRepository: { nameWithOwner: 'me/r' },
        baseRepository: { nameWithOwner: 'o/r' },
        comments: [{ id: 14, author: { login: 'someone' }, createdAt: '2026-11-13T00:00:00Z', body: 'avis de revue' }],
      }], { selfLogin: 'me' })

      const followed = []
      // au 1ᵉʳ contrôle (la barrière de sous-tâches de pollPrOnce) : inactive ; au 2ᵉ (callback de la fenêtre de fusion) : l’enfant a démarré.
      let probes = 0
      const runningNow = () => probes > 1
      const ctx = {
        get: (name) => {
          if (name === 'agents') {
            return { get: () => ({ status: 'idle', followup: async (text) => { followed.push(text) } }) }
          }
          if (name === 'sessionQuery') {
            return {
              observeSession: async () => {
                probes += 1
                return { projections: { values: { subagentCatalog: runningNow() ? [{ id: 'child-1', mode: 'subagent' }] : [] } } }
              },
            }
          }
          if (name === 'sessions') return { get: (id) => (runningNow() && id === 'child-1' ? { id } : undefined) }
          return undefined
        },
      }

      const entry = prEntry()
      mod.__test.writeState({ watchers: { [entry.id]: entry } })
      // au contrôle : inactive (mise en file) ; dans les 20 ms de la fenêtre de fusion, l’enfant démarre
      await mod.__test.pollPrOnce(ctx, entry, 300000, null, deps)
      await new Promise((resolve) => setTimeout(resolve, 80))

      assert.equal(followed.length, 0, 'l’enfant démarré dans la fenêtre de fusion bloque aussi l’envoi')
      assert.equal(entry.seenComments[7], undefined, 'pas d’envoi = pas d’avancée du watermark')
      // le refus de la sous-tâche passe par « occupé » : le message part en file pour le cycle suivant, au lieu d’être traité comme un échec de livraison avec backoff
      assert.equal(mod.__test.wakeQueueCount(entry.sessionId), 1, 'il faut mettre en file, pas perdre')
      assert.equal(Number(entry.consecutiveFailures) || 0, 0, 'une sous-tâche qui tourne n’est pas un échec ; pas de backoff')
    })
  } finally {
    if (previousWindow === undefined) delete process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS
    else process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = previousWindow
  }
})

// ── liste de confiance des bots (d’après la bot list officielle 002-authorization)──────────────
// Texte officiel : « A Source can list bots such as dependabot[bot] whose messages may become
// inferred candidates.» — « quels bots écouter » est une liste explicite, pas « on ne regarde aucun bot ».
// nous n’avions d’abord que skipBots en couperet : activé, il sautait aussi les PR de mise à jour sécurité de dependabot ;
// désactivé, tout le bruit des bots entrait. Pas de terme moyen.
test('filterReason : les bots de la liste de confiance ne sont pas affectés par skipBots ; les autres, comme avant', () => {
  const dep = { number: 1, user: { login: 'dependabot[bot]', type: 'Bot' }, state: 'open', labels: [] }
  const other = { number: 2, user: { login: 'random-bot[bot]', type: 'Bot' }, state: 'open', labels: [] }

  // sans liste de confiance → exactement l’ancien comportement (couperet)
  assert.equal(filterReason(dep, { ...DEFAULT_FILTERS, trustedBots: [] }), 'robot')
  assert.equal(filterReason(dep, { ...DEFAULT_FILTERS }), 'robot', 'la valeur par défaut doit égaler l’ancien comportement')

  // hit dans la liste de confiance → laisser passer
  assert.equal(filterReason(dep, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'] }), null)
  // pas de hit dans la liste → toujours sauter (ne pas tout ouvrir aux bots parce qu’une liste existe)
  assert.equal(filterReason(other, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'] }), 'robot')

  // tolérance : préfixe @, casse
  assert.equal(filterReason(dep, { ...DEFAULT_FILTERS, trustedBots: ['@dependabot[bot]'] }), null, 'avec le préfixe @, il doit aussi être reconnu')
  assert.equal(filterReason(dep, { ...DEFAULT_FILTERS, trustedBots: ['Dependabot[bot]'] }), null, 'insensible à la casse')

  // les auteurs humains ne sont pas affectés par ceci
  const human = { number: 3, user: { login: 'alice', type: 'User' }, state: 'open', labels: [] }
  assert.equal(filterReason(human, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'] }), null)
})

test('filterReason : la liste de confiance ne contourne pas les autres filtres (ce n’est pas un passe-partout)', () => {
  const depDraft = { number: 1, draft: true, user: { login: 'dependabot[bot]', type: 'Bot' }, state: 'open', labels: [] }
  // le filtre brouillon reste actif : la liste de confiance ne débloque que la clause « bot »
  assert.equal(filterReason(depDraft, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'] }), 'PR en brouillon')

  const depClosed = { number: 1, user: { login: 'dependabot[bot]', type: 'Bot' }, state: 'closed', labels: [] }
  assert.equal(filterReason(depClosed, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'] }), 'élément fermé')

  const depIgnored = { number: 1, user: { login: 'dependabot[bot]', type: 'Bot' }, state: 'open', labels: [{ name: 'wontfix' }] }
  assert.equal(filterReason(depIgnored, { ...DEFAULT_FILTERS, trustedBots: ['dependabot[bot]'], ignoreLabels: ['wontfix'] }), 'étiquette exclue : wontfix')
})

// normalizeFilters **jette les champs inconnus** — une option de config nouvellement ajoutée et non enregistrée ici,
// sera avalée en silence même si l’utilisateur la remplit (déjà vécu ici : champ ajouté à DEFAULT_FILTERS mais absent de normalize).
test('normalizeFilters : trustedBots doit être préservé et débarrassé du préfixe @', () => {
  assert.deepEqual(normalizeFilters({ trustedBots: ['@dependabot[bot]', 'renovate[bot]'] }).trustedBots,
    ['dependabot[bot]', 'renovate[bot]'])
  assert.deepEqual(normalizeFilters({}).trustedBots, [], 'quand rien n’est rempli, tableau vide (= l’ancien comportement couperet)')
  assert.deepEqual(normalizeFilters({ trustedBots: 'not-an-array' }).trustedBots, [], 'une entrée de forme bizarre ne doit pas faire exploser')
})

// ── rampe de protection des regex (mesure du groupe A en double aveugle : l’ancien critère contourné par une couche de parenthèses, l’hôte gelé 90 secondes)──────────
// l’ancien critère était une regex dans une regex : /\([^)]*[+*][^)]*\)[+*]/, et [^)]* ne peut pas franchir la parenthèse fermante —
// ainsi `((a+))+b` et `(?:(a+))+b` échappaient entièrement au contrôle ; mesuré, la regex native tournait 90 secondes,
// pendant que la boucle d’événements de l’hôte se déclenchait 0 fois (toutes les sessions à l’arrêt ensemble).
// et l’ancien critère taillait d’un même geste les écritures sûres comme `(feat|fix)+` — erreur dans les deux sens.
test('isUnsafePattern : une couche de parenthèses de plus ne contourne pas la rampe ; les alternances sûres doivent passer', () => {
  // dangereux : tout doit être refusé (nombre de couches de parenthèses illimité)
  const dangerous = [
    ['(a+)+b', 'nested-quantifier'],
    ['(a*)*', 'nested-quantifier'],
    ['((a+))+b', 'nested-quantifier'],
    ['(?:(a+))+b', 'nested-quantifier'],
    ['(((a+)))+b', 'nested-quantifier'],
    ['(a|a)+b', 'duplicate-branch-repeat'],
    ['(a|)+b', 'empty-branch-repeat'],
  ]
  for (const [pat, reason] of dangerous) {
    const got = isUnsafePattern(pat)
    assert.ok(got, 'doit être refusé mais a été laissé passer : ' + pat)
    assert.equal(got.reason, reason, 'mauvaise raison de refus : ' + pat)
  }
  // l’alternance à risque dans une couche imbriquée explose aussi une fois quantifiée : dans `((a|a))+b`, le groupe externe n’écrit pas | lui-même,
  // le risque est dans la couche interne — dès qu’elle est quantifiée, le refus est obligatoire (l’étiquette de raison peut être l’une ou l’autre ; l’essentiel est que le comportement soit cohérent).
  for (const pat of ['((a|a))+b', '(((a|a)))+b']) {
    const got = isUnsafePattern(pat)
    assert.ok(got, 'l’alternance à risque imbriquée doit être refusée : ' + pat)
  }
  // sûr : ces regex natives finissent en 1 ms ; elles ne doivent pas être touchées à tort (l’ancien critère refusait tout ce qui contenait |)
  for (const pat of ['^repo:acme/', '(a|b)?c', '(hotfix|urgent)', '(p1|p2)+', '(feat|fix)+', '(feat|fix):\\s*(add|remove)']) {
    assert.equal(isUnsafePattern(pat), null, 'écriture sûre touchée à tort : ' + pat)
  }
})

// H3 (mesure du groupe A en double aveugle) : une règle sans match écrit devenait une regex vide → correspond à tout,
// et comme targetSessionId est non vide, elle n’entre pas dans la boîte de réception ; l’utilisateur voit « tout va bien ».
test('resolveTarget : une règle pattern sans match écrit doit être sautée, elle ne doit pas devenir une correspondance totale', () => {
  for (const bad of [undefined, null, 0, '', '   ']) {
    const r = resolveTarget({
      subject: 'channel:slack msg-999', candidates: ['A'],
      rules: [{ kind: 'pattern', match: bad, sessionId: 'A' }],
    })
    assert.equal(r.targetSessionId, null, 'le match manquant ne doit router vers aucune session : ' + String(bad))
    assert.equal(r.reason, 'unrouted')
    assert.ok(Array.isArray(r.skipped) && r.skipped[0].reason === 'missing-match',
      'la raison « motif de correspondance manquant » doit être laissée : ' + JSON.stringify(r.skipped))
  }
})

// H4 : une règle refusée par la rampe doit être explicable, sinon l’utilisateur va modifier une règle qui était correcte.
test('resolveTarget : une règle refusée par la rampe doit laisser une raison', () => {
  const r = resolveTarget({
    subject: 'x', candidates: ['S1'],
    rules: [{ kind: 'pattern', match: '((a+))+b', sessionId: 'S1' }],
  })
  assert.equal(r.reason, 'unrouted')
  assert.equal(r.skipped[0].reason, 'nested-quantifier', 'il doit être dit quelle forme a été refusée')
})

// ── troncature au-delà de la boîte de réception (mesure du groupe A en double aveugle : direction inversée, 50 nouveaux événements éjectés d’un bloc par un snapshot périmé)──
// l’appel de mergeUnrouted est mergeUnrouted(disk, state) : le disque d’abord, le snapshot de l’appelant ensuite.
// c’écrivait `out.slice(out.length - MAX)` — on conservait le **segment final** de l’assemblage,
// si bien qu’au-delà de la longueur totale, ce qui était conservé, c’était « le snapshot potentiellement périmé de l’appelant » ; le bloc plus récent sur le disque était jeté.
// cela contredit directement « les événements sans règle correspondante ne sont pas silencieusement jetés », et cela se produit en vrai :
// cliquer « ajouter une veille » dans le panneau met en attente precheckRepo (vrai gh api, jusqu’à 10 s),
// et les événements entrant dans la boîte de réception pendant ces secondes disparaissent tous.
test('mergeUnrouted : au-delà de la limite, jeter le plus ancien par le temps ; ne pas éjecter d’un bloc les événements plus récents sur le disque', async () => {
  const { mergeUnrouted } = await import('../lib/index.js').then((m) => m.__test)
  const mk = (tag, n, base) => Array.from({ length: n }, (_, i) => ({
    at: new Date(Date.parse(base) + i * 1000).toISOString(),
    subject: tag + i, reason: 'unrouted', seenCount: 1,
  }))
  // disque : 50 « plus récents » ; snapshot de l’appelant : 50 « plus anciens »
  const disk = mk('NEW', 50, '2026-01-01T05:00:00Z')
  const stale = mk('OLD', 50, '2026-01-01T00:00:00Z')
  const merged = mergeUnrouted(disk, stale)
  assert.equal(merged.length, 50, 'ne doit pas dépasser la limite')
  const newKept = merged.filter((r) => r.subject.startsWith('NEW')).length
  const oldKept = merged.filter((r) => r.subject.startsWith('OLD')).length
  assert.equal(newKept, 50, 'les 50 plus récents sur le disque doivent tous être conservés ; conservés en réalité ' + newKept)
  assert.equal(oldKept, 0, 'un snapshot périmé ne doit pas éjecter les plus récents ; conservés en réalité ' + oldKept)
  // l’inverse aussi doit être juste : disque ancien, snapshot récent — c’est le snapshot qu’il faut garder (c’est lui le plus récent)
  const merged2 = mergeUnrouted(stale, disk)
  assert.equal(merged2.filter((r) => r.subject.startsWith('NEW')).length, 50, 'indépendant de la direction : toujours garder les plus récents')
})

// ── verrous résiduels de crash (mesure du groupe A en double aveugle : un writeState bloquait 35,6 s, boucle d’événements entièrement gelée)──
// un processus tué / OOM / coupure de courant laisse un fichier de verrou. L’ancienne implémentation faisait d’abord 600 retries à vide (~36 s)
// avant de juger dans la boucle « au-delà de 60 s, recyclable » — or un verrou trop âgé devrait être repris au premier coup d’œil.
// pendant ce temps, le battement de 10 ms aurait dû se déclencher 3560 fois, 0 fois en réalité : tout l’hôte, toutes les sessions à l’arrêt ensemble.
test('verrou d’écriture d’état : un verrou résiduel trop âgé doit être recyclé immédiatement, pas de demi-minutes à vide', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, utimesSync, mkdirSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('lock-stale-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?lock-stale=' + Date.now())
  // fabriquer un verrou résiduel d’il y a 5 minutes
  const lockPath = join(dir, 'watchers.json.lock')
  writeFileSync(lockPath, 'stale-owner')
  const old = new Date(Date.now() - 5 * 60 * 1000)
  utimesSync(lockPath, old, old)
  const t0 = Date.now()
  mod.__test.writeState({ watchers: {} })
  const ms = Date.now() - t0
  assert.ok(ms < 3000, 'un verrou trop âgé doit être recyclé à la seconde ; temps réel ' + ms + 'ms (l’ancienne version ~35 s)')
  // une fois l’écriture terminée, le verrou doit avoir été libéré ; pas de résidu
  assert.equal(existsSync(lockPath), false, 'le verrou que l’on tient doit être nettoyé dans le finally')
})

// ── tolérance aux filters modifiés à la main (M3 du groupe A en double aveugle)──────────────────────────────
// `watchers.json` est un fichier que **les humains modifient à la main** (le commentaire de lib/index.js le dit lui-même).
// `normalizeFilters` ne lève pour aucune entrée, mais **le chemin de lecture disque ne passe pas par lui** —
// si quelqu’un écrit `labels: "p1"` au lieu de `labels: ["p1"]`, tout le cycle de sondage lève une TypeError,
// le panneau affiche « anomalie : (arr || []).map is not a function » ; l’utilisateur ne devine pas que c’est lui qui a mal modifié.
test('filterReason : des filters modifiés à la main en forme bizarre ne doivent pas lever ; les chaînes se décomposent par virgules', () => {
  const item = { number: 1, user: { login: 'alice', type: 'User' }, state: 'open', labels: [] }
  const run = (extra) => {
    try { return { ok: true, value: filterReason(item, { ...DEFAULT_FILTERS, ...extra }) } }
    catch (e) { return { ok: false, error: String(e && e.message) } }
  }
  // la chaîne doit être traitée comme « un label » ou « plusieurs labels séparés par des virgules » ; pas d’exception
  const s1 = run({ labels: 'p1' })
  assert.ok(s1.ok, 'labels en chaîne ne doit pas lever : ' + s1.error)
  assert.equal(s1.value, 'étiquettes attendues : p1', 'la chaîne doit être correctement interprétée comme liste de confiance')
  const s2 = run({ ignoreLabels: 'wontfix' })
  assert.ok(s2.ok, 'ignoreLabels en chaîne ne doit pas lever : ' + s2.error)
  const s3 = run({ allowAuthors: '@alice' })
  assert.ok(s3.ok, 'allowAuthors en chaîne ne doit pas lever : ' + s3.error)
  // le comportement tableau doit rester exactement le même
  assert.equal(run({ labels: ['p1'] }).value, 'étiquettes attendues : p1')
  // vide / forme bizarre : traité comme non configuré, sans lever
  for (const v of [null, undefined, 123, {}, []]) {
    const r = run({ labels: v, ignoreLabels: v, allowAuthors: v })
    assert.ok(r.ok, 'une valeur de forme bizarre ne doit pas lever : ' + String(v) + ' → ' + r.error)
    assert.equal(r.value, null, 'traité comme non configuré : ' + String(v))
  }
})

// ── le fichier d’état ne doit pas être pollué par des erreurs internes (M5 / M4 du groupe A en double aveugle)──────────────────
test('writeState : writeError ne doit pas être sérialisé dans le fichier d’état', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('we-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?we=' + Date.now())
  // injecter un writeError « échec précédent », puis écrire normalement
  mod.__test.writeState({ watchers: {}, writeError: { at: '2026-01-01T00:00:00Z', message: 'boom' } })
  const disk = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  assert.equal(Object.hasOwn(disk, 'writeError'), false,
    'writeError n’est que l’« échec précédent » en mémoire ; il ne doit pas être persisté — sinon il reste collé dans le fichier d’état pour toujours')
  // réécrire une fois ne doit pas le faire réapparaître non plus
  mod.__test.writeState({ watchers: {} })
  const disk2 = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  assert.equal(Object.hasOwn(disk2, 'writeError'), false)
})

// ── scénario de verrou vivant : la clé fraîche d’un autre reste occupée (découvert en auto-contrôle le 2026-12-04)────────────────
// les retries étaient d’abord un budget pur de comptage « 600 fois × 50 ms max ≈ 30 s ». En verrou vivant, le verrou est à un autre et n’est pas expiré ;
// attendre la fin des temps ne pourrait pas réussir — et la mesure montre qu’une seule écriture bloque 35,6 s,
// pendant que toute la boucle d’événements de l’hôte est entièrement gelée.
//
// budget total ramené à 3 s : largement suffisant pour la concurrence normale (millisecondes) ; si vraiment on ne l’obtient pas, échec rapide,
// et le catch de writeState journalise le dépassement du délai de verrouillage dans writeError, pour que le niveau supérieur le voie.
test('verrou d’écriture d’état : en verrou vivant (live-lock), échec rapide et rapport honnête ; pas de demi-minute de gel', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('lock-live-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?lock-live=' + Date.now())
  // écrire d’abord une fois normalement (créer le fichier d’état)
  mod.__test.writeState({ watchers: {} })
  // fabriquer un verrou « à un autre, frais » : mtime maintenant, il ne sera pas recyclé comme expiré
  writeFileSync(join(dir, 'watchers.json.lock'), 'someone-else')
  const t0 = Date.now()
  const merged = mod.__test.writeState({ watchers: { b: { repo: 'c/d' } } })
  const ms = Date.now() - t0
  // échec rapide obligatoire (budget 3 s, avec de la marge pour les machines lentes)
  assert.ok(ms < 8000, 'le verrou vivant doit échouer rapidement ; temps réel ' + ms + 'ms (l’ancienne version ~35600 ms)')
  // l’échec doit être visible : writeError doit être dans la valeur de retour ; pas de fausse réussite
  assert.ok(merged && merged.writeError, 'le timeout du verrou doit être journalisé dans writeError, sinon le niveau supérieur croit que l’écriture a réussi')
  assert.ok(String(merged.writeError.message).includes('verrou d’écriture dépassé'),
    'le message d’erreur doit dire clairement qu’il s’agit d’un timeout de verrou : ' + String(merged.writeError.message))
})

// ── point de percée du groupe C : `?` n’était pas compté comme quantificateur ──────────────────────────────
// la couche de parenthèses supplémentaire a été réparée au tour précédent ; ce tour-ci, c’est « changer de forme de quantificateur » qui perce — **même mode d’échec** :
// le critère n’énumérait qu’une partie des formes.
//
// `(a|a?)+b` via le vrai hub_route : mesuré, 17775 ms de blocage et 0 battement de 10 ms pendant ce temps.
test('isUnsafePattern : ? doit compter comme quantificateur ; les cas comme (a|a?)+ ne doivent pas passer', () => {
  for (const pat of [
    '(a|a?)+b', '(?:a|a?)+b', '(a?|a)+b',
    '(a|aa)+b',   // une branche est le préfixe de l’autre : retour exponentiel aussi
  ]) {
    assert.ok(isUnsafePattern(pat), 'doit être refusé mais a été laissé passer : ' + pat)
  }
})

// ── {n} répétition bornée : mon jugement de 2.0.71 était faux ; 2.0.76 recalibré avec la bonne méthode de mesure ──────
//
// en 2.0.71, j’écrivais « {n} à nombre fixe = toujours sûr », avec comme preuve « (x+){4}y, 0 ms sur une entrée de 2000 caractères ».
// **cette preuve est fausse** — elle utilisait une entrée qui **correspond**. Le critère ReDoS, c’est l’entrée qui **ne correspond pas** :
// le retour doit épuiser toutes les façons de découper pour confirmer l’échec ; l’effet multiplicateur est tout entier sur ce chemin.
//
// mesures avec la bonne méthode (groupe central en double aveugle, 2026-12-04) :
//   (x+){2}y        27ms@200      sûr
//   (x+){3}y      1123ms@200      dangereux
//   (x+){4}y     49035ms@200      dangereux — c’est celui que j’avais mesuré à 0 ms
//   (\d+){2,6}z 81114ms@400      dangereux
//   ([a-z]+){4}! 51444ms@200      dangereux
//   (x+){0,30}b  87218ms@200      extrêmement dangereux
//   (ab+){3}         0ms@200      sûr (le a du groupe ancre le point de départ)
//   (\d+){2}z       27ms@200      sûr (borne supérieure 2)
test('isUnsafePattern : les répétitions bornées {n} — bloquer le dangereux, laisser passer le sûr, selon les mesures', () => {
  // doit être bloqué : tous mesurés avec des entrées qui ne correspondent pas
  for (const pat of [
    '(x+){3}y', '(x+){4}y', '(x+){0,30}b', '(a+){3}z',
    '(\\d+){4}z', '(\\d+){2,6}z', '([a-z]+){4}!',
  ]) {
    assert.ok(isUnsafePattern(pat), 'la forme dangereuse doit être bloquée : ' + pat)
  }
  // doit passer : mesuré 0–30 ms
  for (const pat of [
    '(x+){2}y', '(\\d+){2}z', '(ab+){3}', '(a+){1,2}b',
  ]) {
    assert.equal(isUnsafePattern(pat), null, 'la forme sûre a été touchée à tort : ' + pat)
  }
  // {n,} : borne supérieure infinie, refus obligatoire
  assert.ok(isUnsafePattern('(a+){2,}b'), '{n,} est une répétition non bornée ; refus obligatoire')
})

// ── calibration des formes de groupe : quantificateur nu vs ancré (toujours mesuré, pas deviné)──────────────
// la frontière : quand le contenu du groupe est **entièrement** un « atome + quantificateur » (commence par un quantificateur nu et finit par un quantificateur),
// chaque répétition extérieure doit réénumérer tous les points de découpe → retour de niveau exponentiel.
// dès qu’il reste d’autres caractères dans le groupe (le a de ab+, le trait d’union de [A-Z]+-\d+), il y a une ancre et l’échec est rapide.
test('isUnsafePattern : les groupes ancrés ne doivent pas être touchés à tort (mesurés tous à 0 ms)', () => {
  for (const pat of [
    '(?:#\\d+)+', '^(?:[A-Z]+-\\d+ )+', '(?:[^\\s]+ ){2,}', '(ab+){3}',
  ]) {
    assert.equal(isUnsafePattern(pat), null, 'écriture sûre ancrée touchée à tort : ' + pat)
  }
})

// ── les formes bizarres de filters.assignee / item.labels ne doivent pas interrompre le sondage ──────────────
// mesuré par le groupe C : assignee: 42 → TypeError: f.assignee.toLowerCase is not a function,
// le cycle de sondage entier s’interrompt ; item.labels renvoyé en chaîne par l’API explose pareil.
test('filterReason : les formes bizarres d’assignee et d’item.labels ne doivent pas lever non plus', () => {
  const base = { number: 1, user: { login: 'a', type: 'User' }, state: 'open', labels: [], assignees: [{ login: 'bob' }] }
  // assignee est un nombre
  assert.doesNotThrow(() => filterReason(base, { ...DEFAULT_FILTERS, onlyAssigned: true, assignee: 42 }))
  // item.labels est une chaîne
  assert.doesNotThrow(() => filterReason({ ...base, labels: 'p1' }, { ...DEFAULT_FILTERS }))
  // la sémantique normale n’est pas affectée
  assert.equal(filterReason(base, { ...DEFAULT_FILTERS, onlyAssigned: true, assignee: 'bob' }), null)
  assert.equal(filterReason(base, { ...DEFAULT_FILTERS, onlyAssigned: true, assignee: 'carol' }), 'non attribué à @carol')
})

// ── verrou résiduel de crash : le processus détenteur mort doit être recyclé immédiatement (lacune signalée par le groupe C en double aveugle)──────
// si l’on ne regarde que le mtime, le **scénario le plus courant** — « le processus vient de casser et redémarre » — est le plus lent :
// le mtime du verrou est l’instant du crash, donc forcément < 60 s ; il faut attendre 60 s pleines pour rien avant de recycler.
// mesuré : une seule écriture bloque 35624 ms.
//
// scripts/gate-lock.mjs de ce dépôt utilisait depuis longtemps le double critère « pid vivant + maxAge » ; le verrou d’état ne l’avait pas copié.
// les pid se réutilisent, donc il faut les deux critères (le commentaire de gate-lock documente un incident réel : pid réutilisé, 180 s d’attente inutile).
test('verrou d’écriture d’état : recyclage immédiat quand le processus détenteur est mort, pas besoin d’attendre 60 s pleines', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('lock-owner-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?lock-owner=' + Date.now())
  mod.__test.writeState({ watchers: {} })
  // fabriquer un « vient de casser » : le pid du token n’existe presque sûrement pas, mtime = maintenant (moins de 60 s)
  writeFileSync(join(dir, 'watchers.json.lock'), '999999:1700000000000:dead')
  const t0 = Date.now()
  const merged = mod.__test.writeState({ watchers: { x: { repo: 'a/b' } } })
  const ms = Date.now() - t0
  assert.ok(ms < 2000, 'le verrou d’un processus mort doit être recyclé à la milliseconde ; réel ' + ms + 'ms (l’ancienne version ~35600 ms)')
  assert.ok(merged && !merged.writeError, 'après le recyclage, l’écriture doit réussir')
})

// la direction opposée doit être tenue : un verrou détenu par un processus vivant ne doit pas être arraché (sinon les sections critiques se chevauchent).
test('verrou d’écriture d’état : un verrou détenu par un processus vivant ne doit pas être arraché', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('lock-alive-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?lock-alive=' + Date.now())
  mod.__test.writeState({ watchers: {} })
  // fabriquer un verrou « vivant et frais » avec le pid de ce processus
  writeFileSync(join(dir, 'watchers.json.lock'), process.pid + ':1:alive')
  const merged = mod.__test.writeState({ watchers: { y: { repo: 'c/d' } } })
  assert.ok(merged && merged.writeError, 'le verrou d’un processus vivant doit nous bloquer et rapporter honnêtement l’échec')
})

// ── troncature au-delà de la boîte de réception : le tri se fait par horodatage, pas par chaîne (Low du groupe C en double aveugle)────
// dans tout le dépôt, `at` vient de toISOString() : l’ordre lexicographique coïncide avec l’ordre chronologique ; en temps normal, aucun problème.
// mais l’heure avec décalage `2026-12-02T23:00:00-05:00` est plus **récente** que `2026-12-03T00:00:00Z`,
// et sa comparaison lexicographique est plus **petite** — un tri inversé jetterait la « plus récente » comme la plus ancienne.
test('pushUnrouted : au-delà de la limite, le plus ancien se juge par l’horodatage ; les décalages de fuseau ne font pas jeter la mauvaise entrée', async () => {
  const { pushUnrouted } = await import('../lib/watch.js')
  // A est lexicographiquement plus grand ('...03T01' > '...02T23'), mais **chronologiquement plus tôt** (UTC 20:00 < 23:00).
  // un tri par chaîne mettrait A en dernier → en tronquant à 1, on garderait le plus ancien A et on jetterait le plus récent B.
  const earlier = { at: '2026-12-03T01:00:00+05:00', subject: 'A', reason: 'unrouted' }
  const later = { at: '2026-12-02T23:00:00Z', subject: 'B', reason: 'unrouted' }
  assert.ok(Date.parse(later.at) > Date.parse(earlier.at), 'prémisse : B est chronologiquement plus tard')
  // limite à 1 : le plus récent B doit être conservé
  const kept = pushUnrouted(pushUnrouted([], earlier), later, 1)
  assert.equal(kept.length, 1)
  assert.equal(kept[0].subject, 'B', 'au-delà de la limite, il faut jeter le plus ancien A et garder B ; conservé en réalité : ' + kept[0].subject)
})

// ── trio de faux rapports (groupe central en double aveugle, tous percés en mesure le 2026-12-04)──────────────────
// point commun : **« il y a quelque chose sur le disque » pris pour « le mien est entré »**.
// avec une boîte de réception vide, le critère est justement correct — et la boîte vide est l’état le plus rare ; dès qu’il y a un historique, il commence à mentir.
test('pushUnroutedDedup : la branche de déduplication doit jeter le plus ancien par le temps, pas couper la tête par position', async () => {
  const { pushUnroutedDedup, pushUnrouted } = await import('../lib/watch.js')
  const T = Date.parse('2026-12-01T00:00:00Z')
  const at = (sec) => new Date(T + sec * 1000).toISOString()
  // le plus récent est en position 0 — c’est l’ordre typique du produit de mergeUnrouted (disque d’abord)
  const base = [{ subject: 'NEWEST', reason: 'unrouted', at: at(9999) }]
  for (let i = 1; i < 60; i += 1) base.push({ subject: 'old' + i, reason: 'unrouted', at: at(1000 - i) })
  const a = pushUnroutedDedup(base, { subject: 'old30', reason: 'unrouted', at: at(10000) })
  const b = pushUnrouted(base, { subject: 'BRAND_NEW', reason: 'unrouted', at: at(10000) })
  const droppedA = base.filter((r) => !a.includes(r)).map((r) => r.subject)
  const droppedB = base.filter((r) => !b.includes(r)).map((r) => r.subject)
  assert.equal(droppedA.includes('NEWEST'), false, 'la branche de déduplication ne doit pas jeter l’entrée la plus récente ; jetée en réalité : ' + droppedA.slice(0, 5).join(','))
  assert.equal(droppedB.includes('NEWEST'), false, 'la branche des nouvelles entrées non plus ne doit pas jeter la plus récente')
  // les deux branches doivent jeter le même nombre (même critère)
  assert.equal(droppedA.length, droppedB.length,
    'dedup et push doivent jeter autant : ' + droppedA.length + ' vs ' + droppedB.length)
})

// ── le chemin de dégradation doit préserver skipped et rejectedTarget (groupe central en double aveugle, 2026-12-04)──
// quand la session cible est injoignable, on dégrade vers non-routé. L’ancienne dégradation ne reconstruisait que 4 champs :
//   ① skipped perdu → le « récépissé texte affichant les règles sautées » de 2.0.73 ne fonctionne pas sur ce chemin
//   ② rejectedTarget pas passé dans decision → unroutedExplain tombe dans la branche rule-missed,
//      et le récépissé dit « aucune règle n’a correspondu » — alors que la règle **a clairement correspondu** ; seule la session cible n’est plus là.
// en vrai, « la session cible n’existe plus » est bien plus fréquent que « la forme de la règle est dangereuse » ; l’impact de ce chemin est donc plus large.
test('unroutedExplain : quand la cible est injoignable, il faut dire « hit mais la session n’est plus là », pas « pas de hit »', async () => {
  const { unroutedExplain } = await import('../lib/watch.js')
  const r = unroutedExplain({
    reason: 'unrouted',
    rejectedTarget: { sessionId: 'GONE', reason: 'Session absente de l’hôte (GONE)' },
    skipped: [],
  }, { candidates: ['LIVE-1', 'GONE'], known: 1 })
  assert.equal(r.code, 'target-unreachable', 'doit rapporter target-unreachable, pas rule-missed')
  assert.ok(r.text.includes('GONE'), 'il doit nommer la session injoignable : ' + r.text)
  assert.equal(r.text.includes('[object Object]'), false, 'ne pas envoyer l’objet tel quel via String : ' + r.text)
  assert.equal(r.text.includes('Aucune règle ne correspond'), false, 'la règle a correspondu ; ne pas dire le contraire : ' + r.text)
})

// forme ancienne : quand rejectedTarget est une chaîne pure, il faut aussi pouvoir lire l’id de session (ne pas afficher (inconnu))
test('unroutedExplain : rejectedTarget en chaîne doit quand même nommer la session', async () => {
  const { unroutedExplain } = await import('../lib/watch.js')
  const r = unroutedExplain({ reason: 'unrouted', rejectedTarget: 'gone-session' }, { candidates: ['x'], known: 1 })
  assert.ok(r.text.includes('gone-session'), 'la forme chaîne doit aussi nommer : ' + r.text)
})

// ── balayage des Tickets périmés (d’après le SLA des tickets support, point A2 du document)──────────────────
// un Ticket bloqué en running et un Ticket en cours d’exécution se ressemblent exactement ; l’utilisateur ne peut que suivre son instinct en fouillant le panneau.
// cette fonction pure ne lit pas / n’écrit pas / ne programme pas de minuteur — elle est calculée une fois par la projection existante, donc coût nul.
test('scanStaleTickets : périmé jugé par statut × âge ; les états finaux ne sont jamais rapportés', async () => {
  const { scanStaleTickets } = await import('../lib/watch.js')
  const now = Date.parse('2026-12-04T12:00:00Z')
  const mk = (id, status, minutesAgo) => ({
    id, status,
    updatedAt: new Date(now - minutesAgo * 60000).toISOString(),
  })
  const r = scanStaleTickets([
    mk('run-old', 'running', 120),   // seuil 60 → périmé
    mk('run-new', 'running', 10),    // sous le seuil → non rapporté
    mk('ended-old', 'ended', 9999),  // état final → jamais rapporté
    mk('failed-old', 'failed', 9999),
    mk('blocked-old', 'blocked', 300), // seuil 240 → périmé
    mk('blocked-new', 'blocked', 60),  // sous le seuil
  ], now)
  const ids = r.map((x) => x.ticketId)
  // par sinceMs décroissant : blocked-old est arrêté depuis 300 minutes, plus périmé que run-old (120 minutes), il passe devant
  assert.deepEqual(ids, ['blocked-old', 'run-old'], 'ne rapporter que les vraiment périmés, par âge décroissant : ' + JSON.stringify(ids))
  assert.equal(ids.includes('ended-old'), false, 'un état final ne doit pas être rapporté comme périmé')
  // r[0] est blocked-old (le plus périmé) ; on vérifie que reason parle bien de son propre statut
  assert.ok(r[0].reason.includes('blocked'), 'reason doit dire clairement le statut : ' + r[0].reason)
  assert.ok(/\d+ min/.test(r[0].reason), 'reason doit dire clairement depuis combien de temps : ' + r[0].reason)
})

test('scanStaleTickets : les entrées malformées ne font pas casser', async () => {
  const { scanStaleTickets } = await import('../lib/watch.js')
  for (const bad of [null, undefined, 42, {}, { a: null }, [null, 1, 'x']]) {
    assert.doesNotThrow(() => scanStaleTickets(bad, Date.now()))
  }
  assert.deepEqual(scanStaleTickets([], NaN), [], 'quand now est invalide, renvoyer un tableau vide')
  assert.deepEqual(scanStaleTickets({}, Date.now()), [])
})

// ── A3 : receiptState sépare « en traitement » et « en attente d’entrée » (d’après le point A3 du document)────────
// les deux s’appelaient autrefois delivered-waiting. Dans le panneau, « en cours » et « bloqué en attendant » se ressemblent ;
// l’utilisateur ne sait pas s’il doit attendre ou agir. Séparés en deux crans, une phrase suffit à clarifier.
//
// contrainte clé : **si le statut de session est inaccessible, ne pas deviner**, retour au cran précédent — mieux vaut en dire moins, jamais en dire n’importe quoi.
test('receiptState : session en marche = delivered-working ; libre seulement = delivered-waiting', async () => {
  const { receiptState } = await import('../lib/watch.js')
  const now = Date.parse('2026-12-04T12:00:00Z')
  const entry = { lastWake: '2026-12-04T11:50:00Z' }
  // session en marche → elle travaille, ne pas presser
  assert.equal(receiptState(entry, now, 'running').state, 'delivered-working')
  assert.equal(receiptState(entry, now, 'busy').state, 'delivered-working')
  assert.equal(receiptState(entry, now, 'RUNNING').state, 'delivered-working', 'insensible à la casse')
  // session libre → elle attend quelqu’un ; c’est l’humain qu’il faut presser
  assert.equal(receiptState(entry, now, 'idle').state, 'delivered-waiting')
  // statut inaccessible → ne pas deviner, retour au cran précédent
  assert.equal(receiptState(entry, now, '').state, 'delivered-waiting')
  assert.equal(receiptState(entry, now).state, 'delivered-waiting', 'en paramètre manquant, ne doit pas casser non plus')
  assert.equal(receiptState(entry, now, null).state, 'delivered-waiting')
  // ce qui est déjà acquitté n’est pas affecté par le statut de session
  const acked = { lastWake: '2026-12-04T11:50:00Z', lastAcked: { at: '2026-12-04T11:55:00Z' } }
  assert.equal(receiptState(acked, now, 'running').state, 'acked', 'acquitté = acked ; le statut de session n’est plus regardé')
})

// ── rampe ReDoS : deux chemins percés par le groupe A en double aveugle (2026-12-04)──────────────
// c’est la sixième réparation de cette rampe. Les fois précédentes, je complétais l’énumération ; cette fois, les deux lacunes sont :
//   ① la liste blanche d’atomes oubliait le point — (.+)+q jugé sûr, un subject de 43 caractères bloquait 79828 ms
//   ② la branche {n} ne regardait que innerUnbounded, oubliant innerBareQuant qui remonte de la couche interne —
//      ((a+)){4}q laissé passer, alors que ((a+))+b était bloqué (critères incohérents entre les deux branches)
test('isUnsafePattern : l’atome point et les parenthèses multiples sont tous deux bloqués', async () => {
  const { isUnsafePattern } = await import('../lib/watch.js')
  // ① le point peut correspondre à une longueur quelconque ; ce n’est pas une ancre
  for (const pat of ['(.+)+q', '(.+)*x', '(.*)+z', '(..+)+y']) {
    assert.ok(isUnsafePattern(pat), 'la quantification imbriquée formée de points doit être bloquée : ' + pat)
  }
  // ② parenthèses multiples + {n} : la remontée interne doit être vue par la branche {n}
  for (const pat of ['((a+)){4}q', '(((a+))){3}z', '((\\w+)){4}!']) {
    assert.ok(isUnsafePattern(pat), 'la répétition {n} à parenthèses multiples doit être bloquée : ' + pat)
  }
  // les écritures normales doivent toujours passer ; le resserrement ne doit pas tuer à tort
  for (const pat of ['repo:acme/.*', 'issue-\\d+', 'v\\d+\\.\\d+\\.\\d+', '(ab+){3}', '(?:#\\d+)+']) {
    assert.equal(isUnsafePattern(pat), null, 'écriture sûre touchée à tort : ' + pat)
  }
})

// ── ReDoS : les deux chemins percés par le groupe A en double aveugle le 2026-12-04 ────────────────────
// c’est la sixième réparation de cette rampe. Les fois précédentes, je complétais l’énumération ; cette fois, les deux lacunes viennent toutes dues à « le critère ne regardait qu’une partie » :
//   ① la liste blanche d’atomes oubliait le point → (.+)+q laissé passer, un subject de 43 caractères bloquait 79828 ms en mesure
//   ② une couche de parenthèses de plus à l’extérieur → ((a+)){4}q laissé passer, alors que ((a+))+b était bloqué (critères incohérents entre les deux branches)
//
// la correction n’ajoute plus de regex en ligne : elle est extraite dans groupHasNoLiteralAnchor et testée séparément :
// « une fois les atomes à longueur variable retirés, reste-t-il une ancre de longueur fixe ? ».
test('ReDoS : le point et les parenthèses multiples doivent tous être bloqués ; les règles normales passent toujours', async () => {
  const { isUnsafePattern } = await import('../lib/watch.js')
  // ① le point peut correspondre à une longueur quelconque ; ce n’est pas une ancre
  for (const pat of ['(.+)+q', '(..+)+y', '(.*)+z']) {
    assert.ok(isUnsafePattern(pat), 'la quantification imbriquée formée de points doit être bloquée : ' + pat)
  }
  // ② une couche de parenthèses de plus ne doit pas invalider le critère
  for (const pat of ['((a+)){4}q', '(((a+))){3}z', '((\\w+)){4}!']) {
    assert.ok(isUnsafePattern(pat), 'la répétition à parenthèses multiples doit être bloquée : ' + pat)
  }
  // les formes de règles réelles doivent passer ; le resserrement ne doit pas tuer à tort
  for (const pat of ['repo:acme/.*', 'issue-\\d+', 'v\\d+\\.\\d+\\.\\d+', '(ab+){3}', '(?:#\\d+)+', '(feat|fix)+']) {
    assert.equal(isUnsafePattern(pat), null, 'écriture sûre touchée à tort : ' + pat)
  }
})

test('groupHasNoLiteralAnchor : ce n’est dangereux que si, une fois les atomes à longueur variable retirés, il ne reste pas d’ancre', async () => {
  const { groupHasNoLiteralAnchor } = await import('../lib/watch.js')
  // pas d’ancre (dangereux) : que des atomes à longueur variable ou des lettres seules
  for (const body of ['x+', '\\w+', '\\d+', '[a-z]+', '.+', '(a+)', '((a+))']) {
    assert.equal(groupHasNoLiteralAnchor(body), true, 'doit être jugé sans ancre : ' + body)
  }
  // ancre (sûr) : deux caractères de longueur fixe ou plus, ou un symbole
  for (const body of ['ab+', 'issue-\\d+', '#\\d+']) {
    assert.equal(groupHasNoLiteralAnchor(body), false, 'doit être jugé avec ancre : ' + body)
  }
})

// ── trois lacunes de robustesse « seul celui-là explose sur la même entrée » (groupe A en double aveugle, 2026-12-04)────────

// ① watch_ack utilisait entry.provider brut : quand l’ancien fichier d’état n’a pas ce champ, une exception non attrapée est levée
//    (provider not registered: unknown), alors qu’avec la même entrée watch_status / watch_trace
//    / watch_stop fonctionnent tous normalement — les 6 autres endroits du même fichier écrivaient `|| 'github'` ; seul celui-ci ne l’écrivait pas.
test('watch_ack : provider manquant ou casse incohérente — aucune exception non attrapée', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  for (const prov of [undefined, 'Gitee', 'github']) {
    const dir = tempDir('ack-prov-')
    process.env.DSH_SUPERAGENT_STATE = dir
    process.env.DSH_SUPERAGENT_OFFLINE = '1'
    process.env.DSH_SUPERAGENT_NO_POLL = '1'
    const entry = { id: 'acme/x#S1', repo: 'acme/x', sessionId: 'S1', kind: 'issue',
      enabled: true, intervalSec: 60, seen: {}, cursor: null }
    if (prov !== undefined) entry.provider = prov
    writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ schemaVersion: 1, watchers: { 'acme/x#S1': entry } }), 'utf8')
    const mod = await import('../lib/index.js?ack-prov=' + Date.now() + String(prov))
    const bag = []
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
      effect: (f) => f(), inject: () => {}, on() {},
    })
    const ack = bag.find((t) => t.name === 'watch_ack')
    await assert.doesNotReject(
      () => ack.execute({ repo: 'acme/x', number: 1 }),
      'provider=' + String(prov) + ' : aucune exception non attrapée ne doit être levée',
    )
  }
})

// ② le chemin de lecture de hub_inbox ne bornait pas : la description dit keeps at most 50, mais la lecture renvoyait la liste entière telle quelle
test('hub_inbox : la lecture doit aussi borner à 50, comme le côté écriture', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('inbox-cap-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const rows = []
  for (let i = 0; i < 60; i += 1) {
    rows.push({ subject: 's' + i, reason: 'unrouted', at: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 1000).toISOString() })
  }
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ schemaVersion: 1, watchers: {}, unrouted: rows }), 'utf8')
  const mod = await import('../lib/index.js?inbox-cap=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => null } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const j = JSON.parse(await bag.find((t) => t.name === 'hub_inbox').execute({ format: 'json' }))
  assert.equal(j.entries.length, 50, 'quand le disque en contient 60, la lecture ne doit donner que 50 ; réel ' + j.entries.length)
  assert.equal(j.entries[j.entries.length - 1].subject, 's59', 'ce doit être le lot le plus récent qui est conservé')
})

// ── un mauvais horodatage ne doit pas faire disparaître tout l’enregistrement (Medium du groupe A en double aveugle, 2026-12-04)────────
// c’écrivait `Date.parse(String(t.updatedAt || t.createdAt || ''))` — `||` ne bloque que les valeurs vides.
// `updatedAt: 'not-a-date'` est une vraie (truthy) non vide, jugée « présente » ; le parse donne ensuite NaN et l’entrée entière est sautée.
// conséquence : **les périmés sont manquants** — celui-ci est bloqué depuis 5 heures et le panneau n’affiche rien.
// un champ cassé ne doit faire revenir qu’à la source suivante disponible ; il ne doit pas faire disparaître tout l’enregistrement.
test('scanStaleTickets : updatedAt invalide doit revenir à createdAt, jamais sauter l’entrée entière', async () => {
  const { scanStaleTickets } = await import('../lib/watch.js')
  const now = Date.parse('2026-12-04T12:00:00Z')
  const fiveHoursAgo = new Date(now - 5 * 3600 * 1000).toISOString()
  // les cinq formes « updatedAt inutilisable » doivent toutes revenir à createdAt
  for (const fields of [
    { updatedAt: 'not-a-date', createdAt: fiveHoursAgo },
    { updatedAt: '', createdAt: fiveHoursAgo },
    { updatedAt: null, createdAt: fiveHoursAgo },
    { createdAt: fiveHoursAgo },
  ]) {
    const r = scanStaleTickets([{ id: 'T', status: 'assigned', ...fields }], now)
    assert.equal(r.length, 1, 'updatedAt=' + JSON.stringify(fields.updatedAt) + ' : il faut revenir à createdAt et le rapporter')
    assert.ok(r[0].sinceMs >= 4.9 * 3600 * 1000, 'l’âge doit être d’environ 5 heures ; réel ' + r[0].sinceMs)
  }
  // quand les deux sont inutilisables, ne pas rapporter (pas d’âge exploitable ; ne pas deviner)
  assert.deepEqual(scanStaleTickets([{ id: 'T', status: 'assigned', updatedAt: 'x', createdAt: 'y' }], now), [])
})

// ── le workdir partagé entre sessions doit alerter (d’après OpenHands, 2026-12-04)──────────────
// OpenHands le dit explicitement : « conversations using the same host workspace still share those files;
// choose separate directories or worktrees to avoid conflicting edits.»
// quand deux veilles pointent vers le même workdir mais réveillent des sessions cibles différentes, les deux sessions modifient en même temps le même répertoire,
// les fichiers s’écrasent mutuellement, et il est difficile de voir après coup que c’est d’ici que ça vient.
//
// on alerte sans bloquer : le partage d’un même répertoire est un usage légitime (tâches séquentielles, cache de dépendances partagé).
// plusieurs veilles d’une même session ne comptent pas comme conflit — dans une même session, les tâches s’exécutent en série.
test('watch_start : workdir partagé entre sessions = alerte ; même session = pas d’alerte', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('wd-collide-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const shared = tempDir('wd-shared-')
  let who = 'S1'
  const mod = await import('../lib/index.js?wd-collide=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: who }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const start = bag.find((t) => t.name === 'watch_start')
  // dans la même session, la deuxième veille partage le répertoire : pas d’alerte
  await start.execute({ repo: 'acme/one', workdir: shared })
  const sameSession = String(await start.execute({ repo: 'acme/two', workdir: shared }))
  assert.equal(sameSession.includes('WARN'), false, 'le partage de répertoire dans la même session ne doit pas alerter (tâches en série)')
  // une autre session qui réutilise le même répertoire : alerte obligatoire
  who = 'S2'
  const otherSession = String(await start.execute({ repo: 'acme/three', workdir: shared }))
  assert.ok(otherSession.includes('WARN'), 'le workdir partagé entre sessions doit alerter ; réel : ' + otherSession.slice(0, 80))
  assert.ok(otherSession.includes('écritures concurrentes'), 'l’alerte doit dire clairement la conséquence')
  assert.ok(otherSession.includes('isolated'), 'l’alerte doit donner la solution')
})

// ── après la septième percée ReDoS, passage au coupe-circuit à l’exécution (Blocker du groupe A en double aveugle, 2026-12-04)──────
//
// le critère statique de forme a été percé sept fois en double aveugle indépendant, de 2.0.69 à 2.0.85. La septième mesure apporte la preuve décisive :
// les métriques statiques comme le « nombre d’ancres » ne distinguent pas (?:#\d+)+ (0 ms) de (.*a){12}b (>3000 ms) — les deux valent 1.
// ce n’est pas « une forme de plus oubliée », c’est « prédire le coût du retour par la forme statique » qui ne tient pas.
//
// d’où le passage à une vraie exécution avec plafond de temps : le timeout de vm.Script peut interrompre un retour de regex C++ synchrone.
test('safePatternTest : les formes d’attaque doivent être coupées, les règles normales doivent passer', async () => {
  const { safePatternTest } = await import('../lib/watch.js')
  // toutes les formes d’attaque trouvées par les sept tours en double aveugle (avec de grandes entrées qui ne correspondent pas — une entrée qui correspond ne mesure pas le ReDoS)
  const attacks = [
    ['(.*a){12}b', 'a'.repeat(40) + '!'],
    ['(x?y?)+z', 'xy'.repeat(40) + '!'],
    ['((x+)|(y+)){6}z', 'x'.repeat(80) + '!'],
    ['(.*x){8}y', 'x'.repeat(40) + '!'],
    ['(a?a)+b', 'a'.repeat(60) + '!'],
    ['((a|b)+){4}c', 'ab'.repeat(40) + '!'],
    ['(a+)+b', 'a'.repeat(40) + '!'],
    ['((a+))+b', 'a'.repeat(40) + '!'],
  ]
  for (const [pat, subject] of attacks) {
    const r = safePatternTest(pat, subject)
    assert.equal(r.ok, false, 'doit être coupé : ' + pat)
    assert.equal(r.reason, 'pattern-timeout', 'la raison doit être le timeout : ' + pat)
  }
  // règles normales : doivent passer et donner le bon résultat de correspondance
  const sane = [
    ['repo:acme/.*', 'repo:acme/web-dashboard#1234 Fix flaky test', true],
    ['issue-\\d+', 'repo:acme/web-dashboard#1234', false],
    ['v\\d+\\.\\d+\\.\\d+', 'v2.0.85 release', true],
    ['(p1|p2)+', 'p1p2 labels', true],
    ['(feat|fix)+', 'fixfeat', true],
    ['(?:#\\d+)+', '#1#2#3', true],
  ]
  for (const [pat, subject, expectHit] of sane) {
    const r = safePatternTest(pat, subject)
    assert.equal(r.ok, true, 'règle normale touchée à tort : ' + pat + ' → ' + r.reason)
    assert.equal(r.hit, expectHit, 'résultat de correspondance incorrect : ' + pat)
  }
  // une regex invalide doit rapporter bad-regex, pas timeout
  const bad = safePatternTest('(?i)URGENT', 'x')
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'bad-regex', 'la syntaxe invalide doit rapporter bad-regex')
})

// ── deux Blocker (groupe B en double aveugle, 2026-12-04)────────────────────────────

// B1 : chez Gitee, quand l’échec d’ack est jugé notfound, une ReferenceError est levée.
// la cause racine est une zone morte temporaire : la déclaration const de `label` est **après** la ligne qui l’utilise.
// la condition de déclenchement : « veille Gitee + échec d’ack + notfound » — quand un nouvel utilisateur n’a pas configuré de token Gitee,
// acknowledge() renvoie justement le texte 404 ; le **premier ack casse donc toujours**.
// cette branche a zéro couverture sous test/ ; les 1511 tests unitaires verts ne pouvaient pas l’attraper.
test('watch_ack : le chemin d’échec Gitee notfound ne doit pas lever de ReferenceError', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('gitee-ack-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ schemaVersion: 1, watchers: {
    'gitee:acme/x#S1': { id: 'gitee:acme/x#S1', repo: 'acme/x', sessionId: 'S1', kind: 'issue',
      enabled: true, intervalSec: 60, provider: 'gitee', seen: {}, cursor: null, filters: {} },
  } }), 'utf8')
  const mod = await import('../lib/index.js?gitee-ack=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const ack = bag.find((t) => t.name === 'watch_ack')
  // sans le préfixe gitee: — forme du repo alignée sur la sortie de watch_status (B5)
  await assert.doesNotReject(
    () => ack.execute({ repo: 'acme/x', number: 1, format: 'json' }),
    'l’échec d’ack Gitee doit renvoyer une erreur structurée, pas lever d’exception',
  )
  const j = JSON.parse(String(await ack.execute({ repo: 'acme/x', number: 1, format: 'json' })))
  assert.equal(j.ok, false, 'un échec d’ack doit rapporter ok:false')
  assert.ok(j.failed && String(j.failed.number) === '1', 'il doit être dit quel numéro a échoué')
})

// B2 : après avoir filtré toutes les gardes PR, watch_status répond « aucune veille », indiscernable de « n’en avoir vraiment aucune ».
// par conception, les gardes PR relèvent de watch_pr_status (sémantique de watermark différente), mais **rien n’informe l’utilisateur de ce fait**.
test('watch_status : quand il n’y a que des gardes PR, il faut renvoyer vers watch_pr_status', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('pr-only-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ schemaVersion: 1, watchers: {
    'pr:acme/y#S1': { id: 'pr:acme/y#S1', repo: 'acme/y', sessionId: 'S1', kind: 'pr',
      enabled: true, intervalSec: 60, provider: 'github', seenComments: {} },
  } }), 'utf8')
  const mod = await import('../lib/index.js?pr-only=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const status = bag.find((t) => t.name === 'watch_status')
  const text = String(await status.execute({}))
  assert.ok(text.includes('veilles de PR'), 'quand il n’y a que des gardes PR, il faut le dire ; réel : ' + text.slice(0, 80))
  assert.ok(text.includes('watch_pr_status'), 'il faut renvoyer vers le bon outil')
  const j = JSON.parse(String(await status.execute({ format: 'json' })))
  assert.equal(j.prWatchersOnly, 1, 'le json doit porter le nombre de gardes PR')
  assert.ok(typeof j.hint === 'string' && j.hint.length > 0, 'le json doit porter un hint')
})

// ── labels passé en chaîne ne doit pas être silencieusement jeté (Major du groupe B en double aveugle, 2026-12-04)─────────
// `list()` n’acceptait d’abord que les tableaux ; `labels: "bug"` était silencieusement réduit à un tableau vide —
// l’utilisateur croit recevoir seulement les issues labellisées bug ; en réalité il reçoit **tout**, sans que le récépissé ni le panneau n’en disent rien.
// c’est pire qu’une erreur : au moins avec une erreur, on sait que quelque chose va mal.
//
// mais `trustedBots` doit rester strict : c’est un interrupteur d’« assouplissement » (quels bots contourner skipBots),
// se tromper de sens laisserait passer ce qu’il ne faut pas laisser passer. Les deux directions doivent être traitées différemment.
test('normalizeFilters : labels tolère la chaîne, trustedBots reste strict', async () => {
  const { normalizeFilters } = await import('../lib/watch.js')
  // côté tolérance : la chaîne et la forme séparée par virgules doivent toutes deux fonctionner
  assert.deepEqual(normalizeFilters({ labels: 'bug' }).labels, ['bug'], 'une chaîne à valeur unique ne doit pas être jetée')
  assert.deepEqual(normalizeFilters({ labels: 'bug, p1' }).labels, ['bug', 'p1'], 'la forme séparée par virgules doit être découpée')
  assert.deepEqual(normalizeFilters({ ignoreLabels: 'wontfix' }).ignoreLabels, ['wontfix'])
  assert.deepEqual(normalizeFilters({ allowAuthors: '@alice' }).allowAuthors, ['alice'])
  // les tableaux fonctionnent toujours comme avant
  assert.deepEqual(normalizeFilters({ labels: ['bug', 'p1'] }).labels, ['bug', 'p1'])
  // les types carrément invalides ne font toujours pas exploser
  assert.deepEqual(normalizeFilters({ labels: 123 }).labels, [])
  // côté strict : trustedBots non-tableau = vide dans tous les cas (conservateur, aucun bot laissé passer)
  assert.deepEqual(normalizeFilters({ trustedBots: 'not-an-array' }).trustedBots, [], 'trustedBots ne doit pas tolérer')
  assert.deepEqual(normalizeFilters({ trustedBots: ['@a[bot]'] }).trustedBots, ['a[bot]'])
})

// ── trois « dit mais non fait » (Major du groupe B en double aveugle, 2026-12-04)──────────────────
//
// B1 : la notice des presets envoyait le modèle lire les champs `via` / `queued`, alors que dans le récépissé de hub_route
//     ils n’existent pas (il ne livre pas, il juge + enregistre dans la boîte de réception). Le modèle qui obéit reçoit undefined,
//     puis prend undefined pour un « échec de livraison » et redistribue en double.
// B2 : le panneau dit « sélectionnez-le dans la boîte de réception pour le router à nouveau » — 0 implémentation dans tout le dépôt, et aucune API de rejeu.
// B3 : sat_presets renvoie un name vide pour les presets de niveau home ; laisser le vide ne permet pas de distinguer
//     les trois cas « appelé vraiment sans nom », « échec d’analyse » et « le champ n’existe pas dans les données ».

test('sat_presets : un nom d’affichage manquant doit être explicitement signalé, pas seulement laissé vide', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('presets-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  // fabriquer un home patch « qui n’écrit que l’id, pas config.name » (c’est exactement ce qu’est le vrai $DSH_HOME)
  const home = tempDir('dsh-home-')
  writeFileSync(join(home, 'cordis.patch.yml'), [
    '- id: preset-standard',
    "  name: '@deepseek-ai/dsh-agent-preset'",
    '  config:',
    '    id: standard',
    '    order: 1',
    '    plugins: []',
  ].join('\n'), 'utf8')
  process.env.DSH_HOME = home
  const mod = await import('../lib/index.js?presets=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: () => null, effect: (f) => f(), inject: () => {}, on() {},
  })
  const t = bag.find((x) => x.name === 'sat_presets')
  const j = JSON.parse(String(await t.execute({ format: 'json' })))
  const row = j.presets.find((x) => x.id === 'standard')
  assert.ok(row, 'le preset standard doit être lu')
  assert.equal(row.name, '', 'name reste vide (rien d’inventé)')
  assert.equal(row.hasName, false, 'hasName=false doit être explicitement signalé')
  assert.ok(Array.isArray(j.unnamed) && j.unnamed.includes('standard'), 'unnamed doit lister les presets sans nom')
  assert.ok(typeof j.unnamedNote === 'string' && j.unnamedNote.length > 0, 'une explication lisible pour l’humain doit être fournie')
  // le récépissé texte doit aussi contenir l’explication, pas seulement le json
  const text = String(await t.execute({}))
  assert.ok(text.includes('aucun nom d’affichage'), 'le texte doit aussi l’expliquer ; réel : ' + text.slice(0, 100))
})

test('Le guide du Hub décrit les champs du reçu de décision', async () => {
  const { readFileSync } = await import('node:fs')
  const yml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const doc = readFileSync(new URL('../docs/hub.fr.md', import.meta.url), 'utf8')
  assert.match(yml, /Les champs `via` et `queued` sont absents/)
  assert.match(doc, /`droppedByCap`/)
  assert.doesNotMatch(doc, /`(?:via|queued(?::\s*true)?)`/)
})

// ── les règles écartées doivent aussi laisser une trace (d’après A4, 2026-12-04)─────────────────────────────
//
// skipped n’enregistrait d’abord que les règles « impossibles à évaluer » (regex dangereuse / subject trop long / match manquant) ;
// « exécutées sans correspondre » passaient directement en continue. L’utilisateur voyait donc skipped=[] alors que l’événement n’était pas distribué,
// et croyait « qu’aucune règle n’avait été vérifiée » — alors qu’elles avaient toutes été vérifiées, sans correspondre.
// les remédiations sont complètement différentes : compléter les règles dans un cas, corriger la regex dans l’autre.
test('resolveTarget : les règles évaluées mais sans correspondance doivent apparaître dans skipped', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  const rules = [
    { id: 'r1', kind: 'pattern', match: 'repo:other/', sessionId: 'S1' },
    { id: 'r2', kind: 'pattern', match: 'repo:acme/', sessionId: 'S1' },
  ]
  const hit = resolveTarget({ subject: 'repo:acme/x#1', rules, candidates: ['S1'] })
  assert.equal(hit.ruleId, 'r2', 'r2 doit correspondre')
  assert.deepEqual(hit.skipped, [{ ruleId: 'r1', reason: 'pattern-missed' }],
    'r1 écarté doit laisser une trace ; réel : ' + JSON.stringify(hit.skipped))

  // aucune correspondance partout : chacune doit pouvoir être rapportée
  const all = resolveTarget({ subject: 'repo:zzz#1', rules, candidates: ['S1'] })
  assert.equal(all.reason, 'unrouted')
  assert.equal(all.skipped.length, 2, 'les deux règles doivent apparaître dans skipped')
  assert.ok(all.skipped.every((x) => x.reason === 'pattern-missed'))

  // ne pas réafficher le pattern brut (il peut être long ou contenir des fragments sensibles)
  for (const item of all.skipped) {
    assert.equal('match' in item, false, 'skipped ne doit pas réafficher le pattern brut')
    assert.equal('pattern' in item, false, 'skipped ne doit pas réafficher le pattern brut')
  }
})

// ── la rampe elle-même devenue surface d’attaque (deux Blocker du groupe A en double aveugle, 2026-12-04)─────────────
//
// le tour précédent a passé l’exécution de regex au coupe-circuit vm, mais **le contrôle statique de forme tourne avant le coupe-circuit**,
// et il est lui-même en O(n²) : pattern de 128 Ko → 38 secondes, avec 0 battement de 10 ms pendant ce temps.
// « la rampe censée éviter le gel est devenue la cause du gel » — la deuxième fois que cela arrive dans la même fonction.
test('isUnsafePattern : un pattern trop long doit être arrêté par le portillon de longueur, sans entrer en O(n²)', async () => {
  const { isUnsafePattern, PATTERN_MAX } = await import('../lib/watch.js')
  // 24 000 octets de parenthèses imbriquées : sans portillon de longueur, environ 1,1 seconde (découpages O(n²))
  const huge = '('.repeat(12000) + 'a' + ')'.repeat(12000)
  const t0 = Date.now()
  const r = isUnsafePattern(huge)
  const ms = Date.now() - t0
  assert.ok(r && r.reason === 'pattern-too-long', 'trop long doit rapporter pattern-too-long ; réel : ' + JSON.stringify(r))
  assert.ok(ms < 50, 'le jugement lui-même doit être en temps constant ; réel ' + ms + 'ms')
  assert.ok(huge.length > PATTERN_MAX, 'l’entrée de test doit vraiment dépasser la limite')
  // les règles normales passent toujours comme avant
  assert.equal(isUnsafePattern('repo:acme/.*'), null, 'une règle normale ne doit pas être touchée à tort')
  assert.equal(isUnsafePattern('issue-\d+'), null, 'une règle normale ne doit pas être touchée à tort')
})

test('resolveTarget : les mauvaises règles ne doivent pas multiplier le temps total par leur nombre', async () => {
  const { resolveTarget, RULES_MAX, REGEX_BUDGET_MS } = await import('../lib/watch.js')
  // 150 règles « qui tournent mais brûlent chacune le coupe-circuit complet » : mesuré 38,3 secondes sans budget global
  const many = Array.from({ length: 150 }, () => ({ kind: 'pattern', match: '(x+x+)+y', sessionId: 'nope' }))
  const t0 = Date.now()
  const r = resolveTarget({ subject: 'x'.repeat(60), rules: many, candidates: ['S1'] })
  const ms = Date.now() - t0
  assert.ok(ms < REGEX_BUDGET_MS * 3, 'le temps total doit être cloué par le budget ; réel ' + ms + 'ms')
  // les règles au-delà du budget doivent être signalées, pas silencieusement sautées
  const reasons = new Set(r.skipped.map((x) => x.reason))
  assert.ok(reasons.has('budget-exhausted'), 'les règles au-delà du budget doivent laisser une trace ; réel : ' + JSON.stringify([...reasons]))

  // limite de nombre : au-delà, refus direct et explication claire
  const tooMany = Array.from({ length: RULES_MAX + 1 }, () => ({ kind: 'pattern', match: 'a', sessionId: 'S1' }))
  const r2 = resolveTarget({ subject: 'a', rules: tooMany, candidates: ['S1'] })
  assert.equal(r2.reason, 'too-many-rules', 'au-delà du nombre, le lot entier doit être refusé')
  assert.ok(typeof r2.whyText === 'string' && r2.whyText.length > 0, 'une explication lisible pour l’humain doit être fournie')
})

// ── High du groupe A : restauration d’état et cohérence des échecs d’écriture (2026-12-04)─────────────────────
//
// H4 : quand le fichier d’état est cassé et restauré depuis .bak, doctor dit « le fichier d’origine reste dans .corrupt-* »,
//     alors que ce chemin ne crée **jamais** ce fichier (seul « la sauvegarde aussi est cassée » le crée).
//     quand l’utilisateur veut chercher « pourquoi c’était cassé », il ne trouve rien.
// H5 : en échec d’écriture, watch_ack lève OUTBOX_MODULAR_COMMIT_FAILED, alors que les 7 autres outils d’écriture renvoient
//     {ok:false, error}. Même classe de panne, deux formes externes.
test('la restauration depuis la sauvegarde doit laisser .corrupt-* et doctor doit dire clairement qu’une entrée a été perdue', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { readFileSync, writeFileSync, readdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('corrupt-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?corrupt=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const tool = (n) => bag.find((t) => t.name === n)
  await tool('watch_start').execute({ repo: 'acme/a', intervalSec: 60 })
  await tool('watch_start').execute({ repo: 'acme/b', intervalSec: 60 })
  // fabriquer une écriture à moitié (simulation de coupure)
  const full = readFileSync(join(dir, 'watchers.json'), 'utf8')
  writeFileSync(join(dir, 'watchers.json'), full.slice(0, 40))
  // déclencher la restauration
  const doctor = String(await tool('watch_doctor').execute({}))
  const files = readdirSync(dir)
  assert.ok(files.some((f) => f.includes('.corrupt-')),
    '.corrupt-* doit vraiment être créé (doctor a dit qu’il l’est). Répertoire réel : ' + files.join(','))
  const line = doctor.split('\n').find((l) => l.includes('sauvegarde')) || ''
  assert.ok(/dernière écriture a pu être perdue/.test(line),
    'doctor doit dire clairement « la dernière écrite a peut-être été perdue » ; réel : ' + line.slice(0, 90))
})

test('en échec d’écriture, watch_ack doit renvoyer une erreur structurée, pas lever d’exception', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { chmodSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('ack-fail-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?ackfail=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const tool = (n) => bag.find((t) => t.name === n)
  await tool('watch_start').execute({ repo: 'acme/x', intervalSec: 60 })
  // fabriquer un échec d’écriture : remplacer le fichier d’état par un **répertoire** (EISDIR).
  // chmod 444 ne fonctionne pas — la CI tourne en root ; root ignore les permissions de fichier et l’écriture réussit quand même.
  const { rmSync, mkdirSync } = await import('node:fs')
  rmSync(join(dir, 'watchers.json'), { force: true })
  mkdirSync(join(dir, 'watchers.json'), { recursive: true })
  // pas d’exception — c’est l’assertion centrale de ce cas
  await assert.doesNotReject(
    () => tool('watch_ack').execute({ repo: 'acme/x', number: 14, format: 'json' }),
    'watch_ack ne doit pas laisser fuiter l’exception d’écriture à l’appelant (les 7 autres outils d’écriture renvoient tous {ok:false})',
  )
  const j = JSON.parse(String(await tool('watch_ack').execute({ repo: 'acme/x', number: 14, format: 'json' })))
  assert.equal(j.ok, false, 'un échec d’ack doit rapporter ok:false')
  // quand le fichier d’état devient un répertoire, readState ne lit plus la veille ; soit « veille introuvable », soit « échec d’écriture » —
  // les deux chemins doivent donner ok:false — l’essentiel : « pas d’exception + pas de fausse réussite ».
  assert.ok(j.failed ? j.failed.number !== undefined : typeof j.error === 'string',
    'la raison de l’échec doit être claire (failed.number ou error) ; réel : ' + JSON.stringify(Object.keys(j)))
})

// ── quatre Medium du groupe A (2026-12-04)──────────────────────────────────

// M6 : la branche de limite à 20 renvoyait directement du texte brut, ignorant format:json — le JSON.parse du consommateur explosait.
test('watch_start : limite atteinte avec json demandé, il faut renvoyer un objet analysable', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const dir = tempDir('cap-json-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?capjson=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const start = bag.find((t) => t.name === 'watch_start')
  for (let i = 0; i < 20; i += 1) await start.execute({ repo: "acme/z" + i })
  const raw = String(await start.execute({ repo: 'acme/overflow', format: 'json' }))
  let parsed
  assert.doesNotThrow(() => { parsed = JSON.parse(raw) },
    'en mode json, la branche de limite doit être analysable ; réel : ' + raw.slice(0, 60))
  assert.equal(parsed.ok, false, 'doit rapporter ok:false')
  assert.ok(parsed.error, 'doit porter une error lisible')
})

// M7 : le recorded:false de hub_route ne distinguishait pas « l’appelant a demandé de ne pas enregistrer » et « échec d’écriture ».
test('hub_route : recordSkippedReason doit distinguer les trois raisons de non-enregistrement', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { rmSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('rec-reason-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?recreason=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  const call = async (a) => JSON.parse(String(await route.execute({ ...a, format: 'json' })))

  // A : l’appelant demande explicitement de ne pas enregistrer — sémantique normale
  const a = await call({ subject: 'repo:c/1', rules: [], candidates: ['S1'], record: false })
  assert.equal(a.recorded, false)
  assert.equal(a.recordSkippedReason, 'caller-opted-out', 'la demande de ne pas enregistrer doit être visible')

  // B : vrai échec d’écriture — l’événement est perdu, c’est une panne
  rmSync(join(dir, 'watchers.json'), { force: true })
  mkdirSync(join(dir, 'watchers.json'), { recursive: true })
  const b = await call({ subject: 'repo:c/2', rules: [], candidates: ['S1'] })
  assert.equal(b.recorded, false)
  assert.equal(b.recordSkippedReason, 'write-failed', 'l’échec d’écriture doit être visible (là, l’événement est vraiment perdu)')

  // C : enregistrement normal
  rmSync(join(dir, 'watchers.json'), { force: true, recursive: true })
  const c = await call({ subject: 'repo:c/3', rules: [], candidates: ['S1'] })
  assert.equal(c.recorded, true, 'le chemin normal doit vraiment enregistrer')
})

// M9 : restaurer une veille en pause démarre aussi un nouveau minuteur ; cela doit compter dans la limite de 20.
test('watch_start : restaurer une veille en pause ne doit pas contourner la limite par session', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('resume-cap-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?resumecap=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const start = bag.find((t) => t.name === 'watch_start')
  const stop = bag.find((t) => t.name === 'watch_stop')
  const running = () => {
    const st = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
    return Object.values(st.watchers || {}).filter((w) => w && w.enabled !== false).length
  }
  for (let i = 0; i < 5; i += 1) await start.execute({ repo: "acme/r" + i })
  for (let i = 0; i < 5; i += 1) await stop.execute({ repo: "acme/r" + i })
  for (let i = 0; i < 20; i += 1) await start.execute({ repo: "acme/s" + i })
  assert.equal(running(), 20, 'prémisse : 20 veilles actives déjà pleines')
  const out = String(await start.execute({ repo: 'acme/r0', intervalSec: 60 }))
  assert.ok(/Limite de/.test(out), 'la restauration doit aussi être bloquée par la limite ; réel : ' + out.slice(0, 80))
  assert.equal(running(), 20, 'ne doit pas devenir 21')
})

// ── deux Low du groupe A (2026-12-04)──────────────────────────────────────

// L10 : sans initiator, ou quand l’hôte n’a pas de service agents, hub_route prenait tous les id de session
// pour « liés » et les listait — la liste de candidats devenait un canal de fuite du catalogue des sessions.
test('hub_route : quand l’appelant est inaccessible, aucun candidat de session ne doit être listé', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('leak-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mk = (repo, sid) => ({ id: repo + '#' + sid, repo, sessionId: sid, kind: 'issue', enabled: true, intervalSec: 60, provider: 'github', seen: {}, cursor: null, filters: {} })
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ schemaVersion: 1, watchers: {
    'acme/a#ALICE': mk('acme/a', 'ALICE'),
    'acme/b#BOB': mk('acme/b', 'BOB'),
  } }), 'utf8')
  const mod = await import('../lib/index.js?leak=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: () => null, effect: (f) => f(), inject: () => {}, on() {},  // pas de service agents
  })
  const j = JSON.parse(String(await bag.find((t) => t.name === 'hub_route')
    .execute({ subject: 'repo:x/1', rules: [], candidates: [], format: 'json' })))
  assert.deepEqual(j.candidates, [],
    'quand on ne sait pas qui appelle, le silence est plus sûr que la conjecture ; listé en réalité : ' + JSON.stringify(j.candidates))
})

// L11 : le drop de hub_inbox passait silencieusement quand on passait un non-tableau, et le récépissé listait quand même le tableau —
// l’utilisateur ne distingue pas « supprimé » et « non supprimé ».
test('hub_inbox : un drop non-tableau doit clairement lever une erreur, pas être silencieusement ignoré', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const dir = tempDir('drop-shape-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?dropshape=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: () => null, effect: (f) => f(), inject: () => {}, on() {},
  })
  const inbox = bag.find((t) => t.name === 'hub_inbox')
  const out = JSON.parse(String(await inbox.execute({ drop: 'repo:x/1', confirm: true, format: 'json' })))
  assert.equal(out.ok, false, 'une forme incorrecte doit rapporter ok:false')
  assert.ok(/liste de chaînes/.test(out.error || ''), 'il doit être dit que drop attend un tableau ; réel : ' + String(out.error).slice(0, 60))
})

// ── l’arrêt automatique doit vraiment atterrir sur le disque et le message ne doit pas mentir (machine réelle, 2026-12-05)──────────
//
// scene de machine réelle : 12 veilles ont rapporté « session disparue » pendant 60+ minutes ; le texte d’erreur disait
// « automatiquement désactivé (enabled=false) », alors que sur le disque enabled était partout à true et autoStopReason absent —
// le panneau disait arrêté ; en réalité, la veille continuait de tourner à vide selon son cycle de backoff.
//
// cause racine : autoStopMissingSession passait entry.enabled à false,
// mais enabled n’était pas dans la liste blanche de mergePollResult ; à la réécriture, il était entièrement jeté.
test('mergePollResult : l’arrêt automatique (true→false) doit atterrir sur le disque, mais la reprise (false→true) ne doit pas', () => {
  // ① arrêt automatique : actif sur le disque, le résultat du sondage dit arrêter — la réécriture est obligatoire
  const storedRunning = { id: 'a/b#s1', enabled: true, lastPoll: 'old' }
  const polledStopped = { id: 'a/b#s1', enabled: false, autoStoppedAt: 'now', autoStopReason: 'session-missing', lastPoll: 'new' }
  const stopped = mergePollResult(storedRunning, polledStopped)
  assert.equal(stopped.enabled, false, 'l’arrêt automatique doit atterrir sur le disque (sinon le message « désactivé » ment)')
  assert.equal(stopped.autoStopReason, 'session-missing', 'la raison de l’arrêt doit être laissée')

  // ② inverse : désactivé sur le disque, le résultat du sondage dit actif — la réécriture est interdite (c’est ce que garde le cas existant)
  const storedOff = { id: 'a/b#s1', enabled: false }
  const polledOn = { id: 'a/b#s1', enabled: true, lastPoll: 'new' }
  const stillOff = mergePollResult(storedOff, polledOn)
  assert.equal(stillOff.enabled, false, 'la reprise ne peut venir que d’un humain ; la fin de tick ne doit pas repasser la pause en marche')
})

test('Dépôt sans tickets, la veille de CI reste pertinente même sur un fork', () => {
  const access = { repo: 'o/r', hasIssues: false, fork: true, parent: 'a/r', watchKind: 'repository' }
  assert.equal(repoStructureNote(access), '')
  assert.match(repoStructureNote({ ...access, watchKind: 'issue' }), /désactivées/)
  assert.match(repoStructureNote({ ...access, disabled: true }), /désactivé/)
})

test('L’affichage ne renomme ni les étiquettes standard ni les étiquettes personnalisées', () => {
  for (const label of ['SuperAgent:traité', 'SuperAgent-traite', 'SuperAgent (ancienne étiquette)', 'Équipe : validé']) {
    assert.equal(watchModule.displayAckLabel(label), label)
    assert.equal(watchModule.resolveAckLabel(label, label), label)
    assert.equal(watchModule.resolveAckLabel(label, 'Autre'), 'Autre')
    assert.equal(statusView([{ id: 'a/b#s', sessionId: 's', repo: 'a/b', ackLabel: label }]).watchers[0].ackLabel, label)
  }
})

test('Le résumé ignore les échecs et compare les réussites en tenant compte du fuseau', () => {
  const recent = '2026-12-03T11:00:00Z'
  const ancien = '2026-12-03T12:00:00+02:00'
  const list = [recent, ancien, 'failed: 2026', 'heure inconnue'].map(lastWake => ({ repo: 'a/b', lastWake }))
  for (const rows of [list, [...list].reverse()]) assert.equal(summarizeByRepo(rows)[0].lastWake, recent)
  assert.equal(summarizeByRepo(list.slice(2))[0].lastWake, null)
  const history = [{ at: recent, ok: true }, { at: '2026-12-03T12:00:00Z', ok: false }]
  assert.equal(summarizeByRepo([{ repo: 'a/b', history, lastWake: 'failed: busy' }])[0].lastWake, recent)
})
