// Cas « continuer le suivi après l’ack » de l’issue (2026-12-01).
//
// 3e trou signalé par l’utilisateur : après la pose de l’étiquette « SuperAgent:traité », l’autre partie
// **commente à nouveau / rouvre / pousse une nouvelle branche** ; l’ancienne implementation faisait
// `continue` dès la première ligne (`hasAckLabel` sautait systématiquement) et l’issue n’était plus jamais réveillée.
//
// Nouvelle sémantique (cohérente avec l’axiome 1 de docs/architecture.fr.md) :
// - l’étiquette reste journalisée (on voit « déjà traité » dans filteredLog / filterCounts, l’explicabilité n’est pas perdue) ;
// - **sans watermark local**, seule une base est établie, pas de re-signalement de l’historique (le « pas de re-signalement au changement de machine » que visait l’ancien `continue`) ;
// - **avec watermark local**, la décision watermark continue : l’empreinte au traitement (handled.cursor) est ce qui compte comme « traité » ;
//   si le contenu change ensuite (nouveau commentaire, réouverture, titre modifié), l’empreinte diffère et il faut réveiller.
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-ack-followup-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test, apply } = await import('../lib/index.js?ack-followup=' + Date.now())
const { issueCursor } = await import('../lib/rooms/data-provider.js')
const { DEFAULT_ACK_LABEL } = await import('../lib/watch.js')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

const issue = (n, over = {}) => ({
  number: n,
  title: 't' + n,
  body: '',
  state: 'open',
  user: { login: 'u' },
  labels: [],
  assignees: [],
  comments: 0,
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: '2026-12-01T00:00:00Z',
  ...over,
})

const ACKED = [{ name: DEFAULT_ACK_LABEL }]

function makeCtx() {
  const agent = { status: 'idle', followup: () => {} }
  return {
    tools: { register() {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

/** pollWithItems relit les éléments sur disque (détermination pause/suppression) ; chaque watcher doit d’abord être persisté. */
function makeEntry(id, over = {}) {
  const entry = {
    id,
    repo: 'o/r',
    provider: 'github',
    sessionId: 's1',
    intervalSec: 60,
    enabled: true,
    observe: false,
    ackLabel: DEFAULT_ACK_LABEL,
    batchLimit: 5,
    wakeTimes: [],
    history: [],
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
    watermarkVersion: 2,
    round: 1,
    obs: {},
    ...over,
  }
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

function captureWake(sent) {
  return (ctx, sessionId, text, onSettled) => {
    sent.push(text)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
}

/** Une ligne obs « traitée » : delivered et handled sont alignés sur le curseur au moment du traitement. */
function handledRow(cursor, round = 2) {
  return {
    cursor,
    delivered: { cursor, round: 1, at: '2026-12-01T00:00:00Z' },
    handled: { cursor, round, at: '2026-12-01T00:00:00Z' },
    retries: 0,
    round,
  }
}

test('Déjà ack et pas de watermark local : seule une base est établie, pas de re-signalement de l’historique (changement de machine)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const entry = makeEntry('o/ack1#s1')
  const item = issue(9, { labels: ACKED })

  await __test.pollWithItems(ctx, entry, 60000, parsed([item]), null, { wake: captureWake(sent) })
  await wait(30)

  assert.equal(sent.length, 0, 'Un nouveau watcher voyant un élément déjà ack dans l’historique ne doit pas réveiller')
  assert.ok(entry.obs['issue:9'], 'Mais il doit établir la base, sinon le prochain tour le retraiterait comme une première occurrence')
  assert.equal(entry.filterCounts['déjà traité'], 1, 'La raison « déjà traité » doit quand même apparaître dans le filtrage (explicabilité)')
})

test('Déjà ack et watermark inchangé : pas de réveil (pas deux fois le même appel pour la même version)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const item = issue(11, { labels: ACKED, comments: 2 })
  const cursor = issueCursor(item, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/ack2#s1', { obs: { 'issue:11': handledRow(cursor) } })

  await __test.pollWithItems(ctx, entry, 60000, parsed([item]), null, { wake: captureWake(sent) })
  await wait(30)

  assert.equal(sent.length, 0, 'Rien n’a changé après l’ack : ne plus rappeler')
  assert.equal(entry.filterCounts['déjà traité'], 1)
})

test('Déjà ack mais nouveau commentaire de l’autre partie : réveil (c’est le scénario qui était perdu)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  // L’empreinte au traitement était comments=2 ; l’autre partie a commenté à nouveau, le compteur passe à 3
  const before = issue(12, { labels: ACKED, comments: 2 })
  const after = issue(12, { labels: ACKED, comments: 3 })
  const entry = makeEntry('o/ack3#s1', {
    obs: { 'issue:12': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, { wake: captureWake(sent) })
  await wait(30)

  assert.equal(sent.length, 1, 'Un nouveau commentaire après la pose de l’étiquette « traité » doit pouvoir réveiller')
  assert.match(sent[0], /#12/, sent[0])
})

test('Déjà ack mais rouvert : réveil (le « faire » d’avant peut être périmé)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const before = issue(13, { labels: ACKED })
  const after = issue(13, { labels: ACKED, state_reason: 'reopened' })
  const entry = makeEntry('o/ack4#s1', {
    obs: { 'issue:13': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, { wake: captureWake(sent) })
  await wait(30)

  assert.equal(sent.length, 1, 'La réouverture est une vraie nouvelle activité')
})

test('L’étiquette ack elle-même n’entre pas dans l’empreinte : la poser / la retirer n’est pas traité comme une nouvelle activité', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  // L’empreinte au traitement était « sans étiquette ack » ; ensuite on pose nous-mêmes l’étiquette (écriture de watch_ack)
  const before = issue(14, { labels: [] })
  const after = issue(14, { labels: ACKED })
  const entry = makeEntry('o/ack5#s1', {
    obs: { 'issue:14': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, { wake: captureWake(sent) })
  await wait(30)

  // C’est une contrainte dure du design watermark v2 (docs/architecture.fr.md § un) : « les écritures
  // de l’ack ne redeviennent pas une nouvelle activité ». labelNames exclut ackLabel de l’empreinte
  // précisément pour le tenir — sinon chaque watch_ack suivrait d’un auto-réveil au tour suivant.
  assert.equal(sent.length, 0, 'L’ajout ou le retrait de l’étiquette ack ne doit pas être traité comme une nouvelle activité')
  assert.equal(entry.filterCounts['déjà traité'], 1, 'Quand l’étiquette est là, il faut le journaliser')
})

test('Cas inverse : le comportement des éléments non ack reste inchangé (watermark inchangé → pas d’appel ; commentaire modifié → appel)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const item = issue(15, { comments: 1 })
  const cursor = issueCursor(item, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/ack6#s1', { obs: { 'issue:15': handledRow(cursor) } })

  await __test.pollWithItems(ctx, entry, 60000, parsed([item]), null, { wake: captureWake(sent) })
  await wait(30)
  assert.equal(sent.length, 0, 'Pas de changement → pas d’appel (comme avant la modification)')

  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(15, { comments: 2 })]), null, { wake: captureWake(sent) })
  await wait(30)
  assert.equal(sent.length, 1, 'Avec changement, il faut toujours rappeler (on ne doit pas casser ce cas en modifiant la logique ack)')
})