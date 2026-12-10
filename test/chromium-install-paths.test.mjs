// verify-panel-chromium.mjs 的安装/仓库路径解析（0.10.8 修复：验的是旧安装、写死本机临时路径）。
//
// 事故：脚本曾写死 `D:/DeepSeek Harness/Desktop/resources/app.asar`。宿主早已是
// `Desktop-0.2.2-rc.1`，于是那套「真实 Chromium + 安装版 React/primitives」验的是旧前端资源；
// 仓库根还有一条回落到本机 `.tmp-issue9-push-…` 的兜底。
//
// 这里测的是 --print-paths 探针（只解析、不启动浏览器），所以不依赖 ego-browser。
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

/** 造一套「安装」：resources/app.asar + DeepSeek Harness.exe，app.asar 的 mtime 决定新旧。 */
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

test('源码里不再写死旧 Desktop 安装与本机临时仓库路径', () => {
  const source = readFileSync(SCRIPT, 'utf8')
  assert.equal(source.includes('Desktop/resources/app.asar'), false, '不许写死旧 Desktop 安装')
  assert.equal(source.includes('.tmp-issue9-push'), false, '不许写死本机临时仓库路径')
})

test('多套安装共存：选 app.asar mtime 最新的那套（不静默验旧版）', () => {
  const base = tempDir('superagent-install-scan-')
  const older = fakeInstall(base, 'Desktop', Date.parse('2026-10-29T22:02:00Z'))
  const newer = fakeInstall(base, 'Desktop-0.2.2-rc.1', Date.parse('2026-11-05T00:27:00Z'))
  const paths = printPaths({ ...CLEAR, DSH_INSTALL_SCAN: base })
  assert.equal(paths.installRoot, newer.root)
  assert.equal(paths.asar, newer.asar)
  assert.notEqual(paths.asar, older.asar)
  assert.match(paths.source, /scan/)
})

test('显式 DSH_ASAR + DSH_ELECTRON 优先于扫描结果', () => {
  const base = tempDir('superagent-install-explicit-')
  const explicit = fakeInstall(base, 'Desktop-explicit', Date.parse('2026-10-01T00:00:00Z'))
  const newer = fakeInstall(base, 'Desktop-newer', Date.parse('2026-11-06T00:00:00Z'))
  const paths = printPaths({ ...CLEAR, DSH_INSTALL_SCAN: base, DSH_ASAR: explicit.asar, DSH_ELECTRON: explicit.electron })
  assert.equal(paths.asar, explicit.asar)
  assert.notEqual(paths.asar, newer.asar)
  assert.equal(paths.installRoot, dirname(dirname(explicit.asar)))
  assert.match(paths.source, /DSH_ASAR/)
})

test('只给 DSH_ASAR 不给 DSH_ELECTRON 要报错（不许验半套安装）', () => {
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
  assert.match(err, /必须同时给/)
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
      [{ DSH_INSTALL_ROOT: win.root, DSH_ASAR: mac.asar }, /必须同时给/],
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
