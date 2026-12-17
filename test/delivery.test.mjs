import assert from 'node:assert/strict'
import test from 'node:test'

import { createWatermarkState, observe } from '../lib/rooms/watermark-state.js'
import { deliverBatch, acknowledgeBatch } from '../lib/rooms/delivery.js'

const AT = '2026-11-21T12:00:00.000Z'
const rec = (key, cursor, context = {}) => ({ key, cursor, item: { key }, context })
function stateWith(...records) {
  let state = createWatermarkState()
  for (const record of records) state = observe(state, record.key, 'baseline-' + record.key, { round: state.round + 1 })
  return state
}

test('Salle de livraison : un lot vide n’appelle pas send et ne fait pas avancer round', async () => {
  const state = createWatermarkState()
  let calls = 0
  const out = await deliverBatch({ state, listed: [], send: async () => { calls += 1 } })
  assert.equal(out.status, 'empty')
  assert.equal(out.state, state)
  assert.equal(calls, 0)
})

test('Salle de livraison : après succès explicite, seuls listed sont confirmés ; rest ne doit pas être livré en avance', async () => {
  const listed = [rec('issue:1', 'a'), rec('issue:2', 'b')]
  const state = stateWith(...listed)
  const out = await deliverBatch({ state, listed, send: async () => ({ ok: true }), at: AT })
  assert.equal(out.status, 'delivered')
  assert.deepEqual(out.deliveredKeys, ['issue:1', 'issue:2'])
  assert.equal(out.state.obs['issue:1'].delivered.cursor, 'a')
  assert.equal(out.state.obs['issue:2'].delivered.cursor, 'b')
  assert.equal(out.state.round, 4)
})

test('Salle de livraison : ok:false / busy / throw ne confirment jamais delivered', async () => {
  for (const reply of [{ ok: false }, { ok: false, busy: true }, new Error('send failed')]) {
    const state = stateWith(rec('issue:1', 'a'))
    const out = await deliverBatch({
      state, listed: [rec('issue:1', 'a')],
      send: async () => { if (reply instanceof Error) throw reply; return reply },
    })
    assert.equal(out.state, state)
    assert.equal(out.state.obs['issue:1'].delivered, null)
    assert.equal(out.status, reply && reply.busy ? 'busy' : 'failed')
    assert.equal(out.error, reply instanceof Error ? 'send failed' : 'La livraison n’a pas été confirmée.')
  }
})

test('Salle de livraison : un accusé partiel ne confirme que les clés réussies ; les clés inconnues/dupliquées ne polluent pas l’état', async () => {
  const state = stateWith(rec('issue:1', 'a'), rec('issue:2', 'b'))
  const out = await deliverBatch({
    state, listed: [rec('issue:1', 'a'), rec('issue:2', 'b')],
    send: async () => ({ ok: true, deliveredKeys: ['issue:2', 'issue:2', 'issue:unknown'] }),
    at: AT,
  })
  assert.equal(out.state.obs['issue:1'].delivered, null)
  assert.equal(out.state.obs['issue:2'].delivered.cursor, 'b')
  assert.deepEqual(out.deliveredKeys, ['issue:2'])
  assert.deepEqual(out.ignoredKeys, ['issue:unknown'])
})

test('Salle de livraison : un ack réussi doit ramener le cursor après traitement et n’écrit que sa propre ligne', async () => {
  const state = stateWith(rec('issue:7', 'old'), rec('issue:8', 'other'))
  const before8 = state.obs['issue:8']
  const out = await acknowledgeBatch({
    state,
    items: [rec('issue:7', 'old', { repo: 'o/r', number: 7 })],
    acknowledge: async () => ({ ok: true, cursor: 'after-ack' }),
    at: AT,
  })
  assert.equal(out.results[0].ok, true)
  assert.equal(out.state.obs['issue:7'].handled.cursor, 'after-ack')
  assert.deepEqual(out.state.obs['issue:8'], before8)
})

test('Salle de livraison : un ack sans post-cursor est un échec ; il ne faut pas fabriquer d’auto-réveil', async () => {
  const state = stateWith(rec('issue:7', 'old'))
  const out = await acknowledgeBatch({
    state, items: [rec('issue:7', 'old')], acknowledge: async () => ({ ok: true }),
  })
  assert.equal(out.results[0].ok, false)
  assert.equal(out.results[0].error, 'Le reçu doit indiquer la valeur de cursor après traitement.')
  assert.equal(out.state, state)
  assert.equal(out.state.obs['issue:7'].handled, null)
})

test('Salle de livraison : chaque ack se règle indépendamment ; un échec n’avale pas les autres succès', async () => {
  const state = stateWith(rec('issue:7', 'a'), rec('issue:8', 'b'))
  const out = await acknowledgeBatch({
    state,
    items: [rec('issue:7', 'a'), rec('issue:8', 'b')],
    acknowledge: async (context) => context.key === 'issue:7'
      ? { ok: true, cursor: 'acked-a' }
      : { ok: false, error: 'network' },
    at: AT,
  })
  assert.equal(out.state.obs['issue:7'].handled.cursor, 'acked-a')
  assert.equal(out.state.obs['issue:8'].handled, null)
  assert.deepEqual(out.results.map((result) => result.ok), [true, false])
  assert.equal(out.results[1].error, 'network')
})
