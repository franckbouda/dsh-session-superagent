import assert from 'node:assert/strict'
import test from 'node:test'

import {
  THREAD_SUBSCRIPTION_VERSION,
  createThreadSubscriptionState,
  subscribe,
  unsubscribe,
  syncTicketState,
  routeThreadEvent,
} from '../lib/rooms/thread-subscription.js'

const AT = '2026-11-21T12:00:00.000Z'
const THREAD = 'github:o/r#1'
const TICKET = 'ticket:github:o/r#1'
const SESSION = 'session-a'

function subscribed(spec = {}) {
  return subscribe(createThreadSubscriptionState(), {
    threadKey: THREAD,
    ticketId: TICKET,
    sessionId: SESSION,
    at: AT,
    ...spec,
  })
}

function event(id, fields = {}) {
  return { id, threadKey: THREAD, type: 'comment', actor: 'human', ...fields }
}

test('Salle d’abonnement : subscribe établit l’affectation complète ; la ré-abonnement est idempotent et ne modifie pas l’entrée', () => {
  const empty = createThreadSubscriptionState({ custom: 'keep' })
  const before = structuredClone(empty)
  const state = subscribe(empty, { threadKey: THREAD, ticketId: TICKET, sessionId: SESSION, at: AT })
  assert.equal(empty.custom, 'keep')
  assert.deepEqual(empty, before)
  assert.equal(state.threadSubscriptionVersion, THREAD_SUBSCRIPTION_VERSION)
  assert.deepEqual(state.subscriptions[THREAD], {
    threadKey: THREAD,
    ticketId: TICKET,
    sessionId: SESSION,
    active: true,
    createdAt: AT,
    ticketStatus: 'open',
    endReason: null,
  })
  assert.equal(subscribe(state, {
    threadKey: THREAD, ticketId: TICKET, sessionId: SESSION, at: '2026-11-22T00:00:00Z',
  }), state)
  assert.equal(state.subscriptions[THREAD].createdAt, AT)
})

test('Salle d’abonnement : un Thread actif ne doit pas être détourné en silence par un autre Ticket/session', () => {
  const state = subscribed()
  assert.throws(() => subscribe(state, {
    threadKey: THREAD, ticketId: 'ticket:other', sessionId: SESSION,
  }), /Annulez cet abonnement avant de réaffecter le fil/)
  assert.throws(() => subscribe(state, {
    threadKey: THREAD, ticketId: TICKET, sessionId: 'session-b',
  }), /Annulez cet abonnement avant de réaffecter le fil/)
  assert.equal(state.subscriptions[THREAD].ticketId, TICKET)
  assert.equal(state.subscriptions[THREAD].sessionId, SESSION)
})

test('Salle d’abonnement : unsubscribe est idempotent et conserve l’affectation historique ; les nouveaux événements non abonnements ne sont que évalués', () => {
  const state = subscribed()
  const stopped = unsubscribe(state, THREAD)
  assert.notEqual(stopped, state)
  assert.equal(stopped.subscriptions[THREAD].active, false)
  assert.equal(stopped.subscriptions[THREAD].ticketId, TICKET)
  assert.equal(unsubscribe(stopped, THREAD), stopped)
  assert.equal(unsubscribe(stopped, 'github:o/r#missing'), stopped)

  const routed = routeThreadEvent(stopped, event('comment-1'))
  assert.equal(routed.disposition, 'eval')
  assert.equal(routed.reason, 'no-active-subscription')
  assert.equal(routed.ticketId, null)
  assert.equal(routed.sessionId, null)
  assert.equal(routed.duplicate, false)
})

test('Salle d’abonnement : après désabonnement, un réabonnement explicite est possible ; le même Ticket conserve son statut', () => {
  let state = subscribed()
  state = syncTicketState(state, THREAD, { status: 'ended', endReason: 'completed' })
  state = unsubscribe(state, THREAD)
  const rebound = subscribe(state, {
    threadKey: THREAD, ticketId: TICKET, sessionId: 'session-b', at: '2026-11-22T01:00:00Z',
  })
  assert.equal(rebound.subscriptions[THREAD].sessionId, 'session-b')
  assert.equal(rebound.subscriptions[THREAD].ticketStatus, 'ended')
  assert.equal(rebound.subscriptions[THREAD].endReason, 'completed')
  assert.equal(rebound.subscriptions[THREAD].createdAt, '2026-11-22T01:00:00Z')

  const otherTicket = subscribe(unsubscribe(rebound, THREAD), {
    threadKey: THREAD, ticketId: 'ticket:github:o/r#2', sessionId: 'session-c', at: AT,
  })
  assert.equal(otherTicket.subscriptions[THREAD].ticketStatus, 'open')
  assert.equal(otherTicket.subscriptions[THREAD].endReason, null)
})

test('Salle d’abonnement : syncTicketState synchronise ended/endReason ; idempotent à valeur égale et efface la raison hors ended', () => {
  const open = subscribed()
  const waiting = syncTicketState(open, THREAD, { status: 'waiting', endReason: 'stale-reason' })
  assert.equal(waiting.subscriptions[THREAD].ticketStatus, 'waiting')
  assert.equal(waiting.subscriptions[THREAD].endReason, null)
  const ended = syncTicketState(waiting, THREAD, { status: 'ended', endReason: 'human-stop' })
  assert.equal(ended.subscriptions[THREAD].ticketStatus, 'ended')
  assert.equal(ended.subscriptions[THREAD].endReason, 'human-stop')
  assert.equal(syncTicketState(ended, THREAD, { status: 'ended', endReason: 'human-stop' }), ended)
  const resumed = syncTicketState(ended, THREAD, { status: 'assigned' })
  assert.equal(resumed.subscriptions[THREAD].ticketStatus, 'assigned')
  assert.equal(resumed.subscriptions[THREAD].endReason, null)
  assert.equal(open.subscriptions[THREAD].ticketStatus, 'open', 'L’instantané historique ne doit pas être modifié par les synchronisations suivantes')
  assert.throws(() => syncTicketState(open, 'missing', { status: 'ended' }), /fil inconnu « missing »/)
  assert.throws(() => syncTicketState(open, THREAD, {}), /status est obligatoire/)
  assert.throws(() => syncTicketState(open, THREAD, { status: 'deleted' }), /Valeur « deleted » non prise en charge pour ticketStatus/)
})

test('Salle d’abonnement : les événements suivants en open/assigned/waiting sont livrés au Ticket/session d’origine', () => {
  for (const status of ['open', 'assigned', 'waiting']) {
    const state = syncTicketState(subscribed(), THREAD, { status })
    const routed = routeThreadEvent(state, event(`comment-${status}`))
    assert.equal(routed.disposition, 'deliver')
    assert.equal(routed.ticketId, TICKET)
    assert.equal(routed.sessionId, SESSION)
    assert.equal(routed.reason, 'subscribed-event')
    assert.equal(routed.duplicate, false)
  }
})

test('Salle d’abonnement : un marquage resume explicite sur un Ticket non terminé reste un simple deliver, sans déclencher de transition de cycle de vie invalide', () => {
  for (const status of ['open', 'assigned', 'waiting']) {
    const state = syncTicketState(subscribed(), THREAD, { status })
    const routed = routeThreadEvent(state, event(`resume-${status}`, { type: 'resume' }))
    assert.equal(routed.disposition, 'deliver')
    assert.equal(routed.reason, 'subscribed-event')
    assert.equal(routed.ticketId, TICKET)
    assert.equal(routed.sessionId, SESSION)
    assert.equal(typeof routed.state, 'object')
  }
})

test('Salle d’abonnement : un marquage resume d’origine non humaine ou conflictuelle ne réveille pas à tort un Ticket non terminé', () => {
  const cases = [
    { actor: 'agent' },
    { actor: 'system' },
    { actor: 'bot' },
    { actor: 'agent', human: true },
    { actor: 'human', human: false },
    {},
  ]
  for (const [index, fields] of cases.entries()) {
    const routed = routeThreadEvent(subscribed(), event(`non-human-${index}`, {
      type: 'resume', actor: undefined, ...fields,
    }))
    assert.equal(routed.disposition, 'deliver', JSON.stringify(fields))
    assert.notEqual(routed.reason, 'explicit-human-resume')
  }
})

test('Salle d’abonnement : un comment humain ordinaire sur ended fait resume hors human-stop', () => {
  const state = syncTicketState(subscribed(), THREAD, { status: 'ended', endReason: 'completed' })
  const routed = routeThreadEvent(state, event('human-after-end'))
  assert.equal(routed.disposition, 'resume')
  assert.equal(routed.reason, 'ended-human-comment')
  assert.equal(routed.ticketId, TICKET)
  assert.equal(routed.sessionId, SESSION)
})

test('Salle d’abonnement : les événements ordinaires en human-stop sont ignorés ; seul un resume humain explicite déverrouille', () => {
  const state = syncTicketState(subscribed(), THREAD, { status: 'ended', endReason: 'human-stop' })
  const humanComment = routeThreadEvent(state, event('stopped-comment'))
  assert.equal(humanComment.disposition, 'ignore')
  assert.equal(humanComment.reason, 'human-stop')
  const agentComment = routeThreadEvent(humanComment.state, event('stopped-agent', { actor: 'agent' }))
  assert.equal(agentComment.disposition, 'ignore')
  assert.equal(agentComment.reason, 'human-stop')
  const explicit = routeThreadEvent(agentComment.state, event('explicit-unlock', {
    type: 'resume', actor: { type: 'human' },
  }))
  assert.equal(explicit.disposition, 'resume')
  assert.equal(explicit.reason, 'explicit-human-resume')
})

test('Salle d’abonnement : les événements non humains ordinaires sur ended sont évalués, jamais livrés à une exécution terminée', () => {
  const state = syncTicketState(subscribed(), THREAD, { status: 'ended', endReason: 'completed' })
  for (const [index, actor] of ['agent', 'system', undefined].entries()) {
    const routed = routeThreadEvent(state, event(`ended-agent-${index}`, { actor }))
    assert.equal(routed.disposition, 'eval')
    assert.equal(routed.reason, 'ended-non-human-event')
    assert.equal(routed.ticketId, TICKET, 'eval conserve l’affectation du fil, mais ne signifie pas une livraison à une exécution terminée')
    assert.equal(routed.sessionId, SESSION)
  }
  const fakeResume = routeThreadEvent(state, event('ended-agent-resume', { type: 'resume', actor: 'agent' }))
  assert.equal(fakeResume.disposition, 'eval')
})

test('Salle d’abonnement : sans abonnement, même un resume humain explicite n’a aucune affectation récupérable — seulement eval', () => {
  const routed = routeThreadEvent(createThreadSubscriptionState(), event('orphan-resume', { type: 'resume' }))
  assert.equal(routed.disposition, 'eval')
  assert.equal(routed.ticketId, null)
  assert.equal(routed.sessionId, null)
})

test('Salle d’abonnement : les événements deliver/resume répétés sont tous ignorés, la référence d’état ne change pas', () => {
  for (const type of ['comment', 'resume']) {
    const initial = type === 'resume'
      ? syncTicketState(subscribed(), THREAD, { status: 'ended', endReason: 'completed' })
      : subscribed()
    const first = routeThreadEvent(initial, event(`duplicate-${type}`, { type }))
    const expected = type === 'resume' ? 'resume' : 'deliver'
    assert.equal(first.disposition, expected)
    const snapshot = structuredClone(first.state)
    const second = routeThreadEvent(first.state, event(`duplicate-${type}`, {
      type, actor: 'agent', body: 'changed payload is still the same event id',
    }))
    assert.equal(second.disposition, 'ignore')
    assert.equal(second.reason, 'duplicate-event')
    assert.equal(second.duplicate, true)
    assert.equal(second.state, first.state)
    assert.equal(second.ticketId, TICKET)
    assert.deepEqual(first.state, snapshot)
    assert.equal(Object.keys(first.state.seenEvents).length, 1)
  }
})

test('Salle d’abonnement : un ancien événement rejoué après désabonnement et réabonnement est ignoré, jamais livré au nouveau propriétaire', () => {
  const first = routeThreadEvent(subscribed(), event('old-event'))
  let state = unsubscribe(first.state, THREAD)
  state = subscribe(state, {
    threadKey: THREAD, ticketId: 'ticket:github:o/r#2', sessionId: 'session-new', at: AT,
  })
  const duplicate = routeThreadEvent(state, event('old-event'))
  assert.equal(duplicate.disposition, 'ignore')
  assert.equal(duplicate.ticketId, TICKET)
  assert.equal(duplicate.sessionId, SESSION)
  assert.equal(duplicate.state, state)
  const fresh = routeThreadEvent(duplicate.state, event('fresh-event'))
  assert.equal(fresh.disposition, 'deliver')
  assert.equal(fresh.ticketId, 'ticket:github:o/r#2')
  assert.equal(fresh.sessionId, 'session-new')
})

test('Salle d’abonnement : event.id est isolé par Thread ; les ID numériques et textuels sont normalisés pour le dédoublonnage', () => {
  const otherThread = 'github:o/r#2'
  let state = subscribe(subscribed(), {
    threadKey: otherThread, ticketId: 'ticket:github:o/r#2', sessionId: 'session-b', at: AT,
  })
  const first = routeThreadEvent(state, event(1001))
  state = first.state
  const other = routeThreadEvent(state, event(1001, {
    threadKey: otherThread, ticketId: 'ignored-payload-field',
  }))
  assert.equal(other.disposition, 'deliver')
  assert.equal(other.ticketId, 'ticket:github:o/r#2')
  const duplicate = routeThreadEvent(other.state, event('1001'))
  assert.equal(duplicate.disposition, 'ignore')
  assert.equal(duplicate.threadKey, THREAD)
  assert.equal(Object.keys(duplicate.state.seenEvents).length, 2)
})

test('Salle d’abonnement : après redémarrage JSON, le dédoublonnage reste effectif et les nouveaux événements continuent d’être routés', () => {
  const first = routeThreadEvent(subscribed(), event('persisted-event'))
  const restored = createThreadSubscriptionState(JSON.parse(JSON.stringify(first.state)))
  assert.notEqual(restored, first.state)
  assert.notEqual(restored.subscriptions[THREAD], first.state.subscriptions[THREAD])
  const duplicate = routeThreadEvent(restored, event('persisted-event'))
  assert.equal(duplicate.disposition, 'ignore')
  assert.equal(duplicate.state, restored)
  const fresh = routeThreadEvent(duplicate.state, event('after-restart'))
  assert.equal(fresh.disposition, 'deliver')
  assert.equal(fresh.sessionId, SESSION)
})

test('Salle d’abonnement : les branches de routage parallèles ne modifient pas l’instantané commun ; l’écriture séquentielle à writer unique conserve les deux types d’événements', () => {
  const base = subscribed()
  const before = structuredClone(base)
  const left = routeThreadEvent(base, event('parallel-a'))
  const right = routeThreadEvent(base, event('parallel-b', { actor: 'agent' }))
  assert.deepEqual(base, before)
  assert.equal(left.state.seenEvents[Object.keys(right.state.seenEvents)[0]], undefined)
  assert.equal(right.state.seenEvents[Object.keys(left.state.seenEvents)[0]], undefined)

  const serial = routeThreadEvent(left.state, event('parallel-b', { actor: 'agent' }))
  assert.equal(serial.disposition, 'deliver')
  assert.equal(Object.keys(serial.state.seenEvents).length, 2)
  assert.equal(routeThreadEvent(serial.state, event('parallel-a')).disposition, 'ignore')
  assert.equal(routeThreadEvent(serial.state, event('parallel-b')).disposition, 'ignore')
})

test('Salle d’abonnement : champs requis, statuts invalides et statuts de Ticket invalides lègent explicitement', () => {
  assert.throws(() => subscribe(createThreadSubscriptionState(), {}), /threadKey est obligatoire/)
  assert.throws(() => subscribe(createThreadSubscriptionState(), {
    threadKey: THREAD, ticketId: TICKET,
  }), /sessionId est obligatoire/)
  assert.throws(() => subscribed({ ticketStatus: 'closed' }), /Valeur « closed » non prise en charge pour ticketStatus/)
  assert.throws(() => subscribed({ ticketStatus: 'ended', endReason: '' }), /endReason est obligatoire/)
  assert.throws(() => routeThreadEvent(subscribed(), event('')), /event\.id est obligatoire/)
  assert.throws(() => routeThreadEvent(subscribed(), { id: 'missing-thread' }), /event\.threadKey est obligatoire/)
  assert.throws(() => routeThreadEvent(subscribed(), null), /L’événement \(event\) doit être un objet/)
  const version = THREAD_SUBSCRIPTION_VERSION + 1
  assert.throws(() => createThreadSubscriptionState({ threadSubscriptionVersion: version }), {
    message: `La version threadSubscriptionVersion ${version} est incompatible avec la version prise en charge (${THREAD_SUBSCRIPTION_VERSION}).`,
  })
})
