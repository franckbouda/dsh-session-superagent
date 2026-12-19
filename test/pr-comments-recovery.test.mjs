import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { parsePrCursor } from '../lib/pr-watch.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('pr-comments-recovery-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('pr-comments-recovery.test.mjs')

const { __test: { pollPrOnce } } = await import('../lib/index.js')
const numbers = (start, count) => Array.from({ length: count }, (_, i) => start + i)
let scenario = 0

// Réponses de forge simulées. Les commentaires REST traversent les vrais décodeurs des deux forges.
function discussion(provider, initial = 1) {
  const sessionId = 'reprise-' + (++scenario)
  const entry = {
    id: 'pr:o/r#' + sessionId, repo: 'o/r', provider, sessionId, kind: 'pr', intervalSec: 300,
    enabled: true, watermarkVersion: 2, seenComments: {}, obs: {}, round: 0,
    maxWakesPerHour: 200, sessionMaxWakes: 200,
  }
  const wakes = []
  const pages = []
  const messages = []
  const calls = []
  let quota
  let failure
  function add(count, author = 'alice') {
    for (const id of numbers(messages.length + 1, count)) {
      messages.push({
        id, body: 'message-' + id, created_at: new Date(Date.UTC(2026, 8, 1, 0, 0, id)).toISOString(),
        user: { login: author }, author: { username: author },
      })
    }
  }
  add(initial - 1, 'me')
  add(1)
  function readPage(url) {
    const page = Number(url.searchParams.get('page'))
    const size = Number(url.searchParams.get('per_page'))
    assert.equal(size, 100)
    assert.ok(Number.isInteger(page) && page > 0)
    pages.push(page)
    if (failure === page) return null
    const list = url.searchParams.get('sort') === 'desc' ? [...messages].reverse() : messages
    return list.slice((page - 1) * size, page * size)
  }
  const deps = {
    selfLogin: 'me',
    wake(ctx, sessionId, text, settled) {
      wakes.push(Array.from(text.matchAll(/message-(\d+)/g), ([, id]) => Number(id)))
      settled({ ok: true })
      return { ok: true }
    },
    ghRun: async (file, args) => {
      if (args[1] !== 'graphql') {
        if (args[1].includes('/issues/8/comments')) {
          calls.push('suivante')
          return { code: 0, stdout: '[]' }
        }
        calls.push('commentaires')
        assert.match(args[1], /^repos\/o\/r\/issues\/7\/comments\?/)
        const items = readPage(new URL(args[1], 'https://exemple.invalid'))
        if (!items && quota) {
          const stdout = 'HTTP/2 ' + quota.status + '\r\nRetry-After: 73\r\n\r\nDétail confidentiel'
          return { code: 1, stderr: 'HTTP ' + quota.status, stdout: args.includes('--include') ? stdout : '' }
        }
        return items ? { code: 0, stdout: JSON.stringify(items) } : { code: 1, stderr: 'HTTP 503' }
      }
      calls.push('liste')
      const node = {
        number: 7, title: 'PR 7', headRefName: 'b', headRefOid: 'aaa1111',
        headRepository: { nameWithOwner: 'fork/r' }, baseRepository: { nameWithOwner: 'o/r' },
        comments: {
          pageInfo: { hasPreviousPage: messages.length > 100 },
          nodes: messages.slice(-100).map(c => ({ databaseId: c.id, body: c.body, author: c.user, createdAt: c.created_at })),
        },
      }
      return { code: 0, stdout: JSON.stringify({ data: { search: { nodes: quota ? [node, { ...node, number: 8 }] : [node], pageInfo: { hasNextPage: false } } } }) }
    },
    listGitlabMrPs: async () => {
      calls.push('liste')
      const mr = { number: 7, headRepo: 'fork/r', baseRepo: 'o/r', headOid: 'aaa1111', pipelineStatus: 'success' }
      return { ok: true, prs: quota ? [mr, { ...mr, number: 8 }] : [mr] }
    },
    fetchGitlabMrApprovals: async () => {
      calls.push('approbations')
      return { ok: true, approvals: [] }
    },
    fetchImpl: async url => {
      if (url.includes('/merge_requests/8/notes')) {
        calls.push('suivante')
        return new Response('[]')
      }
      calls.push('commentaires')
      assert.match(url, /\/merge_requests\/7\/notes\?/)
      const items = readPage(new URL(url))
      if (!items && quota) return new Response('Détail confidentiel', { status: quota.status, headers: { 'Retry-After': '73' } })
      return { ok: Boolean(items), status: items ? 200 : 503, headers: {}, text: async () => JSON.stringify(items) }
    },
  }
  const cursor = () => parsePrCursor(entry.obs['pr:7/comment']?.delivered?.cursor).commentId
  async function poll(failPage) {
    pages.length = 0
    calls.length = 0
    failure = failPage
    entry.nextAt = null // Reprendre aussitôt après l’erreur simulée.
    await pollPrOnce({}, entry, 300_000, null, deps)
    assert.ok(pages.length <= (provider === 'github' ? 10 : 11), 'Le nombre de lectures de commentaires par demande doit rester borné')
  }
  return {
    add, poll, cursor, wakes, pages, calls, entry,
    hideEarlier: () => messages.shift(),
    quota: status => { quota = status ? { status } : null },
    beforeRetry: () => pollPrOnce({}, entry, 300_000, null, deps),
  }
}

for (const [provider, count] of [['github', 101], ['gitlab', 1001]]) {
  test(provider + ' — après le premier commentaire, restituer les ' + count + ' suivants une seule fois', async () => {
    const d = discussion(provider)
    await d.poll()
    assert.deepEqual(d.wakes, [[1]])
    d.add(count)
    await d.poll()
    assert.deepEqual(d.wakes[1], numbers(2, 10))
    assert.equal(d.cursor(), 11)
    for (let i = 10; i < count; i += 10) await d.poll()
    await d.poll()
    assert.deepEqual(d.wakes.flat(), numbers(1, count + 1))
    assert.equal(d.cursor(), count + 1)
    assert.equal(d.wakes.length, 1 + Math.ceil(count / 10))
  })

  test(provider + ' — une panne de la deuxième page conserve le point de reprise', async () => {
    const d = discussion(provider, 99)
    await d.poll()
    assert.equal(d.cursor(), 99)
    d.add(count + 200)
    await d.poll(2)
    assert.ok(d.pages.includes(2))
    assert.equal(d.cursor(), 99)
    assert.equal(d.wakes.length, 1)
    assert.ok(d.entry.lastError)
    assert.equal(d.entry.deferReason, null, 'ne pas annoncer une liste inchangée quand la page est illisible')
    assert.equal(d.entry.lastDeferred, null)
    await d.poll()
    assert.equal(d.entry.lastError, null)
    assert.deepEqual(d.wakes[1], numbers(100, 10))
    assert.equal(d.cursor(), 109)
  })

  test(provider + ' — une longue série de messages personnels se franchit en plusieurs contrôles sans les livrer', async () => {
    const d = discussion(provider)
    await d.poll()
    d.add(1150, 'me')
    d.add(130)
    await d.poll()
    assert.equal(d.cursor(), 1)
    assert.equal(d.wakes.length, 1)
    const scan = d.entry.obs['pr:7/comment'].commentScan
    assert.equal(d.entry.deferReason, 'truncated')
    assert.ok(scan?.page > 1)
    assert.doesNotMatch(JSON.stringify(scan), /message-|alice|\bme\b/)
    await d.poll()
    assert.ok(d.pages.includes(scan.page))
    assert.deepEqual(d.wakes[1], numbers(1152, 10))
    assert.equal(d.cursor(), 1161)
  })

  test(provider + ' — une ancre déplacée oblige à vérifier de nouveau la première page', async () => {
    const d = discussion(provider)
    await d.poll()
    d.add(1100, 'me')
    d.add(130)
    await d.poll()
    const scan = d.entry.obs['pr:7/comment'].commentScan
    assert.equal(d.entry.deferReason, 'truncated')
    assert.ok(scan?.page > 1)
    d.hideEarlier()
    await d.poll()
    assert.ok(d.pages.indexOf(scan.page) < d.pages.lastIndexOf(1))
    assert.equal(d.cursor(), 1)
    await d.poll()
    assert.deepEqual(d.wakes[1], numbers(1102, 10))
  })

  test(provider + ' — une fenêtre récente recouvrant le curseur suffit sans relire les anciennes pages', async () => {
    const d = discussion(provider, 98)
    await d.poll()
    d.add(3)
    await d.poll()
    assert.deepEqual(d.wakes, [[98], [99, 100, 101]])
    assert.deepEqual(d.pages, provider === 'github' ? [] : [1])
  })

  for (const status of [429, 403]) {
    test(provider + ' — un ' + status + ' avec Retry-After en page 2 interrompt les autres contributions', async () => {
      const d = discussion(provider, 99)
      await d.poll()
      d.add(count + 200)
      d.quota(status)
      const now = Date.now()
      await d.poll(2)
      assert.ok(d.pages.includes(2))
      assert.equal(d.cursor(), 99)
      assert.equal(d.wakes.length, 1)
      assert.equal(d.entry.deferReason, 'ratelimit')
      assert.equal(d.entry.needsReauth, false)
      assert.ok(Date.parse(d.entry.nextAt) >= now + 73_000)
      assert.ok(Date.parse(d.entry.nextAt) <= Date.now() + 73_000)
      assert.doesNotMatch(JSON.stringify(d.entry), /Détail confidentiel/)
      assert.ok(!d.calls.includes('suivante'))
      assert.ok(!d.calls.includes('approbations'))
      const calls = d.calls.length
      await d.beforeRetry()
      assert.equal(d.calls.length, calls)
      d.quota(null)
      await d.poll()
      assert.deepEqual(d.wakes[1], numbers(100, 10))
      assert.equal(d.cursor(), 109)
    })
  }
}
