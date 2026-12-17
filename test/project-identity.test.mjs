import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule } from '../lib/repository-rules.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-identite-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('identite')
const { __test } = await import('../lib/index.js')
const brand = { locale: 'fr', gitlabHosts: ['git.exemple.fr'] }
const live = id => __test.readState().watchers[id]

function create(provider, kind, projectId = 12) {
  const id = [kind, provider, 'demo/app#essai'].join(':')
  const entry = {
    id, kind, provider, repo: 'demo/app', sessionId: 'essai', enabled: true, observe: true,
    createdAt: new Date().toISOString(), ...(projectId && { projectId }),
    ...(provider === 'gitlab' && { host: brand.gitlabHosts[0] }),
    ...(kind === 'repository' && { repositoryRule: repositoryRule({ families: ['issues'], delivery: 'observe' }) }),
  }
  process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-identite-')
  assert.ok(!__test.writeState({ watchers: { [id]: entry } }).writeError)
  return live(id)
}

for (const provider of ['github', 'gitlab']) {
  const root = provider === 'github' ? 'repos/demo/app' : 'projects/demo%2Fapp'
  const identify = (id, name = 'demo/app') => ({
    status: 200, data: { id, [provider === 'github' ? 'full_name' : 'path_with_namespace']: name },
  })

  test(provider + ' · le premier sondage du dépôt respecte le projet reconnu à la création', async () => {
    const entry = create(provider, 'repository')
    const reads = []
    let hooks = 0
    const poll = id => __test.pollRepository({}, live(entry.id), 60000, brand, {
      request: async path => {
        reads.push(path)
        return path === root ? identify(id) : { status: 200, data: [] }
      },
      relay: { endpoint: 'https://relais.example.test', token: 'fictif' },
      fetchImpl: async () => { hooks++; return new Response('', { status: 503 }) },
    })
    await poll(13)
    assert.deepEqual(reads, [root])
    assert.equal(hooks, 0)
    assert.match(live(entry.id).repositoryJournal.coverage.issues.reason, /remplacé/)
    assert.equal(live(entry.id).projectId, 12)
    await poll(12)
    assert.ok(reads.length > 2)
    assert.equal(hooks, 1)
    assert.equal(live(entry.id).repositoryJournal.state.projectId, '12')
  })

  for (const kind of ['issue', 'pr']) {
    test(provider + ' · ' + kind + ' refuse le remplacement et le renommage avant toute lecture de contenu', async () => {
      const entry = create(provider, kind)
      const reads = []
      for (const reply of [identify(13), identify(12, 'demo/autre')]) {
        await __test.pollWatcher({}, entry, 60000, brand, {
          request: async path => { reads.push(path); return reply },
          ghRun: assert.fail, fetchImpl: assert.fail, wake: assert.fail, selfLogin: 'essai',
        })
        assert.match(entry.lastError, /remplacé|renommé/)
        assert.equal(entry.lastConsumedAt, undefined)
        assert.equal(entry.lastWake, undefined)
        assert.equal(live(entry.id).projectId, 12)
      }
      assert.deepEqual(reads, [root, root])
    })
  }

  test(provider + ' · l’identité vérifiée persiste pour une ancienne veille et ne peut pas être écrasée', async () => {
    const entry = create(provider, 'issue', null)
    const stale = live(entry.id)
    const verify = (row, id) => __test.verifyPollProject(row, 60000, brand, async () => identify(id))
    assert.equal(await verify(entry, 12), true)
    assert.equal(live(entry.id).projectId, 12)
    assert.equal(await verify(stale, 13), false)
    assert.equal(live(entry.id).projectId, 12)
    assert.equal(await verify(live(entry.id), 12), true)
    const limited = live(entry.id)
    const now = Date.now()
    assert.equal(await __test.verifyPollProject(limited, 60000, brand, async () =>
      ({ status: 403, headers: { 'retry-after': '90' } })), false)
    assert.ok(Date.parse(limited.nextAt) >= now + 90000)
    assert.equal(limited.deferReason, 'ratelimit')
  })
}
