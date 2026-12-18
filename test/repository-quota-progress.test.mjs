import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents, REPOSITORY_EVENT_FAMILIES } from '../lib/repository-events.js'

const instant = n => new Date(Date.UTC(2026, 2, 1, 0, 0, n)).toISOString()
const ticket = id => ({ id, iid: id, number: id, updated_at: instant(id) })
const run = (id, attempt = 1) => ({
  id, status: 'completed', conclusion: 'success', run_attempt: attempt,
  workflow_id: 7, head_branch: 'main', head_sha: 'a'.repeat(40), updated_at: instant(id),
})

function fixture(provider, families = REPOSITORY_EVENT_FAMILIES) {
  const gl = provider === 'gitlab'
  const base = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const runs = [run(1)]
  const issues = [ticket(1)]
  const replies = new Map([
    ['', { id: 5 }], ['/issues', issues], ['/deployments', [{ id: 3 }]],
    [gl ? '/merge_requests' : '/pulls', [ticket(2)]],
    ['/merge_requests/2/approvals', { approved_by: [] }],
    ['/pipelines', [{ id: 1, ref: 'main', status: 'success' }]],
  ])
  let state, turn = 0
  const calls = []
  async function poll(quota, status = 200, maxRequests = 11) {
    calls.length = 0
    const request = async path => {
      const [route, query] = path.slice(base.length).split('?')
      const params = new URLSearchParams(query)
      const key = params.get('source') ? route + '-enfants'
        : params.get('protected') === 'true' ? route + '-protegees' : route
      calls.push(key)
      const page = Number(params.get('page') || 1)
      const headers = calls.length === quota ? { 'x-ratelimit-remaining': '0', 'retry-after': '60' } : {}
      let data = replies.get(key) || []
      if (Number.isInteger(data)) return { status: data, headers, data: {} }
      if (Array.isArray(data)) data = data.slice((page - 1) * 100, page * 100)
      if (key === '/actions/runs') data = { workflow_runs: runs.slice((page - 1) * 100, page * 100) }
      if (!gl && key.endsWith('/jobs')) data = { jobs: data }
      return { status: calls.length === quota ? status : 200, headers, data }
    }
    const result = await collectRepositoryEvents({ provider, accountId: '35', repo: 'demo/app', families, request, state,
      // Le scénario mono-famille mesure le coût des exécutions Actions avec leurs tâches.
      comparisonRule: families.length === 1 && families[0] === 'ci' ? { types: ['pipeline', 'job'] } : undefined,
      now: Date.parse(instant(600 + turn++ * 70)), maxRequests })
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    state = JSON.parse(JSON.stringify(result.state))
    return result
  }
  return { calls, issues, replies, runs, poll, get state() { return state } }
}

for (const legacy of [false, true]) {
  test('GitHub retrouve une tentative différée ' + (legacy ? 'après relance depuis la file 1.0.8' : 'même hors de la liste des exécutions'), async () => {
    const h = fixture('github', ['ci'])
    h.runs.splice(0, 1, ...Array.from({ length: 531 }, (_, i) => run(531 - i)))
    const prefix = '/actions/runs/31/attempts/'
    const first = prefix + '1/jobs'
    const second = prefix + '2/jobs'
    h.replies.set(first, [{ id: 3101, run_id: 31, run_attempt: 1, status: 'completed',
      conclusion: 'success', completed_at: instant(31) }])
    await h.poll()
    await h.poll()
    const deferred = h.state.streams.job.deferred['31:1']
    assert.ok(deferred.initial)
    if (legacy) {
      for (const item of Object.values(h.state.streams.job.deferred)) delete item.job
      h.runs[h.runs.findIndex(row => row.id === 31)] = { ...run(31, 2), updated_at: instant(700) }
      h.replies.set(second, [{ id: 3102, run_id: 31, run_attempt: 2, status: 'completed',
        conclusion: 'success', completed_at: instant(699) }])
    } else {
      // Une exécution peut sortir de la fenêtre avant sa lecture détaillée.
      h.runs.splice(h.runs.findIndex(row => row.id === 31), 1)
    }
    const reads = [], events = []
    let result
    for (let turn = 0; turn < 90; turn++) {
      result = await h.poll()
      assert.ok(result.state.queues.job.length <= 500)
      reads.push(...h.calls.filter(key => key.startsWith(prefix)))
      events.push(...result.events)
      if (result.coverage.ci.status === 'active') break
    }
    assert.deepEqual(reads.sort(), legacy ? [first, second] : [first])
    assert.deepEqual(events.filter(e => e.type === 'job').map(e => e.resourceId), legacy ? ['3102'] : [])
    assert.equal(result.state.streams.job.size, legacy ? 2 : 1)
    assert.equal(result.state.streams.job.deferred, undefined)
    assert.equal(result.coverage.ci.status, 'active')
  })
}

test('GitLab poursuit les autres lectures quand un pipeline différé disparaît et conserve son repère s’il revient', async () => {
  const h = fixture('gitlab', ['ci'])
  const runs = Array.from({ length: 531 }, (_, n) => ({
    id: 531 - n, status: 'success', ref: 'main', updated_at: instant(531 - n),
  }))
  h.replies.set('/pipelines', runs)
  let first
  for (let turn = 0; turn < 4; turn++) {
    await h.poll()
    first ||= h.calls.find(key => key.endsWith('/jobs'))
    if (h.state.streams.job.deferred?.['31:']) break
  }
  assert.ok(first && h.state.streams.job.deferred['31:'].initial)
  assert.equal(h.state.streams.job.deferred['31:'].parent, 'pipeline')
  // Reprendre une ancienne file sans indication du flux d’origine.
  delete h.state.streams.job.deferred['31:'].parent
  delete h.state.streams.job.deferred['31:'].awaitingParent
  const index = runs.findIndex(row => row.id === 31)
  const [removed] = runs.splice(index, 1)
  // La liste des pipelines enfants reste accessible. Elle ne suffit pas
  // à conclure qu’un pipeline du flux principal a disparu.
  h.replies.set('/pipelines', 503)
  for (let t = 0; t < 3; t++) {
    const failed = await h.poll()
    assert.match(failed.coverage.ci.reason, /503/)
    assert.doesNotMatch(failed.coverage.ci.reason, /référence absente/)
  }
  h.replies.set('/pipelines', runs)
  h.replies.set(first, [{ id: 9001, status: 'failed', finished_at: instant(710) }])
  let result
  for (let t = 0; t < 120; t++) {
    result = await h.poll()
    assert.equal(result.coverage.ci.status, 'partial')
    if (result.events.length) break
  }
  assert.deepEqual(result.events.map(event => event.resourceId), ['9001'])
  assert.match(result.coverage.ci.reason, /1 référence absente du dernier relevé/)
  assert.ok(result.state.streams.job.deferred['31:'].initial)

  runs.splice(index, 0, removed)
  h.replies.set('/pipelines/31/jobs', [
    { id: 3101, status: 'success', finished_at: instant(30) },
    { id: 3102, status: 'failed', finished_at: instant(750) },
  ])
  for (let t = 0; t < 120; t++) {
    result = await h.poll()
    if (result.events.length) break
  }
  assert.deepEqual(result.events.map(event => event.resourceId), ['3102'])
  assert.equal(result.state.streams.job.deferred, undefined)
  assert.doesNotMatch(result.coverage.ci.reason, /référence absente/)
})

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const pipeline = gl ? '/pipelines' : '/actions/runs'
  const job = gl ? '/pipelines/1/jobs' : '/actions/runs/1/attempts/1/jobs'
  const ci = gl ? [pipeline, '/pipelines-enfants', job] : [pipeline, job]
  const other = gl
    ? ['/merge_requests', '/issues/1/notes', '/merge_requests/2/notes', '/merge_requests/2/approvals',
      '/repository/branches', '/repository/tags', '/packages', '/members/all', '/wikis', '/protected_branches', '/protected_tags']
    : ['/pulls', '/issues/comments', '/pulls/comments', '/comments', '/pulls/2/reviews',
      '/branches', '/tags', '/deployments/3/statuses', '/collaborators', '/branches-protegees', '/rulesets']
  for (const quota of [2, ci.length + 1]) {
    test(provider + ' répartit les lectures si le quota tombe à zéro à la requête ' + quota, async () => {
      const h = fixture(provider)
      // Une exécution active renouvelle sa liste de tâches à chaque passage.
      if (gl) h.replies.get('/pipelines')[0].status = 'running'
      else Object.assign(h.runs[0], { status: 'in_progress', conclusion: null })
      const seen = new Set(), events = []
      for (let turn = 0; turn < 40; turn++) {
        const result = await h.poll(quota)
        assert.equal(result.requests, quota)
        assert.equal(result.retryAfterSec, 60)
        assert.equal(h.calls[0], '')
        if (quota === 2) {
          assert.equal(ci.includes(h.calls[1]), turn % 2 === 0)
          if (turn % 2 === 0) assert.equal(h.calls[1], ci[(turn / 2) % ci.length])
        } else if (turn === 0) assert.deepEqual(h.calls.slice(1), ci)
        if (h.calls.includes('/issues') && h.issues.length === 1) h.issues.unshift(ticket(701))
        for (const key of h.calls) seen.add(key)
        events.push(...result.events)
      }
      for (const key of [...ci, ...other, '/issues', '/events', '/releases', '/deployments']) {
        assert.ok(seen.has(key), 'source jamais lue ' + key)
      }
      assert.deepEqual(events.filter(e => e.type === 'issue').map(e => e.number), [701])
      // Une fois le quota rétabli, le tour suivant retrouve l’ordre normal.
      await h.poll()
      const normal = await h.poll()
      assert.deepEqual(h.calls.slice(1, ci.length + 1), ci)
      assert.equal(normal.state.quotaResume, undefined)
    })
  }

  test(provider + ' laisse avancer les autres sources après HTTP 429, même si seule l’identité passe ensuite', async () => {
    const h = fixture(provider)
    const limited = await h.poll(2, 429)
    assert.match(limited.coverage.ci.reason, /quota.*429/i)
    const projectOnly = await h.poll(1)
    assert.deepEqual(projectOnly.state.quotaResume, limited.state.quotaResume)
    const shared = await h.poll(2)
    assert.equal(h.calls[1], '/issues')
    assert.equal(shared.coverage.issues.status, 'active')
    assert.match(shared.coverage.ci.reason, /quota/i)
  })

  test(provider + ' indique le quota si les tâches attendent, et valide la dernière page utile', async () => {
    const h = fixture(provider, ['ci'])
    const limited = await h.poll(ci.length)
    assert.equal(limited.coverage.ci.status, 'partial')
    assert.match(limited.coverage.ci.reason, /1 liste de tâches en attente/)
    assert.match(limited.coverage.ci.reason, /quota/i)
    const complete = await fixture(provider, ['ci']).poll(ci.length + 1)
    assert.equal(complete.retryAfterSec, 60)
    assert.deepEqual(complete.coverage.ci, { status: 'active', reason: '' })
  })
}
