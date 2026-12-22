// Cas inverse de T39 : quand `entry.pending` n’est pas vide mais qu’il n’y a rien de neuf ce tour-ci, **interdit** d’émettre un réveil vide.
//
// Contexte (revue externe du 13/11/2026) : la première version de la PR #48 a changé la condition de sortie anticipée en
// `if (fresh.length === 0 && Object.keys(entry.pending || {}).length === 0)` —
// quand `pendingRetry` revient vide à cause de la période de rafraîchissement de 10 minutes ou de `tries >= maxTries`,
// `listed` reste vide mais la condition ne bloque pas ; on finit par `formatWatchText`, qui émet un réveil vide
// « 0 nouvelle activité » (`advanceWatermark: true`, `cursor: null`, `history.numbers: []`).
//
// Ce cas garde la règle « ce qui a été retiré ne doit pas revenir » : on fabrique un tour
// « pending non vide + tous les éléments pas plus neufs que seen », puis on affirme : aucun réveil émis
// (history / wakeTimes inchangés), cursor inchangé, ETag engagé (la sortie anticipée a bien consommé ce tour — piège 2 d’AGENTS).
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-pr-watermark-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('pr-watermark.test.mjs')

const mod = await import('../lib/index.js?pr-watermark=' + Date.now())
const { apply, __test } = mod

const tools = []
const routes = new Map()
const ctx = {
  tools: {
    register: (tool) => {
      tools.push(tool)
    },
  },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: {
    currentInitiator: () => ({ id: 'session-pr-watermark' }),
    get: () => ({ status: 'idle' }),
  },
  get: () => ({ status: 'idle' }),
  on() {},
  effect: (fn) => fn(),
  logger: { info() {}, warn() {}, error() {} },
}
apply(ctx, {})

const issue = (number, extra = {}) => ({
  number,
  title: 'Ticket ' + number,
  state: 'open',
  html_url: 'https://github.com/acme/repo/issues/' + number,
  updated_at: '2026-01-01T00:00:00Z',
  user: { login: 'octocat' },
  labels: [],
  ...extra,
})

test('pending non vide mais aucune nouveauté ce tour-ci : pas de réveil vide, cursor inchangé, ETag engagé', async () => {
  const entry = {
    id: 'acme/repo#session-pr-watermark',
    repo: 'acme/repo',
    provider: 'github',
    sessionId: 'session-pr-watermark',
    enabled: true,
    intervalSec: 300,
    batchLimit: 5,
    observe: false,
    seen: { 41: '2026-11-01T00:00:00.000Z' },
    // L’ancien watermark doit être **non null** : `cursor: null` mettrait « conserver » et « vider » sur la même valeur — l’assertion tournerait à vide.
    cursor: '2026-11-01T00:00:00.000Z',
    // pending non vide : simule « le réveil du tour précédent a échoué, on accumule pour réessayer ».
    // Ce tour-ci, pendingRetry revient vide à cause de la période de rafraîchissement, mais la sortie anticipée ne doit regarder que fresh.
    pending: { 41: { tries: 1, at: new Date().toISOString() } },
    wakeTimes: [],
    history: [],
    silentWakes: 0,
    etag: 'W/"old"',
    lastFreshAt: new Date().toISOString(),
  }
  // L’unique élément a un updated_at égal à la valeur de seen → pas de nouveauté
  const listed = {
    status: 200,
    etag: 'W/"new"',
    body: JSON.stringify([issue(41, { updated_at: '2026-11-01T00:00:00.000Z' })]),
  }
  const before = {
    cursor: entry.cursor,
    seen: { ...entry.seen },
    wakeTimes: entry.wakeTimes.length,
    history: entry.history.length,
  }

  await __test.pollWithItems(ctx, entry, 300000, listed)

  // Première couche anti-retour : la sortie anticipée ne doit laisser aucune trace de « réveil émis »
  assert.equal(entry.history.length, before.history, 'Ne pas écrire d’historique de réveil vide avec numbers: []')
  assert.equal(entry.wakeTimes.length, before.wakeTimes, 'Ne pas consommer le quota horaire de réveils')
  assert.equal(entry.cursor, before.cursor, 'cursor doit garder sa valeur d’origine (pas null)')
  assert.deepEqual(entry.seen, before.seen, 'seen reste inchangé')
  // Deuxième couche : ce tour est bien consommé — l’ETag doit avancer, sinon le tour suivant refait tout depuis le début
  assert.equal(entry.etag, 'W/"new"', 'L’ETag doit avancer (piège 2 d’AGENTS)')
})
