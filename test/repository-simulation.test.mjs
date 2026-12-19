import assert from 'node:assert/strict'
import test from 'node:test'
import { decideRepositoryEvent, repositoryBatch, repositoryRule, simulateRepositoryEvent } from '../lib/repository-rules.js'

const config = options => repositoryRule({ preset: 'ci-incidents', delivery: 'notify', ...options })
const success = {
  family: 'ci', type: 'pipeline', provider: 'github', host: 'github.com', projectId: '23',
  workflow: 'tests', branch: 'main', actor: 'alice', status: 'success', action: 'success',
}

// Comparer la simulation à deux véritables décisions successives du moteur.
// La seconde ne dispose que du journal persisté après la première.
function poll(rule, current, previous) {
  let journal = {}
  for (const [i, event] of [previous, current].entries()) {
    if (!event) continue
    const at = new Date(Date.UTC(2026, 1, 1, 10, i)).toISOString()
    const sample = { ...event, id: 'lot-' + i, resourceId: String(50 + i), source: 'pipeline', at }
    journal = repositoryBatch(journal, { events: [sample], coverage: { ci: { status: 'active' } } }, rule, at)
    journal = JSON.parse(JSON.stringify(journal))
  }
  const { matched, delivery, reason, action } = journal.decisions[0]
  return { matched, delivery, reason, action }
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' distingue la réussite isolée du retour au vert comme lors du sondage', () => {
    const green = { ...success, provider, host: provider + '.com' }
    const red = { ...green, status: 'failed', action: 'failed' }
    for (const delivery of ['observe', 'notify', 'digest']) {
      const rule = config({ delivery })
      const isolated = simulateRepositoryEvent(rule, green, false)
      assert.deepEqual(isolated, poll(rule, green))
      assert.equal(isolated.matched, false)
      assert.equal(isolated.action, 'success')
      assert.equal(isolated.delivery, 'ignore')
      const restored = simulateRepositoryEvent(rule, green, true)
      assert.deepEqual(restored, poll(rule, green, red))
      assert.deepEqual(simulateRepositoryEvent(rule, green, red), restored)
      assert.equal(restored.matched, true)
      assert.equal(restored.action, 'recovered')
      assert.equal(restored.delivery, delivery)
    }
  })
}

test('Un échec exclu ou concernant une autre cible ne transforme pas la réussite en retour au vert', () => {
  for (const delivery of ['notify', 'observe']) {
    const rule = config({ delivery, branches: ['*'], excludeActors: ['robot'], bots: false })
    for (const patch of [
      { branch: 'autre' }, { workflow: 'livraison' }, { projectId: '24' },
      { host: 'autre.example.org' }, { provider: 'gitlab' }, { actor: 'robot' }, { bot: true },
    ]) {
      const decision = simulateRepositoryEvent(rule, success, patch)
      assert.deepEqual(decision, poll(rule, success, { ...success, ...patch, status: 'failed', action: 'failed' }))
      assert.equal(decision.action, 'success')
      assert.equal(decision.matched, false)
    }
    assert.equal(simulateRepositoryEvent(rule, success, { actor: 'bob' }).action, 'recovered')
    assert.equal(simulateRepositoryEvent(config({ delivery, statuses: ['success'] }), success, true).action, 'success')
  }
})

test('L’action annoncée ou un faux historique ne suffit jamais à prouver un incident', () => {
  const rule = config()
  const supplied = { family: 'ci', type: 'pipeline', action: 'recovered', branch: 'main',
    incidentKey: 'inventé', previousStatus: 'failed', source: 'webhook', id: 'copie', correlationKey: 'copie' }
  for (const status of [undefined, 'recovered', 'success']) {
    const entry = { ...supplied, status }
    assert.deepEqual(simulateRepositoryEvent(rule, entry), simulateRepositoryEvent(rule, success))
    assert.equal(simulateRepositoryEvent(rule, entry, true).action, 'recovered')
  }
  const legacy = { family: 'ci', type: 'pipeline', branch: 'main', action: 'failed' }
  assert.equal(simulateRepositoryEvent(rule, legacy).matched, true)
  assert.equal(simulateRepositoryEvent(rule, { ...legacy, status: 'canceled' }, true).action, 'canceled')
  const all = repositoryRule({ families: ['ci'], delivery: 'notify' })
  assert.equal(simulateRepositoryEvent(all, supplied).matched, true)
  assert.equal(simulateRepositoryEvent(all, supplied).action, 'success')
})

test('Chaque simulation est isolée et ne publie ni les données de l’exemple ni le journal temporaire', () => {
  const rule = Object.freeze(config())
  const event = Object.freeze({ ...success, title: 'Donnée de démonstration', labels: Object.freeze(['exemple']) })
  const previous = Object.freeze({ actor: 'bob' })
  const before = structuredClone({ rule, event, previous })
  const first = simulateRepositoryEvent(rule, event, previous)
  assert.deepEqual(Object.keys(first).sort(), ['action', 'delivery', 'matched', 'reason'])
  assert.doesNotMatch(JSON.stringify(first), /démonstration|bob|alice/)
  assert.equal(simulateRepositoryEvent(rule, { ...event, status: 'failed' }).matched, true)
  assert.equal(simulateRepositoryEvent(rule, event).matched, false)
  assert.deepEqual(simulateRepositoryEvent(rule, event, previous), first)
  assert.deepEqual({ rule, event, previous }, before)
})

test('La simulation conserve le contrat des autres familles et refuse les antécédents incohérents', () => {
  const rule = repositoryRule({ families: ['comments', 'ci'] })
  for (const event of [{ family: 'comments', action: 'created' }, { ...success, type: 'job' }]) {
    assert.deepEqual(simulateRepositoryEvent(rule, event), decideRepositoryEvent(rule, event))
  }
  for (const prior of ['false', null, [], 1, { family: 'issues' }, { type: 'job' }, { status: 'success' }]) {
    assert.throws(() => simulateRepositoryEvent(rule, success, prior), /pipeline/)
  }
  assert.throws(() => simulateRepositoryEvent(rule, { ...success, type: 'job', action: 'recovered' }), /pipeline/)
  assert.throws(() => simulateRepositoryEvent(rule, { ...success, status: {} }), /pipeline/)
  assert.throws(() => simulateRepositoryEvent(rule, null), /inconnu/)
})
