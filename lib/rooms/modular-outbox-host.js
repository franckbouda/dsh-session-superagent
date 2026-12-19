// Adapter la boîte d’envoi aux transactions de l’hôte qui comparent la révision de tout l’état modulaire.
import { randomUUID } from 'node:crypto'
import {
  OutboxCasConflictError,
  claim as claimOutbox,
  createOutboxState,
  enqueue as enqueueOutbox,
  recover as recoverOutbox,
  retry as retryOutbox,
  settle as settleOutbox,
} from './outbox.js'

const DEFAULT_MAX_CAS_RETRIES = 4
const DEFAULT_FLUSH_LIMIT = 100

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function errorText(error, fallback = 'Erreur inconnue.') {
  return String(error && error.message || error || fallback).slice(0, 240)
}

function modularVersionOf(state) {
  const version = state && state.modularVersion
  return Number.isSafeInteger(version) && version >= 0 ? version : 0
}

function expectedVersionOf(state) {
  if (state && Number.isSafeInteger(state.modularVersion) && state.modularVersion >= 0) {
    return state.modularVersion
  }
  if (state && Number.isSafeInteger(state.revision) && state.revision >= 0) return state.revision
  throw new TypeError('L’état attendu de la boîte d’envoi doit préciser une révision positive ou nulle.')
}

function outboxStateOf(root) {
  if (root !== undefined && root !== null && !isObject(root)) {
    throw new TypeError('L’état modulaire doit être un objet.')
  }
  const source = root || {}
  const revision = modularVersionOf(source)
  if (source.outbox === undefined) return createOutboxState({ revision })
  if (Array.isArray(source.outbox)) return createOutboxState({ outbox: source.outbox, revision })
  if (isObject(source.outbox) && Array.isArray(source.outbox.outbox)) {
    return createOutboxState({ ...source.outbox, revision })
  }
  throw new TypeError('Le champ outbox de l’état modulaire doit contenir un tableau ou un état de boîte d’envoi.')
}

function mergeOutboxState(disk, next) {
  if (disk !== undefined && disk !== null && !isObject(disk)) {
    throw new TypeError('La fonction de modification de l’état modulaire attend un objet.')
  }
  const root = disk || {}
  // Accepter l’ancien objet complet. Les nouveaux enregistrements conservent les messages
  // et prennent leur révision dans modularVersion.
  if (isObject(root.outbox) && Array.isArray(root.outbox.outbox)) {
    return {
      ...root,
      outbox: {
        ...root.outbox,
        outboxVersion: next.outboxVersion,
        revision: next.revision,
        outbox: next.outbox,
      },
    }
  }
  return { ...root, outbox: next.outbox }
}

function hasCasConflictEvidence(value) {
  if (!value) return false
  if (typeof value === 'string') return /MODULAR_CAS_CONFLICT|OUTBOX_CAS_CONFLICT|CAS conflict|conflit CAS/i.test(value)
  if (!isObject(value)) return false
  if (value.code === 'MODULAR_CAS_CONFLICT' || value.code === 'OUTBOX_CAS_CONFLICT') return true
  return hasCasConflictEvidence(value.message)
    || hasCasConflictEvidence(value.error)
    || hasCasConflictEvidence(value.writeError)
}

function invalidCommitReceipt() {
  return new TypeError('commitModularState doit confirmer avec true, {ok:true} ou le nouvel état, ou refuser avec false, {ok:false} ou un conflit CAS.')
}

function commitReceipt(receipt, expectedVersion) {
  if (receipt === true) return true
  if (receipt === false) return false
  if (!isObject(receipt)) throw invalidCommitReceipt()
  if (receipt.ok === true) return true
  if (receipt.ok === false) return false

  // writeState renvoie l’état fusionné en cas de succès et signale les conflits via writeError.
  if (hasCasConflictEvidence(receipt)) return false
  if (receipt.writeError) {
    const error = new Error(`Échec de l’enregistrement de la boîte d’envoi modulaire · ${errorText(receipt.writeError)}`)
    error.code = 'OUTBOX_MODULAR_COMMIT_FAILED'
    throw error
  }
  if (Number.isSafeInteger(receipt.modularVersion) && receipt.modularVersion === expectedVersion + 1) return true
  if (Number.isSafeInteger(receipt.modularVersion)) return false
  throw invalidCommitReceipt()
}

// Adapter la transaction de l’hôte à celle de la boîte d’envoi.
export function createModularOutboxCommit({ commitModularState } = {}) {
  if (typeof commitModularState !== 'function') {
    throw new TypeError('createModularOutboxCommit exige la fonction commitModularState.')
  }
  return async function commit(next, expected) {
    const expectedVersion = expectedVersionOf(expected)
    let receipt
    try {
      receipt = await commitModularState(expectedVersion, (disk) => mergeOutboxState(disk, next))
    } catch (error) {
      if (hasCasConflictEvidence(error)) return false
      throw error
    }
    return commitReceipt(receipt, expectedVersion)
  }
}

function retryLimit(value) {
  const limit = value === undefined ? DEFAULT_MAX_CAS_RETRIES : value
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TypeError('maxCasRetries doit être un entier sûr positif ou nul.')
  }
  return limit
}

function flushLimit(value) {
  const limit = value === undefined ? DEFAULT_FLUSH_LIMIT : value
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TypeError('La limite d’envoi doit être un entier sûr positif ou nul.')
  }
  return limit
}

function sendSucceeded(receipt) {
  if (receipt === true) return true
  if (!isObject(receipt) || receipt.ok === false) return false
  return receipt.ok === true || receipt.alreadySent === true
}

// Sérialiser les envois du processus et récupérer les baux expirés au premier passage.
// Une demande explicite peut imposer une nouvelle récupération.
export function createModularOutboxHost(options = {}) {
  const { readState, commitModularState, send, classify } = options
  if (typeof readState !== 'function') throw new TypeError('createModularOutboxHost exige la fonction readState.')
  if (typeof send !== 'function') throw new TypeError('createModularOutboxHost exige la fonction send.')
  const commit = createModularOutboxCommit({ commitModularState })
  const defaultCasRetries = retryLimit(options.maxCasRetries)
  const ownerId = options.ownerId || randomUUID()
  const leaseMs = options.leaseMs === undefined ? 60_000 : Number(options.leaseMs)
  // #48 : pas de verrou « déjà récupéré » — recover() est idempotent (ne commit pas sans
  // changement) et un bail expiré après le premier flush doit être repris par la suite ;
  // seul `recover: false` explicite (route flush par session) désactive la reprise.
  let activeFlush = null

  // Recalculer les droits à chaque lecture, y compris après un conflit de révision.
  // Les écritures portent sur la file entière. Seule la réponse est projetée.
  function visible(state, root, select) {
    return select ? { ...state, outbox: state.outbox.filter(row => select(root, row)) } : state
  }

  async function transact(operation, overrides = {}) {
    const maxRetries = retryLimit(overrides.maxCasRetries === undefined ? defaultCasRetries : overrides.maxCasRetries)
    let lastConflict = null
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const root = await readState()
      const state = outboxStateOf(root)
      try {
        const result = await operation(state, commit, root)
        return overrides.select ? { ...result, state: visible(result.state, root, overrides.select) } : result
      } catch (error) {
        if (!error || error.code !== 'OUTBOX_CAS_CONFLICT') throw error
        lastConflict = error
      }
    }
    throw lastConflict || new OutboxCasConflictError(createOutboxState(), createOutboxState({ revision: 1 }))
  }

  async function read(select) {
    const root = await readState()
    return visible(outboxStateOf(root), root, select)
  }

  async function enqueue(message, overrides = {}) {
    return transact((state, roomCommit) => enqueueOutbox({
      state, message, commit: roomCommit, at: overrides.at,
    }), overrides)
  }

  async function recover(overrides = {}) {
    const result = await transact((state, roomCommit, root) => recoverOutbox({
      select: overrides.select && (row => overrides.select(root, row)),
      state, commit: roomCommit, at: overrides.at, ticketId: overrides.ticketId,
    }), overrides)
    return result
  }

  function summarize({ state, queueStatus, nextAt, recovery, results, limited = false }) {
    const sent = results.filter((result) => result.status === 'sent').length
    const failed = results.filter((result) => result.status === 'failed').length
    const stale = results.filter((result) => result.status === 'stale').length
    const alreadySent = results.filter((result) => result.status === 'sent' && result.alreadySent).length
    let status = queueStatus
    if (limited) status = 'limited'
    else if (failed || sent || stale) status = failed ? 'failed' : sent ? 'sent' : 'stale'
    return {
      status,
      queueStatus,
      state,
      recovery,
      recoveredIds: recovery ? [...recovery.recoveredIds] : [],
      results,
      sent,
      failed,
      stale,
      alreadySent,
      nextAt,
    }
  }

  async function runFlush(overrides) {
    const at = overrides.at
    const limit = flushLimit(overrides.limit === undefined ? overrides.maxMessages : overrides.limit)
    const retryOptions = { maxCasRetries: overrides.maxCasRetries, select: overrides.select }
    let recovery = null
    // #48 : reprise à chaque flush sauf refus explicite (`recover: false`) — le bail
    // expiré entre deux flushs doit être repris sans intervention extérieure.
    // #91 : la reprise hérite du filtre ticketId déjà passé à claim — un flush
    // scopé à un ticket ne récupère que ses baux expirés, jamais ceux des autres.
    if (overrides.recover !== false) {
      recovery = await recover({ at, ticketId: overrides.ticketId, ...retryOptions })
    }

    const results = []
    for (let index = 0; index < limit; index += 1) {
      const claimed = await transact((state, roomCommit, root) => claimOutbox({
        state, commit: roomCommit, ticketId: overrides.ticketId, at,
        select: overrides.select && (row => overrides.select(root, row)),
        classify: classify && ((message) => classify(root, message)),
        ownerId, leaseMs: overrides.leaseMs === undefined ? leaseMs : overrides.leaseMs,
      }), retryOptions)
      if (claimed.status !== 'claimed') {
        return summarize({
          state: claimed.state,
          queueStatus: claimed.status,
          nextAt: claimed.nextAt,
          recovery,
          results,
        })
      }

      const message = claimed.message
      const base = { id: message.id, ticketId: message.ticketId, attempts: message.attempts }
      let receipt = null
      let failure = null
      try {
        receipt = await send(message, overrides.select)
        if (receipt?.status !== 'gone' && receipt?.status !== 'deferred' && !sendSucceeded(receipt)) failure = errorText(receipt && receipt.error, 'L’envoi n’a pas été confirmé.')
      } catch (error) {
        failure = errorText(error)
      }

      if (failure === null) {
        const result = receipt?.status === 'gone' ? 'gone' : receipt?.status === 'deferred' ? 'pending' : 'sent'
        const settled = await transact((state, roomCommit) => settleOutbox({
          state,
          id: message.id,
          result,
          cursor: receipt?.cursor,
          error: result === 'gone' ? receipt.error : undefined,
          attempts: message.attempts,
          commit: roomCommit,
          at,
        }), retryOptions)
        results.push({
          ...base,
          status: settled.status === 'stale' ? 'stale' : result,
          alreadySent: isObject(receipt) && receipt.alreadySent === true,
          receipt,
        })
        // Une pause est intervenue entre la réservation et l’envoi. Garder le message prêt pour le prochain passage.
        if (result === 'pending') {
          return summarize({ state: settled.state, queueStatus: 'waiting', nextAt: null, recovery, results })
        }
      } else {
        const retried = await transact((state, roomCommit) => retryOutbox({
          state,
          id: message.id,
          attempts: message.attempts,
          commit: roomCommit,
          at,
          baseDelayMs: overrides.baseDelayMs === undefined ? options.baseDelayMs : overrides.baseDelayMs,
          maxDelayMs: overrides.maxDelayMs === undefined ? options.maxDelayMs : overrides.maxDelayMs,
          error: failure,
        }), retryOptions)
        results.push({
          ...base,
          status: retried.status === 'stale' ? 'stale' : 'failed',
          alreadySent: false,
          receipt,
          error: failure,
        })
      }
    }

    return summarize({
      state: await read(overrides.select),
      queueStatus: null,
      nextAt: null,
      recovery,
      results,
      limited: true,
    })
  }

  function flush(overrides = {}) {
    const scope = overrides.ticketId
    if (activeFlush) {
      if (activeFlush.scope === scope && activeFlush.select === overrides.select) return activeFlush.promise
      // Attendre la fin de l’opération active avant de traiter une autre portée.
      // Deux sessions différentes ne partagent jamais leurs reçus.
      return activeFlush.promise.then(() => flush(overrides), () => flush(overrides))
    }
    const active = { scope, select: overrides.select, promise: null }
    active.promise = (async () => {
      try {
        return await runFlush(overrides)
      } finally {
        if (activeFlush === active) activeFlush = null
      }
    })()
    activeFlush = active
    return active.promise
  }

  return Object.freeze({ read, enqueue, recover, flush })
}
