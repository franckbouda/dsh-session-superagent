// Construire le nouvel état, puis attendre sa persistance avec la révision attendue
// avant de le rendre visible ou de poursuivre l’envoi.
import { createHash } from 'node:crypto'

export const OUTBOX_VERSION = 1
const STATUSES = ['pending', 'sending', 'sent', 'failed', 'gone']
const STATUS_SET = new Set(STATUSES)
const TERMINAL = new Set(['sent', 'gone'])

export class OutboxCasConflictError extends Error {
  constructor(expected, next) {
    super(`Conflit CAS dans la boîte d’envoi à la révision ${expected.revision}.`)
    this.name = 'OutboxCasConflictError'
    this.code = 'OUTBOX_CAS_CONFLICT'
    this.expectedRevision = expected.revision
    this.nextRevision = next.revision
  }
}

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

function requiredText(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} doit être une chaîne non vide.`)
  return value
}

function eventAt(at) {
  return at === undefined ? new Date().toISOString() : requiredText(at, 'at')
}

function timeValue(value, name = 'at') {
  const parsed = Date.parse(requiredText(value, name))
  if (!Number.isFinite(parsed)) throw new TypeError(`${name} doit être un horodatage au format ISO.`)
  return parsed
}

function revision(value) {
  const number = value === undefined ? 0 : value
  if (!Number.isSafeInteger(number) || number < 0) throw new TypeError('La révision de la boîte d’envoi doit être un entier sûr positif ou nul.')
  return number
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
}

function messageParts(message) {
  if (!isObject(message)) throw new TypeError('message doit être un objet.')
  const ticketId = requiredText(message.ticketId, 'message.ticketId')
  if (!isObject(message.channel)) throw new TypeError('message.channel doit être un objet.')
  if (typeof message.body !== 'string') throw new TypeError('message.body doit être une chaîne de caractères.')
  return { ticketId, channel: clone(message.channel), body: message.body }
}

// L’identifiant dérivé du contenu est indépendant de l’ordre des clés. Il peut aussi être fourni.
export function outboxMessageId(message) {
  const { ticketId, channel, body } = messageParts(message)
  const digest = createHash('sha256').update(JSON.stringify(canonical([ticketId, channel, body]))).digest('hex')
  return `outbox:${digest.slice(0, 32)}`
}

// Conserver uniquement la position opaque, jamais le contenu de la réponse HTTP.
function ackReceipt(channel, status, cursor) {
  return channel.type === 'ack' && status === 'sent' && typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 256
    ? { receipt: { cursor } } : {}
}

function normalizeMessage(message) {
  const parts = messageParts(message)
  const normalized = {
    id: requiredText(message.id, 'message.id'),
    ...parts,
    ...ackReceipt(parts.channel, message.status, message.receipt?.cursor),
    status: requiredText(message.status, 'message.status'),
    attempts: message.attempts,
    nextAt: requiredText(message.nextAt, 'message.nextAt'),
    createdAt: requiredText(message.createdAt, 'message.createdAt'),
    updatedAt: requiredText(message.updatedAt, 'message.updatedAt'),
    ...(message.leaseUntil !== undefined ? { leaseUntil: message.leaseUntil } : {}),
    ...(message.ownerId !== undefined ? { ownerId: message.ownerId } : {}),
    ...(message.lastError !== undefined ? { lastError: message.lastError } : {}),
  }
  if (!STATUS_SET.has(normalized.status)) throw new TypeError(`État inconnu dans la boîte d’envoi · ${normalized.status}`)
  if (!Number.isSafeInteger(normalized.attempts) || normalized.attempts < 0) {
    throw new TypeError('message.attempts doit être un entier sûr positif ou nul.')
  }
  timeValue(normalized.nextAt, 'message.nextAt')
  if (normalized.leaseUntil !== undefined && normalized.leaseUntil !== null) timeValue(normalized.leaseUntil, 'message.leaseUntil')
  return normalized
}

// Préserver l’ordre de la file lors du chargement. Les identifiants dupliqués signalent un état invalide.
export function createOutboxState(fields = {}) {
  if (!isObject(fields)) throw new TypeError('L’état de la boîte d’envoi doit être un objet.')
  if (fields.outbox !== undefined && !Array.isArray(fields.outbox)) throw new TypeError('outbox doit être un tableau.')
  const source = fields.outbox || []
  const outbox = source.map(normalizeMessage)
  const ids = new Set()
  for (const message of outbox) {
    if (ids.has(message.id)) throw new TypeError(`Identifiant dupliqué dans la boîte d’envoi · ${message.id}`)
    ids.add(message.id)
  }
  return {
    ...fields,
    outboxVersion: OUTBOX_VERSION,
    revision: revision(fields.revision),
    outbox,
  }
}

function asState(input) {
  if (input === undefined || input === null) return createOutboxState()
  if (!isObject(input)) throw new TypeError('L’état de la boîte d’envoi doit être un objet.')
  if (input.outboxVersion !== undefined && input.outboxVersion !== OUTBOX_VERSION) {
    throw new Error(`La version outboxVersion ${input.outboxVersion} est incompatible avec la version prise en charge (${OUTBOX_VERSION}).`)
  }
  if (input.outboxVersion === OUTBOX_VERSION && Array.isArray(input.outbox)) return input
  return createOutboxState(input)
}

async function persist(next, expected, commit) {
  if (typeof commit !== 'function') throw new TypeError('Pour modifier la boîte d’envoi, fournissez la fonction commit(next, expected).')
  const receipt = await commit(next, expected)
  if (receipt === false || (isObject(receipt) && receipt.ok === false)) throw new OutboxCasConflictError(expected, next)
  if (receipt !== true && !(isObject(receipt) && receipt.ok === true)) {
    throw new TypeError('commit doit confirmer avec true ou {ok:true}, ou refuser avec false ou {ok:false}.')
  }
  return next
}

function replace(state, id, changes) {
  return {
    ...state,
    outboxVersion: OUTBOX_VERSION,
    revision: revision(state.revision) + 1,
    outbox: state.outbox.map((message) => message.id === id ? { ...message, ...changes } : message),
  }
}

function findMessage(state, id) {
  const key = requiredText(id, 'id')
  const message = state.outbox.find((candidate) => candidate.id === key)
  if (!message) throw new RangeError(`Identifiant inconnu dans la boîte d’envoi · ${key}`)
  return message
}

function stale(attempts, message) {
  return attempts !== undefined && attempts !== message.attempts
}

// Enregistrer uniquement la première occurrence. Un doublon ne réactive pas un message envoyé ou supprimé.
export async function enqueue({ state: input, message, commit, at } = {}) {
  const state = asState(input)
  const parts = messageParts(message)
  const id = message.id === undefined ? outboxMessageId(message) : requiredText(message.id, 'message.id')
  const existing = state.outbox.find((candidate) => candidate.id === id)
  if (existing) return { status: 'duplicate', state, message: existing, reused: true }
  const timestamp = eventAt(at)
  const record = {
    id,
    ...parts,
    status: 'pending',
    attempts: 0,
    nextAt: message.nextAt === undefined ? timestamp : requiredText(message.nextAt, 'message.nextAt'),
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  timeValue(record.nextAt, 'message.nextAt')
  const next = { ...state, outboxVersion: OUTBOX_VERSION, revision: revision(state.revision) + 1, outbox: [...state.outbox, record] }
  await persist(next, state, commit)
  return { status: 'enqueued', state: next, message: record, reused: false }
}

function firstActiveByTicket(state, ticketId, select) {
  const heads = new Map()
  for (const message of state.outbox) {
    if (TERMINAL.has(message.status)) continue
    if (ticketId !== undefined && message.ticketId !== ticketId) continue
    if (select && !select(message)) continue
    if (!heads.has(message.ticketId)) heads.set(message.ticketId, message)
  }
  return heads
}

// Seule la tête de chaque file de ticket peut être envoyée. Une tentative en cours
// ou différée bloque ses propres messages suivants, sans retarder les autres tickets.
export async function claim({ state: input, commit, ticketId, select, at, leaseMs = 60_000, ownerId, classify } = {}) {
  const state = asState(input)
  if (ticketId !== undefined) requiredText(ticketId, 'ticketId')
  const timestamp = eventAt(at)
  const now = timeValue(timestamp)
  const deferred = new Set()
  let discarded = false
  // Un message obsolète en tête de file ne doit pas bloquer le suivant, même si son délai de reprise ou son bail court encore.
  const rows = classify ? state.outbox.map((message) => {
    if (TERMINAL.has(message.status) || (ticketId !== undefined && message.ticketId !== ticketId)) return message
    if (select && !select(message)) return message
    const decision = classify(message)
    if (decision?.status === 'gone') {
      discarded = true
      return { ...message, status: 'gone', updatedAt: timestamp, leaseUntil: null, ownerId: null, lastError: decision.error }
    }
    if (decision?.status === 'deferred') deferred.add(message.id)
    return message
  }) : state.outbox
  const queue = discarded ? { ...state, outbox: rows } : state
  const heads = firstActiveByTicket(queue, ticketId, select)
  const candidate = rows.find((message) => heads.get(message.ticketId) === message
    && !deferred.has(message.id)
    && (message.status === 'pending' || message.status === 'failed')
    && timeValue(message.nextAt, 'message.nextAt') <= now)
  if (!candidate) {
    const active = [...heads.values()]
    // #48 : l'échéance du bail d'une tête `sending` est le prochain instant « intéressant » :
    // la surfacer dans nextAt permet de planifier le flush suivant à ce moment (reprise planifiable).
    const scheduled = active
      .map((message) => {
        if (deferred.has(message.id)) return null
        if (message.status === 'pending' || message.status === 'failed') return timeValue(message.nextAt, 'message.nextAt')
        if (message.status === 'sending' && message.leaseUntil) return timeValue(message.leaseUntil, 'message.leaseUntil')
        return null
      })
      .filter((value) => value !== null && Number.isFinite(value))
    const next = discarded ? { ...queue, revision: revision(state.revision) + 1 } : state
    if (discarded) await persist(next, state, commit)
    return {
      status: active.length ? 'waiting' : 'empty',
      state: next,
      message: null,
      nextAt: scheduled.length ? new Date(Math.min(...scheduled)).toISOString() : null,
    }
  }
  const lease = Number(leaseMs)
  if (!Number.isFinite(lease) || lease <= 0) throw new TypeError('leaseMs doit être un nombre fini strictement positif.')
  const next = replace(queue, candidate.id, {
    status: 'sending',
    attempts: candidate.attempts + 1,
    nextAt: timestamp,
    updatedAt: timestamp,
    leaseUntil: new Date(now + lease).toISOString(),
    ownerId: ownerId === undefined ? null : String(ownerId),
  })
  await persist(next, state, commit)
  const message = next.outbox.find((record) => record.id === candidate.id)
  return { status: 'claimed', state: next, message, nextAt: null }
}

/** Un message sous bail peut aussi être retiré (gone) ou remis en attente sans délai de reprise (pending). */
export async function settle({ state: input, id, result = 'sent', commit, at, attempts, error, cursor } = {}) {
  const state = asState(input)
  if (result !== 'sent' && result !== 'gone' && result !== 'pending') throw new TypeError('Le résultat de settle doit valoir sent, gone ou pending.')
  const current = findMessage(state, id)
  if (stale(attempts, current)) return { status: 'stale', state, message: current }
  if (TERMINAL.has(current.status)) {
    if (current.status !== result) throw new Error(`Le message de la boîte d’envoi est déjà à l’état ${current.status}.`)
    return { status: 'duplicate', state, message: current }
  }
  if (result !== 'gone' && current.status !== 'sending') throw new Error(`Le passage à l’état ${result} exige un message à l’état sending.`)
  const timestamp = eventAt(at)
  const next = replace(state, current.id, {
    status: result, updatedAt: timestamp, leaseUntil: null, ownerId: null, lastError: error || null,
    ...ackReceipt(current.channel, result, cursor),
  })
  await persist(next, state, commit)
  return { status: result, state: next, message: next.outbox.find((message) => message.id === current.id) }
}

// À chaque échec, accroître le délai de reprise de cinq secondes jusqu’à cinq minutes.
export async function retry({
  state: input,
  id,
  commit,
  at,
  attempts,
  error,
  baseDelayMs = 5000,
  maxDelayMs = 300000,
} = {}) {
  const state = asState(input)
  const current = findMessage(state, id)
  if (stale(attempts, current)) return { status: 'stale', state, message: current }
  if (TERMINAL.has(current.status)) throw new Error(`Impossible de renvoyer un message à l’état ${current.status}.`)
  if (current.status === 'failed') return { status: 'duplicate', state, message: current }
  if (current.status !== 'sending') throw new Error('Une nouvelle tentative exige un message à l’état sending.')
  const base = Number(baseDelayMs)
  const cap = Number(maxDelayMs)
  if (!Number.isFinite(base) || base < 0 || !Number.isFinite(cap) || cap < 0) {
    throw new TypeError('Les délais entre tentatives doivent être des nombres finis positifs ou nuls.')
  }
  const timestamp = eventAt(at)
  const delay = Math.min(cap, base * (2 ** Math.max(0, current.attempts - 1)))
  const nextAt = new Date(timeValue(timestamp) + delay).toISOString()
  const next = replace(state, current.id, { status: 'failed', nextAt, updatedAt: timestamp, leaseUntil: null, ownerId: null, lastError: String(error || 'Échec de l’envoi.').slice(0, 1000) })
  await persist(next, state, commit)
  return { status: 'failed', state: next, message: next.outbox.find((message) => message.id === current.id) }
}

// Après un arrêt, récupérer les envois sans augmenter le nombre de tentatives ni toucher aux envois terminés.
// Si ticketId est renseigné, limiter la récupération aux baux expirés de ce ticket (#91).
export async function recover({ state: input, commit, at, ticketId, select } = {}) {
  const state = asState(input)
  if (ticketId !== undefined) requiredText(ticketId, 'ticketId')
  const timestamp = eventAt(at)
  const now = timeValue(timestamp)
  const recoveredIds = state.outbox.filter((message) => message.status === 'sending'
    && (ticketId === undefined || message.ticketId === ticketId)
    && (!select || select(message))
    && (!message.leaseUntil || timeValue(message.leaseUntil, 'message.leaseUntil') <= now)).map((message) => message.id)
  if (!recoveredIds.length) return { status: 'unchanged', state, recoveredIds }
  const ids = new Set(recoveredIds)
  const next = {
    ...state,
    outboxVersion: OUTBOX_VERSION,
    revision: revision(state.revision) + 1,
    outbox: state.outbox.map((message) => ids.has(message.id)
      ? { ...message, status: 'pending', nextAt: timestamp, updatedAt: timestamp, leaseUntil: null, ownerId: null }
      : message),
  }
  await persist(next, state, commit)
  return { status: 'recovered', state: next, recoveredIds }
}

function projectedRecord(message) {
  return {
    id: typeof message.id === 'string' && message.id ? message.id : null,
    ticketId: typeof message.ticketId === 'string' && message.ticketId ? message.ticketId : null,
    channel: message.channel === undefined ? null : clone(message.channel),
    body: typeof message.body === 'string' ? message.body : null,
    status: STATUS_SET.has(message.status) ? message.status : null,
    attempts: Number.isSafeInteger(message.attempts) && message.attempts >= 0 ? message.attempts : null,
    nextAt: typeof message.nextAt === 'string' && message.nextAt ? message.nextAt : null,
    createdAt: typeof message.createdAt === 'string' && message.createdAt ? message.createdAt : null,
    updatedAt: typeof message.updatedAt === 'string' && message.updatedAt ? message.updatedAt : null,
    ...(message.lastError !== undefined && message.lastError !== null ? { lastError: String(message.lastError) } : {}),
  }
}

// Les résultats sont immuables. Une collection absente indique un total inconnu, une collection vide vaut zéro.
export function projectOutbox(input) {
  let known = false
  let items = []
  if (Array.isArray(input)) { known = true; items = input }
  else if (isObject(input) && Array.isArray(input.outbox)) { known = true; items = input.outbox }
  else if (isObject(input) && isObject(input.outbox)) { known = true; items = Object.values(input.outbox) }
  if (!known) {
    return deepFreeze({ records: null, total: null, counts: Object.fromEntries(STATUSES.map((status) => [status, null])) })
  }
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]))
  const records = items.map((message) => {
    const record = projectedRecord(isObject(message) ? message : {})
    if (record.status) counts[record.status] += 1
    return record
  })
  return deepFreeze({ records, total: records.length, counts })
}
