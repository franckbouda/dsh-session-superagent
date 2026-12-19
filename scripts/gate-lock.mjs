// Sérialiser les contrôles qui modifient temporairement les sources. Deux injections concurrentes peuvent prendre
// pour référence une modification provisoire de package.json, client.js ou README.md et la laisser en place à la
// fin des tests.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK = join(ROOT, '.gate-lock')
// #133 : période de grâce pour l'initialisation d'un verrou (mkdir → owner.json). Un
// répertoire plus vieux sans propriétaire est un orphelin à récupérer.
const INIT_GRACE_MS = 30 * 1000

// Attendre de façon synchrone sans dépendance supplémentaire.
const sleepSync = (ms) => {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

const alive = (pid) => {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM indique un processus encore présent mais inaccessible. ESRCH indique sa disparition.
    return Boolean(error && error.code === 'EPERM')
  }
}

const readOwner = (lockPath = LOCK) => {
  try {
    return JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * #132 : identité « instance » d'un processus, pour distinguer un pid réutilisé d'un
 * propriétaire légitime. Linux : /proc/<pid>/stat, champ 22 (starttime, en ticks depuis le
 * boot) — stable pour toute la vie du processus, donc deux processus successifs partageant
 * un pid ont des valeurs différentes. Hors Linux (macOS/Windows) /proc est absent → null :
 * réutilisation non prouvable, et le verrou vivant est respecté (dégradation sûre).
 */
const procStart = (pid) => {
  try {
    const stat = readFileSync('/proc/' + pid + '/stat', 'utf8')
    // Le champ 2 (comm) peut contenir espaces et parenthèses : on compte après la dernière
    // ')' ; starttime (champ 22) est l'index 19 après l'état.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null
  } catch {
    return null
  }
}

// Attendre que le propriétaire libère le verrou pendant le délai configuré, puis signaler une expiration.
export function acquireGate(name = 'mutate', { timeoutMs = 240000, maxAgeMs = 5 * 60 * 1000, quiet = false, lockPath = LOCK } = {}) {
  // Un processus enfant exécutant un second contrôle peut réutiliser le verrou du parent pour éviter que chacun
  // attende la fin de l’autre. Exiger que le jeton hérité corresponde à celui de owner.json. Une variable
  // d’environnement statique ne suffit pas à prouver la propriété du verrou.
  const inheritedToken = String(process.env.DSH_GATE_LOCK_TOKEN || '')
  if (inheritedToken) {
    const owner = readOwner(lockPath)
    if (owner && owner.token === inheritedToken) return () => {}
  }
  // #132 : maxAgeMs ne sert PLUS à reprendre un verrou VIVANT : l'âge ne prouve pas que le
  // propriétaire est mort ni que son pid a été réutilisé (preflight peut durer 10 min). Le
  // paramètre reste accepté pour compatibilité d'API ; la reprise repose sur le propriétaire
  // mort ou un pid réutilisé prouvé (identité /proc starttime), plus sur un simple délai.
  const started = Date.now()
  let waited = false
  for (;;) {
    try {
      mkdirSync(lockPath)
      const token = String(process.pid) + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      process.env.DSH_GATE_LOCK_TOKEN = token
      writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
        name, pid: process.pid, at: new Date().toISOString(), cwd: process.cwd(), token,
        start: procStart(process.pid), // #132 : identité /proc starttime (null hors Linux)
      }, null, 2))
      if (waited && !quiet) console.log(' (contrôle précédent terminé)')
      return () => {
        if (process.env.DSH_GATE_LOCK_TOKEN === token) delete process.env.DSH_GATE_LOCK_TOKEN
        // Un processus repris après suspension doit vérifier qu’il possède encore le verrou avant de l’effacer.
        const owner = readOwner(lockPath)
        if (owner && Number(owner.pid) !== process.pid) return
        try { rmSync(lockPath, { recursive: true, force: true }) } catch { /* Poursuivre les autres opérations de nettoyage. */ }
      }
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
      const owner = readOwner(lockPath)
      const ownerAlive = owner ? alive(Number(owner.pid)) : false
      // #132 : pid réutilisé — vivant mais plus le processus qui a pris le verrou. Prouvé via
      // l'identité /proc starttime ; non prouvable hors Linux → verrou vivant respecté.
      let reused = false
      if (owner && ownerAlive && owner.start) {
        const nowStart = procStart(Number(owner.pid))
        reused = Boolean(nowStart) && nowStart !== owner.start
      }
      // #133 : répertoire de verrou SANS owner.json — création interrompue entre mkdirSync et
      // l'écriture du propriétaire. readOwner renvoie null, l'âge reste 0 → un orphelin vieux de
      // minutes passait pour «initialisation en cours» → GATE_BUSY à tort. Récent = grâce
      // (INIT_GRACE_MS, on attend) ; ancien = orphelin (créateur mort) → on récupère.
      let orphan = false
      if (!owner) {
        try { orphan = Date.now() - statSync(lockPath).mtimeMs > INIT_GRACE_MS } catch { /* disparu entre-temps */ }
      }
      // #132 : un verrou VIVANT n'est plus repris sur l'âge seul. On ne le reprend que si le
      // propriétaire est mort, ou si son pid a été réutilisé (identité /proc starttime), ou si
      // c'est un orphelin ancien (#133). Un contrôle long et vivant est respecté, quelle qu'en soit la durée.
      if ((!owner && orphan) || (owner && (!ownerAlive || reused))) {
        if (!quiet) console.log('Verrou périmé retiré, ' + JSON.stringify(owner))
        try { rmSync(lockPath, { recursive: true, force: true }) } catch { /* Réessayer au prochain passage. */ }
        continue
      }
      if (Date.now() - started > timeoutMs) {
        // Une erreur typée permet aux contrôles en lecture seule de signaler un report en cas de concurrence.
        const error = new Error('Un autre contrôle est actif (PID ' + (owner && owner.pid) + ', depuis ' + (owner && owner.at) + ')')
        error.code = 'GATE_BUSY'
        error.owner = owner
        throw error
      }
      if (!waited && !quiet) {
        console.log('Attente du contrôle actif (PID ' + (owner && owner.pid) + ')…')
        waited = true
      }
      sleepSync(250)
    }
  }
}

// Libérer le verrou à la fin du contrôle, y compris sur exception.
export function withGate(name, fn, options) {
  const release = acquireGate(name, options)
  try {
    return fn()
  } finally {
    release()
  }
}

export const GATE_LOCK_PATH = LOCK
