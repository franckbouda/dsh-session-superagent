import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import metadata from '../package.json' with { type: 'json' }
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'

import {
  UPDATE_OUTPUT_LIMIT_BYTES,
  createSpawnRunner,
  isStrictSemver,
  pluginAddArguments,
  resolveDshCommand,
  resolveProfile,
  runExclusiveUpdate,
  validateUpdateBody,
} from '../lib/update.js'
import { serverCopy } from '../lib/server-copy.js'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-update-route-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('update-route.test.mjs')

const ENV_BASELINE = { ...process.env }
const originalFetch = globalThis.fetch
let instance = 0

test.afterEach(() => {
  for (const key of Object.keys(process.env)) { if (!(key in ENV_BASELINE)) delete process.env[key] }
  Object.assign(process.env, ENV_BASELINE)
  globalThis.fetch = originalFetch
})

function makeReq(method, url, body, headers = {}) {
  const handlers = {}
  const req = {
    method,
    url,
    headers,
    on(event, callback) {
      ;(handlers[event] ||= []).push(callback)
      return req
    },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) for (const callback of handlers.data || []) callback(Buffer.from(body))
    for (const callback of handlers.end || []) callback()
  })
  return req
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(key, value) { this.headers[key] = value },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
    get body() { return this.chunks.join('') },
    json() { return JSON.parse(this.body) },
  }
}

async function setup({ runner, timeoutMs = 1000, installedVersion, installedVersionReader, profile = 'test-profile' } = {}) {
  for (const key of ['DSH_PROFILE', 'DSH_PROFILE_NAME', 'DSH_ACTIVE_PROFILE']) delete process.env[key]
  if (profile) process.env.DSH_PROFILE = profile
  const routes = new Map()
  const tools = []
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-update-test' }) },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
  const mod = await import('../lib/index.js?update-route=' + (++instance))
  const calls = []
  const updateRunner = runner || (async (request) => { calls.push(request); return { code: 0, stdout: '', stderr: '' } })
  mod.apply(ctx, {
    updateRunner,
    updateTimeoutMs: timeoutMs,
    readInstalledVersion: installedVersionReader || (() => installedVersion === undefined ? mod.SERVER_VERSION : installedVersion),
  })
  const route = routes.get('/session-superagent/update')
  assert.ok(route, 'La route /session-superagent/update doit être enregistrée')
  return {
    calls,
    runningVersion: mod.SERVER_VERSION,
    async call(method, body, headers = {}, query = '') {
      const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      const res = makeRes()
      await route.handler(makeReq(method, '/session-superagent/update' + query, raw, headers), res)
      return res
    },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('GET reste en lecture seule ; les autres méthodes renvoient 405 et aucun ne démarre le runner', async () => {
  let runs = 0
  const route = await setup({ runner: async () => { runs += 1; return { code: 0 } } })
  const get = await route.call('GET')
  assert.equal(get.statusCode, 200)
  assert.equal(get.json().current, route.runningVersion)
  assert.equal(get.json().runningVersion, route.runningVersion)
  assert.equal(get.json().installedVersion, route.runningVersion)
  assert.equal(get.json().hasUpdate, false)
  const put = await route.call('PUT', { version: '0.9.271' })
  assert.equal(put.statusCode, 405)
  assert.equal(put.headers.Allow, 'GET, POST')
  assert.deepEqual(put.json(), { error: 'Méthode HTTP non autorisée.' })
  assert.equal(runs, 0)
})

test('#21 : registre, mise à jour et diagnostic ciblent le même paquet', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  const profile = 'fork-test-profile'
  const version = '9.8.7'
  const spec = metadata.name + '@' + version
  const urls = []
  globalThis.fetch = async (url) => {
    urls.push(String(url))
    return { ok: true, json: async () => ({ version }) }
  }
  const invocations = []
  const runner = createSpawnRunner({
    resolveCommand: () => ({ file: 'dsh-factice', args: [], env: {} }),
    spawn(file, args) {
      invocations.push({ file, args })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => true
      queueMicrotask(() => child.emit('close', 0))
      return child
    },
  })
  const route = await setup({ runner, profile })
  const get = await route.call('GET')
  assert.equal(get.statusCode, 200)
  assert.equal(get.json().latest, version)
  assert.equal(get.json().command.split(' ').at(-1), spec)
  const post = await route.call('POST', {})
  assert.equal(post.statusCode, 200, post.body)
  assert.equal(post.json().ok, true)
  assert.deepEqual(urls, ['https://registry.npmjs.org/' + encodeURIComponent(metadata.name) + '/latest'])
  assert.deepEqual(invocations, [{ file: 'dsh-factice', args: ['plugin', '--profile', profile, 'add', spec] }])

  const cli = fileURLToPath(new URL('../bin/check.mjs', import.meta.url))
  const probe404 = 'data:text/javascript,' + encodeURIComponent('globalThis.fetch = async () => new Response(null, { status: 404 })')
  for (const locale of ['zh', 'fr']) {
    const result = spawnSync(process.execPath, ['--import', probe404, cli, '--locale', locale], {
      env: process.env, encoding: 'utf8', timeout: 5000,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes('dsh plugin --profile <p> add ' + metadata.name), result.stdout)
  }
})

test('GET prend installedVersion comme base disque, les contre-exemples SemVer et la dérive de running sont tous exacts', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  const cases = [
    ['Un latest rc n’écrase pas une release', '0.9.273-rc.1', '0.9.273', false],
    ['Un build ne crée pas de mise à jour', '0.9.273+build.5', '0.9.273', false],
    ['Un build en sens inverse reste de même precedence', '0.9.273', '0.9.273+build.5', false],
    ['Un vieux prerelease ne déclenche pas de mise à jour', '0.9.272-rc.1', '0.9.273', false],
    ['minor=1000 ne dépasse pas major', '0.1000.0', '1.0.0', false],
    ['La mise à jour de major n’est pas affectée par une base fixe', '1.0.0', '0.1000.0', true],
    ['Latest égal à running mais disque plus vieux : l’info est quand même donnée', '0.9.273', '0.9.272-rc.1', true],
    ['Latest au-dessus de installed = upgrade disque, même sous running', '0.9.272', '0.9.270', true],
    ['Les grands entiers ne perdent pas de précision', '9007199254740993.0.0', '9007199254740992.0.0', true],
  ]
  for (const [name, latest, installedVersion, expected] of cases) {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: latest, dist: {} }) })
    const route = await setup({ installedVersion })
    const res = await route.call('GET')
    assert.equal(res.statusCode, 200, name)
    assert.equal(res.json().hasUpdate, expected, name)
    assert.equal(res.json().installedVersion, installedVersion, name)
    assert.equal(res.json().runningVersion, route.runningVersion, name)
    assert.equal(res.json().current, route.runningVersion, name)
  }
})

test('Quand le latest du registre n’est pas une chaîne ou est un SemVer invalide, GET fait une erreur claire et POST n’exécute pas', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  for (const latest of [['0.9.274'], '01.0.0']) {
    let runs = 0
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: latest, dist: {} }) })
    const route = await setup({ runner: async () => { runs += 1; return { code: 0 } } })
    const get = await route.call('GET')
    assert.equal(get.statusCode, 200)
    assert.equal(get.json().hasUpdate, false)
    assert.match(get.json().error, /SemVer strict/)
    assert.equal(get.json().command, '')
    const post = await route.call('POST', {})
    assert.equal(post.statusCode, 503)
    assert.equal(post.json().code, 'latest_unavailable')
    assert.equal(runs, 0)
  }
})

test('POST passe par guardWrite : les requêtes inter-sources renvoient 403 et ne lisent pas la version ni ne démarrent le runner', async () => {
  let runs = 0
  const route = await setup({ runner: async () => { runs += 1; return { code: 0 } } })
  const res = await route.call('POST', { version: '0.9.271' }, { origin: 'https://evil.example' })
  assert.equal(res.statusCode, 403)
  assert.match(res.json().error, /autre origine/)
  assert.equal(runs, 0)
})

test('Semver invalide, champs supplémentaires et JSON malformé renvoient tous 400, l’injection de commande n’atteint jamais le runner', async () => {
  let runs = 0
  const route = await setup({ runner: async () => { runs += 1; return { code: 0 } } })
  const invalid = [
    { version: 'latest' },
    { version: 'v0.9.271' },
    { version: '0.9' },
    { version: '01.9.271' },
    { version: '0.9.271-01' },
    { version: '0.9.271; shutdown' },
    { version: '0.9.271 --profile other' },
    { version: '0.9.271', command: 'arbitrary' },
    ['0.9.271'],
  ]
  for (const body of invalid) {
    const res = await route.call('POST', body)
    assert.equal(res.statusCode, 400, JSON.stringify(body))
  }
  const malformed = await route.call('POST', '{"version":')
  assert.equal(malformed.statusCode, 400)
  assert.equal(runs, 0)
})

test('CLI introuvable : un 503 lisible, sans feindre une installation réussie', async () => {
  const route = await setup({
    runner: async () => {
      const error = new Error('Commande DSH introuvable. Vérification de DSH_CLI_PATH, du PATH et des emplacements d’installation de DSH.')
      error.code = 'CLI_NOT_FOUND'
      throw error
    },
  })
  const res = await route.call('POST', { version: '0.9.271' })
  assert.equal(res.statusCode, 503)
  assert.equal(res.json().ok, false)
  assert.equal(res.json().code, 'cli_not_found')
  assert.match(res.json().error, /DSH_CLI_PATH/)
  assert.equal(res.json().installedVersion, route.runningVersion)
  assert.equal(res.json().runningVersion, route.runningVersion)
  assert.equal(res.json().needsReload, false)
})

test('Succès : version explicite, profile de l’environnement d’exécution, code de sortie et les trois états de version sont exacts', async () => {
  const requests = []
  const route = await setup({
    installedVersion: '9.9.9',
    runner: async (request) => {
      requests.push(request)
      return { code: 0, stdout: 'added dsh-session-superagent@9.9.9', stderr: '' }
    },
  })
  process.env.DSH_PROFILE = 'profile-from-env'
  const res = await route.call('POST', { version: '9.9.9' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(requests, [{ version: '9.9.9', profile: 'profile-from-env', timeoutMs: 1000 }])
  assert.equal(res.json().ok, true)
  assert.equal(res.json().code, 0)
  assert.equal(res.json().exitCode, 0)
  assert.equal(res.json().installedVersion, '9.9.9')
  assert.equal(res.json().runningVersion, route.runningVersion, 'Le code en cours d’exécution doit toujours rapporter la version chargée au démarrage')
  assert.equal(res.json().needsReload, true)
  assert.ok(res.json().message.includes('La version en cours d’exécution est ' + route.runningVersion))
})

test('Succès : en omettant version, on utilise le latest de checkUpdate, pas le tag @latest', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  let registryCalls = 0
  globalThis.fetch = async (url) => {
    registryCalls += 1
    assert.equal(String(url), 'https://registry.npmjs.org/dabou-dsh-superagent/latest')
    return { ok: true, json: async () => ({ version: '0.9.272', dist: {} }) }
  }
  const requests = []
  const route = await setup({
    installedVersion: '0.9.272',
    runner: async (request) => { requests.push(request); return { code: 0, stdout: '', stderr: '' } },
  })
  process.env.DSH_PROFILE = 'registry-profile'
  const res = await route.call('POST', {})
  assert.equal(res.statusCode, 200)
  assert.equal(registryCalls, 1)
  assert.equal(requests[0].version, '0.9.272')
  assert.equal(requests[0].profile, 'registry-profile')
  assert.equal(res.json().version, '0.9.272')
})

test('Un POST réussi invalide le cache : même si le quota forcé est consommé, le GET qui suit relit installed et latest', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  let installed = '0.9.273'
  let latest = '0.9.274'
  let registryCalls = 0
  globalThis.fetch = async () => {
    registryCalls += 1
    return { ok: true, json: async () => ({ version: latest, dist: {} }) }
  }
  const route = await setup({
    installedVersionReader: () => installed,
    runner: async (request) => {
      installed = request.version
      latest = request.version
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const before = await route.call('GET', undefined, {}, '?refresh=1')
  assert.equal(before.json().installedVersion, '0.9.273')
  assert.equal(before.json().hasUpdate, true)
  assert.equal(registryCalls, 1)

  const post = await route.call('POST', { version: '0.9.274' })
  assert.equal(post.statusCode, 200)
  const after = await route.call('GET', undefined, {}, '?refresh=1')
  assert.equal(registryCalls, 2, 'La limitation force de 60 s ne doit pas faire revivre le cache d’avant installation')
  assert.equal(after.json().installedVersion, '0.9.274')
  assert.equal(after.json().runningVersion, route.runningVersion)
  assert.equal(after.json().latest, '0.9.274')
  assert.equal(after.json().hasUpdate, false)
})

test('Un ancien GET encore en vol avant le POST, même en retard, ne doit pas réécrire le snapshot d’avant installation dans le cache', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  let installed = '0.9.273'
  let registryCalls = 0
  let releaseRegistry
  globalThis.fetch = async () => {
    registryCalls += 1
    if (registryCalls === 1) {
      return new Promise((resolve) => {
        releaseRegistry = () => resolve({ ok: true, json: async () => ({ version: '0.9.274', dist: {} }) })
      })
    }
    return { ok: true, json: async () => ({ version: '0.9.275', dist: {} }) }
  }
  const route = await setup({
    installedVersionReader: () => installed,
    runner: async () => {
      installed = '0.9.275'
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const stalePending = route.call('GET', undefined, {}, '?refresh=1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(registryCalls, 1)
  const post = await route.call('POST', { version: '0.9.275' })
  assert.equal(post.statusCode, 200)
  releaseRegistry()
  const stale = await stalePending
  assert.equal(stale.json().installedVersion, '0.9.273', 'La valeur de retour de l’ancienne requête reste son propre snapshot')

  const fresh = await route.call('GET')
  assert.equal(registryCalls, 2, 'Une vieille réponse en retard ne doit pas remplir le cache, le GET suivant doit vraiment interroger')
  assert.equal(fresh.json().installedVersion, '0.9.275')
  assert.equal(fresh.json().latest, '0.9.275')
  assert.equal(fresh.json().hasUpdate, false)
})

test('Un POST sans version refuse une rétrogradation silencieuse par rapport à installed ; une version explicite reste le choix assumé de l’utilisateur', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: '0.9.272', dist: {} }) })
  let runs = 0
  const route = await setup({
    installedVersion: '0.9.273',
    runner: async () => { runs += 1; return { code: 0, stdout: '', stderr: '' } },
  })
  const implicit = await route.call('POST', {})
  assert.equal(implicit.statusCode, 409)
  assert.equal(implicit.json().code, 'downgrade_requires_explicit_version')
  assert.equal(implicit.json().installedVersion, '0.9.273')
  assert.equal(runs, 0)

  const explicit = await route.call('POST', { version: '0.9.272' })
  assert.equal(explicit.statusCode, 200)
  assert.equal(explicit.json().version, '0.9.272')
  assert.equal(runs, 1)
})

test('Quand installed est indisponible, un POST sans version utilise running pour empêcher la rétrogradation ; quand installed est plus récent, il n’est pas masqué par running', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  for (const installedVersion of [null, 'not-semver', '0.1000.0']) {
    let runs = 0
    // Le latest doit être inférieur à running (0.0.1) pour constituer le scénario de « rétrogradation silencieuse » (ajuster le stub en même temps quand la base de versions est réinitialisée)
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: '0.0.0', dist: {} }) })
    const route = await setup({
      installedVersion,
      runner: async () => { runs += 1; return { code: 0 } },
    })
    const res = await route.call('POST', {})
    assert.equal(res.statusCode, 409, String(installedVersion))
    assert.equal(res.json().code, 'downgrade_requires_explicit_version')
    assert.equal(runs, 0)
  }
})

test('Latest manquant : 503, et aucune mise à jour avec @latest n’est exécutée', async () => {
  let runs = 0
  const route = await setup({ runner: async () => { runs += 1; return { code: 0 } } })
  const res = await route.call('POST', {})
  assert.equal(res.statusCode, 503)
  assert.equal(res.json().code, 'latest_unavailable')
  assert.equal(runs, 0)
})

test('Un code de sortie non nul renvoie 500 et le vrai exitCode, sans prétendre que c’est installé ou chargé', async () => {
  const route = await setup({ runner: async () => ({ code: 17, stdout: 'partial', stderr: 'registry denied' }) })
  const res = await route.call('POST', { version: '0.9.271' })
  assert.equal(res.statusCode, 500)
  assert.equal(res.json().ok, false)
  assert.equal(res.json().code, 17)
  assert.equal(res.json().exitCode, 17)
  assert.equal(res.json().stderr, 'registry denied')
  assert.equal(res.json().installedVersion, route.runningVersion)
  assert.equal(res.json().runningVersion, route.runningVersion)
  assert.equal(res.json().needsReload, false)
})

test('Une sortie non nul invalide aussi le cache, le GET suivant lit l’installed et le latest après une modification partielle du disque', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  let installed = '0.9.273'
  let latest = '0.9.274'
  let registryCalls = 0
  globalThis.fetch = async () => {
    registryCalls += 1
    return { ok: true, json: async () => ({ version: latest, dist: {} }) }
  }
  const route = await setup({
    installedVersionReader: () => installed,
    runner: async () => {
      installed = '0.9.271'
      latest = '0.9.275'
      return { code: 17, stdout: 'partial write', stderr: 'registry denied' }
    },
  })
  const before = await route.call('GET', undefined, {}, '?refresh=1')
  assert.equal(before.json().installedVersion, '0.9.273')
  assert.equal(before.json().latest, '0.9.274')
  assert.equal(registryCalls, 1)

  const failed = await route.call('POST', { version: '0.9.274' })
  assert.equal(failed.statusCode, 500)
  assert.equal(failed.json().exitCode, 17)
  const after = await route.call('GET', undefined, {}, '?refresh=1')
  assert.equal(registryCalls, 2, 'Un settle non nul doit contourner la limitation force et interroger à nouveau')
  assert.equal(after.json().installedVersion, '0.9.271')
  assert.equal(after.json().latest, '0.9.275')
  assert.equal(after.json().hasUpdate, true)
})

test('Un timeout renvoie 504 ; une finalisation en retard est acceptée et libère le verrou de concurrence', async () => {
  const late = deferred()
  const started = deferred()
  const route = await setup({
    timeoutMs: 20,
    runner: async () => { started.resolve(); return late.promise },
  })
  const res = await route.call('POST', { version: '0.9.271' })
  await started.promise
  assert.equal(res.statusCode, 504)
  assert.equal(res.json().ok, false)
  assert.equal(res.json().code, 'timeout')
  assert.match(res.json().error, /Vérifiez la version/)
  late.resolve({ code: 0, stdout: 'late', stderr: '' })
  await new Promise((resolve) => setImmediate(resolve))

  // Le verrou a été libéré avec la finalisation en retard ; on remplace par un mock rapide pour vérifier que les requêtes suivantes s’exécutent normalement.
  const next = await setup({ runner: async () => ({ code: 0, stdout: '', stderr: '' }) })
  const retry = await next.call('POST', { version: '0.9.271' })
  assert.equal(retry.statusCode, 200)
})

test('Le 504 externe ne vide pas le cache en avance ; seul le settle en retard l’infirme et empêche une écriture tardive de l’ancien GET', async () => {
  delete process.env.DSH_SUPERAGENT_UPDATE_OFFLINE
  let installed = '0.9.273'
  let latest = '0.9.274'
  let registryCalls = 0
  let pauseRegistry = false
  let releaseStale
  globalThis.fetch = async () => {
    registryCalls += 1
    if (pauseRegistry) {
      pauseRegistry = false
      return new Promise((resolve) => {
        releaseStale = () => resolve({ ok: true, json: async () => ({ version: '0.9.274', dist: {} }) })
      })
    }
    return { ok: true, json: async () => ({ version: latest, dist: {} }) }
  }
  const late = deferred()
  const started = deferred()
  const route = await setup({
    timeoutMs: 20,
    installedVersionReader: () => installed,
    runner: async () => { started.resolve(); return late.promise },
  })
  const before = await route.call('GET')
  assert.equal(before.json().installedVersion, '0.9.273')
  assert.equal(registryCalls, 1)

  const timedOut = await route.call('POST', { version: '0.9.274' })
  await started.promise
  assert.equal(timedOut.statusCode, 504)
  const whilePending = await route.call('GET')
  assert.equal(registryCalls, 1, 'Tant que le runner est encore pending, l’ancien cache doit rester utilisable, pas invalidé en avance')
  assert.equal(whilePending.json().installedVersion, '0.9.273')

  pauseRegistry = true
  const stalePending = route.call('GET', undefined, {}, '?refresh=1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(registryCalls, 2)
  assert.equal(typeof releaseStale, 'function')

  installed = '0.9.272'
  latest = '0.9.275'
  late.resolve({ code: 'spawn_error', error: 'late partial failure', stdout: '', stderr: '' })
  await new Promise((resolve) => setImmediate(resolve))
  releaseStale()
  const stale = await stalePending
  assert.equal(stale.json().installedVersion, '0.9.273', 'La réponse de l’ancien GET conserve toujours son propre snapshot')
  assert.equal(stale.json().latest, '0.9.274')

  const fresh = await route.call('GET')
  assert.equal(registryCalls, 3, 'Le settle en retard a incrémenté la generation, l’ancien GET ne doit pas remplir de nouveau le cache')
  assert.equal(fresh.json().installedVersion, '0.9.272')
  assert.equal(fresh.json().latest, '0.9.275')
  assert.equal(fresh.json().hasUpdate, true)
})

test('Après un timeout du spawn, tant qu’il n’a pas close le runner reste pending ; après le 504 externe, le second POST renvoie toujours 409', async () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  let spawns = 0
  let kills = 0
  const killObserved = deferred()
  child.kill = () => { kills += 1; killObserved.resolve(); return true }
  const runner = createSpawnRunner({
    resolveCommand: () => ({ file: '/dsh', args: [], env: {} }),
    env: {},
    spawn: () => { spawns += 1; return child },
  })
  const route = await setup({ runner, timeoutMs: 20 })
  const first = await route.call('POST', { version: '0.9.271' })
  assert.equal(first.statusCode, 504)
  assert.equal(first.json().code, 'timeout')
  await killObserved.promise
  assert.equal(kills, 1)
  assert.equal(spawns, 1)

  // Le faux child ne close jamais après le kill : même si l’externe a déjà expiré, on ne doit pas laisser passer une seconde installation.
  for (const version of ['0.9.272', '0.9.273']) {
    const retry = await route.call('POST', { version })
    assert.equal(retry.statusCode, 409)
    assert.equal(retry.json().code, 'update_in_flight')
    assert.equal(spawns, 1)
  }

  // On laisse arriver le close en retard seulement à la fin du test ; le verrou ne peut être libéré qu’une fois le runner réglé en timeout.
  child.emit('close', null, 'SIGKILL')
  await new Promise((resolve) => setImmediate(resolve))
  const next = await setup({ runner: async () => ({ code: 0, stdout: '', stderr: '' }) })
  const afterClose = await next.call('POST', { version: '0.9.271' })
  assert.equal(afterClose.statusCode, 200)
})

test('Un runner qui rejette lui-même le timeout libère aussi le verrou, sans feindre un minuteur externe toujours en cours', async () => {
  const route = await setup({
    runner: async () => {
      const error = new Error('runner timeout')
      error.code = 'timeout'
      throw error
    },
  })
  const failed = await route.call('POST', { version: '0.9.271' })
  assert.equal(failed.statusCode, 504)
  const next = await setup({ runner: async () => ({ code: 0, stdout: '', stderr: '' }) })
  const retry = await next.call('POST', { version: '0.9.271' })
  assert.equal(retry.statusCode, 200)
})

test('Un second POST concurrent renvoie 409 et un seul runner est démarré', async () => {
  const pending = deferred()
  const started = deferred()
  let runs = 0
  const route = await setup({
    runner: async () => {
      runs += 1
      started.resolve()
      return pending.promise
    },
  })
  const firstPromise = route.call('POST', { version: '0.9.271' })
  await started.promise
  const second = await route.call('POST', { version: '0.9.272' })
  assert.equal(second.statusCode, 409)
  assert.equal(second.json().code, 'update_in_flight')
  assert.equal(runs, 1)
  pending.resolve({ code: 0, stdout: '', stderr: '' })
  const first = await firstPromise
  assert.equal(first.statusCode, 200)
  assert.equal(runs, 1)
})

test('Le stdout/stderr du runner ont tous deux une limite d’octets et un marqueur de troncature', async () => {
  const route = await setup({
    runner: async () => ({
      code: 0,
      stdout: 'x'.repeat(UPDATE_OUTPUT_LIMIT_BYTES + 5000),
      stderr: 'y'.repeat(UPDATE_OUTPUT_LIMIT_BYTES + 5000),
    }),
  })
  const res = await route.call('POST', { version: '0.9.271' })
  assert.equal(res.statusCode, 200)
  assert.equal(Buffer.byteLength(res.json().stdout), UPDATE_OUTPUT_LIMIT_BYTES)
  assert.equal(Buffer.byteLength(res.json().stderr), UPDATE_OUTPUT_LIMIT_BYTES)
  assert.equal(res.json().stdoutTruncated, true)
  assert.equal(res.json().stderrTruncated, true)
})

test('Avant la frontière de 16 Kio, on anonymise d’abord puis on tronque en UTF-8, sans fuir de token dynamique complet ou partiel', async () => {
  const token = 'gh' + 'p_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'
  const prefix = 'x'.repeat(UPDATE_OUTPUT_LIMIT_BYTES - 10)
  const raw = prefix + token + '🙂'.repeat(UPDATE_OUTPUT_LIMIT_BYTES)
  const tokenStart = Buffer.byteLength(prefix)
  assert.ok(tokenStart < UPDATE_OUTPUT_LIMIT_BYTES)
  assert.ok(tokenStart + Buffer.byteLength(token) > UPDATE_OUTPUT_LIMIT_BYTES, 'Le faux token doit chevaucher la frontière de troncature')

  const route = await setup({ runner: async () => ({ code: 0, stdout: raw, stderr: '' }) })
  const res = await route.call('POST', { version: '0.9.271' })
  assert.equal(res.statusCode, 200)
  const output = res.json().stdout
  for (let length = 4; length <= token.length; length += 1) {
    assert.equal(output.includes(token.slice(0, length)), false, 'Ne doit pas conserver de préfixe secret complet ou partiel')
  }
  assert.ok(Buffer.byteLength(output) <= UPDATE_OUTPUT_LIMIT_BYTES)
  assert.equal(output.includes('\uFFFD'), false)
  assert.equal(Buffer.from(output, 'utf8').toString('utf8'), output, 'La troncature UTF-8 ne doit pas laisser un demi-caractère')
  assert.equal(output.endsWith('🙂'), true)
  assert.equal(res.json().stdoutTruncated, true)
})

test('normalizeFailure et la sortie de route anonymisent chacun le faux token dynamique, sans laisser de secret complet ou partiel', async () => {
  const cases = [
    ['normalizeFailure : reject du runner', async (token) => {
      const error = new Error('spawn failed while echoing ' + token)
      error.code = 'spawn_error'
      throw error
    }],
    ['Sortie de route : erreur en resolve du runner', async (token) => ({
      code: 'spawn_error', error: 'spawn failed while echoing ' + token, stdout: '', stderr: '',
    })],
  ]
  for (const [name, behavior] of cases) {
    const token = 'gh' + 'p_' + randomUUID().replaceAll('-', '')
    const route = await setup({ runner: async () => behavior(token) })
    const res = await route.call('POST', { version: '0.9.271' })
    assert.equal(res.statusCode, 500, name)
    assert.equal(res.json().code, 'spawn_error', name)
    const message = res.json().error
    assert.match(message, /\*\*\*/, name)
    for (let length = 4; length <= token.length; length += 1) {
      assert.equal(message.includes(token.slice(0, length)), false, name + ' : ne doit pas fuir de préfixe secret')
      assert.equal(message.includes(token.slice(-length)), false, name + ' : ne doit pas fuir de suffixe secret')
    }
  }
})

test('Le profile n’est pas figé sur desktop : quand l’environnement manque, 503 et le runner ne s’exécute pas', async () => {
  delete process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE_NAME
  delete process.env.DSH_ACTIVE_PROFILE
  let runs = 0
  const route = await setup({ profile: null, runner: async () => { runs += 1; return { code: 0 } } })
  const res = await route.call('POST', { version: '0.9.271' })
  assert.equal(res.statusCode, 503)
  assert.equal(res.json().code, 'profile_unavailable')
  assert.equal(runs, 0)
})

test('Le semver strict accepte les versions officielles, les prereleases et les métadonnées de build', () => {
  for (const version of ['0.9.270', '1.2.3-rc.1', '1.2.3+build.5', '1.2.3-rc.1+build.5']) {
    assert.equal(isStrictSemver(version), true, version)
  }
  assert.deepEqual(pluginAddArguments('work-profile', '1.2.3-rc.1+build.5'), [
    'plugin', '--profile', 'work-profile', 'add', 'dabou-dsh-superagent@1.2.3-rc.1+build.5',
  ])
})

test('Ordre de résolution de la CLI : DSH_CLI_PATH → PATH → l’installation DSH ; sinon cli_not_found', () => {
  const paths = {
    explicit: '/explicit/dsh',
    path: join('/path-bin', 'dsh'),
    layout: join('/dsh-resources', 'runtime', 'cli', 'bin', 'dsh'),
  }
  const allExist = (path) => Object.values(paths).includes(path)
  const explicit = resolveDshCommand({
    env: { DSH_CLI_PATH: paths.explicit, PATH: '/path-bin' },
    platform: 'linux', execPath: '/usr/bin/node', resourcesPath: '/dsh-resources', fileExists: allExist,
  })
  assert.equal(explicit.file, paths.explicit)
  assert.equal(explicit.source, 'DSH_CLI_PATH')

  const fromPath = resolveDshCommand({
    env: { PATH: '/path-bin' },
    platform: 'linux', execPath: '/usr/bin/node', resourcesPath: '/dsh-resources',
    fileExists: (path) => path === paths.path || path === paths.layout,
  })
  assert.equal(fromPath.file, paths.path)
  assert.equal(fromPath.source, 'PATH')

  const fromLayout = resolveDshCommand({
    env: { PATH: '/path-bin' },
    platform: 'linux', execPath: '/usr/bin/node', resourcesPath: '/dsh-resources',
    fileExists: (path) => path === paths.layout,
  })
  assert.equal(fromLayout.file, paths.layout)
  assert.equal(fromLayout.source, 'DSH installation')

  assert.throws(() => resolveDshCommand({
    env: { PATH: '/path-bin' }, platform: 'linux', execPath: '/usr/bin/node', resourcesPath: '/dsh-resources', fileExists: () => false,
  }), (error) => error.code === 'cli_not_found' && /DSH_CLI_PATH/.test(error.message))
})

test('L’installation DSH_PROFILE_DIR passe du candidat asar bin à la CLI desktop-host', () => {
  const root = process.platform === 'win32' ? 'C:\\DSH' : '/dsh'
  const executable = join(root, 'Desktop', 'DeepSeek Harness.exe')
  const binCandidate = join(root, 'Desktop', 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const hostCli = join(root, 'Desktop', 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const command = resolveDshCommand({
    env: { DSH_PROFILE_DIR: join(root, 'home', 'profiles', 'desktop'), PATH: '' },
    platform: 'win32', execPath: executable, resourcesPath: null,
    fileExists: (path) => [binCandidate, hostCli, executable].includes(path),
  })
  assert.equal(command.file, executable)
  assert.deepEqual(command.args, ['--expose-internals', hostCli])
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(command.source, 'DSH installation CLI JS')
})

test('L’agencement Windows dsh.cmd standard est converti en CLI Electron autonome, sans passer par un shell', () => {
  const root = process.platform === 'win32' ? 'C:\\DSH\\Desktop' : '/dsh/Desktop'
  const resources = join(root, 'resources')
  const cmd = join(resources, 'runtime', 'cli', 'bin', 'dsh.cmd')
  const executable = join(root, 'DeepSeek Harness.exe')
  const asar = join(resources, 'app.asar')
  const command = resolveDshCommand({
    env: { DSH_CLI_PATH: cmd, PATH: '' },
    platform: 'win32', execPath: executable, resourcesPath: resources,
    fileExists: (path) => [cmd, executable, asar].includes(path),
  })
  assert.equal(command.file, executable)
  assert.equal(command.args[0], '--expose-internals')
  assert.equal(command.args[1], join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'))
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1')
})

test('Quand DSH_CLI_PATH pointe vers cli.js, on utilise le runtime courant plus argv, sans passer par un shell', () => {
  const command = resolveDshCommand({
    env: { DSH_CLI_PATH: '/dsh/cli.js', PATH: '' },
    platform: 'linux', execPath: '/runtime/node', resourcesPath: null,
    fileExists: (path) => path === '/dsh/cli.js',
  })
  assert.equal(command.file, '/runtime/node')
  assert.deepEqual(command.args, ['/dsh/cli.js'])
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1')
})

test('Un cli.js desktop-host explicite conserve l’entrée hôte sur Windows et ajoute expose-internals', () => {
  const root = process.platform === 'win32' ? 'C:\\DSH\\Desktop' : '/dsh/Desktop'
  const executable = join(root, 'DeepSeek Harness.exe')
  const hostCli = join(root, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const command = resolveDshCommand({
    env: { DSH_CLI_PATH: hostCli, PATH: '' },
    platform: 'win32', execPath: executable, resourcesPath: null,
    fileExists: (path) => [hostCli, executable].includes(path),
  })
  assert.equal(command.file, executable)
  assert.deepEqual(command.args, ['--expose-internals', hostCli])
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1')
})

test('Le spawn runner de production utilise un argv figé, shell:false, et tronque les deux flux de sortie', async () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => true
  let invocation
  const runner = createSpawnRunner({
    resolveCommand: () => ({ file: '/dsh', args: [], env: { ELECTRON_RUN_AS_NODE: '1' } }),
    env: {
      DSH_PROFILE: 'spawn-profile',
      DSH_PROFILE_DIR: '/dsh-profile',
      PATH: '/dsh-bin',
      ELECTRON_RUN_AS_NODE: '0',
    },
    spawn: (file, args, options) => { invocation = { file, args, options }; return child },
  })
  const pending = runner({ version: '0.9.271', profile: 'spawn-profile', timeoutMs: 1000 })
  assert.equal(invocation.file, '/dsh')
  assert.deepEqual(invocation.args, ['plugin', '--profile', 'spawn-profile', 'add', 'dabou-dsh-superagent@0.9.271'])
  assert.equal(invocation.options.shell, false)
  assert.equal(invocation.options.env.DSH_PROFILE, 'spawn-profile')
  assert.equal(invocation.options.env.DSH_PROFILE_DIR, '/dsh-profile')
  assert.equal(invocation.options.env.PATH, '/dsh-bin')
  assert.equal(invocation.options.env.ELECTRON_RUN_AS_NODE, '1', 'Une entrée requise de la commande peut corriger une valeur d’héritage erronée')
  child.stdout.emit('data', Buffer.from('a'.repeat(UPDATE_OUTPUT_LIMIT_BYTES + 100)))
  child.stderr.emit('data', Buffer.from('b'.repeat(UPDATE_OUTPUT_LIMIT_BYTES + 100)))
  child.emit('close', 0)
  const result = await pending
  assert.equal(result.code, 0)
  assert.equal(Buffer.byteLength(result.stdout), UPDATE_OUTPUT_LIMIT_BYTES)
  assert.equal(Buffer.byteLength(result.stderr), UPDATE_OUTPUT_LIMIT_BYTES)
  assert.equal(result.stdoutTruncated, true)
  assert.equal(result.stderrTruncated, true)
})

test('L’outputCollector de production anonymise aussi avant la troncature à cheval sur la frontière, sans laisser de préfixe secret', async () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => true
  const runner = createSpawnRunner({
    resolveCommand: () => ({ file: '/dsh', args: [], env: {} }),
    env: { DSH_PROFILE: 'spawn-profile' },
    spawn: () => child,
  })
  const pending = runner({ version: '0.9.271', profile: 'spawn-profile', timeoutMs: 1000 })
  const token = 'ghp_' + 'A'.repeat(30)
  child.stdout.emit('data', Buffer.from('x'.repeat(UPDATE_OUTPUT_LIMIT_BYTES - 10) + token))
  child.emit('close', 0)
  const result = await pending
  assert.equal(result.code, 0)
  for (let length = 4; length <= token.length; length += 1) {
    assert.equal(result.stdout.includes(token.slice(0, length)), false, 'Le collector de production ne doit pas fuir de token partiel')
  }
  assert.ok(Buffer.byteLength(result.stdout) <= UPDATE_OUTPUT_LIMIT_BYTES)
})

test('Le spawn runner de production, tué après un timeout, attend le close et renvoie quand même timeout', async () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  let killed = false
  child.kill = () => {
    killed = true
    queueMicrotask(() => child.emit('close', null, 'SIGKILL'))
    return true
  }
  const runner = createSpawnRunner({
    resolveCommand: () => ({ file: '/dsh', args: [], env: {} }),
    env: {},
    spawn: () => child,
  })
  const result = await runner({ version: '0.9.271', profile: 'spawn-profile', timeoutMs: 20 })
  assert.equal(result.code, 'timeout')
  assert.equal(killed, true)
  assert.match(result.error, /Vérifiez la version/)
})

test('la mise à jour française localise les erreurs internes et préserve le diagnostic du programme appelé', async () => {
  const say = serverCopy('fr-CA')
  assert.deepEqual(validateUpdateBody({ version: 'latest' }, say), {
    ok: false, code: 'invalid_version', error: 'Indiquez une version SemVer exacte pour version, par exemple 0.9.271.',
  })
  assert.throws(() => resolveProfile({}, say), { code: 'profile_unavailable', message: /Impossible de déterminer le profil DSH/ })
  assert.throws(() => resolveDshCommand({ say, env: {}, resourcesPath: '', fileExists: () => false }), {
    code: 'cli_not_found', message: /Commande DSH introuvable/,
  })
  const external = 'Diagnostic externe de la commande'
  const result = await runExclusiveUpdate({
    say, version: '0.0.3', env: { DSH_PROFILE: 'desktop' },
    runner: async (request) => {
      assert.deepEqual(Object.keys(request).sort(), ['profile', 'timeoutMs', 'version'])
      return { code: 2, stdout: external, stderr: external }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.stdout, external)
  assert.equal(result.stderr, external)
})
