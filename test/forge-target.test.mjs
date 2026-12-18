import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import { parseRepoSpec } from '../lib/watch.js'
import { listGitlabItems } from '../lib/gitlab.js'
import { createGithubProvider, createGitlabProvider } from '../lib/rooms/data-provider.js'

const gitlabHosts = ['un.example.org', 'deux.example.org']
const repos = ['github:acme/demo', 'gitlab:acme/demo', ...gitlabHosts.map(host => 'https://' + host + '/acme/demo')]
process.env.DSH_SUPERAGENT_STATE = tempDir('cibles-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
globalThis.fetch = async () => { throw new Error('Réseau interdit dans ce test') }
const mod = await import('../lib/index.js')
let sessionId = 'locale'
const tools = {}
mod.apply({
  tools: { register: t => { tools[t.name] = t } },
  webServer: { register: () => () => {} },
  agents: { currentInitiator: () => ({ id: sessionId }), get: () => null },
  get: () => null, on() {}, effect: f => f(), inject() {},
}, { locale: 'fr', gitlabHosts })
const invoke = async (name, repo, extra = {}) => JSON.parse(await tools[name].execute({ repo, format: 'json', ...extra }))
const state = () => mod.__test.readState()
test('Un refus de cible par l’outil GitHub donne le motif sans proposer de diagnostic réseau', async () => {
  const result = await tools.github.execute({ method: 'POST', path: 'https://exemple.invalid/a/b', confirm: true })
  assert.match(result, /chemin de l’API GitHub/)
  assert.doesNotMatch(result, /non classée|watch_doctor/)
})
for (const order of [repos, repos.toReversed()]) {
  test('Homonymes sur quatre forges, première cible ' + order[0], async () => {
    process.env.DSH_SUPERAGENT_STATE = tempDir('homonymes-')
    for (const repo of order) {
      for (const name of ['watch_start', 'watch_pr_start']) await invoke(name, repo, { intervalSec: 3600 })
    }
    assert.equal(Object.keys(state().watchers).length, 8)
    const ack = { number: 7, label: 'a\u0001b', comment: false, pr: 7, commentId: 18 }
    for (const name of ['watch_ack', 'watch_pr_ack', 'watch_stop', 'watch_pr_stop']) {
      const result = await invoke(name, 'acme/demo', ack)
      assert.match(result.error, /Plusieurs veilles/, name)
      assert.match(result.error, /un\.example\.org/)
      assert.equal(state().outbox?.length || 0, 0)
    }
    for (const [i, repo] of repos.entries()) {
      await invoke('watch_ack', repo, ack)
      const msg = state().outbox.at(-1)
      const host = gitlabHosts[i - 2] || ''
      const prefix = i === 0 ? 'github' : host ? 'gitlab@' + host : 'gitlab'
      assert.equal(msg.ticketId, 'ticket:' + prefix + ':acme/demo#7')
      assert.equal(msg.channel.host, host)
      assert.equal(msg.channel.sessionId, sessionId)
      assert.equal((await invoke('watch_pr_ack', repo, ack)).ok, true)
      const id = (i === 0 ? '' : 'gitlab:') + (host ? host + '/' : '') + 'acme/demo#locale'
      assert.equal(state().watchers['pr:' + id].seenComments[7], 18)
      for (const name of ['watch_pr_stop', 'watch_stop']) {
        const response = await invoke(name, repo, { delete: true })
        assert.equal(response.id, (name === 'watch_pr_stop' ? 'pr:' : '') + id)
        assert.equal(response.ok, true)
      }
    }
    assert.deepEqual(state().watchers, {})
  })
}
test('Une URL complète conserve son hôte si le groupe ressemble à une instance', () => {
  const spec = parseRepoSpec('https://gitlab.com/un.example.org/acme/demo', undefined, { gitlabHosts })
  assert.equal(spec.host, undefined)
  assert.equal(spec.repo, 'un.example.org/acme/demo')
  assert.deepEqual(parseRepoSpec(spec.spec, undefined, { gitlabHosts }), spec)
})

for (const publicFirst of [true, false]) test('Un groupe homonyme et une instance coexistent, GitLab.com en premier = ' + publicFirst, async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('homonymes-groupes-')
  const pub = 'https://gitlab.com/un.example.org/acme/demo'
  const own = 'https://un.example.org/acme/demo'
  for (const repo of publicFirst ? [pub, own] : [own, pub]) {
    for (const name of ['watch_start', 'watch_pr_start']) assert.equal((await invoke(name, repo)).ok, true)
    assert.equal((await invoke('watch_start', repo, { repositoryRule: { preset: 'all' } })).ok, true)
  }
  const all = Object.values(state().watchers)
  assert.equal(all.length, 6)
  for (const watcher of all) {
    const remote = watcher.host === gitlabHosts[0]
    assert.equal(watcher.repo, remote ? 'acme/demo' : 'un.example.org/acme/demo')
    const action = watcher.kind === 'pr' ? 'watch_pr_stop' : 'watch_stop'
    assert.equal((await invoke(action, watcher.id, { delete: true })).id, watcher.id)
  }
  assert.deepEqual(state().watchers, {})
})

test('Une ancienne veille publique garde son identifiant lorsque son groupe devient un hôte déclaré', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('avant-instance-')
  const watcher = { id: 'gitlab:un.example.org/acme/demo#locale', repo: 'un.example.org/acme/demo',
    provider: 'gitlab', sessionId: 'locale', enabled: true, createdAt: '2026-01-02T03:04:05Z' }
  mod.__test.writeState({ watchers: { [watcher.id]: watcher } })
  const updated = await invoke('watch_start', 'https://gitlab.com/un.example.org/acme/demo')
  assert.equal(updated.id, watcher.id)
  const other = await invoke('watch_start', 'https://un.example.org/acme/demo')
  assert.equal(other.ok, true)
  assert.notEqual(other.id, watcher.id)
  assert.equal(state().watchers[other.id].host, 'un.example.org')
  assert.equal(state().watchers[watcher.id].createdAt, watcher.createdAt)
})

for (const change of ['aucun', 'génération', 'identifiant', 'jeton', 'projet distant', 'archivage pendant la lecture des étiquettes']) {
  test('Acquittement GitLab, relecture entre deux requêtes · ' + change, async t => {
    process.env.DSH_SUPERAGENT_STATE = tempDir('cible-gitlab-')
    const id = 'gitlab:acme/demo#locale'
    const entry = { id, repo: 'acme/demo', sessionId, provider: 'gitlab', projectId: 11,
      enabled: true, createdAt: '2026-01-02T03:04:05Z' }
    const save = patch => mod.__test.writeState({ watchers: { [id]: { ...entry, ...patch } } })
    const token = value => writeFileSync(join(process.env.DSH_SUPERAGENT_STATE, 'secrets.json'), JSON.stringify({ gitlabToken: value }))
    save({})
    token('fictif')
    const calls = []
    const original = globalThis.fetch
    t.after(() => { globalThis.fetch = original })
    globalThis.fetch = async (url, options) => {
      const { pathname } = new URL(url)
      calls.push([options.method, pathname])
      if (pathname.endsWith('/projects/acme%2Fdemo')) return Response.json({ id: change === 'projet distant' ? 99 : 11,
        path_with_namespace: entry.repo, archived: change.startsWith('archivage') && calls.some(([, path]) => path.endsWith('/labels')) })
      if (pathname.endsWith('/labels')) {
        if (change === 'génération') save({ createdAt: '2026-01-02T03:05:00Z' })
        if (change === 'identifiant') save({ projectId: 99 })
        if (change === 'jeton') token('nouveau')
        return Response.json([{ name: 'ok' }])
      }
      return Response.json({ id: 70, project_id: 11, iid: 7, labels: ['ok'] })
    }
    const channel = { type: 'ack', watcherId: id, watcherCreatedAt: entry.createdAt, sessionId,
      provider: 'gitlab', number: '7', repo: entry.repo, label: 'ok', projectId: 11 }
    const result = await mod.__test.sendRuntimeOutboxMessage({}, { ticketId: 'ticket:gitlab:acme/demo#7', channel })
    assert.equal(result.ok, change === 'aucun', JSON.stringify(result))
    assert.deepEqual(calls.filter(([method]) => method !== 'GET'), change === 'aucun' ? [['PUT', '/api/v4/projects/11/issues/7']] : [])
  })
}

for (const change of ['aucun', 'génération', 'projet distant', 'archivage', 'désactivation']) {
  test('Acquittement GitHub, vérification avant chaque mutation · ' + change, async () => {
    let active = true
    const writes = []
    const provider = createGithubProvider({ run: async (_file, args) => {
      assert.equal(args[args.indexOf('--hostname') + 1], 'github.com')
      if (args.includes('POST')) {
        writes.push(args.find(path => path.startsWith('repos/')))
        if (change === 'génération') active = false
      }
      const id = change === 'projet distant' && writes.length ? 99 : 11
      return { code: 0, stdout: JSON.stringify({ id, full_name: 'acme/demo', number: 7,
        archived: change === 'archivage' && writes.length > 0, disabled: change === 'désactivation' && writes.length > 0 }), stderr: '' }
    } })
    const result = await provider.acknowledge({ repo: 'acme/demo', number: '7', label: 'ok', note: 'test',
      projectId: 11, isCurrent: () => active })
    assert.equal(result.ok, change === 'aucun', JSON.stringify(result))
    assert.deepEqual(writes, change === 'aucun' ? ['repos/acme/demo/labels', 'repos/acme/demo/issues/7/labels',
      'repos/acme/demo/issues/7/comments'] : ['repos/acme/demo/labels'])
  })
}
test('Une requête GitLab avec identifiants refuse toute redirection', async () => {
  let options
  await listGitlabItems({ repo: 'a/b', token: 'fictif', fetchImpl: async (url, init) => {
    options = init
    return Response.json([])
  } })
  assert.equal(options.redirect, 'error')
})

test('Une ancienne veille acquiert son numéro de projet une seule fois et refuse la réattribution du chemin', async t => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('ancrage-projet-')
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  let project = 17
  const writes = []
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url)
    if (init.method !== 'GET') writes.push(pathname)
    if (pathname.endsWith('/projects/acme%2Fdemo')) return Response.json({ id: project, path_with_namespace: 'acme/demo', archived: false })
    if (pathname.endsWith('/labels')) return Response.json([{ name: 'ok' }])
    return Response.json({ id: 70, project_id: project, iid: 7, labels: ['ok'] })
  }
  const repo = 'gitlab:acme/demo'
  const created = await invoke('watch_start', repo)
  writeFileSync(join(process.env.DSH_SUPERAGENT_STATE, 'secrets.json'), JSON.stringify({ gitlabToken: 'fictif' }))
  const first = await invoke('watch_ack', repo, { number: 7, label: 'ok' })
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(state().watchers[created.id].projectId, 17)
  project = 18
  assert.equal((await invoke('watch_ack', repo, { number: 8, label: 'ok' })).ok, false)
  assert.equal(state().watchers[created.id].projectId, 17)
  assert.equal(state().outbox.at(-1).channel.projectId, 17)
  assert.deepEqual(writes, ['/api/v4/projects/17/issues/7'])
})

test('Un projet archivé refuse l’acquittement et reste accessible pour rapprocher un reçu existant', async () => {
  const methods = []
  const github = createGithubProvider({ run: async (_file, args) => {
    methods.push(args.includes('POST') ? 'POST' : 'GET')
    if (args.includes('--jq')) assert.match(args.at(-1), /archived/)
    return { code: 0, stdout: JSON.stringify({ id: 7, number: 7, full_name: 'acme/demo', archived: true }) }
  } })
  const gitlab = createGitlabProvider({ fetchImpl: async (url, init) => {
    methods.push(init.method)
    return Response.json({ id: 7, iid: 7, project_id: 7, path_with_namespace: 'acme/demo', archived: true })
  } })
  for (const provider of [github, gitlab]) {
    const args = { repo: 'acme/demo', projectId: 7, number: 7, label: 'ok', note: 'texte' }
    const result = await provider.acknowledge(args)
    assert.equal(result.ok, false)
    assert.match(result.error, /archiv/)
    assert.deepEqual(methods.splice(0), ['GET'])
    const receipt = await provider.acknowledge({ ...args, readOnly: true })
    assert.equal(receipt.ok, true)
    assert.ok(receipt.cursor)
    assert.deepEqual(methods.splice(0), ['GET', 'GET'])
  }
})

test('Une reprise en lecture seule ne pose ni étiquette ni commentaire', async () => {
  const writes = []
  const github = createGithubProvider({ run: async (_file, args) => {
    if (args.includes('POST')) writes.push(args)
    return { code: 0, stdout: JSON.stringify({ id: 7, number: 7, full_name: 'acme/demo' }) }
  } })
  const gitlab = createGitlabProvider({ fetchImpl: async (url, init) => {
    if (init.method !== 'GET') writes.push(url)
    return Response.json({ id: 7, iid: 7, project_id: 7, path_with_namespace: 'acme/demo' })
  } })
  for (const provider of [github, gitlab]) {
    const result = await provider.acknowledge({ repo: 'acme/demo', projectId: 7, number: 7, label: 'ok', note: 'texte', readOnly: true })
    assert.equal(result.ok, true)
    assert.ok(result.cursor)
  }
  assert.deepEqual(writes, [])
})

test('Une veille en observation ou suspendue ne provoque aucune mise en file', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('cible-inactive-')
  const created = await invoke('watch_start', 'gitlab:acme/demo', { observe: true })
  assert.equal((await invoke('watch_ack', created.id, { number: 7 })).ok, false)
  const old = state().watchers[created.id]
  mod.__test.writeState({ watchers: { [old.id]: { ...old, observe: false, enabled: false } } })
  assert.equal((await invoke('watch_ack', old.id, { number: 7 })).ok, false)
  assert.equal(state().outbox?.length || 0, 0)
})

test('Une ligne ancienne, incertaine ou détournée ne déclenche aucun acquittement', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('destinations-')
  const w = { id: 'a', repo: 'o/r', provider: 'local', sessionId: 's1', createdAt: '2026-12-16T21:40:00Z' }
  mod.__test.writeState({ watchers: { a: w } })
  let calls = 0
  const provider = { name: 'local', capabilities: () => ['ack'], list: async () => [], keyOf: String, cursorOf: String, compareCursor: (a, b) => a === b, acknowledge: async () => { calls++; return { ok: true } } }
  const channel = { type: 'ack', watcherId: 'a', watcherCreatedAt: w.createdAt, sessionId: 's1', provider: 'local', number: '3', repo: 'o/r' }
  const send = patch => mod.__test.sendRuntimeOutboxMessage({}, { ticketId: 'ticket:local:o/r#3', channel: { ...channel, ...patch } }, [provider])
  for (const patch of [{ watcherId: 'disparu' }, { watcherCreatedAt: undefined }, { watcherCreatedAt: 'autre' }, { number: 4 }, { repo: 'o/x' }, { host: 'autre.exemple' }, { sessionId: 's2' }, { provider: 'github' }]) {
    assert.equal((await send(patch)).status, 'gone')
  }
  assert.equal(calls, 0)
  assert.equal((await send({})).ok, true)
  assert.equal(calls, 1)
})

test('Un état et des identifiants par profil, sans duplication de l’historique', () => {
  const root = mod.__test.profileStateDir
  const home = tempDir('profils-')
  const desktop = root({ home, name: 'desktop' }, {})
  assert.equal(desktop, home + '/state/session-superagent')
  assert.equal(root({ home, name: 'web' }, {}), desktop + '/profiles/web')
  assert.equal(root(null, { DSH_HOME: home, DSH_PROFILE: 'web' }), desktop + '/profiles/web')
  assert.equal(root({ name: 'web' }, { DSH_SUPERAGENT_STATE: home }), home)
  assert.throws(() => root({ name: '../desktop', home }, {}), /invalide/)
})

test('Un ticket, une demande de fusion et deux instances gardent chacun leur fil', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('fils-')
  for (const host of ['', ...gitlabHosts]) {
    for (const kind of ['issue', 'pr']) {
      await mod.__test.recordRuntimeDelivery({ host, kind, provider: 'gitlab', sessionId, repo: 'acme/demo' }, { number: 2, key: 'ticket-2', title: 'Accès' })
    }
  }
  assert.equal(Object.keys(state().tickets).length, 6)
})
