// Issue #6 — tests hors-ligne du rapport de sync amont (fonctions pures +
// cas inversés, conformément à AGENTS.md : code pur = tests + cas inversés).
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseCompare, extractHardcodedStrings, markInFork, buildReport, renderReport,
  DEFAULT_UPSTREAM_URL, validateRegistry, classifyChanges,
} from '../scripts/sync-upstream.mjs'

test('parseCompare : normalise le payload GitHub compare', () => {
  const c = parseCompare({
    status: 'behind', ahead_by: 2, behind_by: 5,
    commits: [{ sha: 'abc123def456', commit: { message: 'feat: x\n\ncorps' } }],
    files: [{ filename: 'lib/a.js', status: 'modified', additions: 3, deletions: 1 }],
  })
  assert.equal(c.status, 'behind')
  assert.equal(c.behindBy, 5)
  assert.equal(c.aheadBy, 2)
  assert.equal(c.commits[0].sha, 'abc123def456')
  assert.equal(c.commits[0].message, 'feat: x', 'message = première ligne')
  assert.equal(c.files[0].filename, 'lib/a.js')
  assert.equal(c.files[0].additions, 3)
})

test('parseCompare : cas inversés — payload vide/cassé ne jette jamais', () => {
  for (const bad of [null, undefined, {}, 'nope', []]) {
    const c = parseCompare(bad)
    assert.equal(c.behindBy, 0)
    assert.deepEqual(c.commits, [])
    assert.deepEqual(c.files, [])
  }
})

// Le plan supplémentaire Unicode échappait à l’ancienne plage de détection.
const han = String.fromCodePoint(0x20000)

test('extractHardcodedStrings : littéraux Han avec numéros de ligne (3 styles de quotes)', () => {
  const src = [
    `const a = '${han}'`,
    `const b = 'plain ascii'`,
    `const c = "${han} double"`,
    'const d = `' + han + ' backtick`',
    `const e = ''`,
    `function f() { return 'ok' }`,
  ].join('\n')
  const out = extractHardcodedStrings(src)
  assert.deepEqual(out.map((s) => s.text), [han, han + ' double', han + ' backtick'])
  assert.deepEqual(out.map((s) => s.line), [1, 3, 4])
})

test('extractHardcodedStrings : cas inversés — source vide/cassée', () => {
  assert.deepEqual(extractHardcodedStrings(''), [])
  assert.deepEqual(extractHardcodedStrings(null), [])
  assert.deepEqual(extractHardcodedStrings(42), [])
})

test('markInFork : chaîne identique côté fork → inFork ; modifiée côté fork → false', () => {
  const strings = extractHardcodedStrings(`const a = '${han}'\nconst b = '${han} amont'`)
  const fork = `const a = '${han}'\nconst b = 'autre chose'`
  const marked = markInFork(strings, fork)
  assert.equal(marked[0].inFork, true, 'identique côté fork')
  assert.equal(marked[1].inFork, false, 'modifié côté fork')
})

test('markInFork : cas inversés — entrées cassées', () => {
  assert.deepEqual(markInFork(null, 'x'), [])
  assert.deepEqual(markInFork([], null), [])
})

test('buildReport : le résumé compte fichiers/chaînes/sans-conflit', () => {
  const report = buildReport({
    behindBy: 1, aheadBy: 11,
    commits: [{ sha: 'abc1234567', message: 'feat: y' }],
    fileReports: [
      { filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: han, inFork: true }] },
      { filename: 'lib/y.js', status: 'added', strings: [{ line: 1, text: han + ' y', inFork: false }] },
    ],
  })
  assert.equal(report.summary.filesChanged, 2)
  assert.equal(report.summary.hardcodedStrings, 2)
  assert.equal(report.summary.translatableWithoutConflict, 1)
})

test('renderReport : behind=0 → « Aucun nouveau changement à examiner »', () => {
  const text = renderReport(buildReport({ behindBy: 0 }))
  assert.ok(text.includes('Aucun nouveau changement à examiner'))
})

test('renderReport : behind>0 → liens de revue sans contenu externe', () => {
  const report = buildReport({
    behindBy: 2, aheadBy: 0,
    commits: [{ sha: 'abc1234567890', message: 'feat: z' }],
    fileReports: [{ filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: han, inFork: true }] }],
  })
  const text = renderReport(report)
  assert.ok(text.includes('abc1234'))
  assert.ok(text.includes('/commit/abc1234567890'))
  assert.ok(!text.includes(han))
  assert.ok(text.includes('PR humaine'))
})

test('DEFAULT_UPSTREAM_URL pointe vers le vrai amont', () => {
  assert.equal(DEFAULT_UPSTREAM_URL, 'https://github.com/MYCF711/dsh-session-superagent.git')
})

// ── #56 : runReport sur de vrais dépôts — chemins Unicode/espaces ────────────
// Bug d'origine : `git diff --name-status` sans `-z` subit core.quotepath —
// les chemins non-ASCII sortent échappés en octal (« \344\270\255… »), le
// `git show HEAD:<chemin échappé>` échoue et le catch avale l'erreur
// (strings: [] silencieusement). Les renommages vers un nom Unicode
// perdaient en plus la comparaison fork (ancien chemin jamais essayé).
import { execFileSync, spawnSync } from 'node:child_process'
import { rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { join, resolve } from 'node:path'
import { runReport } from '../scripts/sync-upstream.mjs'

test('#56 : chemins Unicode/espaces — lecture réelle, renommage comparé sur les deux chemins', async () => {
  const root = tempDir('syncup-')
  const fork = join(root, 'fork')
  const upstream = join(root, 'upstream')
  const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const initRepo = (cwd) => {
    mkdirSync(cwd, { recursive: true })
    git(['init', '-q', '-b', 'main'], cwd)
    git(['config', 'user.email', 't@example.invalid'], cwd)
    git(['config', 'user.name', 'test'], cwd)
  }
  try {
    initRepo(fork)
    writeFileSync(join(fork, 'π.js'), "const a = '" + han + " fork'\n")
    writeFileSync(join(fork, 'with space.js'), "const b = '" + han + " espace fork'\n")
    writeFileSync(join(fork, 'plain.js'), "const c = 'ASCII only'\n")
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork init'], fork)

    git(['clone', '-q', fork, upstream])
    // Le clone ne copie PAS la config locale du fork — sans identité ici,
    // `git commit` échoue sur les runners sans identité globale (« empty ident
    // name not allowed » en CI ; masqué en local par le ~/.gitconfig du dev).
    git(['config', 'user.email', 't@example.invalid'], upstream)
    git(['config', 'user.name', 'test'], upstream)
    writeFileSync(join(upstream, 'π.js'), "const a = '" + han + " source'\n")
    git(['add', '-A'], upstream)
    git(['commit', '-qm', 'upstream modifie unicode'], upstream)
    writeFileSync(join(upstream, 'Λ.js'), "const d = '" + han + " nouveau amont'\n")
    git(['add', '-A'], upstream)
    git(['commit', '-qm', 'upstream ajoute unicode'], upstream)
    git(['mv', 'with space.js', 'espace Ω.js'], upstream)
    git(['commit', '-qm', 'upstream renomme'], upstream)
    git(['rm', '-q', 'plain.js'], upstream)
    git(['commit', '-qm', 'upstream supprime'], upstream)

    git(['remote', 'add', 'upstream', upstream], fork)
    const report = await runReport({ cwd: fork, argv: ['--upstream', upstream, '--branch', 'main'] })

    const byName = new Map(report.files.map((f) => [f.filename, f]))
    // 1. Les chemins sortent bruts (pas échappés en octal, pas de guillemets).
    assert.ok(byName.has('π.js'), 'le chemin Unicode doit être brut : ' + report.files.map((f) => f.filename).join(','))
    assert.ok(byName.has('Λ.js'), 'le chemin Unicode ajouté doit être brut')
    assert.ok(byName.has('espace Ω.js'), 'le chemin renommé (espace + Unicode) doit être brut')
    assert.ok(report.files.every((f) => !f.filename.includes('\\3') && !f.filename.startsWith('"')), 'aucun chemin échappé/quotté')

    // 2. M : chaînes amont lues, inFork false (le fork a l'ancienne version).
    const modified = byName.get('π.js')
    assert.equal(modified.status, 'M')
    assert.deepEqual(modified.strings.map((s) => s.text), [han + ' source'])
    assert.equal(modified.strings[0].inFork, false)

    // 3. A : nouveau fichier Unicode lu.
    const added = byName.get('Λ.js')
    assert.deepEqual(added.strings.map((s) => s.text), [han + ' nouveau amont'])
    assert.equal(added.strings[0].inFork, false)

    // 4. R : le fork garde l'ANCIEN chemin — la comparaison doit l'essayer
    //    (contenu identique → inFork true). Pré-fix : HEAD:<nouveau> absent → false.
    const renamed = byName.get('espace Ω.js')
    assert.match(renamed.status, /^R/)
    assert.deepEqual(renamed.strings.map((s) => s.text), [han + ' espace fork'])
    assert.equal(renamed.strings[0].inFork, true, 'le fork a le même contenu sous l\'ancien chemin')

    // 5. D : suppression amont — rien à lire, strings vides.
    const deleted = byName.get('plain.js')
    assert.equal(deleted.status, 'D')
    assert.deepEqual(deleted.strings, [])

    // 6. Total cohérent : 1 (M) + 1 (A) + 1 (R) + 0 (D).
    assert.equal(report.summary.hardcodedStrings, 3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("#56/incident-CI : détection de renommage forcée même si l'environnement git porte diff.renames=false", async () => {
  const root = tempDir('syncup-renames-')
  const fork = join(root, 'fork')
  const upstream = join(root, 'upstream')
  const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  try {
    mkdirSync(fork, { recursive: true })
    git(['init', '-q', '-b', 'main'], fork)
    git(['config', 'user.email', 't@example.invalid'], fork)
    git(['config', 'user.name', 'test'], fork)
    writeFileSync(join(fork, 'with space.js'), "const b = '" + han + " espace fork'\n")
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork init'], fork)
    git(['clone', '-q', fork, upstream])
    // Identité dans upstream (le clone ne copie pas la config locale — cf. test #56).
    git(['config', 'user.email', 't@example.invalid'], upstream)
    git(['config', 'user.name', 'test'], upstream)
    git(['mv', 'with space.js', 'espace Ω.js'], upstream)
    git(['commit', '-qm', 'upstream renomme'], upstream)
    git(['remote', 'add', 'upstream', upstream], fork)

    // Environnement CI simulé : config globale diff.renames=false.
    const fakeGlobal = join(root, 'gitconfig-noren')
    writeFileSync(fakeGlobal, '[diff]\n\trenames = false\n')
    const prev = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = fakeGlobal
    try {
      const report = await runReport({ cwd: fork, argv: ['--upstream', upstream, '--branch', 'main'] })
      const renamed = report.files.find((f) => f.filename === 'espace Ω.js')
      assert.ok(renamed, 'le renommage doit remonter au rapport')
      assert.match(renamed.status, /^R/, 'détection forcée : R même avec diff.renames=false (régression CI)')
      assert.deepEqual(renamed.strings.map((s) => s.text), [han + ' espace fork'])
      assert.equal(renamed.strings[0].inFork, true, 'le fork a le contenu sous lANCIEN chemin')
    } finally {
      if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = prev
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ── #125 : --upstream explicite respecté même si un remote « upstream » existe ──────────
test('#125 : --upstream explicite vers un second dépôt SANS la branche → erreur claire (pas « zéro retard »)', async () => {
  const root = tempDir('syncup125-')
  const fork = join(root, 'fork')
  const repoA = join(root, 'repoA')   // remote « upstream » préexistant (le fork y est à jour)
  const repoB = join(root, 'repoB')   // second dépôt local, SANS la branche « main »
  const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const initRepo = (cwd) => { mkdirSync(cwd, { recursive: true }); git(['init', '-q', '-b', 'main'], cwd); git(['config', 'user.email', 't@example.invalid'], cwd); git(['config', 'user.name', 'test'], cwd) }
  try {
    initRepo(fork)
    writeFileSync(join(fork, 'a.js'), 'x')
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork'], fork)
    // repoA : clone du fork → le fork est à jour avec repoA (zéro retard vs repoA).
    git(['clone', '-q', fork, repoA])
    git(['config', 'user.email', 't@example.invalid'], repoA)
    git(['config', 'user.name', 'test'], repoA)
    git(['remote', 'add', 'upstream', repoA], fork)   // remote « upstream » préexistant → repoA
    // repoB : second dépôt local vide (git init, aucun commit → pas de branche « main »).
    initRepo(repoB)
    // SANS le fix : --upstream ignoré → comparaison vs repoA → « zéro retard » trompeur.
    // AVEC le fix : --upstream explicite → repoB, sans branche main → erreur claire.
    const report = await runReport({ cwd: fork, argv: ['--upstream', repoB, '--branch', 'main'] })
    assert.ok(report.error, 'branche absente sur le --upstream explicite → report.error renseigné (pas un faux « zéro retard »)')
    assert.ok(String(report.error).length > 0, 'le message erreur est non vide')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#125 : --upstream explicite vers un dépôt AVEC la branche (différent du remote « upstream ») → la comparaison utilise cette url', async () => {
  const root = tempDir('syncup125b-')
  const fork = join(root, 'fork')
  const repoA = join(root, 'repoA')   // remote « upstream » préexistant (fork à jour → 0 retard)
  const repoB = join(root, 'repoB')   // second dépôt, 1 commit en AVANCE du fork
  const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const initRepo = (cwd) => { mkdirSync(cwd, { recursive: true }); git(['init', '-q', '-b', 'main'], cwd); git(['config', 'user.email', 't@example.invalid'], cwd); git(['config', 'user.name', 'test'], cwd) }
  try {
    initRepo(fork)
    writeFileSync(join(fork, 'a.js'), 'x')
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork'], fork)
    git(['clone', '-q', fork, repoA])
    git(['config', 'user.email', 't@example.invalid'], repoA)
    git(['config', 'user.name', 'test'], repoA)
    git(['remote', 'add', 'upstream', repoA], fork)
    // repoB : clone du fork + 1 commit → repoB en avance (le fork est en retard vs repoB).
    git(['clone', '-q', fork, repoB])
    git(['config', 'user.email', 't@example.invalid'], repoB)
    git(['config', 'user.name', 'test'], repoB)
    writeFileSync(join(repoB, 'b.js'), 'y')
    git(['add', '-A'], repoB)
    git(['commit', '-qm', 'repoB avance'], repoB)
    // SANS le fix : --upstream ignoré → comparaison vs repoA → behind 0. AVEC le fix → repoB → behind 1.
    const report = await runReport({ cwd: fork, argv: ['--upstream', repoB, '--branch', 'main'] })
    assert.equal(report.behindBy, 1, 'la comparaison utilise repoB (--upstream explicite), pas repoA → 1 commit de retard')
    assert.equal(report.error, null, 'pas erreur (repoB a la branche main)')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Lot 2. La commande et le lecteur de registre travaillent sur des clones locaux.
const script = resolve('scripts/sync-upstream.mjs')
const initial = JSON.parse(readFileSync(resolve('scripts/suivi-amont.json'), 'utf8'))
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function commit(cwd, message, files) {
  for (const [file, content] of Object.entries(files)) writeFileSync(join(cwd, file), content + '\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-qm', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function fixture() {
  const root = tempDir('suivi-')
  const fork = join(root, 'fork')
  const upstream = join(root, 'amont')
  const identify = (cwd) => {
    git(cwd, 'config', 'user.email', 'test@example.invalid')
    git(cwd, 'config', 'user.name', 'Camille')
  }
  git(root, 'init', '-q', '-b', 'main', fork)
  identify(fork)
  const baseSha = commit(fork, 'origine', { 'base.md': 'base' })
  git(root, 'clone', '-q', fork, upstream)
  identify(upstream)
  const registry = { ...initial, baseSha, reviewedSha: baseSha, entries: [] }
  const registryPath = join(root, 'registre.json')
  const save = () => writeFileSync(registryPath, JSON.stringify(registry))
  save()
  const output = join(root, 'sortie')
  const summary = join(root, 'résumé.md')
  function run(...args) {
    writeFileSync(summary, '')
    const before = readFileSync(registryPath, 'utf8')
    const result = spawnSync(process.execPath, [script, ...args, '--upstream', upstream, '--branch', 'main',
      '--registry', registryPath, '--output-dir', output, '--json'], {
      cwd: fork, env: { ...process.env, GITHUB_STEP_SUMMARY: summary }, encoding: 'utf8',
    })
    assert.equal(result.stderr, '', 'aucune erreur Git brute dans les journaux')
    const report = JSON.parse(result.stdout)
    assert.equal(readFileSync(registryPath, 'utf8'), before, 'le registre reste en lecture seule')
    assert.deepEqual(JSON.parse(readFileSync(join(output, 'rapport.json'), 'utf8')), report)
    const markdown = readFileSync(join(output, 'rapport.md'), 'utf8')
    assert.equal(markdown, readFileSync(summary, 'utf8'))
    assert.equal(result.status, report.error ? 1 : 0)
    return { report, markdown }
  }
  return { root, fork, upstream, registry, save, registryPath, output, run }
}

test('registre initial complet, contrôles des SHA, des doublons et des décisions', () => {
  const registry = validateRegistry(initial)
  assert.equal(registry.entries.length, 16)
  assert.equal(registry.reviewedSha, 'e6e2b1b0fb84463c21cc93ced3804ed4ccd0d352')
  assert.deepEqual(registry.entries.find((note) => note.pr === 218).coauthors, ['yingyiyang', 'Thy3634'])
  for (const invalid of [{ decision: 'fusion automatique' }, { reason: '' }, { sha: 'xxx' }, { dependencies: [registry.reviewedSha] }]) {
    const changes = structuredClone(registry)
    Object.assign(changes.entries[0], invalid)
    assert.throws(() => validateRegistry(changes), /Décision amont/)
  }
  assert.throws(() => validateRegistry({ ...registry, entries: [...registry.entries, registry.entries[0]] }), /en double/)
  assert.throws(() => validateRegistry({ ...registry, entries: registry.entries.slice(0, -1) }), /dernier SHA/)
  assert.deepEqual(classifyChanges(['lib/gitlab.js', 'test/auth.test.mjs']), ['sécurité', 'forges'])
  assert.deepEqual(classifyChanges(['inconnu']), ['à classer'])
})

test('CLI : échec de collecte explicite, JSON non vide et résumé sans faux succès', () => {
  const { run, root, upstream } = fixture()
  git(upstream, 'branch', '-m', 'autre')
  for (const args of [[], ['--upstream', join(root, 'amont-indisponible')]]) {
    const { report, markdown } = run(...args)
    assert.equal(report.status, 'collection-error')
    assert.equal(report.observedSha, null)
    assert.match(markdown, /Collecte impossible/)
    assert.doesNotMatch(markdown, /Aucun nouveau changement/)
    assert.ok(!JSON.stringify(report).includes(root))
  }
})

test('CLI : registre illisible, JSON invalide ou lacunaire, attribution incohérente', () => {
  const { upstream, registry, registryPath, save, run } = fixture()
  writeFileSync(registryPath, '{')
  assert.match(run().report.error, /JSON invalide/)
  const first = commit(upstream, 'première modification', { 'a.txt': 'a' })
  registry.reviewedSha = commit(upstream, 'seconde modification', { 'b.txt': 'b' })
  const note = { ...initial.entries[0], author: 'Camille', pr: null, sha: registry.reviewedSha }
  registry.entries = [note]
  save()
  const { report } = run()
  assert.equal(report.status, 'partial')
  assert.match(report.error, /tous les commits/)
  registry.entries.unshift({ ...note, author: 'Autre', sha: first })
  save()
  assert.match(run().report.error, /attribution incorrecte/)
})

test('CLI : pas de nouveauté après examen, même si les historiques divergent', () => {
  const { upstream, registry, save, run } = fixture()
  registry.reviewedSha = commit(upstream, 'correctif (#12)\n\nCo-authored-by: Noé <noe@example.invalid>', { 'client.js': 'a' })
  registry.entries = [{ ...initial.entries[0], author: 'Camille', coauthors: ['Noé'], pr: 12, sha: registry.reviewedSha }]
  save()
  const { report, markdown } = run()
  assert.equal(report.error, null)
  assert.equal(report.behindBy, 1)
  assert.equal(report.status, 'unchanged')
  assert.match(markdown, /Aucun nouveau changement/)
  assert.equal(report.decisions[0].pullRequest, 'https://github.com/MYCF711/dsh-session-superagent/pull/12')
  assert.equal(report.observedSha, report.reviewedSha)
  const next = commit(upstream, 'suivant (#14)', { 'note.md': 'nouvelle' })
  const pending = run().report
  assert.equal(pending.status, 'changes')
  assert.equal(pending.observedSha, next)
  assert.equal(pending.reviewedSha, report.reviewedSha)
  assert.deepEqual(pending.commits.map((c) => c.sha), [next])
  assert.deepEqual(pending.files.map((f) => f.filename), ['note.md'])
})

test('CLI : surveiller également un historique réécrit après la dernière observation', () => {
  const { upstream, registry, output, run } = fixture()
  const last = commit(upstream, 'première tête', { 'auth.js': 'ancien' })
  assert.equal(run().report.observedSha, last)
  git(upstream, 'checkout', '-qb', 'autre', registry.baseSha)
  const next = commit(upstream, 'autre tête', { 'auth.js': 'nouveau' })
  git(upstream, 'branch', '-f', 'main', next)
  const { report } = run('--previous', join(output, 'rapport.json'))
  assert.equal(report.status, 'rewritten')
  assert.equal(report.previousSha, last)
  assert.equal(report.observedSha, next)
  assert.equal(report.reviewedSha, registry.baseSha)
  assert.match(report.error, /réécrit/)
  assert.match(run('--previous', join(output, 'rapport.json')).report.error, /observation invalide/)
})

test('CLI : un objet amont absent entraîne une analyse partielle et un code non nul', () => {
  const { upstream, run } = fixture()
  git(upstream, 'update-index', '--add', '--cacheinfo', '160000,' + '1'.repeat(40) + ',module')
  git(upstream, 'commit', '-qm', 'pointer vers un module indisponible')
  const { report, markdown } = run()
  assert.equal(report.status, 'partial')
  assert.match(report.error, /Lecture impossible/)
  assert.match(markdown, /Analyse partielle/)
})

test('équivalence : patch repris, tests divergents après annulation, reprise dans l’historique', () => {
  const { fork, upstream, run } = fixture()
  const common = { 'controle.test.mjs': 'test', 'auth.js': 'verification' }
  const first = commit(upstream, 'contrôle (#22)', common)
  commit(fork, 'adaptation identique', common)
  const second = commit(upstream, 'complément', { 'client.js': "const title = '" + han + " valeur-source'" })
  const { report, markdown } = run()
  assert.equal(report.error, null)
  assert.deepEqual(report.commits[0].evidence, { inHistory: false, samePatch: true, sameContent: true, sameTests: true })
  assert.deepEqual(report.commits[1].dependencies, [first])
  assert.equal(report.commits[1].sha, second)
  assert.equal(report.commits[1].decision, null)
  assert.equal(report.commits[1].evidence.sameTests, null)
  assert.match(markdown, /patch équivalent/)
  assert.ok(!JSON.stringify(report).includes('valeur-source'), 'aucun littéral externe dans les artefacts')
  commit(fork, 'modifier le test', { 'controle.test.mjs': 'autre' })
  assert.deepEqual(run().report.commits[0].evidence, { inHistory: false, samePatch: true, sameContent: false, sameTests: false })
  git(fork, 'merge', '-q', '--no-edit', '-s', 'ours', second)
  const integrated = run().report
  assert.equal(integrated.behindBy, 0)
  assert.equal(integrated.status, 'changes', 'un commit intégré reste à examiner')
  assert.equal(integrated.commits[1].evidence.inHistory, true)
  assert.equal(integrated.commits[1].evidence.sameContent, false)
})
