import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-wake-queue-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '5'
process.env.DSH_SUPERAGENT_WAKE_QUEUE_RETRY_MS = '1000'

const { __test, apply } = await import('../lib/index.js')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeCtx(agent) {
  return {
    tools: { register: () => {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
    on() {},
  }
}

test.afterEach(() => __test.clearWakeQueues())

test('Quand la session est occupée, mise en file FIFO et livraison dans l’ordre une fois libre ; avant la livraison, le callback n’est pas un succès', async () => {
  const sent = []
  const agent = { status: 'running', followup: (msg) => sent.push(msg.content[0].text) }
  const ctx = makeCtx(agent)
  apply(ctx)
  const first = []
  const second = []
  __test.wakeMerged(ctx, 's1', 'Premier', (r) => first.push(r), 'k1')
  await wait(25)
  __test.wakeMerged(ctx, 's1', 'Deuxième', (r) => second.push(r), 'k2')
  await wait(25)

  assert.equal(sent.length, 0, 'Quand la session est occupée, followup ne doit pas être réellement appelé')
  assert.equal(__test.wakeQueueCount('s1', ctx), 2)
  assert.equal(first[0].ok, false, 'Être mis en file ne veut pas dire livré')
  assert.equal(first[0].queued, true)
  assert.match(first[0].reason, /Session occupée/)

  agent.status = 'idle'
  // flushWakeQueue est asynchrone : après le await, il faut encore attendre l’expiration de la
  // fenêtre de regroupement (WAKE_WINDOW_MS=5) pour que followup s’exécute réellement.
  await __test.flushWakeQueue(ctx, 's1')
  await wait(20)
  assert.deepEqual(sent, ['Premier'])
  assert.equal(__test.wakeQueueCount('s1', ctx), 1)
  await __test.flushWakeQueue(ctx, 's1')
  await wait(20)
  assert.deepEqual(sent, ['Premier', 'Deuxième'], 'L’ordre FIFO doit être préservé')
  assert.equal(__test.wakeQueueCount('s1', ctx), 0)
  assert.equal(first[1].ok, true, 'Le callback de succès n’intervient qu’après un envoi réel')
  assert.equal(second[1].ok, true)
})

test('Un même événement repollé ne compte qu’une fois en file ; des événements différents ne s’avalent pas mutuellement', async () => {
  const agent = { status: 'running', followup: () => { throw new Error('ne doit pas être envoyé') } }
  const ctx = makeCtx(agent)
  __test.wakeMerged(ctx, 's1', 'Même événement', () => {}, 'same-key')
  await wait(25)
  __test.wakeMerged(ctx, 's1', 'Même événement', () => {}, 'same-key')
  await wait(25)
  assert.equal(__test.wakeQueueCount('s1', ctx), 1, 'Une même queueKey ne doit pas être mise en file deux fois')
  __test.wakeMerged(ctx, 's1', 'Autre événement', () => {}, 'other-key')
  await wait(25)
  assert.equal(__test.wakeQueueCount('s1', ctx), 2)
})

test('Une nouvelle instance n’envoie pas par erreur la file de l’ancienne', async () => {
  const sent = []
  const oldCtx = makeCtx({ status: 'running', followup: () => {} })
  __test.wakeMerged(oldCtx, 's1', 'Ancienne instance', () => {}, 'old')
  await wait(25)
  const newCtx = makeCtx({ status: 'idle', followup: (msg) => sent.push(msg.content[0].text) })
  __test.wakeMerged(newCtx, 's1', 'Nouvelle instance', () => {}, 'new')
  await wait(25)
  assert.deepEqual(sent, ['Nouvelle instance'], 'La nouvelle instance n’envoie que ses propres messages')
  assert.equal(__test.wakeQueueCount('s1', oldCtx), 1, 'La file de l’ancienne instance reste indépendante')
  assert.equal(__test.wakeQueueCount('s1', newCtx), 0)
})

test('Deux flush concurrent : un seul envoi, un seul règlement (revue, gravité high)', async () => {
  const sent = []
  let settledCalls = 0
  const agent = { status: 'running', followup: (msg) => sent.push(msg.content[0].text) }
  const ctx = makeCtx(agent)
  apply(ctx)
  // Le callback de règlement reçoit d’abord ok:false une fois (mise en file), puis ok:true une
  // fois (livraison réelle) ; en cas de renvoi, ok:true apparaîtrait deux fois — on ne compte
  // donc que le passage réussi.
  __test.wakeMerged(ctx, 's1', 'Premier', (r) => { if (r && r.ok === true) settledCalls += 1 }, 'k1')
  await wait(25)
  assert.equal(__test.wakeQueueCount('s1', ctx), 1)

  agent.status = 'idle'
  // Le flush déclenché par le minuteur et celui déclenché par le poll peuvent être simultanément
  // en vol ; lire tous les deux queue.items[0] provoquerait un renvoi en double et un double
  // règlement (revue : sent=2 / successfulSettlements=2 en pratique).
  const p1 = __test.flushWakeQueue(ctx, 's1')
  const p2 = __test.flushWakeQueue(ctx, 's1')
  assert.equal(p1, p2, 'Le second flush doit réutiliser la même Promise, sans lire chacun son tour la tête de file')
  await Promise.all([p1, p2])
  await wait(20)

  assert.deepEqual(sent, ['Premier'], 'Un seul envoi réel est autorisé')
  assert.equal(settledCalls, 1, 'Un seul règlement est autorisé')
  assert.equal(__test.wakeQueueCount('s1', ctx), 0)
})

test('Le règlement busy n’écrit pas lastError (revue, gravité medium)', async () => {
  const { planWakeSettlement } = await import('./fixtures/legacy-plan.mjs')
  const entry = { lastWakeCount: 2 }
  const out = planWakeSettlement(entry, {
    ok: false,
    reason: 'Sous-tâches en cours : 1. La session sera réveillée après leur exécution.',
    busy: true,
    fresh: [{ number: 7, updated_at: '2026-11-13T00:00:00.000Z' }],
    baseMs: 60000,
  })
  assert.equal(out.error, null, 'Une mise en file normale n’est pas une panne : elle ne doit pas être écrite dans lastError')
  assert.equal(out.deferReason, 'busy')
  assert.equal(out.bumpBackoff, false, 'busy ne doit pas déclencher de backoff')
  assert.equal(out.lastWakeCount, 2, 'Le nombre du précédent lot de réveils réussis est conservé')
})
