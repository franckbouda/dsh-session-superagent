// résolution des chemins d’installation/dépôt de verify-panel-chromium.mjs (correctif 0.10.8 : on vérifiait l’ancienne installation, chemin temporaire local codé en dur).
//
// incident : le script écrivait en dur `D:/DeepSeek Harness/Desktop/resources/app.asar`. L’hôte est depuis
// `Desktop-0.2.2-rc.1`, ce banc « Chromium réel + React/primitives installés » vérifiait les anciennes ressources frontend ;
// et la racine du dépôt avait encore un repli vers `.tmp-issue9-push-…` local.
//
// on teste ici la sonde --print-paths (résout sans lancer le navigateur), donc sans dépendre d’ego-browser.
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'verify-panel-chromium.mjs')

const HARNESSES = [SCRIPT, join(ROOT, 'scripts', 'verify-session-ui-chromium.mjs')]

function printPaths(env, script = SCRIPT) {
  const out = execFileSync(process.execPath, [script, '--print-paths'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  return JSON.parse(out)
}

/** crée une « installation » : resources/app.asar + DeepSeek Harness.exe ; le mtime de app.asar décide neuf/ancien. */
function fakeInstall(parent, name, mtimeMs) {
  const root = join(parent, name)
  mkdirSync(join(root, 'resources'), { recursive: true })
  const asar = join(root, 'resources', 'app.asar')
  writeFileSync(asar, 'fake-asar:' + name)
  writeFileSync(join(root, 'DeepSeek Harness.exe'), 'fake-electron')
  utimesSync(asar, new Date(mtimeMs), new Date(mtimeMs))
  return { root, asar, electron: join(root, 'DeepSeek Harness.exe') }
}

const CLEAR = { DSH_INSTALL_ROOT: '', DSH_ASAR: '', DSH_ELECTRON: '' }

test('le code source ne code plus en dur l’ancienne installation Desktop ni le chemin de dépôt temporaire local', () => {
  const source = readFileSync(SCRIPT, 'utf8')
  assert.equal(source.includes('Desktop/resources/app.asar'), false, 'ne doit pas coder en dur l’ancienne installation Desktop')
  assert.equal(source.includes('.tmp-issue9-push'), false, 'ne doit pas coder en dur le chemin de dépôt temporaire local')
})

test('plusieurs installations coexistent : choisir celle dont l’app.asar a le mtime le plus récent (pas de vérification silencieuse d’une ancienne version)', () => {
  const base = tempDir('superagent-install-scan-')
  const older = fakeInstall(base, 'Desktop', Date.parse('2026-10-29T22:02:00Z'))
  const newer = fakeInstall(base, 'Desktop-0.2.2-rc.1', Date.parse('2026-11-05T00:27:00Z'))
  const paths = printPaths({ ...CLEAR, DSH_INSTALL_SCAN: base })
  assert.equal(paths.installRoot, newer.root)
  assert.equal(paths.asar, newer.asar)
  assert.notEqual(paths.asar, older.asar)
  assert.match(paths.source, /scan/)
})

test('DSH_ASAR + DSH_ELECTRON explicites priment sur le résultat du scan', () => {
  const base = tempDir('superagent-install-explicit-')
  const explicit = fakeInstall(base, 'Desktop-explicit', Date.parse('2026-10-01T00:00:00Z'))
  const newer = fakeInstall(base, 'Desktop-newer', Date.parse('2026-11-06T00:00:00Z'))
  const paths = printPaths({ ...CLEAR, DSH_INSTALL_SCAN: base, DSH_ASAR: explicit.asar, DSH_ELECTRON: explicit.electron })
  assert.equal(paths.asar, explicit.asar)
  assert.notEqual(paths.asar, newer.asar)
  assert.equal(paths.installRoot, dirname(dirname(explicit.asar)))
  assert.match(paths.source, /DSH_ASAR/)
})

test('DSH_ASAR seul sans DSH_ELECTRON doit remonter une erreur (pas de vérification d’une installation à moitié)', () => {
  const base = tempDir('superagent-install-half-')
  const only = fakeInstall(base, 'Desktop-half', Date.now())
  let code = 0
  let err = ''
  try {
    execFileSync(process.execPath, [SCRIPT, '--print-paths'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ...CLEAR, DSH_INSTALL_SCAN: base, DSH_ASAR: only.asar },
    })
  } catch (error) {
    code = typeof error.status === 'number' ? error.status : 1
    err = String(error.stderr || '')
  }
  assert.notEqual(code, 0)
  assert.match(err, /doivent être définis ensemble/)
})

function fakeMacInstall(parent, name, mtimeMs = Date.now()) {
  const root = join(parent, name)
  const asar = join(root, 'Contents', 'Resources', 'app.asar')
  const electron = join(root, 'Contents', 'MacOS', 'DeepSeek Harness')
  mkdirSync(dirname(asar), { recursive: true })
  mkdirSync(dirname(electron), { recursive: true })
  writeFileSync(asar, 'fixture archive')
  writeFileSync(electron, 'fixture executable')
  utimesSync(asar, new Date(mtimeMs), new Date(mtimeMs))
  return { root, asar, electron }
}

test('#98 : les deux bancs résolvent les dispositions Windows et macOS', () => {
  const base = tempDir('zhuli-dsh-layouts-')
  const win = fakeInstall(base, 'Desktop', 1_000)
  const mac = fakeMacInstall(base, 'DeepSeek Harness.app', 2_000)
  const artifacts = join(base, 'unused-artifacts')
  for (const script of HARNESSES) {
    for (const layout of [mac, win]) {
      const paths = printPaths({ ...CLEAR, DSH_INSTALL_ROOT: layout.root, DSH_SESSION_UI_ARTIFACTS: artifacts }, script)
      assert.deepEqual([paths.installRoot, paths.asar, paths.electron], [layout.root, layout.asar, layout.electron])
    }
    const found = printPaths({ ...CLEAR, DSH_INSTALL_SCAN: base, DSH_SESSION_UI_ARTIFACTS: artifacts }, script)
    assert.equal(found.installRoot, mac.root)
    assert.match(found.source, /scan/)
    const piped = spawnSync(process.execPath, ['--input-type=module', '-', '--print-paths'], {
      cwd: base, input: readFileSync(script, 'utf8'), encoding: 'utf8',
      env: { ...process.env, ...CLEAR, DSH_SUPERAGENT_REPO: ROOT, DSH_INSTALL_ROOT: mac.root },
    })
    assert.equal(piped.status, 0, piped.stderr)
    assert.equal(JSON.parse(piped.stdout).asar, mac.asar, 'le module partagé se résout aussi depuis stdin')
  }
  assert.equal(existsSync(artifacts), false, '--print-paths ne lance rien et ne crée pas de dossier')
})

test('#98 : les deux bancs donnent priorité à la paire explicite et signalent les fichiers absents', () => {
  const base = tempDir('zhuli-dsh-overrides-')
  const mac = fakeMacInstall(base, 'DeepSeek Harness.app')
  const win = fakeInstall(base, 'Desktop', 1_000)
  const missing = join(base, 'Missing.app')
  mkdirSync(missing)
  for (const script of HARNESSES) {
    const explicit = printPaths({ ...CLEAR, DSH_INSTALL_ROOT: win.root, DSH_ASAR: mac.asar, DSH_ELECTRON: mac.electron }, script)
    assert.deepEqual([explicit.installRoot, explicit.asar, explicit.electron], [mac.root, mac.asar, mac.electron])
    for (const [env, expected] of [
      [{ DSH_INSTALL_ROOT: win.root, DSH_ASAR: mac.asar }, /doivent être définis ensemble/],
      [{ DSH_INSTALL_ROOT: missing }, /app\.asar.*(?:Electron|DeepSeek Harness)/s],
    ]) {
      const args = { ...process.env, ...CLEAR, DSH_INSTALL_SCAN: base, ...env }
      const result = spawnSync(process.execPath, [script, '--print-paths'], { cwd: ROOT, env: args, encoding: 'utf8' })
      assert.equal(result.status, 2, result.stdout + result.stderr)
      assert.match(result.stderr, expected)
    }
  }
})

test('#98 : la paire explicite est utilisée pour lancer le lecteur des ressources', () => {
  const base = tempDir('zhuli-dsh-reader-')
  const mac = fakeMacInstall(base, 'DeepSeek Harness.app')
  const env = { ...process.env, ...CLEAR, DSH_ASAR: mac.asar,
    DSH_ELECTRON: process.execPath, DSH_SESSION_UI_ARTIFACTS: join(base, 'session-artifacts') }
  for (const script of HARNESSES) {
    const result = spawnSync(process.execPath, [script], { cwd: ROOT, env, encoding: 'utf8', timeout: 5000 })
    // Node tient lieu d’Electron et ne lance pas de navigateur. L’archive fictive échoue
    // après la résolution, quand le sous-processus tente de lire l’index officiel.
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, /(?:ENOTDIR|ENOENT).*dsh-web-frontend\/dist\/index\.html/s)
  }
})
