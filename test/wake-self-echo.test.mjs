// Garde « auto-écho » (2026-12-01, cas terrain utilisateur : après l’acquittement, on
// était quand même réveillé par nos propres commentaires).
//
// Cas terrain : le traitement d’une issue se termine par « réponse en commentaire +
// étiquette ». Si l’**ordre** de ces deux étapes est watch_ack d’abord, réponse GitHub
// ensuite, le nombre de commentaires change (2 → 3) ⇒ le compteur comments d’`issueCursor()`
// change ⇒ l’empreinte change ⇒ handled.cursor ≠ curseur courant ⇒ la salle de décision
// tranche fresh ⇒ elle nous réveille aussitôt ; réveillé, on commente encore ⇒ boucle
// infinie.
//
// Critère : « l’auteur du dernier commentaire est nous-mêmes » ⇒ la version courante est
// celle qu’on a traitée, verdict handled. Inverse : le dernier est de l’autre ⇒ réveil
// normal ; commentaires introuvables ⇒ réveil conservé (mieux vaut un réveil de trop que
// le silence).
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-wake-self-echo-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test, apply } = await import('../lib/index.js?wake-self-echo=' + Date.now())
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
  labels: [{ name: DEFAULT_ACK_LABEL }],
  assignees: [],
  comments: 0,
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: '2026-12-01T00:00:00Z',
  ...over,
})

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

/** Une ligne obs « traitée » : delivered et handled sont tous deux alignés sur le curseur du moment de l’acquittement. */
function handledRow(cursor, round = 2) {
  return {
    cursor,
    delivered: { cursor, round: 1, at: '2026-12-01T00:00:00Z' },
    handled: { cursor, round, at: '2026-12-01T00:00:00Z' },
    retries: 0,
    round,
  }
}

/** Injecte un faux « récupère le dernier commentaire » : ne pose lastComment que sur le premier élément. */
function fakeLastComment(info) {
  const calls = []
  const fn = async (repo, items) => {
    calls.push(items.map((item) => item.number))
    if (info) items[0].lastComment = { login: info.self ? 'me' : 'peer', at: info.at || '2026-12-01T01:00:00Z', self: info.self, images: [] }
  }
  fn.calls = calls
  return fn
}

test('Après l’acquittement, nous répondons nous-mêmes en commentaire : pas de réveil (c’est exactement « être réveillé par ses propres commentaires »)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  // Au moment de l’acquittement : comments=2
  const before = issue(9, { comments: 2 })
  // Maintenant : nous avons répondu à notre tour → comments=3, l’auteur du dernier commentaire est nous-mêmes
  const after = issue(9, { comments: 3, updated_at: '2026-12-01T01:00:00Z' })
  const entry = makeEntry('o/echo1#s1', {
    obs: { 'issue:9': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })
  const lastComment = fakeLastComment({ self: true })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, {
    wake: captureWake(sent), fetchLastComments: lastComment,
  })
  await wait(30)

  assert.equal(sent.length, 0, 'Notre propre réponse en commentaire ne doit pas nous réveiller : ' + (sent[0] || ''))
  assert.equal(lastComment.calls.length, 1, 'Le dernier commentaire doit être sondé une fois')
  assert.equal(entry.filterCounts['déjà traité'], 1, 'La comptabilisation doit quand même avoir lieu')
})

const oldSelf = { self: true, at: '2026-11-30T23:00:00Z' }
const renamed = { title: 'Nouveau titre' }
const metadataChanges = [
  ['renommage, dernier commentaire personnel', {}, renamed, oldSelf],
  ['renommage, dernier commentaire tiers', {}, renamed, { ...oldSelf, self: false }],
  ['réouverture, dernier commentaire personnel', { state: 'closed', state_reason: 'completed' }, { state: 'open', state_reason: 'reopened' }, oldSelf],
  ['renommage et nouveau commentaire personnel au même poll', {}, { ...renamed, comments: 3 }, { self: true }],
]
for (const [index, [name, previous, changes, lastComment]] of metadataChanges.entries()) {
  test('#99 en observation : ' + name, async () => {
    const ctx = makeCtx()
    apply(ctx)
    const before = issue(9, { comments: 2, ...previous })
    const after = { ...before, ...changes, updated_at: '2026-12-01T01:00:00Z' }
    const ackedCursor = issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })
    const entry = makeEntry('o/echo-observe-' + index + '#s1', {
      observe: true,
      round: 2,
      obs: { 'issue:9': handledRow(ackedCursor) },
    })
    const sent = []

    await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, {
      wake: captureWake(sent), fetchLastComments: fakeLastComment(lastComment),
    })

    assert.equal(entry.deferReason, 'observe', 'La modification indépendante doit être détectée')
    assert.deepEqual(entry.history.map(({ reason, numbers }) => ({ reason, numbers })), [{ reason: 'observe', numbers: [9] }])
    assert.equal(entry.obs['issue:9'].cursor, issueCursor(after, { ackLabel: DEFAULT_ACK_LABEL }))
    assert.deepEqual(sent, [])
  })
}

test('Inverse : quand l’autre répond en commentaire, réveil normal (la garde ne doit pas l’avaler)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const before = issue(9, { comments: 2 })
  const after = issue(9, { comments: 3 })
  const entry = makeEntry('o/echo2#s1', {
    obs: { 'issue:9': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: false }),
  })
  await wait(30)

  assert.equal(sent.length, 1, 'La réponse de l’autre doit réveiller (l’acquittement ne met pas fin à la discussion)')
})

test('Inverse : si le dernier commentaire est introuvable, le réveil est conservé (mieux vaut un réveil de trop que le silence)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const before = issue(9, { comments: 2 })
  const after = issue(9, { comments: 3 })
  const entry = makeEntry('o/echo3#s1', {
    obs: { 'issue:9': handledRow(issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })) },
  })
  // info=null → pas d’écriture de lastComment (forme d’une sonde en échec / sans permission)
  const probe = fakeLastComment(null)

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, {
    wake: captureWake(sent), fetchLastComments: probe,
  })
  await wait(30)

  assert.equal(sent.length, 1, 'Un échec de sonde ne doit pas devenir une perte de message silencieuse')
})

test('Sans acquittement (delivered seulement), notre propre réponse en commentaire ne réveille pas non plus', async () => {
  /**
   * ⚠ **Ce cas est un renversement sémantique du 2026-12-06, pas un relâchement
   * d’assertion.**
   *
   * En 2.0.8, on assertait ici « doit réveiller 1 fois », au motif que « la garde ne
   * regarde que handled : pas d’acquittement = pas de marquage comme traité ». Le terrain
   * a démenti cette prémisse : l’ordre le plus courant est **répondre d’abord, ne
   * s’occuper de l’acquittement que plus tard** (l’acquittement est même parfois oublié),
   * si bien que les lignes dont `handled` est null contournaient totalement la garde,
   * formant la boucle mortelle « je commente → réveil → je recommente → nouveau réveil »
   * (trois échantillons terrain en commentaire de fin de fichier).
   *
   * Le critère a changé : **si le changement de cette version est écrit par nous-mêmes ⇒
   * ce n’est pas une nouvelle activité**, indépendamment de l’acquittement. Ce que ce cas
   * voulait encore protéger — « notre propre mise à jour du corps d’une issue ne doit pas
   * être silencieuse » — est couvert par un autre cas : quand le dernier commentaire est
   * **de l’autre**, réveil normal systématique (voir plus bas « dernier commentaire de
   * l’autre → réveil normal »). Le nombre d’assertions passe de 1 à 3 : la rigueur est
   * accrue.
   */
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const before = issue(9, { comments: 2 })
  const after = issue(9, { comments: 3 })
  const deliveredCursor = issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/echo4#s1', {
    obs: {
      'issue:9': {
        cursor: deliveredCursor,
        delivered: { cursor: deliveredCursor, round: 1, at: '2026-12-01T00:00:00Z' },
        handled: null,
        retries: 0,
        round: 1,
      },
    },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([after]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: true }),
  })
  await wait(30)

  assert.equal(sent.length, 0, 'Même sans handled, la garde s’applique : notre propre réponse n’est pas une nouvelle activité')
  assert.equal(entry.obs['issue:9'].delivered.cursor, deliveredCursor, 'delivered ne doit pas être réécrit')
  assert.equal(entry.obs['issue:9'].handled, null, 'Ne doit pas se faire passer pour handled')
})
// ─────────────────────────────────────────────────────────────────────────────
// Défaut terrain du 2026-12-06 : la garde ne couvrait que les lignes « déjà acquittées »,
// les lignes « délivrées sans acquittement » la contournaient totalement.
//
// État terrain (~/.dsh/state/session-superagent/watchers.json) :
//   magpie-monkeycode issue:10  delivered=r6  handled=null  retries=1
//   magpie-croli     issue:4    delivered=r10 handled=null  retries=1
//   magpie-croli     issue:9    delivered=r3  handled=null  retries=1
// Sur ces trois lignes, l’auteur du dernier commentaire est nous-mêmes (MYCF711) : « on a
// d’abord été réveillés, on a répondu, mais on n’a pas encore acquitté » — l’ordre de
// traitement le plus courant. La garde faisait ici `continue`, si bien qu’au moindre
// changement du compteur comments, la ligne repassait fresh, formant la boucle « je
// commente → réveil → je recommente → nouveau réveil » (cas signalé par l’utilisateur le
// 2026-12-06).
//
// Le critère ne change pas (le dernier changement de contenu est écrit par nous-mêmes ⇒
// ce n’est pas une nouvelle activité) ; seule la portée s’étend des « lignes traitées »
// aux « lignes déjà annoncées à la session » : avec handled, alignement sur la position
// handled ; avec delivered seulement, verdict unchanged pour ce tour (la salle de décision
// voit l’entrée `selfEcho`). L’invariant I4 reste prioritaire : `undelivered` (vestige
// de la migration v1, jamais délivré) est toujours réveillé normalement.

test('Forme terrain : delivered seul, sans acquittement, notre propre réponse ne réveille pas non plus (reproduction de monkeycode#10)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  // Au moment de la délivrance : comments=1 (celui de l’autre), nous n’avons pas encore acquitté
  const atDelivery = issue(10, { labels: [], comments: 1 })
  const deliveredCursor = issueCursor(atDelivery, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/echo5#s-deliv', {
    sessionId: 's-echo5',
    obs: {
      'issue:10': {
        cursor: deliveredCursor,
        delivered: { cursor: deliveredCursor, round: 1, at: '2026-12-05T21:54:57.806Z' },
        handled: null,
        retries: 1,
        round: 1,
      },
    },
  })
  // Maintenant : nous avons répondu nous-mêmes → comments=2, l’auteur du dernier commentaire est nous-mêmes
  const now = issue(10, { labels: [], comments: 2 })

  await __test.pollWithItems(ctx, entry, 60000, parsed([now]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: true }),
  })
  await wait(30)

  assert.equal(sent.length, 0, 'Delivered seul sans acquittement, notre propre réponse ne doit pas nous réveiller : ' + (sent[0] || ''))
  // Pas d’écriture d’état : delivered / handled sont conservés tels quels (la garde ne couvre que le curseur en mémoire pour ce tour)
  assert.equal(entry.obs['issue:10'].delivered.cursor, deliveredCursor, 'delivered ne doit pas être réécrit')
  assert.equal(entry.obs['issue:10'].handled, null, 'Ne doit pas se faire passer pour handled')
  // Explicable : la raison d’exclusion « propre commentaire » (auto-évaluation) doit être visible
  assert.equal(entry.filterCounts['propre commentaire'], 1, 'La raison d’exclusion doit être comptabilisée pour que l’utilisateur puisse comprendre « pourquoi pas de réveil »')
})

test('Forme terrain, inverse : delivered seul sans acquittement et dernier commentaire de l’autre → réveil normal', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const atDelivery = issue(10, { labels: [], comments: 1 })
  const deliveredCursor = issueCursor(atDelivery, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/echo6#s-deliv2', {
    sessionId: 's-echo6',
    obs: {
      'issue:10': {
        cursor: deliveredCursor,
        delivered: { cursor: deliveredCursor, round: 1, at: '2026-12-05T21:54:57.806Z' },
        handled: null,
        retries: 1,
        round: 1,
      },
    },
  })
  const now = issue(10, { labels: [], comments: 2 })

  await __test.pollWithItems(ctx, entry, 60000, parsed([now]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: false }),
  })
  await wait(30)

  assert.equal(sent.length, 1, 'La réponse de l’autre doit réveiller (la garde ne doit pas avaler le message)')
})

test('Forme terrain, inverse : delivered seul sans acquittement et sonde en échec → réveil conservé (mieux vaut un réveil de trop)', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const atDelivery = issue(10, { labels: [], comments: 1 })
  const deliveredCursor = issueCursor(atDelivery, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/echo7#s-deliv3', {
    sessionId: 's-echo7',
    obs: {
      'issue:10': {
        cursor: deliveredCursor,
        delivered: { cursor: deliveredCursor, round: 1, at: '2026-12-05T21:54:57.806Z' },
        handled: null,
        retries: 1,
        round: 1,
      },
    },
  })
  const now = issue(10, { labels: [], comments: 2 })

  await __test.pollWithItems(ctx, entry, 60000, parsed([now]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment(null),
  })
  await wait(30)

  assert.equal(sent.length, 1, 'Un échec de sonde ne doit pas devenir une perte de message silencieuse')
})

test('Séquence sur plusieurs tours : l’autre commente → je réponds (pas de réveil) → l’autre recommente (réveil requis)', async () => {
  // C’est la sémantique que ce correctif doit vraiment préserver : ne silencie que le
  // tour où « nous sommes le dernier intervenu », sans jamais avaler les commentaires
  // suivants de l’autre.
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const entry = makeEntry('o/echo8#s-deliv4', { sessionId: 's-echo8', obs: {} })

  // Tour 1 : commentaire de l’autre (comments=1) → réveil de première synchronisation annoncé
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(10, { labels: [], comments: 1 })]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: false }),
  })
  await wait(40)
  assert.equal(sent.length, 1, 'Le commentaire de l’autre doit réveiller')

  // Tour 2 : notre réponse (comments=1 → 2), le dernier est de nous → pas de réveil autorisé
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(10, { labels: [], comments: 2 })]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: true }),
  })
  await wait(40)
  assert.equal(sent.length, 1, 'Le tour où nous répondons nous-mêmes ne doit plus réveiller : ' + (sent[1] || ''))

  // Tour 3 : l’autre recommente (comments=2 → 3) → réveil obligatoire
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(10, { labels: [], comments: 3 })]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: false }),
  })
  await wait(40)
  assert.equal(sent.length, 2, 'Le re-commentaire de l’autre doit réveiller (la garde d’auto-évaluation ne doit pas l’avaler)')
})

test('Invariant I4 : undelivered (vestige de la migration v1, jamais délivré), notre propre réponse doit quand même réveiller', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const atDelivery = issue(10, { labels: [], comments: 1 })
  const cursor = issueCursor(atDelivery, { ackLabel: DEFAULT_ACK_LABEL })
  const entry = makeEntry('o/echo9#s-undeliv', {
    sessionId: 's-echo9',
    obs: {
      'issue:10': {
        cursor,
        delivered: { cursor, round: 1, at: '2026-12-05T21:54:57.806Z' },
        handled: null,
        retries: 0,
        round: 1,
        undelivered: true,
      },
    },
  })

  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(10, { labels: [], comments: 2 })]), null, {
    wake: captureWake(sent), fetchLastComments: fakeLastComment({ self: true }),
  })
  await wait(30)

  assert.equal(sent.length, 1, 'undelivered est un marqueur « réveil obligatoire » ; la garde d’auto-évaluation ne doit pas le remplacer')
})

test('Sondage par lots groupé par 10 : le nombre de requêtes est ceil(N/10), pas N (plafond après l’élargissement de la portée de la garde)', async () => {
  // Le plafond d’alias de buildCommentBatchQuery est de 10. Au-delà : « 10 variables
  // déclarées mais N paramètres passés » ⇒ erreur GraphQL et repli sur le REST élément par
  // élément (N requêtes). Après l’extension à « délivré sans acquittement », toutes les
  // lignes obs d’une veille peuvent arriver (14 lignes mesurées sur le terrain) : le
  // groupement est donc obligatoire.
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const obs = {}
  const items = []
  for (let n = 1; n <= 23; n += 1) {
    const before = issue(n, { labels: [], comments: 1 })
    const cursor = issueCursor(before, { ackLabel: DEFAULT_ACK_LABEL })
    obs['issue:' + n] = {
      cursor,
      delivered: { cursor, round: 1, at: '2026-12-05T21:54:57.806Z' },
      handled: null,
      retries: 1,
      round: 1,
    }
    items.push(issue(n, { labels: [], comments: 2 }))
  }
  const entry = makeEntry('o/echo10#s-chunk', { sessionId: 's-echo10', obs })
  const batches = []
  const probe = async (_repo, list) => {
    batches.push(list.length)
    for (const item of list) item.lastComment = { login: 'me', at: '2026-12-05T22:00:00Z', self: true, images: [] }
  }

  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent), fetchLastComments: probe })
  await wait(30)

  assert.deepEqual(batches, [10, 10, 3], '23 éléments doivent être répartis en 10 / 10 / 3, sans dépasser le plafond d’alias dans chaque groupe')
  assert.equal(sent.length, 0, 'Ce sont tous des commentaires de soi ⇒ pas le moindre réveil')
})
