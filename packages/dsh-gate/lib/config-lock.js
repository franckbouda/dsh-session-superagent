// Verrou local entre processus partageant un fichier de configuration.
// La transaction englobe la lecture, la validation, la sauvegarde et le renommage.
// Les changements du verrou principal sont sérialisés par le verrou de garde.
// Une reprise déplace le fichier puis vérifie son identité avant sa suppression.
// Un ancien propriétaire ne doit jamais renommer ou supprimer le verrou d’un autre.
// Les fichiers isolés subsistent si le nettoyage échoue temporairement.
// Ce mécanisme ne garantit pas l’exclusion sur plusieurs machines.
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { basename, dirname, join } from 'node:path'

// Le verrou principal réside dans le même répertoire que la configuration.
export const GATE_LOCK_SUFFIX = '.lock'
// La garde protège la création, la reprise et la libération du verrou.
export const GATE_GUARD_SUFFIX = '.guard'
export const DEFAULT_GATE_LOCK_TIMEOUT_MS = 5000
export const DEFAULT_GATE_LOCK_POLL_MS = 15
export const DEFAULT_GATE_LOCK_STALE_MS = 30000
// La garde ne couvre que des opérations courtes et possède son propre délai.
export const DEFAULT_GATE_GUARD_STALE_MS = 10000
export const DEFAULT_GATE_RENAME_ATTEMPTS = 6
export const DEFAULT_GATE_RENAME_BACKOFF_MS = 20
// Conserver les indices de reprise les plus récents pour le diagnostic.
export const DEFAULT_GATE_ARTIFACT_KEEP = 3
// Ne pas supprimer les fichiers encore utilisés pour la vérification d’identité.
export const DEFAULT_GATE_ARTIFACT_MIN_AGE_MS = 60000

// Sous Windows, un autre processus peut détenir temporairement le fichier.
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY'])

// La libération doit aussi respecter un délai borné.
const RELEASE_GUARD_TIMEOUT_MS = 2000

// Une création concurrente sous Windows peut produire EPERM au lieu de EEXIST.
const CONTENDED_CREATE_CODES = new Set(['EEXIST', 'EPERM', 'EBUSY'])

export function gateLockPath(configPath) {
  return String(configPath) + GATE_LOCK_SUFFIX
}

export function gateGuardPath(configPath) {
  return gateLockPath(configPath) + GATE_GUARD_SUFFIX
}

// L’API de sauvegarde est synchrone. Éviter la boucle active entre deux essais.
export function sleepSync(ms) {
  const wait = Number(ms)
  if (!(wait > 0)) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
}

// Lire l’âge, le propriétaire et les octets du verrou.
// Un fichier lisible mais mal formé permet encore une comparaison exacte.
// Un fichier illisible ne fournit aucun élément permettant une reprise sûre.
function readLockState(lockPath) {
  let stat
  try {
    stat = statSync(lockPath)
  } catch {
    return null
  }
  let owner = null
  let raw = ''
  let contentReadable = false
  let readError = null
  try {
    raw = readFileSync(lockPath, 'utf8')
    contentReadable = true
  } catch (error) {
    // Propriétaire et contenu indisponibles.
    readError = (error && error.code) || 'EREAD'
  }
  if (contentReadable) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) owner = parsed
    } catch {
      // Conserver le texte brut même si son format est ancien ou invalide.
    }
  }
  // La précision de mtime peut donner un âge légèrement négatif.
  return {
    path: lockPath,
    mtimeMs: stat.mtimeMs,
    ageMs: Math.max(0, Date.now() - stat.mtimeMs),
    owner,
    raw,
    contentReadable,
    readError,
  }
}

// Le jeton identifie une acquisition unique. Les anciens formats sont comparés octet par octet.
function lockIdentity(state) {
  if (!state || state.contentReadable === false) return null
  const owner = state.owner
  if (owner && typeof owner.token === 'string' && owner.token.length > 0) return 'token:' + owner.token
  return 'raw:' + String(state.raw ?? '')
}

// ESRCH indique un arrêt. En cas de doute, notamment EPERM, conserver le verrou.
function isPidAlive(pid) {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return null
  try {
    process.kill(value, 0)
    return true
  } catch (error) {
    return error && error.code === 'ESRCH' ? false : true
  }
}

function describeOwner(owner) {
  if (!owner) return 'inconnu (contenu non reconnu)'
  return 'pid=' + (owner.pid === undefined ? '?' : String(owner.pid))
    + ' host=' + String(owner.hostname || '?')
    + ' startedAt=' + String(owner.startedAt || '?')
    + (owner.token ? ' token=' + String(owner.token) : '')
}

// Ne reprendre un verrou que si le délai est écoulé ou si son propriétaire local a quitté.
function staleReason(state, staleMs, selfHost) {
  if (!state) return null
  if (state.ageMs >= staleMs) return 'age'
  const owner = state.owner
  if (!owner || typeof owner.hostname !== 'string' || owner.hostname !== selfHost) return null
  return isPidAlive(owner.pid) === false ? 'owner_dead' : null
}

// Restaurer le fichier sans écraser un propriétaire arrivé entre-temps.
// Un lien physique ou une copie exclusive évite de remplacer une nouvelle acquisition.
function restoreFile(from, to) {
  try {
    linkSync(from, to)
    try {
      unlinkSync(from)
    } catch {
      // Le fichier est restauré. L’échec du nettoyage est sans effet sur la propriété.
    }
    return true
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      // La nouvelle acquisition reste prioritaire.
      try {
        unlinkSync(from)
      } catch {
      }
      return false
    }
  }
  try {
    copyFileSync(from, to, fsConstants.COPYFILE_EXCL)
    try {
      unlinkSync(from)
    } catch {
    }
    return true
  } catch {
    try {
      unlinkSync(from)
    } catch {
    }
    return false
  }
}

// Réessayer les suppressions refusées temporairement sous Windows.
function removeArtifact(path, { unlink = unlinkSync } = {}) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      unlink(path)
      return null
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error && error.code) || attempt === 3) return path
      sleepSync(attempt * 5)
    }
  }
  return path
}

// Déplacer le verrou périmé sous un nom unique avant de comparer son identité.
// Si la comparaison échoue, tenter de restaurer le fichier à son emplacement.
// Le déplacement conserve mtime. Actualiser cet horodatage pour protéger le diagnostic.
function takeOverStale(targetPath, snapshot, reason, {
  rename = renameSync,
  unlink = unlinkSync,
  utimes = utimesSync,
} = {}) {
  if (!snapshot) return null
  const expected = lockIdentity(snapshot)
  // Sans contenu lisible, il est impossible de prouver l’identité du fichier déplacé.
  if (expected === null) return null
  const movedAt = Date.now()
  const moved = targetPath + '.stale-' + movedAt + '-' + randomUUID()
  try {
    rename(targetPath, moved)
  } catch {
    return null
  }
  stampArtifactTime(moved, { timeMs: movedAt, utimes })
  const movedState = readLockState(moved)
  const actual = lockIdentity(movedState)
  if (actual === null || actual !== expected) {
    restoreFile(moved, targetPath)
    return null
  }
  const leftover = removeArtifact(moved, { unlink })
  return {
    path: targetPath,
    reason,
    ageMs: snapshot.ageMs,
    owner: snapshot.owner,
    brokenAt: new Date().toISOString(),
    // En cas d’échec du nettoyage, indiquer le chemin conservé.
    leftover,
  }
}

// La durée de conservation commence au déplacement, même pour un verrou très ancien.
function stampArtifactTime(path, { timeMs = Date.now(), utimes = utimesSync } = {}) {
  try {
    const stamp = new Date(timeMs)
    utimes(path, stamp, stamp)
    return true
  } catch {
    return false
  }
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Reconnaître uniquement les fichiers isolés de ce verrou et de sa garde.
function artifactPatterns(base, { caseInsensitive = false } = {}) {
  const escaped = escapeRegExp(base)
  const flags = caseInsensitive ? 'i' : ''
  return {
    match: new RegExp('^' + escaped + '\\.(?:stale|release)-', flags),
    stamp: new RegExp('^' + escaped + '\\.(?:stale|release)-(\\d{10,16})(?:-|$)', flags),
  }
}

// Écarter les durées irréalistes et les marques trop éloignées dans le futur.
const MIN_ARTIFACT_STAMP_MS = Date.UTC(2001, 8, 9)
const MAX_ARTIFACT_STAMP_AHEAD_MS = 24 * 60 * 60 * 1000

// Les anciens noms dépourvus de date exploitable utilisent la date de modification.
function artifactTimeMs(name, patterns, fallbackMs, now = Date.now()) {
  const match = patterns.stamp.exec(name)
  if (!match) return fallbackMs
  const value = Number(match[1])
  if (!Number.isFinite(value)) return fallbackMs
  if (value < MIN_ARTIFACT_STAMP_MS || value > now + MAX_ARTIFACT_STAMP_AHEAD_MS) return fallbackMs
  return value
}

// Conserver les fichiers récents et les dernières preuves de reprise par verrou.
// Le nettoyage reste opportuniste et ne doit pas bloquer la configuration.
export function pruneLockArtifacts(lockPath, {
  keep = DEFAULT_GATE_ARTIFACT_KEEP,
  minAgeMs = DEFAULT_GATE_ARTIFACT_MIN_AGE_MS,
  // Adapter la casse des noms à celle du système de fichiers.
  caseInsensitive = process.platform === 'win32',
} = {}) {
  const target = String(lockPath)
  const dir = dirname(target)
  const base = basename(target)
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return { kept: [], removed: [] }
  }
  const patterns = artifactPatterns(base, { caseInsensitive: Boolean(caseInsensitive) })
  const now = Date.now()
  const artifacts = []
  for (const name of names) {
    if (!patterns.match.test(name)) continue
    const path = join(dir, name)
    let mtimeMs
    try {
      mtimeMs = statSync(path).mtimeMs
    } catch {
      // Un autre processus a déjà supprimé ce fichier.
      continue
    }
    artifacts.push({ path, timeMs: artifactTimeMs(name, patterns, mtimeMs, now) })
  }
  artifacts.sort((left, right) => right.timeMs - left.timeMs)
  const keepCount = Number.isFinite(Number(keep)) ? Math.max(0, Math.trunc(Number(keep))) : DEFAULT_GATE_ARTIFACT_KEEP
  const minAge = Number.isFinite(Number(minAgeMs)) ? Math.max(0, Number(minAgeMs)) : DEFAULT_GATE_ARTIFACT_MIN_AGE_MS
  const kept = []
  const removed = []
  artifacts.forEach((item, index) => {
    if (index < keepCount || now - item.timeMs < minAge) {
      kept.push(item.path)
      return
    }
    try {
      unlinkSync(item.path)
      removed.push(item.path)
    } catch {
      kept.push(item.path)
    }
  })
  return { kept, removed }
}

function lockCreateError(lockPath, cause) {
  const code = (cause && cause.code) || 'ELOCK'
  const error = new Error(
    'Impossible de créer le verrou de configuration ' + lockPath + ' (' + code + ' : ' + String((cause && cause.message) || cause)
    + '). Aucune écriture sans verrou.',
  )
  error.code = code
  error.lockPath = lockPath
  error.cause = cause
  return error
}

function lockTimeoutError(lockPath, state, timeoutMs, label = 'le verrou de configuration') {
  const owner = state ? state.owner : null
  const ageMs = state ? state.ageMs : null
  const unreadable = state && state.contentReadable === false
    ? ', contenu illisible (' + String(state.readError || 'EREAD') + '). Reprise automatique refusée faute de preuve d’identité.'
      + ' Vérifier qu’aucun processus n’écrit avant une suppression manuelle'
    : ''
  const error = new Error(
    'Impossible d’obtenir ' + label + ' : ' + lockPath + ' (attente de ' + timeoutMs + ' ms dépassée, propriétaire '
    + describeOwner(owner)
    + (ageMs === null ? '' : ', âge du verrou ' + ageMs + ' ms')
    + unreadable
    + '). Aucune écriture sans verrou.',
  )
  error.code = 'gate_lock_timeout'
  error.lockPath = lockPath
  error.timeoutMs = timeoutMs
  error.owner = owner
  error.ageMs = ageMs
  return error
}

// Si un autre processus a repris le verrou, abandonner la sauvegarde.
function lockLostError(lockPath) {
  const error = new Error(
    'Verrou de configuration perdu pour ' + lockPath
    + '. Un autre processus a pu le reprendre. Écriture abandonnée.',
  )
  error.code = 'gate_lock_lost'
  error.lockPath = lockPath
  return error
}

// Créer le fichier exclusivement. En cas d’échec, conserver le diagnostic initial.
function tryCreateLockFile(lockPath, text, open) {
  let fd
  try {
    fd = open(lockPath, 'wx', 0o600)
  } catch (error) {
    if (error && CONTENDED_CREATE_CODES.has(error.code)) return { ok: false, error }
    throw lockCreateError(lockPath, error)
  }
  try {
    writeSync(fd, text)
  } catch (error) {
    try {
      closeSync(fd)
    } catch {
      // Donner la priorité au nettoyage du fichier.
    }
    try {
      unlinkSync(lockPath)
    } catch {
      // Préserver l’erreur de création initiale.
    }
    throw lockCreateError(lockPath, error)
  }
  closeSync(fd)
  return { ok: true }
}

// Vérifier que le jeton appartient toujours à cette acquisition.
function lockOwnedBy(lockPath, token) {
  try {
    const owner = JSON.parse(readFileSync(lockPath, 'utf8'))
    return Boolean(owner && owner.token === token)
  } catch {
    return false
  }
}

// Seul le propriétaire actuel peut libérer le verrou.
function unlinkIfOwned(path, token) {
  if (!lockOwnedBy(path, token)) return false
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      unlinkSync(path)
      return true
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error && error.code) || attempt === 3) return false
      sleepSync(attempt * 5)
    }
  }
  return false
}

// Vérifier le jeton sous garde avant toute suppression.
// Renommer avant cette vérification déplacerait aussi le verrou d’un autre processus.
// Si la garde est indisponible, laisser le fichier expirer.
function releaseLock(lockPath, token, { guardPath, guardStaleMs, timeoutMs, pollMs, sleep, open, selfHost, rename, unlink, utimes }) {
  let guard = null
  try {
    guard = acquireGuard(guardPath, {
      timeoutMs: Math.min(timeoutMs, RELEASE_GUARD_TIMEOUT_MS),
      pollMs,
      staleMs: guardStaleMs,
      sleep,
      open,
      selfHost,
      rename,
      unlink,
      utimes,
    })
  } catch {
    return false
  }
  try {
    return unlinkIfOwned(lockPath, token)
  } finally {
    guard.release()
  }
}

// La garde couvre une opération courte et dispose de sa propre échéance.
function acquireGuard(guardPath, { timeoutMs, pollMs, staleMs, sleep, open, selfHost, rename, unlink, utimes }) {
  const token = randomUUID()
  const startedAtMs = Date.now()
  const deadline = startedAtMs + Math.max(0, Number(timeoutMs) || 0)
  const payload = JSON.stringify({
    pid: process.pid,
    hostname: selfHost,
    startedAt: new Date(startedAtMs).toISOString(),
    token,
    kind: 'guard',
  }) + '\n'
  let state = null
  let createError = null
  while (true) {
    const created = tryCreateLockFile(guardPath, payload, open)
    if (created.ok) {
      return {
        path: guardPath,
        token,
        // La libération de la garde vérifie directement son jeton.
        release() {
          return unlinkIfOwned(guardPath, token)
        },
      }
    }
    createError = created.error
    state = readLockState(guardPath)
    if (staleReason(state, staleMs, selfHost)) {
      if (takeOverStale(guardPath, state, 'guard', { rename, unlink, utimes })) continue
    }
    if (Date.now() >= deadline) {
      if (!state) throw lockCreateError(guardPath, createError)
      throw lockTimeoutError(guardPath, state, timeoutMs, 'la garde du verrou de configuration')
    }
    sleep(pollMs)
  }
}

// Acquisition synchrone à attente bornée. Aucun accès concurrent sans verrou.
// Distinguer le délai dépassé (gate_lock_timeout) de l’échec natif de création.
// La garde évite que deux processus reprennent le même verrou en parallèle.
export function acquireGateConfigLock(configPath, {
  timeoutMs = DEFAULT_GATE_LOCK_TIMEOUT_MS,
  pollMs = DEFAULT_GATE_LOCK_POLL_MS,
  staleMs = DEFAULT_GATE_LOCK_STALE_MS,
  guardStaleMs = DEFAULT_GATE_GUARD_STALE_MS,
  sleep = sleepSync,
  // Les tests injectent les erreurs de concurrence ou d’accès sous Windows.
  open = openSync,
  // Les tests observent la reprise et les échecs du nettoyage.
  rename = renameSync,
  unlink = unlinkSync,
  // La date de déplacement doit remplacer celle du verrou d’origine.
  utimes = utimesSync,
} = {}) {
  const lockPath = gateLockPath(configPath)
  const guardPath = gateGuardPath(configPath)
  // Conserver les dernières preuves et les fichiers trop récents pour être supprimés.
  try {
    pruneLockArtifacts(lockPath)
    pruneLockArtifacts(guardPath)
  } catch {
    // Un échec de nettoyage ne doit pas empêcher une écriture valide.
  }
  const token = randomUUID()
  const selfHost = hostname()
  const startedAtMs = Date.now()
  const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 0
    ? Number(timeoutMs)
    : DEFAULT_GATE_LOCK_TIMEOUT_MS
  const poll = Number.isFinite(Number(pollMs)) && Number(pollMs) > 0 ? Number(pollMs) : DEFAULT_GATE_LOCK_POLL_MS
  // Une durée invalide ne doit pas permettre la reprise d’un verrou actif.
  const stale = Number.isFinite(Number(staleMs)) && Number(staleMs) > 0 ? Number(staleMs) : DEFAULT_GATE_LOCK_STALE_MS
  const guardStale = Number.isFinite(Number(guardStaleMs)) && Number(guardStaleMs) > 0
    ? Number(guardStaleMs)
    : DEFAULT_GATE_GUARD_STALE_MS
  const deadline = startedAtMs + timeout
  const broken = []
  let state = null
  let createError = null
  const payload = JSON.stringify({
    pid: process.pid,
    hostname: selfHost,
    startedAt: new Date(startedAtMs).toISOString(),
    token,
    configPath,
  }) + '\n'

  const handle = () => ({
    path: lockPath,
    configPath,
    token,
    waitedMs: Date.now() - startedAtMs,
    broken,
    release() {
      // La libération sous garde compare le jeton avant de supprimer le fichier.
      return releaseLock(lockPath, token, {
        guardPath,
        guardStaleMs: guardStale,
        timeoutMs: timeout,
        pollMs: poll,
        sleep,
        open,
        selfHost,
        rename,
        unlink,
        utimes,
      })
    },
    isOwner() {
      return lockOwnedBy(lockPath, token)
    },
    assertOwner() {
      if (lockOwnedBy(lockPath, token)) return true
      throw lockLostError(lockPath)
    },
  })

  while (true) {
    // Attendre sans garde tant qu’aucune mutation du verrou n’est nécessaire.
    const snapshot = readLockState(lockPath)
    if (snapshot && !staleReason(snapshot, stale, selfHost)) {
      state = snapshot
      if (Date.now() >= deadline) throw lockTimeoutError(lockPath, state, timeout)
      sleep(poll)
      continue
    }
    // Sérialiser la création et la reprise avec la garde.
    let guard = null
    try {
      guard = acquireGuard(guardPath, {
        timeoutMs: Math.max(0, deadline - Date.now()),
        pollMs: poll,
        staleMs: guardStale,
        sleep,
        open,
        selfHost,
        rename,
        unlink,
        utimes,
      })
    } catch (error) {
      // Si aucun verrou n’a été observé, remonter directement l’erreur de création.
      if (state) throw lockTimeoutError(lockPath, state, timeout)
      throw error
    }
    try {
      const created = tryCreateLockFile(lockPath, payload, open)
      if (created.ok) return handle()
      createError = created.error
      state = readLockState(lockPath)
      const reason = staleReason(state, stale, selfHost)
      if (reason) {
        const evidence = takeOverStale(lockPath, state, reason, { rename, unlink, utimes })
        if (evidence) {
          broken.push(evidence)
          // Créer le verrou de remplacement avant de libérer la garde.
          const again = tryCreateLockFile(lockPath, payload, open)
          if (again.ok) return handle()
          createError = again.error
          state = readLockState(lockPath)
        }
      }
    } finally {
      if (guard) guard.release()
    }
    if (Date.now() >= deadline) {
      // Distinguer la concurrence d’une création impossible faute de droits.
      if (!state) throw lockCreateError(lockPath, createError)
      throw lockTimeoutError(lockPath, state, timeout)
    }
    sleep(poll)
  }
}

// Remplacement atomique. Seuls EPERM et EBUSY autorisent un nouvel essai.
export function renameWithRetry(from, to, {
  attempts = DEFAULT_GATE_RENAME_ATTEMPTS,
  backoffMs = DEFAULT_GATE_RENAME_BACKOFF_MS,
  rename = renameSync,
  sleep = sleepSync,
} = {}) {
  const total = Math.max(1, Math.trunc(Number(attempts)) || 1)
  const backoff = Number.isFinite(Number(backoffMs)) && Number(backoffMs) > 0 ? Number(backoffMs) : 0
  let lastError = null
  let tried = 0
  for (let attempt = 1; attempt <= total; attempt += 1) {
    tried = attempt
    try {
      rename(from, to)
      return { attempts: attempt, from, to }
    } catch (error) {
      lastError = error
      const code = error && error.code
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt === total) break
      // L’attente croît linéairement entre les essais.
      sleep(backoff * attempt)
    }
  }
  const code = (lastError && lastError.code) || 'ERENAME'
  const error = new Error(
    'Remplacement atomique impossible pour ' + to + ' (' + code + ' : ' + String((lastError && lastError.message) || lastError)
    + ', nombre de tentatives ' + tried + '). Fichier initial conservé.',
  )
  error.code = code
  error.path = to
  error.tmpPath = from
  error.attempts = tried
  error.cause = lastError
  throw error
}
