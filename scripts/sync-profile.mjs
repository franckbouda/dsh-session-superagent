// Comparer les fichiers du profil Desktop au dépôt local du fork.
// --check reste en lecture seule et --repair rétablit les fichiers désynchronisés.
// L’option --dir permet de cibler une installation de test.
// Un profil absent ou différent produit le code 1. Une source ou un import manquant
// dans le dépôt produit le code 2 et interdit toute intervention sur le profil.
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, cpSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const REPAIR = args.includes('--repair')
const CHECK = args.includes('--check')
const dirFlag = args.indexOf('--dir')
// Le nom publié par le fork détermine le répertoire à vérifier.
const PKG_NAME = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).name
const DEFAULT_PROFILE = join(
  process.env.DSH_HOME || join(homedir(), '.dsh'),
  'profiles',
  'desktop',
  'node_modules',
  PKG_NAME,
)
const DEST = dirFlag >= 0 ? args[dirFlag + 1] : DEFAULT_PROFILE

// Le test sync-profile-drift contrôle cette liste dans les deux sens à partir du paquet.
const TARGETS = [
  'client.js', 'ui-host-primitives.js', 'ui-orbit-popover.js',
  'bin/check.mjs', 'scripts/migrer-etat.mjs', 'scripts/partager-veille.mjs', 'scripts/rapprocher-envoi.mjs', 'scripts/webhooks.mjs',
  'package.json', 'cordis.patch.yml', 'README.md', 'CHANGELOG.md', 'LICENSE',
  'assets/icon-180.png', 'assets/icon-app.png',
  'lib/index.js', 'lib/watch.js', 'lib/repository-rules.js', 'lib/repository-events.js', 'lib/git-references.js', 'lib/repository-ci.js', 'lib/repository-deliveries.js', 'lib/repository-inventory.js', 'lib/repository-protections.js', 'lib/repository-settings.js', 'lib/repository-social.js', 'lib/repository-private.js', 'lib/repository-wiki.js', 'lib/repository-members.js', 'lib/repository-comments.js', 'lib/status-pages.js', 'lib/forge-access.js', 'lib/profile-files.js', 'lib/watch-sharing.js', 'lib/repository-webhooks.js', 'lib/repository-probes.js', 'lib/rooms/watermark-state.js', 'lib/rooms/watermark-decision.js', 'lib/rooms/data-provider.js', 'lib/rooms/delivery.js', 'lib/rooms/scheduler.js', 'lib/rooms/projection.js', 'lib/rooms/ticket-state.js', 'lib/rooms/thread-subscription.js', 'lib/rooms/execution-assignment.js', 'lib/rooms/executor-host.js', 'lib/rooms/session-create.js', 'lib/rooms/outbox.js', 'lib/rooms/admission-eval.js', 'lib/rooms/source-registry.js', 'lib/rooms/skill-pack.js', 'lib/rooms/ticket-projection.js', 'lib/rooms/draft.js', 'lib/rooms/prompt-config.js', 'lib/rooms/i18n.js', 'lib/rooms/modular-runtime.js', 'lib/rooms/modular-outbox-host.js', 'lib/server-copy.js', 'lib/tool-descriptions-fr.js', 'lib/gh-format.js', 'lib/wake-text.js', 'lib/pr-watch.js', 'lib/repo-scan.js', 'lib/gitee.js', 'lib/gitlab.js', 'lib/gitlab-actions.js', 'lib/gates.js', 'lib/redact.js', 'lib/body.js', 'lib/host-service.js', 'lib/images.js', 'lib/state-migration.js', 'lib/update.js', 'lib/semver.js',
  'skills/dsh-session-superagent-github/SKILL.md',
  'skills/dsh-session-superagent-github/SKILL.en.md',
]

// Vérifier les sources avant toute modification du profil.
const absentTargets = TARGETS.filter((rel) => !existsSync(join(ROOT, rel)))
const presentTargets = TARGETS.filter((rel) => !absentTargets.includes(rel))

// Un répertoire absent doit être signalé une seule fois.
const libDir = join(ROOT, 'lib')
const libDirMissing = !existsSync(libDir)
const missingSources = libDirMissing ? absentTargets.filter((rel) => !rel.startsWith('lib/')) : absentTargets

// Le module de contrôle est fourni dans node_modules du paquet.
const gateSrc = join(ROOT, 'packages', 'dsh-gate')
const gateDst = join(DEST, 'node_modules', '@mycf711', 'dsh-gate')
const gateRel = 'node_modules/@mycf711/dsh-gate'
const gateDirMissing = !existsSync(gateSrc)

// Vérifier aussi les imports relatifs sans clause from.
function scanMissingImports(dir) {
  const missing = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js')) continue
    const code = readFileSync(join(dir, name), 'utf8')
    for (const line of code.split(String.fromCharCode(10))) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('import ')) continue
      const at = trimmed.lastIndexOf("from '")
      let spec = null
      if (at >= 0) {
        spec = trimmed.slice(at + 6).split("'")[0]
      } else if (trimmed.slice('import '.length).startsWith("'")) {
        spec = trimmed.slice('import '.length + 1).split("'")[0]
      }
      if (spec && spec.startsWith('.') && !existsSync(join(dir, spec))) {
        missing.push(name + ' -> ' + spec)
      }
    }
  }
  return missing
}

const missingImports = libDirMissing ? [] : scanMissingImports(libDir)

// Identifier séparément les modules manquants et les erreurs du manifeste.
const repoMissing = [
  ...missingSources,
  ...(libDirMissing ? ['lib'] : []),
  ...(gateDirMissing ? ['packages/dsh-gate'] : []),
]
// Une source absente rendrait dangereuse toute réparation partielle.
const REPO_BLOCKED = repoMissing.length > 0 || missingImports.length > 0

if (!existsSync(DEST)) {
  console.error('Répertoire d’installation du profil absent. Chemin attendu : ' + DEST)
  process.exit(1)
}

const drift = { missing: [], broken: [], stale: [], gate: [] }
let linked = 0
let copied = 0
// #120 : on suit les échecs de réparation pour faire échouer --repair (sinon un élément non
// rétabli passait inaperçu : --repair sortait 0 puis --check détectait la dérive en 1).
let repairFailed = 0

for (const rel of presentTargets) {
  const src = join(ROOT, rel)
  const dst = join(DEST, rel)
  if (!existsSync(dst)) {
    drift.missing.push(rel)
    if (!CHECK && !REPO_BLOCKED) {
      mkdirSync(dirname(dst), { recursive: true })
      try { linkSync(src, dst); linked += 1; console.log('lié      ' + rel) } catch (error) {
        // Un lien physique est impossible entre deux volumes.
        if (error && (error.code === 'EXDEV' || error.code === 'ENOTSUP')) {
          cpSync(src, dst)
          copied += 1
          console.log('copié    ' + rel + ' «volumes croisés»')
        } else {
          repairFailed += 1
          console.log('Échec du lien vers ' + rel + ' — ' + (error && error.message))
        }
      }
    }
    continue
  }
  const same = statSync(src).ino === statSync(dst).ino || fileDigestEqual(src, dst)
  if (same) continue
  drift.broken.push(rel)
  if (REPAIR && !CHECK && !REPO_BLOCKED) {
    // Préparer le remplaçant avant de détacher la copie du profil.
    const tmp = dst + '.repair-tmp'
    try {
      try {
        linkSync(src, tmp)
      } catch (linkError) {
        if (linkError && (linkError.code === 'EXDEV' || linkError.code === 'ENOTSUP')) cpSync(src, tmp)
        else throw linkError
      }
      try { unlinkSync(dst) } catch {}
      renameSync(tmp, dst)
      linked += 1
      console.log('relié    ' + rel + ' «lien rétabli»')
    } catch (error) {
      repairFailed += 1
      try { unlinkSync(tmp) } catch {}
      console.log('Échec du remplacement de ' + rel + ' — ' + (error && error.message))
    }
  } else {
    console.log('Vérifier ' + rel + ' «contenu désynchronisé, relancer avec --repair»')
  }
}

// Comparer aussi les fichiers du paquet intégré. Une version inchangée dans package.json
// ne garantit pas que les règles et le code soient identiques.
const GATE_RUNTIME_DIRS = [
  { dir: 'lib', ext: '.js' },
  { dir: 'bin', ext: '.mjs' },
  { dir: 'gates', ext: '.json' },
]
const GATE_RUNTIME_FILES = ['package.json']

function walkFiles(root, rel, out) {
  for (const name of readdirSync(join(root, rel))) {
    const childRel = rel + '/' + name
    if (statSync(join(root, childRel)).isDirectory()) { walkFiles(root, childRel, out); continue }
    out.push(childRel)
  }
}

function listGateRuntimeFiles(root) {
  const out = []
  for (const rel of GATE_RUNTIME_FILES) if (existsSync(join(root, rel))) out.push(rel)
  for (const rule of GATE_RUNTIME_DIRS) {
    if (!existsSync(join(root, rule.dir))) continue
    const found = []
    walkFiles(root, rule.dir, found)
    for (const rel of found) if (rel.endsWith(rule.ext)) out.push(rel)
  }
  return out.sort()
}

function fileDigestEqual(a, b) {
  try {
    return createHash('sha256').update(readFileSync(a)).digest('hex') === createHash('sha256').update(readFileSync(b)).digest('hex')
  } catch { return false }
}

function gateDigest(root) {
  if (!root || !existsSync(root)) return null
  const hash = createHash('sha256')
  for (const rel of listGateRuntimeFiles(root)) {
    hash.update(rel + '\u0000' + createHash('sha256').update(readFileSync(join(root, rel))).digest('hex') + '\n')
  }
  return hash.digest('hex')
}

function gateDiffDetail(srcRoot, dstRoot) {
  const srcFiles = listGateRuntimeFiles(srcRoot)
  const dstFiles = listGateRuntimeFiles(dstRoot)
  const changed = []
  for (const rel of srcFiles) {
    const dst = join(dstRoot, rel)
    if (!existsSync(dst) || !readFileSync(join(srcRoot, rel)).equals(readFileSync(dst))) changed.push(rel)
  }
  const known = new Set(srcFiles)
  for (const rel of dstFiles) if (!known.has(rel)) changed.push(rel + ' «fichier propre au profil»')
  return changed
}

if (!gateDirMissing) {
  if (!existsSync(gateDst)) {
    drift.missing.push(gateRel)
    console.log('manquants     ' + gateRel + ' «module de contrôle absent du profil, --repair le recopiera»')
    if (REPAIR && !CHECK && !REPO_BLOCKED) {
      try {
        mkdirSync(dirname(gateDst), { recursive: true })
        cpSync(gateSrc, gateDst, { recursive: true })
        linked += 1
        console.log('copié    ' + gateRel)
      } catch (error) {
        repairFailed += 1
        console.log('Échec de la copie de ' + gateRel + ' — ' + (error && error.message))
      }
    }
  } else if (gateDigest(gateSrc) !== gateDigest(gateDst)) {
    const changed = gateDiffDetail(gateSrc, gateDst)
    drift.gate.push(gateRel)
    if (REPAIR && !CHECK && !REPO_BLOCKED) {
      try {
        rmSync(gateDst, { recursive: true, force: true })
        cpSync(gateSrc, gateDst, { recursive: true })
        linked += 1
        console.log('recopié ' + gateRel + ' «contenu différent pour ' + changed.slice(0, 6).join(', ') +
          (changed.length > 6 ? ', total ' + changed.length + ' fichiers' : '') + '»')
      } catch (error) {
        repairFailed += 1
        console.log('Échec de la synchronisation de ' + gateRel + ' — ' + (error && error.message))
      }
    } else {
      console.log('Vérifier ' + gateRel + ' «écarts avec packages/dsh-gate : ' + changed.slice(0, 6).join(', ') +
        (changed.length > 6 ? ', total ' + changed.length + ' fichiers' : '') + ' — relancer avec --repair»')
    }
  }
}

const destLibDir = join(DEST, 'lib')
if (!libDirMissing) {
  if (!existsSync(destLibDir)) {
    if (!REPO_BLOCKED) console.log('manquants     lib/ «répertoire lib absent du profil, --repair recréera les liens physiques indiqués par TARGETS»')
  } else {
    for (const name of readdirSync(destLibDir).filter((f) => f.endsWith('.js'))) {
      if (!existsSync(join(ROOT, 'lib', name))) {
        drift.stale.push('lib/' + name)
        if (REPAIR && !CHECK && !REPO_BLOCKED) {
          try { unlinkSync(join(destLibDir, name)); console.log('retiré   lib/' + name) } catch { repairFailed += 1 }
        } else {
          console.log('obsolètes     lib/' + name + ' «supprimé du dépôt, encore présent dans le profil»')
        }
      }
    }
  }
}

const drifted = drift.missing.length + drift.broken.length + drift.stale.length + drift.gate.length
for (const rel of missingSources) console.log('source absente     ' + rel + ' «restaurer ce fichier ou le retirer de TARGETS»')
if (libDirMissing) console.log('source absente     lib/ «restaurer le répertoire lib dans le dépôt avant --repair»')
if (gateDirMissing) console.log('source absente     packages/dsh-gate «restaurer le module de contrôle dans le dépôt avant --repair»')
for (const item of missingImports) console.log('import   ' + item + ' «restaurer le fichier importé dans le dépôt avant --repair»')
console.log('---')
console.log(`Destination : ${DEST}`)
let summary = `manquants ${drift.missing.length} / liens rompus ${drift.broken.length} / obsolètes ${drift.stale.length} / écarts du module de contrôle ${drift.gate.length}`
if (missingSources.length > 0) summary += ` / sources TARGETS absentes ${missingSources.length} «${missingSources.join(', ')}»`
if (libDirMissing) summary += ' / répertoire lib absent 1 «lib»'
if (gateDirMissing) summary += ' / module de contrôle absent du dépôt 1 «packages/dsh-gate»'
if (missingImports.length > 0) summary += ` / imports relatifs manquants ${missingImports.length} «${missingImports.join(', ')}»`
console.log(summary + (linked ? `, éléments traités ${linked}` : '') + (copied ? ` «dont ${copied} copié(s) — volumes croisés»` : ''))
console.log('Le contrôle concerne les fichiers du profil. Vérifier le chargement dans DSH après redémarrage.')

if (repoMissing.length > 0) {
  if (missingSources.length > 0) console.error('Entrées de TARGETS absentes du dépôt : ' + missingSources.length + ' — ' + missingSources.join(', '))
  if (libDirMissing) console.error('Répertoire absent du dépôt : lib')
  if (gateDirMissing) console.error('Module absent du dépôt : packages/dsh-gate')
  console.error('Restaurer les sources ou corriger TARGETS avant --repair. Aucun fichier du profil modifié.')
  process.exit(2)
}

if (missingImports.length > 0) {
  console.error('Imports relatifs introuvables : ' + missingImports.join(', '))
  console.error('Restaurer les fichiers importés avant --repair. Aucun fichier du profil modifié.')
  process.exit(2)
}
console.log('Tous les imports relatifs sont résolus ✓')

if (CHECK && drifted > 0) {
  console.error('Le profil diffère du dépôt. Relancer avec --repair.')
  process.exit(1)
}

// #120 : --repair doit ÉCHOUER si un élément n'a pas pu être rétabli (sinon le profil garde
// la dérive sans que l'appelant s'en aperçoive — --check redécouvrira l'écart plus tard).
if (REPAIR && repairFailed > 0) {
  console.error('réparation incomplète : ' + repairFailed + ' élément(s) non rétabli(s) — profil encore en dérive')
  process.exit(1)
}
