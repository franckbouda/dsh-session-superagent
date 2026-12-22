// Relevés par pages des accès, des protections et du wiki. Les données brutes de la forge
// sont réduites avant de passer dans l’état en attente ou les notifications.
import { createHash } from 'node:crypto'

const MAX_ENTRIES = 5000
const MAX_CHANGES = 300
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)

const sources = ['member', 'wiki', 'branchProtection', 'tagProtection', 'ruleset']
export const inventorySource = key => sources.includes(key)
export const hasAccessScans = state => sources.some(key => state?.streams?.[key])

export function resetAccessScans(state) {
  for (const key of sources) resetInventory(state?.streams?.[key])
}

export function resetInventory(stream) {
  if (!stream) return
  stream.page = 1
  delete stream.staged
  delete stream.total
  delete stream.lastPageKey
  delete stream.absent
}

// Une page seule n’avance jamais l’inventaire. Les absences sont confirmées
// sur deux listes complètes, avec les mêmes droits et sans erreur entre elles.
export function inventoryPage(stream, rows, page, more, total, context, { type, describe, details, added, equivalent }) {
  const { state, now, includeInitial } = context
  const { provider, host, projectId, repo } = state
  const next = new Map(stream.staged || [])
  if (page > 1 && !next.size) throw new Error('Début du relevé manquant.')
  if (total != null && total !== '') {
    if (!/^\d+$/.test(String(total)) || !Number.isSafeInteger(Number(total)) ||
        (stream.total != null && Number(total) !== stream.total)) throw new Error('Total incohérent.')
    stream.total = Number(total)
  }
  for (const row of rows) {
    const [id, entry] = describe(row, context)
    if (next.has(id)) throw new Error('Ressource en double.')
    next.set(id, entry)
  }
  if (next.size > MAX_ENTRIES || stream.total > MAX_ENTRIES) {
    stream.overflow = true
    throw new Error('Limite de l’inventaire atteinte.')
  }
  if (stream.total != null && (more ? next.size >= stream.total : next.size !== stream.total)) {
    throw new Error('Inventaire incomplet.')
  }
  if (more) {
    stream.staged = [...next]
    return []
  }
  const previous = new Map(stream.entries || [])
  const absent = new Set(stream.absent || [])
  const hidden = new Set(stream.hidden || [])
  const missing = []
  const events = []
  let sequence = stream.sequence || 0
  let remaining = 0
  function record(resourceId, entry, action) {
    if (events.length >= MAX_CHANGES) { remaining++; return false }
    const id = digest([provider, host, projectId, type, resourceId, ++sequence, entry.revision, action])
    events.push({ id, correlationKey: id, provider, host, projectId, repo, source: type,
      family: 'activity', type, resourceId, action, actor: '', labels: [], mentions: [],
      at: now, receivedAt: now, ...details(entry, action, context) })
    return true
  }
  for (const [id, entry] of previous) {
    if (next.has(id)) continue
    if (!absent.has(id) || !record(id, entry, 'unavailable')) missing.push(id)
    else {
      previous.delete(id)
      hidden.add(id)
    }
  }
  for (const [id, entry] of next) {
    const prior = previous.get(id)
    if (prior && (equivalent ? equivalent(entry, prior) : entry.revision === prior.revision)) {
      // La vue peut fournir plus ou moins de champs sans changer les droits.
      previous.set(id, entry)
      continue
    }
    if (!prior && previous.size >= MAX_ENTRIES) { remaining++; continue }
    const action = prior ? 'edited' : hidden.has(id) ? 'available' : added
    if ((stream.ready || includeInitial) && !record(id, entry, action)) continue
    previous.set(id, entry)
    hidden.delete(id)
  }
  resetInventory(stream)
  stream.entries = [...previous]
  stream.size = previous.size
  stream.sequence = sequence
  stream.absent = missing
  stream.remaining = remaining
  stream.hidden = [...hidden].slice(-MAX_ENTRIES)
  delete stream.overflow
  return events
}
