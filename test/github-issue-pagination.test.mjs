import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { parseGhInclude } from '../lib/gh-format.js'
import { mergePollResult } from '../lib/watch.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('github-issue-pagination-')
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('github-issue-pagination')
const { __test } = await import('../lib/index.js')

const ctx = { agents: { get: () => ({ status: 'idle' }) } }
const date = '2026-12-01T10:00:00Z'
const issue = (number, fields = {}) => ({
  number, title: 'item ' + number, state: 'open', updated_at: date,
  user: { login: 'author' }, labels: [], assignees: [], comments: 0, ...fields,
})
const entryFor = (id) => ({
  id, repo: 'sample/repo', provider: 'github', sessionId: 'session', enabled: true,
  observe: true, seen: {}, filters: {}, etag: '"old"', lastFreshAt: '2026-11-30T12:00:00Z',
})
const page = (items, tag, next) => ({
  code: 0, stderr: '',
  stdout: ['HTTP/2 200 OK', 'ETag: ' + tag,
    ...(next ? ['Link: <https://api.github.com/repositories/123/issues?page=' + next + '>; rel="next"'] : []),
    '', JSON.stringify(items)].join('\r\n'),
})
function poll(entry, response, deps = {}) {
  const requests = []
  const ghRun = async (_file, args) => { requests.push(args); return response }
  return __test.pollOnce(ctx, entry, 60000, null, { ...deps, ghRun }).then(() => {
    assert.equal(requests.length, 1, 'one list request per tick')
    return requests[0]
  })
}

test('GitHub issue polling resumes across ticks and reloads, retaining PRs and retrying an incomplete page', async () => {
  const original = entryFor('burst')
  const rows = Array.from({ length: 20 }, (_, i) => issue(i + 1, { pull_request: {} }))
  const first = await poll(original, page(rows, '"first"', 2))
  assert.ok(first.includes('If-None-Match: "old"'))
  assert.equal(original.etag, '"old"')
  assert.equal(Object.keys(original.obs).length, 20)
  const entry = JSON.parse(JSON.stringify(mergePollResult(entryFor('burst'), original)))
  const failed = await poll(entry, { code: 1, stderr: 'gh: Forbidden (HTTP 403)', stdout: 'HTTP/2 403 Forbidden\r\n\r\n{}' })
  assert.match(failed[2], /[?&]page=2(?:&|$)/)
  assert.ok(!failed.includes('-H'))
  assert.equal(entry.etag, '"old"')
  assert.equal(Object.keys(entry.obs).length, 20)
  const headCheck = await poll(entry, { code: 1, stderr: 'HTTP 304 Not Modified', stdout: '' })
  assert.ok(headCheck.includes('If-None-Match: "first"'))
  assert.doesNotMatch(headCheck[2], /[?&]page=/)
  const last = await poll(entry, page([issue(21)], '"last-page"', 0))
  assert.deepEqual(last, failed)
  assert.ok(entry.obs['issue:21'].observedRound > 0)
  assert.equal(entry.etag, '"first"')
  const cached = await poll(entry, { code: 1, stderr: 'HTTP 304 Not Modified', stdout: '' })
  assert.ok(cached.includes('If-None-Match: "first"'))
  assert.equal(entry.deferReason, 'unchanged')
})

test('GitHub polling revisits updates that move to the head during a multi-tick scan', async () => {
  const entry = entryFor('reordered')
  await poll(entry, page([issue(1)], '"first"', 2))
  await poll(entry, page([issue(1), issue(2)], '"p2"', 0))
  const changedAt = '2026-12-01T11:00:00Z'
  const head = await poll(entry, page([issue(3, { updated_at: changedAt }), issue(1)], '"changed"', 2))
  assert.ok(head.includes('If-None-Match: "first"'))
  assert.ok(entry.obs['issue:3'].observedRound > 0)
  await poll(entry, page([issue(2)], '"p2"', 0))
  assert.equal(entry.etag, '"changed"')
})

test('GitHub restarts a deferred first page without accepting its ETag or losing the remaining batch', async () => {
  const entry = entryFor('deferred')
  entry.observe = false
  entry.wakeTimes = [Date.now()]
  entry.maxWakesPerHour = 1
  const head = page([issue(1), issue(2)], '"next"', 2)
  await poll(entry, head)
  assert.equal(entry.deferReason, 'cap-watcher')
  assert.equal(entry.etag, '"old"')
  entry.observe = true
  const retried = await poll(entry, head)
  assert.doesNotMatch(retried[2], /[?&]page=2/)
  assert.equal(entry.etag, '"old"')
  await poll(entry, page([issue(3)], '"p2"', 0))
  assert.ok(entry.obs['issue:3'].observedRound > 0)
  assert.equal(entry.etag, '"next"')
})

test('wake messages name the watched forge through the production issue delivery path', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404, json: async () => ({}) }))
  for (const [provider, label] of [['gitlab', 'GitLab'], ['github', 'GitHub'], ['gitee', 'Gitee']]) {
    const entry = { ...entryFor(provider), provider, observe: false }
    __test.writeState({ watchers: { [entry.id]: entry } })
    let wakeText
    await __test.pollWithItems(ctx, entry, 60000, { body: JSON.stringify([issue(1)]) }, { locale: 'fr' }, {
      wake(_ctx, _session, text) { wakeText = text },
    })
    assert.match(wakeText.split('\n').at(-1), new RegExp(label + '\\b'))
  }
})

test('a stripped quota header differs from an exhausted primary quota', () => {
  assert.equal(parseGhInclude('HTTP/2 200 OK\r\n\r\n[]').remaining, null)
  assert.equal(parseGhInclude('HTTP/2 200 OK\r\nX-RateLimit-Remaining: 0\r\n\r\n[]').remaining, 0)
})

test('a successful partial wake does not advance beyond undelivered issues on its page', async () => {
  const entry = { ...entryFor('partial'), observe: false, batchLimit: 1 }
  __test.writeState({ watchers: { [entry.id]: entry } })
  let settle
  const head = page([issue(31), issue(32)], '"page-one"', 2)
  const deps = { wake(_ctx, _session, _text, callback) { settle = callback } }
  await poll(entry, head, deps)
  assert.equal(typeof settle, 'function')
  settle({ ok: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(Object.values(entry.obs).filter((row) => row.delivered).length, 1)
  assert.equal(entry.githubIssueScan.page, 1)
  assert.equal(entry.etag, '"old"')
  const second = await poll(entry, head, deps)
  assert.ok(!second.includes('-H'))
  settle({ ok: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(entry.githubIssueScan.page, 2)
  assert.ok(entry.obs['issue:31'].delivered)
  assert.ok(entry.obs['issue:32'].delivered)
})

test('an empty last page completes a resumed scan', async () => {
  const entry = entryFor('empty-tail')
  await poll(entry, page([issue(1)], '"head"', 2))
  await poll(entry, { code: 0, stdout: 'HTTP/2 204 No Content\r\n\r\n', stderr: '' })
  assert.equal(entry.githubIssueScan, null)
  assert.equal(entry.etag, '"head"')
})

test('new and undated legacy watchers baseline page one without walking the historic repository', async () => {
  const prior = '2020-01-01T00:00:00Z'
  const head = Array.from({ length: 20 }, (_, i) => issue(i + 1, { updated_at: prior }))
  for (const dates of [
    { createdAt: date, lastFreshAt: null },
    { createdAt: date, lastFreshAt: 'bad timestamp' },
    { lastFreshAt: null, createdAt: null },
  ]) {
    const entry = { ...entryFor('old-repo'), ...dates }
    await poll(entry, page(head, '"baseline"', 2))
    assert.equal(entry.githubIssueScan, null)
    assert.equal(Object.keys(entry.obs).length, 20)
    const next = await poll(entry, page([issue(50)], '"change"', 0))
    assert.doesNotMatch(next[2], /[?&]page=/)
    assert.ok(next.includes('If-None-Match: "baseline"'))
    assert.ok(entry.obs['issue:50'])
  }
})

test('catch-up retains the success or creation boundary through errors and ignores older history in the tail', async () => {
  const since = '2026-11-30T12:00:00Z'
  const older = '2025-01-01T00:00:00Z'
  for (const dates of [
    { lastFreshAt: since, createdAt: older },
    { lastFreshAt: null, createdAt: since },
  ]) {
    const entry = { ...entryFor('downtime'), ...dates, lastPoll: new Date().toISOString() }
    await poll(entry, { code: 1, stderr: 'network unavailable', stdout: '' })
    await poll(entry, page(Array.from({ length: 20 }, (_, i) => issue(i + 1)), '"head"', 2))
    assert.equal(entry.githubIssueScan.page, 2)
    const tail = await poll(entry, page([issue(21, { updated_at: since }), issue(22, { updated_at: older })], '"tail"', 3))
    assert.match(tail[2], /[?&]page=2(?:&|$)/)
    assert.equal(entry.githubIssueScan, null)
    assert.ok(entry.obs['issue:21'])
    assert.equal(entry.obs['issue:22'], undefined)
    assert.equal(entry.etag, '"head"')
  }
})

test('a permanently failing continuation still observes new activity on page one', async () => {
  const entry = entryFor('blocked-tail')
  await poll(entry, page([issue(1)], '"head"', 2))
  const refused = { code: 1, stderr: 'gh: Forbidden (HTTP 403)', stdout: '' }
  for (const number of [40, 41]) {
    const continuation = await poll(entry, refused)
    assert.match(continuation[2], /[?&]page=2(?:&|$)/)
    const headCheck = await poll(entry, page([issue(number)], '"changed"', 2))
    assert.doesNotMatch(headCheck[2], /[?&]page=/)
    assert.ok(entry.obs['issue:' + number])
    assert.equal(entry.githubIssueScan.page, 2)
    assert.equal(entry.etag, '"old"')
  }
})

test('a late callback from a different watcher snapshot cannot rewind the persisted scan', async () => {
  const timer = { ...entryFor('concurrent'), observe: false }
  __test.writeState({ watchers: { [timer.id]: timer } })
  let settle
  await poll(timer, page([issue(51)], '"timer"', 2), {
    wake(_ctx, _session, _text, callback) { settle = callback },
  })
  const manual = { ...__test.readState().watchers[timer.id], observe: true }
  manual.lastFreshAt = timer.lastFreshAt
  __test.writeState({ watchers: { [timer.id]: mergePollResult(manual, timer) } })
  await poll(manual, page([issue(51)], '"manual"', 2))
  __test.writeState({ watchers: { [timer.id]: manual } })
  await poll(manual, page([issue(52)], '"tail"', 0))
  __test.writeState({ watchers: { [timer.id]: manual } })
  assert.equal(manual.githubIssueScan, null)
  settle({ ok: true })
  await new Promise((resolve) => setImmediate(resolve))
  const durable = __test.readState().watchers[timer.id]
  assert.equal(durable.githubIssueScan, null)
  assert.equal(durable.etag, '"manual"')
  assert.equal(durable.githubIssueRevision, manual.githubIssueRevision)
  const next = await poll(timer, { code: 1, stderr: 'HTTP 304 Not Modified', stdout: '' })
  assert.ok(next.includes('If-None-Match: "manual"'))
})
