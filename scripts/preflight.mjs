// Exécuter les contrôles de publication. --fast omet les injections et l’essai sur GitHub.
import { spawnSync } from 'node:child_process'
import { expectedCount, checkDocClaims, annotationFor } from './preflight-modes.mjs'
import { acquireGate } from './gate-lock.mjs'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// L’import depuis les tests n’exécute pas la commande. Sans import.meta.main, comparer les chemins réels.
// Un chemin impossible à résoudre doit déclencher les contrôles pour éviter une réussite sans exécution.
export function resolveIsMain({
  mainFlag,
  moduleUrl,
  argv1,
  realpath = (path) => realpathSync.native(path),
}) {
  if (typeof mainFlag === 'boolean') return mainFlag
  if (!argv1) return true
  const toPath = (value) => {
    const text = String(value)
    return /^file:\/\//i.test(text) ? fileURLToPath(text) : resolvePath(text)
  }
  try {
    const self = realpath(toPath(moduleUrl))
    const entry = realpath(toPath(argv1))
    return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry
  } catch {
    return true
  }
}

export const IS_MAIN = resolveIsMain({
  mainFlag: import.meta.main,
  moduleUrl: import.meta.url,
  argv1: process.argv[1],
})

// Les écarts du profil sont réparables localement. Un fichier absent du dépôt exige une correction de la source.
export function summarizeProfileCheck(out) {
  const text = String(out || '')
  const four = text.match(/manquants (\d+) \/ liens rompus (\d+) \/ obsolètes (\d+) \/ écarts du module de contrôle (\d+)/)
  const targets = text.match(/sources TARGETS absentes (\d+)(?: «([^»\n]*)»)?/)
  const libDir = text.match(/répertoire lib absent (\d+)(?: «([^»\n]*)»)?/)
  const gateSource = text.match(/module de contrôle absent du dépôt (\d+)(?: «([^»\n]*)»)?/)
  const imports = text.match(/imports relatifs manquants (\d+)(?: «([^»\n]*)»)?/)
  const countOf = (match) => (match ? Number(match[1]) : 0)
  const manifest = countOf(targets)
  const libDirMissing = countOf(libDir)
  const gateSourceMissing = countOf(gateSource)
  const importMissing = countOf(imports)
  const repoSideIssues = manifest + libDirMissing + gateSourceMissing + importMissing
  if (!four) {
    return {
      clean: false, drifted: 0, gateDrift: 0, changed: null,
      manifest, libDirMissing, gateSourceMissing, importMissing,
      detail: (text.match(/manquants \d+ \/ liens rompus \d+ \/ obsolètes \d+/) || ['(aucune sortie)'])[0],
    }
  }
  const gateDrift = Number(four[4])
  const drifted = Number(four[1]) + Number(four[2]) + Number(four[3]) + gateDrift
  const changed = gateDrift > 0 ? (text.match(/écarts avec packages\/dsh-gate : ([^—»\n]+)/) || [])[1]?.trim() || null : null
  let detail = `manquants ${four[1]} / liens rompus ${four[2]} / obsolètes ${four[3]}`
  if (gateDrift > 0) detail += ` / écarts du module de contrôle ${four[4]}` + (changed ? ` «${changed}»` : '')
  if (manifest > 0) detail += ` / sources TARGETS absentes ${manifest}` + (targets[2] ? ` «${targets[2]}»` : '')
  if (libDirMissing > 0) detail += ` / répertoire lib absent ${libDirMissing}` + (libDir[2] ? ` «${libDir[2]}»` : '')
  if (gateSourceMissing > 0) detail += ` / module de contrôle absent du dépôt ${gateSourceMissing}` + (gateSource[2] ? ` «${gateSource[2]}»` : '')
  if (importMissing > 0) detail += ` / imports relatifs manquants ${importMissing}` + (imports[2] ? ` «${imports[2]}»` : '')
  if (repoSideIssues > 0) detail += '. Corriger le dépôt avant --repair'
  else if (drifted > 0) detail += '. Exécuter node scripts/sync-profile.mjs --repair'
  return {
    clean: drifted === 0 && repoSideIssues === 0,
    drifted, gateDrift, changed, manifest, libDirMissing, gateSourceMissing, importMissing, detail,
  }
}

if (IS_MAIN) {

// CI : un crash de preflight (plutôt qu'un contrôle en échec) doit aussi devenir
// une annotation lisible — sinon les logs bruts (séquences d'échappement de
// terminal) sont le seul indice et les outils de lecture les refusent. Sans ce
// handler Node sort aussi 1 sur une exception non attrapée — même sémantique,
// plus la visibilité.
process.on('uncaughtException', (error) => {
  if (process.env.GITHUB_ACTIONS === 'true') {
    const stack = String((error && error.stack) || error)
      .split(String.fromCharCode(10)).slice(0, 6).join(' | ')
      .replace(/%/g, '%25').slice(0, 400)
    console.log('::error title=preflight crash::' + stack)
  }
  console.error(error)
  process.exit(1)
})

// Un verrou partagé avec les processus enfants évite des injections de défauts simultanées.
let releaseGate = null
try {
  releaseGate = acquireGate('preflight', { timeoutMs: 600000 })
} catch (error) {
  if (error && error.code === 'GATE_BUSY') {
    console.error('SKIP Autre contrôle en cours (PID ' + (error.owner && error.owner.pid) + '), exécution ignorée (code 3)')
    process.exit(3)
  }
  throw error
}
process.on('exit', () => { try { releaseGate && releaseGate() } catch { /* libération facultative */ } })
const FAST = process.argv.includes('--fast')
// Une PR précède la création du tag. La CI peut reporter ce contrôle après fusion.
const SKIP_MAINTENANCE = process.argv.includes('--no-maintenance')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const rows = []
let lastMark = Date.now()
const record = (name, ok, detail = '', ms = null) => {
  const now = Date.now()
  if (ms === null) ms = now - lastMark
  lastMark = now
  rows.push({ name, ok, detail, ms })
  const tag = ok === 'skip' ? 'SKIP ' : ok ? 'PASS ' : 'FAIL '
  console.log(tag + name.padEnd(33) + ' ' + detail + (ms === null ? '' : '  (' + (ms / 1000).toFixed(1) + 's)'))
  // Visibilité CI : un échec devient aussi une annotation GitHub (lisible via
  // l'API sans les logs bruts pleins de séquences d'échappement).
  if (ok === false && process.env.GITHUB_ACTIONS === 'true') {
    console.log(annotationFor(name, detail))
  }
}

const CHILD_ENV = { ...process.env }
delete CHILD_ENV.DSH_SUPERAGENT_STATE
delete CHILD_ENV.DSH_SUPERAGENT_NO_POLL
delete CHILD_ENV.DSH_SUPERAGENT_TRIGGER
// Les contrôles locaux ne doivent pas échanger avec les forges.
CHILD_ENV.DSH_SUPERAGENT_OFFLINE = '1'
CHILD_ENV.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
const tryRun = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: CHILD_ENV, ...opts })

{
  const res = tryRun('node', ['--test', 'test/*.test.mjs'], { maxBuffer: 16 * 1024 * 1024 })
  const out = String(res.stdout || '') + String(res.stderr || '')
  const tests = (out.match(/# tests (\d+)/) || out.match(/ℹ tests (\d+)/) || [])[1]
  const pass = (out.match(/# pass (\d+)/) || out.match(/ℹ pass (\d+)/) || [])[1]
  const fail = (out.match(/# fail (\d+)/) || out.match(/ℹ fail (\d+)/) || [])[1]
  const skipped = (out.match(/# skipped (\d+)/) || out.match(/ℹ skipped (\d+)/) || [])[1]
  record('Tests unitaires', res.status === 0 && Number(tests) > 0 && Number(pass) > 0 && fail === '0', `${pass ?? '?'}/${tests ?? '?'} réussis, ${fail ?? '?'} échecs, ${skipped ?? '?'} ignorés`)
  if (res.status !== 0) {
    // NB : le motif porte sur la ligne DÉJÀ trimée (pas d'indentation) — l'ancien
    // motif «  AssertionError » (2 espaces) ne matchait jamais après trim() et les
    // détails d'assertion/erreur n'étaient ni dans ce détail, ni dans les annotations.
    const failed = out.split(String.fromCharCode(10)).filter((line) => /^(✖|not ok |AssertionError|ℹ fail |Error|fatal:|Command failed|expected:|actual:)/.test(line.trim()))
    console.log('--- Détail des échecs (40 lignes maximum) ---')
    for (const line of failed.slice(0, 40)) console.log('  ' + line.trim())
    // CI : les noms d'échec deviennent des annotations (lisibles via l'API).
    if (process.env.GITHUB_ACTIONS === 'true') {
      for (const line of failed.slice(0, 10)) console.log(annotationFor('Échec du test', line.trim()))
    }
    if (failed.length === 0) console.log('  Échec sans diagnostic reconnu. Voici les 40 dernières lignes.')
    if (failed.length === 0) for (const line of out.trim().split(String.fromCharCode(10)).slice(-40)) console.log('  ' + line)
    const lines = out.split(String.fromCharCode(10))
    const firstFailure = lines.findIndex((line) => /^(✖|not ok )/.test(line.trim()))
    if (firstFailure >= 0) {
      console.log('--- Premier échec (100 lignes maximum) ---')
      for (const line of lines.slice(firstFailure, firstFailure + 100)) console.log('  ' + line)
      console.log('--- Fin du premier échec ---')
    }
    console.log('--- Fin des échecs ---')
  }
  const res2 = tryRun('node', ['scripts/audit-readme-tests.mjs', String(tests)], { timeout: 60000 })
  const line2 = (String(res2.stdout || '').trim().split(String.fromCharCode(10)).pop() || 'aucune sortie')
  record('Décompte des tests', res2.status === 0, line2.replace(/^(PASS|FAIL) Décompte des tests du README,\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/audit-test-skips.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL '))
  const warn = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('WARN '))
  record('Tests ignorés visibles', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (warn.length > 0 ? warn[0].replace(/^WARN /, '') : 'Chaque test ignoré a une raison. Aucun retour anticipé.'))
}

{
  const res = tryRun('node', ['scripts/audit-tmp-dirs.mjs'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10))[0] || 'aucune sortie')
  record('Répertoires temporaires', res.status === 0, line.replace(/^(PASS|FAIL) Répertoires temporaires\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/audit-error-hints.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '').split(String.fromCharCode(10))
  const bad = out.filter((line) => line.startsWith('FAIL'))
  const cover = (String(res.stdout || '').match(/PASS (\d+) catégories d’erreurs/) || [])[1]
  record('Conseils en cas d’erreur', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (cover ? cover + ' catégories avec action explicite, 60 caractères maximum' : 'aucune sortie'))
}

{
  const res = tryRun('node', ['scripts/audit-kb-links.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  const count = (out.match(/Renvois vers la base, (\d+)/) || [])[1]
  record('Références à la base', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (count || '?') + ' renvois couvrant tous les comportements essentiels')
}

{
  const res = tryRun('node', ['scripts/audit-react-semantics.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  record('Sémantique React', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : 'Propriétés intactes et clé React isolée, y compris dans les simulations')
}

if (!FAST) {
  const res = tryRun('node', ['scripts/verify-gates.mjs'], { timeout: 180000 })
  const out = String(res.stdout || '')
  const summary = out.match(/^PASS (\d+)\/(\d+) injections détectées/m)
  const coverage = out.match(/^Couverture (\d+\/\d+)/m)
  const ok = res.status === 0 && Number(summary?.[1]) > 0 && summary[1] === summary[2]
  record('Autocontrôle', ok, ok
    ? summary[1] + '/' + summary[2] + ' injections détectées, ' + (coverage?.[1] || '?') + ' contrôles couverts'
    : (out.split('\n').find((l) => l.startsWith('FAIL')) || 'aucune sortie').replace(/^FAIL /, ''))
}

{
  const res = tryRun('node', ['scripts/audit-syntax.mjs'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10)).pop() || 'aucune sortie')
  record('Syntaxe JavaScript', res.status === 0, line.replace(/^(PASS|FAIL) Syntaxe JavaScript\s*/, ''))
}

{
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
  const profileDir = join(home, 'profiles', 'desktop', 'node_modules', pkg.name)
  if (!existsSync(profileDir)) {
    console.log('SKIP Cohérence du profil        aucune installation dans ce profil')
  } else {
    const res = tryRun('node', ['scripts/sync-profile.mjs', '--check'])
    const out = String(res.stdout || '')
    const summary = summarizeProfileCheck(out)
    record('Cohérence du profil', res.status === 0 && summary.clean, summary.detail)
  }
}

{
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8')
  const clientVersion = (client.match(/const CLIENT_VERSION = '([^']+)'/) || [])[1]
  const badge = readme.match(/badge\/version-([0-9.]+)-green/)?.[1]
  const top = (changelog.match(/## \[([0-9.]+)\]/) || [])[1]
  const same = clientVersion === pkg.version && badge === pkg.version && top === pkg.version
  record('Cohérence des versions', same, `${pkg.version} / client ${clientVersion} / badge ${badge} / changelog ${top}`)
}

{
  const res = tryRun('node', ['scripts/audit-routes.mjs'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10))[0] || 'aucune sortie')
  record('Routes HTTP', res.status === 0, line.replace(/^(PASS|FAIL) Routes HTTP\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/audit-pack.mjs'], { timeout: 120000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10))[0] || 'aucune sortie')
  if (res.status === 3) record('Contenu du paquet', 'skip', 'autre contrôle en cours, vérification ignorée')
  else record('Contenu du paquet', res.status === 0, line.replace(/^(PASS|FAIL) Contenu du paquet\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/smoke-mount.mjs', '--json'], { timeout: 60000 })
  let detail = 'sortie illisible'
  let ok = false
  try {
    const data = JSON.parse(String(res.stdout || '{}'))
    ok = res.status === 0 && data.ok === true
    detail = ok
      ? `${data.version} / ${data.tools.length} outils / ${data.routes.length} routes`
      : (data.failure || ('routes absentes : ' + (data.missing || []).join(',')))
  } catch { ok = false }
  record('Montage hors ligne', ok, detail)
}

{
  const res = tryRun('node', ['scripts/check-docs.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  record('Liens internes', res.status === 0, out[1] ? out[1].replace(/^PASS /, '') : 'aucune sortie')
}

{
  const res = tryRun('node', ['scripts/check-rooms.mjs'], { timeout: 60000 })
  const lines = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const bad = lines.filter((line) => line.startsWith('FAIL'))
  record('Frontières des modules', res.status === 0 && bad.length === 0, bad[0] || lines[lines.length - 1] || 'aucune sortie')
}

{
  const res = tryRun('node', ['scripts/verify-concurrency.mjs'], { timeout: 120000 })
  const lines = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const last = lines[lines.length - 1] || ''
  const failedLines = lines.filter((line) => line.startsWith('FAIL'))
  record('Isolation des sessions', res.status === 0 && failedLines.length === 0,
    failedLines.length > 0 ? failedLines[0].trim() : last.replace(/^PASS /, ''))
}

{
  const res = tryRun('node', ['scripts/verify-isolation.mjs'], { timeout: 120000 })
  const lines = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const last = lines[lines.length - 1] || ''
  const failedLines = lines.filter((line) => line.startsWith('FAIL'))
  record('Cycle de vie de l’isolation', res.status === 0 && failedLines.length === 0,
    failedLines.length > 0 ? failedLines[0].trim() : last.replace(/^PASS /, ''))
}

{
  const res = tryRun('node', ['scripts/first-run.mjs', '--check'], { timeout: 60000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  record('Textes du réveil', res.status === 0, res.status === 0 ? (out[0] || '').replace(/^PASS /, '') : 'Régénérez le texte avec node scripts/first-run.mjs --write et relisez les différences.')
}

{
  const res = tryRun('node', ['scripts/render-panel-copy.mjs', '--check'], { timeout: 90000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  record('Textes du panneau', res.status === 0, (res.status === 0 ? out[0] : (out[0] || 'aucune sortie')).replace(/^(PASS|INFO) /, ''))
}

{
  const res = tryRun('node', ['scripts/render-acceptance.mjs', '--check'], { timeout: 60000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const bad = out.filter((line) => line.startsWith('FAIL'))
  record('Liste de recette', res.status === 0 && bad.length === 0, (res.status === 0 ? out[0] : bad[0] || 'aucune sortie').replace(/^PASS /, ''))
}

{
  const res = tryRun('node', ['scripts/render-contract.mjs', '--check'], { timeout: 60000 })
  const out = String(res.stdout || '').trim()
  record('Contrat JSON', res.status === 0, out.replace(/^PASS /, '') || 'aucune sortie')
}

{
  const res = tryRun('node', ['scripts/audit-doc-ordinals.mjs'], { timeout: 30000 })
  const out = String(res.stdout || '')
  const line = (out.split(String.fromCharCode(10)).find((l) => l.startsWith('PASS') || l.startsWith('FAIL')) || 'aucune sortie')
  record('Références aux contrôles', res.status === 0, line.replace(/^(PASS|FAIL) /, ''))

}

{
  const res = tryRun('node', ['scripts/audit-contrast.mjs', '--json'], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
  const base = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/contrast-baseline.json'), 'utf8'))
  if (res.status === 2) {
    const reason = String(res.stderr || '').trim().split('\n')[0]
    record('Contraste', 'skip', reason || 'Mesure indisponible sur cet hôte.')
  } else {
    let report
    try { report = JSON.parse(res.stdout) } catch { /* diagnostic ci-dessous */ }
    const details = []
    const bad = []
    if (![0, 1].includes(res.status)) bad.push('Échec de la mesure de contraste.')
    for (const [theme, label] of [['light', 'clair'], ['dark', 'sombre']]) {
      const row = Array.isArray(report?.summary) && report.summary.find((item) => item.theme === theme)
      if (!Number.isInteger(row?.failGroups) || row.failGroups < 0 || !(row.nodes > 0) || !Array.isArray(report?.violations)) {
        bad.push('Mesure absente ou invalide en thème ' + label)
        continue
      }
      // Une exception de l’hôte vaut au plus un groupe et uniquement dans le thème concerné.
      const inherited = report.violations.some((item) => item.theme === theme && base.inheritedSelectors?.includes(item.selector))
      const count = Math.max(0, row.failGroups - Number(inherited))
      const detail = label + ' ' + count + '/' + base[theme].groups
      details.push(detail)
      if (count > base[theme].groups) bad.push('Dépassement du seuil en thème ' + detail)
    }
    record('Contraste', bad.length === 0, bad[0] || 'Groupes hors seuil après exemptions, ' + details.join(' et '))
  }
}

{
  const res = tryRun('node', ['scripts/audit-docs-all.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  const scanned = (out.match(/Analyse de (\d+) documents/) || [])[1]
  record('Cohérence de la documentation', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (scanned || '?') + ' documents cohérents (outils, routes, versions et chemins)')
}

// Largeur des messages du premier lancement et des sept scénarios de réveil.
{
  const res = tryRun('node', ['scripts/audit-line-length.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const worst = out.match(/Ligne la plus longue : (\d+) caractères/)
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  record('Longueur des lignes', res.status === 0 && bad.length === 0 && Boolean(worst),
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (worst ? worst[1] + ' caractères sur 120' : 'Aucune mesure'))
}

{
  const res = tryRun('node', ['scripts/audit-density.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const worst = out.match(/Maximum observé de (\d+) sections/)
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  record('Densité d’information', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (worst ? 'Maximum de ' + worst[1] + ' sections par page (limite de 6)' : 'aucune sortie'))
}

{
  const res = tryRun('node', ['scripts/audit-claims-consistency.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL'))
  const tools = (out.match(/Outils, (\d+) au total/) || [])[1]
  const routes = (out.match(/Routes, (\d+) routes/) || [])[1]
  record('Identifiants documentés', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].replace(/^FAIL /, '') : (tools || '?') + ' outils / ' + (routes || '?') + ' routes conformes')
}

{
  const res = tryRun('node', ['scripts/audit-kb-claims.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const claims = (out.match(/Confirmations ✅ (\d+) au total/) || [])[1]
  const paths = (out.match(/Chemins cités, (\d+) fichiers/) || [])[1]
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL') || line.includes('État absent dans docs/kb/'))
  record('Sources de la base', res.status === 0 && bad.length === 0,
    bad.length > 0 ? bad[0].trim() : (claims ? claims + ' versions confirmées / ' + (paths || '?') + ' chemins vérifiés' : 'aucune sortie'))
}

{
  const res = tryRun('node', ['scripts/audit-exit-codes.mjs'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10)).pop() || 'aucune sortie')
  record('Codes de sortie', res.status === 0, line.replace(/^(PASS|FAIL) Codes de sortie\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/render-preflight-modes.mjs', '--check'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10)).pop() || 'aucune sortie')
  record('Documentation des modes', res.status === 0, line.replace(/^(PASS|FAIL) Documentation des modes\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/regression-cases.mjs'], { timeout: 180000 })
  const out = String(res.stdout || '')
  const summary = (out.match(/^PASS Injections, (\d+)\/(\d+) défauts détectés\./m) || [])
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL '))
  record('Cas de régression', res.status === 0 && Number(summary[1]) > 0 && summary[1] === summary[2],
    summary.length > 0 ? summary[1] + '/' + summary[2] + ' régressions détectées' : (bad[0] || 'aucune sortie').replace(/^FAIL /, ''))
}

{
  const res = tryRun('node', ['scripts/render-regression-doc.mjs', '--check'], { timeout: 60000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10)).pop() || 'aucune sortie')
  record('Liste des régressions', res.status === 0, line.replace(/^(PASS|FAIL) /, '').trim())
}

{
  const res = tryRun('node', ['scripts/audit-duplicate-copy.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const first = out.trim().split(String.fromCharCode(10))[0] || 'aucune sortie'
  record('Textes dupliqués', res.status === 0 && /^PASS /m.test(out), first)
}

{
  const res = tryRun('node', ['scripts/verify-readme-claims.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL '))
  record('README et comportement', res.status === 0, bad.length > 0 ? bad[0].replace(/^FAIL /, '') : 'README.md')
}

{
  const res = tryRun('node', ['scripts/measure-state.mjs', '20'], { timeout: 60000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const last = out[out.length - 1] || 'aucune sortie'
  record('Taille de la réponse du panneau', res.status === 0, last.replace(/^(PASS|FAIL)\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/measure-growth.mjs', '30'], { timeout: 180000 })
  const out = String(res.stdout || '').trim().split(String.fromCharCode(10))
  const last = out[out.length - 1] || 'aucune sortie'
  record('Croissance de l’état', res.status === 0, last.replace(/^(PASS|FAIL)\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/audit-preview.mjs'], { timeout: 120000 })
  const line = (String(res.stdout || '').trim().split(String.fromCharCode(10))[0] || 'aucune sortie')
  record('Aperçu dans les deux thèmes', res.status === 0, line.replace(/^(PASS|FAIL) Aperçu dans les deux thèmes\s*/, ''))
}

{
  const res = tryRun('node', ['scripts/audit-promises.mjs'], { timeout: 60000 })
  const out = String(res.stdout || '')
  const miss = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL '))
  record('Règles des outils', res.status === 0, miss.length > 0 ? miss[0].replace(/^FAIL /, '') : 'Toutes les règles documentées ont une description correspondante')
}

{
  const res = tryRun('node', ['scripts/audit-glossary.mjs'], { timeout: 90000 })
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('  ') && line.trim())
  const termCount = (out.match(/Glossaire français : (\d+) entrées/) || [])[1]
  record('Glossaire', res.status === 0,
    bad.length > 0
      ? 'Termes absents des exemples affichés : ' + bad.map((l) => l.trim()).join(' / ')
      : 'Glossaire conforme' + (termCount ? ' (' + termCount + ' termes)' : ''))
}

{
  const res = tryRun('node', ['scripts/ui-audit.mjs', '--json'])
  let score = 0
  let failed = []
  try {
    const data = JSON.parse(String(res.stdout || '{}'))
    score = data.score || 0
    failed = (data.results || []).filter((r) => !r.ok).map((r) => r.name)
  } catch { failed = ['résultat de ui-audit illisible'] }
  record('Audit de l’interface', res.status === 0 && score === 100,
    `${score}/100` + (failed.length ? ' (échecs : ' + failed.join(', ') + ')' : ''))
}

if (FAST) {
  console.log('SKIP Observation dans DSH              mode rapide')
} else if (process.env.DSH_SMOKE_HOST !== '1') {
  console.log('SKIP Observation dans DSH              activer avec DSH_SMOKE_HOST=1 et gh connecté')
} else {
  // Seul ce scénario explicitement demandé peut interroger GitHub.
  // Le script vérifie lui-même la connexion et décrit toute omission.
  const env = { ...CHILD_ENV, DSH_SUPERAGENT_OFFLINE: '0' }
  const res = tryRun('node', ['scripts/smoke-observe.mjs'], { timeout: 180000, env })
  const out = String(res.stdout || '')
  if (res.status === 0 && out.startsWith('SKIP ')) {
    console.log('SKIP Observation dans DSH             ' + out.trim().slice(5))
  } else {
    const okCount = (out.match(/^OK /gm) || []).length
    const badCount = (out.match(/^FAIL /gm) || []).length
    record('Observation dans DSH', res.status === 0 && okCount > 0 && badCount === 0, okCount + ' réussites / ' + badCount + ' échecs (hôte simulé, GitHub connecté)')
  }
}

{
  const args = []
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    try {
      if (!process.env.GITHUB_EVENT_PATH) throw new Error('GITHUB_EVENT_PATH absent pour la pull request')
      const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
      const number = Number(event && event.pull_request && event.pull_request.number)
      const repo = event && event.repository && event.repository.full_name
      if (!Number.isInteger(number) || number <= 0 || !repo) throw new Error('numéro de PR ou dépôt absent')
      args.push('--pr', String(number), '--repo', String(repo))
    } catch (error) {
      record('Attribution des contributions', false, 'événement de PR illisible : ' + String((error && error.message) || error))
    }
  }
  if (!rows.some((row) => row.name === 'Attribution des contributions')) {
    const res = tryRun('node', ['scripts/check-pr-attribution.mjs', ...args], { timeout: 120000 })
    const out = (String(res.stdout || '') + String(res.stderr || '')).trim()
    if (out.startsWith('SKIP')) {
      console.log(out.replace(/^SKIP /, 'SKIP Attribution des contributions '))
    } else {
      if (res.status !== 0 && out) console.log(out)
      record('Attribution des contributions', res.status === 0, out.split(String.fromCharCode(10))[0] || `exit ${res.status}`)
    }
  }
}

if (SKIP_MAINTENANCE) {
  console.log('SKIP Cohérence de la livraison                        --no-maintenance (avant création du tag)')
} else {
  const res = tryRun('node', ['scripts/check-maintenance.mjs'])
  const out = String(res.stdout || '')
  const bad = out.split(String.fromCharCode(10)).filter((line) => line.startsWith('FAIL ')).map((l) => l.slice(5).split('  ')[0])
  record('Cohérence de la livraison', res.status === 0, res.status === 0 ? 'Version, tag, journal et badge concordants' : 'Écarts : ' + bad.join(', '))
}

{
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
  const profileDir = join(home, 'profiles', 'desktop', 'node_modules', pkg.name)
  const envFacts = {
    profile: existsSync(profileDir),
    pr: process.env.GITHUB_EVENT_NAME === 'pull_request',
    maintenance: !SKIP_MAINTENANCE,
    smokeHost: rows.some((row) => row.name === 'Observation dans DSH'),
  }
  const expectedFor = (fast) => expectedCount({ fast, ...envFacts })
  const expected = expectedFor(FAST)
  const bad = []
  // Contrôle croisé : le comptage à l'exécution doit matcher le catalogue —
  // sinon le catalogue a dérivé de l'implémentation (contrôle ajouté/supprimé
  // sans mettre CHECKS à jour) → « total réellement faux » côté catalogue.
  const actual = rows.length + 1
  if (actual !== expected) {
    bad.push('dérive catalogue : ' + (FAST ? '--fast' : 'complet') + ' → ' + actual + " contrôles à l'exécution, catalogue " + expected + ' — mettre à jour CHECKS (scripts/preflight-modes.mjs)')
  }
  const docs = ['docs/verification-dsh.fr.md', 'AGENTS.md', 'README.md']
  for (const rel of docs) {
    let text = ''
    try { text = readFileSync(join(ROOT, rel), 'utf8') } catch { continue }
    for (const problem of checkDocClaims({ rel, text, expectedFast: expectedFor(true), expectedFull: expectedFor(false) })) {
      bad.push(problem)
    }
  }
  record('Nombre de contrôles publié', bad.length === 0,
    bad.length === 0
      ? 'Catalogue conforme (' + expected + ' contrôles, mode ' + (FAST ? 'rapide' : 'complet') + ', profil=' + envFacts.profile + ' pr=' + envFacts.pr + ' maintenance=' + envFacts.maintenance + ')'
      : bad.slice(0, 3).join(', '))
}

const failures = rows.filter((r) => !r.ok)
{
  const slowest = rows.filter((row) => typeof row.ms === 'number').sort((a, b) => b.ms - a.ms).slice(0, 3)
  if (slowest.length > 0) {
    console.log('Contrôles les plus longs : ' + slowest.map((row) => row.name + ' ' + (row.ms / 1000).toFixed(1) + 's').join(' / '))
  }
}
console.log('---')
const skipped = rows.filter((row) => row.ok === 'skip')
console.log(
  failures.length > 0
    ? `${failures.length} échec(s)`
    : skipped.length > 0
      ? `${rows.length - skipped.length} contrôles réussis, ${skipped.length} ignorés`
      : `${rows.length} contrôles réussis`,
)
if (failures.length > 0) process.exit(1)
}
