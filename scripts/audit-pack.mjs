// Contrôler l’archive destinée à la distribution, y compris le module français de validation fourni avec le
// plugin. Le preflight et les essais d’injection peuvent lancer ce contrôle indépendamment.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireGate } from './gate-lock.mjs'
import { findBrokenLinks } from './pack-links.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Prendre le verrou avant npm pack. Une lecture concurrente de package.json lors d’une injection pourrait rendre
// l’archive incomplète même après restauration du manifeste.
let releaseGate = () => {}
try {
  releaseGate = acquireGate('mutate', { timeoutMs: 180000 })
} catch (error) {
  // Un autre contrôle occupe le verrou. Expliquer pourquoi l’audit est reporté.
  if (error && error.code === 'GATE_BUSY') {
    // Le code 3 indique au preflight que le contrôle a été ignoré. Une réussite ne doit compter que les audits
    // réellement exécutés.
    console.log('SKIP Un contrôle du paquet est déjà actif (PID ' + (error.owner && error.owner.pid) + ').')
    process.exit(3)
  }
  throw error
}
process.on('exit', () => { try { releaseGate() } catch { /* Poursuivre les autres opérations de nettoyage. */ } })

// Utiliser pnpm en priorité pour respecter son arborescence de dépendances. Les chemins JSON de npm et des
// versions récentes de pnpm conservent les caractères Unicode, les espaces et les sous-répertoires.
const packOptions = { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' }
const packArgs = ['pack', '--dry-run', '--json']
const hasPnpm = spawnSync('pnpm', ['--version'], packOptions).status === 0
let manager = hasPnpm ? 'pnpm' : 'npm'
let packed = spawnSync(manager, packArgs, packOptions)
if (hasPnpm && packed.status !== 0 && /(?:unknown|unexpected|unsupported).*(?:--json|["']json["'])/i.test(packed.stdout + packed.stderr)) {
  manager = 'npm'
  packed = spawnSync(manager, packArgs, packOptions)
}

// Seules ces deux commandes documentées font partie de la livraison.
const commands = new Set(['scripts/migrer-etat.mjs', 'scripts/partager-veille.mjs', 'scripts/rapprocher-envoi.mjs', 'scripts/webhooks.mjs'])
const required = [
  ...commands,
  'lib/index.js', 'lib/watch.js', 'lib/gh-format.js', 'lib/gitee.js', 'lib/redact.js', 'lib/body.js',
  'lib/gitlab.js', 'lib/gitlab-actions.js', 'lib/repository-rules.js', 'lib/repository-events.js', 'lib/git-references.js', 'lib/repository-ci.js', 'lib/repository-deliveries.js', 'lib/repository-inventory.js', 'lib/repository-protections.js', 'lib/repository-settings.js', 'lib/repository-social.js', 'lib/repository-private.js', 'lib/repository-wiki.js', 'lib/repository-members.js', 'lib/repository-comments.js', 'lib/status-pages.js', 'lib/forge-access.js', 'lib/profile-files.js', 'lib/watch-sharing.js',
  'lib/repository-webhooks.js', 'lib/repository-probes.js', 'lib/rooms/skill-pack.js',
  'skills/dsh-session-superagent-github/SKILL.md', 'skills/dsh-session-superagent-github/SKILL.en.md',
  'client.js', 'cordis.patch.yml', 'package.json', 'README.md', 'LICENSE',
  'CHANGELOG.md', 'bin/check.mjs', 'assets/icon-180.png', 'UPDATING.md', 'CHECKLIST.md',
  'MAINTENANCE.md', 'docs/README.fr.md', 'docs/contrat-json.fr.md',
  // #57 : garde anti-régression — la base de connaissances et le guide du design
  // système font partie du paquet ; les manquer = documentation cassée à l'installation.
  'docs/kb/README.md', 'docs/design-system.fr.md',
]

// Le module de contrôle français est embarqué dans le plugin installé.
// Chacun de ses fichiers est obligatoire. Tout autre chemin sous node_modules est refusé.
const bundledGate = new Set([
  'package.json', 'LICENSE', 'README.md', 'README.fr.md', 'bin/gate.mjs',
  'gates/default.json', 'lib/index.js', 'lib/config-lock.js', 'lib/display-fr.js',
  'lib/redact.js', 'lib/semantic.js', 'lib/imported.js',
].map((name) => 'node_modules/@mycf711/dsh-gate/' + name))

try {
  if (packed.status !== 0) throw new Error(manager + ' pack : ' + (packed.error?.message || packed.stderr.trim() || packed.stdout.trim()))
  const report = JSON.parse(packed.stdout)
  const entries = Array.isArray(report) && report.length === 1 ? report[0].files : report.files
  if (!Array.isArray(entries) || !entries.length || entries.some((entry) => typeof entry?.path !== 'string' || !entry.path)) {
    throw new Error('Liste de fichiers absente ou invalide dans la réponse de ' + manager + ' pack.')
  }
  const files = new Set(entries.map((entry) => entry.path))
  const missing = [...required, ...bundledGate].filter((name) => !files.has(name))
  const excluded = [...files].filter((name) => {
    if (name.split('/').includes('node_modules')) return !bundledGate.has(name)
    // Une seconde copie peut devenir un lien physique que pnpm ne rétablit pas.
    if (name.startsWith('packages/dsh-gate/')) return true
    if (commands.has(name)) return false
    return /(?:^|\/)(?:test|tests|__tests__|fixtures|coverage|release|scripts)\//.test(name)
      || /\.tmp-|(?:^|\/)preview-panel\.html$|\.(?:test|spec)\.[cm]?[jt]sx?$|\.tgz$/.test(name)
  })
  if (excluded.length || missing.length) {
    throw new Error([
      excluded.length && 'fichiers interdits (' + excluded.length + ') : ' + excluded.slice(0, 5).join(', '),
      missing.length && 'fichiers manquants : ' + missing.join(', '),
    ].filter(Boolean).join(' / '))
  }
  // #57 : contrôle post-pack — les liens relatifs des guides packagés doivent
  // résoudre DANS l'arbre du tarball (pas du dépôt). Un lien vers un fichier non
  // packagé = lien mort à l'installation (sonde #57 : gates/default.json).
  const mdReports = [...files]
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ path: name, text: readFileSync(join(ROOT, name), 'utf8') }))
  const brokenLinks = findBrokenLinks(mdReports, [...files])
  if (brokenLinks.length) {
    throw new Error('liens relatifs cassés (' + brokenLinks.length + ') : ' + brokenLinks.slice(0, 3).map((b) => b.file + ' → ' + b.target).join('; '))
  }
  console.log('PASS Contenu npm, ' + files.size + ' fichiers')
} catch (error) {
  console.log('FAIL Contenu npm, ' + error.message)
  process.exitCode = 1
}
