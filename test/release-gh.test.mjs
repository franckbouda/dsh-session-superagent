// Régression #23 — release-gh.mjs doit échouer (exit ≠ 0) quand la création
// d'une release est refusée, et distinguer un vrai échec d'une course (la
// release existe déjà → skipped, idempotence).
//
// Bug d'origine : le `catch` autour de `gh release create` se contentait de
// journaliser stderr — le script finissait en exit 0 avec releases:0. Une
// automatisation de publication croyait la release publiée alors qu'elle
// n'existait pas.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

const SCRIPT = new URL('../scripts/release-gh.mjs', import.meta.url).pathname
const VERSION = '9.9.9'

function fakeGh(opts) {
  return '#!/usr/bin/env node\n' + [
    'const args = process.argv.slice(2)',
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
    'process.exit(0)',
  ].join('\n')
}

function setup(opts = {}) {
  const root = tempDir('relgh-')
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const git = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git(['init', '-q', '-b', 'main'])
  if (opts.withOrigin !== false) {
    git(['init', '-q', '--bare', join(root, 'origin.git')])
    git(['remote', 'add', 'origin', join(root, 'origin.git')])
  }
  git(['config', 'user.email', 'test@example.invalid'])
  git(['config', 'user.name', 'test'])
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'x', version: VERSION }, null, 2))
  writeFileSync(join(repo, 'CHANGELOG.md'), '## [' + VERSION + '] - 2026-12-09\n\n- corps de release\n')
  git(['add', '-A'])
  git(['commit', '-qm', 'init'])
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), fakeGh(opts), { mode: 0o755 })
  return { root, repo, bin }
}

function runScript(repo, bin) {
  const res = spawnSync(process.execPath, [SCRIPT, '--latest'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + ':' + process.env.PATH },
  })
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
