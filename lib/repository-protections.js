// Conserver la portée et l’empreinte des droits visibles, jamais la liste
// des bénéficiaires, les descriptions, les exceptions ou les commandes.
import { createHash } from 'node:crypto'
import { redact } from './redact.js'
import { memberLogin } from './repository-members.js'
import { inventoryPage } from './repository-inventory.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const invalid = () => { throw new Error('Données de protection incohérentes.') }
const identifier = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,19}$/.test(String(id))
const subjects = {
  branchProtection: 'Protection de branche', tagProtection: 'Protection de tag', ruleset: 'Ensemble de règles',
}
const labels = {
  created: 'ajout', edited: 'modification', deleted: 'suppression confirmée',
  unavailable: 'non visible', available: 'de nouveau visible',
}
const modes = new Map([['active', 'en vigueur'], ['enabled', 'en vigueur'], ['disabled', 'désactivé'], ['evaluate', 'en évaluation']])
export const isProtection = key => Object.hasOwn(subjects, key)

function nameOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value) ||
      redact(value) !== value) invalid()
  return value
}

function flag(value) {
  if (value != null && typeof value !== 'boolean') invalid()
  return value ?? null
}

function sorted(rows, select) {
  if (!Array.isArray(rows)) invalid()
  return [...new Set(rows.map(item => digest(select(item))))].sort()
}

// Un droit peut désigner un compte, un groupe, une clé ou un rôle. Les
// identifiants des lignes d’attribution et leur ordre ne sont pas significatifs.
function grants(rows) {
  return sorted(rows, row => {
    const level = row?.access_level
    const recipients = [row?.user_id, row?.group_id, row?.deploy_key_id, row?.member_role_id]
    if (level != null && (!Number.isSafeInteger(level) || level < 0 || level > 100)) invalid()
    if (level == null && recipients.every(id => id == null)) invalid()
    return [level, ...recipients.map(id => id == null ? null : identifier(id) ? String(id) : invalid())]
  })
}

function gitlabRevision(type, row) {
  const branch = type === 'branchProtection'
  const required = branch ? [grants(row.push_access_levels), grants(row.merge_access_levels)] : grants(row.create_access_levels)
  const optional = { inherited: flag(row.inherited) }
  if (branch) {
    optional.force = flag(row.allow_force_push)
    optional.owners = flag(row.code_owner_approval_required)
    optional.unprotect = row.unprotect_access_levels == null ? null : digest(grants(row.unprotect_access_levels))
  }
  return { revision: digest(required), optional }
}

// Seuls les champs présents lors des deux lectures prouvent une différence.
// Actualiser la référence même si le compte voit moins de détails.
function equivalent(next, before) {
  if (next.revision !== before.revision) return false
  return Object.entries(next.optional || {}).every(([k, value]) =>
    value == null || before.optional?.[k] == null || before.optional[k] === value)
}

function requirements(level, contexts) {
  if (contexts == null) return {}
  const checks = sorted(contexts, nameOf)
  return { required: digest([level, checks]), count: checks.length }
}

function githubRevision(row, relay) {
  if (relay) return requirements(row.required_status_checks_enforcement_level, row.required_status_checks)
  if (row.protected !== true) invalid()
  const status = row.protection?.required_status_checks
  if (status == null) return { revision: digest(null) }
  if (typeof status !== 'object' || Array.isArray(status)) invalid()
  const summary = requirements(status.enforcement_level, status.contexts)
  const checks = sorted(status.checks ?? [], check => [nameOf(check?.context), check.app_id])
  return { revision: digest([summary.required, status.enforcement_level, flag(status.strict), checks]), ...summary }
}

function describe(type, row, { state, gl }, relay = false) {
  if (!row || (row.project_id != null && String(row.project_id) !== state.projectId) ||
      (row.repository_id != null && String(row.repository_id) !== state.projectId)) invalid()
  const name = nameOf(row.name ?? (relay && type === 'branchProtection' ? row.pattern : undefined))
  if (type === 'ruleset') {
    if (!identifier(row.id) || !modes.has(row.enforcement)) invalid()
    if (row.source_type === 'Repository' && row.source != null &&
        (typeof row.source !== 'string' || row.source.toLowerCase() !== state.repo.toLowerCase())) invalid()
    const status = row.enforcement === 'enabled' ? 'active' : row.enforcement
    const updated = row.updated_at == null ? '' : new Date(row.updated_at).toISOString()
    const revision = digest([name, status, row.target, row.source_type, row.source?.toLowerCase(), updated])
    const safeName = name.replace(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/gu, '[courriel masqué]')
    return [String(row.id), { type, name: safeName, revision, status, updated, id: String(row.id) }]
  }
  const metadata = gl ? gitlabRevision(type, row) : githubRevision(row, relay)
  return [digest(name), { type, name, ...metadata }]
}

function details(entry, action, { state, gl }) {
  const { name, type, status, updated } = entry
  const root = 'https://' + state.host + '/' + state.repo
  const url = gl ? root + '/-/settings/repository' : type === 'ruleset' ? root + '/rules/' + entry.id : root + '/branches'
  const visible = action !== 'deleted' && action !== 'unavailable'
  const scope = type === 'tagProtection' ? { tag: name } : type === 'branchProtection' ? { branch: name } : {}
  const count = visible && Number.isInteger(entry.count)
    ? entry.count === 1 ? '1 contrôle configuré' : entry.count + ' contrôles configurés'
    : ''
  const title = [subjects[type], labels[action], name, visible && modes.get(status), count].filter(Boolean).join(' · ')
  return { ...scope, url, title, ...(entry.required ? { required: entry.required } : {}), ...(type === 'ruleset'
    ? { status: visible ? status : '', ruleName: name, ruleUpdated: updated } : {}) }
}

export function protectionPage(stream, rows, page, more, total, context, type) {
  return inventoryPage(stream, rows, page, more, total, context, {
    type, describe: row => describe(type, row, context), equivalent, details, added: 'created',
  })
}

export function protectionHook(target, type, row, action, sender, delivery, receivedAt) {
  if (!['created', 'edited', 'deleted'].includes(action)) invalid()
  const context = { state: target, gl: false }
  const [resourceId, entry] = describe(type, row, context, true)
  const id = digest([target.host, target.projectId, type, resourceId, delivery])
  const actor = sender?.login == null ? '' : memberLogin(sender.login)
  // Une suppression peut reprendre la date de la dernière édition.
  const at = action !== 'deleted' && entry.updated || receivedAt
  return { ...target, id, correlationKey: id, family: 'activity', type, source: 'webhook', resourceId,
    action, actor, bot: sender?.type === 'Bot', at, receivedAt, labels: [], mentions: [],
    ...details(entry, action, context) }
}

export function pairProtection(pairs, event, series) {
  const relay = event.source === 'webhook'
  const time = Date.parse(event.receivedAt || event.at)
  const { action, status, ruleName, ruleUpdated, required } = event
  // Les branches protégées par un motif et les règles héritées peuvent être
  // distinctes. Ne jamais associer approximativement un motif à une branche.
  for (let i = pairs.length - 1; i >= 0; i--) {
    const row = pairs[i]
    if (row.protection !== series) continue
    const age = Math.abs(row.time - time)
    const deletion = row.change === 'deleted' && action === 'unavailable'
    const match = action === row.change || (relay ? action === 'created' && row.change === 'available'
      : row.change === 'created' && action === 'available')
    const compatible = (!row.ruleUpdated || !ruleUpdated || row.ruleUpdated === ruleUpdated) &&
      (!row.required || !required || row.required === required) && row.ruleName === ruleName && row.status === status
    if (!row.paired && relay !== row.relay && age <= 900_000 && (deletion || match && compatible)) {
      const referenceToSave = { ...row, paired: true }
      pairs[i] = referenceToSave
      return { duplicate: true, opposite: row, referenceToSave }
    }
    // Une révision identifiée peut arriver après la suivante. Ne jamais
    // rattacher un nouvel inventaire à une transition déjà dépassée.
    if (!relay || !(ruleUpdated || required)) break
  }
  const referenceToSave = { protection: series, change: action, time, relay, ruleUpdated, ruleName, status, required }
  pairs.push(referenceToSave)
  if (pairs.length > 2000) pairs.shift()
  return { duplicate: false, referenceToSave }
}
