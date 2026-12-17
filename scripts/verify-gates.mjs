// Injecter un défaut temporaire, exiger un échec du contrôle associé et rétablir les sources.
// Exécuter le script sur une copie de travail isolée pendant toute la durée des injections.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
// Issue #62 : mécanique de sauvegarde/restauration extraite dans un module testable.
import { makeRecoverer } from './lib-gate-recover.mjs'
// Issue #61 : profil jetable pour l'injection d'import rompu (indépendance du profil installé).
import { withDisposableProfile, makeDisposableProfile, runProfileCheck, classifyProfileCheck } from './lib-profile-inject-check.mjs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const coverage = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'gate-coverage.json'), 'utf8'))
const preflightSrc = readFileSync(join(root, 'scripts', 'preflight.mjs'), 'utf8')
const allChecks = [...new Set([...preflightSrc.matchAll(/record\('([^']+)'/g)].map((m) => m[1]))]
const timings = []
const run = (args) => {
  const started = Date.now()
  try {
    const env = { ...process.env, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_UPDATE_OFFLINE: '1' }
    const out = execFileSync('node', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    timings.push({ args: args.join(' '), ms: Date.now() - started })
    return { code: 0, out }
  } catch (error) {
    timings.push({ args: args.join(' '), ms: Date.now() - started })
    return { code: error.status ?? 1, out: String(error.stdout || '') + String(error.stderr || '') }
  }
}

// Conserver les contenus originaux sur disque pour les restaurer si le processus s’interrompt avant le finally.
const RECOVER_DIR = join(root, '.gate-recover-verify')
const RECOVER_MANIFEST = join(RECOVER_DIR, 'manifest.json')
const recover = makeRecoverer({ root, recoverDir: RECOVER_DIR })
const WATCHED = [
  "README.md",
  "client.js",
  "package.json",
  "lib/server-copy.js",
  "lib/index.js",
  "lib/redact.js",
  "lib/wake-text.js",
  "scripts/preflight.mjs",
  "scripts/render-preview.mjs",
  "test/fixtures/contract-stability.json",
  "docs/kb/zz-injected-claim.md",
  "docs/zz-injected-link.md",
  "docs/zz-injected-tool.md",
  "test/zz-injected-tmp.test.mjs"
]

// Issue #62 : snapshot/persist/restoreAll vivent dans scripts/lib-gate-recover.mjs
// (mkdirSync importé, échecs signalés, empreintes `injected` tracées, conflits explicites).

// Comparer les fichiers au manifeste de la tentative précédente avant de reprendre les injections.
function restoreSnapshot(files, { force = false } = {}) {
  // Un fichier d’injection créé entre-temps par un tiers doit aussi être préservé.
  const safe = { ...files }
  const conflicts = []
  for (const [file, entry] of Object.entries(files)) {
    if (force || entry.existed || !existsSync(join(root, file))) continue
    if (readFileSync(join(root, file), 'utf8') !== entry.injected) {
      conflicts.push(file)
      delete safe[file]
    }
  }
  const result = recover.restoreAll(safe, { force })
  result.conflicted.push(...conflicts)
  if (result.conflicted.length > 0) recover.persist(files)
  return result
}

if (existsSync(RECOVER_MANIFEST)) {
  try {
    const prev = JSON.parse(readFileSync(RECOVER_MANIFEST, "utf8"))
    const res = restoreSnapshot(prev.files, { force: process.env.SUPERAGENT_GATE_FORCE_RECOVER === "1" })
    if (res.conflicted.length > 0) {
      console.error("FAIL Exécution interrompue. Ces fichiers ont changé depuis et restent intacts.")
      for (const rel of res.conflicted) console.error("  " + rel)
      console.error("  Pour forcer la restauration après vérification, relancer avec SUPERAGENT_GATE_FORCE_RECOVER=1.")
      process.exit(1)
    }
    if (res.restored > 0) console.log("Restauration après interruption de " + res.restored + " fichiers.")
  } catch (error) {
    if (error && error.code === "ENOENT") { /* aucun fichier à récupérer */ } else { throw error }
  }
}

const GATE_SNAPSHOT = recover.snapshot(WATCHED)
for (const [file, entry] of Object.entries(GATE_SNAPSHOT)) {
  if (file.includes('zz-injected-') && entry.existed) throw new Error('Fichier de test déjà présent : ' + file)
}
recover.persist(GATE_SNAPSHOT)
const relativePath = (path) => relative(root, path).replaceAll('\\', '/')
function inject(path, value) {
  const name = relativePath(path)
  const entry = GATE_SNAPSHOT[name]
  if (!entry) throw new Error('Fichier absent du manifeste : ' + name)
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null
  if (current !== entry.original && (entry.injected === null || current !== entry.injected)) throw new Error('Source modifiée pendant le contrôle : ' + name)
  recover.markInjected(GATE_SNAPSHOT, name, value)
  writeFileSync(path, value)
}
function restore(path) {
  const name = relativePath(path)
  const entry = GATE_SNAPSHOT[name]
  if (!entry?.injected) return
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null
  if (current === entry.original) return
  if (current !== entry.injected) throw new Error('Conflit de restauration : ' + name)
  if (entry.existed) writeFileSync(path, entry.original)
  else unlinkSync(path)
}
process.on('exit', () => {
  const { conflicted } = restoreSnapshot(GATE_SNAPSHOT)
  if (conflicted.length) {
    console.error('FAIL Conflits de restauration : ' + conflicted.join(', '))
    process.exitCode = 1
  }
})

const results = []
const record = (name, detected, detail) => {
  results.push({ name, detected, detail })
  console.log((detected ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''))
}

{
  const cases = [['README.md', /\d+(?=\s+tests unitaires)/]]
  const caught = cases.map(([name, pattern]) => {
    const path = join(root, name)
    const original = readFileSync(path, 'utf8')
    try {
      const expected = original.match(pattern)?.[0]
      if (!expected) return false
      const broken = original.replace(pattern, '9999')
      inject(path, broken)

      const res = run(['scripts/audit-readme-tests.mjs', expected])
      return res.code !== 0 && res.out.includes('FAIL ') && res.out.includes(name + ' : 9999')
    } finally {
      restore(path)
    }
  })
  record('Décompte des tests (total incorrect)', caught.every(Boolean), 'README.md')
}

{
  const path = join(root, 'docs', 'kb', 'zz-injected-claim.md')
  try {
    inject(path, '# Fiche de test\n\n## État de mise en œuvre\n✅ 9.9.9\n')
    const res = run(['scripts/audit-kb-claims.mjs'])
    record('Sources de la base (version inventée)', res.code !== 0 && /9\.9\.9/.test(res.out))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'docs', 'zz-injected-link.md')
  try {
    inject(path, '# Injection de test\n\nVoir le [document absent](nope-not-here.md).\n')
    const res = run(['scripts/check-docs.mjs'])
    record('Liens internes (lien rompu)', res.code !== 0 && /nope-not-here\.md/.test(res.out))
  } finally {
    restore(path)
  }
}

// Modifier le texte visible du bouton, en laissant intact son attribut aria-label.
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace("}, 'Tout suspendre') : null", "}, 'Tout suspendre (mutation)') : null")
    inject(path, mutated)

    const res = run(['scripts/render-panel-copy.mjs', '--check'])
    record('Textes du panneau (libellé modifié)', mutated !== original && res.code !== 0 && res.out.includes('FAIL docs/textes-interface.fr.md'))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace(/const CLIENT_VERSION = '[^']+'/, "const CLIENT_VERSION = '0.0.1'")
    inject(path, mutated)
    const res = run(['--test', 'test/meta.test.mjs'])
    record('Cohérence des versions (version incorrecte)', mutated !== original && res.code !== 0 && /CLIENT_VERSION/.test(res.out))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace("path: '/session-superagent/trace'", "path: '/session-superagent/zzz'")
    inject(path, mutated)
    const res = run(['--test', '--test-name-pattern=Convergence de la surface des routes', 'test/routes.test.mjs'])
    record('Routes HTTP (chemin modifié dans le test)', mutated !== original && res.code !== 0 && res.out.includes('/session-superagent/zzz'))
  } finally {
    restore(path)
  }
}

// Le panneau Décisions doit refuser sept sections supplémentaires en français.
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  const anchor = '}, judge, timeline) : null,'
  const name = 'Densité d’information (ajout de sept sections)'
  if (original.split(anchor).length !== 2) {
    record(name, false, 'Point d’injection du panneau Décisions introuvable ou ambigu.')
  } else {
    const sections = Array.from({ length: 7 }, (_, index) =>
      "h(Section, { key: 'density-" + index + "', title: 'Balise de densité' })")
    const injected = original.replace(anchor, '}, judge, timeline, ' + sections.join(', ') + ') : null,')
    try {
      inject(path, injected)
      const res = run(['scripts/audit-density.mjs'])
      const failures = res.out.split('\n').filter((line) => line.startsWith('FAIL '))
      const caught = failures.some((line) => line.startsWith('FAIL fr/judge ') && line.includes(' > 6 : ') && line.includes('Balise de densité'))
      record(name, res.code !== 0 && caught, 'fr/judge')
    } finally {
      restore(path)
    }
  }
}

{
  const path = join(root, 'test', 'fixtures', 'contract-stability.json')
  const original = readFileSync(path, 'utf8')
  try {
    const data = JSON.parse(original)
    data.watch_status.root.zzzInjected = 'stable'
    inject(path, JSON.stringify(data, null, 2) + String.fromCharCode(10))
    const res = run(['scripts/render-contract.mjs', '--check'])
    record('Contrat JSON (champ inventé)', res.code !== 0)
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'lib', 'server-copy.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace('(Commande gh introuvable. Vérifiez le PATH.)',
      '(Commande gh introuvable. Vérifiez la présence du répertoire des exécutables dans la variable PATH.)')
    inject(path, mutated)
    const res = run(['scripts/audit-error-hints.mjs'])
    record('Conseils en cas d’erreur (conseil trop long)', mutated !== original && res.code !== 0 && res.out.includes('FAIL nogh'))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'docs', 'zz-injected-tool.md')
  try {
    inject(path, '# Injection de test' + String.fromCharCode(10) + String.fromCharCode(10) + 'Appeler `watch_nonexistent_tool`.' + String.fromCharCode(10))
    const res = run(['scripts/audit-docs-all.mjs'])
    record('Cohérence de la documentation (outil inconnu)', res.code !== 0 && /watch_nonexistent_tool/.test(res.out))
  } finally {
    restore(path)
  }
}

// La modification d’un titre doit invalider l’exemple en français.
{
  const path = join(root, 'lib', 'wake-text.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace('[Pourquoi ces éléments]', '[Titre modifié]')
    inject(path, mutated)

    const res = run(['scripts/first-run.mjs', '--check'])
    record('Textes du réveil (titre modifié)', mutated !== original && res.code !== 0 && res.out.includes('FAIL docs/exemple-reveil.fr.md'))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'lib', 'redact.js')
  const original = readFileSync(path, 'utf8')
  try {
    inject(path, original + String.fromCharCode(10) + 'const broken = (' + String.fromCharCode(10))
    const res = run(['scripts/audit-syntax.mjs'])
    record('Syntaxe JavaScript (expression incomplète)', res.code !== 0)
  } finally {
    restore(path)
  }
}

withDisposableProfile(root, (home) => {
  // Construire le profil sur les sources saines. --repair refuse les imports
  // rompus avant toute écriture, ce qui empêcherait le scénario d'atteindre --check.
  makeDisposableProfile({ root, home })
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  const missingModule = './zz-not-here.js'
  try {
    const broken = original + "\nimport '" + missingModule + "'\n"
    inject(path, broken)

    const { code, out } = runProfileCheck({ root, home })
    const verdict = classifyProfileCheck(code, out)
    const detected = code === 2 && verdict === 'broken-import' && out.includes('index.js -> ' + missingModule)
    record('Cohérence du profil (import introuvable)', detected, 'verdict=' + verdict + ' code=' + code)
  } finally {
    restore(path)
  }
})

// Le contrôle doit détecter une ligne trop longue dans le réveil.
{
  const path = join(root, 'lib', 'wake-text.js')
  const original = readFileSync(path, 'utf8')
  try {
    const broken = original.replace("[Critères d'achèvement]", "[Critères d'achèvement]" + 'Texte trop long. '.repeat(20))
    inject(path, broken)

    const res = run(['scripts/audit-line-length.mjs'])
    record('Longueur des lignes (ligne trop longue)', broken !== original && res.code !== 0 && res.out.includes('FAIL Longueur'))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    const broken = original.replace("badgeOn: { color: 'var(--dsw-alias-state-success-primary)' }", "badgeOn: { color: '#1a7f37' }")
    inject(path, broken)

    const res = run(['scripts/ui-audit.mjs'])
    record('Audit de l’interface (couleur fixe)', broken !== original && res.code !== 0)
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'test', 'zz-injected-tmp.test.mjs')
  try {
    inject(path, [
      "import test from 'node:test'",
      "import { mkdtempSync } from 'node:fs'",
      "import { tmpdir } from 'node:os'",
      "import { join } from 'node:path'",
      "test('x', () => { mkdtempSync(join(tmpdir(), 'zhuli-zz-')) })",
    ].join(String.fromCharCode(10)) + String.fromCharCode(10))
    const res = run(['scripts/audit-tmp-dirs.mjs'])
    record('Répertoires temporaires (répertoire non nettoyé)', res.code !== 0)
  } finally {
    restore(path)
  }
}

// Pour npm pack, vérifier le diagnostic propre à chaque défaut.
{
  const path = join(root, 'package.json')
  const original = readFileSync(path, 'utf8')
  const manifest = JSON.parse(original)
  const cases = [
    { overrides: { files: [...manifest.files, 'test'] }, reason: 'fichiers interdits', file: 'test/' },
    { overrides: { bundleDependencies: [] }, reason: 'fichiers manquants', file: 'node_modules/@mycf711/dsh-gate/lib/display-fr.js' },
    { overrides: { bundleDependencies: [...manifest.bundleDependencies, '@deepseek-ai/schemastery'] }, reason: 'fichiers interdits', file: 'node_modules/@deepseek-ai/' },
  ]
  try {
    const detected = cases.map(({ overrides, reason, file }) => {
      inject(path, JSON.stringify({ ...manifest, ...overrides }, null, 2) + '\n')
      const res = run(['scripts/audit-pack.mjs'])
      return res.code === 1 && res.out.includes(reason) && res.out.includes(file)
    })
    record('Contenu du paquet (tests inclus, traduction absente, dépendance superflue)', detected.every(Boolean), detected.map((ok) => ok ? 'PASS' : 'FAIL').join(' / '))
  } finally {
    restore(path)
  }
}

// Retirer toutes les occurrences du marqueur clair (panneau et fenêtre).
{
  const path = join(root, 'scripts', 'render-preview.mjs')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replaceAll('Thème clair', 'Thème modifié')
    inject(path, mutated)

    const res = run(['scripts/audit-preview.mjs'])
    record('Aperçu dans les deux thèmes (thème absent)', mutated !== original && res.code !== 0 && res.out.includes('FAIL Aperçu des thèmes'))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'scripts', 'preflight.mjs')
  const original = readFileSync(path, 'utf8')
  try {
    inject(path, original + String.fromCharCode(10) + "record('Contrôle fictif', true, 'sans explication')" + String.fromCharCode(10))
    const res = run(['scripts/render-acceptance.mjs', '--check'])
    record('Liste de recette (contrôle non documenté)', res.code !== 0 && /Contrôle fictif/.test(res.out))
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace("path: '/session-superagent/trace'", "path: '/session-superagent/zz-injected'")
    inject(path, mutated)
    const res = run(['scripts/audit-routes.mjs'])
    record('Routes HTTP (chemin modifié)', mutated !== original && res.code !== 0)
  } finally {
    restore(path)
  }
}

{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const injected = original.replace(/export function apply\(ctx[^)]*\) \{/, (signature) => signature + String.fromCharCode(10) + "  throw new Error('Échec volontaire du montage')")
    if (injected === original) throw new Error('La signature de apply a changé. Injection impossible.')
    inject(path, injected)
    const res = run(['scripts/smoke-mount.mjs', '--json'])
    record('Montage hors ligne (exception dans apply)', res.code !== 0 && res.out.includes('Échec volontaire du montage'))
  } finally {
    restore(path)
  }
}

{
  const slowest = timings.slice().sort((a, b) => b.ms - a.ms).slice(0, 5)
  console.log('---')
  console.log('Injections les plus longues : ' + slowest.map((item) => item.ms + 'ms ' + item.args.split(' ').pop()).join(' / '))
}

// Compter séparément les contrôles effectivement couverts, les exemptions et les cas restant à vérifier.
const covered = new Set(coverage.covered)
const exempt = coverage.exempt || {}
const notCovered = allChecks.filter((name) => !covered.has(name) && !exempt[name])
console.log('---')
console.log('Couverture ' + allChecks.filter((name) => covered.has(name)).length + '/' + allChecks.length + ' contrôles avec injection')
const exemptNames = allChecks.filter((name) => exempt[name])
console.log('Exemptions : ' + exemptNames.length + ' (' + exemptNames.map((n) => n + ' : ' + exempt[n]).join(' / ') + ')')
if (notCovered.length > 0) console.log('Contrôles sans injection : ' + notCovered.join(', '))
const suspect = Object.entries(coverage.suspect || {})
if (suspect.length > 0) {
  console.log('Les résultats sont inchangés après injection. Vérification manuelle nécessaire.')
  for (const [name, why] of suspect) console.log('  ' + name + ' — ' + why)
}

const failed = results.filter((item) => !item.detected)
console.log('---')
if (failed.length > 0) {
  console.log('FAIL ' + failed.length + '/' + results.length + ' injections non détectées. Vérifier les contrôles correspondants.')
  process.exitCode = 1
} else {
  console.log('PASS ' + results.length + '/' + results.length + ' injections détectées')
}
