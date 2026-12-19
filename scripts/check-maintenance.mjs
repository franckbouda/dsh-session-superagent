#!/usr/bin/env node
// Contrôles de publication adaptés du projet magpie-plugin-scaffold.
// Vérifier le journal, le tag, la documentation et les versions du code livré.
// Usage : node scripts/check-maintenance.mjs [--json] [--pending-release]
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const JSON_OUT = process.argv.includes('--json')
// #136 : mode « publication en attente » pour un candidat LOCAL non tagué. Avant la fusion
// (tag pas encore créé), `--pending-release` applique la même détente ③④ qu'en CI : le tag
// manquant est un état intermédiaire normal, pas un échec. Les autres contrôles (version,
// CHANGELOG, badge, MAINTENANCE) restent exigés. Le contrôle COMPLET (③④ stricts) se fait
// après la création du tag (étape 4 de UPDATING.md).
const PENDING_RELEASE = process.argv.includes('--pending-release')
const run = (cmd, argv) => {
  try { return execFileSync(cmd, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } catch (error) { return String(error.stdout || '').trim() }
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = pkg.version
const tag = 'v' + version
const changelog = readFileSync('CHANGELOG.md', 'utf8')
const readme = readFileSync('README.md', 'utf8')
const serverSrc = readFileSync('lib/index.js', 'utf8')
const clientSrc = readFileSync('client.js', 'utf8')

const results = []
const check = (name, ok, detail) => results.push({ name, ok, detail })

// Version documentée dans le journal.
const hasSection = new RegExp('^## \\[' + version.replace(/\./g, '\\.') + '\\]', 'm').test(changelog)
check('Version présente dans le journal', hasSection, hasSection ? version : 'Section manquante ## [' + version + ']')

// La première version doit être celle du paquet.
const firstHeading = (changelog.match(/^## \[(\d+\.\d+\.\d+)\]/m) || [])[1]
check('Dernière version du journal', firstHeading === version, 'Journal : ' + (firstHeading || '(aucune)') + ', package.json : ' + version)

// L’absence du tag distant peut être transitoire au moment du push.
const tags = new Set(run('git', ['tag', '-l']).split('\n').filter(Boolean))
const remoteTags = tags.has(tag) && process.env.DSH_SUPERAGENT_OFFLINE !== '1'
  ? run('git', ['ls-remote', '--tags', 'origin']).split('\n')
  : []
const hasRemote = remoteTags.some((line) => line.trim().endsWith('refs/tags/' + tag) || line.includes('refs/tags/' + tag + '^{}'))
// Appliquer la même règle au tag et à son commit. Un tag existant doit toujours être résolu.
const isCI = process.env.CI === 'true' || process.env.CI === '1'
const pendingRelease = !tags.has(tag) && (isCI || PENDING_RELEASE)
const PENDING_REASON = 'Publication en attente, état intermédiaire autorisé en CI ou avec --pending-release.'

// Un clone superficiel sans historique de tags ne permet pas de confirmer une publication en attente.
const shallowCheckout = run('git', ['rev-parse', '--is-shallow-repository']) === 'true'
const blindCheckout = isCI && !tags.has(tag) && shallowCheckout && tags.size === 0
const effectivePending = pendingRelease && !blindCheckout
const BLIND_REASON = 'Clone superficiel sans tag. Réglez fetch-depth à 0 dans ci.yml.'

check(
  'Tag Git de la version courante',
  tags.has(tag) || effectivePending,
  tags.has(tag)
    ? (hasRemote ? tag : tag + ' présent en local, présence distante non confirmée.')
    : (blindCheckout ? BLIND_REASON
      : (effectivePending ? PENDING_REASON : 'Tag absent : ' + tag + '. Consultez UPDATING.md avant d’utiliser scripts/release-gh.mjs.'))
)

// Un tag peut exister tout en désignant autre chose qu’un commit.
const tagSha = tags.has(tag) ? run('git', ['rev-parse', '--verify', tag + '^{commit}']) : ''
check('Tag lié à un commit', /^[0-9a-f]{40}$/.test(tagSha) || effectivePending,
  tagSha ? tagSha.slice(0, 8)
    : (blindCheckout ? BLIND_REASON : (effectivePending ? PENDING_REASON : 'Commit introuvable')))

// Comparer le paquet, le badge du README, le client et le serveur.
const badge = readme.match(/version-(\d+\.\d+\.\d+)-green\.svg/)?.[1]
const serverV = (serverSrc.match(/SERVER_VERSION = '([^']+)'/) || [])[1]
const clientV = (clientSrc.match(/CLIENT_VERSION = '([^']+)'/) || [])[1]
const consistent = [badge, serverV, clientV].every((v) => v === version)
check('Versions du badge, du serveur et du client', consistent, 'package=' + version + ' badge=' + (badge || '?') + ' server=' + (serverV || '?') + ' client=' + (clientV || '?'))

// Vérifier les fichiers exécutés après installation du paquet. Les scripts de recette locaux sont exclus.
const CODE_PATHS = [
  'lib/',
  'bin/',
  'client.js',
  'ui-host-primitives.js',
  'ui-orbit-popover.js',
  'cordis.patch.yml',
  'packages/dsh-gate/lib/',
  'packages/dsh-gate/bin/',
  'packages/dsh-gate/gates/',
]
const since = tags.has(tag) ? run('git', ['diff', '--name-only', tag + '..HEAD', '--', ...CODE_PATHS]) : ''
const dirtyFiles = since.split('\n').filter(Boolean)
const dirty = dirtyFiles.length
check(
  // Toute modification du code livré depuis le dernier tag exige une nouvelle version (#70).
  'Code livré inchangé depuis le tag courant',
  dirty === 0,
  dirty === 0
    ? 'Aucune modification dans le plugin ou dans la dépendance dsh-gate.'
    : dirty + ' fichier(s) modifié(s). Préparez une nouvelle version selon UPDATING.md. ' + dirtyFiles.slice(0, 5).join(' / ') + (dirty > 5 ? ' …' : ''),
)

// La version publiée sur npm peut encore se propager. Comparer uniquement la version de référence.
{
  const doc = 'MAINTENANCE.md'
  try {
    const text = readFileSync(doc, 'utf8')
    const line = text.split('\n').find((l) => /^\s*\|\s*Version de référence\s*\|/i.test(l))
    if (!line) {
      results.push({
        name: 'Version de référence',
        ok: false,
        detail: 'MAINTENANCE.md : aucune ligne « Version de référence » — champ de référence absent',
      })
    } else {
      // Version de référence = premier x.y.z de la ligne (préfixe v autorisé).
      const m = line.match(/v?(\d+\.\d+\.\d+)/)
      const ref = m ? m[1] : null
      results.push({
        name: 'Version de référence',
        ok: ref === version,
        detail: ref === version
          ? 'MAINTENANCE.md : version de référence ' + ref + ' = package.json'
          : 'MAINTENANCE.md : version de référence ' + (ref || '(introuvable)') + ' ≠ package.json ' + version,
      })
    }
  } catch {
    results.push({ name: 'Version de référence', ok: true, detail: 'MAINTENANCE.md absent, contrôle ignoré.' })
  }
}
const failed = results.filter((r) => !r.ok)
if (JSON_OUT) {
  console.log(JSON.stringify({ version, results }, null, 2))
} else {
  for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + '  ' + r.detail)
  console.log(failed.length ? '\n' + failed.length + ' incohérence(s) à corriger avant publication' : '\nContrôles de publication réussis : ' + results.length)
}
if (failed.length) process.exitCode = 1
