import assert from 'node:assert/strict'
import test from 'node:test'
import { deliveryWindow, repositoryBatch, repositoryRule, repositoryStatus, simulateRepositoryEvent } from '../lib/repository-rules.js'

const instant = seconds => new Date(Date.UTC(2026, 9, 25, 0, 59, seconds)).toISOString()
const rule = (delivery = 'inbox', options = {}) => repositoryRule({ preset: 'ci-incidents', delivery, ...options })
const pipeline = (n, status, extra = {}) => ({
  id: 'api-' + n, resourceId: String(n), at: instant(n), family: 'ci', type: 'pipeline', source: 'pipeline',
  provider: 'github', host: 'github.com', projectId: '23', workflow: 'tests', branch: 'main',
  action: status, status, ...extra,
})
const failure = pipeline(1, 'failed')
const success = pipeline(2, 'success')
const batch = (previous, config, events, now = instant(10)) =>
  repositoryBatch(previous, { events, state: {}, coverage: { ci: { status: 'active' } } }, config, now)
const statusOf = repositoryJournal => repositoryStatus({ repositoryJournal })

test('La notification dans le panneau est explicite et conserve le délai et le fuseau choisis', () => {
  const config = rule('inbox', { delaySec: 86400, timeZone: 'Europe/Paris', digestAt: '08:00' })
  assert.equal(config.delivery, 'inbox')
  assert.equal(config.delaySec, 86400)
  assert.equal(config.timeZone, 'Europe/Paris')
  assert.ok(!Object.hasOwn(config, 'digestAt'))
  assert.deepEqual(repositoryRule(config), config)
  assert.equal(repositoryRule().delivery, 'observe')
  assert.throws(() => rule('INBOX'), /réaction/)
  assert.throws(() => rule('inbox', { delaySec: 86401 }), /délai/)
  assert.throws(() => rule('inbox', { timeZone: 'Paris/Europe' }), /Fuseau/)
})

test('Un doublon ne repousse pas la notification du panneau au passage à l’heure d’hiver', () => {
  const config = rule('inbox', { delaySec: 60, timeZone: 'Europe/Paris' })
  const first = batch({}, config, [failure], instant(0))
  const next = batch(first, config, [failure], instant(50))
  assert.equal(next.pendingSince, instant(0))
  assert.equal(next.pending.length, 1)
  assert.equal(next.duplicates, 1)
  assert.equal(statusOf(next).unread, undefined)
  assert.equal(deliveryWindow(config, next, instant(59)).ready, false)
  const ready = deliveryWindow(config, next, instant(60))
  assert.equal(ready.ready, true)
  assert.equal(ready.clock.getHours(), 2)
  assert.equal(ready.clock.getMinutes(), 0)
  assert.equal(deliveryWindow(rule(), first, instant(0)).ready, true)
})

test('La simulation explique la remise dans le panneau et écarte les succès sans échec retenu', () => {
  const config = rule('inbox', { excludeActors: ['robot'] })
  const verified = { ...success, actor: 'alice' }
  const unknown = simulateRepositoryEvent(config, success, true)
  assert.equal(unknown.delivery, 'ignore')
  assert.match(unknown.reason, /exclusions en attente/)
  const accepted = simulateRepositoryEvent(config, verified, true)
  assert.deepEqual(accepted, {
    matched: true, delivery: 'inbox', action: 'recovered',
    reason: 'Notification dans le panneau sans réveiller la session.',
  })
  for (const prior of [false, { actor: 'robot' }, { branch: 'dev' }, { workflow: 'autre' }]) {
    const ignored = simulateRepositoryEvent(config, verified, prior)
    assert.equal(ignored.delivery, 'ignore')
    assert.equal(ignored.action, 'success')
  }
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · l’échec signalé par le relais et le retour au vert par sondage ne sont notifiés qu’une fois', () => {
    const target = { provider, host: provider + '.com' }
    const hook = { ...failure, ...target, id: 'relais', source: 'webhook', receivedAt: instant(1), correlationKey: 'essai-1' }
    const copy = { ...failure, ...target, correlationKey: 'essai-1' }
    const green = { ...success, ...target }
    const initial = batch({ hookSince: instant(0) }, rule(), [hook])
    const persisted = JSON.parse(JSON.stringify(initial))
    const result = batch(persisted, rule(), [copy, green, green])
    assert.deepEqual(result.pending.map(row => [row.action, row.delivery]), [['failed', 'inbox'], ['recovered', 'inbox']])
    assert.ok(result.pending[0].incidentKey)
    assert.equal(result.pending[0].incidentKey, result.pending[1].incidentKey)
    assert.equal(result.duplicates, 2)
  })
}

test('Le démarrage du relais et la reprise discrète ne créent ni notification ni faux rétablissement', () => {
  const early = { ...failure, source: 'webhook', receivedAt: failure.at }
  for (const previous of [{ hookSince: instant(2) }, { quietBefore: instant(2) }]) {
    const journal = batch(previous, rule(), [early, success])
    assert.deepEqual(journal.pending, [])
    assert.deepEqual(journal.decisions.map(row => row.delivery), ['ignore', 'observe'])
  }
})

// La remise précédente est terminée. Les lectures suivantes ne doivent
// déduire aucun incident du seul contenu de la liste des non-lus.
function afterFailure(delivery) {
  const journal = batch({}, rule(delivery), [failure])
  return JSON.parse(JSON.stringify({ ...journal, pending: [], pendingSince: null }))
}

test('Le retour au vert d’un incident du panneau ne réveille pas la session après changement de mode', () => {
  const previous = afterFailure('inbox')
  for (const delivery of ['notify', 'digest']) {
    const result = batch(previous, rule(delivery), [{ ...success, action: 'recovered' }])
    assert.equal(result.decisions[0].action, 'success')
    assert.deepEqual(result.pending, [])
    const retry = batch(result, rule(delivery), [pipeline(3, 'failed'), pipeline(4, 'success')])
    assert.deepEqual(retry.pending.map(row => row.action), ['failed', 'recovered'])
  }
  assert.equal(batch(previous, rule(), [success]).pending[0].action, 'recovered')
})

test('Le panneau ne reprend pas les incidents d’une autre destination et garde l’ordre des tentatives', () => {
  for (const delivery of ['notify', 'digest', 'observe']) {
    const previous = afterFailure(delivery)
    const result = batch(previous, rule(), [success])
    assert.deepEqual(result.pending, [])
  }
  const failureBeforeSwitch = batch({}, rule('notify'), [pipeline(5, 'failed')])
  const changed = batch({ ...failureBeforeSwitch, pending: [] }, rule(), [failure])
  const later = batch({ ...changed, pending: [] }, rule(), [pipeline(6, 'success')])
  assert.deepEqual(later.pending, [])
})

test('Le suivi historique reste continu entre notification de session et résumé, l’observation reste silencieuse', () => {
  for (const [before, after] of [['notify', 'digest'], ['digest', 'notify']]) {
    const journal = batch(afterFailure(before), rule(after), [success])
    assert.deepEqual(journal.pending.map(row => [row.action, row.delivery]), [['recovered', after]])
  }
  const observed = afterFailure('observe')
  assert.deepEqual(batch(observed, rule('notify'), [success]).pending, [])
  assert.equal(batch(observed, rule('observe'), [success]).decisions[0].action, 'recovered')
})

test('Le statut compte tous les non-lus et ne présente que les douze premiers avec les champs publics', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    id: 'evt-' + i, notificationId: i.toString(16).padStart(64, '0'),
    at: instant(15 - i), notifiedAt: instant(20 + i), title: 'Version ' + i,
    action: 'failed', family: 'ci', branch: 'main', url: 'https://github.com/demo/app/actions/runs/' + i, type: 'pipeline',
  }))
  const inbox = rows.map(row => ({ ...row, actor: 'alice', reason: 'interne', incidentKey: 'privé', extra: 'interdit' }))
  const previous = { inbox, lastNotifiedAt: instant(34) }
  const next = batch(previous, rule('observe'), [])
  assert.deepEqual(next.inbox, inbox)
  const view = statusOf(next)
  assert.equal(view.unread, 15)
  assert.deepEqual(view.notifications, rows.slice(0, 12))
  assert.equal(view.lastNotifiedAt, previous.lastNotifiedAt)
  assert.equal(view.lastDeliveredAt, null)
  view.notifications[0].title = 'autre'
  assert.equal(inbox[0].title, rows[0].title)
})

test('La dernière notification survit à la lecture intégrale, sans champs vides dans les anciens statuts', () => {
  const empty = batch({ inbox: [], lastNotifiedAt: instant(0) }, rule(), [])
  const legacy = batch({}, rule('notify'), [])
  assert.deepEqual(empty.inbox, [])
  assert.equal(statusOf(empty).lastNotifiedAt, instant(0))
  assert.ok(!Object.hasOwn(legacy, 'inbox'))
  assert.ok(!Object.hasOwn(statusOf(legacy), 'lastNotifiedAt'))
  for (const previous of [legacy, empty]) {
    assert.ok(!Object.hasOwn(statusOf(previous), 'notifications'))
    assert.ok(!Object.hasOwn(statusOf(previous), 'unread'))
  }
})

test('Un événement non lu ne réintègre pas la file après sa sortie de la fenêtre de déduplication', () => {
  const [delivered] = batch({}, rule(), [failure]).pending
  const previous = { seen: [], inbox: [{ ...delivered, notificationId: 'a'.repeat(64), notifiedAt: instant(5) }] }
  const next = batch(previous, rule(), [failure])
  assert.equal(next.duplicates, 1)
  assert.deepEqual(next.pending, [])
  assert.equal(statusOf(next).unread, 1)
})
