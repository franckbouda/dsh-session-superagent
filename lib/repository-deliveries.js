// Inventaire des environnements et informations de déploiement. Seuls
// les champs utiles au suivi passent dans le journal de la session.
import { createHash } from 'node:crypto'
import { redact } from './redact.js'

const MAX_ENVIRONMENTS = 2000
const MAX_CHANGES = 300
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const identifier = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,19}$/.test(String(id))
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : ''
const clean = (value, limit = 200) => redact(typeof value === 'string' ? value : '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit)

// L’ordre des règles et des personnes autorisées n’est pas significatif.
// Aucune URL externe, description, identité de relecteur ou valeur de
// configuration ne doit être recopiée dans la liste de travail.
function protections(row) {
  const rules = (row.protection_rules ?? []).map(rule => {
    const reviewers = (rule.reviewers ?? []).map(r => digest([r.type, r.reviewer?.id])).sort()
    return digest([rule.type, rule.id, rule.wait_timer, rule.prevent_self_review, reviewers])
  }).sort()
  const policy = row.deployment_branch_policy
  return [rules, row.can_admins_bypass, policy?.protected_branches, policy?.custom_branch_policies]
}

function environment(row, { gl, state }) {
  if (!identifier(row?.id) || typeof row.name !== 'string' || !row.name.trim() ||
      (row.project_id != null && String(row.project_id) !== state.projectId) ||
      (row.project?.id != null && String(row.project.id) !== state.projectId)) {
    throw new Error('Environnement invalide.')
  }
  const status = clean(row.state)
  const at = date(row.updated_at) || date(row.created_at)
  const config = gl ? [row.tier, row.external_url, row.description, row.auto_stop_at, row.auto_stop_setting,
    row.enable_advanced_logs_querying, row.kubernetes_namespace, row.flux_resource_path] : protections(row)
  return [String(row.id), { title: clean(row.name), status, at, created: date(row.created_at),
    revision: digest([row.name, status, at, config]) }]
}

// Un inventaire incomplet n’est jamais une preuve de disparition. Un échec
// d’accès invalide aussi le premier constat d’absence.
export function resetEnvironmentPage(stream) {
  stream.page = 1
  delete stream.staged
  delete stream.total
  delete stream.lastPageKey
  delete stream.absent
}

export function environmentPage(stream, rows, page, more, total, context) {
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
    const [id, entry] = environment(row, context)
    if (next.has(id)) throw new Error('Environnement en double.')
    next.set(id, entry)
  }
  if (next.size > MAX_ENVIRONMENTS || stream.total > MAX_ENVIRONMENTS) {
    stream.overflow = true
    throw new Error('Limite des environnements atteinte.')
  }
  if (stream.total != null && (more ? next.size >= stream.total : next.size !== stream.total)) {
    throw new Error('Inventaire des environnements incomplet.')
  }
  if (more) {
    stream.staged = [...next]
    return []
  }
  const previous = new Map(stream.entries || [])
  const absent = new Set(stream.absent || [])
  const missing = []
  const events = []
  let sequence = stream.sequence || 0
  let remaining = 0
  function record(resourceId, entry, action) {
    if (events.length >= MAX_CHANGES) { remaining++; return false }
    const id = digest([provider, host, projectId, 'environment', resourceId, ++sequence, entry.revision, action])
    const path = gl ? '/-/environments/' + (action === 'deleted' ? '' : resourceId) : '/deployments'
    events.push({ id, correlationKey: id, provider, host, projectId, repo, source: 'environment',
      family: 'releases', type: 'environment', resourceId, action, title: entry.title, status: entry.status,
      at: action === 'deleted' ? now : entry.at || now, receivedAt: now,
      url: redact('https://' + host + '/' + repo + path), actor: '', labels: [], mentions: [] })
    return true
  }
  for (const [id, entry] of previous) {
    if (next.has(id)) continue
    if (!absent.has(id) || !record(id, entry, 'deleted')) missing.push(id)
    else previous.delete(id)
  }
  for (const [id, entry] of next) {
    const prior = previous.get(id)
    if (entry.revision === prior?.revision) continue
    if (!prior && previous.size >= MAX_ENVIRONMENTS) { remaining++; continue }
    const changedDuringScan = stream.initialAt && entry.at > stream.initialAt
    if (stream.ready || includeInitial || changedDuringScan) {
      const updated = prior || (!stream.ready && changedDuringScan && entry.created && entry.created <= stream.initialAt)
      if (!record(id, entry, updated ? 'updated' : 'created')) continue
    }
    previous.set(id, entry)
  }
  delete stream.staged
  delete stream.total
  delete stream.overflow
  Object.assign(stream, { sequence, remaining, absent: missing, entries: [...previous], size: previous.size })
  return events
}

function verifyStatusUrl(value, host, path) {
  if (value == null) return
  const api = host === 'github.com' ? 'api.github.com' : host + '/api/v3'
  if (typeof value !== 'string' || value.toLowerCase() !== ('https://' + api + path).toLowerCase()) {
    throw new Error('Statut de déploiement étranger au projet.')
  }
}

// Enrichir après le calcul de la révision pour ne pas présenter les
// métadonnées retrouvées à la mise à jour comme de nouveaux déploiements.
export function deploymentDetails(event, row, parent, context, safeUrl) {
  const { host, repo, gl } = context
  if ((event.type === 'deploymentStatus' && !clean(row.state)) || !identifier(row.id) || (row.project_id != null && String(row.project_id) !== context.state?.projectId)) {
    throw new Error('Déploiement sans cible vérifiée.')
  }
  if (gl) {
    const job = row.deployable
    if (job?.id != null && !identifier(job.id)) throw new Error('Tâche de déploiement invalide.')
    const link = job?.id ? 'https://' + host + '/' + repo + '/-/jobs/' + job.id : ''
    return { ...event, url: safeUrl(link, host) || event.url, bot: event.bot || row.user?.bot === true }
  }
  const actor = event.actor || clean(row.creator?.login)
  const bot = event.bot || row.creator?.type === 'Bot'
  if (event.type !== 'deploymentStatus') return { ...event, actor, bot }
  if (parent) {
    if (!identifier(parent.id) || (row.deployment_id != null && String(row.deployment_id) !== String(parent.id))) {
      throw new Error('Déploiement du statut incorrect.')
    }
    const path = '/repos/' + repo + '/deployments/' + parent.id
    verifyStatusUrl(row.deployment_url, host, path)
    verifyStatusUrl(row.url, host, path + '/statuses/' + row.id)
  }
  return { ...event, actor, bot, deploymentId: parent?.id, branch: clean(parent?.branch, 500) || event.branch,
    sha: clean(parent?.sha) || event.sha, title: event.title || clean(parent?.environment),
    url: safeUrl(row.log_url, host) || safeUrl(row.target_url, host) || event.url }
}
