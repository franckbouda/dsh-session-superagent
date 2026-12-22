import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule } from '../lib/repository-rules.js'

process.env.DSH_HOME = tempDir('diagnostic-hote-')
process.env.DSH_SUPERAGENT_STATE = tempDir('diagnostic-etat-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
globalThis.fetch = async () => { throw new Error('Réseau interdit') }

const { apply, __test: { readState, writeState, pollRepository, pollWatcher, noteEvent, persistEntry } } = await import('../lib/index.js')
const id = 'repo:demo/app#local'
const agent = { id: 'local', status: 'idle' }
const brand = { locale: 'fr', gitlabHosts: [] }
const routes = {}, tools = {}
const ctx = {
  agents: { currentInitiator: () => agent, get: () => agent },
  webServer: { register(route) { routes[route.path] = route.handler } },
  tools: { register(tool) { tools[tool.name] = tool } },
  effect: fn => fn(), inject() {}, get: () => null, on() {},
}
apply(ctx, brand)

const entry = () => ({
  id, sessionId: agent.id, repo: 'demo/app', kind: 'repository', provider: 'github', enabled: true,
  projectId: 12, createdAt: new Date().toISOString(), repositoryRule: repositoryRule({ families: ['issues'], delivery: 'inbox' }),
})
const live = () => readState().watchers[id]
const save = w => assert.equal(writeState({ watchers: { [id]: w } }).writeError, undefined)
const poll = (w, deps = {}) => pollRepository(ctx, w, 60000, brand, {
  accountRequest: async () => ({ status: 200, data: { id: 99, login: 'lecteur' } }),
  request: async path => ({ status: 200, data: path === 'repos/demo/app' ? { id: 12, full_name: 'demo/app' } : [] }),
  ...deps,
})
const marker = /TEMOIN_PRIVE|no space left|permission denied|socket hang up/
async function exportsPublics() {
  const request = { method: 'GET', url: '/session-superagent/state', headers: {} }
  let panel
  await routes[request.url](request, { setHeader() {}, end(body) { panel = JSON.parse(body) } })
  const json = JSON.parse(await tools.watch_status.execute({ format: 'json' }))
  const text = await tools.watch_status.execute({})
  assert.equal(panel.watchers[0].id, id)
  assert.equal(json.watchers[0].lastError, panel.watchers[0].lastError)
  assert.doesNotMatch(JSON.stringify({ panel, json, text }), marker)
  return panel.watchers[0]
}

test.beforeEach(() => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('diagnostic-veille-')
  assertTempStateDir()
})

for (const [code, message, nature] of [
  ['ENOSPC', 'no space left on device', /espace/i],
  ['EACCES', 'permission denied', /droit|autorisation/i],
  ['EROFS', 'read-only file system', /lecture seule/i],
  ['EIO', 'i/o error', /stockage|écriture/i],
  ['EMFILE', 'too many open files', /fichiers ouverts/i],
]) {
  test(code + ' · la panne d’écriture conserve la position et un diagnostic sans chemin', async () => {
    save(entry())
    await poll(live())
    const w = live()
    const before = structuredClone(w.repositoryJournal)
    const prefix = join(assertTempStateDir(), 'watchers.json.' + process.pid + '.')
    const original = fs.writeFileSync
    let injected = false
    fs.writeFileSync = function (file, ...args) {
      if (!injected && typeof file === 'string' && file.startsWith(prefix) && file.endsWith('.tmp')) {
        injected = true
        throw Object.assign(new Error(code + ': ' + message + ", open '/TEMOIN_PRIVE/etat'"), { code })
      }
      return original(file, ...args)
    }
    syncBuiltinESMExports()
    try { await poll(w) } finally { fs.writeFileSync = original; syncBuiltinESMExports() }
    assert.ok(injected)
    assert.deepEqual(live().repositoryJournal, before)
    assert.match(w.lastError, nature)
    assert.match(w.lastError, new RegExp(code))
    assert.equal(w.events.at(-1).text, w.lastError)
    assert.doesNotMatch(JSON.stringify(w), marker)
    persistEntry(w)
    const shown = await exportsPublics()
    assert.equal(shown.lastError, w.lastError)
    assert.equal(shown.events.at(-1)?.text, w.lastError)
    await poll(w)
    persistEntry(w)
    const recovered = await exportsPublics()
    assert.equal(recovered.lastError, null)
    assert.equal(recovered.events.filter(e => e.kind === 'error').length, 1)
    assert.equal(recovered.events.at(-1).kind, 'observe')
  })
}

test('collecte · masquer les exceptions et garder les codes réseau connus', async () => {
  save(entry())
  for (const code of ['ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'OTHER', null]) {
    const w = live()
    const error = code ? Object.assign(new Error('socket hang up TEMOIN_PRIVE'), { code }) : new Error('TEMOIN_PRIVE')
    await poll(w, { collect: async () => { throw error } })
    assert.ok(w.lastError)
    assert.doesNotMatch(JSON.stringify(w), marker)
    if (code && code !== 'OTHER') assert.match(w.lastError, new RegExp(code))
    save(w)
    await exportsPublics()
  }
})

for (const backup of [false, true]) {
  test('ancien état ' + (backup ? 'de secours' : 'principal') + ' · traiter uniquement les diagnostics', async () => {
    const raw = "ENOSPC: no space left on device, open '/TEMOIN_PRIVE/etat'"
    const title = 'Corriger ENOSPC dans /outils/stockage sans modifier le titre'
    const translated = 'File pleine. La collecte reprendra après livraison des notifications en attente.'
    const events = [
      { kind: 'error', text: raw }, { kind: 'wake-failed', text: "EIO: open 'C:\\TEMOIN_PRIVE\\etat'" },
      { kind: 'other', text: 'getaddrinfo ENOTFOUND TEMOIN_PRIVE' },
      { kind: 'error', text: translated }, { kind: 'wake', text: title },
    ]
    const file = join(assertTempStateDir(), 'watchers.json')
    const old = { ...entry(), lastError: raw, events }
    fs.writeFileSync(backup ? file + '.bak' : file, JSON.stringify({ watchers: { [id]: old } }))
    if (backup) fs.writeFileSync(file, '{')
    const shown = await exportsPublics()
    assert.match(shown.lastError, /ENOSPC/)
    assert.equal(shown.events.at(-2).text, translated)
    assert.equal(shown.events.at(-1).text, title)
    assert.doesNotMatch(JSON.stringify(live()), marker)
    save(live())
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), marker)
  })
}

test('Gitee · ne pas relayer le corps HTTP et conserver le report sur quota', async t => {
  const w = { ...entry(), id: 'gitee:demo/app#local', provider: 'gitee', kind: 'issue' }
  let status = 503
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false, status, text: async () => status === 503 ? 'TEMOIN_PRIVE' : 'rate limit TEMOIN_PRIVE',
  }))
  await pollWatcher(ctx, w, 60000, brand)
  assert.match(w.lastError, /503/)
  assert.doesNotMatch(JSON.stringify(w), marker)
  status = 403
  await pollWatcher(ctx, w, 60000, brand)
  assert.equal(w.deferReason, 'ratelimit')
  assert.equal(w.lastError, null)
})


test('Gitee · les anciens sondages et la lecture des demandes ne réexportent aucun corps HTTP', async () => {
  const w = { ...entry(), id: 'pr:gitee:demo/app#local', provider: 'gitee', kind: 'pr' }
  const old = 'Gitee 503 (connexion à Gitee impossible : TEMOIN_PRIVE)'
  w.lastError = old
  w.events = [old, 'Sondage des demandes de fusion : TEMOIN_PRIVE',
    'Commentaires de la demande de fusion #12 : TEMOIN_PRIVE'].map(text => ({ kind: 'error', text }))
  const file = join(assertTempStateDir(), 'watchers.json')
  fs.writeFileSync(file, JSON.stringify({ watchers: { [w.id]: w } }))
  const loaded = readState().watchers[w.id]
  assert.doesNotMatch(JSON.stringify(loaded), marker)
  assert.match(loaded.lastError, /503/)
  await pollWatcher(ctx, loaded, 60000, brand, {
    selfLogin: 'lecteur', fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'TEMOIN_PRIVE' }),
  })
  assert.match(loaded.lastError, /Sondage.*503/)
  assert.doesNotMatch(JSON.stringify(loaded), marker)
  writeState({ watchers: { [w.id]: loaded } })
  assert.equal(readState().watchers[w.id].lastError, loaded.lastError)
})

test('les messages applicatifs, les codes de reprise et les noms de dépôt restent intacts', async () => {
  const { watchDiagnostic } = await import('../lib/redact.js')
  const { githubFailureText } = await import('../lib/gh-format.js')
  const { classifyGitlabFailure } = await import('../lib/gitlab.js')
  for (const status of [401, 403, 404, 429, 503]) {
    const gh = githubFailureText('HTTP ' + status)
    const gl = classifyGitlabFailure({ status, repo: 'groupe/equipe/depot' }).message
    assert.equal(watchDiagnostic(gh), gh)
    assert.equal(watchDiagnostic(gl), gl)
  }
  const conflict = 'Cette surveillance a changé. Actualisez la liste avant de recommencer.'
  assert.equal(watchDiagnostic({ message: conflict, code: 'watcher_changed' }), conflict)
  assert.doesNotMatch(watchDiagnostic({ message: 'TEMOIN_PRIVE', code: 'EUNKNOWN' }, 'storage'), marker)
  assert.match(watchDiagnostic(new Error('fetch failed', { cause: { code: 'ENOTFOUND' } }), 'collect'), /ENOTFOUND/)
})

test('décisions · conserver une décision concurrente et ne jamais compter deux fois une sauvegarde', () => {
  save(entry())
  const a = live(), b = live()
  noteEvent(a, 'error', 'A')
  noteEvent(b, 'observe', 'B')
  persistEntry(b)
  persistEntry(a)
  persistEntry(a)
  assert.deepEqual(live().events.map(e => [e.text, e.count || 1]), [['B', 1], ['A', 1]])
  const first = live().events.at(-1).at
  noteEvent(a, 'error', 'A')
  noteEvent(a, 'error', 'A')
  persistEntry(a)
  persistEntry(b)
  assert.equal(live().events.at(-1).count, 3)
  assert.equal(live().events.at(-1).since, first)
})

test('décisions · après une écriture refusée, réessayer une seule fois les événements en attente', t => {
  save(entry())
  const w = live()
  const original = fs.writeFileSync
  let failed = false
  const prefix = join(assertTempStateDir(), 'watchers.json.')
  const stub = t.mock.method(fs, 'writeFileSync', function (file, ...args) {
    if (typeof file === 'string' && file.startsWith(prefix) && file.endsWith('.tmp')) {
      failed = true
      throw Object.assign(new Error('TEMOIN_PRIVE'), { code: 'ENOSPC' })
    }
    return original(file, ...args)
  })
  syncBuiltinESMExports()
  noteEvent(w, 'timeout', 'Délai dépassé')
  try { persistEntry(w) } finally { stub.mock.restore(); syncBuiltinESMExports() }
  assert.ok(failed)
  assert.equal(live().events?.length || 0, 0)
  noteEvent(w, 'observe', 'Reprise')
  persistEntry(w)
  persistEntry(w)
  assert.deepEqual(live().events.map(e => e.kind), ['timeout', 'observe'])
})

test('décisions · limiter le journal et ne rien transférer à une veille recréée', () => {
  save(entry())
  const w = live()
  for (let i = 0; i < 30; i++) noteEvent(w, 'observe', String(i))
  persistEntry(w)
  assert.equal(live().events.length, 20)
  assert.equal(live().events[0].text, '10')
  const replacement = { ...entry(), createdAt: '2024-01-01T10:00:00Z', events: [] }
  save(replacement)
  noteEvent(w, 'error', 'Panne antérieure')
  persistEntry(w)
  assert.deepEqual(live().events, [])
})
