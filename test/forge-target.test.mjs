import test from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import { parseRepoSpec } from '../lib/watch.js'
import { listGitlabItems } from '../lib/gitlab.js'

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
})
test('Une requête GitLab avec identifiants refuse toute redirection', async () => {
  let options
  await listGitlabItems({ repo: 'a/b', token: 'fictif', fetchImpl: async (url, init) => {
    options = init
    return Response.json([])
  } })
  assert.equal(options.redirect, 'error')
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
