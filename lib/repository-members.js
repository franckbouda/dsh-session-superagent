// Les membres visibles dans le projet peuvent changer sans ajout ou retrait
// explicite. Le compte concerné ne désigne jamais l’auteur de la décision.
import { createHash } from 'node:crypto'
import { redact } from './redact.js'
import { inventoryPage } from './repository-inventory.js'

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

function details(entry, action, { gl, state }) {
  const visible = action !== 'unavailable'
  return { title: memberTitle(action, entry.login, visible && entry.role), status: visible ? entry.status : '',
    url: redact('https://' + state.host + '/' + state.repo + (gl ? '/-/project_members' : '')) }
}

export function memberPage(stream, rows, page, more, total, context) {
  return inventoryPage(stream, rows, page, more, total, context, { type: 'member', describe, details, added: 'added' })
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
