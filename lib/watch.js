// Décision, filtres et état des veilles sans dépendance au processus DSH.
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { serverCopy } from './server-copy.js'
import { wakeDiagnostic } from './redact.js'
import { repoBadges, classifyGhError } from './gh-format.js'
import { repositoryStatus } from './repository-rules.js'
import { forgeAccessView } from './forge-access.js'
import { DEFAULT_ACK_LABEL_GITEE } from './gitee.js'
import { DEFAULT_ACK_LABEL_GITLAB, DEFAULT_GITLAB_HOST, normalizeGitlabHost, normalizeGitlabHostList } from './gitlab.js'
import { parsePrCursor, PR_CURSOR_PREFIX } from './pr-watch.js'
import { mergeWatermarkStates, migrateV1Watermark } from './rooms/watermark-state.js'
import { projectWatcher } from './rooms/projection.js'
import { WAKE_FR } from './wake-text.js'

export const DEFAULT_BRAND_NAME = 'SuperAgent'

export function normalizeBrandName(value, fallback = DEFAULT_BRAND_NAME) {
  const text = String(value ?? '').trim()
  if (!text) return fallback
  return text.replace(/[\r\n]+/g, ' ')
}

export function decideWake(status, subagents, say = serverCopy()) {
  // Si la vérification des sous-tâches expire, reporter le réveil. Un état inconnu
  // sans expiration permet de décider à partir de la seule activité de la session.
  if (subagents && subagents.timedOut) {
    return { ok: false, busy: true, reason: say('fr.hote_depasse_delai_verification_des_sous') }
  }
  if (subagents && subagents.known !== false && Number(subagents.running) > 0) {
    return { ok: false, busy: true, reason: say('fr.sous_taches_cours_session_sera_reveillee', Number(subagents.running)) }
  }
  if (!status) return { ok: true }
  if (status !== 'idle') return { ok: false, busy: true, reason: say('fr.session_occupee_reveil_est_differe', status) }
  return { ok: true }
}

export function wakeCriteria({ isolation } = {}) {
  return [WAKE_FR.critWhat, WAKE_FR.critHow, isolation?.dir ? WAKE_FR.critWherePr : WAKE_FR.critWhere]
}

// Chaque notification propose une action concrète. Les consignes communes ne sont émises qu’une fois.
// KB: actionable-suggestion.md
// KB: actionable-does-not-mean-repeated.md
// KB: error-must-have-next-step.md
export function buildWakeSections(repo, items, options = {}) {
  const list = items ?? []
  const T = WAKE_FR
  const brandName = normalizeBrandName(options.brandName)
  const more = Number(options.more) || 0
  const lines = list.map((item) => {
    const kind = item.pull_request ? 'PR' : 'ticket'
    const draft = item.draft ? T.draft : ''
    const who = (item.user && item.user.login) || '?'
    const labels = labelNames(item)
    const reply = item.lastComment?.self === true ? options.replyEvidence?.get(item)?.human : null
    const details = [
      `(${kind}${draft})`,
      reply ? 'Réponse de @' + reply.login + ' avant votre commentaire.' : null,
      labels.length > 0 ? T.labels(labels.join(', ')) : null,
      (item.assignees ?? []).length > 0 ? T.assignees(item.assignees.map((a) => '@' + a.login).join(' ')) : null,
      item.html_url,
      item.state_reason === 'reopened' ? '⚠ ' + stateReasonNote(item) : null,
      assignmentNote(item),
      item.state === 'open' ? stalenessNote(item, { now: options.now }) : null,
      linkedPrNote(item.linkedPr),
      options.seenBefore?.[item.number] ? T.seenBefore(String(options.seenBefore[item.number]).slice(0, 10)) : null,
      item.retryOf ? T.retryOf(Number(item.retryOf.tries) + 1) : null,
      options.acked?.[item.number]
        ? T.acked(String(options.acked[item.number].at).slice(0, 10), String(options.acked[item.number].note))
        : null,
      item.lastComment
        ? T.lastComment(commentSummaryLine({
          login: item.lastComment.self ? '' : item.lastComment.login,
          at: item.lastComment.at,
        }, null)) + (item.lastComment.self ? T.selfComment : '')
        : null,
    ].filter(Boolean).map((field) => String(field).replace(/[\r\n]/g, ' '))
    const tail = details.join(' ')
    const safeTitle = String(item.title || '')
      .split(String.fromCharCode(13)).join(' ')
      .split(String.fromCharCode(10)).join(' ')
      .replace(/\u3010/g, '[')
      .replace(/\u3011/g, ']')
      .slice(0, 200)
    const MAX_LINE = 120
    const state = { open: 'ouvert', closed: 'fermé' }[item.state] || item.state
    const prefix = `#${item.number} [${state}] `
    const suffix = ` — @${who}`
    const room = Math.max(20, MAX_LINE - [...prefix].length - [...suffix].length)
    const chars = [...safeTitle]
    const shown = chars.length <= room ? safeTitle : chars.slice(0, room - 1).join('') + '…'
    const head = `${prefix}${shown}${suffix}`
    const oneLine = tail ? `${head} ${tail}` : head
    if ([...oneLine].length <= MAX_LINE) return oneLine
    // Les derniers champs portent notamment la CI et le dernier commentaire.
    // Conserver chaque information et laisser les liens copiables d’un seul tenant.
    const indent = '  '
    const width = MAX_LINE - indent.length
    const rows = []
    let row = ''
    for (const field of details) {
      const size = [...field].length
      if (row && [...row].length + 1 + size > width) {
        rows.push(row)
        row = ''
      }
      if (size > width && !/^https?:\/\//i.test(field)) {
        const letters = [...field]
        for (let i = 0; i < letters.length; i += width) rows.push(letters.slice(i, i + width).join(''))
      } else {
        row = row ? row + ' ' + field : field
      }
    }
    if (row) rows.push(row)
    return [head, ...rows.map((line) => indent + line)].join('\n')
  })
  const rest = (options.restNumbers ?? []).map((n) => '#' + n).join(' ')
  const iso = options.isolation
  const isoLine = iso?.dir ? T.isoDir(iso.dir, iso.branch) : iso?.error ? T.isoError(iso.error) : ''
  const goalLine = options.goal ? T.goal(String(options.goal).replace(/[\r\n]/g, ' ').slice(0, 200)) : ''
  const identityLine = options.identityBound ? T.identity : ''
  const moreLine = more > 0 ? T.overflow(more, rest) : ''
  const whyLine = (() => {
    const parts = []
    const changed = Number(options.changedTotal)
    const count = list.length
    const onlyOne = count <= 1 && (!Number.isFinite(changed) || changed <= 1)
    if (!onlyOne) {
      if (Number.isFinite(changed) && changed > 0) parts.push(T.whyChanged(changed))
      if (options.batchLimit) {
        const priorityOn = Boolean(options.priority && (options.priority.reopened !== false || options.priority.comments !== false || options.priority.labels !== false))
        parts.push(priorityOn ? T.whyBatchPriority(options.batchLimit) : T.whyBatch(options.batchLimit))
      }
    }
    const skipped = options.skippedReasons && typeof options.skippedReasons === 'object'
      ? Object.entries(options.skippedReasons).filter(([, n]) => Number(n) > 0).slice(0, 3)
      : []
    if (skipped.length > 0) {
      const total = Object.values(options.skippedReasons).reduce((sum, n) => sum + (Number(n) || 0), 0)
      const truncated = Object.keys(options.skippedReasons).length > skipped.length
      const reasons = skipped.map(([reason, n]) => reason + ' × ' + n).join(T.whyListSep)
      parts.push(T.whySkipped(total, reasons, truncated ? T.whyEtc : ''))
    }
    return parts.length > 0 ? T.whyHeader + ' ' + parts.join(T.whySep) : ''
  })()
  const accessLine = options.access ? T.access(options.access) : ''
  const criteria = Array.isArray(options.criteria) ? options.criteria.filter(Boolean).slice(0, 4) : []
  const criteriaLines = criteria.length > 0
    ? [T.criteriaHeader, ...criteria.map((line, i) => (i + 1) + '. ' + line)]
    : []
  const headerLine = options.firstSync
    ? T.headerFirstSync(brandName, repo, lines.length)
    : T.headerNew(brandName, repo, lines.length)
  const nextLine = T.nextBase + (options.provider === 'gitee' ? T.nextGitee : options.provider === 'gitlab' ? T.nextGitlab : T.nextGithub)

  const sections = [
    { id: 'header', lines: [headerLine] },
    { id: 'facts', lines },
  ]
  if (whyLine) sections.push({ id: 'selection', lines: [whyLine] })
  if (moreLine) sections.push({ id: 'overflow', lines: [moreLine] })
  if (isoLine) sections.push({ id: 'isolation', lines: [isoLine] })
  if (goalLine) sections.push({ id: 'goal', lines: [goalLine] })
  if (identityLine) sections.push({ id: 'identity', lines: [identityLine] })
  if (accessLine) sections.push({ id: 'access', lines: [accessLine] })
  if (criteriaLines.length > 0) sections.push({ id: 'criteria', lines: criteriaLines })
  sections.push({ id: 'next', lines: ['', nextLine] })
  return sections
}

export function formatWatchText(repo, fresh, options = {}) {
  return buildWakeSections(repo, fresh, options)
    .map((section) => section.lines.join('\n'))
    .join('\n')
}

export const DEFAULT_FILTERS = {
  labels: [],
  ignoreLabels: [],
  skipBots: true,
  // Ces comptes restent autorisés en présence du filtre skipBots.
  trustedBots: [],
  skipDrafts: true,
  skipClosed: true,
  onlyAssigned: false,
  assignee: null,
  allowAuthors: [],
}

export function normalizeFilters(raw) {
  const f = raw && typeof raw === 'object' ? raw : {}
  // Accepter aussi un nom ou une liste de noms séparés par des virgules.
  // Une valeur saisie à la main ne doit pas laisser passer tous les événements.
  const list = (v) => {
    if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean)
    if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean)
    return []
  }
  // Pour les comptes de confiance, refuser les valeurs ambiguës qui pourraient désactiver le filtrage.
  const strictList = (v) => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : [])
  return {
    labels: list(f.labels),
    ignoreLabels: list(f.ignoreLabels),
    skipBots: f.skipBots !== false,
    skipDrafts: f.skipDrafts !== false,
    skipClosed: f.skipClosed !== false,
    onlyAssigned: f.onlyAssigned === true,
    onlyNewComments: f.onlyNewComments === true,
    assignee: typeof f.assignee === 'string' && f.assignee.trim() ? f.assignee.trim() : null,
    allowAuthors: list(f.allowAuthors).map((n) => n.replace(/^@/, '')),
    // Les robots approuvés peuvent franchir le filtre générique skipBots.
    trustedBots: strictList(f.trustedBots).map((n) => n.replace(/^@/, '')),
  }
}

// Les étiquettes peuvent prendre la forme de chaînes ou d’objets envoyés par une forge.
const labelNames = (item) => {
  const raw = item && item.labels
  const arr = Array.isArray(raw) ? raw : (typeof raw === 'string' && raw.trim() ? raw.split(',') : [])
  return arr.map((l) => (typeof l === 'string' ? l.trim() : (l && l.name))).filter(Boolean)
}
const isBot = (item) => {
  const user = item.user || {}
  return user.type === 'Bot' || /\[bot\]$/i.test(String(user.login || ''))
}
// Les identifiants sont comparés sans tenir compte de la casse ni du préfixe @.
const isTrustedBot = (item, list) => {
  if (!Array.isArray(list) || list.length === 0) return false
  const login = String((item.user && item.user.login) || '').replace(/^@/, '').toLowerCase()
  if (!login) return false
  return list.some((n) => String(n).replace(/^@/, '').toLowerCase() === login)
}

// Conserver le motif de chaque filtrage.
// KB: filter-explainability.md
export function filterReason(item, filters = DEFAULT_FILTERS) {
  const f = { ...DEFAULT_FILTERS, ...(filters || {}) }
  if (f.skipClosed && item.state && item.state !== 'open') return 'élément fermé'
  if (f.skipDrafts && item.draft) return 'PR en brouillon'
  // Les exceptions ne valent que pour les robots expressément approuvés.
  // Les autres critères, notamment les étiquettes et l’état du brouillon, continuent de s’appliquer.
  if (f.skipBots && isBot(item) && !isTrustedBot(item, f.trustedBots)) return 'robot'

  const names = labelNames(item).map((n) => String(n).toLowerCase())
  // Normaliser les listes également lorsque la configuration a été modifiée manuellement.
  const asList = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? v.split(',') : []))
  const lower = (arr) => asList(arr).map((n) => String(n).trim().toLowerCase()).filter(Boolean)
  const ignored = lower(f.ignoreLabels).find((n) => names.includes(n))
  if (ignored) return 'étiquette exclue : ' + ignored
  const wanted = lower(f.labels)
  if (wanted.length > 0 && !wanted.some((n) => names.includes(n))) {
    return 'étiquettes attendues : ' + wanted.join(',')
  }

  const authors = asList(f.allowAuthors)
  if (authors.length > 0) {
    const login = String((item.user && item.user.login) || '').toLowerCase()
    const allowed = authors.map((n) => String(n).replace(/^@/, '').trim().toLowerCase())
    if (!allowed.includes(login)) return 'auteur hors sélection: @' + (login || '?')
  }

  if (f.onlyAssigned) {
    const assignees = (Array.isArray(item.assignees) ? item.assignees : []).map((a) => String((a && a.login) || a).toLowerCase())
    if (f.assignee) {
      // Un identifiant numérique doit être converti avant comparaison.
      const who = typeof f.assignee === 'string' ? f.assignee.trim().toLowerCase() : ''
      if (!who) return null
      return assignees.includes(who) ? null : 'non attribué à @' + f.assignee
    }
    return assignees.length > 0 ? null : 'sans responsable'
  }
  return null
}

export function passesFilters(item, filters = DEFAULT_FILTERS) {
  return filterReason(item, filters) === null
}

export function pushFiltered(log, record, max = 5) {
  const list = Array.isArray(log) ? log.slice() : []
  list.push(record)
  return list.slice(-Math.max(1, max))
}

export const DEFAULT_PRIORITY = { reopened: true, comments: true, labels: true, unassigned: false }

// Les priorités sont réglables.
// KB: priority-configurable.md
export function priorityScore(item, options) {
  if (!item || typeof item !== 'object') return 0
  const on = { ...DEFAULT_PRIORITY, ...(options || {}) }
  let score = 0
  if (on.reopened !== false && String(item.state_reason || '') === 'reopened') score += 100
  if (on.comments !== false && Number(item.comments) > 0) score += 10
  if (on.labels !== false && Array.isArray(item.labels) && item.labels.length > 0) score += 5
  if (on.unassigned === true && assignmentNote(item) !== '') score += 3
  if (on.stale === true && stalenessNote(item, { now: options && options.now }) !== '') score += 2
  return score
}

export function batchFresh(fresh, limit = 3, priority) {
  const list = Array.isArray(fresh) ? fresh.slice() : []
  const n = Math.max(1, Number(limit) || 3)
  const ranked = list
    .map((item, index) => ({ item, index, score: priorityScore(item, priority) }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map((entry) => entry.item)
  return ranked.slice(0, n)
}

export function recordOtherError(entry, detail) {
  const text = String(detail || '').trim().slice(0, 120)
  if (!text) return entry
  entry.events = pushEvent(entry.events, { kind: 'other', text })
  return entry
}
export function clearBackoff(entry) {
  if (!entry || typeof entry !== 'object') return entry
  entry.nextAt = null
  entry.deferReason = null
  entry.consecutiveFailures = 0
  return entry
}

export function enterActiveHoursDefer(entry, waitMs, hours, at = new Date(), say = serverCopy()) {
  entry.nextAt = new Date(at.getTime() + Number(waitMs || 0)).toISOString()
  entry.lastDeferred = say('fr.dehors_plage_active_prochain_sondage_dans', hours, Math.round(Number(waitMs || 0) / 60000))
  entry.deferReason = 'active-hours'
  entry.lastError = null
  entry.lastErrorAt = null
  entry.consecutiveFailures = 0
  return entry
}
export function permanentBackoffMs(kind, baseMs = 60000) {
  const PERMANENT = new Set(['notfound', 'moved', 'auth'])
  if (!PERMANENT.has(kind)) return 0
  return Math.max(30 * 60 * 1000, Number(baseMs) || 0)
}
export const RETRY_BUDGET_ATTEMPTS = 6
export const RETRY_SLOW_CAP_MINUTES = 120
export function nextDelayMs(entry, baseMs) {
  const failures = Number((entry && entry.consecutiveFailures) || 0)
  if (failures <= 0) return baseMs
  const overBudget = failures >= RETRY_BUDGET_ATTEMPTS
  const factor = Math.min(2 ** failures, overBudget ? 120 : 60)
  const cap = overBudget ? RETRY_SLOW_CAP_MINUTES * 60 * 1000 : 30 * 60 * 1000
  return Math.min(Math.max(baseMs * factor, baseMs), cap)
}

export function pruneWakeTimes(times, now = Date.now()) {
  const floor = now - 60 * 60 * 1000
  const list = Array.isArray(times) ? times : []
  // Les veilles de dépôt 1.0.0 et 1.0.1 utilisaient des dates ISO.
  return list.map(t => typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(t) ? Date.parse(t) : Number(t))
    .filter(t => Number.isFinite(t) && t >= floor)
}

// Ce texte fait partie des états v1 produits par scripts/migrer-etat.mjs.
// Une erreur ordinaire, même identique, n'est pas une décision de migration.
export const MIGRATION_PAUSE = 'Migration suspendue. Vérifier la forge, le profil et la session avant toute reprise.'

// La suppression d’une veille en conflit ne doit pas rendre son alias
// immédiatement réutilisable. Ne conserver ni contenu ni nom de projet.
export function migrationKeys(w) {
  const provider = String(w.provider || 'github').toLowerCase()
  const host = provider === 'gitlab' ? normalizeGitlabHost(w.host) || DEFAULT_GITLAB_HOST : ''
  const scope = [w.kind || 'issue', provider, host, w.sessionId]
  const fingerprint = (type, value) => createHash('sha256')
    .update(JSON.stringify([...scope, type, value])).digest('hex')
  const result = []
  if (typeof w.repo === 'string') result.push(fingerprint('path', w.repo.toLowerCase()))
  for (const id of [w.projectId, w.repositoryJournal?.state?.projectId]) {
    if (typeof id === 'number' && !Number.isSafeInteger(id)) continue
    if (/^[1-9]\d{0,19}$/.test(String(id))) result.push(fingerprint('id', String(id)))
  }
  return [...new Set(result)]
}

export function migrationPause(state, watcher) {
  const marker = state?.profileMigration
  return marker?.version === 1 && marker.owner === 'desktop' && watcher?.migrationReason === MIGRATION_PAUSE
    ? MIGRATION_PAUSE : null
}

export function applyWatcherAction(state, { action, id } = {}, say = serverCopy()) {
  const watchers = (state && state.watchers) || {}
  if (typeof id !== 'string' || !id || !Object.prototype.hasOwnProperty.call(watchers, id)) {
    return { ok: false, error: say`unknown watcher: ${id || say`(missing id)`}` }
  }
  const entry = watchers[id]
  if (action === 'delete') {
    delete watchers[id]
    return { ok: true, action, id, deleted: true }
  }
  if (action === 'pause') {
    entry.enabled = false
    return { ok: true, action, id, enabled: false }
  }
  if (action === 'resume') {
    const reason = migrationPause(state, entry)
    if (reason) return { ok: false, code: 'migration_pending', error: reason }
    entry.enabled = true
    entry.lastError = null
    clearBackoff(entry)
    return { ok: true, action, id, enabled: true }
  }
  return { ok: false, error: say`action must be pause | resume | delete` }
}

export const DEFAULT_ACK_LABEL = 'SuperAgent:traité'

// Reconnaître les deux étiquettes historiques présentes sur les forges sans les
// redistribuer dans le plugin. Les noms personnalisés restent strictement distincts.
const oldAckLabels = new Set([
  '8110fe4857bb3f34c01abaa4873a094823056864ce9e85899e5d29169758af16',
  'cc047a76e146c45e20e28849baa7c720d60ce2915c862899f8081ad7a7b85276',
])

function legacyAckLabel(name) {
  return /\p{Script=Han}/u.test(name) && oldAckLabels.has(createHash('sha256').update(String(name)).digest('hex'))
}

// Le libellé est destiné à la lecture. Une édition de la veille qui le
// renvoie à l’identique conserve la valeur exacte déjà utilisée sur la forge.
export function displayAckLabel(name) {
  return legacyAckLabel(name) ? 'SuperAgent (ancienne étiquette)' : name
}

export function resolveAckLabel(current, proposed) {
  return current && displayAckLabel(current) === proposed ? current : proposed
}

export function hasAckLabel(item, label = DEFAULT_ACK_LABEL) {
  const want = String(label).toLowerCase()
  const standard = [DEFAULT_ACK_LABEL, DEFAULT_ACK_LABEL_GITEE].some((s) => s.toLowerCase() === want)
  return labelNames(item).some((name) => String(name).toLowerCase() === want ||
    (standard && legacyAckLabel(name)))
}

export function worktreePlan({ workdir, repo, sessionTag, stamp = Date.now() } = {}) {
  const safeRepo = String(repo || 'repo').replace(/[^A-Za-z0-9._-]+/g, '-')
  const safeTag = String(sessionTag || 'session').replace(/^session-/, '').replace(/[^A-Za-z0-9._-]+/g, '').slice(0, 8) || 'session'
  const id = `${safeRepo}-${safeTag}-${Number(stamp).toString(36)}`
  const root = String(workdir || '.').replace(/[\\/]+$/, '')
  return {
    id,
    dir: `${root}/.dsh-zhuli/${id}`,
    branch: `zhuli/${id}`,
  }
}

export function staleWorktrees(entries, options = {}) {
  const { now = Date.now(), keepMs = 3 * 24 * 3600 * 1000, keepCount = 5 } = options
  const list = (entries ?? []).filter((entry) => entry && entry.name && Number.isFinite(Number(entry.mtimeMs)))
  const byAge = list.filter((entry) => now - Number(entry.mtimeMs) > keepMs)
  const cap = Math.max(0, Number(keepCount) || 0)
  const newest = list.slice().sort((a, b) => Number(b.mtimeMs) - Number(a.mtimeMs)).slice(0, cap)
  const keep = new Set(newest.map((entry) => entry.name))
  const byCount = list.filter((entry) => !keep.has(entry.name))
  const out = []
  const seen = new Set()
  for (const entry of [...byAge, ...byCount]) {
    if (seen.has(entry.name)) continue
    seen.add(entry.name)
    out.push(entry)
  }
  return out
}

const ACTIVE_HOURS_SEGMENT_RE = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/

function parseActiveHours(spec) {
  if (!spec || typeof spec !== 'string') return []
  const segments = spec.split(/[,;]/).map((segment) => segment.trim())
  if (segments.some((segment) => !segment)) return null
  const parsed = []
  for (const segment of segments) {
    const match = segment.match(ACTIVE_HOURS_SEGMENT_RE)
    if (!match) return null
    const toMin = (h, mi) => (Number(h) * 60 + Number(mi)) % (24 * 60)
    parsed.push({ start: toMin(match[1], match[2]), end: toMin(match[3], match[4]) })
  }
  return parsed
}

function insideActiveSegment(segment, current) {
  if (segment.start === segment.end) return true
  return segment.start < segment.end
    ? current >= segment.start && current < segment.end
    : current >= segment.start || current < segment.end
}

export function inActiveHours(spec, now = new Date()) {
  const segments = parseActiveHours(spec)
  if (!segments || segments.length === 0) return true
  const current = now.getHours() * 60 + now.getMinutes()
  return segments.some((segment) => insideActiveSegment(segment, current))
}

export function pushHistory(history, record, max = 20) {
  const list = Array.isArray(history) ? history.slice() : []
  list.push(record)
  return list.slice(-Math.max(1, max))
}

// L’historique local des livraisons et des acquittements suffit à déduire l’état de réception.
// Une livraison peut être absente, échouée, acquittée, en traitement ou en attente.
// Sans information sur l’activité de la session, conserver l’état d’attente.
/**
 * @param {object} entry Veille sauvegardée
 * @param {number} [now]
 * @param {string} [sessionStatus]
 */
export function receiptState(entry, now = Date.now(), sessionStatus = '') {
  const wake = entry && typeof entry.lastWake === 'string' ? entry.lastWake : ''
  if (!wake) return { state: 'idle', since: null, ageMs: null }
  if (wake.indexOf('failed') === 0) {
    return { state: 'not-delivered', since: null, ageMs: null }
  }
  const wakeAt = Date.parse(wake)
  if (!Number.isFinite(wakeAt)) return { state: 'idle', since: null, ageMs: null }
  const acked = entry && entry.lastAcked && typeof entry.lastAcked.at === 'string' ? entry.lastAcked.at : ''
  const ackedAt = acked ? Date.parse(acked) : NaN
  // L’acquittement doit porter sur le dernier réveil.
  if (Number.isFinite(ackedAt) && ackedAt >= wakeAt) {
    return { state: 'acked', since: acked, ageMs: Math.max(0, now - ackedAt) }
  }
  const ageMs = Math.max(0, now - wakeAt)
  // Seule une activité confirmée justifie la mention « en traitement ».
  const st = String(sessionStatus || '').toLowerCase()
  if (st === 'running' || st === 'busy') {
    return { state: 'delivered-working', since: wake, ageMs }
  }
  return { state: 'delivered-waiting', since: wake, ageMs }
}

export const POLL_RESULT_FIELDS = [
  // #31 : lastConsumedAt = watermark consommé (avancé uniquement sur lot complet) —
  // persisté comme lastPoll pour survivre aux redémarrages ; sinon repli sur lastPoll
  // (tentative) après un restart et la fenêtre glisse de nouveau pendant une panne.
  'lastPoll', 'lastConsumedAt', 'issueScan', 'issueRecheck', 'prScan', 'lastError', 'nextAt', 'consecutiveFailures', 'seen', 'cursor', 'lastReported',
  'lastWake', 'lastWakeCount', 'lastBatch', 'lastWakeItem', 'lastAbsorbed', 'wakeTimes', 'lastDeferred',
  'history', 'lastWorktree', 'lastAcked', 'lastTrigger',
  'filteredLog',
  'lastReopened', 'lastStates',
  'etag', 'lastFreshAt', 'needsReauth', 'lastErrorAt', 'deferReason', 'silentWakes', 'prevWakeAt',
  'dailyWakes', 'absorbedLog', 'filterCounts', 'repoAccess', 'sessionMissingSince', 'sessionRecoveredAt',
  'minIntervalSec', 'lastCleanupAt',
  'acked', 'pending',
  'seenComments',
  'watermarkVersion', 'round', 'obs', 'v1Migrated',
  // Conserver les détails d’un arrêt automatique même après rechargement du plugin.
  'autoStoppedAt', 'autoStopReason',
]

export function mergePollResult(stored, polled) {
  const merged = { ...(stored || {}) }
  for (const key of POLL_RESULT_FIELDS) {
    if (polled && polled[key] !== undefined) merged[key] = polled[key]
  }
  // Une session disparue peut entraîner un arrêt automatique. Une ancienne copie du sondage
  // ne doit jamais réactiver une veille que quelqu’un a mise en pause entre-temps.
  if (polled && polled.enabled === false && merged.enabled !== false) {
    merged.enabled = false
    if (polled.autoStoppedAt !== undefined) merged.autoStoppedAt = polled.autoStoppedAt
    if (polled.autoStopReason !== undefined) merged.autoStopReason = polled.autoStopReason
  }
  if (stored && polled) {
    const storedAcked = stored.acked && typeof stored.acked === 'object' ? stored.acked : null
    if (storedAcked) {
      const acked = { ...(polled.acked && typeof polled.acked === 'object' ? polled.acked : {}) }
      for (const [key, record] of Object.entries(storedAcked)) {
        const prev = acked[key]
        const at = Date.parse(String(record && record.at))
        const prevAt = Date.parse(String(prev && prev.at))
        if (!prev || (Number.isFinite(at) && (!Number.isFinite(prevAt) || at > prevAt))) {
          acked[key] = record
        }
      }
      merged.acked = acked
    }

    const storedLastAcked = stored.lastAcked && typeof stored.lastAcked === 'object' ? stored.lastAcked : null
    const mergedLastAcked = merged.lastAcked && typeof merged.lastAcked === 'object' ? merged.lastAcked : null
    if (storedLastAcked && (!mergedLastAcked
      || Date.parse(String(storedLastAcked.at)) > Date.parse(String(mergedLastAcked.at)))) {
      merged.lastAcked = storedLastAcked
    }

  }
  if (stored || polled) {
    const v2 = mergeWatermarkStates(migrateV1Watermark(stored || {}), migrateV1Watermark(polled || {}))
    merged.watermarkVersion = v2.watermarkVersion
    merged.round = v2.round
    merged.obs = v2.obs
  }
  return merged
}

export function mergeFilters(base, patch) {
  const current = normalizeFilters(base)
  if (!patch || typeof patch !== 'object') return current
  const next = { ...current }
  if ('labels' in patch) next.labels = normalizeFilters({ labels: patch.labels }).labels
  if ('ignoreLabels' in patch) next.ignoreLabels = normalizeFilters({ ignoreLabels: patch.ignoreLabels }).ignoreLabels
  if ('skipBots' in patch) next.skipBots = patch.skipBots !== false
  if ('skipDrafts' in patch) next.skipDrafts = patch.skipDrafts !== false
  if ('skipClosed' in patch) next.skipClosed = patch.skipClosed !== false
  if ('onlyAssigned' in patch) next.onlyAssigned = patch.onlyAssigned === true
  if ('onlyNewComments' in patch) next.onlyNewComments = patch.onlyNewComments === true
  if ('assignee' in patch) next.assignee = normalizeFilters({ assignee: patch.assignee }).assignee
  if ('allowAuthors' in patch) next.allowAuthors = normalizeFilters({ allowAuthors: patch.allowAuthors }).allowAuthors
  // Mettre aussi à jour la liste des robots approuvés lors d’une modification partielle.
  if ('trustedBots' in patch) next.trustedBots = normalizeFilters({ trustedBots: patch.trustedBots }).trustedBots
  return next
}

import {
  assignmentNote, commentSummaryLine, linkedPrNote, stalenessNote, stateReasonNote,
} from './gh-format.js'
export {
  TRIAGE_SIGNALS,
  accessNote,
  assignmentNote,
  buildCommentBatchQuery,
  classifyGhError,
  commentSummaryLine,
  countReasons,
  isAuthBroken,
  diagnoseEmptyBody,
  diagnoseBadBody,
  formatGhCall,
  jitterMs,
  linkedPrNote,
  parseCommentBatch,
  parseGhInclude,
  pickLinkedPullRequests,
  pickSuggestion,
  repoBadges,
  repoStructureNote,
  retryAfterMs,
  scheduleNextPollIso,
  stalenessNote,
  stateReasonNote,
  throttleDelayMs,
} from './gh-format.js'

export function msUntilActiveWindow(spec, now = new Date()) {
  const segments = parseActiveHours(spec)
  if (!segments || segments.length === 0) return 0
  const curMin = now.getHours() * 60 + now.getMinutes()
  if (segments.some((segment) => insideActiveSegment(segment, curMin))) return 0
  const waits = segments.map((segment) => {
    // #106 : la prochaine ouverture à la DATE LOCALE cible, pas une différence de minutes
    // naïve ajoutée en ms réels. Aux changements d'heure (printemps/hiver) la soustraction
    // de minutes ne correspond plus au temps réel écoulé : 23h00 + « 540 minutes-différence »
    // retombait sur 09h00 locale le lendemain du passage à l'heure d'été (la fenêtre
    // 08h00-08h30 était ratée). Le constructeur Date local (h, mi) normalise le DST : l'écart
    // target-now est le temps RÉEL jusqu'à HH:MM locale de la date cible — aujourd'hui si la
    // plage commence plus tard, sinon demain.
    const h = Math.floor(segment.start / 60)
    const mi = segment.start % 60
    const dayOffset = segment.start > curMin ? 0 : 1
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, mi, 0, 0)
    return Math.max(1000, target.getTime() - now.getTime())
  })
  return Math.min(...waits)
}

export function nextWaketimeAt(wakeTimes, cap, now = Date.now()) {
  const times = pruneWakeTimes(wakeTimes, now).sort((a, b) => a - b)
  const n = Math.max(1, Number(cap) || 6)
  if (times.length < n) return now
  const freeing = times[times.length - n]
  return freeing + 60 * 60 * 1000
}

export function sessionWakesLastHour(entries, sessionId, now = Date.now()) {
  if (!sessionId) return 0
  const list = Array.isArray(entries) ? entries : Object.values(entries || {})
  let total = 0
  for (const entry of list) {
    if (!entry || entry.sessionId !== sessionId) continue
    total += pruneWakeTimes(entry.wakeTimes, now).length
  }
  return total
}

export function mergeWakeTexts(parts, options = {}) {
  const list = (Array.isArray(parts) ? parts : []).filter((t) => typeof t === 'string' && t.trim())
  if (list.length === 0) return ''
  if (list.length === 1) return list[0]
  const criteriaMarker = WAKE_FR.criteriaHeader
  const goalMarker = WAKE_FR.mergeGoalMarker
  const tailRe = /^Ensuite :/m
  const seenCriteria = new Set()
  const seenGoal = new Set()
  const trimmed = list.map((text) => {
    // Les réveils en attente peuvent encore utiliser les anciens crochets typographiques.
    // Seule une ligne de titre complète ouvre une section, jamais une citation dans une description.
    const lines = text.replace(/^\u3010Critères d'achèvement\u3011$/gm, criteriaMarker).split(/\r?\n/)
    const criteriaAt = lines.indexOf(criteriaMarker)
    if (criteriaAt >= 0) {
      const block = lines.slice(criteriaAt).join('\n')
      if (seenCriteria.has(block)) lines.length = criteriaAt
      else seenCriteria.add(block)
    }
    return lines
      .filter((line) => {
        if (!line.startsWith(goalMarker)) return true
        if (seenGoal.has(line)) return false
        seenGoal.add(line)
        return true
      })
      .join('\n').trimEnd()
  })
  // Seul le début de ligne marque les consignes finales. Une citation contenant le même texte
  // ne doit pas tronquer les chemins d’images ou les commentaires suivants.
  const tailIndex = (text) => {
    const match = tailRe.exec(text)
    return match ? match.index : -1
  }
  const tailBlock = (() => {
    for (const text of trimmed) {
      const at = tailIndex(text)
      if (at >= 0) return text.slice(at).replace(/[\s]+$/, '')
    }
    return ''
  })()
  const stripped = trimmed.map((text) => {
    const at = tailIndex(text)
    return at < 0 ? text : text.slice(0, at).replace(/[\s]+$/, '')
  })

  const brandName = normalizeBrandName(options && options.brandName)
  const head = WAKE_FR.mergeHeader(brandName, list.length)
  const body = stripped.map((text, i) => '\n\n' + WAKE_FR.mergeSeparator(i + 1) + '\n' + text).join('')
  return head + body + (tailBlock ? String.fromCharCode(10, 10) + tailBlock : '')
}

export function shouldRunCleanup({ count = 0, keepCount = 5, lastRunAt = 0, now = Date.now(), intervalMs = 10 * 60 * 1000 } = {}) {
  const total = Number(count) || 0
  const cap = Math.max(1, Number(keepCount) || 5)
  if (total > cap) return { run: true, reason: 'over-cap' }
  const last = Number(lastRunAt) || 0
  if (last > 0 && now - last < Number(intervalMs)) return { run: false, reason: 'throttled' }
  return { run: true, reason: 'interval' }
}

export function pushEvent(events, event, max = 20) {
  const list = Array.isArray(events) ? events.slice() : []
  const limit = Math.max(1, Number(max) || 20)
  if (!event || typeof event !== 'object' || !event.kind) return list.slice(-limit)
  const at = event.at || new Date().toISOString()
  const next = {
    at,
    since: event.since || at,
    ...(Number.isSafeInteger(event.count) && event.count > 1 ? { count: event.count } : {}),
    kind: String(event.kind).slice(0, 24),
    text: String(event.text || '').slice(0, 160),
  }
  const last = list[list.length - 1]
  if (last && last.kind === next.kind && last.text === next.text) {
    // Le lot en attente et la liste du disque peuvent déjà regrouper des répétitions.
    list[list.length - 1] = {
      ...last, at: next.at, since: last.since || last.at || next.since,
      count: (Number(last.count) || 1) + (next.count || 1),
    }
    return list.slice(-limit)
  }
  list.push(next)
  return list.slice(-limit)
}

export function durationText(sinceIso, untilIso) {
  const from = Date.parse(String(sinceIso || ''))
  const to = Date.parse(String(untilIso || ''))
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return ''
  const minutes = Math.floor((to - from) / 60000)
  if (minutes < 1) return 'moins de 1 min'
  if (minutes < 60) return minutes + ' min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? hours + ' h ' + rest + ' min' : hours + ' h'
}

export function silentStreak({ previousWakeAt, lastAckedAt, previousStreak = 0 } = {}) {
  const streak = Math.max(0, Number(previousStreak) || 0)
  const wakeAt = Date.parse(String(previousWakeAt || ''))
  if (!Number.isFinite(wakeAt)) return streak // Aucun réveil antérieur.
  const ackAt = Date.parse(String(lastAckedAt || ''))
  if (Number.isFinite(ackAt) && ackAt >= wakeAt) return 0
  return streak + 1
}

export function summarizeByRepo(watchers) {
  const list = Array.isArray(watchers) ? watchers.filter((w) => w && w.repo) : []
  const groups = new Map()
  for (const watcher of list) {
    const repo = String(watcher.repo)
    const group = groups.get(repo) || { repo, count: 0, lastWake: null, lastPoll: null, silentWakes: 0, errors: 0, enabled: 0, badges: [] }
    group.count += 1
    if (watcher.enabled !== false) group.enabled += 1
    // Une remise refusée peut laisser « failed: … » à la place de l’heure.
    for (const at of [watcher.lastWake, ...(Array.isArray(watcher.history)
      ? watcher.history.filter(item => item?.ok === true).map(item => item.at) : [])]) {
      if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(at)) continue
      const instant = Date.parse(at)
      if (Number.isFinite(instant) && (!group.lastWake || instant > Date.parse(group.lastWake))) group.lastWake = at
    }
    if (watcher.lastPoll && (!group.lastPoll || String(watcher.lastPoll) > String(group.lastPoll))) group.lastPoll = watcher.lastPoll
    group.silentWakes = Math.max(group.silentWakes, Number(watcher.silentWakes) || 0)
    if (watcher.lastError || watcher.poll === 'boot-miss' || watcher.poll === 'stalled') group.errors += 1
    for (const badge of repoBadges(watcher.repoAccess) || []) {
      if (!group.badges.some((b) => b.text === badge.text)) group.badges.push(badge)
    }
    groups.set(repo, group)
  }
  const weight = (g) => (g.errors > 0 ? 0 : g.silentWakes >= 2 ? 1 : 2)
  return [...groups.values()].sort((a, b) => (weight(a) - weight(b)) || a.repo.localeCompare(b.repo))
}

// Choisir la destination sans écrire ni émettre de notification. Une correspondance explicite
// est prioritaire, suivie des motifs, de la destination par défaut et enfin des candidats du modèle.
/**
 * @param {{subject?:string, rules?:Array, candidates?:Array<string>}} input
 * @returns {{targetSessionId:string|null, ruleId:string|null, reason:string, candidates:string[]}}
 */
export function resolveTarget(input = {}) {
  const subject = typeof input.subject === 'string' ? input.subject : ''
  let regexSpentMs = 0
  const rulesRaw = Array.isArray(input.rules) ? input.rules : []
  const candidates = Array.isArray(input.candidates)
    ? input.candidates.filter((id) => typeof id === 'string' && id.trim() !== '')
    : []
  const rules = rulesRaw
  // Limiter la taille du lot entier. Le délai par motif ne limite pas la somme des exécutions.
  if (rulesRaw.length > RULES_MAX) {
    return {
      targetSessionId: null,
      ruleId: null,
      reason: 'too-many-rules',
      candidates,
      skipped: [],
      why: 'too-many-rules',
      whyText: 'Lot refusé car il contient ' + rulesRaw.length + ' règles. '
        + 'Pour limiter le temps de calcul, réduisez ce lot à ' + RULES_MAX + ' règles maximum puis réessayez.',
    }
  }
  let llmFallback = null
  let defaultFallback = null
  // Conserver le motif de chaque règle ignorée pour expliquer les décisions de routage.
  const skipped = []

  // Examiner d’abord toutes les destinations explicites.
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]
    if (!rule || typeof rule !== 'object' || rule.kind !== 'explicit') continue
    const ruleId = typeof rule.id === 'string' && rule.id ? rule.id : 'rule-' + index
    const target = typeof rule.sessionId === 'string' ? rule.sessionId.trim() : ''
    if (!target) continue
    return { targetSessionId: target, ruleId, reason: 'explicit', candidates, skipped }
  }

  // Les motifs sont évalués dans l’ordre déclaré. La première correspondance est décisive.
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]
    if (!rule || typeof rule !== 'object') continue
    const ruleId = typeof rule.id === 'string' && rule.id ? rule.id : 'rule-' + index
    // La première passe a déjà pris en charge les règles explicites.
    if (rule.kind === 'explicit') continue
    // Ignorer un motif invalide sans interrompre le traitement des autres règles.
    if (rule.kind === 'pattern') {
      if (!subject) continue
      const pattern = String(rule.match || '')
      // Une expression absente ou vide ne doit jamais devenir une règle universelle.
      if (!pattern.trim()) { skipped.push({ ruleId, reason: 'missing-match' }); continue }
      // Contrôler la structure avant toute compilation.
      const unsafe = isUnsafePattern(pattern)
      if (unsafe) { skipped.push({ ruleId, reason: unsafe.reason }); continue }
      // Indiquer explicitement le dépassement de longueur du sujet.
      if (subject.length > PATTERN_SUBJECT_MAX) { skipped.push({ ruleId, reason: 'subject-too-long' }); continue }
      let re
      try {
        re = new RegExp(pattern)
      } catch {
        skipped.push({ ruleId, reason: 'bad-regex' })
        continue
      }
      // Limiter le temps d’évaluation de chaque règle et du lot. Les entrées proviennent des forges.
      const budgetLeft = REGEX_BUDGET_MS - regexSpentMs
      if (budgetLeft <= 0) {
        skipped.push({ ruleId, reason: 'budget-exhausted' })
        continue
      }
      const t0Rule = Date.now()
      const verdict = safePatternTest(pattern, subject, Math.min(250, budgetLeft))
      regexSpentMs += Date.now() - t0Rule
      if (!verdict.ok) { skipped.push({ ruleId, reason: verdict.reason }); continue }
      if (!verdict.hit) {
        // Distinguer une règle sans correspondance d’une règle qui n’a pas pu être évaluée.
        skipped.push({ ruleId, reason: 'pattern-missed' })
        continue
      }
      const target = typeof rule.sessionId === 'string' ? rule.sessionId.trim() : ''
      if (!target) continue
      return { targetSessionId: target, ruleId, reason: 'pattern', candidates, skipped }
    }
    // Mémoriser la destination par défaut jusqu’à la fin des vérifications.
    if (rule.kind === 'default') {
      const target = typeof rule.sessionId === 'string' ? rule.sessionId.trim() : ''
      if (!target) continue
      if (defaultFallback) continue
      defaultFallback = { ruleId, sessionId: target }
      continue
    }
    // La dernière possibilité consiste à fournir une liste de candidats au modèle.
    // Continuer la recherche, une règle ultérieure peut encore désigner la destination.
    if (rule.kind === 'llm') {
      const pool = Array.isArray(rule.candidates) && rule.candidates.length ? rule.candidates : candidates
      if (!pool.length) continue
      if (!llmFallback) llmFallback = { ruleId, candidates: pool }
      continue
    }
  }
  // Appliquer d’abord la destination choisie par une personne, puis la sélection par le modèle.
  if (defaultFallback) {
    return { targetSessionId: defaultFallback.sessionId, ruleId: defaultFallback.ruleId, reason: 'default', candidates, skipped }
  }
  if (llmFallback) {
    return { targetSessionId: null, ruleId: llmFallback.ruleId, reason: 'llm', candidates: llmFallback.candidates, skipped }
  }
  return { targetSessionId: null, ruleId: null, reason: 'unrouted', candidates, skipped }
}

// Longueur maximale de l’entrée soumise à une expression régulière.
export const PATTERN_SUBJECT_MAX = 512
// Limiter aussi la taille des motifs, dont l’inspection précède la compilation.
export const PATTERN_MAX = 2000

// Maximum de règles traitées par appel à hub_route.
export const RULES_MAX = 200

// Temps total d’évaluation des expressions sur une même requête, en millisecondes.
// Le délai individuel ne suffit pas lorsqu’une suite de règles atteint chacune sa limite.
export const REGEX_BUDGET_MS = 500
// L’analyse suit explicitement les groupes imbriqués. Un contrôle fondé uniquement sur
// le premier caractère de fermeture manquerait les quantificateurs situés plus loin.
// Déterminer si la partie répétée ne comporte aucun repère de longueur fixe.
// Ces repères évitent certains retours en arrière coûteux en cas d’échec.
/**
 * @param {string} body
 * @returns {boolean} Vrai en l’absence de repère de longueur fixe.
 */
export function groupHasNoLiteralAnchor(body) {
  const text = String(body || '')
  // Examiner les structures successivement jusqu’à stabilisation.
  let rest = text
  for (let round = 0; round < 8; round += 1) {
    const before = rest
    rest = rest.replace(/[+*](?:\?|\+)?$/, '')
    rest = rest.replace(/\[[^\]]*\]/g, '')
    rest = rest.replace(/\\[wdsWDS]/g, '')
    rest = rest.replace(/\./g, '')
    // Les parenthèses de groupement ne constituent pas un repère de longueur fixe.
    rest = rest.replace(/\(\?:/g, '').replace(/\(\?<[^>]*>/g, '').replace(/[()]/g, '')
    if (rest === before) break
  }
  // Aucun repère ne subsiste.
  if (rest === '') return true
  // Un caractère isolé peut appartenir au terme répété.
  return /^[A-Za-z0-9]+$/.test(rest) && rest.length <= 1
}

// L’évaluation est bornée dans un contexte isolé et reçoit uniquement le motif et le sujet.
// Les erreurs de syntaxe et les délais dépassés sont signalés au demandeur.
/**
 * @param {string} pattern
 * @param {string} subject
 * @param {number} [timeoutMs]
 * @returns {{ok: true, hit: boolean} | {ok: false, reason: string}}
 */
export function safePatternTest(pattern, subject, timeoutMs = 250) {
  try {
    const script = new vm.Script(
      'new RegExp(' + JSON.stringify(String(pattern)) + ').test(' + JSON.stringify(String(subject)) + ')',
      { filename: 'superagent-pattern-guard' },
    )
    const hit = script.runInNewContext(Object.create(null), { timeout: timeoutMs })
    return { ok: true, hit: hit === true }
  } catch (error) {
    const message = String((error && error.message) || error)
    // Traiter une expiration comme un refus de la règle.
    if (/timed?\s*out|Script execution/i.test(message)) return { ok: false, reason: 'pattern-timeout' }
    return { ok: false, reason: 'bad-regex' }
  }
}

export function isUnsafePattern(pattern) {
  const s = String(pattern || '')
  if (!s) return null
  // Limiter la longueur avant une analyse potentiellement quadratique sur les groupes imbriqués.
  if (s.length > PATTERN_MAX) return { reason: 'pattern-too-long' }
  // Chaque niveau mémorise son début, les quantificateurs et les alternatives observées.
  const quantAt = (str, i) => {
    const c = str[i]
    // Distinguer les répétitions non bornées, les répétitions bornées et les termes facultatifs.
    if (c === '+' || c === '*') return { kind: 'unbounded' }
    if (c === '?') return { kind: 'optional' }
    if (c === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(str.slice(i))
      if (!m) return null
      const lo = Number(m[1])
      const hi = m[2] === undefined ? lo : (m[2] === '' ? Infinity : Number(m[2]))
      // L’absence de borne supérieure rend la répétition non bornée.
      const kind = hi === Infinity ? 'unbounded' : 'bounded'
      // Conserver la borne supérieure pour l’analyse de la répétition extérieure.
      const repeatAtMost = hi
      return { kind, end: i + m[0].length - 1, repeatAtMost }
      return { kind, end: i + m[0].length - 1 }
    }
    return null
  }
  const stack = []
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\') { i += 1; continue }            // Ignorer le caractère protégé.
    if (ch === '[') {                                 // Ignorer les caractères spéciaux d’une classe.
      i += 1
      while (i < s.length && s[i] !== ']') { if (s[i] === '\\') i += 1; i += 1 }
      continue
    }
    if (ch === '(') { stack.push({ start: i, innerQuant: false, innerUnbounded: false, innerBareQuant: false, innerOptional: false, innerAlt: false, altRisky: false }); continue }
    if (ch === ')') {
      const group = stack.pop()
      if (!group) continue
      // Un quantificateur peut occuper plusieurs caractères.
      let q = quantAt(s, i + 1)
      let qEnd = i
      let quantified = false
      // Une répétition extérieure bornée peut tout de même amplifier le coût d’une répétition interne.
      let outerRepeatAtMost = null
      // Suivre séparément la présence d’une borne supérieure.
      let outerUnbounded = false
      while (q) {
        if (q.kind === 'unbounded' || q.kind === 'optional') quantified = true
        if (q.kind === 'unbounded') outerUnbounded = true
        // Une répétition de longueur fixe quantifie elle aussi le groupe.
        if (q.repeatAtMost !== undefined && q.repeatAtMost > 1) quantified = true
        if (q.repeatAtMost !== undefined && q.repeatAtMost !== Infinity) {
          outerRepeatAtMost = outerRepeatAtMost === null
            ? q.repeatAtMost
            : outerRepeatAtMost * q.repeatAtMost
        }
        qEnd = q.end === undefined ? qEnd + 1 : q.end
        q = quantAt(s, qEnd + 1)
      }
      // Vérifier les branches vides ou identiques du groupe courant.
      let altRisky = false
      let altReason = null
      if (group.innerAlt) {
        // Distinguer les préfixes des groupes spéciaux des véritables répétitions facultatives.
        let bodyRaw = s.slice(group.start + 1, i)
        bodyRaw = bodyRaw.replace(/^\?(?:[:=!]|<[^>]*>)/, '')
        const branches = bodyRaw.split('|')
        if (branches.some((b) => b === '')) { altRisky = true; altReason = 'empty-branch-repeat' }
        else if (new Set(branches).size !== branches.length) { altRisky = true; altReason = 'duplicate-branch-repeat' }
        else if (branches.some((a, ai) => branches.some((b, bi) => ai !== bi && b.length > a.length && b.startsWith(a)))) {
          // Des alternatives partageant un préfixe peuvent imposer de nombreux retours en arrière.
          altRisky = true; altReason = 'overlapping-branch-repeat'
        }
      }
      // Les sous-groupes transmettent la présence d’alternatives ambiguës.
      const riskyInside = altRisky || group.altRisky
      // L’imbrication de quantificateurs non bornés exige une vérification complémentaire.
        const body = s.slice(group.start + 1, i).replace(/^\?(?:[:=!]|<[^>]*>)/, '')
        // S’appuyer sur les informations des sous-groupes, même lorsque le groupe se termine par une parenthèse.
        const bareQuantOnly = groupHasNoLiteralAnchor(body)
      if (quantified) {
        // Vérifier la répétition non bornée du groupe lorsqu’il contient déjà une répétition non bornée.
        if (outerUnbounded && (group.innerUnbounded || group.innerBareQuant) && (bareQuantOnly || group.innerBareQuant)) {
          return { reason: 'nested-quantifier' }
        }
        // Les répétitions extérieures multiples peuvent aussi amplifier le coût d’un groupe non borné.
        if (outerRepeatAtMost !== null && outerRepeatAtMost >= 3
          && (group.innerUnbounded || group.innerBareQuant) && bareQuantOnly) {
          return { reason: 'nested-quantifier' }
        }
        // Une alternative ambiguë reste risquée après sa transmission au groupe parent.
        if (riskyInside) return { reason: altReason || 'nested-alt-repeat' }
      }
      // Transmettre les quantificateurs et alternatives au niveau supérieur.
      const parent = stack[stack.length - 1]
      if (parent) {
        if (quantified) parent.innerQuant = true
        if (group.innerQuant) parent.innerQuant = true
        if (group.innerUnbounded) parent.innerUnbounded = true
        // Une couche de parenthèses supplémentaire ne change pas la nature de la répétition.
        if (group.innerBareQuant) parent.innerBareQuant = true
        // Propager le signal même si le groupe intermédiaire ne porte aucun quantificateur.
        if (bareQuantOnly) parent.innerBareQuant = true
        if (group.innerOptional) parent.innerOptional = true
        if (group.innerAlt) parent.innerAlt = true
        if (riskyInside) parent.altRisky = true
      }
      continue
    }
    const top = stack[stack.length - 1]
    if (!top) continue
    if (ch === '+' || ch === '*' || ch === '?' || ch === '{') {
      const one = quantAt(s, i)
      if (one) {
        top.innerQuant = true
        // Seules les vraies répétitions non bornées changent le risque des groupes extérieurs.
        if (one.kind === 'unbounded') top.innerUnbounded = true
        if (one.kind === 'optional') top.innerOptional = true
      }
      continue
    }
    if (ch === '|') { top.innerAlt = true; continue }
  }
  return null
}

// Deux événements non distribués se confondent si le sujet et le motif correspondent.
export function unroutedKey(record) {
  if (!record || typeof record !== 'object') return ''
  const SEP = String.fromCharCode(0)
  // Préserver les valeurs explicites, notamment le zéro.
  const subject = String(record.subject ?? '')
  const reason = String(record.reason ?? '')
  // Exclure l’horodatage de la clé pour regrouper les occurrences successives du même événement.
  return subject + SEP + reason
}

// Expliquer pourquoi l’événement reste sans destination et mémoriser les sessions disponibles à cet instant.
/**
 * @param {{reason?: string, ruleId?: string|null, candidates?: string[], rejectedTarget?: string}} decision
 * @param {{knownSessions?: number, liveSessions?: number, inFlight?: number}} [pool]
 */
export function unroutedExplain(decision, pool) {
  const d = decision && typeof decision === 'object' ? decision : {}
  const reason = String(d.reason || '')
  const candidates = Array.isArray(d.candidates) ? d.candidates : []
  const p = pool && typeof pool === 'object' ? pool : {}
  const live = Number.isFinite(Number(p.liveSessions)) ? Number(p.liveSessions) : null
  const known = Number.isFinite(Number(p.knownSessions)) ? Number(p.knownSessions) : null

  let code = 'no-rule'
  let text = ''
  if (reason === 'llm') {
    // Le modèle n’a désigné aucune des sessions proposées.
    code = 'llm-undecided'
    text = 'Le modèle n’a choisi aucune session. Précisez la règle ou sélectionnez la session manuellement.'
  } else if (d.rejectedTarget) {
    // Une règle a désigné une session qui n’est plus disponible.
    code = 'target-unreachable'
    // Les anciennes données stockent l’identifiant seul. Les données récentes exposent aussi le motif du rejet.
    const rtRaw = d.rejectedTarget
    const rt = rtRaw && typeof rtRaw === 'object' ? rtRaw : { sessionId: rtRaw }
    const rtId = String(rt.sessionId || '(identifiant inconnu)')
    const rtWhy = String(rt.reason || '').trim()
    text = 'La règle correspond, mais la session ' + rtId + ' est inaccessible'
      + (rtWhy ? ' (' + rtWhy + ')' : '')
      + '. Recréez la session ou choisissez une session active dans la règle.'
  } else if (candidates.length === 0) {
    code = 'no-candidate'
    text = known === 0
      ? 'Aucune session ne possède de veille. Créez-en une dans une session avec watch_start.'
      : 'Aucune session disponible. Ajoutez une session ou une règle de destination explicite.'
  } else {
    code = 'rule-missed'
    text = 'Sessions candidates : ' + candidates.length + '. Aucune règle ne correspond à cet événement. Ajoutez une règle ou choisissez une session.'
  }

  const snapshot = {
    candidates: candidates.length,
    ...(known === null ? {} : { knownSessions: known }),
    ...(live === null ? {} : { liveSessions: live }),
  }
  return { code, text, pool: snapshot }
}

// Conserver l’occurrence la plus récente pour chaque clé et compter les répétitions.
export function pushUnroutedDedup(list, record, max = UNROUTED_MAX) {
  const out = Array.isArray(list) ? list.slice() : []
  const key = unroutedKey(record)
  if (!key) return pushUnrouted(out, record, max)
  const at = out.findIndex((row) => unroutedKey(row) === key)
  if (at >= 0) {
    const prev = out[at]
    // Une nouvelle occurrence replace l’événement à la fin de la liste.
    const next = { ...prev, ...record, seenCount: (Number(prev.seenCount) || 1) + 1 }
    out.splice(at, 1)
    out.push(next)
    // Si la capacité est dépassée, retirer l’événement le plus ancien d’après sa date.
    if (out.length <= max) return out
    const kept = out.slice().sort((a, b) => {
      const ta = Date.parse(String((a && a.at) || ''))
      const tb = Date.parse(String((b && b.at) || ''))
      return (Number.isFinite(ta) ? ta : -Infinity) - (Number.isFinite(tb) ? tb : -Infinity)
    })
    return kept.slice(kept.length - max)
  }
  return pushUnrouted(out, { ...record, seenCount: 1 }, max)
}

// Supprimer les événements demandés sans modifier la liste d’entrée.
export function dropUnrouted(list, subjects) {
  // L’utilisateur choisit des sujets visibles. Les clés de déduplication restent internes.
  const wanted = new Set((Array.isArray(subjects) ? subjects : [subjects]).map((k) => String(k || '')).filter(Boolean))
  if (wanted.size === 0) return Array.isArray(list) ? list.slice() : []
  return (Array.isArray(list) ? list : []).filter((row) => !wanted.has(String((row && row.subject) || '')))
}

// La boîte de réception conserve davantage d’entrées que le journal des filtres.
// Repérer les tickets sans activité selon leur état de traitement.
export const STALE_DEFAULTS = Object.freeze({
  // Les tickets en file peuvent légitimement attendre avant leur prise en charge.
  planned: 30 * 60 * 1000,
  // Un ticket en cours doit présenter une activité régulière.
  running: 60 * 60 * 1000,
  // L’attente d’une réponse humaine justifie un délai supérieur.
  blocked: 4 * 60 * 60 * 1000,
  waiting: 4 * 60 * 60 * 1000,
})

// Ne pas relancer les tickets ayant atteint un état final.
export const TERMINAL_TICKET_STATES = Object.freeze(['ended', 'failed', 'done', 'closed', 'cancelled'])

// Les seuils sont exprimés en millisecondes. L’appelant fournit la date de référence.
/**
 * @param {Array|Object} tickets Liste de tickets ou index par identifiant.
 * @param {number} now
 * @param {Object} [thresholds]
 * @returns {Array<{ticketId:string,status:string,kind:string,sinceMs:number,reason:string}>}
 */
export function scanStaleTickets(tickets, now, thresholds = {}) {
  const list = Array.isArray(tickets)
    ? tickets
    : (tickets && typeof tickets === 'object' ? Object.values(tickets) : [])
  const nowMs = Number(now)
  if (!Number.isFinite(nowMs)) return []
  const cfg = { ...STALE_DEFAULTS, ...(thresholds && typeof thresholds === 'object' ? thresholds : {}) }
  const out = []
  for (const t of list) {
    if (!t || typeof t !== 'object') continue
    const status = String(t.status || '').toLowerCase()
    if (!status) continue
    if (TERMINAL_TICKET_STATES.includes(status)) continue
    // Fonder le délai sur la dernière activité connue, à défaut sur la date de création.
    const parseStamp = (v) => {
      if (typeof v !== 'string' || !v) return NaN
      const n = Date.parse(v)
      return Number.isFinite(n) ? n : NaN
    }
    const stamp = Number.isFinite(parseStamp(t.updatedAt)) ? parseStamp(t.updatedAt) : parseStamp(t.createdAt)
    if (!Number.isFinite(stamp)) continue
    const sinceMs = nowMs - stamp
    if (!Number.isFinite(sinceMs) || sinceMs <= 0) continue
    const limit = Number.isFinite(Number(cfg[status])) ? Number(cfg[status]) : Number(cfg.running)
    if (!Number.isFinite(limit) || sinceMs <= limit) continue
    out.push({
      ticketId: String(t.id || t.ticketId || ''),
      status,
      kind: 'stale-ticket',
      sinceMs,
      reason: 'État « ' + status + ' » depuis ' + Math.round(sinceMs / 60000) + ' min.'
        + (status === 'running' ? ' L’exécution a pu s’interrompre.' : ' Une intervention manuelle peut être nécessaire.'),
    })
  }
  out.sort((a, b) => b.sinceMs - a.sinceMs)
  return out
}

export const UNROUTED_MAX = 50

// Ajouter un événement en conservant le contenu et l’ordre de la liste d’origine.
export function pushUnrouted(list, record, max = UNROUTED_MAX) {
  const out = Array.isArray(list) ? list.slice() : []
  out.push(record)
  const limit = Math.max(1, Number(max) || UNROUTED_MAX)
  if (out.length <= limit) return out
  // La date, et non l’ordre d’arrivée, détermine quelles entrées sont les plus anciennes.
  const atOf = (row) => {
    const t = Date.parse(String((row && row.at) || ''))
    return Number.isFinite(t) ? t : -Infinity
  }
  const sorted = out.slice().sort((a, b) => atOf(a) - atOf(b))
  const drop = new Set(sorted.slice(0, out.length - limit))
  return out.filter((row) => !drop.has(row))
}

export const CAP_REASONS = ['cap-session', 'cap-watcher']

export function countCapped(watchers) {
  const list = Array.isArray(watchers) ? watchers : Object.values(watchers || {})
  return list.filter((w) => w && CAP_REASONS.includes(w.deferReason)).length
}

export function splitBatch(fresh, limit = 3, priority) {
  const listed = batchFresh(fresh, limit, priority)
  const picked = new Set(listed.map((item) => item.number))
  const rest = (Array.isArray(fresh) ? fresh : []).filter((item) => !picked.has(item.number))
  return { listed, rest }
}

export function itemTrace(watcher, number, say = serverCopy()) {
  if (!watcher || number === null || number === undefined || number === '') return null
  const target = String(number).trim()
  if (!target) return null
  const row = watcher.obs && (watcher.obs[`issue:${target}`] || watcher.obs[`pr:${target}/comment`])
  const prRow = watcher.obs && watcher.obs[`pr:${target}/comment`]
  const rawCursor = row && (row.handled && row.handled.cursor || row.delivered && row.delivered.cursor || row.cursor)
  // Pour les PR, extraire l’identifiant du commentaire depuis le curseur composé.
  // L’interface ne doit pas afficher le format interne du curseur.
  const scopedCursor = prRow && typeof rawCursor === 'string' && rawCursor.startsWith(PR_CURSOR_PREFIX)
    ? (parsePrCursor(rawCursor).commentId || null)
    : rawCursor
  const rawSeen = scopedCursor || (watcher.seen && watcher.seen[target]) || null
  const seen = typeof rawSeen === 'string' && rawSeen.startsWith('v1:') ? rawSeen.slice(3) : rawSeen
  const reported = (row && row.delivered && row.delivered.at) || (watcher.lastReported && watcher.lastReported[target]) || null
  const filtered = (Array.isArray(watcher.filteredLog) ? watcher.filteredLog : [])
    .filter((entry) => String(entry.number) === target)
    .map((entry) => ({ at: entry.at, reason: entry.reason, title: entry.title }))
  const absorbed = (Array.isArray(watcher.absorbedLog) ? watcher.absorbedLog : [])
    .filter((entry) => String(entry.number) === target)
    .map((entry) => ({ at: entry.at, title: entry.title }))
  const wakes = (Array.isArray(watcher.history) ? watcher.history : [])
    .filter((entry) => Array.isArray(entry.numbers) && entry.numbers.map(String).includes(target))
    .map((entry) => ({ at: entry.at, ok: Boolean(entry.ok), reason: entry.reason ? wakeDiagnostic(entry.reason) : null }))

  const trace = { number: target, repo: watcher.repo || null, seen, reported, filtered, absorbed, wakes }
  return { ...trace, verdict: traceVerdict(trace, say) }
}

// Les codes stables restent disponibles dans les réponses JSON.
const WATCH_RESULT = {
  unchanged: 'Aucun changement', observe: 'Observation seule', ratelimit: 'Limite de requêtes atteinte',
  quota: 'Quota presque épuisé', 'active-hours': 'Hors des plages actives', busy: 'Session occupée',
  'cap-session': 'Limite de la session atteinte', 'cap-watcher': 'Limite du suivi atteinte',
  'session-on-disk': 'Session à rouvrir', 'session-missing': 'Session introuvable',
  'session-unknown': 'État de la session inconnu', 'agents-unavailable': 'Agents indisponibles',
  'comments-incomplete': 'Lecture des commentaires en cours', truncated: 'Lecture incomplète',
  'etag-stale': 'Actualisation à vérifier', timeout: 'Délai dépassé', backoff: 'Nouvelle tentative différée',
  admission: 'Réveil en attente', auth: 'Connexion à vérifier', permission: 'Accès refusé',
  notfound: 'Dépôt introuvable', network: 'Connexion interrompue', gateway: 'Service indisponible',
}
export function watchResult(code) {
  return Object.hasOwn(WATCH_RESULT, code) ? WATCH_RESULT[code] : 'Vérification en attente'
}

// Les anciennes entrées mêlent codes et diagnostics de DSH. La traduction
// concerne uniquement le texte de la trace, jamais les motifs de wakes.
function traceDecision(reason) {
  const raw = String(reason || '').trim().replace(/^(?:wake|échec du réveil)\s*:\s*/iu, '')
  if (raw === 'observe') return { observed: true }
  if (/^(?:queued|pending|admission)$/iu.test(raw)) return { label: 'En attente', reason: 'Demande dans la file d’attente' }
  if (/^(?:(?:agent |session )?busy|running|idle)\b/iu.test(raw)) return { label: 'En attente', reason: WATCH_RESULT.busy }
  if (/^(?:session (?:dédiée )?occupée(?:\s|[.,:]|$)|en attente\b|Sous-tâches en cours|L’hôte a dépassé le délai de vérification des sous-tâches)/iu.test(raw)) {
    return { label: 'En attente', reason: raw.replace(/ (?:\([^)]+\)|· \w+)/, '') }
  }
  if (Object.hasOwn(WATCH_RESULT, raw)) return { label: 'Ignoré', reason: WATCH_RESULT[raw] }
  const diagnostic = /^session not live$/i.test(raw) ? 'Session indisponible'
    : /^throw:/i.test(raw) ? 'DSH n’a pas pu remettre le message à la session.' : raw || 'Motif inconnu'
  return { failed: true, reason: diagnostic }
}

function formatTraceWake(item, say) {
  if (item.ok) return say('fr.tentative_reveil', item.at, say('fr.succes'))
  const decision = traceDecision(item.reason)
  if (decision.observed) return say('fr.observation_sans_reveil_le', item.at)
  if (decision.failed) return say('fr.tentative_reveil', item.at, say`wake: ${decision.reason}`)
  return '  ' + decision.label + ' le ' + item.at + ' · ' + decision.reason
}

export function traceVerdict({ seen, reported, filtered, absorbed, wakes }, say = serverCopy()) {
  if (filtered.length > 0 && !seen && !reported) return say('fr.element_filtre', filtered[filtered.length - 1].reason || say('fr.motif_inconnu'))
  if (wakes.some((w) => w.ok)) return say('fr.reveils_reussis', wakes.filter((w) => w.ok).length)
  if (absorbed.length > 0) return say('fr.dernier_reveil_trop_recent_element_sera', absorbed[absorbed.length - 1].at || say('fr.horaire_inconnu'))
  let failures = 0
  let deferred
  for (const item of wakes) {
    const decision = traceDecision(item.reason)
    if (decision.failed) failures += 1
    else if (!decision.observed) deferred = decision
  }
  if (failures > 0) return say('fr.tentatives_reveil_sans_succes', failures)
  if (deferred) return deferred.label
  if (wakes.length > 0) return say('fr.observation_sans_reveil')
  if (seen) return say('fr.version_observee_sans_reveil_observation_seule')
  return say('fr.element_attente_interrogation_prochain_lot')
}

export const noTraceText = (number, scope, say = serverCopy()) => say('fr.aucune_trace_dans_verifiez_numero_attendez', number, scope ? say` ${scope}` : say('fr.ensemble_des_veilles'))

/** L’outil, le panneau et la commande partagent le même diagnostic pour un élément. */
export const formatTraceText = (traces, say = serverCopy()) => {
  const lines = []
  for (const trace of traces || []) {
    lines.push('#' + trace.number + ' @ ' + (trace.repo || '?') + say('fr.separateur') + trace.verdict)
    const quiet = trace.filtered.length === 0 && (trace.absorbed || []).length === 0
      && trace.wakes.length > 0 && trace.wakes.every((item) => item.ok)
    if (!quiet) {
      if (trace.seen) lines.push(say('fr.derniere_version_observee', trace.seen))
      if (trace.reported) lines.push(say('fr.dernier_signalement', trace.reported))
      for (const item of trace.filtered) lines.push(say('fr.filtre', item.reason || say('fr.inconnu'), item.at))
      for (const item of trace.absorbed || []) lines.push(say('fr.ignore_pendant_delai_entre_deux_reveils', item.at))
      for (const item of trace.wakes) lines.push(formatTraceWake(item, say))
    } else if (trace.wakes.length > 0) {
      lines.push(say('fr.dernier_reveil_reussi', trace.wakes[trace.wakes.length - 1].at))
    }
  }
  return lines.join(String.fromCharCode(10))
}

export function suggestSessionCap({ used = 0, cap = 12, capped = 0, max = 60 } = {}) {
  const u = Math.max(0, Number(used) || 0)
  const c = Math.max(1, Number(cap) || 12)
  const blocked = Math.max(0, Number(capped) || 0)
  if (u < c) return null // Le plafond suffit encore.
  const doubled = c * 2
  const wanted = blocked > 0 ? doubled : c + Math.ceil(c / 2)
  return Math.min(Math.max(1, Number(max) || 60), wanted)
}

export function bumpDailyWakes(daily, atIso = new Date().toISOString(), keepDays = 7) {
  const day = String(atIso).slice(0, 10)
  const map = (daily && typeof daily === 'object' && !Array.isArray(daily)) ? { ...daily } : {}
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return map
  map[day] = (Number(map[day]) || 0) + 1
  const days = Object.keys(map).sort().slice(-Math.max(1, Number(keepDays) || 7))
  const out = {}
  for (const key of days) out[key] = map[key]
  return out
}

export function dailySummary(daily, todayIso = new Date().toISOString()) {
  const map = (daily && typeof daily === 'object' && !Array.isArray(daily)) ? daily : {}
  const values = Object.values(map).map(Number).filter((n) => Number.isFinite(n) && n >= 0)
  if (values.length === 0) return null
  const total = values.reduce((a, b) => a + b, 0)
  const day = String(todayIso).slice(0, 10)
  return {
    days: values.length,
    total,
    avg: Math.round((total / values.length) * 10) / 10,
    today: Number(map[day]) || 0,
  }
}

export function busierThanUsual(summary, { factor = 2, minDays = 3 } = {}) {
  if (!summary || !Number.isFinite(Number(summary.days)) || summary.days < minDays) return false
  const avg = Number(summary.avg) || 0
  const today = Number(summary.today) || 0
  if (avg <= 0) return false // Aucun historique comparable.
  return today >= avg * Math.max(1.5, Number(factor) || 2)
}

export function defaultAckLabelFor(provider, labels) {
  const map = labels && typeof labels === 'object' ? labels : null
  if (provider === 'gitee') return (map && map.gitee) || DEFAULT_ACK_LABEL_GITEE
  if (provider === 'gitlab') return (map && map.gitlab) || DEFAULT_ACK_LABEL_GITLAB
  return (map && map.github) || DEFAULT_ACK_LABEL
}

// Les outils et le panneau partagent la projection des curseurs.
// KB: tool-panel-parity.md
export function statusView(entries, options = {}) {
  const list = (Array.isArray(entries) ? entries : Object.values(entries || {}))
    .filter((w) => w && w.kind !== 'pr' && !String(w.id || '').startsWith('pr:'))
  const sessionId = options.sessionId || (list[0] && list[0].sessionId) || null
  const capped = countCapped(list)
  const used = sessionId ? sessionWakesLastHour(list, sessionId) : 0
  const cap = Number((list[0] && list[0].sessionMaxWakes)) || 12
  return {
    schemaVersion: 1,
    session: {
      id: sessionId,
      used,
      cap,
      capped,
      suggest: list.length === 0 ? null : suggestSessionCap({ used, cap, capped }),
    },
    watchers: list.map((w) => {
      const projected = projectWatcher(w)
      const healthNow = pollHealth(w, { now: options.now, bootAt: options.bootAt })
      const stopped = STOPPED_STATES.has(healthNow.state) ? healthNow.state : null
      return {
      repo: w.repo || null,
      ...forgeAccessView(w),
      ...(options.nextPollAt ? { nextPollAt: options.nextPollAt(w) } : {}),
      ...(w.kind === 'repository' || w.provider === 'gitlab' ? { id: w.id } : {}),
      ...(w.kind === 'repository' ? { kind: 'repository', repositoryRule: w.repositoryRule, repositoryStatus: repositoryStatus(w) } : {}),
      provider: w.provider === 'gitee' || w.provider === 'gitlab' ? w.provider : 'github',
      // #30 : instance GitLab personnalisée (champ absent pour gitlab.com et les
      // autres forges — une veille existante ne voit aucun nouveau champ).
      ...(w.host ? { host: String(w.host) } : {}),
      executionMode: w.executionMode === 'worker' ? 'worker' : 'inline',
      sessionId: w.sessionId || null,
      enabled: projected.enabled,
      intervalSec: Number(w.intervalSec) || 60,
      observe: w.observe === true,
      isolated: w.isolated === true,
      activeHours: w.activeHours || null,
      labels: (w.filters && Array.isArray(w.filters.labels)) ? w.filters.labels.slice() : [],
      onlyAssigned: Boolean(w.filters && w.filters.onlyAssigned),
      onlyNewComments: Boolean(w.filters && w.filters.onlyNewComments),
      batchLimit: w.batchLimit ?? 5,
      maxWakesPerHour: w.maxWakesPerHour ?? 6,
      sessionMaxWakes: w.sessionMaxWakes ?? 12,
      isolateKeepDays: w.isolateKeepDays ?? 3,
      maxIsolated: w.maxIsolated ?? 5,
      ackLabel: displayAckLabel(w.ackLabel ?? defaultAckLabelFor(w.provider, options.defaultAckLabels)),
      workdir: w.workdir ?? null,
      priority: { ...DEFAULT_PRIORITY, ...((w.priority && typeof w.priority === 'object' && !Array.isArray(w.priority)) ? w.priority : {}) },
      ignoreLabels: (w.filters && Array.isArray(w.filters.ignoreLabels)) ? w.filters.ignoreLabels.slice() : [],
      assignee: (w.filters && w.filters.assignee) || null,
      allowAuthors: (w.filters && Array.isArray(w.filters.allowAuthors)) ? w.filters.allowAuthors.slice() : [],
      deferReason: projected.deferReason,
      lastDeferred: w.lastDeferred || null,
      silentWakes: Number(w.silentWakes) || 0,
      cursor: projected.lastDeliveryAt || w.cursor || null,
      lastPoll: w.lastPoll || null,
      // Inclure l’état de blocage uniquement si nécessaire, pour contenir la taille des réponses.
      ...(stopped ? { poll: stopped } : {}),
      lastWake: w.lastWake || null,
      lastError: projected.lastError,
      lastErrorKind: w.lastError ? classifyGhError(String(w.lastError)).kind : null,
      }
    }),
  }
}

// Ces interruptions du sondage demandent une intervention.
export const STOPPED_STATES = new Set(['boot-miss', 'stalled'])

export const SESSION_MISSING_GRACE_MS = 10 * 60 * 1000

// Désactiver la veille lorsque l’absence de la session est confirmée.
// Conserver le diagnostic afin que la personne chargée du suivi puisse recréer la session.
/**
 * @param {object} entry
 * @param {number} goneMin
 * @param {string} [nowIso]
 */
export function autoStopMissingSession(entry, goneMin, nowIso = new Date().toISOString()) {
  if (!entry || typeof entry !== 'object') return { changed: false }
  entry.enabled = false
  entry.autoStoppedAt = nowIso
  entry.autoStopReason = 'session-missing'
  entry.autoStopGoneMin = Math.max(1, Number(goneMin) || 1)
  return { changed: true, reason: 'session-missing', goneMin: entry.autoStopGoneMin }
}

// Conserver les valeurs de désactivation écrites à la main (false, 0, no, off).
export function isWatcherEnabled(entry) {
  if (!entry) return false
  const value = entry.enabled
  if (value === undefined || value === null) return true
  if (value === false || value === 0) return false
  const text = String(value).trim().toLowerCase()
  return !(text === 'false' || text === '0' || text === 'no' || text === 'off')
}

// Le panneau, la route d’état et le diagnostic partagent les mêmes critères d’activité.
export function pollHealth(entry, options = {}) {
  const src = entry && typeof entry === 'object' ? entry : {}
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const intervalSec = Math.max(30, Number(src.intervalSec) || 60)
  const staleMs = Math.max(intervalSec * 3000, 5 * 60 * 1000)
  const bootAtRaw = Number(options.bootAt)
  const bootAt = Number.isFinite(bootAtRaw) && bootAtRaw > 0 ? bootAtRaw : null
  const uptimeMs = bootAt === null ? Infinity : now - bootAt
  if (!isWatcherEnabled(src)) return { state: 'paused' }
  const nextAt = typeof src.nextAt === 'string' ? Date.parse(src.nextAt) : NaN
  if ((Number.isFinite(nextAt) && nextAt > now) || src.deferReason) return { state: 'deferred' }
  if (src.activeHours && !inActiveHours(src.activeHours, new Date(now))) return { state: 'deferred' }
  const lastPollAt = typeof src.lastPoll === 'string' ? Date.parse(src.lastPoll) : NaN
  if (!Number.isFinite(lastPollAt)) {
    const createdAt = typeof src.createdAt === 'string' ? Date.parse(src.createdAt) : NaN
    // Une veille récente bénéficie d’une période de démarrage avant de signaler un premier sondage manquant.
    if (Number.isFinite(createdAt) && now - createdAt > staleMs && uptimeMs > staleMs) return { state: 'boot-miss' }
    return { state: 'never' }
  }
  const ageMs = Math.max(0, now - lastPollAt)
  const beforeBoot = bootAt !== null && lastPollAt < bootAt
  if (beforeBoot && uptimeMs > staleMs) return { state: 'boot-miss' }
  if (ageMs > staleMs && uptimeMs > staleMs) return { state: 'stalled' }
  if (ageMs > staleMs) return { state: 'grace' }
  return { state: 'ok' }
}

export function sessionMissingVerdict({ missingSince, now = Date.now(), graceMs = SESSION_MISSING_GRACE_MS } = {}) {
  const since = Date.parse(String(missingSince || ''))
  if (!Number.isFinite(since)) {
    return { grace: true, startedAt: new Date(now).toISOString(), waitMin: Math.ceil(graceMs / 60000), justNow: true }
  }
  const left = graceMs - (now - since)
  if (left > 0) return { grace: true, startedAt: new Date(since).toISOString(), waitMin: Math.max(1, Math.ceil(left / 60000)) }
  return { grace: false, waitedMin: Math.max(1, Math.round((now - since) / 60000)) }
}

/**
 * #30 : libellé d'identité d'une veille GitLab — stable par (hôte, chemin).
 * gitlab.com (et tout host vide) garde le libellé historique `repo` ; une
 * instance personnalisée préfixe son hôte : `gitlab.dabou.best/ia/dsh/proj`.
 * Deux projets au MÊME chemin sur deux instances obtiennent donc deux
 * identités de veille distinctes.
 */
export function gitlabWatcherLabel(repo, host, gitlabHosts = []) {
  const path = String(repo || '')
  const h = normalizeGitlabHost(host)
  if (!h || h === DEFAULT_GITLAB_HOST) {
    // Sans autorité explicite, « gitlab:instance/groupe/projet » changerait
    // de cible à la relecture si le groupe public s'appelait « instance ».
    const parts = path.split('/')
    if (parts.length >= 3 && gitlabHosts.includes(parts[0].toLowerCase())) return '//' + DEFAULT_GITLAB_HOST + '/' + path
    return path
  }
  return h + '/' + path
}

// Une autorité HTTPS identifie la connexion et donc le compte. Ne jamais
// remplacer un port non standard par celui d’une autre instance de même nom.
const publicForges = { 'github.com': 'github', 'gitee.com': 'gitee', 'gitlab.com': 'gitlab' }

function webForge(address, gitlabHosts, https) {
  let host = address
  if (https && !gitlabHosts.includes(host)) {
    if (host.endsWith(':443')) host = host.slice(0, -4)
    else if (gitlabHosts.includes(host + ':443')) host += ':443'
  }
  if (Object.hasOwn(publicForges, host)) return { provider: publicForges[host] }
  // Une déclaration explicite prime sur la reconnaissance par suffixe.
  if (gitlabHosts.includes(host)) return { provider: 'gitlab', host }
  if (gitlabHosts.some(h => h.startsWith(host + ':'))) return null
  for (const [domain, provider] of Object.entries(publicForges)) {
    if (host.endsWith('.' + domain)) return { provider }
  }
  return null
}

/**
 * @param {string} input spec utilisateur
 * @param {Function} [say] mécanisme de localisation existant
 * @param {{ gitlabHosts?: string[] }} [options] #30 : hôtes GitLab déclarés dans
 *   la configuration du plugin. Une URL (ou un préfixe `gitlab:`) dont le premier
 *   segment est un hôte déclaré devient une veille GitLab sur CETTE instance ;
 *   sans déclaration, comportement historique inchangé (gitlab.com uniquement).
 */
export function parseRepoSpec(input, say = serverCopy(), options = {}) {
  const raw = String(input || '').trim()
  if (!raw) return { ok: false, error: say('fr.depot_est_obligatoire') }
  let provider = 'github'
  let rest = raw
  let host = ''
  const gitlabHosts = normalizeGitlabHostList((options && options.gitlabHosts) || [])

  const url = raw.match(/^(?:https?|gitlab):\/\/([^/]+)\/(.+)$/i)
  if (url) {
    const urlHost = url[1].toLowerCase()
    rest = url[2]
    const forge = webForge(urlHost, gitlabHosts, /^https:\/\//i.test(raw))
    if (/^gitlab:\/\//i.test(raw) && urlHost !== DEFAULT_GITLAB_HOST && !gitlabHosts.includes(urlHost)) {
      return { ok: false, error: say('fr.hote_non_pris_charge_seuls_github', urlHost) }
    }
    if (!forge || (/^gitlab:\/\//i.test(raw) && forge.provider !== 'gitlab')) {
      return { ok: false, error: gitlabHosts.length > 0
        ? say('fr.hote_non_pris_charge_seuls_github', urlHost)
        : say('fr.utilisez_une_adresse_sur_github_com') }
    }
    provider = forge.provider
    host = forge.host || ''
  } else {
    const prefixed = raw.match(/^(github|gitee|gitlab)\s*[:\uff1a]\s*(.+)$/i)
    if (prefixed) {
      provider = prefixed[1].toLowerCase()
      rest = prefixed[2]
    }
  }

  rest = rest.replace(/\.git$/i, '').replace(/\/+$/, '')
  const parts = rest.split('/').filter(Boolean)
  if (parts.length < 2) return { ok: false, error: say('fr.indiquez_depot_sous_forme_owner_name') }
  // Conserver tous les sous-groupes GitLab dans le chemin du projet.
  let segments = provider === 'gitlab' ? parts : parts.slice(0, 2)
  // #30 : `gitlab:<hôte>/<chemin>` — le premier segment n'est consommé comme hôte
  // que s'il est DÉCLARÉ dans la configuration (sans déclaration, les segments
  // restent un chemin gitlab.com : comportement historique conservé).
  if (!url && provider === 'gitlab' && gitlabHosts.length > 0 && segments.length >= 3) {
    const first = String(segments[0] || '').toLowerCase()
    if (gitlabHosts.includes(first)) {
      host = gitlabHosts[gitlabHosts.indexOf(first)]
      segments = segments.slice(1)
    }
  }
  const repo = segments.join('/')
  for (const seg of segments) {
    if (!/^[A-Za-z0-9_.-]+$/.test(seg)) {
      return { ok: false, error: say('fr.owner_name_accepte_uniquement_les_lettres') }
    }
    if (seg === '.' || seg === '..') {
      return { ok: false, error: say('fr.les_segments_sont_interdits_dans_owner') }
    }
  }
  // Le champ `host` n'apparaît que pour une instance personnalisée : les
  // consommateurs historiques (deepEqual inclus) ne voient aucun changement.
  return { ok: true, provider, repo, ...(host ? { host } : {}), spec: provider === 'github' ? repo : provider + ':' + gitlabWatcherLabel(repo, host, gitlabHosts) }
}

/**
 * #39 : déduire {provider, repo} d'une URL de remote git, ou `null` si l'hôte n'est
 * pas une forge connue. Gère HTTPS (`https://host/o/r.git`), le scp-style SSH
 * (`git@host:o/r.git`) et `ssh://`. Les sous-groupes GitLab sont préservés (même
 * règle que la branche URL de parseRepoSpec) ; GitHub/Gitee gardent les deux premiers
 * segments. Sert à watch_start pour inférer la forge depuis le checkout de travail —
 * un checkout GitLab ne doit plus interroger github.com. Hôte inconnu (GitLab
 * self-hosted, Bitbucket…) → `null` : l'appelant garde son repli, on ne devine pas.
 */
/**
 * #30 : `options.gitlabHosts` — mêmes hôtes déclarés que parseRepoSpec. Un remote
 * vers une instance déclarée résout gitlab + host ; un hôte inconnu renvoie
 * toujours null (on ne devine pas — comportement #39 conservé). Pour un
 * hôte connu mais un port ambigu, renvoyer une erreur explicite.
 */
export function parseGitRemoteUrl(input, options = {}) {
  const raw = String(input || '').trim()
  if (!raw) return null
  let host = ''
  let path = ''
  const https = raw.match(/^https?:\/\/(?:[^@\/]*@)?([^\/]+)\/(.+)$/i)
  const sshUrl = raw.match(/^ssh:\/\/(?:[^@\/]*@)?([^\/]+)\/(.+)$/i)
  const scp = raw.match(/^(?:[^@\s\/]+@)?([^:\s]+):(.+)$/)
  if (https) { host = https[1]; path = https[2] }
  else if (sshUrl) { host = sshUrl[1]; path = sshUrl[2] }
  else if (scp) { host = scp[1]; path = scp[2] }
  else return null
  host = host.toLowerCase()
  const gitlabHosts = normalizeGitlabHostList(options?.gitlabHosts)
  const name = host.split(':', 1)[0]
  const instances = gitlabHosts.filter(h => h === name || h.startsWith(name + ':'))
  const knownPublic = Object.keys(publicForges).some(domain => name === domain || name.endsWith('.' + domain))
  if (!knownPublic && !instances.length) return null
  // Une origine connue mais ambiguë ne doit pas être ignorée au profit
  // d’une autre origine ou du compte GitHub du profil.
  const unresolved = { error: 'Impossible de déterminer l’instance de cette origine Git. Précisez l’adresse HTTPS du projet.' }
  if (!https) {
    // Le port SSH n’est pas le port de l’API. Seule une correspondance
    // unique sur le nom d’hôte et le port SSH standard est implicite.
    if (host !== name && host !== name + ':22') return unresolved
    if (instances.length > 1 || (Object.hasOwn(publicForges, name) && instances.some(h => h !== name))) return unresolved
    host = instances[0] || name
  }
  const forge = webForge(host, gitlabHosts, /^https:\/\//i.test(raw))
  if (!forge) return unresolved
  const { provider } = forge
  path = path.replace(/\.git$/i, '').replace(/^\/+/, '').replace(/\/+$/, '')
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const segments = provider === 'gitlab' ? parts : parts.slice(0, 2)
  for (const seg of segments) {
    if (!/^[A-Za-z0-9_.-]+$/.test(seg) || seg === '.' || seg === '..') return null
  }
  return { ...forge, repo: segments.join('/') }
}

export function markGiteeReopened(items, lastStates = {}) {
  const list = items || []
  for (const item of list) {
    const prev = lastStates[String(item.number)]
    if (!item.state_reason && prev === 'closed' && item.state === 'open') item.state_reason = 'reopened'
  }
  const next = { ...lastStates }
  for (const item of list) next[String(item.number)] = item.state
  const alive = new Set(list.map((item) => String(item.number)))
  for (const key of Object.keys(next)) if (!alive.has(key)) delete next[key]
  return next
}

export function planWakeSettlement(entry, { ok, reason, say = serverCopy(), busy: busyFlag = false, fresh = [], listed = fresh, firstSync = false, baseMs = 60000, now = Date.now() } = {}) {
  const at = new Date(now).toISOString()
  const numbers = (fresh || []).map((item) => item && item.number).filter(Boolean)
  const oldest = (fresh || [])
    .map((item) => Date.parse(String((item && (item.updated_at || item.updatedAt)) || '')))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)[0]
  // Filtrer avant de tronquer pour ne pas rendre un identifiant méconnaissable.
  const diagnostic = ok ? null : wakeDiagnostic(reason)
  const history = pushHistory(entry.history, {
    at,
    numbers,
    ok: Boolean(ok),
    reason: diagnostic?.slice(0, 120) ?? null,
    oldest: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
  })
  const lastWake = ok ? at : 'failed: ' + diagnostic

  if (!ok) {
    const busy = busyFlag === true || /busy|running|idle|^session dédiée occupée(?:\s|$)/iu.test(String(reason || ''))
    return {
      lastWake,
      history,
      lastBatch: numbers,
      lastWakeCount: Number(entry.lastWakeCount) || 0,
      commitEtag: false,
      advanceWatermark: false,
      deferReason: 'busy',
      lastDeferred: busy ? say('fr.session_occupee_nouvelle_tentative_prochain_sondage') : (entry.lastDeferred || null),
      bumpBackoff: !busy,
      baseMs,
      error: busy ? null : say`wake: ${diagnostic}`,
    }
  }

  return {
    lastWake,
    history,
    lastBatch: numbers,
    lastWakeCount: (fresh || []).length,
    commitEtag: (fresh || []).length > 0,
    advanceWatermark: (fresh || []).length > 0,
    silentWakes: silentStreak({
      previousWakeAt: entry.prevWakeAt,
      lastAckedAt: entry.lastAcked && entry.lastAcked.at,
      previousStreak: entry.silentWakes,
    }),
    prevWakeAt: at,
    wakeTimes: [...(entry.wakeTimes || []), now],
    dailyWakes: bumpDailyWakes(entry.dailyWakes, at),
    lastDeferred: null,
    deferReason: null,
    ackedRecovered: Boolean(entry.prevWakeAt && silentStreak({
      previousWakeAt: entry.prevWakeAt,
      lastAckedAt: entry.lastAcked && entry.lastAcked.at,
      previousStreak: entry.silentWakes,
    }) === 0),
    eventKind: firstSync ? 'baseline' : 'wake',
    eventText: firstSync
      ? say('fr.premiere_synchronisation_element', numbers.length, numbers.map((n) => '#' + n).join(' '))
      : say('fr.reveil_pour_element', numbers.length, numbers.map((n) => '#' + n).join(' ')),
    error: null,
  }
}

export function effectiveIntervalMs(entry, baseMs) {
  const floor = (Number(entry && entry.minIntervalSec) || 0) * 1000
  return Math.max(Number(baseMs) || 0, floor)
}

export function validateActiveHours(spec, say = serverCopy()) {
  if (spec === null || spec === undefined || spec === '') return { ok: true, empty: true }
  const text = String(spec).trim()
  const segments = text.split(/[,;]/).map((segment) => segment.trim())
  const formatReason = say('fr.utilisez_separez_plusieurs_plages_par_une', text)
  if (segments.some((segment) => !segment)) return { ok: false, reason: say('fr.renseignez_chaque_plage_horaire', formatReason) }
  for (const segment of segments) {
    const match = segment.match(ACTIVE_HOURS_SEGMENT_RE)
    if (!match) return { ok: false, reason: formatReason }
    const parts = [match[1], match[2], match[3], match[4]].map(Number)
    if (parts[0] > 23 || parts[2] > 23 || parts[1] > 59 || parts[3] > 59) {
      return { ok: false, reason: say('fr.heures_admises_minutes_admises_utilisez_valeur', text) }
    }
  }
  return { ok: true, normalized: segments.join(',') }
}

export function wakeQuality(entry, options = {}) {
  const { now = Date.now() } = options
  const history = Array.isArray(entry && entry.history) ? entry.history : []
  const acked = (entry && entry.acked && typeof entry.acked === 'object') ? entry.acked : {}
  const lastAcked = (entry && entry.lastAcked && Array.isArray(entry.lastAcked.numbers)) ? entry.lastAcked.numbers : []

  const wokenNumbers = new Set()
  const ackedNumbers = new Set()
  const latencies = []

  for (const key of Object.keys(acked)) ackedNumbers.add(String(key))
  for (const n of lastAcked) ackedNumbers.add(String(n))

  let wakeCount = 0
  for (const event of history) {
    if (!event || event.ok !== true) continue
    wakeCount += 1
    for (const n of event.numbers || []) wokenNumbers.add(String(n))
    const at = Date.parse(String(event.at || ''))
    const oldest = Date.parse(String(event.oldest || ''))
    if (Number.isFinite(at) && Number.isFinite(oldest) && at >= oldest) latencies.push(at - oldest)
  }

  let hit = 0
  for (const n of wokenNumbers) if (ackedNumbers.has(n)) hit += 1

  latencies.sort((a, b) => a - b)
  const medianLatencyMs = latencies.length === 0
    ? null
    : latencies[Math.floor(latencies.length / 2)]

  return {
    wakeCount,
    itemsWoken: wokenNumbers.size,
    itemsAcked: hit,
    actionRate: wokenNumbers.size === 0 ? null : Math.round((hit / wokenNumbers.size) * 100) / 100,
    medianLatencyMs,
    silentWakes: Number((entry && entry.silentWakes) || 0),
    verdict: wokenNumbers.size === 0
      ? 'Aucun réveil.'
      : (hit / wokenNumbers.size < 0.7
        ? 'Peu de suites données aux réveils (' + hit + '/' + wokenNumbers.size + '). Revoyez les filtres de la veille.'
        : 'Activité normale (' + hit + '/' + wokenNumbers.size + ' éléments traités).'),
  }
}
