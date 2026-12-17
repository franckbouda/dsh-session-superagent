#!/usr/bin/env node
// Migration locale et explicite. Aucun chargement de DSH, aucun accès aux secrets.
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { isAbsolute, join, dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { migrateState, CURRENT_STATE_SCHEMA } from '../lib/state-migration.js'
import { migrateV1Watermark } from '../lib/rooms/watermark-state.js'
import { gitlabWatcherLabel, isWatcherEnabled } from '../lib/watch.js'
import { normalizeGitlabHost } from '../lib/gitlab.js'

const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const digest = value => value === null ? null : createHash('sha256').update(value).digest('hex')
const backupPattern = /^[a-f0-9]{64}$/
const paused = 'Migration suspendue. Vérifier la forge, le profil et la session avant toute reprise.'
const held = 'Envoi suspendu lors de la migration. Vérifier sa cible et son reçu avant toute nouvelle tentative.'

function checkPath(path, directory = false) {
  let stat
  try { stat = lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (stat.isSymbolicLink() || (!directory && stat.nlink > 1)) throw new Error('Lien de fichiers refusé.')
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error('Chemin de migration invalide.')
  return true
}

function read(path) {
  return checkPath(path) ? readFileSync(path, 'utf8') : null
}

function write(path, data) {
  const temp = path + '.tmp-' + randomBytes(10).toString('hex')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, path)
  } catch (error) {
    if (checkPath(temp)) unlinkSync(temp)
    throw error
  }
  if (process.platform !== 'win32') {
    const dir = openSync(dirname(path), 'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  }
}

function lock(file, execute) {
  const path = file + '.lock'
  const token = [process.pid, Date.now(), randomBytes(10).toString('hex')].join(':')
  let fd
  try { fd = openSync(path, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Verrou du profil déjà présent.')
    throw error
  }
  try {
    writeFileSync(fd, token)
    return execute()
  } finally {
    closeSync(fd)
    if (read(path) === token) unlinkSync(path)
  }
}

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
  return migrateState(value).state
}

function matchesWatcher(id, w, gitlabHosts) {
  const prefix = { issue: '', pr: 'pr:', repository: 'repo:' }[w.kind]
  const instance = normalizeGitlabHost(w.host)
  if (typeof prefix !== 'string' || w.id !== id || !['github', 'gitlab', 'gitee'].includes(w.provider)) return false
  if (w.host && (w.provider !== 'gitlab' || w.host !== instance ||
      (instance !== 'gitlab.com' && !gitlabHosts.includes(instance)))) return false
  if (typeof w.repo !== 'string' || typeof w.sessionId !== 'string' || !w.sessionId.trim()) return false
  const parts = w.repo.split('/')
  if (parts.length < 2 || (w.provider !== 'gitlab' && parts.length !== 2) ||
      parts.some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) return false
  const repo = gitlabWatcherLabel(w.repo, instance)
  const expected = prefix + (w.provider === 'github' ? '' : w.provider + ':') + repo + '#' + w.sessionId
  return expected === id && [w.profile, w.profileName, w.ownerProfile].every(name => !name || name === 'desktop')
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
    return peers.length === 1 && isWatcherEnabled(peers[0]) &&
      assignment?.ticketId === message.ticketId && assignment.sessionId === 'worker-' + ticket.id && !!channel.assignmentId &&
      assignment.id === channel.assignmentId && assignment.status !== 'ended' && ticket.status !== 'ended'
  }
  const w = state.watchers[channel.watcherId]
  if (channel.type !== 'ack' || !isWatcherEnabled(w) || w.kind !== 'issue' || w.repo !== channel.repo ||
      !w.createdAt || w.createdAt !== channel.watcherCreatedAt || !/^[1-9]\d*$/.test(channel.number) ||
      (channel.provider !== undefined && channel.provider !== w.provider) ||
      (channel.sessionId !== undefined && channel.sessionId !== w.sessionId)) return false
  const host = w.host === 'gitlab.com' ? '' : w.host || ''
  const ticket = 'ticket:' + w.provider + (host ? '@' + host : '') + ':' + w.repo + '#' + channel.number
  if ((channel.host || '') !== host || message.ticketId !== ticket) return false
  Object.assign(channel, { provider: w.provider, sessionId: w.sessionId, host })
  return true
}

function convert(raw, web, gitlabHosts) {
  const state = parseState(raw)
  const counters = { watchers: 0, suspended: 0, threads: 0, held: 0, preserved: 0 }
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
    w.provider = String(w.provider || 'github').toLowerCase()
    const ambiguous = w.provider === 'gitlab' && uncertain.has(w.repo) && w.kind !== 'repository'
    if (ambiguous || !matchesWatcher(id, w, gitlabHosts) || web?.watchers?.[id]) {
      if (isWatcherEnabled(w)) counters.suspended++
      w.enabled = false
      w.lastError = paused
      w.migrationReason = paused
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
  const serialize = () => JSON.stringify(state, null, 2) + '\n'
  if (serialize() !== raw) state.modularVersion = (state.modularVersion || 0) + 1
  return { text: serialize(), counters }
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
    const pending = JSON.parse(read(pointer) ?? 'null')
    if (pending && (!backupPattern.test(pending.id) || typeof pending.restore !== 'boolean')) throw new Error('Reprise de migration invalide.')
    const checkpoint = restore || pending?.id
    const restoring = Boolean(restore || pending?.restore)
    if (pending && restore && restore !== pending.id) throw new Error('Une autre migration attend la reprise.')
    let before = current
    let hosts = gitlabHosts
    if (checkpoint) {
      const file = read(archive(checkpoint))
      if (digest(file) !== checkpoint) throw new Error('Sauvegarde introuvable ou altérée.')
      const snapshot = JSON.parse(file)
      if (snapshot.web !== null && digest(current[2]) !== snapshot.web) throw new Error('État Web modifié depuis la migration.')
      before = [...snapshot.before, snapshot.web === null ? null : current[2]]
      hosts = snapshot.hosts
    }
    if (!before[0]) throw new Error('État Desktop introuvable.')
    if (before[2] === null && read(web + '.bak') !== null) throw new Error('État Web incomplet à examiner.')
    const existing = before[2] === null ? null : parseState(before[2], 'web')
    const plan = convert(before[0], existing, hosts)
    const after = [plan.text, plan.text === before[0] ? before[1] : plan.text,
      before[2] ?? JSON.stringify({ schemaVersion: CURRENT_STATE_SCHEMA, watchers: {} })]
    // L’archive Desktop ne doit jamais dupliquer les conversations du Web.
    const snapshot = JSON.stringify({ version: 1, before: before.slice(0, 2), web: digest(before[2]), hosts, hashes: after.map(digest) })
    const backupId = digest(snapshot)
    if (checkpoint && backupId !== checkpoint) throw new Error('Version de migration incompatible avec cette sauvegarde.')
    if (checkpoint && current.some((data, i) => data !== after[i] && !(pending && data === before[i]))) {
      throw new Error('État modifié depuis la migration. Restauration automatique refusée.')
    }
    const next = restoring ? before : after
    const changed = current.some((value, i) => next[i] !== value)
    const report = { ...plan.counters, changed, applied: Boolean(changed && apply), backupId: changed ? backupId : null,
      operation: restoring ? 'restauration' : 'migration', web: existing ? 'conservé' : 'vierge' }
    if (!apply) return report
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
