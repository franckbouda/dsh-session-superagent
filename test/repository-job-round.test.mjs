import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents, REPOSITORY_EVENT_FAMILIES } from '../lib/repository-events.js'

// Les deux listes GitLab alimentent la même file de tâches. Les petites
// pages portent une suite explicite pour rendre l’ordre des lectures visible.
async function follow({ families, main, children, maxRequests, turns, interruptChild = false, unavailable, changeAt }) {
  const calls = []
  const coverage = [], changes = []
  let state
  let failure = false
  let childComplete = false
  let readsBeforeChildComplete
  for (let turn = 1; turn <= turns; turn++) {
    const result = await collectRepositoryEvents({
      provider: 'gitlab', repo: 'demo/app', accountId: '35', families, maxRequests,
      now: Date.UTC(2026, 1, 1, 1, turn), state,
      request: async path => {
        const [route, query] = path.slice('projects/demo%2Fapp'.length).split('?')
        if (!route) return { status: 200, data: { id: 5 } }
        if (route === '/pipelines') {
          const params = new URLSearchParams(query)
          const page = Number(params.get('page'))
          const child = params.get('source') === 'parent_pipeline'
          if (unavailable === (child ? 'child' : 'pipeline')) return { status: 503 }
          const pages = child ? children : main
          if (child && page === 2 && interruptChild && !failure) {
            failure = true
            return { status: 503 }
          }
          if (child && page === pages.length && !childComplete) {
            childComplete = true
            readsBeforeChildComplete = [...calls]
          }
          const headers = { 'x-next-page': page < pages.length ? String(page + 1) : '' }
          const data = pages[page - 1].map(id => ({
            id, status: 'success', source: child ? 'parent_pipeline' : 'push', ref: 'main',
            updated_at: new Date(Date.UTC(2026, 1, 1, 0, 0, 60 - id)).toISOString(),
          }))
          return { status: 200, headers, data }
        }
        const match = route.match(/^\/pipelines\/(\d+)\/jobs$/)
        if (!match) return { status: 200, data: [] }
        const id = Number(match[1])
        calls.push(id)
        const failed = id === 1 && turn >= changeAt
        return { status: 200, data: [{
          id: id * 10, pipeline: { id }, status: failed ? 'failed' : 'success',
          created_at: '2026-02-01T00:00:01Z', finished_at: failed ? '2026-02-01T01:06:59Z' : '2026-02-01T00:00:02Z',
        }] }
      },
    })
    state = JSON.parse(JSON.stringify(result.state))
    assert.ok(result.requests <= maxRequests)
    if (unavailable) {
      assert.equal(result.coverage.ci.status, 'partial')
      assert.match(result.coverage.ci.reason, /503/)
    }
    if (!changeAt) assert.deepEqual(result.events, [])
    for (const e of result.events) changes.push([e.type, e.action, e.resourceId, e.at])
    coverage.push(result.coverage.ci.status)
  }
  return { calls, coverage, failure, readsBeforeChildComplete, changes }
}

test('GitLab termine le relevé des tâches avec toutes les familles et un budget limité', async () => {
  const result = await follow({
    families: REPOSITORY_EVENT_FAMILIES, main: [[1, 2, 3, 4], [5, 6, 7]], children: [[]],
    maxRequests: 9, turns: 9,
  })
  assert.equal(result.coverage.at(-1), 'active')
  assert.deepEqual(result.calls.toSorted(), [1, 2, 3, 4, 5, 6, 7])
})

test('GitLab attend la dernière page des enfants puis recommence malgré une seule lecture utile par tour', async () => {
  const result = await follow({
    families: ['ci'], main: [[]], children: [[1], [2, 3]],
    maxRequests: 2, turns: 30, interruptChild: true,
  })
  assert.equal(result.failure, true)
  assert.deepEqual(result.readsBeforeChildComplete, [1])
  assert.deepEqual(result.calls.slice(0, 3).sort(), [1, 2, 3])
  // Une fin simultanée des deux listes est impossible avec ce budget.
  assert.ok(result.calls.length > 3, 'la passe suivante doit avoir commencé')
})

for (const unavailable of ['child', 'pipeline']) {
  const name = unavailable === 'child' ? 'des enfants' : 'des pipelines principaux'
  test('GitLab poursuit les autres tâches pendant une panne durable de la liste ' + name, async () => {
    const rows = [[1, 2, 3, 4]]
    const result = await follow({
      families: REPOSITORY_EVENT_FAMILIES, unavailable, changeAt: 7, maxRequests: 11, turns: 22,
      main: unavailable === 'child' ? rows : [[]], children: unavailable === 'child' ? [[]] : rows,
    })
    assert.deepEqual(result.changes, [['job', 'failed', '10', '2026-02-01T01:06:59.000Z']])
    assert.ok(result.coverage.every(status => status !== 'active'))
  })
}

test('GitLab ne relance pas six listes de tâches enfants avant la fin des deux pages principales', async () => {
  const ids = Array.from({ length: 102 }, (_, index) => 102 - index)
  const result = await follow({
    families: REPOSITORY_EVENT_FAMILIES, main: [ids.slice(0, 100), ids.slice(100)],
    children: [[108, 107, 106, 105, 104, 103]], maxRequests: 11, turns: 60,
  })
  assert.equal(new Set(result.calls).size, 108)
  assert.ok(result.coverage.includes('active'))
  assert.equal(result.calls.length, 108)
})
