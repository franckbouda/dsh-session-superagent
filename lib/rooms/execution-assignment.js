// Planifier l’affectation du ticket puis déléguer l’exécution à l’adaptateur de l’hôte.
import { posix, win32 } from 'node:path'
import { assign as assignTicket } from './ticket-state.js'

const EXECUTOR_METHODS = Object.freeze(['start', 'prompt', 'status', 'stop'])
const ASSIGNMENT_STATUSES = new Set(['assigned', 'waiting', 'ended'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requiredText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} doit être une chaîne de caractères non vide.`)
  return value
}

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} doit être un entier sûr strictement positif.`)
  return value
}

// Reconnaître les chemins Windows et POSIX quelle que soit la plateforme du serveur.
export function assertAbsoluteWorkdir(workdir) {
  requiredText(workdir, 'workdir')
  if (workdir.includes('\0') || (!posix.isAbsolute(workdir) && !win32.isAbsolute(workdir))) {
    throw new TypeError('workdir doit être un chemin absolu.')
  }
  return workdir
}

// Une capacité d’exécution manquante doit être signalée sans changer de destination.
export function assertExecutorPort(executor) {
  if (!isObject(executor)) throw new TypeError('L’interface de l’exécuteur (executor) est obligatoire.')
  for (const method of EXECUTOR_METHODS) {
    if (typeof executor[method] !== 'function') {
      throw new TypeError(`Il manque la méthode obligatoire ${method} dans l’interface de l’exécuteur.`)
    }
  }
  return executor
}

export function assertAssignment(assignment) {
  if (!isObject(assignment)) throw new TypeError('L’affectation (assignment) est obligatoire.')
  requiredText(assignment.id, 'assignment.id')
  requiredText(assignment.ticketId, 'assignment.ticketId')
  requiredText(assignment.sessionId, 'assignment.sessionId')
  assertAbsoluteWorkdir(assignment.workdir)
  if (!ASSIGNMENT_STATUSES.has(assignment.status)) {
    throw new TypeError(`Choisissez une valeur autorisée pour assignment.status parmi ${[...ASSIGNMENT_STATUSES].join(', ')}.`)
  }
  positiveInteger(assignment.attempts, 'assignment.attempts')
  return assignment
}

// Chaque nouvelle affectation possède son propre compteur de tentatives.
export function createAssignment({ ticketId, sessionId, workdir, sequence = 1, attempts = 1 } = {}) {
  requiredText(ticketId, 'ticketId')
  requiredText(sessionId, 'sessionId')
  positiveInteger(sequence, 'sequence')
  positiveInteger(attempts, 'attempts')
  return {
    id: `assign:${ticketId}:${sequence}`,
    ticketId,
    sessionId,
    workdir: assertAbsoluteWorkdir(workdir),
    status: 'assigned',
    attempts,
  }
}

// Une affectation terminée ne peut pas être relancée sur place.
export function retryAssignment(assignment) {
  assertAssignment(assignment)
  if (assignment.status === 'ended') throw new Error('Impossible de relancer une affectation terminée. Créez une nouvelle affectation.')
  if (assignment.attempts >= Number.MAX_SAFE_INTEGER) throw new RangeError('Le compteur assignment.attempts a atteint sa limite.')
  return { ...assignment, status: 'assigned', attempts: assignment.attempts + 1 }
}

// Appliquer le retour de l’exécuteur sans rouvrir les affectations terminées.
export function transitionAssignment(assignment, status) {
  assertAssignment(assignment)
  if (!ASSIGNMENT_STATUSES.has(status)) throw new TypeError(`Statut d’affectation inconnu « ${String(status)} ».`)
  if (assignment.status === 'ended' && status !== 'ended') {
    throw new Error('Une affectation terminée ne peut pas redevenir active.')
  }
  return assignment.status === status ? assignment : { ...assignment, status }
}

function nextSequence(assignment) {
  const match = /:(\d+)$/.exec(assignment.id)
  if (!match) throw new TypeError('Indiquez sequence si l’identifiant de l’affectation précédente ne se termine pas par un numéro.')
  const previous = Number(match[1])
  if (!Number.isSafeInteger(previous) || previous >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Impossible d’incrémenter le numéro de séquence de l’affectation.')
  }
  return previous + 1
}

// Une nouvelle affectation démarre le travail. La réutilisation d’une affectation active
// ne compte comme tentative que lors d’une demande explicite.
export function planAssignment({
  ticket,
  assignment = null,
  sessionId,
  workdir,
  retry = false,
  sequence,
  at,
  eventId,
  detail,
} = {}) {
  if (!isObject(ticket)) throw new TypeError('Le ticket est obligatoire.')
  const ticketId = requiredText(ticket.id, 'ticket.id')
  if (assignment !== null) {
    assertAssignment(assignment)
    if (assignment.ticketId !== ticketId) throw new TypeError('assignment.ticketId doit correspondre à ticket.id.')
  }
  if (typeof retry !== 'boolean') throw new TypeError('retry doit être un booléen.')

  const nextSessionId = requiredText(sessionId ?? assignment?.sessionId, 'sessionId')
  const nextWorkdir = assertAbsoluteWorkdir(workdir ?? assignment?.workdir)
  let nextAssignment
  let action

  if (assignment === null) {
    nextAssignment = createAssignment({
      ticketId,
      sessionId: nextSessionId,
      workdir: nextWorkdir,
      sequence: sequence ?? 1,
    })
    action = 'start'
  } else if (assignment.status === 'ended') {
    // Un ticket terminé doit être repris manuellement avant toute nouvelle affectation.
    nextAssignment = createAssignment({
      ticketId,
      sessionId: nextSessionId,
      workdir: nextWorkdir,
      sequence: sequence ?? nextSequence(assignment),
    })
    action = 'start'
  } else {
    if (nextSessionId !== assignment.sessionId) throw new TypeError('Impossible de modifier sessionId pour une affectation active.')
    if (nextWorkdir !== assignment.workdir) throw new TypeError('Impossible de modifier workdir pour une affectation active.')
    nextAssignment = retry ? retryAssignment(assignment) : assignment
    action = retry ? 'retry' : 'reuse'
  }

  let nextTicket = ticket
  if (action === 'reuse' && nextAssignment.status === 'waiting') {
    // Réutiliser une affectation en attente ne doit pas réactiver le ticket.
    if (ticket.status !== 'waiting'
      || ticket.assignmentId !== nextAssignment.id
      || ticket.ownerSessionId !== nextAssignment.sessionId
      || ticket.workdir !== nextAssignment.workdir) {
      throw new Error('Pour réactiver une affectation en attente, définissez retry sur true.')
    }
  } else {
    nextTicket = assignTicket(ticket, {
      sessionId: nextAssignment.sessionId,
      workdir: nextAssignment.workdir,
      assignmentId: nextAssignment.id,
      at,
      eventId,
      detail,
    })
  }
  return { ticket: nextTicket, assignment: nextAssignment, action }
}

function executionContext(ticket, assignment) {
  if (!isObject(ticket)) throw new TypeError('Le ticket est obligatoire.')
  requiredText(ticket.id, 'ticket.id')
  assertAssignment(assignment)
  if (assignment.ticketId !== ticket.id) throw new TypeError('assignment.ticketId doit correspondre à ticket.id.')
  return { ticket, assignment }
}

function assertActive(assignment) {
  if (assignment.status === 'ended') throw new Error('Impossible d’exécuter une affectation terminée.')
}

function assertSuccessfulReceipt(receipt, method) {
  if (isObject(receipt) && receipt.ok === false) {
    throw new Error(String(receipt.error || `L’exécuteur n’a pas confirmé l’opération ${method}.`))
  }
}

export async function startAssignment({ executor, ticket, assignment } = {}) {
  assertExecutorPort(executor)
  const context = executionContext(ticket, assignment)
  assertActive(assignment)
  const receipt = await executor.start(context)
  assertSuccessfulReceipt(receipt, 'start')
  return { ticket, assignment, receipt }
}

export async function promptAssignment({ executor, ticket, assignment, prompt, messageId } = {}) {
  assertExecutorPort(executor)
  const context = executionContext(ticket, assignment)
  assertActive(assignment)
  requiredText(prompt, 'prompt')
  const receipt = await executor.prompt({ ...context, prompt, messageId })
  assertSuccessfulReceipt(receipt, 'prompt')
  return { ticket, assignment, receipt }
}

function receiptStatus(receipt) {
  const status = typeof receipt === 'string' ? receipt : receipt?.status
  if (!ASSIGNMENT_STATUSES.has(status)) {
    throw new TypeError('La réponse de l’exécuteur à status doit indiquer assigned, waiting ou ended.')
  }
  return status
}

export async function statusAssignment({ executor, ticket, assignment } = {}) {
  assertExecutorPort(executor)
  const context = executionContext(ticket, assignment)
  const receipt = await executor.status(context)
  assertSuccessfulReceipt(receipt, 'status')
  const nextAssignment = transitionAssignment(assignment, receiptStatus(receipt))
  return { ticket, assignment: nextAssignment, receipt }
}

export async function stopAssignment({ executor, ticket, assignment, reason = 'stopped' } = {}) {
  assertExecutorPort(executor)
  const context = executionContext(ticket, assignment)
  requiredText(reason, 'reason')
  if (assignment.status === 'ended') return { ticket, assignment, receipt: null }
  const receipt = await executor.stop({ ...context, reason })
  assertSuccessfulReceipt(receipt, 'stop')
  return { ticket, assignment: transitionAssignment(assignment, 'ended'), receipt }
}
