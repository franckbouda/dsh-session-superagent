import assert from 'node:assert/strict'
import test from 'node:test'

import {
  create as createTicket,
  end as endTicket,
  resume as resumeTicket,
  wait as waitTicket,
} from '../lib/rooms/ticket-state.js'
import {
  assertAbsoluteWorkdir,
  assertExecutorPort,
  createAssignment,
  planAssignment,
  promptAssignment,
  retryAssignment,
  startAssignment,
  statusAssignment,
  stopAssignment,
  transitionAssignment,
} from '../lib/rooms/execution-assignment.js'

const AT = '2026-11-21T12:00:00.000Z'
const LATER = '2026-11-21T12:01:00.000Z'
const THREAD = 'github:o/r#1'
const TICKET_ID = `ticket:${THREAD}`
const SESSION = 'worker-session'
const WORKDIR = '/work/ticket-1'

function planned() {
  const ticket = createTicket({ threadKey: THREAD, at: AT })
  return planAssignment({ ticket, sessionId: SESSION, workdir: WORKDIR, at: AT })
}

function executorStub(overrides = {}) {
  const calls = []
  const executor = {
    async start(context) { calls.push({ method: 'start', context }); return { ok: true, id: 'start' } },
    async prompt(context) { calls.push({ method: 'prompt', context }); return { ok: true, id: 'prompt' } },
    async status(context) { calls.push({ method: 'status', context }); return { ok: true, status: 'waiting' } },
    async stop(context) { calls.push({ method: 'stop', context }); return { ok: true, id: 'stop' } },
    ...overrides,
  }
  return { executor, calls }
}

test('Assignment : la première planification crée un DTO à ID déterministe et lie le Ticket uniquement via ticket-state', () => {
  const source = createTicket({ threadKey: THREAD, at: AT })
  const before = structuredClone(source)
  const out = planAssignment({ ticket: source, sessionId: SESSION, workdir: WORKDIR, at: AT })

  assert.equal(out.action, 'start')
  assert.deepEqual(out.assignment, {
    id: `assign:${TICKET_ID}:1`,
    ticketId: TICKET_ID,
    sessionId: SESSION,
    workdir: WORKDIR,
    status: 'assigned',
    attempts: 1,
  })
  assert.equal(out.ticket.status, 'assigned')
  assert.equal(out.ticket.ownerSessionId, SESSION)
  assert.equal(out.ticket.workdir, WORKDIR)
  assert.equal(out.ticket.assignmentId, out.assignment.id)
  assert.deepEqual(source, before, 'Le Ticket d’entrée ne doit pas être modifié')
})

test('Assignment : les chemins absolus POSIX, Windows et UNC sont acceptés ; les chemins relatifs et les valeurs vides sont refusés explicitement', () => {
  for (const path of ['/work/a', 'C:\\work\\a', 'D:/work/a', '\\\\server\\share\\work']) {
    assert.equal(assertAbsoluteWorkdir(path), path)
  }
  for (const path of ['', 'relative/work', './work', '../work', 'C:relative', 'bad\0path', null, undefined]) {
    assert.throws(() => assertAbsoluteWorkdir(path), /workdir/)
  }
  assert.throws(() => createAssignment({ ticketId: TICKET_ID, sessionId: SESSION, workdir: 'relative' }), /workdir doit être un chemin absolu/)
})

test('Assignment : la réutilisation d’une affectation active conserve l’objet, attempts et le Ticket, sans produire un second historique', () => {
  const first = planned()
  const out = planAssignment({
    ticket: first.ticket,
    assignment: first.assignment,
    sessionId: SESSION,
    workdir: WORKDIR,
    at: LATER,
  })
  assert.equal(out.action, 'reuse')
  assert.equal(out.assignment, first.assignment)
  assert.equal(out.ticket, first.ticket)
  assert.equal(out.assignment.attempts, 1)
  assert.equal(out.ticket.history.length, first.ticket.history.length)
})

test('Assignment : une affectation active ne doit pas changer session/workdir en douce, ni se lier à un autre Ticket', () => {
  const first = planned()
  assert.throws(() => planAssignment({
    ticket: first.ticket, assignment: first.assignment, sessionId: 'other-session', workdir: WORKDIR,
  }), /Impossible de modifier sessionId pour une affectation active/)
  assert.throws(() => planAssignment({
    ticket: first.ticket, assignment: first.assignment, sessionId: SESSION, workdir: '/work/other',
  }), /Impossible de modifier workdir pour une affectation active/)
  assert.throws(() => planAssignment({
    ticket: createTicket({ threadKey: 'github:o/r#2', at: AT }),
    assignment: first.assignment,
    sessionId: SESSION,
    workdir: WORKDIR,
  }), /assignment\.ticketId doit correspondre à ticket\.id/)
})

test('Assignment : la réutilisation en attente n’active pas ; seul un retry explicite incrémente attempts et rétablit assigned', () => {
  const first = planned()
  const waitingTicket = waitTicket(first.ticket, { at: LATER, detail: 'idle' })
  const waitingAssignment = transitionAssignment(first.assignment, 'waiting')

  const reused = planAssignment({ ticket: waitingTicket, assignment: waitingAssignment })
  assert.equal(reused.action, 'reuse')
  assert.equal(reused.ticket, waitingTicket)
  assert.equal(reused.assignment, waitingAssignment)
  assert.equal(reused.ticket.status, 'waiting')

  const retried = planAssignment({ ticket: waitingTicket, assignment: waitingAssignment, retry: true, at: LATER })
  assert.equal(retried.action, 'retry')
  assert.equal(retried.assignment.id, first.assignment.id)
  assert.equal(retried.assignment.status, 'assigned')
  assert.equal(retried.assignment.attempts, 2)
  assert.equal(retried.ticket.status, 'assigned')
  assert.equal(waitingAssignment.status, 'waiting')
  assert.equal(waitingAssignment.attempts, 1)
})

test('Assignment : ended ne peut pas être retryé sur place ; après un resume humain, la séquence suivante est générée et attempts réinitialisé', () => {
  const first = planned()
  const endedAssignment = transitionAssignment(first.assignment, 'ended')
  assert.throws(() => retryAssignment(endedAssignment), /Impossible de relancer une affectation terminée/)

  const endedTicket = endTicket(first.ticket, { at: LATER, reason: 'done' })
  assert.throws(() => planAssignment({
    ticket: endedTicket, assignment: endedAssignment, sessionId: SESSION, workdir: WORKDIR,
  }), /Impossible d’affecter un ticket terminé\. Une reprise manuelle est nécessaire/)

  const reopened = resumeTicket(endedTicket, { actor: 'human', at: LATER })
  const next = planAssignment({
    ticket: reopened, assignment: endedAssignment, sessionId: SESSION, workdir: WORKDIR, at: LATER,
  })
  assert.equal(next.action, 'start')
  assert.equal(next.assignment.id, `assign:${TICKET_ID}:2`)
  assert.equal(next.assignment.attempts, 1)
  assert.equal(next.assignment.status, 'assigned')
  assert.equal(endedAssignment.status, 'ended')
})

test('Port Executor : l’absence de start/prompt/status/stop échoue explicitement ; aucune des quatre opérations ne régresse en silence', async () => {
  const current = planned()
  const methods = ['start', 'prompt', 'status', 'stop']
  const operations = (executor) => ({
    start: () => startAssignment({ executor, ticket: current.ticket, assignment: current.assignment }),
    prompt: () => promptAssignment({ executor, ticket: current.ticket, assignment: current.assignment, prompt: 'continue' }),
    status: () => statusAssignment({ executor, ticket: current.ticket, assignment: current.assignment }),
    stop: () => stopAssignment({ executor, ticket: current.ticket, assignment: current.assignment }),
  })

  for (const missing of methods) {
    const { executor } = executorStub()
    delete executor[missing]
    const expected = { name: 'TypeError', message: `Il manque la méthode obligatoire ${missing} dans l’interface de l’exécuteur.` }
    assert.throws(() => assertExecutorPort(executor), expected)
    const byName = operations(executor)
    for (const [name, invoke] of Object.entries(byName)) {
      await assert.rejects(invoke, expected, `${name} doit vérifier ${missing}`)
    }
  }
  await assert.rejects(operations(null).start, /L’interface de l’exécuteur \(executor\) est obligatoire/)
})

test('Executor start : n’appelle que le port injecté et transmet Ticket/Assignment ; la même affectation est conservée après succès', async () => {
  const current = planned()
  const { executor, calls } = executorStub()
  const out = await startAssignment({ executor, ticket: current.ticket, assignment: current.assignment })
  assert.equal(out.assignment, current.assignment)
  assert.equal(out.receipt.id, 'start')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'start')
  assert.equal(calls[0].context.ticket, current.ticket)
  assert.equal(calls[0].context.assignment, current.assignment)
})

test('Executor prompt : transmet un prompt non vide ; ended ou un appel vide ne touchent pas le port', async () => {
  const current = planned()
  const { executor, calls } = executorStub()
  const out = await promptAssignment({
    executor, ticket: current.ticket, assignment: current.assignment, prompt: 'continue with tests',
  })
  assert.equal(out.assignment, current.assignment)
  assert.equal(calls[0].context.prompt, 'continue with tests')
  await assert.rejects(promptAssignment({
    executor, ticket: current.ticket, assignment: current.assignment, prompt: '',
  }), /prompt/)
  await assert.rejects(promptAssignment({
    executor, ticket: current.ticket, assignment: transitionAssignment(current.assignment, 'ended'), prompt: 'x',
  }), /Impossible d’exécuter une affectation terminée/)
  assert.equal(calls.length, 1)
})

test('Executor status : valide l’accusé sans modifier le statut ; un statut identique réutilise l’objet, ended ne peut pas être rouvert', async () => {
  const current = planned()
  const { executor, calls } = executorStub()
  const waiting = await statusAssignment({ executor, ticket: current.ticket, assignment: current.assignment })
  assert.equal(waiting.assignment.status, 'waiting')
  assert.equal(current.assignment.status, 'assigned')
  assert.equal(calls[0].context.assignment, current.assignment)

  const same = await statusAssignment({ executor, ticket: waiting.ticket, assignment: waiting.assignment })
  assert.equal(same.assignment, waiting.assignment)

  const endedPort = executorStub({ status: async () => 'ended' })
  const ended = await statusAssignment({ executor: endedPort.executor, ticket: current.ticket, assignment: current.assignment })
  assert.equal(ended.assignment.status, 'ended')
  const reopenPort = executorStub({ status: async () => ({ status: 'assigned' }) })
  await assert.rejects(statusAssignment({
    executor: reopenPort.executor, ticket: current.ticket, assignment: ended.assignment,
  }), /Une affectation terminée ne peut pas redevenir active/)
})

test('Executor status : statut inconnu et ok:false sont tous deux des échecs ; on ne devine pas l’état d’exécution', async () => {
  const current = planned()
  for (const receipt of [null, {}, { status: 'running' }, 'unknown', { ok: false, status: 'waiting', error: 'offline' }]) {
    let calls = 0
    const { executor } = executorStub({ status: async () => { calls += 1; return receipt } })
    await assert.rejects(statusAssignment({ executor, ticket: current.ticket, assignment: current.assignment }))
    assert.equal(current.assignment.status, 'assigned')
    assert.equal(calls, 1)
  }
})

test('Executor stop : après succès, passage à ended ; un stop répété est idempotent et ne rappelle pas le port', async () => {
  const current = planned()
  const { executor, calls } = executorStub()
  const stopped = await stopAssignment({
    executor, ticket: current.ticket, assignment: current.assignment, reason: 'human stop',
  })
  assert.equal(stopped.assignment.status, 'ended')
  assert.equal(current.assignment.status, 'assigned')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].context.reason, 'human stop')

  const again = await stopAssignment({ executor, ticket: current.ticket, assignment: stopped.assignment })
  assert.equal(again.assignment, stopped.assignment)
  assert.equal(again.receipt, null)
  assert.equal(calls.length, 1)
})

test('Executor : une levée d’erreur ou ok:false ne fabrique pas un statut de succès ; les entrées Ticket et Assignment restent inchangées', async () => {
  const current = planned()
  const beforeTicket = structuredClone(current.ticket)
  const beforeAssignment = structuredClone(current.assignment)

  for (const method of ['start', 'prompt', 'status', 'stop']) {
    for (const failure of [new Error(`${method} failed`), { ok: false, error: `${method} rejected` }, { ok: false }]) {
      const { executor } = executorStub({
        [method]: async () => { if (failure instanceof Error) throw failure; return failure },
      })
      const args = { executor, ticket: current.ticket, assignment: current.assignment, prompt: 'continue', reason: 'stop' }
      const invoke = {
        start: startAssignment,
        prompt: promptAssignment,
        status: statusAssignment,
        stop: stopAssignment,
      }[method]
      const message = failure.message || failure.error || `L’exécuteur n’a pas confirmé l’opération ${method}.`
      await assert.rejects(invoke(args), { message })
      assert.deepEqual(current.ticket, beforeTicket)
      assert.deepEqual(current.assignment, beforeAssignment)
    }
  }
})

test('Executor : revérifie workdir, propriété du Ticket et attempts avant l’appel du port ; un DTO défectueux n’est pas envoyé', async () => {
  const current = planned()
  const { executor, calls } = executorStub()
  for (const assignment of [
    { ...current.assignment, workdir: 'relative' },
    { ...current.assignment, ticketId: 'ticket:other' },
    { ...current.assignment, attempts: 0 },
    { ...current.assignment, sessionId: '' },
  ]) {
    await assert.rejects(startAssignment({ executor, ticket: current.ticket, assignment }))
  }
  assert.equal(calls.length, 0)
})
