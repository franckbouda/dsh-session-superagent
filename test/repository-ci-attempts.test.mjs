import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const instant = n => new Date(Date.UTC(2026, 1, 1, 12, 0, n)).toISOString()
const sha = 'a'.repeat(40)
const rule = repositoryRule({ preset: 'ci-incidents', branches: ['main'], delivery: 'notify' })
const runUrl = 'https://github.com/demo/app/actions/runs/50'
const attemptPath = i => '/actions/runs/50/attempts/' + i
const run = (i, outcome) => ({
  id: 50, workflow_id: 7, run_attempt: i, head_branch: 'main', head_sha: sha,
  status: outcome ? 'completed' : 'in_progress', conclusion: outcome, updated_at: instant(i * 2), html_url: runUrl,
})
const job = (i, status) => ({
  id: i + 600, run_id: 50, run_attempt: i, head_sha: sha, status: 'completed', conclusion: status,
  name: 'Contrôles', updated_at: instant(i * 2 - 1), html_url: runUrl + '/job/' + (600 + i),
})

function harness(provider = 'github') {
  const gh = provider === 'github'
  const base = gh ? 'repos/demo/app' : 'projects/demo%2Fapp'
  const pages = { '': gh ? { id: 23, full_name: 'demo/app' } : { id: 23, path_with_namespace: 'demo/app' } }
  const calls = []
  let journal = {}, tick = 30
  function latest(i, status) {
    pages['/actions/runs'] = { workflow_runs: [run(i, status)] }
  }
  async function poll(maxRequests = 12) {
    calls.length = 0
    const now = instant(++tick)
    const previous = structuredClone(journal.state)
    const result = await collectRepositoryEvents({
      provider, repo: 'demo/app', state: journal.state, comparisonRule: rule, families: ['ci'], now: Date.parse(now), maxRequests,
      request: async path => {
        const key = path.slice(base.length).split('?')[0]
        calls.push(key)
        const reply = pages[key]
        if (typeof reply?.status === 'number') return reply
        return { status: 200, data: reply ?? (gh && key.endsWith('/jobs') ? { jobs: [] } : []) }
      },
    })
    assert.deepEqual(journal.state, previous)
    assert.equal(result.requests, calls.length)
    assert.ok(result.requests <= maxRequests)
    // Reprendre à chaque tour depuis les seuls champs persistés.
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    return { ...result, pending: journal.pending }
  }
  return { pages, calls, latest, poll }
}

test('GitHub retrouve la tentative échouée entre deux réussites sans doubler les alertes', async () => {
  const h = harness()
  h.latest(1, 'success')
  assert.deepEqual((await h.poll()).events, [])
  h.latest(3, 'success')
  h.pages[attemptPath(2)] = run(2, 'failure')
  h.pages[attemptPath(2) + '/jobs'] = { jobs: [job(2, 'failure')] }
  const result = await h.poll()
  assert.equal(result.coverage.ci.status, 'active')
  assert.deepEqual(result.events.filter(e => e.type === 'pipeline').map(e => [e.attempt, e.action]),
    [[2, 'failed'], [3, 'recovered']])
  assert.deepEqual(result.pending.map(e => e.action), ['failed', 'recovered'])
  assert.equal(result.pending[0].incidentKey, result.pending[1].incidentKey)
  assert.equal(result.pending[0].url, job(2, 'failure').html_url)
  assert.ok(h.calls.includes(attemptPath(2)) && h.calls.includes(attemptPath(2) + '/jobs'))
  assert.deepEqual((await h.poll()).events, [])
  assert.ok(!h.calls.includes(attemptPath(2)))
})

test('GitHub reprend la première tentative inachevée et ne rejoue pas le stock antérieur à la veille', async () => {
  const h = harness()
  h.latest(4, null)
  assert.deepEqual((await h.poll()).events, [])
  assert.deepEqual(h.calls, ['', '/actions/runs', attemptPath(4) + '/jobs'])
  h.latest(5, 'success')
  h.pages[attemptPath(4)] = { ...run(4, 'failure'), updated_at: instant(9) }
  const read = await h.poll()
  assert.deepEqual(read.pending.map(e => e.action), ['failed', 'recovered'])
  assert.ok(h.calls.includes(attemptPath(4)))
})

test('GitHub garde la tentative en attente après quota, panne ou réponse étrangère', async () => {
  const h = harness()
  h.latest(1, 'success')
  await h.poll()
  h.latest(3, 'success')
  for (const reply of [
    { status: 429, headers: { 'Retry-After': '65' } }, { status: 503 },
    { ...run(2, 'failure'), id: 12 }, run(7, 'failure'), { ...run(2, 'failure'), head_sha: 'b'.repeat(40) },
  ]) {
    h.pages[attemptPath(2)] = reply
    const blocked = await h.poll()
    assert.equal(blocked.coverage.ci.status, 'partial')
    assert.match(blocked.coverage.ci.reason, /tentatives GitHub/)
    if (reply.status === 429) assert.equal(blocked.retryAfterSec, 65)
    assert.equal(blocked.state.queues.attempt[0].attempt, 2)
    assert.deepEqual(blocked.pending, [])
    assert.deepEqual(blocked.events, [])
  }
  h.pages[attemptPath(2)] = run(2, 'failure')
  const resumed = await h.poll()
  assert.equal(resumed.coverage.ci.status, 'active')
  assert.deepEqual(resumed.pending.map(e => e.action), ['failed', 'recovered'])
})

test('Un budget de deux requêtes conserve la progression si une nouvelle relance survient', async () => {
  const h = harness()
  h.latest(1, 'success')
  await h.poll()
  h.latest(4, 'success')
  const first = await h.poll(2)
  assert.equal(first.coverage.ci.status, 'partial')
  assert.deepEqual(first.events, [])
  h.pages[attemptPath(2)] = run(2, 'failure')
  h.pages[attemptPath(3)] = run(3, 'cancelled')
  h.pages[attemptPath(4)] = run(4, 'success')
  h.latest(5, 'failure')
  const read = []
  let last
  for (let i = 0; i < 16; i++) {
    last = await h.poll(2)
    read.push(...last.events.filter(e => e.type === 'pipeline').map(e => [e.attempt, e.action]))
  }
  assert.deepEqual(read, [[2, 'failed'], [3, 'canceled'], [4, 'recovered'], [5, 'failed']])
  assert.deepEqual(last.state.queues.attempt, [])
  assert.deepEqual(last.pending.map(e => e.action), ['failed', 'recovered', 'failed'])
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' conserve le lien de la tâche qui a échoué avant son pipeline', async () => {
    const h = harness(provider)
    const gh = provider === 'github'
    const link = gh ? job(1, 'failure').html_url : 'https://gitlab.com/demo/app/-/jobs/601'
    for (const turn of [1, 2, 3]) {
      if (gh) {
        h.latest(1, turn === 3 ? 'failure' : null)
        const step = turn === 1 ? { ...job(1, null), status: 'in_progress' } : job(1, 'failure')
        h.pages[attemptPath(1) + '/jobs'] = { jobs: [step] }
      } else {
        h.pages['/pipelines'] = [{ id: 50, ref: 'main', source: 'push', sha, status: turn === 3 ? 'failed' : 'running' }]
        h.pages['/pipelines/50/jobs'] = [{ id: 601, status: turn === 1 ? 'running' : 'failed' },
          { id: 602, status: 'failed', allow_failure: true, finished_at: instant(21) }]
      }
      const read = await h.poll()
      assert.equal(read.coverage.ci.status, 'active')
      if (turn < 3) assert.deepEqual(read.pending, [])
      else {
        assert.deepEqual(read.events.map(e => e.type), ['pipeline'])
        assert.equal(read.events[0].jobUrl, link)
        assert.deepEqual(read.pending.map(e => e.url), [link])
      }
    }
  })
}

test('GitHub ne réemploie ni le lien d’une tentative précédente, ni une tâche fournie pour une autre exécution', async () => {
  const h = harness()
  h.latest(1, 'failure')
  h.pages[attemptPath(1) + '/jobs'] = { jobs: [job(1, 'failure')] }
  await h.poll()
  h.latest(2, 'failure')
  h.pages[attemptPath(2) + '/jobs'] = { jobs: [{ ...job(2, 'failure'), run_id: 90 }] }
  const current = await h.poll()
  assert.equal(current.coverage.ci.status, 'partial')
  assert.deepEqual(current.pending.map(e => e.url), [runUrl])
  assert.equal(current.events[0].jobUrl, undefined)
})
