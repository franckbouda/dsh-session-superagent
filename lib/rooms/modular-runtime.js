/** Runtime modulaire mono-utilisateur : compose Ticket/abonnements/Assignment/Admission, sans écrire directement l’hôte ni l’Outbox. */
import { create as createTicket, resume as resumeTicket, end as endTicket, setTitle as setTicketTitle } from './ticket-state.js'
import { redact } from '../redact.js'
import { createThreadSubscriptionState, subscribe, unsubscribe, syncTicketState, routeThreadEvent } from './thread-subscription.js'
import { planAssignment, startAssignment, promptAssignment, stopAssignment, transitionAssignment } from './execution-assignment.js'
import { workerSessionId } from './executor-host.js'
import { evaluateAdmission } from './admission-eval.js'
import { projectRecords, projectExecution, projectDeployment } from './ticket-projection.js'
import { selectTicketDraft } from './draft.js'
import { createPromptConfig } from './prompt-config.js'
import { createI18n, normalizeLanguage } from './i18n.js'

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function required(value, name) {
  const text = String(value ?? '').trim()
  if (!text) throw new TypeError(`Le champ ${name} est obligatoire.`)
  return text
}

export function runtimeThreadKey({ provider = 'github', repo, number } = {}) {
  return `${provider}:${required(repo, 'repo')}#${required(number, 'number')}`
}

export function runtimeTicketId(threadKey) {
  return `ticket:${required(threadKey, 'threadKey')}`
}

export function createModularRuntimeState(fields = {}) {
  const source = isObject(fields) ? fields : {}
  const state = {
    ...source,
    tickets: isObject(source.tickets) ? { ...source.tickets } : {},
    subscriptions: createThreadSubscriptionState(source.subscriptions),
    assignments: isObject(source.assignments) ? { ...source.assignments } : {},
    promptConfig: createPromptConfig(source.promptConfig),
  }
  // Issue #52 : le moteur n’écrit plus de locale implicite dans l’état. Le défaut
  // « zh » du schéma est indissociable d’une configuration absente (cordis le remplit
  // avant apply()) ; le persister épinglait le panneau en chinois même avec un
  // navigateur français ou une config « fr » explicite. Une locale fournie est
  // conservée et normalisée ; un « zh » legacy déjà sur disque reste, mais la
  // projection ne le lit plus.
  if (typeof source.locale === 'string' && source.locale.trim()) state.locale = normalizeLanguage(source.locale)
  else delete state.locale
  return state
}

function latestAssignment(state, ticket) {
  if (ticket.assignmentId && state.assignments[ticket.assignmentId]) return state.assignments[ticket.assignmentId]
  const rows = Object.values(state.assignments).filter((row) => row.ticketId === ticket.id)
  return rows.filter((row) => row.status !== 'ended').at(-1) || rows.at(-1) || null
}

function commitTicketView(state, { ticket, assignment, subscriptions }) {
  return {
    ...state,
    tickets: { ...state.tickets, [ticket.id]: ticket },
    assignments: { ...state.assignments, [assignment.id]: assignment },
    subscriptions,
  }
}

// Préparer le ticket et son affectation sans démarrer l’exécuteur.
export function ensureTicket(input, spec = {}) {
  const state = createModularRuntimeState(input)
  const mode = spec.mode === 'worker' ? 'worker' : 'inline'
  const threadKey = spec.threadKey || runtimeThreadKey(spec)
  const ticketId = runtimeTicketId(threadKey)
  const previous = state.tickets[ticketId] || null
  if (previous && previous.status === 'ended') {
    return { state, ticket: previous, assignment: latestAssignment(state, previous), action: 'ended', mode }
  }
  // Issue 147 : le titre de la forge transite par ici — masqué (secrets reconnus) puis
  // conservé. `undefined`/`null` = « pas d'information neuve » : le titre existant est
  // préservé ; un titre différent rafraîchit le ticket sans événement d'histoire.
  const incomingTitle = spec.title === undefined || spec.title === null ? null : redact(String(spec.title))
  const base = previous || createTicket({
    id: ticketId, threadKey, at: spec.at, title: incomingTitle,
    eventId: spec.eventId ? `${spec.eventId}:create` : undefined, detail: spec.detail,
  })
  const created = previous && incomingTitle !== null && incomingTitle !== (previous.title ?? null)
    ? setTicketTitle(base, { title: incomingTitle })
    : base
  const sessionId = mode === 'worker' ? workerSessionId(ticketId) : required(spec.sessionId, 'sessionId')
  const workdir = spec.workdir || previous && previous.workdir
  const previousAssignment = latestAssignment(state, created)
  const planned = planAssignment({
    ticket: created,
    assignment: previousAssignment,
    sessionId, workdir,
    retry: spec.retry === true,
    at: spec.at, eventId: spec.eventId ? `${spec.eventId}:assign` : undefined, detail: spec.detail,
  })
  // L’identifiant de la session dédiée est commun à toutes les veilles du ticket.
  // Conserver la session du projet à la création, y compris lors d’une reprise.
  if (mode === 'worker' && planned.action === 'start') {
    const origin = spec.sessionId === sessionId ? previousAssignment?.originSessionId : spec.sessionId
    if (origin) planned.assignment = { ...planned.assignment, originSessionId: origin }
  }
  let subscriptions = state.subscriptions
  const active = subscriptions.subscriptions[threadKey]
  if (active && active.active === true
    && (active.ticketId !== ticketId || active.sessionId !== planned.assignment.sessionId)) {
    subscriptions = unsubscribe(subscriptions, threadKey)
  }
  subscriptions = subscribe(subscriptions, {
    threadKey, ticketId, sessionId: planned.assignment.sessionId,
    ticketStatus: planned.ticket.status, endReason: planned.ticket.endReason,
    at: spec.at,
  })
  subscriptions = syncTicketState(subscriptions, threadKey, {
    status: planned.ticket.status, endReason: planned.ticket.endReason,
  })
  return {
    state: commitTicketView(state, { ...planned, subscriptions }),
    ticket: planned.ticket,
    assignment: planned.assignment,
    action: previous ? planned.action : 'start',
    mode,
  }
}

// Un démarrage explicite en mode worker est nécessaire pour invoquer l’exécuteur.
export async function startRuntimeAssignment(input, { ticketId, executor, prompt, messageId } = {}) {
  const state = createModularRuntimeState(input)
  const ticket = state.tickets[required(ticketId, 'ticketId')]
  if (!ticket) throw new Error(`Ticket introuvable · ${ticketId}`)
  const assignment = latestAssignment(state, ticket)
  if (!assignment) throw new Error(`Aucune affectation pour le ticket ${ticketId}.`)
  if (assignment.sessionId !== workerSessionId(ticket.id)) throw new Error('startRuntimeAssignment exige une affectation explicite à une session dédiée.')
  const started = await startAssignment({ executor, ticket, assignment })
  const prompted = prompt === undefined ? null : await promptAssignment({ executor, ticket, assignment, prompt, messageId })
  return { state, ticket, assignment, receipt: started.receipt, promptReceipt: prompted && prompted.receipt }
}

// Router un événement et renvoyer le nouvel état. Les actions externes passent par l’exécuteur.
export async function routeRuntimeEvent(input, event = {}, options = {}) {
  const state = createModularRuntimeState(input)
  const mode = options.mode === 'worker' ? 'worker' : 'inline'
  const routed = routeThreadEvent(state.subscriptions, event)
  let next = { ...state, subscriptions: routed.state }
  let ticket = routed.ticketId
    ? next.tickets[routed.ticketId] || null
    : next.tickets[runtimeTicketId(routed.threadKey)] || null
  let assignment = ticket ? latestAssignment(next, ticket) : null

  if (routed.disposition === 'deliver' && ticket && assignment && assignment.status !== 'ended') {
    const currentMode = String(assignment.sessionId).startsWith('worker-') ? 'worker' : 'inline'
    if (currentMode !== mode) {
      let previous = assignment
      if (currentMode === 'worker') {
        if (!options.executor) throw new Error('Le passage du mode worker au mode inline nécessite un exécuteur pour arrêter la session dédiée précédente.')
        previous = (await stopAssignment({ executor: options.executor, ticket, assignment, reason: 'execution-mode-changed' })).assignment
      } else {
        previous = transitionAssignment(assignment, 'ended')
      }
      next = { ...next, assignments: { ...next.assignments, [previous.id]: previous } }
      const replanned = ensureTicket(next, {
        threadKey: ticket.threadKey,
        sessionId: options.sessionId || ticket.ownerSessionId,
        workdir: options.workdir || ticket.workdir,
        mode, at: event.at, eventId: routed.eventId,
      })
      next = replanned.state
      ticket = replanned.ticket
      assignment = replanned.assignment
    }
  }

  if (routed.disposition === 'resume' && ticket) {
    const resumed = resumeTicket(ticket, {
      actor: 'human', at: event.at, eventId: routed.eventId ? `${routed.eventId}:resume` : undefined, detail: event.body || event.detail,
    })
    // Enregistrer d’abord la reprise explicite. Un commentaire ne doit pas réactiver un ticket terminé.
    next = { ...next, tickets: { ...next.tickets, [ticket.id]: resumed } }
    const replanned = ensureTicket(next, {
      threadKey: ticket.threadKey,
      sessionId: options.sessionId || ticket.ownerSessionId,
      workdir: options.workdir || ticket.workdir,
      mode, at: event.at, eventId: routed.eventId,
    })
    next = replanned.state
    ticket = replanned.ticket
    assignment = replanned.assignment
  }

  if (mode === 'worker' && !options.deferExecution && (routed.disposition === 'deliver' || routed.disposition === 'resume') && ticket && assignment) {
    await startRuntimeAssignment(next, {
      ticketId: ticket.id,
      executor: options.executor,
      prompt: event.body || event.detail || 'continue',
      messageId: routed.eventId,
    })
  }
  return { state: next, ticket, assignment, disposition: routed.disposition, reason: routed.reason }
}

// La clôture peut arrêter un worker. Une exécution locale ne nécessite que la mise à jour de l’état.
export async function completeRuntimeTicket(input, ticketId, options = {}) {
  const state = createModularRuntimeState(input)
  const ticket = state.tickets[required(ticketId, 'ticketId')]
  if (!ticket) throw new Error(`Ticket introuvable · ${ticketId}`)
  const assignment = latestAssignment(state, ticket)
  const reason = options.reason || 'completed'
  let nextAssignment = assignment
  if (assignment && assignment.status !== 'ended') {
    // L’hôte peut utiliser l’affectation enregistrée sans reproduire la logique de latestAssignment.
    const mode = options.mode === 'persisted'
      ? (String(assignment.sessionId).startsWith('worker-') ? 'worker' : 'inline')
      : options.mode
    nextAssignment = mode === 'worker'
      ? (await stopAssignment({ executor: options.executor, ticket, assignment, reason })).assignment
      : transitionAssignment(assignment, 'ended')
  }
  const ended = endTicket(ticket, {
    at: options.at, eventId: options.eventId, reason, detail: options.detail,
  })
  const subscriptions = syncTicketState(state.subscriptions, ticket.threadKey, { status: 'ended', endReason: reason })
  return {
    state: {
      ...state,
      tickets: { ...state.tickets, [ticket.id]: ended },
      assignments: nextAssignment ? { ...state.assignments, [nextAssignment.id]: nextAssignment } : state.assignments,
      subscriptions,
    },
    ticket: ended,
    assignment: nextAssignment,
  }
}

export function projectRuntime(input, healthOptions = {}) {
  const state = createModularRuntimeState(input)
  const subscriptions = state.subscriptions.subscriptions
  const outbox = state.outbox && Array.isArray(state.outbox.outbox) ? state.outbox.outbox : state.outbox
  return {
    records: projectRecords({ tickets: state.tickets, subscriptions, assignments: state.assignments, outbox }),
    execution: projectExecution({ tickets: state.tickets, subscriptions, assignments: state.assignments, outbox, ...healthOptions, paused: state.executorPaused === true || healthOptions.paused }),
    deployment: projectDeployment(healthOptions),
    draft: selectTicketDraft(state),
    actions: true,
    locale: state.locale,
  }
}

export function renderRuntimePrompt(key, values, options = {}) {
  const config = createPromptConfig(options.promptConfig)
  return createI18n(config, { language: options.locale }).t(key, values)
}

export { evaluateAdmission }
