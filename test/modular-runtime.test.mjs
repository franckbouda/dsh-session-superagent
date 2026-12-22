import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createModularRuntimeState,
  ensureTicket,
  startRuntimeAssignment,
  routeRuntimeEvent,
  completeRuntimeTicket,
  projectRuntime,
  renderRuntimePrompt,
  evaluateAdmission,
  runtimeThreadKey,
} from '../lib/rooms/modular-runtime.js'

const AT = '2026-11-22T00:00:00.000Z'
const base = { provider: 'github', repo: 'o/r', number: 1, workdir: '/tmp/ticket-1', at: AT }

function executorPort(calls = []) {
  return {
    async start(input) { calls.push(['start', input]); return { ok: true, sessionId: input.assignment.sessionId } },
    async prompt(input) { calls.push(['prompt', input]); return { ok: true } },
    async status() { return { ok: true, status: 'assigned' } },
    async stop(input) { calls.push(['stop', input]); return { ok: true } },
  }
}

test('Runtime : inline crée Ticket/Assignment/abonnement, ne sollicite pas l’Executor par défaut et est idempotent', () => {
  const first = ensureTicket({}, { ...base, sessionId: 'session-a', eventId: 'wake-1' })
  assert.equal(first.mode, 'inline')
  assert.equal(first.ticket.status, 'assigned')
  assert.equal(first.ticket.ownerSessionId, 'session-a')
  assert.equal(first.assignment.sessionId, 'session-a')
  assert.equal(first.state.subscriptions.subscriptions['github:o/r#1'].ticketId, first.ticket.id)
  assert.equal(first.ticket.history.length, 2)
  const second = ensureTicket(first.state, { ...base, sessionId: 'session-a', eventId: 'wake-1' })
  assert.equal(second.action, 'reuse')
  assert.equal(second.ticket, first.ticket)
  assert.equal(second.assignment, first.assignment)
})

test('Runtime : une session indépendante n’est créée qu’avec worker explicite, avec transmission du messageId Outbox', async () => {
  const calls = []
  const ensured = ensureTicket({}, { ...base, sessionId: 'session-a', mode: 'worker' })
  assert.equal(ensured.assignment.sessionId, `worker-${ensured.ticket.id}`)
  await startRuntimeAssignment(ensured.state, {
    ticketId: ensured.ticket.id, executor: executorPort(calls), prompt: 'start', messageId: 'outbox:1',
  })
  assert.equal(calls[0][0], 'start')
  assert.equal(calls[1][0], 'prompt')
  assert.equal(calls[1][1].messageId, 'outbox:1')
  const inline = ensureTicket({}, { ...base, sessionId: 'session-a' })
  await assert.rejects(startRuntimeAssignment(inline.state, { ticketId: inline.ticket.id, executor: executorPort() }), /startRuntimeAssignment exige une affectation explicite à une session dédiée/)
})

test('Runtime : les événements suivants sont livrés au worker d’origine ; un événement répété n’est pas réexécuté', async () => {
  const calls = []
  const ensured = ensureTicket({}, { ...base, mode: 'worker', sessionId: 'session-a' })
  const event = { threadKey: runtimeThreadKey(base), id: 'comment-1', type: 'comment', actor: 'human', body: 'continue', at: AT }
  const options = { mode: 'worker', executor: executorPort(calls), workdir: base.workdir }
  const delivered = await routeRuntimeEvent(ensured.state, event, options)
  assert.equal(delivered.disposition, 'deliver')
  assert.equal(calls.filter((call) => call[0] === 'prompt').length, 1)
  const duplicate = await routeRuntimeEvent(delivered.state, event, options)
  assert.equal(duplicate.disposition, 'ignore')
  assert.equal(calls.filter((call) => call[0] === 'prompt').length, 1)
})

test('Runtime : un commentaire humain sur ended fait resume et génère la séquence suivante ; les événements non humains sont seulement évalués', async () => {
  const ensured = ensureTicket({}, { ...base, sessionId: 'session-a' })
  const completed = await completeRuntimeTicket(ensured.state, ensured.ticket.id, { at: AT, eventId: 'done-1' })
  assert.equal(completed.ticket.status, 'ended')
  assert.equal(completed.assignment.status, 'ended')
  const event = { threadKey: runtimeThreadKey(base), id: 'comment-human', type: 'comment', actor: 'human', body: 'resume', at: AT }
  const resumed = await routeRuntimeEvent(completed.state, event, { sessionId: 'session-a', workdir: base.workdir })
  assert.equal(resumed.disposition, 'resume')
  assert.equal(resumed.ticket.status, 'assigned')
  assert.equal(resumed.ticket.resumeCount, 1)
  assert.ok(resumed.assignment.id.endsWith(':2'))

  const stopped = await completeRuntimeTicket(resumed.state, resumed.ticket.id, { at: AT, eventId: 'done-2', reason: 'completed' })
  const automated = await routeRuntimeEvent(stopped.state, { ...event, id: 'comment-bot', actor: 'agent' }, { sessionId: 'session-a', workdir: base.workdir })
  assert.equal(automated.disposition, 'eval')
  assert.equal(automated.ticket.status, 'ended')
})

test('Runtime : worker complete arrête le port réel et synchronise ended/human-stop', async () => {
  const calls = []
  const ensured = ensureTicket({}, { ...base, sessionId: 'session-a', mode: 'worker' })
  const completed = await completeRuntimeTicket(ensured.state, ensured.ticket.id, {
    mode: 'worker', executor: executorPort(calls), reason: 'human-stop', eventId: 'stop-1',
  })
  assert.equal(completed.ticket.status, 'ended')
  assert.equal(completed.ticket.endReason, 'human-stop')
  assert.equal(completed.assignment.status, 'ended')
  assert.equal(calls[0][0], 'stop')
  assert.equal(completed.state.subscriptions.subscriptions['github:o/r#1'].endReason, 'human-stop')
})

test('Runtime : la projection distingue vide et inconnu ; le prompt et l’admission à deux niveaux sont directement utilisables', async () => {
  const view = projectRuntime(createModularRuntimeState({}), { health: [] })
  assert.equal(view.records.total, 0)
  assert.equal(view.records.outbox.total, null)
  assert.equal(view.draft, null)
  assert.equal(projectRuntime({ outbox: [] }, { health: [] }).records.outbox.total, 0)
  assert.equal(view.deployment.status, 'ready')
  assert.match(renderRuntimePrompt('resume', { ticketId: 't1', reason: 'continue' }, { locale: 'en' }), /Human resume requested for t1/)
  assert.match(renderRuntimePrompt('resume', { ticketId: 't1', reason: 'continue' }, { locale: 'fr' }), /Reprise manuelle demandée pour t1/)
  assert.equal(createModularRuntimeState({ locale: 'fr-FR' }).locale, 'fr')
  let assessments = 0
  const decision = await evaluateAdmission({ candidate: {}, gate: () => 'reject', assessment: () => { assessments += 1; return 'accept' } })
  assert.equal(decision.disposition, 'reject')
  assert.equal(assessments, 0)
})

test('draft #92 : le runtime projette un seul draft sans exposer la collection', () => {
  const legacy = { base: { ticketId: 'legacy', body: '' }, value: { ticketId: 'legacy', body: 'old' }, revision: 7, phase: 'editing', dirty: true }
  const latest = { base: { ticketId: 'new', body: '' }, value: { ticketId: 'new', body: '' }, revision: 1, phase: 'clean', dirty: false }
  assert.deepEqual(projectRuntime({ draft: legacy }).draft, legacy)
  const projected = projectRuntime({ draft: legacy, drafts: [latest] })
  assert.deepEqual(projected.draft, latest)
  assert.equal(Object.hasOwn(projected, 'drafts'), false)
})

test('Runtime : le basculement inline/worker met fin à l’ancienne affectation et crée la génération suivante', async () => {
  const inline = ensureTicket({}, { ...base, sessionId: 'session-a', eventId: 'initial' })
  const calls = []
  const executor = executorPort(calls)
  const event = { threadKey: runtimeThreadKey(base), id: 'switch-event', type: 'comment', actor: 'human', body: 'continue', at: AT }
  const worker = await routeRuntimeEvent(inline.state, event, {
    mode: 'worker', sessionId: 'session-a', workdir: base.workdir, deferExecution: true, executor,
  })
  assert.equal(worker.assignment.sessionId, `worker-${worker.ticket.id}`)
  assert.ok(worker.assignment.id.endsWith(':2'))
  assert.equal(worker.state.assignments[inline.assignment.id].status, 'ended')
  await startRuntimeAssignment(worker.state, { ticketId: worker.ticket.id, executor, prompt: 'worker' })

  const back = await routeRuntimeEvent(worker.state, { ...event, id: 'switch-back' }, {
    mode: 'inline', sessionId: 'session-a', workdir: base.workdir, deferExecution: true, executor,
  })
  assert.equal(back.assignment.sessionId, 'session-a')
  assert.ok(back.assignment.id.endsWith(':3'))
  assert.equal(back.state.assignments[worker.assignment.id].status, 'ended')
  assert.ok(calls.some((call) => call[0] === 'stop'))
})

// Issue 147 : ensureTicket transmet le titre de la forge — masqué (secrets reconnus),
// conservé pour les appels sans titre, rafraîchi quand la forge le change.
test('Issue 147 : ensureTicket transmet le titre avec masquage, conservation et rafraîchissement', () => {
  const ensured = ensureTicket({}, {
    ...base, sessionId: 'session-a',
    title: 'Corriger le panneau (ghp_abcdefghijklmnopqrstuvwxyz0123456789)',
  })
  assert.ok(!ensured.ticket.title.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), 'le jeton doit être masqué')
  assert.ok(ensured.ticket.title.includes('Corriger le panneau'))
  assert.ok(ensured.ticket.title.includes('***'))
  // Un appel sans titre conserve le titre existant (null = « pas d'information neuve »).
  const kept = ensureTicket(ensured.state, { ...base, sessionId: 'session-a' })
  assert.equal(kept.ticket.title, ensured.ticket.title)
  // Le titre change sur la forge → rafraîchi, sans événement d'histoire ni nouveau cycle.
  const historyBefore = ensured.ticket.history.length
  const refreshed = ensureTicket(kept.state, { ...base, sessionId: 'session-a', title: 'Titre corrigé sur la forge' })
  assert.equal(refreshed.ticket.title, 'Titre corrigé sur la forge')
  assert.equal(refreshed.ticket.history.length, historyBefore)
  assert.equal(refreshed.action, 'reuse')
  // La projection sert le titre au panneau.
  assert.equal(projectRuntime(refreshed.state, { health: [] }).records.records[0].title, 'Titre corrigé sur la forge')
})
