// Le profil propriétaire publie uniquement un état de santé. Le lecteur ne
// charge jamais les veilles, les secrets ou les reçus de l’autre profil.
import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { lstatSync } from 'node:fs'
import { checkPath, read, write, lock } from './profile-files.js'
import { CURRENT_STATE_SCHEMA } from './state-migration.js'
import { normalizeGitlabHost } from './gitlab.js'
import { gitlabWatcherLabel, isWatcherEnabled } from './watch.js'
import { hasSecret } from './redact.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)
const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9_.:@-]{1,200}$/.test(id)
const opposite = owner => owner === 'desktop' ? 'web' : owner === 'web' ? 'desktop' : null
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null
const labels = { paused: 'En pause', error: 'En erreur', partial: 'Collecte partielle',
  complete: 'Dernière collecte complète', checked: 'Vérifiée', waiting: 'En attente du premier relevé' }
const kinds = { repository: 'Dépôt entier', issue: 'Tickets', pr: 'Contributions' }
const MAX_SHARES = 200
const refuse = () => { throw new Error('Partage refusé. Vérifiez le profil, la session, la veille et sa génération.') }

function files(home, owner) {
  if (!home || !isAbsolute(home) || !opposite(owner)) return refuse()
  const parts = [resolve(home), 'state', 'session-superagent']
  if (owner === 'web') parts.push('profiles', 'web')
  let dir = ''
  for (const part of parts) {
    dir = join(dir, part)
    if (!checkPath(dir, true)) return refuse()
  }
  return { state: join(dir, 'watchers.json'), registry: join(dir, 'partages-lecture.json') }
}

function revision(file) {
  if (!checkPath(file)) return refuse()
  const s = lstatSync(file, { bigint: true })
  return digest([s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].map(String))
}

function readRegistry(file, owner) {
  if (!checkPath(file)) return null
  const info = lstatSync(file)
  if (info.size > 512 * 1024 || (process.platform !== 'win32' && (info.mode & 0o077))) return refuse()
  const data = JSON.parse(read(file))
  if (data?.version !== 1 || data.owner !== owner || !validKey(data.revision) ||
    (data.epoch !== undefined && !validKey(data.epoch)) ||
    !Array.isArray(data.grants) || data.grants.length > MAX_SHARES ||
    !data.grants.every(g => validKey(g?.id) && validKey(g.reader) && validKey(g.source))) return refuse()
  return data
}

function validTarget({ provider, host, repo, kind }) {
  if (!Object.hasOwn(kinds, kind) || typeof repo !== 'string' || repo.length > 512 || hasSecret(repo) ||
    typeof host !== 'string' || !host || host.length > 260 || hasSecret(host)) return false
  const parts = repo.split('/')
  if (parts.length < 2 || parts.some(p => !/^[a-zA-Z0-9_.-]+$/.test(p) || p === '.' || p === '..')) return false
  return provider === 'gitlab' ? normalizeGitlabHost(host) === host
    : provider === 'github' && host === 'github.com' && parts.length === 2
}

function validAccount(account, { provider, host }) {
  // Les anciennes veilles peuvent ne pas avoir de compte ou omettre sa
  // forge et son hôte. La première association change l’empreinte de la source.
  if (account == null) return true
  if ((account.provider !== undefined && account.provider !== provider) ||
    (account.host !== undefined && account.host !== host)) return false
  if (account.status === 'anonymous') return provider === 'gitlab' && account.id == null
  if (account.status !== 'verified') return false
  return Number.isSafeInteger(account.id) ? account.id > 0
    : typeof account.id === 'string' && /^[1-9]\d{0,19}$/.test(account.id)
}

function source(owner, key, w) {
  // Une divergence laisse en place le compte attendu. Le seul numéro
  // enregistré ne suffit donc pas à maintenir un droit de lecture.
  if (!w || w.needsReauth || w.id !== key || !validSession(w.sessionId) || !instant(w.createdAt) ||
    [w.profile, w.profileName, w.ownerProfile].some(n => n && n !== owner)) return
  const { repo, provider = 'github', kind = 'issue' } = w
  const host = w.host || (provider === 'gitlab' ? 'gitlab.com' : 'github.com')
  const target = { provider, host, repo, kind }
  if (!validTarget(target) || !validAccount(w.forgeAccount, target)) return
  const prefix = kind === 'repository' ? 'repo:' : kind === 'pr' ? 'pr:' : ''
  const names = provider === 'github' ? [repo] : ['gitlab:' + gitlabWatcherLabel(repo, host), 'gitlab://' + host + '/' + repo]
  if (!names.some(n => key === prefix + n + '#' + w.sessionId)) return
  const journal = w.repositoryJournal
  const identity = journal?.state
  const projectId = String(w.projectId ?? identity?.projectId ?? '')
  if (!/^[1-9]\d{0,19}$/.test(projectId) || (identity?.projectId != null &&
    (String(identity.projectId) !== projectId || identity.provider !== provider ||
      identity.host !== host || identity.repo !== repo))) return
  const account = w.forgeAccount
  const hash = digest([owner, key, w.createdAt, w.sessionId, w.ownerSessionId, target, projectId, account?.status, account?.id])
  const lastPoll = instant(w.lastPoll)
  const status = !isWatcherEnabled(w) ? 'paused' : w.lastError ? 'error' : !lastPoll ? 'waiting'
    : kind === 'repository' ? (journal?.complete ? 'complete' : 'partial') : 'checked'
  return { hash, view: { ...target, status, lastPoll, lastCompleteAt: instant(journal?.lastCompleteAt) } }
}

function sources(owner, state) {
  if (state?.schemaVersion !== CURRENT_STATE_SCHEMA || !state.watchers ||
    (state.profileMigration && (state.profileMigration.owner !== owner || state.profileMigration.version !== 1))) return refuse()
  const byKey = new Map()
  for (const [key, w] of Object.entries(state.watchers)) {
    if (Object.hasOwn(state.deleted || {}, key)) continue
    const item = source(owner, key, w)
    if (item) byKey.set(item.hash, item.view)
  }
  return byKey
}

// Les deux voies d'écriture possèdent déjà le verrou de watchers.json.
// Tout changement de génération, de compte ou de projet annule l’autorisation.
function publish(paths, owner, registry, grants, state) {
  const valid = sources(owner, state)
  const active = grants.filter(g => valid.has(g.source)).map(({ id, reader, source }) =>
    ({ id, reader, source, view: valid.get(source) }))
  if (active.length > MAX_SHARES) return refuse()
  // Après un retrait, l’ancien aperçu ne doit pas permettre de rétablir
  // une autorisation, même si le compte initial revient à l’identique.
  const kept = new Set(active.map(g => g.id))
  const revoked = registry?.grants.some(g => !kept.has(g.id))
  const epoch = revoked ? randomBytes(32).toString('hex') : registry?.epoch
  const data = { version: 1, owner, revision: revision(paths.state), epoch, grants: active }
  write(paths.registry, JSON.stringify(data))
}

function grantFor(state, owner, watcher, session, viewer) {
  if (!validSession(viewer) || !validSession(session) || !Object.hasOwn(state?.watchers || {}, watcher)) return refuse()
  const w = state.watchers[watcher]
  const entry = source(owner, watcher, w)
  if (!entry || w.sessionId !== session || !sources(owner, state).has(entry.hash)) return refuse()
  const reader = digest([opposite(owner), viewer])
  const id = digest([owner, entry.hash, reader])
  return { id, reader, source: entry.hash, view: entry.view }
}

// Appelé uniquement par la commande locale, jamais par un outil ou une route HTTP.
export function configureShare({ home, owner, watcher, session, viewer, revoke, confirm }) {
  const paths = files(home, owner)
  const run = () => {
    const registry = readRegistry(paths.registry, owner)
    const grants = registry?.grants || []
    const state = JSON.parse(read(paths.state))
    let id, next, view
    if (revoke !== undefined) {
      if (!validKey(revoke) || watcher || session || viewer || !grants.some(g => g.id === revoke)) return refuse()
      id = revoke
      next = grants.filter(g => g.id !== id)
    } else {
      const grant = grantFor(state, owner, watcher, session, viewer)
      id = grant.id
      view = grant.view
      next = [...grants.filter(g => g.id !== id), grant]
    }
    const confirmation = digest([revoke ? 'revoke' : 'grant', id, registry?.epoch])
    if (confirm !== undefined) {
      if (confirm !== confirmation) return refuse()
      publish(paths, owner, registry, next, state)
    }
    return { operation: revoke ? 'révocation' : 'lecture seule', profil: owner, lecteur: opposite(owner),
      partage: id, confirmation, applique: confirm !== undefined, ...(view ? { aperçu: view } : {}) }
  }
  return confirm === undefined ? run() : lock(paths.state, run)
}

export function shareProfiles(profile) {
  const readerProfile = opposite(profile?.name)
  if (readerProfile && typeof profile.home === 'string' && isAbsolute(profile.home)) {
    return { ownerProfile: profile.name, readerProfile }
  }
}

export function validShareSession(id) {
  return validSession(id) && id !== '.' && id !== '..' && !/^worker-/i.test(id) && !hasSecret(id)
}

// Le panneau ne connaît ni le registre ni les autres destinataires. L’octroi
// et le retrait ciblent tous deux la même paire veille/lecteur. Recalculer
// l’opération sous le verrou du propriétaire avant de confirmer l’aperçu.
export function panelShare(profile, request) {
  const owner = profile.name
  const paths = files(profile.home, owner)
  const apply = request.action === 'share-apply'
  const run = () => {
    const state = JSON.parse(read(paths.state))
    const { id, sessionId, createdAt, viewer } = request
    if (state?.watchers?.[id]?.createdAt !== createdAt) return refuse()
    const grant = grantFor(state, owner, id, sessionId, viewer)
    const registry = readRegistry(paths.registry, owner)
    const grants = registry?.grants || []
    const current = grants.find(g => g.id === grant.id)
    if (current && (current.source !== grant.source || current.reader !== grant.reader)) return refuse()
    if (!current && grants.length >= MAX_SHARES) return refuse()
    const operation = current ? 'revoke' : 'grant'
    const confirmation = digest(['panel', operation, grant.id, registry?.epoch])
    if (apply) {
      if (request.confirm !== true || request.operation !== operation || request.confirmation !== confirmation) return refuse()
      const next = current ? grants.filter(g => g.id !== grant.id) : [...grants, grant]
      publish(paths, owner, registry, next, state)
    }
    return { ok: true, operation, ...shareProfiles(profile), applied: apply, ...(apply ? {} : { confirmation }) }
  }
  return apply ? lock(paths.state, run) : run()
}

export function refreshSharedWatches(profile, state) {
  if (!opposite(profile?.name)) return
  try {
    const paths = files(profile.home, profile.name)
    const registry = readRegistry(paths.registry, profile.name)
    if (registry?.grants.length) publish(paths, profile.name, registry, registry.grants, state)
  } catch {
    // Une panne de la vue ne doit jamais annuler l’enregistrement du sondage.
    // La révision précédente ne correspond plus au fichier du propriétaire.
  }
}

export function sharedWatches(profile, sessionId) {
  const owner = opposite(profile?.name)
  if (!owner || !validSession(sessionId)) return []
  try {
    const paths = files(profile.home, owner)
    const registry = readRegistry(paths.registry, owner)
    if (!registry) return []
    const reader = digest([profile.name, sessionId])
    const selected = registry.grants.filter(g => g.reader === reader && g.id === digest([owner, g.source, reader]))
    if (!selected.length || registry.revision !== revision(paths.state)) return []
    return selected.map(({ view }) => {
      // Ne pas transmettre de champ inconnu, même si le fichier est altéré.
      if (!validTarget(view) || !Object.hasOwn(labels, view.status)) return refuse()
      const { provider, host, repo, kind, status } = view
      return { ownerProfile: owner, readOnly: true, provider, host, repo, kind, status,
        lastPoll: instant(view.lastPoll), lastCompleteAt: instant(view.lastCompleteAt) }
    })
  } catch { return [] }
}

export function sharedWatchText(row) {
  return ['Lecture seule depuis ' + (row.ownerProfile === 'desktop' ? 'Desktop' : 'Web'),
    row.host + '/' + row.repo, kinds[row.kind], labels[row.status],
    ...(row.lastPoll ? ['Dernier sondage ' + new Date(row.lastPoll).toLocaleString('fr-FR')] : [])].join(' · ')
}
