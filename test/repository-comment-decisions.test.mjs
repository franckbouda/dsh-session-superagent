import test from 'node:test'
import assert from 'node:assert/strict'
import { repositoryRule, repositoryBatch } from '../lib/repository-rules.js'
import { normalizeRepositoryHook, repositoryCorrelationKey } from '../lib/repository-events.js'

const now = '2026-03-01T10:11:12.000Z'
const target = { provider: 'gitlab', host: 'gitlab.example.org', projectId: '23', repo: 'demo/app' }
const hook = (action, resolved = false) => normalizeRepositoryHook({
  target, action, actor: 'alice', delivery: 'exemple-' + action, key: 'pullNote',
  parent: { id: 2 }, row: { id: 87, body: 'Réponse', updated_at: now, resolved }, receivedAt: now,
})
const rest = (action, resolved = false) => {
  const output = { ...hook(action, resolved), id: 'api-' + action, action, actor: '', source: 'pullNote' }
  output.correlationKey = repositoryCorrelationKey(output, 'Réponse')
  return output
}
const replay = (events, params = {}) => {
  const rule = repositoryRule({ delivery: 'inbox', families: ['comments'], ...params })
  let journal = { state: target }
  for (const event of events) {
    journal = repositoryBatch(structuredClone(journal), { state: target, events: [event], coverage: {} }, rule, now)
  }
  return journal
}

test('Une absence confirmée par la forge déclenche une seule notification même avec deux transports', () => {
  const absent = rest('unavailable')
  const deleted = hook('deleted')
  for (const pair of [[absent, deleted], [deleted, absent]]) {
    const all = replay(pair)
    assert.equal(all.pending.length, 1)
    assert.equal(all.duplicates, 1)
    assert.deepEqual(replay(pair, { actions: ['deleted'] }).pending.map(row => row.action), ['deleted'])
  }
  assert.deepEqual(replay([absent], { actions: ['deleted'] }).pending, [])
})

test('Un commentaire inaccessible ne contourne pas une exclusion d’auteur ou de robot', () => {
  const absent = rest('unavailable')
  for (const filter of [{ excludeActors: ['alice'] }, { bots: false }]) {
    assert.equal(replay([absent], filter).pending.length, 0)
  }
  assert.equal(replay([absent, hook('deleted')], { excludeActors: ['alice'] }).pending.length, 0)
  assert.equal(replay([absent, hook('deleted')], { excludeActors: ['bob'] }).pending.length, 1)
})

test('Un filtre de résolution ou de réouverture ne perd pas la précision apportée après une simple édition', () => {
  for (const [action, resolved] of [['resolved', true], ['reopened', false]]) {
    const generic = hook('edited', resolved)
    const precise = rest(action, resolved)
    for (const pair of [[generic, precise], [precise, generic]]) {
      const filtered = replay(pair, { actions: [action] })
      assert.deepEqual(filtered.pending.map(row => row.action), [action])
      assert.equal(filtered.decisions.length, 1)
      assert.equal(replay(pair).pending.length, 1)
    }
  }
})

test('Chaque retour du même commentaire permet de relever sa prochaine indisponibilité', () => {
  const events = ['unavailable', 'available', 'unavailable', 'available'].map((action, index) =>
    ({ ...rest(action), id: 'observation-' + index }))
  assert.deepEqual(replay(events).pending.map(row => row.action), events.map(row => row.action))
})

test('Une résolution GitLab ne contourne ni les exclusions ni la sélection de l’auteur du changement', () => {
  const update = { ...hook('edited', true), actor: 'bob' }
  const resolved = { ...rest('resolved', true), actor: 'ana' }
  for (const filter of [{ excludeActors: ['bob'] }, { actors: ['ana'] }]) {
    const journal = replay([update, resolved], { actions: ['resolved'], ...filter })
    assert.deepEqual(journal.pending, [])
  }
  const unknown = { ...resolved, actor: '' }
  for (const pair of [[unknown, update], [update, unknown]]) {
    assert.equal(replay(pair, { actions: ['resolved'], excludeActors: ['bob'] }).pending.length, 0)
    const allowed = replay(pair, { actions: ['resolved'], actors: ['bob'] })
    assert.deepEqual(allowed.pending.map(row => [row.actor, row.action]), [['bob', 'resolved']])
  }
})
