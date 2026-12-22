#!/usr/bin/env node
// Migration locale et explicite. Aucun chargement de DSH, aucun accès aux secrets.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { checkPath, read, write, lock } from '../lib/profile-files.js'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { migrateState, CURRENT_STATE_SCHEMA } from '../lib/state-migration.js'
import { migrateV1Watermark } from '../lib/rooms/watermark-state.js'
import { gitlabWatcherLabel, isWatcherEnabled, migrationKeys, migrationPause, MIGRATION_PAUSE as paused } from '../lib/watch.js'
import { DEFAULT_GITLAB_HOST, normalizeGitlabHost } from '../lib/gitlab.js'

const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const digest = value => value === null ? null : createHash('sha256').update(value).digest('hex')
const backupPattern = /^[a-f0-9]{64}$/
const held = 'Envoi suspendu lors de la migration. Vérifier sa cible et son reçu avant toute nouvelle tentative.'

function parseState(raw, owner = 'desktop') {
  const value = JSON.parse(raw)
  if (!record(value) || !record(value.watchers) || !Object.values(value.watchers).every(record)) {
    throw new Error('Structure des veilles invalide.')
  }
  if (value.modularVersion !== undefined && (!Number.isSafeInteger(value.modularVersion) || value.modularVersion < 0)) {
    throw new Error('Révision de l’état invalide.')
  }
  if (value.profileMigration && (value.profileMigration.version !== 1 || value.profileMigration.owner !== owner)) {
    throw new Error('État attribué à un autre profil ou version de migration incompatible.')
  }
  const reserved = value.profileMigration?.reserved
  if (reserved !== undefined && (!Array.isArray(reserved) ||
      !reserved.every(key => typeof key === 'string' && backupPattern.test(key)))) {
    throw new Error('Références de migration invalides.')
  }
  return migrateState(value).state
}

function matchesWatcher(id, w, gitlabHosts, owner = 'desktop') {
  const prefix = { issue: '', pr: 'pr:', repository: 'repo:' }[w.kind]
  const instance = normalizeGitlabHost(w.host)
  if (typeof prefix !== 'string' || w.id !== id || !['github', 'gitlab', 'gitee'].includes(w.provider)) return false
  if (w.host && (w.provider !== 'gitlab' || w.host !== instance ||
      (owner === 'desktop' && instance !== DEFAULT_GITLAB_HOST && !gitlabHosts.includes(instance)))) return false
  if (typeof w.repo !== 'string' || typeof w.sessionId !== 'string' || !w.sessionId.trim()) return false
  const journal = w.repositoryJournal?.state
  if (identifiers(w).some(value => !projectNumber(value)) ||
      (w.projectId != null && journal?.projectId != null && String(w.projectId) !== String(journal.projectId))) return false
  if (journal && ((journal.provider !== undefined && journal.provider !== w.provider) ||
      (journal.repo !== undefined && journal.repo !== w.repo) ||
      (journal.host !== undefined && journal.host !== (instance || w.provider + '.com')))) return false
  if ([w.profile, w.profileName, w.ownerProfile].some(name => name && name !== owner)) return false
  const parts = w.repo.split('/')
  if (parts.length < 2 || (w.provider !== 'gitlab' && parts.length !== 2) ||
      parts.some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) return false
  const key = label => prefix + (w.provider === 'github' ? '' : w.provider + ':') + label + '#' + w.sessionId
  return id === key(gitlabWatcherLabel(w.repo, instance)) ||
    (w.provider === 'gitlab' && id === key('//' + (instance || DEFAULT_GITLAB_HOST) + '/' + w.repo))
}

function identifiers(w) {
  return [w.projectId, w.repositoryJournal?.state?.projectId].filter(value => value != null)
}

function projectNumber(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : null
}

// Le nom court d'un groupe de GitLab.com peut aussi être le nom d'une autre
// instance. Comparer les cibles portées par les deux veilles, puis les alias.
function duplicates(desktop, web, hosts) {
  const seen = new Map()
  const conflicts = new Set()
  const activeWeb = new Map()
  const webConflicts = new Set()
  for (const [owner, watchers] of [['web', web || {}], ['desktop', desktop]]) {
    for (const [id, w] of Object.entries(watchers)) {
      w.provider = String(w.provider || 'github').toLowerCase()
      const aliases = migrationKeys(w)
      // Une entrée Web illisible ne permet pas de lever une collision de clé.
      if (owner === 'web' && Object.hasOwn(desktop, id) && !matchesWatcher(id, w, hosts, owner)) conflicts.add(id)
      for (const alias of aliases) {
        const previous = seen.get(alias)
        if (previous && owner === 'desktop') {
          conflicts.add(id)
          if (previous.owner === 'desktop') conflicts.add(previous.id)
        }
        seen.set(alias, { owner, id })
        if (owner !== 'web' || !isWatcherEnabled(w)) continue
        if (activeWeb.has(alias)) {
          webConflicts.add(id)
          webConflicts.add(activeWeb.get(alias))
        }
        activeWeb.set(alias, id)
      }
    }
  }
  return { conflicts, webDuplicates: webConflicts.size }
}

function summary(raw) {
  const state = JSON.parse(raw)
  const watchers = Object.values(state.watchers)
  const count = value => record(value) ? Object.keys(value).length : 0
  const messages = Array.isArray(state.outbox) ? state.outbox : state.outbox?.outbox
  return {
    schemaVersion: Number(state.schemaVersion ?? 0), modularVersion: Number(state.modularVersion ?? 0),
    watchers: watchers.length, enabled: watchers.filter(isWatcherEnabled).length,
    tickets: count(state.tickets), assignments: count(state.assignments),
    subscriptions: count(state.subscriptions?.subscriptions ?? state.subscriptions),
    outbox: Array.isArray(messages) ? messages.length : 0, drafts: count(state.drafts),
  }
}

function sameProjectNumber(w, channel) {
  const [id] = identifiers(w)
  if (channel.projectId == null && id === undefined) return true
  const expected = projectNumber(id)
  return expected !== null && expected === projectNumber(channel.projectId)
}

function qualifyMessage(state, message, blockedTickets) {
  if (message.status === 'sending' || blockedTickets.has(message.ticketId)) return false
  const channel = message.channel
  if (!record(channel)) return false
  if (channel.type === 'worker') {
    const ticket = state.tickets?.[message.ticketId]
    const assignment = state.assignments?.[ticket?.assignmentId]
    if (!ticket || ticket.id !== message.ticketId || ticket.id !== 'ticket:' + ticket.threadKey) return false
    const peers = Object.values(state.watchers).filter(w => {
      if (w.executionMode !== 'worker' || w.kind === 'repository') return false
      const instance = w.host && w.host !== 'gitlab.com' ? '@' + w.host : ''
      const prefix = w.provider + instance + (w.kind === 'pr' ? '/mr' : '') + ':' + w.repo + '#'
      return ticket.threadKey.startsWith(prefix) && /^[1-9]\d*$/.test(ticket.threadKey.slice(prefix.length))
    })
    const [w] = peers
    // Les premières affectations ne précisaient pas le couple dépôt et
    // numéro. Une réaffectation manuelle place la clé du fil dans les deux.
    if (channel.repo !== undefined || channel.number !== undefined) {
      const explicit = channel.repo === w?.repo && projectNumber(channel.number) === ticket.threadKey.split('#').at(-1)
      const reassigned = channel.repo === ticket.threadKey && channel.number === ticket.threadKey
      if (!explicit && !reassigned) return false
    }
    const active = row => ['assigned', 'waiting', 'active'].includes(row?.status)
    return peers.length === 1 && isWatcherEnabled(w) && w.observe !== true &&
      active(ticket) && active(assignment) && assignment.ticketId === message.ticketId &&
      assignment.sessionId === 'worker-' + ticket.id && !!channel.assignmentId &&
      ticket.assignmentId === assignment.id && assignment.id === channel.assignmentId &&
      (assignment.originSessionId === undefined || assignment.originSessionId === w.sessionId) &&
      (channel.projectId === undefined || sameProjectNumber(w, channel)) &&
      (channel.provider === undefined || channel.provider === w.provider) &&
      (channel.sessionId === undefined || channel.sessionId === w.sessionId) &&
      (channel.host === undefined || channel.host === (w.host === DEFAULT_GITLAB_HOST ? '' : w.host || ''))
  }
  const w = state.watchers[channel.watcherId]
  if (channel.type !== 'ack' || !isWatcherEnabled(w) || w.observe === true || !sameProjectNumber(w, channel) ||
      w.kind !== 'issue' || w.repo !== channel.repo ||
      typeof w.createdAt !== 'string' || !Number.isFinite(Date.parse(w.createdAt)) || w.createdAt !== channel.watcherCreatedAt ||
      !projectNumber(channel.number) ||
      (channel.provider !== undefined && channel.provider !== w.provider) ||
      (channel.sessionId !== undefined && channel.sessionId !== w.sessionId)) return false
  const host = w.host === 'gitlab.com' ? '' : w.host || ''
  const ticket = 'ticket:' + w.provider + (host ? '@' + host : '') + ':' + w.repo + '#' + channel.number
  if ((channel.host || '') !== host || message.ticketId !== ticket) return false
  Object.assign(channel, { provider: w.provider, sessionId: w.sessionId, host })
  return true
}

// Le serveur peut récupérer un ancien secours Desktop sans le marqueur de
// suspension, même si le fichier principal a déjà été migré. Conserver les
// autres révisions de secours qui ne permettent pas cette réactivation.
function unsafeDesktopBackup(raw, protectedKeys) {
  if (!raw || !protectedKeys.size) return false
  let state
  try {
    state = migrateState(JSON.parse(raw)).state
  } catch {
    // Le serveur ne peut pas charger cette copie. Laisser ses octets intacts.
    return false
  }
  return Object.values(state.watchers || {}).some(w => record(w) && !migrationPause(state, w) &&
    migrationKeys(w).some(key => protectedKeys.has(key)))
}

function convert(raw, web, gitlabHosts, backup, rewritePlanned) {
  const state = parseState(raw)
  const { conflicts, webDuplicates } = duplicates(state.watchers, web?.watchers, gitlabHosts)
  // Le serveur peut relire le secours si le fichier principal est illisible.
  // Une ancienne veille active y représente encore un risque de doublon.
  const reservations = new Set(state.profileMigration?.reserved || [])
  const reserved = new Set()
  const activeBackup = new Set()
  const protectedKeys = new Set()
  for (const source of [web, backup]) {
    for (const w of Object.values(source?.watchers || {})) {
      if (source === backup && !isWatcherEnabled(w)) continue
      const keys = migrationKeys(w)
      for (const key of keys) protectedKeys.add(key)
      if (source === backup) for (const key of keys) activeBackup.add(key)
      if (keys.some(key => reservations.has(key))) for (const key of keys) reserved.add(key)
    }
  }
  let backupConflicts = 0
  for (const [id, w] of Object.entries(state.watchers)) {
    if (migrationKeys(w).some(key => activeBackup.has(key))) {
      conflicts.add(id)
      backupConflicts++
    }
  }
  const counters = { watchers: 0, suspended: 0, threads: 0, held: 0, preserved: 0, duplicates: conflicts.size,
    webDuplicates, backupConflicts, reservedKeys: reserved.size }
  const subscriptions = state.subscriptions?.subscriptions ?? state.subscriptions ?? {}
  const messages = Array.isArray(state.outbox) ? state.outbox : state.outbox?.outbox ?? []
  if (!record(subscriptions) || !Array.isArray(messages)) throw new Error('État des fils ou des envois invalide.')
  const uncertain = new Set()
  const blockedTickets = new Set()
  const legacyThreads = new Set([...Object.keys(subscriptions),
    ...Object.values(state.tickets || {}).map(row => row.threadKey),
    ...messages.map(row => String(row.ticketId || '').replace(/^ticket:/, ''))])
  for (const key of legacyThreads) {
    const match = /^gitlab(?:\/mr)?:([^#]+)#(.+)$/.exec(key)
    if (!match) continue
    const peers = Object.values(state.watchers).filter(w => String(w.provider).toLowerCase() === 'gitlab' && w.repo === match[1])
    // Un ancien fil sans hôte ne prouve pas qu'il s'agissait de GitLab.com.
    if (peers.length && peers.every(w => !w.host || w.host === 'gitlab.com')) continue
    uncertain.add(match[1])
    blockedTickets.add('ticket:' + key)
    const row = subscriptions[key]
    if (row?.active) {
      row.active = false
      row.migrationReason = paused
      counters.threads++
    }
  }
  for (const [id, source] of Object.entries(state.watchers)) {
    const w = migrateV1Watermark(source)
    const ambiguous = w.provider === 'gitlab' && uncertain.has(w.repo) && w.kind !== 'repository'
    if (ambiguous || !matchesWatcher(id, w, gitlabHosts) || conflicts.has(id)) {
      if (isWatcherEnabled(w)) counters.suspended++
      w.enabled = false
      w.lastError = paused
      w.migrationReason = paused
      for (const key of migrationKeys(w)) protectedKeys.add(key)
    } else if (state.profileMigration?.version === 1 && state.profileMigration.owner === 'desktop' &&
        w.migrationReason === paused) {
      // La nouvelle passe a revalidé la cible et les deux profils. Seule
      // une reprise demandée séparément peut remettre la veille en marche.
      if (isWatcherEnabled(w)) counters.suspended++
      w.enabled = false
      delete w.migrationReason
      if (w.lastError === paused) delete w.lastError
    }
    state.watchers[id] = w
    counters.watchers++
  }
  for (const message of messages) {
    if (['gone', 'sent'].includes(message.status)) { counters.preserved++; continue }
    if (!['sending', 'pending', 'failed'].includes(message.status)) throw new Error('Statut de message inconnu.')
    if (qualifyMessage(state, message, blockedTickets)) continue
    Object.assign(message, { status: 'gone', lastError: held, ownerId: null, leaseUntil: null })
    counters.held++
  }
  state.profileMigration = { version: 1, owner: 'desktop' }
  if (reserved.size) state.profileMigration.reserved = [...reserved].sort()
  // L’hôte et le convertisseur n’utilisent pas la même indentation. Comparer
  // au JSON d’origine, avant les migrations de schéma et de curseurs.
  if (!rewritePlanned && isDeepStrictEqual(state, JSON.parse(raw))) {
    return { text: raw, counters, protectedKeys }
  }
  if (state.modularVersion === Number.MAX_SAFE_INTEGER) throw new Error('Révision maximale de l’état atteinte.')
  state.modularVersion = (state.modularVersion || 0) + 1
  return { text: JSON.stringify(state, null, 2) + '\n', counters, protectedKeys }
}

export function migrateProfiles({ home, gitlabHosts = [], apply = false, restore = '' } = {}) {
  if (!home || !isAbsolute(home)) throw new Error('Préciser le répertoire DSH avec --home et un chemin absolu.')
  if (restore && !backupPattern.test(restore)) throw new Error('Identifiant de sauvegarde invalide.')
  if (!Array.isArray(gitlabHosts) || gitlabHosts.some(host => !host || normalizeGitlabHost(host) !== host)) {
    throw new Error('Préciser chaque hôte GitLab sous sa forme normalisée, sans URL ni chemin.')
  }
  const base = resolve(home)
  const dir = join(base, 'state', 'session-superagent')
  const webDir = join(dir, 'profiles', 'web')
  for (const path of [base, join(base, 'state'), dir]) {
    if (!checkPath(path, true)) throw new Error('État historique introuvable.')
  }
  for (const path of [join(dir, 'profiles'), webDir]) checkPath(path, true)
  const desktop = join(dir, 'watchers.json')
  const web = join(webDir, 'watchers.json')
  const pointer = join(dir, '.migration-en-cours')
  const targets = [desktop, desktop + '.bak', web]
  const archive = id => join(dir, 'migration-' + id + '.json')
  const execute = () => {
    const current = targets.map(read)
    const webBackup = read(web + '.bak')
    const marker = read(pointer)
    const pending = marker === null ? null : JSON.parse(marker)
    if (marker !== null && (!record(pending) || typeof pending.id !== 'string' ||
      !backupPattern.test(pending.id) || typeof pending.restore !== 'boolean')) throw new Error('Reprise de migration invalide.')
    const checkpoint = restore || pending?.id
    const restoring = Boolean(restore || pending?.restore)
    if (pending && restore && restore !== pending.id) throw new Error('Une autre migration attend la reprise.')
    let before = current
    let hosts = gitlabHosts
    let rewritePlanned = false
    if (checkpoint) {
      const file = read(archive(checkpoint))
      if (digest(file) !== checkpoint) throw new Error('Sauvegarde introuvable ou altérée.')
      const snapshot = JSON.parse(file)
      const hash = value => typeof value === 'string' && backupPattern.test(value)
      if (snapshot?.version !== 1 || !Array.isArray(snapshot.before) || snapshot.before.length !== 2 ||
          typeof snapshot.before[0] !== 'string' || (snapshot.before[1] !== null && typeof snapshot.before[1] !== 'string') ||
          !Array.isArray(snapshot.hosts) || snapshot.hosts.some(host => !host || normalizeGitlabHost(host) !== host) ||
          !Array.isArray(snapshot.hashes) || snapshot.hashes.length !== 3 ||
          !snapshot.hashes.every((value, i) => (i === 1 && value === null) || hash(value)) ||
          (snapshot.web !== null && (!hash(snapshot.web) || snapshot.web !== snapshot.hashes[2]))) {
        throw new Error('Format de sauvegarde incompatible.')
      }
      if (snapshot.web !== null && digest(current[2]) !== snapshot.web) throw new Error('État Web modifié depuis la migration.')
      if (snapshot.webBackup !== undefined && snapshot.webBackup !== digest(webBackup)) {
        throw new Error('Secours Web modifié depuis la migration.')
      }
      before = [...snapshot.before, snapshot.web === null ? null : current[2]]
      hosts = snapshot.hosts
      // Une conversion interrompue en 1.0.85 pouvait réécrire le seul format.
      // Reproduire sa sortie, toujours soumise au contrôle intégral de l’archive.
      rewritePlanned = digest(before[0]) !== snapshot.hashes[0]
      // Les empreintes de sortie de l'archive font foi pour la restauration,
      // même si une version plus récente du convertisseur produirait d'autres octets.
      if (current.some((data, i) => digest(data) !== snapshot.hashes[i] && !(pending && data === before[i]))) {
        throw new Error('État modifié depuis la migration. Restauration automatique refusée.')
      }
    }
    if (!before[0]) throw new Error('État Desktop introuvable.')
    if (before[2] === null && webBackup !== null) throw new Error('État Web incomplet à examiner.')
    const existing = before[2] === null ? null : parseState(before[2], 'web')
    let next = before
    let snapshot
    let backupId = checkpoint
    let counters = { watchers: summary(before[0]).watchers, suspended: 0, threads: 0, held: 0, preserved: 0, duplicates: 0, webDuplicates: 0, backupConflicts: 0, reservedKeys: 0 }
    if (!restoring) {
      const backup = webBackup === null ? null : parseState(webBackup, 'web')
      const plan = convert(before[0], existing, hosts, backup, rewritePlanned)
      counters = plan.counters
      const refreshBackup = plan.text !== before[0] ||
        (before[1] !== plan.text && unsafeDesktopBackup(before[1], plan.protectedKeys))
      next = [plan.text, refreshBackup ? plan.text : before[1],
        before[2] ?? JSON.stringify({ schemaVersion: CURRENT_STATE_SCHEMA, watchers: {} })]
      // L’archive Desktop ne doit jamais dupliquer les conversations du Web.
      snapshot = JSON.stringify({ version: 1, before: before.slice(0, 2), web: digest(before[2]),
        webBackup: digest(webBackup), hosts, hashes: next.map(digest) })
      backupId = digest(snapshot)
      if (checkpoint && backupId !== checkpoint) throw new Error('Conversion interrompue incompatible. Restaurer la sauvegarde avant de recommencer.')
    }
    const changed = current.some((value, i) => next[i] !== value)
    const report = { ...counters, before: summary(current[0]), after: summary(next[0]),
      changed, applied: Boolean(changed && apply), backupId: changed ? backupId : null,
      operation: restoring ? 'restauration' : 'migration', web: existing ? 'conservé' : 'vierge' }
    if (!apply) return report
    if (counters.webDuplicates) throw new Error('Veilles actives en double dans Web. Vérifier les cibles de ce profil.')
    if (changed) {
      if (!checkpoint) write(archive(backupId), snapshot)
      if (!pending || pending.restore !== restoring) write(pointer, JSON.stringify({ id: backupId, restore: restoring }))
      for (const i of [2, 1, 0]) {
        if (next[i] === current[i]) continue
        if (read(targets[i]) !== current[i]) throw new Error('État modifié pendant la migration.')
        if (next[i] === null) unlinkSync(targets[i])
        else write(targets[i], next[i])
      }
    }
    if (pending || changed) unlinkSync(pointer)
    return report
  }
  if (!apply) return execute()
  return lock(desktop, () => {
    mkdirSync(webDir, { recursive: true, mode: 0o700 })
    return lock(web, execute)
  })
}

export { checkPath, read, write, lock }

// pnpm expose le paquet par un lien. Sans import.meta.main, comparer les chemins réels.
const isMain = import.meta.main ?? (process.argv[1] && existsSync(process.argv[1])
  && realpathSync(process.argv[1]) === import.meta.filename)
if (isMain) {
  try {
    const { values } = parseArgs({ options: {
      home: { type: 'string' }, apply: { type: 'boolean' }, restore: { type: 'string' },
      'gitlab-host': { type: 'string', multiple: true },
    } })
    const report = migrateProfiles({ ...values, gitlabHosts: values['gitlab-host'] || [] })
    console.log(JSON.stringify(report, null, 2))
  } catch {
    console.error('Migration interrompue. Vérifier les chemins, les verrous, le format et les sauvegardes. Aucun détail privé affiché.')
    process.exitCode = 1
  }
}
