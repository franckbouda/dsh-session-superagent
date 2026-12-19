// Le cycle de vie du ticket va de l’ouverture à l’affectation puis à l’attente ou à la clôture.
// La reprise d’un ticket clôturé requiert une action explicite.

const STATUSES = new Set(['open', 'assigned', 'waiting', 'ended'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)]))
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value)) deepFreeze(child)
  return Object.freeze(value)
}

function isDeepFrozen(value) {
  if (!value || typeof value !== 'object') return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

function unchanged(ticket) {
  return isDeepFrozen(ticket) ? ticket : deepFreeze(clone(ticket))
}

function optionsObject(options) {
  if (!isObject(options)) throw new TypeError('Le paramètre options doit être un objet.')
  return options
}

function requiredText(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} doit être une chaîne de caractères non vide.`)
  return value
}

function nullableText(value, name) {
  return value === undefined || value === null ? null : requiredText(value, name)
}

function detailText(value) {
  return value === undefined || value === null ? '' : String(value)
}

function eventAt(at) {
  return at === undefined ? new Date().toISOString() : requiredText(at, 'at')
}

function makeEvent(type, at, detail, eventId) {
  const event = { at, type, detail: detailText(detail) }
  if (eventId !== undefined) event.eventId = requiredText(eventId, 'eventId')
  return event
}

function assertTicket(ticket) {
  if (!isObject(ticket)) throw new TypeError('Le ticket doit être un objet.')
  requiredText(ticket.id, 'ticket.id')
  requiredText(ticket.threadKey, 'ticket.threadKey')
  if (!STATUSES.has(ticket.status)) throw new TypeError(`Statut de ticket inconnu « ${ticket.status} ».`)
  if (!Array.isArray(ticket.history)) throw new TypeError('ticket.history doit être un tableau.')
  return ticket
}

function isDuplicate(ticket, eventId, type) {
  if (eventId === undefined) return false
  const id = requiredText(eventId, 'eventId')
  const previous = ticket.history.find((event) => event && event.eventId === id)
  if (!previous) return false
  if (previous.type !== type) throw new Error(`L’identifiant eventId « ${id} » a déjà servi pour un événement de type ${previous.type}.`)
  return true
}

function transition(ticket, type, options, changes, detail) {
  const at = eventAt(options.at)
  const event = makeEvent(type, at, detail, options.eventId)
  return deepFreeze({
    ...clone(ticket),
    ...changes,
    updatedAt: at,
    history: [...clone(ticket.history), event],
  })
}

export function create(fields = {}) {
  const source = optionsObject(fields)
  const threadKey = requiredText(source.threadKey, 'threadKey')
  const id = source.id === undefined ? `ticket:${threadKey}` : requiredText(source.id, 'id')
  const at = eventAt(source.at)
  return deepFreeze({
    id,
    threadKey,
    status: 'open',
    ownerSessionId: null,
    workdir: null,
    assignmentId: null,
    resumeCount: 0,
    createdAt: at,
    updatedAt: at,
    endedAt: null,
    endReason: null,
    // Issue 147 : le titre de la forge (déjà masqué en amont) voyage avec le ticket.
    // Les données antérieures n'ont pas de titre → null (jamais undefined).
    title: nullableText(source.title ?? null, 'title'),
    history: [makeEvent('created', at, source.detail, source.eventId)],
  })
}

/**
 * Issue 147 : rafraîchit le titre d'un ticket quand la forge le change.
 *
 * Métadonnée de synchronisation, pas un événement de cycle de vie : pas d'entrée
 * d'historique (un poll ne doit pas gonfler l'histoire) et pas d'updatedAt.
 * Même titre → le ticket inchangé est retourné (même référence, aucune écriture).
 */
export function setTitle(ticket, options = {}) {
  const state = assertTicket(ticket)
  const source = optionsObject(options)
  const title = source.title === undefined || source.title === null ? null : nullableText(source.title, 'title')
  if ((state.title ?? null) === title) return unchanged(state)
  return deepFreeze({ ...clone(state), title })
}

export function assign(ticket, options = {}) {
  const state = assertTicket(ticket)
  const source = optionsObject(options)
  const sessionId = requiredText(source.sessionId ?? source.ownerSessionId, 'sessionId')
  const assignmentId = requiredText(source.assignmentId, 'assignmentId')
  const workdir = nullableText(source.workdir, 'workdir')
  if (isDuplicate(state, source.eventId, 'assigned')) return unchanged(state)
  if (state.status === 'ended') throw new Error('Impossible d’affecter un ticket terminé. Une reprise manuelle est nécessaire.')
  if (state.status === 'assigned'
    && state.ownerSessionId === sessionId
    && state.assignmentId === assignmentId
    && state.workdir === workdir) return unchanged(state)

  return transition(state, 'assigned', source, {
    status: 'assigned',
    ownerSessionId: sessionId,
    workdir,
    assignmentId,
    endedAt: null,
    endReason: null,
  }, source.detail)
}

export function wait(ticket, options = {}) {
  const state = assertTicket(ticket)
  const source = optionsObject(options)
  if (isDuplicate(state, source.eventId, 'waiting')) return unchanged(state)
  if (state.status === 'waiting') return unchanged(state)
  if (state.status !== 'assigned') throw new Error(`La mise en attente exige le statut assigned. Le ticket a le statut ${state.status}.`)
  // L’état waiting peut indiquer un exécuteur inactif ou un besoin d’intervention humaine.
  // Conserver ce statut pour les anciens lecteurs et préciser la cause dans waitReason.
  const reason = String(source.waitReason || source.detail || source.reason || '').trim()
  const allowed = new Set(['executor-idle', 'needs-human', 'needs-approval', 'needs-input'])
  return transition(state, 'waiting', source, {
    status: 'waiting',
    waitReason: allowed.has(reason) ? reason : 'needs-input',
  }, source.detail ?? source.reason)
}

export function end(ticket, options = {}) {
  const state = assertTicket(ticket)
  const source = optionsObject(options)
  if (isDuplicate(state, source.eventId, 'ended')) return unchanged(state)
  if (state.status === 'ended') return unchanged(state)
  const endReason = source.reason === undefined || source.reason === null
    ? (source.detail === undefined || source.detail === null ? null : String(source.detail))
    : String(source.reason)
  const at = eventAt(source.at)
  return transition(state, 'ended', { ...source, at }, {
    status: 'ended',
    endedAt: at,
    endReason,
  }, source.detail ?? source.reason)
}

export function resume(ticket, options = {}) {
  const state = assertTicket(ticket)
  const source = optionsObject(options)
  if (source.actor !== 'human') throw new Error('La reprise exige que le champ actor soit explicitement défini sur human.')
  if (isDuplicate(state, source.eventId, 'resumed')) return unchanged(state)
  if (state.status !== 'ended') throw new Error(`La reprise exige le statut ended. Le ticket a le statut ${state.status}.`)
  return transition(state, 'resumed', source, {
    status: 'open',
    ownerSessionId: null,
    workdir: null,
    assignmentId: null,
    resumeCount: (Number(state.resumeCount) || 0) + 1,
    endedAt: null,
    endReason: null,
  }, source.detail)
}

export function history(ticket) {
  return deepFreeze(clone(assertTicket(ticket).history))
}
