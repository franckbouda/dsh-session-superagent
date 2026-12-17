import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { mergePollResult } from '../lib/watch.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-issue-pages-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('issue-pagination')
const { __test } = await import('../lib/index.js')
test.beforeEach(t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Transport non simulé') })
})

function watcher(provider) {
  return {
    id: provider + ':demo/app#test', provider, repo: 'demo/app', sessionId: 'test',
    host: provider === 'gitlab' ? 'gitlab.example.org' : undefined,
    enabled: true, observe: true, filters: {}, obs: {}, watermarkVersion: 2, round: 0,
  }
}

function forge(total) {
  const requests = []
  const options = { requests }
  function collect(url) {
    requests.push(url)
    const page = Number(url.searchParams.get('page') || 1)
    const size = Number(url.searchParams.get('per_page'))
    const start = (page - 1) * size
    const items = Array.from({ length: Math.max(0, Math.min(total - start, size)) }, (_, i) => {
      const number = start + i + 1
      return { iid: number, number, title: 'Ticket ' + number, state: 'open', comments: 0 }
    })
    return { page, items, next: start + size < total, failure: options.failPage === page }
  }
  options.ghRun = async (command, args) => {
    assert.equal(command, 'gh')
    assert.equal(args[1], '--include')
    const url = new URL(args[2], 'https://api.github.com/')
    const { items, next, page, failure } = collect(url)
    if (failure) return { code: 1, stderr: 'HTTP 429', stdout: 'HTTP/2 429\nretry-after: 73\n\n{}' }
    const headers = ['HTTP/2 200 OK', 'etag: "test-' + page + '"']
    if (next) headers.push('link: <https://api.github.com/issues?page=' + (page + 1) + '>; rel="next"')
    if (options.lowQuota === page) headers.push('x-ratelimit-remaining: 1')
    return { code: 0, stdout: headers.join('\n') + '\n\n' + JSON.stringify(items) }
  }
  options.fetchImpl = async (input) => {
    const url = new URL(input)
    assert.equal(url.host, 'gitlab.example.org')
    if (url.pathname.endsWith('/notes')) {
      if (options.failNotes) return new Response('error', { status: 503 })
      return Response.json([])
    }
    const { items, next, page, failure } = collect(url)
    if (failure) return new Response('error', { status: 429, headers: { 'Retry-After': '73' } })
    return Response.json(items, { headers: { 'x-next-page': next ? String(page + 1) : '' } })
  }
  return options
}

const poll = (entry, deps) => __test.pollOnce({}, entry, 60_000, { locale: 'fr' }, deps)
const restart = entry => JSON.parse(JSON.stringify(mergePollResult(watcher(entry.provider), entry)))

for (const [provider, capacity, pages] of [['github', 300, 3], ['gitlab', 200, 10]]) {
  for (const total of [capacity - 1, capacity, capacity + 1, 2001]) {
    test(provider + ' traite ' + total + ' éléments par tranches bornées, y compris après redémarrage', async () => {
      let entry = watcher(provider)
      const deps = forge(total)
      for (let offset = 0; offset < total; offset += capacity) {
        const before = deps.requests.length
        await poll(entry, deps)
        assert.ok(deps.requests.length - before <= pages, 'budget par cycle')
        assert.equal(Object.keys(entry.obs).length, Math.min(offset + capacity, total))
        if (offset + capacity < total) {
          assert.equal(entry.deferReason, 'truncated')
          assert.equal(entry.issueScan.page, deps.requests.length + 1)
          assert.ok(!entry.lastConsumedAt && !entry.etag)
          entry = restart(entry)
        }
      }
      assert.ok(!entry.issueScan)
      assert.ok(entry.obs['issue:' + total])
      assert.equal(deps.requests.length, Math.ceil(total / (capacity / pages)))
      if (provider === 'gitlab') {
        assert.ok(entry.lastConsumedAt)
        assert.ok(deps.requests.every(url => !url.searchParams.has('updated_after')))
      }
    })
  }

  test(provider + ' réessaie une page intermédiaire en panne sans valider le lot ni ignorer le quota', async () => {
    let entry = watcher(provider)
    const deps = forge(capacity)
    deps.failPage = 2
    const now = Date.now()
    await poll(entry, deps)
    assert.equal(deps.requests.length, 2)
    assert.equal(entry.deferReason, 'ratelimit')
    assert.ok(Date.parse(entry.nextAt) >= now + 73_000)
    assert.ok(!entry.lastConsumedAt && !entry.etag)
    assert.deepEqual(entry.obs, {})
    entry = restart(entry)
    deps.failPage = null
    await poll(entry, deps)
    assert.equal(Object.keys(entry.obs).length, capacity)
    assert.equal(deps.requests[2].searchParams.get('updated_after'), null)
  })

  test(provider + ' reprend la deuxième tranche après une coupure, sans revenir au début', async () => {
    let entry = watcher(provider)
    const deps = forge(capacity * 2)
    await poll(entry, deps)
    deps.failPage = pages + 2
    await poll(entry, deps)
    entry = restart(entry)
    assert.equal(entry.issueScan.page, pages + 1)
    assert.equal(Object.keys(entry.obs).length, capacity)
    deps.failPage = null
    await poll(entry, deps)
    assert.ok(!entry.issueScan)
    assert.equal(Object.keys(entry.obs).length, capacity * 2)
  })

  test(provider + ' accepte la forme date HTTP de Retry-After', async () => {
    const entry = watcher(provider)
    const target = new Date(Date.now() + 180_000).toUTCString()
    await poll(entry, {
      ghRun: async () => ({ code: 1, stderr: 'HTTP 429', stdout: 'HTTP/2 429\nretry-after: ' + target + '\n\n{}' }),
      fetchImpl: async () => new Response('error', { status: 429, headers: { 'Retry-After': target } }),
    })
    assert.equal(entry.deferReason, 'ratelimit')
    assert.ok(Date.parse(entry.nextAt) >= Date.parse(target))
  })
}

test('GitHub respecte le quota de la deuxième page avant de demander la troisième', async () => {
  const entry = watcher('github')
  const deps = forge(301)
  deps.lowQuota = 2
  await poll(entry, deps)
  assert.equal(deps.requests.length, 2)
  assert.equal(entry.deferReason, 'quota')
  assert.ok(Date.parse(entry.nextAt) > Date.now())
  assert.ok(!entry.etag)
})

test('GitLab conserve la borne consommée pendant une attente supérieure au recouvrement', async () => {
  const previous = '2026-02-01T10:00:00.000Z'
  let entry = { ...watcher('gitlab'), observe: false, lastConsumedAt: previous, maxWakesPerHour: 1, wakeTimes: [Date.now()] }
  const deps = forge(5)
  await poll(entry, deps)
  assert.equal(entry.deferReason, 'cap-watcher')
  assert.equal(entry.lastConsumedAt, previous)
  entry = restart(entry)
  entry.observe = true
  await poll(entry, deps)
  assert.equal(Object.keys(entry.obs).length, 5)
  assert.ok(deps.requests.every(url => url.searchParams.get('updated_after') === '2026-02-01T09:30:00.000Z'))
  assert.notEqual(entry.lastConsumedAt, previous)
})

test('GitLab ne saute pas de page incomplète en mode commentaires seuls', async () => {
  const entry = { ...watcher('gitlab'), filters: { onlyNewComments: true } }
  const deps = forge(201)
  deps.failNotes = true
  await poll(entry, deps)
  assert.ok(!entry.lastConsumedAt && !entry.issueScan?.page)
  assert.equal(entry.deferReason, 'truncated')
  deps.failNotes = false
  await poll(entry, deps)
  assert.equal(entry.issueScan.page, 11)
  await poll(entry, deps)
  assert.ok(entry.lastConsumedAt)
  assert.ok(!entry.issueScan)
})
