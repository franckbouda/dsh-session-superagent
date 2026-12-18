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

for (const provider of ['github', 'gitlab']) {
  const identity = (id, name = 'membre') => async path => {
    assert.equal(path, 'user')
    return { status: 200, data: { id, login: name, username: name, email: 'prive@example.invalid' } }
  }

  for (const kind of ['issue', 'pr', 'repository']) {
    test(provider + ' · ' + kind + ' bloque le changement de compte avant le contenu et conserve le dernier relevé', async () => {
      const w = create(provider, kind)
      const poll = accountRequest => __test.pollWatcher({}, w, 60000, brand, {
        accountRequest, request: async () => ({ status: 404 }), wake: assert.fail,
      })
      await poll(identity(35))
      const expected = live(w.id).forgeAccount
      assert.equal(expected.id, '35')
      assert.equal(expected.login, 'membre')
      assert.ok(!JSON.stringify(expected).includes('prive@'))
      await poll(identity(35, 'renomme'))
      assert.equal(live(w.id).forgeAccount.login, 'renomme')
      const pending = [{ id: 'attente', at: new Date().toISOString() }]
      const lastCompleteAt = '2026-09-10T00:00:00.000Z'
      if (kind === 'repository') {
        __test.writeState({}, { ackWatcher: { id: w.id, settle: stored => ({ ...stored,
          repositoryJournal: { ...stored.repositoryJournal, pending, lastCompleteAt, complete: true } }) } })
      }
      for (const accountRequest of [identity(88, 'renomme'), async () => ({ status: 403 }), async () => { throw Error('réseau') }]) {
        let content = 0
        await __test.pollWatcher({}, w, 60000, brand, {
          accountRequest, request: async () => { content++; return { status: 404 } }, wake: assert.fail,
        })
        assert.equal(content, 0)
        assert.match(w.lastError, /compte/)
        assert.equal(live(w.id).forgeAccount.id, '35')
        if (kind === 'repository') {
          const journal = live(w.id).repositoryJournal
          assert.equal(journal.complete, false)
          assert.deepEqual(journal.pending, pending)
          assert.equal(journal.lastCompleteAt, lastCompleteAt)
          assert.equal(journal.coverage.issues.status, 'partial')
          assert.equal(journal.requests, 1)
        }
      }
      __test.writeState({ watchers: { [w.id]: { ...w, forgeAccount: { ...expected, id: '999' } } } })
      assert.equal(live(w.id).forgeAccount.id, '35')
    })
  }
  test(provider + ' · deux sondages concurrents ne peuvent pas associer deux identités', async () => {
    const first = create(provider, 'issue')
    const second = structuredClone(first)
    const calls = []
    const poll = (w, id) => __test.pollWatcher({}, w, 60000, brand, {
      accountRequest: identity(id), request: async () => { calls.push(id); return { status: 404 } },
    })
    await Promise.all([poll(first, 17), poll(second, 18)])
    assert.equal(calls.length, 1)
    assert.equal(live(first.id).forgeAccount.id, String(calls[0]))
    assert.ok([first, second].some(w => w.lastError.includes('compte')))
  })
}
