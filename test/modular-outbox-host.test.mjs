import assert from 'node:assert/strict'
import test from 'node:test'

import {
  OutboxCasConflictError,
  createOutboxState,
} from '../lib/rooms/outbox.js'
import {
  createModularOutboxCommit,
  createModularOutboxHost,
} from '../lib/rooms/modular-outbox-host.js'

const T0 = '2026-11-21T12:00:00.000Z'
const later = (ms) => new Date(Date.parse(T0) + ms).toISOString()
const draft = (id, ticketId = 'ticket:a') => ({ id, ticketId, channel: { repo: 'o/r', number: 1 }, body: `body:${id}` })
const record = (id, fields = {}) => ({
  id,
  ticketId: 'ticket:a',
  channel: { repo: 'o/r', number: 1 },
  body: `body:${id}`,
  status: 'pending',
  attempts: 0,
  nextAt: T0,
  createdAt: T0,
  updatedAt: T0,
  ...fields,
})

function modularStore(initial = {}) {
  let current = { modularVersion: 0, outbox: [], ...initial }
  const calls = []
  return {
    calls,
    get current() { return current },
    replace(state) { current = state },
    async readState() { return current },
    async commitModularState(expectedVersion, mutate) {
      calls.push({ expectedVersion, mutate })
      if (current.modularVersion !== expectedVersion) {
        return {
          ...current,
          writeError: { code: 'MODULAR_CAS_CONFLICT', message: `modular state CAS conflict: expected ${expectedVersion}` },
        }
      }
      current = { ...mutate(current), modularVersion: expectedVersion + 1 }
      delete current.writeError
      return current
    },
  }
}

function hostFor(store, send = async () => ({ ok: true }), options = {}) {
  return createModularOutboxHost({
    readState: store.readState,
    commitModularState: store.commitModularState,
    send,
    ...options,
  })
}

test('modular-outbox-host : commit adapté à true/{ok:true}/merged et false/{ok:false}/anomalie CAS', async () => {
  const expected = createOutboxState({ revision: 4 })
  const next = createOutboxState({ revision: 5, outbox: [record('one')] })
  const successes = [true, { ok: true }, { modularVersion: 5 }]
  const conflicts = [
    false, { ok: false },
    { modularVersion: 6, writeError: { code: 'MODULAR_CAS_CONFLICT', message: 'modular state CAS conflict' } },
    { writeError: { code: 'MODULAR_CAS_CONFLICT' } },
    { writeError: { message: 'modular state CAS conflict' } },
    { writeError: { message: 'Conflit CAS dans la boîte d’envoi à la révision 4.' } },
  ]

  for (const receipt of [...successes, ...conflicts]) {
    let expectedVersion = null
    const commit = createModularOutboxCommit({
      async commitModularState(version, mutate) {
        expectedVersion = version
        const merged = mutate({ modularVersion: 4, outbox: [], tickets: { kept: true } })
        assert.equal(merged.outbox[0].id, 'one')
        assert.deepEqual(merged.tickets, { kept: true })
        return receipt
      },
    })
    assert.equal(await commit(next, expected), successes.includes(receipt))
    assert.equal(expectedVersion, 4)
  }

  const thrownConflict = createModularOutboxCommit({
    async commitModularState() {
      const error = new Error('modular state CAS conflict')
      error.code = 'MODULAR_CAS_CONFLICT'
      throw error
    },
  })
  assert.equal(await thrownConflict(next, expected), false)

  const diskFailure = createModularOutboxCommit({
    async commitModularState() {
      return { modularVersion: 4, writeError: { message: 'disk full' } }
    },
  })
  await assert.rejects(() => diskFailure(next, expected), /disk full/)
})

test('modular-outbox-host : conflit CAS relu et réessayé de façon bornée, les autres champs modulaires ne sont pas écrasés', async () => {
  const store = modularStore({ locale: 'zh' })
  const originalCommit = store.commitModularState
  let calls = 0
  store.commitModularState = async (expectedVersion, mutate) => {
    calls += 1
    if (calls <= 2) {
      store.replace({ ...store.current, modularVersion: store.current.modularVersion + 1, locale: calls === 1 ? 'en' : 'zh' })
      return {
        ...store.current,
        writeError: { code: 'MODULAR_CAS_CONFLICT', message: 'modular state CAS conflict' },
      }
    }
    return originalCommit(expectedVersion, mutate)
  }
  const host = hostFor(store)
  const added = await host.enqueue(draft('retried'), { at: T0 })
  assert.equal(added.status, 'enqueued')
  assert.equal(added.state.revision, 3)
  assert.equal(calls, 3)
  assert.equal(store.current.outbox[0].id, 'retried')
  assert.equal(store.current.locale, 'zh')

  let rejectedCalls = 0
  const rejecting = {
    async readState() { return { modularVersion: 0, outbox: [] } },
    async commitModularState() { rejectedCalls += 1; return { ok: false } },
  }
  const bounded = hostFor(rejecting, undefined, { maxCasRetries: 2 })
  await assert.rejects(
    () => bounded.enqueue(draft('never'), { at: T0 }),
    (error) => error instanceof OutboxCasConflictError && error.code === 'OUTBOX_CAS_CONFLICT',
  )
  assert.equal(rejectedCalls, 3, 'Doit s’arrêter après la première tentative plus deux réessais')
})

test('modular-outbox-host : le backoff d’échec de flush préserve le FIFO du Ticket, les autres Tickets continuent et conservent leur accusé', async () => {
  const store = modularStore()
  const sentCalls = []
  let firstA = true
  const host = hostFor(store, async (message) => {
    sentCalls.push(message.id)
    if (message.id === 'a1' && firstA) {
      firstA = false
      return undefined
    }
    return { ok: true, cursor: `post:${message.id}`, executor: { receipt: `executor:${message.id}` } }
  })
  await host.enqueue(draft('a1', 'ticket:a'), { at: T0 })
  await host.enqueue(draft('a2', 'ticket:a'), { at: T0 })
  await host.enqueue(draft('b1', 'ticket:b'), { at: T0 })

  const first = await host.flush({ at: T0, baseDelayMs: 1000 })
  assert.equal(first.status, 'failed')
  assert.equal(first.sent, 1)
  assert.equal(first.failed, 1)
  assert.deepEqual(sentCalls, ['a1', 'b1'], 'Le backoff de a1 bloque a2, mais pas b1')
  assert.equal(first.results[0].error, 'L’envoi n’a pas été confirmé.')
  assert.equal(first.results[1].receipt.cursor, 'post:b1')
  assert.equal(first.results[1].receipt.executor.receipt, 'executor:b1')
  assert.equal(first.nextAt, later(1000))
  let messages = (await host.read()).outbox
  assert.equal(messages.find((message) => message.id === 'a1').status, 'failed')
  assert.equal(messages.find((message) => message.id === 'a1').nextAt, later(1000))
  assert.equal(messages.find((message) => message.id === 'a2').status, 'pending')
  assert.equal(messages.find((message) => message.id === 'b1').status, 'sent')

  const second = await host.flush({ at: later(1000), baseDelayMs: 1000 })
  assert.equal(second.status, 'sent')
  assert.equal(second.sent, 2)
  assert.deepEqual(sentCalls, ['a1', 'b1', 'a1', 'a2'])
  messages = (await host.read()).outbox
  assert.equal(messages.find((message) => message.id === 'a1').attempts, 2)
  assert.ok(messages.every((message) => message.status === 'sent'))
})

test('modular-outbox-host : premier flush recover→claim→send→settle, l’accusé alreadySent règle directement sans réécrire le distant', async () => {
  const store = modularStore({
    modularVersion: 7,
    outbox: [record('remote-id', { status: 'sending', attempts: 1 })],
  })
  const remoteMarkers = new Set(['remote-id'])
  let externalWrites = 0
  let claimedAttempts = null
  const host = hostFor(store, async (message) => {
    claimedAttempts = message.attempts
    if (remoteMarkers.has(message.id)) return { alreadySent: true, remoteMarker: message.id }
    externalWrites += 1
    remoteMarkers.add(message.id)
    return { ok: true }
  })

  const flushed = await host.flush({ at: later(10) })
  assert.equal(flushed.recovery.status, 'recovered')
  assert.deepEqual(flushed.recoveredIds, ['remote-id'])
  assert.equal(claimedAttempts, 2)
  assert.equal(externalWrites, 0)
  assert.equal(flushed.sent, 1)
  assert.equal(flushed.alreadySent, 1)
  assert.equal(flushed.results[0].status, 'sent')
  assert.equal(flushed.results[0].alreadySent, true)
  assert.equal(flushed.results[0].receipt.remoteMarker, 'remote-id')
  const message = (await host.read()).outbox[0]
  assert.equal(message.status, 'sent')
  assert.equal(message.attempts, 2)
})

test('modular-outbox-host : les accusés tardifs de succès/échec portent tous la barrière attempts, sans écraser la nouvelle tentative', async (t) => {
  for (const outcome of ['success', 'failure']) {
    await t.test(outcome, async () => {
      const store = modularStore()
      const host = hostFor(store, async () => {
        const current = store.current.outbox[0]
        // Simuler un autre exécuteur qui a déjà recover et re-claimé ; l’ancien accusé ne revient que maintenant.
        store.replace({
          ...store.current,
          modularVersion: store.current.modularVersion + 2,
          outbox: [{ ...current, status: 'sending', attempts: 2, nextAt: later(20), updatedAt: later(20) }],
        })
        if (outcome === 'failure') throw new Error('late failure')
        return { ok: true }
      })
      await host.enqueue(draft('fence'), { at: T0 })
      const flushed = await host.flush({ at: T0, baseDelayMs: 0 })
      assert.equal(flushed.stale, 1)
      assert.equal(flushed.sent, 0)
      assert.equal(flushed.failed, 0)
      assert.equal(flushed.results[0].status, 'stale')
      assert.equal(store.calls.length, 2, 'Un stale settle/retry ne doit plus commit')
      const current = store.current.outbox[0]
      assert.equal(current.status, 'sending')
      assert.equal(current.attempts, 2)
    })
  }
})

test('modular-outbox-host : flush concurrent en single-flight, un seul claim/send par message', async () => {
  const store = modularStore()
  let releaseSend
  let markCalled
  const called = new Promise((resolve) => { markCalled = resolve })
  const gate = new Promise((resolve) => { releaseSend = resolve })
  let sendCalls = 0
  const host = hostFor(store, async () => {
    sendCalls += 1
    markCalled()
    return gate
  })
  await host.enqueue(draft('single'), { at: T0 })

  const first = host.flush({ at: T0 })
  const second = host.flush({ at: T0 })
  assert.equal(first, second)
  await called
  releaseSend({ ok: true })
  const [left, right] = await Promise.all([first, second])
  assert.equal(left, right)
  assert.equal(sendCalls, 1)
  assert.equal(left.sent, 1)
  assert.equal((await host.read()).outbox[0].status, 'sent')
})

test('Les flush de Tickets différents s’exécutent en file ; l’accusé de A ne peut pas se faire passer pour B', async () => {
  const store = modularStore()
  const calls = []
  let release
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  const blocked = new Promise((resolve) => { release = resolve })
  const host = hostFor(store, async (message) => {
    calls.push(message.id)
    if (message.id === 'a') { startedResolve(); await blocked }
    return { ok: true }
  })
  await host.enqueue(draft('a', 'ticket:a'), { at: T0 })
  await host.enqueue(draft('b', 'ticket:b'), { at: T0 })
  const first = host.flush({ ticketId: 'ticket:a' })
  await started
  const second = host.flush({ ticketId: 'ticket:b' })
  let secondSettled = false
  second.then(() => { secondSettled = true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(secondSettled, false)
  assert.deepEqual(calls, ['a'])
  release()
  const [left, right] = await Promise.all([first, second])
  assert.deepEqual(left.results.map((result) => result.id), ['a'])
  assert.deepEqual(right.results.map((result) => result.id), ['b'])
  assert.equal(right.sent, 1)
})

test('Host inter-processus : un bail actif n’est pas récupéré, aucun des deux côtés ne renvoie en double', async () => {
  const store = modularStore()
  const calls = []
  let release
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  const blocked = new Promise((resolve) => { release = resolve })
  const send = async (message) => {
    calls.push(message.id)
    if (message.id === 'cross') { startedResolve(); await blocked }
    return { ok: true }
  }
  const firstHost = hostFor(store, send, { ownerId: 'process-a', leaseMs: 60_000 })
  const secondHost = hostFor(store, send, { ownerId: 'process-b', leaseMs: 60_000 })
  await firstHost.enqueue(draft('cross'), { at: T0 })
  const first = firstHost.flush({ at: T0 })
  await started
  const second = await secondHost.flush({ at: later(1000), recover: true })
  assert.deepEqual(calls, ['cross'])
  assert.equal(second.sent, 0)
  assert.equal(second.queueStatus, 'waiting')
  release()
  const settled = await first
  assert.equal(settled.sent, 1)
  assert.equal(calls.length, 1)
})

test('Un autre processus ne récupère et n’continue l’envoi que lorsque le bail est expiré', async () => {
  const store = modularStore({
    outbox: [record('expired', { status: 'sending', attempts: 1, leaseUntil: later(-1), ownerId: 'dead-process' })],
  })
  let sends = 0
  const host = hostFor(store, async () => { sends += 1; return { ok: true } }, { ownerId: 'process-b' })
  const report = await host.flush({ at: T0, recover: true })
  assert.equal(report.recovery.status, 'recovered')
  assert.equal(report.sent, 1)
  assert.equal(sends, 1)
  assert.equal(store.current.outbox[0].attempts, 2)
})

// ── #48 : reprise automatique des bails expirés ─────────────────────────────
// Bug d'origine : le verrou `recovered` (posé au premier flush de l'instance)
// empêchait toute reprise automatique ensuite ; un message laissé `sending` par
// un processus mort (bail expiré) n'était jamais repris par cette instance —
// flush → waiting, nextAt:null, zéro envoi — tant qu'un `recover: true`
// explicite n'arrivait pas. Et claim() ne surfacait jamais l'échéance du bail
// d'une tête `sending` (nextAt:null même bail expiré), rendant la reprise
// planifiable impossible.

test('#48 : bail expiré laissé par un processus mort — repris au flush suivant, sans recover explicite', async () => {
  const store = modularStore()
  let sends = 0
  const host = hostFor(store, async () => { sends += 1; return { ok: true } }, { ownerId: 'process-a', leaseMs: 60_000 })
  await host.enqueue(draft('m1'), { at: T0 })
  // Premier flush complet (pose le verrou de reprise de cette instance).
  const first = await host.flush({ at: T0 })
  assert.equal(first.sent, 1)
  // Un autre processus a réclamé m2 puis est mort : état `sending` + bail expiré.
  const withDead = { ...store.current, outbox: [...store.current.outbox, record('m2', { status: 'sending', attempts: 1, leaseUntil: later(-1), ownerId: 'dead-process' })] }
  store.replace(withDead)
  // Flush suivant : le bail expiré doit être repris automatiquement (sans recover explicite).
  const second = await host.flush({ at: later(10_000) })
  assert.ok(second.recovery && second.recovery.status === 'recovered', 'le bail expiré doit être repris automatiquement')
  assert.deepEqual(second.recoveredIds, ['m2'])
  assert.equal(second.sent, 1)
  assert.equal(sends, 2)
  assert.equal(store.current.outbox.find((m) => m.id === 'm2').status, 'sent')
})

test('#48 : confirmation survenue avant l\'échéance — la reprise suivante est un no-op', async () => {
  const store = modularStore()
  const host = hostFor(store, async () => ({ ok: true }), { ownerId: 'process-a', leaseMs: 60_000 })
  await host.enqueue(draft('m1'), { at: T0 })
  const first = await host.flush({ at: T0 }) // envoi résolu → settle « sent » avant l'échéance
  assert.equal(first.sent, 1)
  // Flush après l'échéance théorique du bail : plus rien à reprendre (message déjà envoyé).
  const after = await host.flush({ at: later(70_000) })
  assert.ok(after.recovery && after.recovery.status === 'unchanged', 'reprise = no-op quand la confirmation est passée')
  assert.equal(after.sent, 0)
  assert.equal(after.queueStatus, 'empty')
})

test('#48 : nextAt surface l\'échéance du bail intact (reprise planifiable)', async () => {
  const store = modularStore({
    outbox: [record('m1', { status: 'sending', attempts: 1, leaseUntil: later(60_000), ownerId: 'other' })],
  })
  const host = hostFor(store, async () => ({ ok: true }), { ownerId: 'process-b' })
  const report = await host.flush({ at: T0 })
  assert.equal(report.queueStatus, 'waiting', 'bail valide : pas de reprise, pas de réclamation')
  assert.equal(report.sent, 0)
  assert.equal(report.nextAt, later(60_000), 'nextAt doit porter l\'échéance du bail (#48)')
})

for (const outcome of ['success','failure']) {
  test('Un ancien accusé reste périmé après succès de la tentative suivante · ' + outcome, async () => {
    const store = modularStore()
    let release, started
    const pending = new Promise(resolve => { release = resolve })
    const begun = new Promise(resolve => { started = resolve })
    const old = hostFor(store, async () => {
      started()
      await pending
      if (outcome === 'failure') throw new Error('Retour tardif')
      return { ok: true }
    })
    await old.enqueue(draft('fence'), { at: T0 })
    const p = old.flush({ at: T0, leaseMs: 1 })
    await begun
    const current = hostFor(store, async () => ({ ok: true, alreadySent: true }))
    const n = await current.flush({ at: later(20) })
    assert.equal(n.sent, 1)
    assert.equal(n.alreadySent, 1)
    assert.deepEqual(n.recoveredIds, ['fence'])
    const before = structuredClone(store.current)
    release()
    const result = await p
    assert.deepEqual(store.current, before)
    assert.equal(result.stale, 1)
    assert.equal(result.sent, 0)
    assert.equal(result.failed, 0)
  })
}

test('Un rapport filtré ne contient que les messages autorisés, même après récupération et envoi limité', async () => {
  const store = modularStore()
  const host = hostFor(store)
  await host.enqueue(draft('autre'), { at: T0 })
  await host.enqueue(draft('visible'), { at: T0 })
  const select = (_root, message) => message.id === 'visible'
  const report = await host.flush({ at: T0, limit: 1, select })
  assert.deepEqual(report.state.outbox.map(message => message.id), ['visible'])
  assert.deepEqual(report.recovery.state.outbox.map(message => message.id), ['visible'])
  assert.deepEqual(report.results.map(result => result.id), ['visible'])
  assert.deepEqual((await host.read()).outbox.map(row => row.status), ['pending', 'sent'])
})

test('La confirmation durable ne retient que la position de l’acquittement', async () => {
  const host = hostFor(modularStore(), async () => ({ ok: true, cursor: 'h:123', body: 'Réponse non conservée' }))
  for (const type of ['ack', 'worker']) {
    await host.enqueue({ ...draft(type), channel: { type } }, { at: T0 })
  }
  await host.flush({ at: T0 })
  const { outbox } = await host.read()
  assert.deepEqual(outbox[0].receipt, { cursor: 'h:123' })
  assert.equal(outbox[1].receipt, undefined)
  assert.equal(JSON.stringify(outbox).includes('Réponse non conservée'), false)
})
