// Régression en vrai du 2026-11-20 : la troncature batchLimit + un ack qui pousse le watermark global avalent pour toujours les « N autres » (N autres entrées).
//
// Scene (iJetLi/dsh-providers-hub) : un cycle avec 5 changements, cette veille a batchLimit=2 ⇒ le corps ne liste que
// #134 / #133, et #131 n’apparaît que dans la ligne « (3 autres : #132 #131 #130) ». Une fois #133 traité,
// watch_ack pousse le cursor global à l’instant (17:30), alors que le updated_at de #131 est 13:09 et
// qu’il n’est ni dans seen ni dans pending ⇒ chaque tour suivant, partitionItems prend le cursor comme baseline,
// la PR #131 n’a plus jamais été réveillée ni étiquetée.
//
// Les deux verrous sont nécessaires :
//   1. quand le réveil réussit, pending enregistre **tous les fresh** (y compris les entrées qui n’apparaissent que dans « autres ») —
//      ce sont les promesses de « traiter ce lot puis revenir » ; on ne peut pas reposer sur un seul verrou, « le watermark ne bouge pas ce cycle » ;
//   2. watch_ack ne pousse le cursor global qu’après le vidage de pending — quand il reste du travail dans la file,
//      le watermark est le floor partagé par tout le dépôt : le pousser revient à juger comme anciennes les entrées non listées.
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-unlisted-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test, apply } = await import('../lib/index.js')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })
const issue = (n, updatedAt) => ({
  number: n,
  title: 't' + n,
  state: 'open',
  user: { login: 'u' },
  labels: [],
  assignees: [],
  comments: 0,
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: updatedAt,
})

function makeCtx(tools) {
  const agent = { status: 'idle', followup: () => {} }
  return {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

/** pollWithItems relit les entrées sur le disque (jugement pause/suppression) : chaque veille doit donc d’abord être écrite sur le disque. */
function persist(entry) {
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

function makeEntry(id, repo, over = {}) {
  return persist({
    id,
    repo,
    provider: 'github',
    sessionId: 's1',
    intervalSec: 60,
    enabled: true,
    observe: false,
    seen: {},
    lastReported: {},
    cursor: '2026-11-19T22:00:00.000Z',
    batchLimit: 2,
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: true },
    priority: { reopened: true, comments: true, labels: true },
    ...over,
  })
}

function captureWake(sent) {
  return (ctx, sessionId, text, onSettled) => {
    sent.push(text)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
}

const ITEMS = () => [
  issue(134, '2026-11-20T14:31:52.000Z'),
  issue(133, '2026-11-20T13:22:37.000Z'),
  issue(132, '2026-11-20T13:22:12.000Z'),
  issue(131, '2026-11-20T13:09:06.000Z'),
  issue(130, '2026-11-20T09:06:59.000Z'),
]

test('Dans un lot v2, les entrées non listées continuent d’être livrées après l’ack sans dépendre de pending', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  apply(ctx)
  const entry = makeEntry('o/r#s1', 'o/r')

  await __test.pollWithItems(ctx, entry, 60000, parsed(ITEMS()), null, { wake: captureWake(sent) })
  await wait(60)

  assert.equal(sent.length, 1, 'doit vraiment avoir été envoyé une fois')
  assert.match(sent[0], /3 autres : #132 #131 #130/, 'forme de la scene réelle : #131 n’est que dans la ligne « autres »')
  assert.deepEqual(Object.keys(entry.obs || {}).sort(), ['issue:133', 'issue:134'], 'seules les entrées du corps soumettent delivered')
  assert.equal(entry.obs['issue:131'], undefined, '#131 non listé ne doit pas être livré en avance')

  // la session traite #133 du corps : étiquette + ack.
  const ack = tools.find((tool) => tool.name === 'watch_ack')
  assert.ok(ack, 'watch_ack doit être enregistré')
  const acked = JSON.parse(await ack.execute({ repo: 'o/r', numbers: 133, format: 'json' }))
  assert.equal(acked.ok, true, JSON.stringify(acked))

  const afterAck = __test.readState().watchers['o/r#s1']
  assert.equal(
    afterAck.cursor,
    '2026-11-19T22:00:00.000Z',
    'il reste 4 entrées non traitées dans la file : le cursor ne doit pas être poussé à l’instant de l’ack (sinon le 13:09 de #131 resterait pour toujours sous le watermark)',
  )

  // cycle suivant : plus rien de nouveau sur GitHub, #131 tronqué doit revenir dans le corps.
  await __test.pollWithItems(ctx, afterAck, 60000, parsed(ITEMS()), null, { wake: captureWake(sent) })
  await wait(60)

  assert.equal(sent.length, 2, 'le deuxième cycle doit réveiller une fois de plus')
  assert.match(sent[1], /#131 \[ouvert\]/, '#131 qui ne figurait au cycle précédent que dans « autres » doit réapparaître dans une ligne du corps, sinon c’est le silence permanent')
})

test('v2 natif : obs ne soumet que les entrées du corps, les entrées non listées continuent d’être livrées au cycle suivant', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  apply(ctx)
  const entry = makeEntry('o/native#s1', 'o/native', { watermarkVersion: 2, round: 0, obs: {}, pending: {} })

  await __test.pollWithItems(ctx, entry, 60000, parsed(ITEMS()), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(entry.watermarkVersion, 2)
  assert.equal(entry.obs['issue:134'].delivered.cursor.startsWith('h:'), true)
  assert.equal(entry.obs['issue:131'], undefined, 'une entrée non listée ne doit pas écrire delivered en avance')

  await __test.pollWithItems(ctx, entry, 60000, parsed(ITEMS()), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 2)
  assert.match(sent[1], /#131 \[ouvert\]/)
  assert.ok(entry.obs['issue:131'].delivered, 'ce n’est qu’après le deuxième cycle que #131 soumet delivered')
})

test('l’ack ne touche pas au watermark global : il ne le pousse pas même si la file est vide (évite de juger comme anciennes les entrées non listées de la même page)', async () => {
  const tools = []
  const ctx = makeCtx(tools)
  apply(ctx)
  makeEntry('o/clean#s1', 'o/clean', { pending: {} })

  const ack = tools.find((tool) => tool.name === 'watch_ack')
  const out = JSON.parse(await ack.execute({ repo: 'o/clean', numbers: 9, format: 'json' }))
  assert.equal(out.ok, true, JSON.stringify(out))

  const live = __test.readState().watchers['o/clean#s1']
  assert.equal(
    live.cursor,
    '2026-11-19T22:00:00.000Z',
    'ack est une action unitaire ; le watermark qu’il doit écrire, c’est seen ; le cursor global est poussé par le polling quand « tout le lot est listé »',
  )
  assert.equal(live.seen['9'], out.at, 'seen[9] doit avancer jusqu’à l’instant de cet ack (c’est lui qui empêche l’auto-réveil)')
})

test('quand le réveil est bloqué par la limite horaire (pending vide), l’ack non plus ne doit pas avaler toute la page', async () => {
  const tools = []
  const ctx = makeCtx(tools)
  apply(ctx)
  // cycle précédent bloqué par cap-watcher : aucun fresh consommé, pending est donc vide.
  makeEntry('o/capped#s1', 'o/capped', { pending: {}, maxWakesPerHour: 1, wakeTimes: [Date.now()] })

  const ack = tools.find((tool) => tool.name === 'watch_ack')
  const out = JSON.parse(await ack.execute({ repo: 'o/capped', numbers: 9, format: 'json' }))
  assert.equal(out.ok, true, JSON.stringify(out))

  const live = __test.readState().watchers['o/capped#s1']
  assert.equal(live.cursor, '2026-11-19T22:00:00.000Z', 'aucune entrée en attente ≠ cette page a déjà été consommée')
})

test('les updates absorbées par la période de cooldown n’écrivent que seen et ne doivent pas pousser le cursor global (sinon les entrées plus anciennes de la même page sont sautées)', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  apply(ctx)
  const entry = makeEntry('o/absorb#s1', 'o/absorb', {
    cursor: '2026-11-20T11:00:00.000Z',
    batchLimit: 1,
  })

  // tour 1 : A et X sont tous deux nouveaux, mais batchLimit=1 ne liste que A — listed<fresh, le cursor ne bouge pas.
  const r1 = [issue(1, '2026-11-20T12:00:00.000Z'), issue(3, '2026-11-20T11:50:00.000Z')]
  await __test.pollWithItems(ctx, entry, 60000, parsed(r1), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 1, 'le tour 1 ne réveille que A')
  assert.equal(entry.cursor, '2026-11-20T11:00:00.000Z', 'quand listed<fresh, le cursor ne doit pas bouger')

  // tour 2 : A se met à jour à nouveau dans la fenêtre de cooldown de 180 s → absorbed ; Y prend la place unique, X reste en overflow.
  const r2 = [
    issue(1, '2026-11-20T12:05:00.000Z'),
    issue(2, '2026-11-20T12:02:00.000Z'),
    issue(3, '2026-11-20T11:50:00.000Z'),
  ]
  await __test.pollWithItems(ctx, entry, 60000, parsed(r2), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 2, 'le tour 2 réveille Y')
  assert.equal(
    entry.cursor,
    '2026-11-20T11:00:00.000Z',
    'ce qui est absorbé, c’est la mise à jour de A lui-même : seul seen[A] a le droit d’être écrit ; le cursor ne doit pas être levé jusqu’à 12:05 — cela jugerait X, plus ancien, comme ancienne',
  )

  // tour 3 : A/Y sont tous deux bloqués par seen, X doit redevenir fresh (avant le correctif, il était avalé par le cursor d’un absorbed).
  await __test.pollWithItems(ctx, entry, 60000, parsed(r2), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 3, 'le tour 3 doit réveiller X')
  assert.match(sent[2], /#3 \[ouvert\]/, 'X, plus ancien sur la même page, ne doit pas être avalé par le cursor poussé par un absorbed')
})