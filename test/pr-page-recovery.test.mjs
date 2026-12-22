import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { mergePollResult } from '../lib/watch.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-pr-pages-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('pr-page-recovery')
const { __test } = await import('../lib/index.js')
test.beforeEach(t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Transport non simulé') })
})

function watcher(provider) {
  return {
    id: 'pr:' + provider + ':demo/app#test', kind: 'pr', provider, repo: 'demo/app', sessionId: 'test',
    host: provider === 'gitlab' ? 'gitlab.example.org' : undefined,
    enabled: true, observe: false, seenComments: {}, obs: {}, watermarkVersion: 2, round: 0,
  }
}

const poll = (entry, deps) => __test.pollPrOnce({}, entry, 60_000, { locale: 'fr' }, deps)
const restart = entry => JSON.parse(JSON.stringify(mergePollResult(watcher(entry.provider), entry)))

function forge(total) {
  const d = {
    total, selfLogin: 'me', pages: [], calls: [], messages: [],
    wake(_ctx, _id, text, settled) {
      d.messages.push(text)
      settled({ ok: true })
      return { ok: true }
    },
  }
  function pageRows(page) {
    d.pages.push(page)
    const start = (page - 1) * 100
    const ids = Array.from({ length: Math.min(100, d.total - start) }, (_, i) => start + i + 1)
    if (d.overlap && page === 2) ids[0] = 100
    return ids
  }
  function comments(number) {
    d.calls.push(number)
    return number === d.note ? [{ id: 88, body: 'Note déjà livrée', author: { username: 'alice' }, user: { login: 'alice' } }] : []
  }
  d.fetchImpl = async input => {
    const url = new URL(input)
    if (url.pathname.endsWith('/approvals')) return Response.json({ approved_by: [] })
    if (url.pathname.endsWith('/notes')) return Response.json(comments(Number(url.pathname.split('/').at(-2))))
    assert.ok(url.pathname.endsWith('/merge_requests'))
    const page = Number(url.searchParams.get('page'))
    const ids = pageRows(page)
    if (d.failPage === page) {
      if (!d.status) throw new Error('Coupure simulée')
      return new Response('Réponse confidentielle', { status: d.status, headers: d.status === 429 || d.retry ? { 'Retry-After': '73' } : {} })
    }
    return Response.json(ids.map(iid => ({
      iid, source_project: { path_with_namespace: 'me/app' }, target_project: { path_with_namespace: 'demo/app' },
      head_pipeline: { status: 'success' },
    })), { headers: { 'x-next-page': page * 100 < d.total ? String(d.badNext ? page : page + 1) : '' } })
  }
  d.ghRun = async (_file, args) => {
    const path = args.join(' ')
    const rest = path.match(/issues\/(\d+)\/comments/)
    if (rest) return { code: 0, stdout: JSON.stringify(comments(Number(rest[1]))) }
    const cursor = path.match(/after:"page-(\d+)"/)
    const page = cursor ? Number(cursor[1]) + 1 : 1
    const direct = path.includes('pullRequests(')
    assert.match(path, /pageInfo\{hasNextPage endCursor\}/)
    assert.match(path, direct ? /viewerDidAuthor/ : /issueCount/)
    if (direct) assert.match(path, /repository\(owner:"demo",name:"app"\)/)
    const ids = pageRows(page)
    if (d.failPage === page) {
      if (!d.status) return { code: 1, stderr: 'Coupure simulée' }
      return { code: 1, stdout: 'HTTP/2 ' + d.status + '\n' + (d.status === 429 || d.retry ? 'retry-after: 73\n' : '') + '\nRéponse confidentielle' }
    }
    const nodes = ids.map(number => ({
      number, headRepository: { nameWithOwner: 'me/app' }, baseRepository: { nameWithOwner: 'demo/app' },
      viewerDidAuthor: number !== d.foreign, comments: { nodes: [] }, reviews: { nodes: [] },
    }))
    const pageInfo = { hasNextPage: page * 100 < (direct ? d.total : Math.min(d.total, 1000)), endCursor: 'page-' + (d.badNext ? 1 : page) }
    const data = direct
      ? { repository: { pullRequests: { nodes, pageInfo, totalCount: d.total } } }
      : { search: { nodes, pageInfo, issueCount: d.total } }
    return { code: 0, stdout: (args.includes('--include') ? 'HTTP/2 200 OK\n\n' : '') + JSON.stringify({ data }) }
  }
  return d
}

for (const provider of ['github', 'gitlab']) {
  for (const n of (provider === 'github' ? [299, 300, 301, 2001] : [199, 200, 201, 2001])) {
    test(provider + ' parcourt ' + n + ' contributions par tranches bornées après redémarrage', async () => {
      const d = forge(n)
      let e = watcher(provider)
      if (provider === 'github' && n > 1000) d.foreign = 1500
      for (let round = 0; round < 12; round++) {
        const before = d.pages.length
        await poll(e, d)
        assert.ok(d.pages.length - before <= 4, 'trois pages et au plus une détection du plafond GitHub')
        assert.equal(e.lastError, null)
        e = restart(e)
        if (!e.prScan) break
      }
      assert.ok(!e.prScan)
      assert.ok(e.obs['pr:' + n + '/comment'], 'la dernière contribution doit être observée')
      assert.equal(Object.keys(e.obs).length, n - (d.foreign ? 1 : 0))
      if (d.foreign) assert.ok(!e.obs['pr:1500/comment'])
    })
  }

  for (const status of [0, 401, 403, 404, 429, 503]) {
    test(provider + ' abandonne la tranche en cas de panne en page 2 (' + status + ') puis reprend', async () => {
      const d = forge(101)
      let e = watcher(provider)
      d.failPage = 2
      d.status = status
      const now = Date.now()
      await poll(e, d)
      assert.deepEqual(d.pages, [1, 2])
      assert.deepEqual(d.calls, [])
      assert.deepEqual(e.obs, {})
      assert.doesNotMatch(JSON.stringify(e), /Réponse confidentielle/)
      if (status === 429) {
        assert.equal(e.deferReason, 'ratelimit')
        assert.ok(Date.parse(e.nextAt) >= now + 73_000)
      } else {
        assert.ok(e.lastError)
        assert.equal(Boolean(e.needsReauth), status === 401 || status === 403)
      }
      e = restart(e)
      e.nextAt = null
      d.failPage = null
      await poll(e, d)
      assert.equal(Object.keys(e.obs).length, 101)
      assert.equal(e.needsReauth, false)
    })
  }

  test(provider + ' garde la position lorsque deux pages se chevauchent, sans double livraison', async () => {
    const d = forge(101)
    const e = watcher(provider)
    d.note = 101
    await poll(e, d)
    const before = e.obs['pr:101/comment']?.delivered?.cursor
    assert.ok(before)
    assert.equal(d.messages.length, 1)
    d.overlap = true
    await poll(e, d)
    assert.equal(e.obs['pr:101/comment']?.delivered?.cursor, before)
    d.overlap = false
    await poll(e, d)
    assert.equal(d.messages.length, 1)
  })

  test(provider + ' distingue le refus temporaire 403 avec délai du refus permanent', async () => {
    const d = forge(101)
    const e = watcher(provider)
    d.failPage = 2
    d.status = 403
    d.retry = true
    const start = Date.now()
    await poll(e, d)
    assert.equal(e.deferReason, 'ratelimit')
    assert.equal(e.needsReauth, false)
    assert.ok(Date.parse(e.nextAt) >= start + 73_000)
    assert.deepEqual(d.calls, [])
  })

  test(provider + ' reprend la même tranche après une panne sur la cinquième page', async () => {
    const d = forge(501)
    let e = watcher(provider)
    await poll(e, d)
    assert.equal(e.deferReason, 'truncated')
    e = restart(e)
    const saved = structuredClone(e.prScan)
    d.failPage = 5
    d.status = 503
    await poll(e, d)
    e = restart(e)
    assert.deepEqual(e.prScan, saved)
    assert.equal(Object.keys(e.obs).length, 300)
    assert.deepEqual(d.pages, [1, 2, 3, 4, 5])
    d.failPage = null
    e.nextAt = null
    await poll(e, d)
    assert.deepEqual(d.pages.slice(5), [4, 5, 6])
    assert.equal(Object.keys(e.obs).length, 501)
    assert.equal(e.prScan, null)
  })

  test(provider + ' recommence la liste après un changement de compte', async () => {
    const d = forge(301)
    const e = watcher(provider)
    await poll(e, d)
    assert.ok(e.prScan)
    d.selfLogin = 'autre'
    await poll(e, d)
    assert.deepEqual(d.pages, [1, 2, 3, 1, 2, 3])
  })

  test(provider + ' ne déduit pas une fermeture de la dernière tranche seule', async () => {
    const d = forge(301)
    const e = watcher(provider)
    d.note = 1
    await poll(e, d)
    assert.ok(e.prScan)
    const cursor = e.obs['pr:1/comment']?.delivered?.cursor
    assert.ok(cursor)
    await poll(e, d)
    assert.equal(e.obs['pr:1/comment']?.delivered?.cursor, cursor)
    await poll(e, d)
    assert.equal(d.messages.length, 1)
  })

  test(provider + ' refuse une suite cyclique sans boucler ni purger la veille', async () => {
    const d = forge(301)
    d.badNext = true
    const e = watcher(provider)
    e.seenComments = { 999: 33 }
    await poll(e, d)
    assert.ok(d.pages.length <= 3)
    assert.equal(e.seenComments[999], 33)
    assert.ok(!e.prScan)
    assert.ok(e.lastError || e.deferReason === 'truncated')
  })
}

test('GitHub ne purge aucune position en cas de réponse partielle sur la deuxième page', async () => {
  const d = forge(101)
  const e = watcher('github')
  e.seenComments = { 101: 88 }
  const run = d.ghRun
  d.ghRun = async (file, args) => args.join(' ').includes('after:')
    ? { code: 0, stdout: JSON.stringify({ errors: [{ message: 'Contenu distant' }], data: { search: { nodes: [] } } }) }
    : run(file, args)
  await poll(e, d)
  assert.equal(e.deferReason, 'truncated')
  assert.equal(e.seenComments[101], 88)
  assert.deepEqual(d.calls, [])
  assert.doesNotMatch(JSON.stringify(e), /Contenu distant/)
})

test('GitLab suit une page pleine sans en-tête de pagination', async () => {
  const d = forge(101)
  const e = watcher('gitlab')
  const fetch = d.fetchImpl
  d.fetchImpl = async input => {
    const response = await fetch(input)
    response.headers.delete('x-next-page')
    return response
  }
  await poll(e, d)
  assert.deepEqual(d.pages, [1, 2])
  assert.equal(Object.keys(e.obs).length, 101)
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' rejette les indications contradictoires de fin de liste', async () => {
    const d = forge(1)
    const e = watcher(provider)
    e.seenComments = { 7: 55 }
    const fetch = d.fetchImpl
    d.fetchImpl = async input => {
      const response = await fetch(input)
      response.headers.set('x-total-pages', '2')
      return response
    }
    const run = d.ghRun
    d.ghRun = async (file, args) => {
      const result = await run(file, args)
      result.stdout = result.stdout.replace('"issueCount":1', '"issueCount":2')
      return result
    }
    await poll(e, d)
    assert.equal(e.seenComments[7], 55)
    assert.equal(e.deferReason, 'truncated')
    assert.deepEqual(d.calls, [])
  })
}
