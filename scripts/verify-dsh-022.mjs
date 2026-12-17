#!/usr/bin/env node
// Vérifier en lecture seule le fonctionnement avec une application DSH 0.2.2-rc.1 indépendante et un dossier
// personnel neuf (#9). Employer le mode ELECTRON_RUN_AS_NODE=1 de l’application de test avec --app et --home.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const appRoot = resolve(arg('app'))
const homeRoot = resolve(arg('home'))
const profileName = arg('profile', 'issue9')
assert.ok(process.versions.electron, 'Utiliser le moteur Electron ou Node de l’application indépendante.')
assert.ok(basename(homeRoot).startsWith('home-0.2.2-rc.1-issue9-'), 'Utiliser uniquement un répertoire créé pour ce test.')
assert.ok(/^[A-Za-z0-9_-]+$/.test(profileName), 'Nom de profil incorrect.')

const dshRoot = join(appRoot, 'resources', 'app.asar', 'dsh')
const profileDir = join(homeRoot, 'profiles', profileName)
const pluginDir = join(profileDir, 'node_modules', 'dsh-session-superagent')
const stateDir = join(homeRoot, 'readonly-fixture-' + process.pid + '-' + Date.now())
const profileManifestPath = join(profileDir, 'package.json')
const profilePatchPath = join(profileDir, 'cordis.patch.yml')
const configBefore = {
  manifest: readFileSync(profileManifestPath, 'utf8'),
  patch: readFileSync(profilePatchPath, 'utf8'),
}

// Placer tout l’état de l’extension dans un dossier de test unique et empêcher les accès réseau.
mkdirSync(stateDir, { recursive: true })
process.env.DSH_HOME = homeRoot
process.env.HOME = homeRoot
process.env.USERPROFILE = homeRoot
process.env.DSH_SUPERAGENT_STATE = stateDir
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
delete process.env.DSH_SUPERAGENT_TRIGGER
delete process.env.DSH_GATE_LOCK_TOKEN

// Utiliser le chargeur de profils fourni par cette version pour examiner la liste réelle skippedBundles.
const bootModule = await import(pathToFileURL(join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')).href)
const runtimeVersion = bootModule.getDshRuntimeVersion()
const profile = bootModule.loadProfileDirectory('dsh', profileDir, join(dshRoot, 'package.json'), { userLayer: false })
assert.equal(runtimeVersion, '0.2.2-rc.1')
assert.deepEqual(profile.skippedBundles, [])
assert.ok(profile.layers.some((layer) => layer.packageName === 'dsh-session-superagent'))

const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
const plugin = await import(pathToFileURL(join(pluginDir, 'lib', 'index.js')).href)
assert.equal(plugin.SERVER_VERSION, pkg.version)

// Créer une veille en observation seule avec un curseur local. Les lectures passent par watch_status et
// watch_trace.
const repo = 'fixture/issue9-readonly'
const sessionId = 'session-issue9-readonly'
const id = repo + '#' + sessionId
const at = '2026-11-06T00:00:00.000Z'
plugin.__test.writeState({ watchers: { [id]: {
  id, repo, provider: 'github', sessionId,
  intervalSec: 3600, enabled: true, observe: true, isolated: false,
  filters: {}, priority: {}, cursor: at,
  seen: { 9: at }, lastReported: { 9: at },
  filteredLog: [], history: [], wakeTimes: [],
} } })

const tools = new Map()
const routes = new Map()
const disposedPaths = []
const cleanups = []
const disposeListeners = []
let followupCalls = 0
const agent = { id: sessionId, status: 'idle', followup: () => { followupCalls += 1 } }
const ctx = {
  tools: { register: (tool) => tools.set(tool.name, tool) },
  webServer: { register(route) {
    routes.set(route.path, route)
    let active = true
    return () => { if (active) { active = false; disposedPaths.push(route.path); routes.delete(route.path) } }
  } },
  agents: { currentInitiator: () => agent, get: (wanted) => wanted === sessionId ? agent : null },
  get: () => null,
  effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); return cleanup },
  on(event, callback) { if (event === 'dispose') disposeListeners.push(callback) },
}
plugin.apply(ctx)
const routeCount = routes.size
assert.ok(routeCount > 0)
assert.ok(cleanups.length > 0 && disposeListeners.length > 0)

const statePath = join(stateDir, 'watchers.json')
const stateBefore = readFileSync(statePath, 'utf8')
const status = JSON.parse(await tools.get('watch_status').execute({ format: 'json' }))
assert.equal(status.watchers.length, 1)
assert.equal(status.watchers[0].repo, repo)
assert.equal(status.watchers[0].sessionId, sessionId)
assert.equal(status.watchers[0].observe, true)
const trace = JSON.parse(await tools.get('watch_trace').execute({ repo, number: 9, format: 'json' }))
assert.equal(trace.results.length, 1)
assert.equal(trace.results[0].number, '9')
assert.equal(readFileSync(statePath, 'utf8'), stateBefore, 'Les outils de lecture ont modifié la position ou l’état du test.')
assert.equal(followupCalls, 0)
assert.deepEqual({
  manifest: readFileSync(profileManifestPath, 'utf8'),
  patch: readFileSync(profilePatchPath, 'utf8'),
}, configBefore, 'La recette a modifié la configuration du profil.')

// Exercer les deux voies de libération, effect et dispose. Chacune des routes doit être retirée exactement une
// fois.
for (const cleanup of cleanups) cleanup()
for (const listener of disposeListeners) listener()
const cleanShutdown = disposedPaths.length === routeCount && new Set(disposedPaths).size === routeCount && routes.size === 0
assert.equal(cleanShutdown, true)
assert.equal(readFileSync(statePath, 'utf8'), stateBefore, 'Le nettoyage a déplacé la position de lecture.')

console.log(JSON.stringify({
  runtimeVersion,
  packageVersion: pkg.version,
  layers: profile.layers.map((layer) => layer.packageName),
  skippedBundles: profile.skippedBundles,
  watcherReadOnly: true,
  fixtureOnly: true,
  issuePrApiCalls: 0,
  followupCalls,
  stateUnchanged: true,
  profileUnchanged: true,
  cleanShutdown,
  routeCount,
  stateDir,
}, null, 2))
