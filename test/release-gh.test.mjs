// Régression #23 — release-gh.mjs doit échouer (exit ≠ 0) quand la création
// d'une release est refusée, et distinguer un vrai échec d'une course (la
// release existe déjà → skipped, idempotence).
//
// Bug d'origine : le `catch` autour de `gh release create` se contentait de
// journaliser stderr — le script finissait en exit 0 avec releases:0. Une
// automatisation de publication croyait la release publiée alors qu'elle
// n'existait pas.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

const SCRIPT = new URL('../scripts/release-gh.mjs', import.meta.url).pathname
const VERSION = '9.9.9'

function fakeCli(name, script) {
  return '#!/usr/bin/env node\n' + [
    'const args = process.argv.slice(2)',
    'require("node:fs").appendFileSync("cli.log", JSON.stringify([' + JSON.stringify(name) + ', ...args]) + "\\n")',
    ...script,
    'console.error("Unexpected command", args); process.exit(1)',
  ].join('\n')
}

function fakeGh(opts) {
  return fakeCli('gh', [
    'const mode = ' + JSON.stringify(opts.ghMode || 'ok'),
    'const existing = ' + JSON.stringify(opts.existingReleases || []),
    'if (args[0] === "release" && args[1] === "list") {',
    '  console.log(JSON.stringify(existing.map((tagName) => ({ tagName }))))',
    '  process.exit(0)',
    '}',
    'if (args[0] === "release" && args[1] === "create") {',
    '  if (mode === "deny" || mode === "deny-but-exists") { console.error("HTTP 403: Resource not accessible by integration"); process.exit(1) }',
    '  console.log("https://example.invalid/releases/1")',
    '  process.exit(0)',
    '}',
    'if (args[0] === "release" && args[1] === "view") {',
    '  if (mode === "deny-but-exists") { console.log(JSON.stringify({ tagName: args[2] })); process.exit(0) }',
    '  console.error("could not find the requested release"); process.exit(1)',
    '}',
  ])
}

function fakeGit(opts) {
  return fakeCli('git', [
    'if (args[0] === "ls-remote" || args[0] === "push") process.exit(' + (opts.withOrigin === false ? '1' : '0') + ')',
    'if (args[0] === "log") { console.log("a".repeat(40)); process.exit(0) }',
    'if (args[0] === "tag") process.exit(0)',
  ])
}

function setup(opts = {}) {
  const root = tempDir('relgh-')
  const repo = join(root, 'repo')
  mkdirSync(repo)
  mkdirSync(join(repo, 'notes'))
  const versions = opts.versions || [VERSION]
  writeFileSync(join(repo, 'CHANGELOG.md'), versions.map(version => '## [' + version + ']\n\n- corps de release\n').join('\n'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, 'node'))
  writeFileSync(join(bin, 'git'), fakeGit(opts), { mode: 0o755 })
  writeFileSync(join(bin, 'gh'), fakeGh(opts), { mode: 0o755 })
  return { root, repo, bin }
}

function runScript(repo, bin, args = ['--latest']) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: repo,
    encoding: 'utf8',
    // Seuls Node et les deux CLI factices sont accessibles.
    env: { PATH: bin, TMPDIR: join(repo, 'notes') },
  })
  assert.ifError(res.error)
  if (!res.stdout) return { status: res.status, stdout: res.stdout, stderr: res.stderr }
  // Le script imprime le JSON puis éventuellement une ligne « 新建 release: … ».
  const start = res.stdout.indexOf('{')
  let depth = 0
  let end = -1
  let inStr = false
  let esc = false
  for (let i = start; i < res.stdout.length; i += 1) {
    const ch = res.stdout[i]
    if (esc) { esc = false; continue }
    if (ch === '\\') { esc = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === '{') depth += 1
    else if (ch === '}') { depth -= 1; if (depth === 0) { end = i; break } }
  }
  const report = JSON.parse(res.stdout.slice(start, end + 1))
  return { status: res.status, report, stderr: res.stderr }
}

test.after(() => { /* les répertoires temp sont dans tmpdir — nettoyage OS */ })

test('#23 : refus de création → exit ≠ 0 + failedReleases记账', () => {
  const { root, repo, bin } = setup({ ghMode: 'deny' })
  try {
    const { status, report } = runScript(repo, bin)
    assert.equal(status, 1, 'un refus de création doit sortir en code 1')
    assert.deepEqual(report.failedReleases, ['v' + VERSION])
    assert.equal(report.releases, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#23 : refus + la release existe (course) → skipped, exit 0', () => {
  const { root, repo, bin } = setup({ ghMode: 'deny-but-exists' })
  try {
    const { status, report } = runScript(repo, bin)
    assert.equal(status, 0, 'la course résolue par release view est idempotente')
    assert.equal(report.skipped, 1)
    assert.equal(report.releases, 0)
    assert.equal(report.failedReleases, undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#23 : succès → releases:1, exit 0', () => {
  const { root, repo, bin } = setup({ ghMode: 'ok' })
  try {
    const { status, report } = runScript(repo, bin)
    assert.equal(status, 0)
    assert.equal(report.releases, 1)
    // #22 : la cible résolue (fork) est affichée — vérifiable avec le faux gh.
    assert.equal(report.repo, 'franckbouda/dsh-session-superagent')
    assert.deepEqual(report.failedReleases, undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#23 : release préexistante → skipped:1, exit 0 (idempotence)', () => {
  const { root, repo, bin } = setup({ existingReleases: ['v' + VERSION] })
  try {
    const { status, report } = runScript(repo, bin)
    assert.equal(status, 0)
    assert.equal(report.skipped, 1)
    assert.equal(report.releases, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#23 : échec push tag → exit 1 + failedTags (T28 M3 préservé)', () => {
  const { root, repo, bin } = setup({ ghMode: 'ok', withOrigin: false })
  try {
    const { status, report } = runScript(repo, bin)
    assert.equal(status, 1, 'un tag non poussé doit sortir en code 1')
    assert.deepEqual(report.failedTags, ['v' + VERSION])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function readCalls(repo) {
  const log = join(repo, 'cli.log')
  return existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)) : []
}

for (const flag of ['--limit', '--max-create']) {
  test('#135 : ' + flag + ' absent de valeur ou invalide → aucune commande', () => {
    const invalidArgs = [
      [flag],
      [flag, '--latest'],
      ...['', ' ', 'typo', '0', '-1', '0.5', '1.5', 'Infinity', '1e3', '0x10', '9007199254740992'].map(value => [flag, value]),
      [flag + '=1'],
      [flag, '1', flag, 'typo'],
      ['--dry-run', flag, 'typo'],
    ]
    for (const args of invalidArgs) {
      const { root, repo, bin } = setup()
      try {
        const result = runScript(repo, bin, args)
        const invocation = JSON.stringify(args)
        assert.equal(readCalls(repo).length, 0, invocation + ' ne doit appeler ni git ni gh')
        assert.deepEqual(readdirSync(join(repo, 'notes')), [], invocation)
        assert.equal(result.status, 1, invocation)
        assert.equal(result.stdout, '', invocation)
        assert.match(result.stderr, new RegExp(flag + '.*entier'), invocation)
      } finally { rmSync(root, { recursive: true, force: true }) }
    }
  })
}

for (const { name, args, expected } of [
  { name: '--limit coupe la fenêtre avant les créations', args: ['--limit', '2'], expected: ['v9.9.8'] },
  { name: '--max-create ne compte pas les releases existantes', args: ['--max-create', '2'], expected: ['v9.9.8', 'v9.9.7'] },
  { name: '--max-create reste dans la fenêtre de --limit', args: ['--limit', '2', '--max-create', '2'], expected: ['v9.9.8'] },
  { name: 'sans les deux options, tout le changelog est parcouru', args: [], expected: ['v9.9.8', 'v9.9.7', 'v9.9.6'] },
]) {
  test('#135 : ' + name, () => {
    const { root, repo, bin } = setup({ versions: [VERSION, '9.9.8', '9.9.7', '9.9.6'], existingReleases: ['v' + VERSION] })
    try {
      const { status, report } = runScript(repo, bin, args)
      assert.equal(status, 0)
      const created = readCalls(repo)
        .filter(([cli, group, cmd]) => cli === 'gh' && group === 'release' && cmd === 'create')
        .map(([, , , tag]) => tag)
      assert.deepEqual(created, expected)
      assert.equal(report.releases, expected.length)
      assert.equal(report.skipped, 1)
      assert.equal(report.tags, expected.length + 1)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}
