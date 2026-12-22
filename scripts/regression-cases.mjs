// Exécuter les contre-exemples de scripts/regression-list.mjs. Les scénarios modifient les sources de manière
// temporaire et doivent s’exécuter successivement avec restauration dans finally.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASES } from './regression-list.mjs'
import { acquireGate } from './gate-lock.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const runCheck = (args) => {
  try {
    // Transmettre la preuve de détention du verrou aux contrôles enfants pour éviter que le parent et son enfant
    // s’attendent mutuellement.
    const out = execFileSync('node', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DSH_GATE_LOCK_HELD: 'mutate' } })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout || '') + String(error.stderr || '') }
  }
}

// Conserver une copie de chaque source qui sera modifiée. Une exécution concurrente avait autrefois enregistré
// une injection précédente comme copie d’origine.
const releaseGate = acquireGate('mutate', { timeoutMs: 150000 })

// Sous Windows, une expiration de spawnSync peut interrompre le processus sans signal ni gestionnaire de sortie.
// Garder une copie sur disque pour la prochaine exécution.
const RECOVER_DIR = join(ROOT, '.gate-recover')
const RECOVER_MANIFEST = join(RECOVER_DIR, 'manifest.json')

// Chercher les traces d’une interruption avant de créer de nouvelles copies.
function recoverFromLastRun() {
  if (!existsSync(RECOVER_MANIFEST)) return 0
  let manifest = {}
  try { manifest = JSON.parse(readFileSync(RECOVER_MANIFEST, 'utf8')) } catch { return 0 }
  // Vérifier les modifications intervenues depuis une interruption. Une restauration inconditionnelle pourrait
  // effacer un changement de version légitime sans laisser de trace.
  const force = process.env.SUPERAGENT_GATE_FORCE_RECOVER === '1'
  const conflicted = []
  let restored = 0
  for (const [rel, body] of Object.entries(manifest.files || {})) {
    const abs = join(ROOT, rel)
    let current = null
    try { current = readFileSync(abs, 'utf8') } catch { current = null }
    // Dans le doute entre modification utilisateur et défaut injecté, préserver le fichier et signaler le
    // conflit.
    if (!force && current !== null && current !== body) {
      conflicted.push(rel)
      continue
    }
    try { writeFileSync(abs, body); restored += 1 } catch { /* Poursuivre les autres opérations de nettoyage. */ }
  }
  if (conflicted.length > 0) {
    console.error('FAIL Fichiers modifiés depuis l’interruption. Restauration refusée.')
    for (const rel of conflicted) console.error('  ' + rel)
    console.error('  Pour forcer la restauration après vérification, définir SUPERAGENT_GATE_FORCE_RECOVER=1.')
    process.exit(1)
  }
  try { rmSync(RECOVER_DIR, { recursive: true, force: true }) } catch { /* Reprendre le nettoyage à la prochaine exécution. */ }
  if (restored > 0) console.log('Restauration depuis .gate-recover de ' + restored + ' fichiers après interruption.')
  return restored
}

// Enregistrer les copies pour permettre une reprise après interruption brutale.
function persistRecovery(files) {
  try {
    mkdirSync(RECOVER_DIR, { recursive: true })
    writeFileSync(RECOVER_MANIFEST, JSON.stringify({ at: new Date().toISOString(), files }, null, 2))
  } catch { /* Le contrôle peut continuer avec la copie en mémoire. */ }
}

recoverFromLastRun()
// En cas de signal d’arrêt, tenter la restauration avant de quitter le processus.
let released = false
const bail = (code) => { if (!released) { released = true; try { restoreAll() } catch {} try { releaseGate() } catch {} } process.exit(code) }
for (const sig of ['SIGTERM', 'SIGINT', 'SIGBREAK']) process.on(sig, () => bail(1))
const SNAPSHOT = new Map()
for (const item of CASES) {
  for (const rel of item.files || []) {
    if (SNAPSHOT.has(rel)) continue
    try { SNAPSHOT.set(rel, readFileSync(join(ROOT, rel), 'utf8')) } catch { /* Ignorer les fichiers absents. */ }
  }
}
// Placer immédiatement les copies sur disque pour les plateformes qui ne garantissent pas la réception d’un
// signal avant arrêt.
persistRecovery(Object.fromEntries(SNAPSHOT))
const restoreAll = () => {
  for (const [rel, text] of SNAPSHOT) {
    try { writeFileSync(join(ROOT, rel), text) } catch { /* Poursuivre les autres opérations de nettoyage. */ }
  }
}

let passed = 0
for (const item of CASES) {
  let restore = null
  try {
    const fault = item.fault(ROOT)
    // Une injection peut renvoyer une fonction de restauration ou un objet { restore, check } si le contrôle
    // dépend de la valeur injectée.
    const spec = typeof fault === 'function' ? { restore: fault, check: item.check } : fault
    restore = spec.restore
    const broken = runCheck(spec.check)
    restore()
    restore = null
    const healed = runCheck(spec.check)
    const ok = broken.code !== 0 && healed.code === 0
    if (ok) passed += 1
    console.log((ok ? 'PASS ' : 'FAIL ') + item.name.padEnd(16) + (ok ? 'Échec attendu puis réussite après restauration.' : 'Code après injection, ' + broken.code + '. Après restauration, ' + healed.code))
  } finally {
    if (restore) restore()
  }
}

restoreAll()
releaseGate()
try { rmSync(RECOVER_DIR, { recursive: true, force: true }) } catch { /* Reprendre le nettoyage à la prochaine exécution. */ }
console.log('---')
if (passed === CASES.length) {
  console.log('PASS Injections, ' + passed + '/' + CASES.length + ' défauts détectés.')
} else {
  console.log('FAIL Seulement ' + passed + '/' + CASES.length + ' injections concluantes.')
  process.exitCode = 1
}
