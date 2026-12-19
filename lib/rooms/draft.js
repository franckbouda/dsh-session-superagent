// Un brouillon de réglages conserve la base, la valeur actuelle et la révision sauvegardée.
// La persistance et la validation relèvent du demandeur.

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(value, key) {
  return isRecord(value) && Object.prototype.hasOwnProperty.call(value, key)
}

function ticketIdOf(draft) {
  return String(draft?.ticketId || draft?.value?.ticketId || draft?.base?.ticketId || '')
}

function ticketDrafts(state) {
  return Array.isArray(state.drafts) ? state.drafts : []
}

/** Lire le dernier brouillon enregistré pour les tickets demandés. */
export function selectTicketDraft(state, matchesTicket = () => true) {
  const matches = (draft) => isRecord(draft) && matchesTicket(ticketIdOf(draft))
  return ticketDrafts(state).findLast(matches) || (matches(state.draft) ? state.draft : null)
}

/** Remplacer le brouillon du ticket et le placer en fin de liste pour conserver l’ordre d’écriture. */
export function storeTicketDraft(state, draft) {
  const ticketId = ticketIdOf(draft)
  if (!ticketId) throw new TypeError('Le champ ticketId est obligatoire.')
  const drafts = ticketDrafts(state).filter((entry) => ticketIdOf(entry) !== ticketId)
  return {
    ...state,
    drafts: [...drafts, draft],
    // Garder l’ancien brouillon accessible tant qu’aucun nouveau brouillon n’a été enregistré pour son ticket.
    draft: ticketIdOf(state.draft) === ticketId ? undefined : state.draft,
  }
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue)
  if (!isRecord(value)) return value
  const copy = {}
  for (const [key, child] of Object.entries(value)) copy[key] = cloneValue(child)
  return copy
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const child of Object.values(value)) deepFreeze(child, seen)
  return Object.freeze(value)
}

function equal(left, right) {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => equal(value, right[index]))
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => hasOwn(right, key) && equal(left[key], right[key]))
}

function revisionOf(value) {
  const revision = value === undefined ? 0 : value
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError('La valeur de revision doit être un entier sûr positif ou nul.')
  }
  return revision
}

function optionsOf(value) {
  if (value === undefined) return {}
  if (Number.isSafeInteger(value)) return { revision: value }
  if (!isRecord(value)) throw new TypeError('Les options du brouillon doivent être un objet ou un numéro de révision.')
  return value
}

function stateOf(value) {
  if (!isRecord(value) || !hasOwn(value, 'base') || !hasOwn(value, 'value')) {
    throw new TypeError('Utilisez un brouillon créé avec createDraft.')
  }
  return value
}

// Le brouillon peut reprendre une valeur non enregistrée ainsi que la révision de référence.
export function createDraft(saved, options) {
  const source = optionsOf(options)
  const value = hasOwn(source, 'value') ? source.value : saved
  const dirty = !equal(value, saved)
  return deepFreeze({
    base: cloneValue(saved),
    value: cloneValue(value),
    revision: revisionOf(source.revision),
    phase: dirty ? 'editing' : 'clean',
    dirty,
  })
}

// Remplacer la valeur entière ou, avec merge, appliquer une mise à jour superficielle.
export function editDraft(draft, changes, options) {
  const state = stateOf(draft)
  const source = optionsOf(options)
  let value = cloneValue(changes)
  if (source.merge === true) {
    if (!isRecord(state.value) || !isRecord(changes)) {
      throw new TypeError('La fusion exige que le contenu du brouillon et les modifications soient des objets.')
    }
    value = { ...cloneValue(state.value), ...cloneValue(changes) }
  }
  const base = hasOwn(source, 'base') ? source.base : state.base
  const revision = hasOwn(source, 'revision') ? source.revision : state.revision
  return createDraft(base, { value, revision })
}

// Abandonner la modification et revenir à la base, éventuellement remplacée par la version du serveur.
export function clearDraft(draft, options) {
  const state = stateOf(draft)
  const source = optionsOf(options)
  const saved = hasOwn(source, 'saved') ? source.saved : state.base
  const revision = hasOwn(source, 'revision') ? source.revision : state.revision
  return createDraft(saved, { revision })
}
