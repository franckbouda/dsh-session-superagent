// Les membres visibles dans le projet peuvent changer sans ajout ou retrait
// explicite. Le compte concerné ne désigne jamais l’auteur de la décision.
import { createHash } from 'node:crypto'
import { redact } from './redact.js'

const MAX_MEMBERS = 5000
const MAX_CHANGES = 300
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const identifier = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,19}$/.test(String(id))
const githubRoles = new Map([
  ['read', 'Lecture'], ['pull', 'Lecture'], ['triage', 'Tri'], ['write', 'Écriture'],
  ['push', 'Écriture'], ['maintain', 'Maintenance'], ['admin', 'Administration'],
])
const gitlabRoles = new Map([
  [0, 'Aucun accès'], [5, 'Accès minimal'], [10, 'Invité'], [15, 'Planification'],
  [20, 'Rapporteur'], [25, 'Sécurité'], [30, 'Développement'], [40, 'Maintenance'], [50, 'Propriétaire'],
])

export function memberLogin(value) {
  // Aucun nom complet, courriel, avatar ou lien fourni par la forge.
  if (typeof value !== 'string' || !/^[\w.-]{1,255}(?:\[bot\])?$/.test(value) || redact(value) !== value) {
    throw new Error('Identifiant de compte non reconnu.')
  }
  return value
}

function describe(row, { gl, state }) {
  if (!identifier(row?.id) || row.project_id != null && String(row.project_id) !== state.projectId) {
    throw new Error('Membre sans identifiant ou projet incohérent.')
  }
  const login = memberLogin(gl ? row.username : row.login)
  let role, status, revision
  if (gl) {
    const level = row.access_level
    const expires = row.expires_at ?? ''
    if (!Number.isSafeInteger(level) || level < 0 || level > 100 ||
        expires && (typeof expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expires) ||
        !Number.isFinite(Date.parse(expires)))) throw new Error('Accès GitLab incomplet.')
    status = String(level)
    role = gitlabRoles.get(level) || 'Niveau ' + level
    if (expires) role += ' · fin le ' + expires.split('-').reverse().join('/')
    revision = digest([login, level, expires, row.member_role_id, row.state, row.membership_state])
  } else {
    const permissions = ['admin', 'maintain', 'push', 'triage', 'pull']
    const flags = permissions.map(key => row.permissions?.[key] === true)
    const name = row.role_name || permissions[flags.indexOf(true)]
    if (typeof name !== 'string' || !name.trim()) throw new Error('Accès GitHub incomplet.')
    status = githubRoles.has(name) ? name : 'custom'
    role = githubRoles.get(name) || 'Rôle personnalisé'
    revision = digest([login, name, flags])
  }
  return [String(row.id), { login, role, status, revision }]
}

function memberTitle(action, login, role) {
  const subject = {
    added: 'Membre ajouté', edited: 'Accès modifié', removed: 'Membre retiré',
    unavailable: 'Membre non visible', available: 'Membre de nouveau visible',
  }[action]
  return [subject, '@' + login, role].filter(Boolean).join(' · ')
}

// Le journal GitHub et le relais fournissent parfois l’ancien droit seul.
// Ne pas le présenter comme le nouveau niveau d’accès.
export function memberEvent(row, base) {
  const { action, member, permission } = row
  if (!identifier(member?.id) || !['added', 'removed', 'edited'].includes(action)) return null
  const login = memberLogin(member.login)
  if (row.actor?.login != null) memberLogin(row.actor.login)
  const role = action !== 'removed' && githubRoles.get(permission)
  return { ...base, family: 'activity', type: 'member', action, resourceId: String(member.id),
    title: memberTitle(action, login, role), status: role ? permission : '', mentions: [] }
}

export function resetMemberPage(stream) {
  if (!stream) return
  stream.page = 1
  delete stream.staged
  delete stream.total
  delete stream.lastPageKey
  delete stream.absent
}

// Une page seule n’avance jamais l’inventaire. Les absences sont confirmées
// sur deux listes complètes, avec les mêmes droits et sans erreur entre elles.
export function memberPage(stream, rows, page, more, total, context) {
  const { gl, state, now, includeInitial } = context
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
    if (next.has(id)) throw new Error('Membre en double.')
    next.set(id, entry)
  }
  if (next.size > MAX_MEMBERS || stream.total > MAX_MEMBERS) {
    stream.overflow = true
    throw new Error('Limite des membres atteinte.')
  }
  if (stream.total != null && (more ? next.size >= stream.total : next.size !== stream.total)) {
    throw new Error('Liste des membres incomplète.')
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
    const id = digest([provider, host, projectId, 'member', resourceId, ++sequence, entry.revision, action])
    const visible = action !== 'unavailable'
    events.push({ id, correlationKey: id, provider, host, projectId, repo, source: 'member',
      family: 'activity', type: 'member', resourceId, action, actor: '', labels: [], mentions: [],
      title: memberTitle(action, entry.login, visible && entry.role), status: visible ? entry.status : '',
      url: redact('https://' + host + '/' + repo + (gl ? '/-/project_members' : '')),
      at: now, receivedAt: now })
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
    if (entry.revision === prior?.revision) continue
    if (!prior && previous.size >= MAX_MEMBERS) { remaining++; continue }
    const action = prior ? 'edited' : hidden.has(id) ? 'available' : 'added'
    if ((stream.ready || includeInitial) && !record(id, entry, action)) continue
    previous.set(id, entry)
    hidden.delete(id)
  }
  resetMemberPage(stream)
  stream.entries = [...previous]
  stream.size = previous.size
  stream.sequence = sequence
  stream.absent = missing
  stream.remaining = remaining
  stream.hidden = [...hidden].slice(-MAX_MEMBERS)
  delete stream.overflow
  return events
}

// Une ligne du journal peut arriver après un retrait, voire un nouvel
// ajout du même compte. La rapprocher de la transition datée la plus
// proche. Un inventaire, lui, ne décrit que le dernier état visible.
const MEMBER_WINDOW_MS = 15 * 60 * 1000
export function pairMember(pairs, event, series) {
  const channel = event.source === 'webhook' ? 1 : event.source === 'event' ? 2 : 4
  const at = Date.parse(event.at)
  const { action, actor, status } = event
  let index = -1
  let nearest = Infinity
  for (let i = pairs.length - 1; i >= 0; i--) {
    const row = pairs[i]
    if (row.membership !== series) continue
    const age = Math.abs(row.time - at)
    const matches = row.change === action ||
      row.change === 'added' && action === 'available' ||
      row.change === 'removed' && action === 'unavailable'
    if (matches && !(row.mask & channel) && age <= MEMBER_WINDOW_MS && age < nearest &&
        !(row.actor && actor && row.actor !== actor) && !(row.status && status && row.status !== status)) {
      index = i
      nearest = age
    }
    if (channel === 4 || nearest === 0) break
  }
  if (index >= 0) {
    const opposite = pairs[index]
    const referenceToSave = { ...opposite, mask: opposite.mask | channel,
      actor: opposite.actor || actor, bot: opposite.bot || Boolean(event.bot), status: opposite.status || status }
    pairs[index] = referenceToSave
    return { duplicate: true, opposite, referenceToSave }
  }
  const referenceToSave = { membership: series, change: action, mask: channel, time: at,
    actor, bot: Boolean(event.bot), status }
  pairs.push(referenceToSave)
  if (pairs.length > 2000) pairs.shift()
  return { duplicate: false, referenceToSave }
}
