// Issue #6 — tests hors-ligne du rapport de sync amont (fonctions pures +
// cas inversés, conformément à AGENTS.md : code pur = tests + cas inversés).
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseCompare, extractHardcodedStrings, markInFork, buildReport, renderReport,
  DEFAULT_UPSTREAM_URL,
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

test('extractHardcodedStrings : littéraux zh avec numéros de ligne (3 styles de quotes)', () => {
  const src = [
    `const a = '仓库没有新动静'`,
    `const b = 'plain ascii'`,
    `const c = "文案 double"`,
    'const d = `文案 backtick`',
    `const e = ''`,
    `function f() { return 'ok' }`,
  ].join('\n')
  const out = extractHardcodedStrings(src)
  assert.deepEqual(out.map((s) => s.text), ['仓库没有新动静', '文案 double', '文案 backtick'])
  assert.deepEqual(out.map((s) => s.line), [1, 3, 4])
})

test('extractHardcodedStrings : cas inversés — source vide/cassée', () => {
  assert.deepEqual(extractHardcodedStrings(''), [])
  assert.deepEqual(extractHardcodedStrings(null), [])
  assert.deepEqual(extractHardcodedStrings(42), [])
})

test('markInFork : chaîne identique côté fork → inFork ; modifiée côté fork → false', () => {
  const strings = extractHardcodedStrings(`const a = '仓库没有新动静'\nconst b = '文本 amont'`)
  const fork = `const a = '仓库没有新动静'\nconst b = 'autre chose'`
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
      { filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: '文案', inFork: true }] },
      { filename: 'lib/y.js', status: 'added', strings: [{ line: 1, text: '文本', inFork: false }] },
    ],
  })
  assert.equal(report.summary.filesChanged, 2)
  assert.equal(report.summary.hardcodedStrings, 2)
  assert.equal(report.summary.translatableWithoutConflict, 1)
})

test('renderReport : behind=0 → « Rien à syncer »', () => {
  const text = renderReport(buildReport({ behindBy: 0 }))
  assert.ok(text.includes('Rien à syncer'))
})

test('renderReport : behind>0 → commits + chaînes + marqueur [fork]', () => {
  const report = buildReport({
    behindBy: 2, aheadBy: 0,
    commits: [{ sha: 'abc1234567890', message: 'feat: z' }],
    fileReports: [{ filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: '文案', inFork: true }] }],
  })
  const text = renderReport(report)
  assert.ok(text.includes('abc1234'))
  assert.ok(text.includes('lib/x.js'))
  assert.ok(text.includes('[fork]'))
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
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { join } from 'node:path'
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
    writeFileSync(join(fork, '中文文件.js'), "const a = '你好世界 fork'\n")
    writeFileSync(join(fork, 'with space.js'), "const b = '文案 espace fork'\n")
    writeFileSync(join(fork, 'plain.js'), "const c = 'ASCII only'\n")
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork init'], fork)

    git(['clone', '-q', fork, upstream])
    // Le clone ne copie PAS la config locale du fork — sans identité ici,
    // `git commit` échoue sur les runners sans identité globale (« empty ident
    // name not allowed » en CI ; masqué en local par le ~/.gitconfig du dev).
    git(['config', 'user.email', 't@example.invalid'], upstream)
    git(['config', 'user.name', 'test'], upstream)
    writeFileSync(join(upstream, '中文文件.js'), "const a = '你好世界上游'\n")
    git(['add', '-A'], upstream)
    git(['commit', '-qm', 'upstream modifie unicode'], upstream)
    writeFileSync(join(upstream, '新增文件.js'), "const d = '文案 nouveau amont'\n")
    git(['add', '-A'], upstream)
    git(['commit', '-qm', 'upstream ajoute unicode'], upstream)
    git(['mv', 'with space.js', 'espace 中文.js'], upstream)
    git(['commit', '-qm', 'upstream renomme'], upstream)
    git(['rm', '-q', 'plain.js'], upstream)
    git(['commit', '-qm', 'upstream supprime'], upstream)

    git(['remote', 'add', 'upstream', upstream], fork)
    const report = await runReport({ cwd: fork, argv: ['--upstream', upstream, '--branch', 'main'] })

    const byName = new Map(report.files.map((f) => [f.filename, f]))
    // 1. Les chemins sortent bruts (pas échappés en octal, pas de guillemets).
    assert.ok(byName.has('中文文件.js'), 'le chemin Unicode doit être brut : ' + report.files.map((f) => f.filename).join(','))
    assert.ok(byName.has('新增文件.js'), 'le chemin Unicode ajouté doit être brut')
    assert.ok(byName.has('espace 中文.js'), 'le chemin renommé (espace + Unicode) doit être brut')
    assert.ok(report.files.every((f) => !f.filename.includes('\\3') && !f.filename.startsWith('"')), 'aucun chemin échappé/quotté')

    // 2. M : chaînes amont lues, inFork false (le fork a l'ancienne version).
    const modified = byName.get('中文文件.js')
    assert.equal(modified.status, 'M')
    assert.deepEqual(modified.strings.map((s) => s.text), ['你好世界上游'])
    assert.equal(modified.strings[0].inFork, false)

    // 3. A : nouveau fichier Unicode lu.
    const added = byName.get('新增文件.js')
    assert.deepEqual(added.strings.map((s) => s.text), ['文案 nouveau amont'])
    assert.equal(added.strings[0].inFork, false)

    // 4. R : le fork garde l'ANCIEN chemin — la comparaison doit l'essayer
    //    (contenu identique → inFork true). Pré-fix : HEAD:<nouveau> absent → false.
    const renamed = byName.get('espace 中文.js')
    assert.match(renamed.status, /^R/)
    assert.deepEqual(renamed.strings.map((s) => s.text), ['文案 espace fork'])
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
    writeFileSync(join(fork, 'with space.js'), "const b = '文案 espace fork'\n")
    git(['add', '-A'], fork)
    git(['commit', '-qm', 'fork init'], fork)
    git(['clone', '-q', fork, upstream])
    // Identité dans upstream (le clone ne copie pas la config locale — cf. test #56).
    git(['config', 'user.email', 't@example.invalid'], upstream)
    git(['config', 'user.name', 'test'], upstream)
    git(['mv', 'with space.js', 'espace 中文.js'], upstream)
    git(['commit', '-qm', 'upstream renomme'], upstream)
    git(['remote', 'add', 'upstream', upstream], fork)

    // Environnement CI simulé : config globale diff.renames=false.
    const fakeGlobal = join(root, 'gitconfig-noren')
    writeFileSync(fakeGlobal, '[diff]\n\trenames = false\n')
    const prev = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = fakeGlobal
    try {
      const report = await runReport({ cwd: fork, argv: ['--upstream', upstream, '--branch', 'main'] })
      const renamed = report.files.find((f) => f.filename === 'espace 中文.js')
      assert.ok(renamed, 'le renommage doit remonter au rapport')
      assert.match(renamed.status, /^R/, 'détection forcée : R même avec diff.renames=false (régression CI)')
      assert.deepEqual(renamed.strings.map((s) => s.text), ['文案 espace fork'])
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
