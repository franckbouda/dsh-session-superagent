import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { privateSources } from '../lib/repository-private.js'
import { repositoryBatch, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'

const at = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
const retry = { 'retry-after': '1' }

async function fixture(type) {
  const gl = type === 'audit' || type === 'vulnerability'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const api = gl ? 'https://gitlab.com/api/v4/projects/7/' : 'https://api.github.com/repositories/7/'
  const route = privateSources[type][0].split('?')[0]
  const param = type === 'audit' ? 'cursor' : type === 'dependencyAlert' ? 'after' : 'page'
  const rule = repositoryRule({ families: ['activity', 'issues'], types: [type, 'issue'], delivery: 'inbox' })
  const ticket = { id: 71, iid: 1, number: 1, state: 'open', title: 'Ticket', created_at: at(1), updated_at: at(1) }
  const signal = id => ({ created_at: at(id), updated_at: at(id),
    ...(gl ? { id, project_id: 7 } : { number: id }),
    ...(type === 'audit' ? { author_id: 12, entity_type: 'Project', entity_id: 7 } : { state: gl ? 'detected' : 'open' }) })
  function page(ids, next, headers = {}) {
    const link = '<' + api + route + '?' + param + '=' + next + '>; rel="next"'
    return { status: 200, data: ids.map(signal), headers: { ...headers, ...(next ? { link } : {}) } }
  }
  let journal = {}
  let turn = 0
  async function poll(reply, migrate) {
    const reads = []
    const state = structuredClone(journal.state)
    if (migrate) migrate(state, state.streams[type])
    const now = at(60 + turn++)
    const result = await collectRepositoryEvents({
      provider: gl ? 'gitlab' : 'github', repo: 'demo/app', expectedProjectId: '7', accountId: '8',
      comparisonRule: rule, families: rule.families, state, now: Date.parse(now),
      pendingTypes: [...new Set(journal.pending?.map(row => row.type))],
      request: async path => {
        if (path === root) return { status: 200, data: { id: 7, [gl ? 'path_with_namespace' : 'full_name']: 'demo/app',
          permissions: gl ? { project_access: { access_level: 40 } } : { pull: true, push: true } } }
        const [name, query] = path.slice(root.length + 1).split('?')
        if (name === 'issues') return { status: 200, data: turn > 1 ? [ticket] : [] }
        if (name !== route) return { status: 200, data: [] }
        const pos = new URLSearchParams(query).get(param) || '1'
        reads.push(pos)
        return typeof reply === 'function' ? reply(pos) : reply
      },
    })
    journal = repositoryBatch(journal, result, rule, now)
    const view = repositoryStatus({ repositoryJournal: journal })
    const dates = rows => rows.filter(row => row.type === type).map(row => row.at).sort()
    return { reads, refusal: journal.state.refusals?.[type]?.list, stream: journal.state.streams[type],
      visible: dates(view.decisions), retained: dates(journal.pending),
      issues: view.decisions.filter(row => row.type === 'issue').length }
  }
  await poll(page([]))
  assert.deepEqual((await poll(page([11]))).visible, [at(11)])
  return { poll, page }
}

for (const type of Object.keys(privateSources)) {
  test(type + ' — la suite ne rétablit pas les droits refusés en tête', async () => {
    const { poll, page } = await fixture(type)
    const pending = await poll(page([12, 11], 2, retry))
    assert.equal(pending.stream.page, 2)
    const denied = pos => pos === '1' ? { status: 403 } : page([9])
    for (let i = 0; i < 2; i++) {
      const row = await poll(denied)
      assert.deepEqual(row.visible, [])
      assert.deepEqual(row.reads, ['1'])
      assert.equal(row.refusal, 403)
      assert.equal(row.issues, 1)
      assert.deepEqual(row.retained, [at(11), at(12)])
    }
    const restored = await poll(page([13, 12, 11]))
    assert.deepEqual(restored.visible, [at(11), at(12), at(13)])
    assert.equal(restored.refusal, undefined)
  })

  test(type + ' — après refus, attendre une liste complète même sur plusieurs tours sous quota', async () => {
    const { poll, page } = await fixture(type)
    const denied = await poll(pos => pos === '1' ? page([12, 11], 2) : { status: 404 })
    assert.deepEqual(denied.reads, ['1', '2'])
    assert.deepEqual(denied.visible, [])
    const restored = pos => pos === '1' ? page([13, 12, 11], 2, retry) : page([9])
    for (let i = 0; i < 2; i++) {
      const row = await poll(restored)
      assert.deepEqual(row.reads, ['1'])
      assert.deepEqual(row.visible, [])
      assert.equal(row.refusal, 404)
      assert.equal(row.issues, 1)
    }
    const complete = await poll(restored)
    assert.deepEqual(complete.reads, ['2'])
    assert.equal(complete.refusal, undefined)
    assert.deepEqual(complete.visible, [9, 11, 12, 13].map(at))
    assert.deepEqual((await poll(page([13, 12, 11, 9]))).retained, complete.visible)
  })

  test(type + ' — les quotas 403 et 429 laissent la pagination progresser', async () => {
    const { poll, page } = await fixture(type)
    await poll(page([12, 11], 2, retry))
    const blocked = await poll({ status: 403, headers: retry })
    assert.deepEqual(blocked.reads, ['1'])
    assert.equal(blocked.refusal, undefined)
    const paused = await poll({ status: 429, headers: retry })
    assert.deepEqual(paused.reads, ['2'])
    assert.equal(paused.refusal, undefined)
    const complete = await poll(pos => pos === '1' ? page([12, 11], 2) : page([9]))
    assert.deepEqual(complete.reads, ['1', '2'])
    assert.deepEqual(complete.visible, [9, 11, 12].map(at))
  })
}

for (const type of ['audit', 'dependencyAlert']) {
  test(type + ' — abandonner le curseur refusé ou invalide au profit du nouveau', async () => {
    for (const invalid of [{ status: 403 }, { status: 200, data: 'invalide' }]) {
      const { poll, page } = await fixture(type)
      const interrupted = await poll(pos => pos === '1' ? page([12, 11], 'ancien') : invalid)
      assert.deepEqual(interrupted.reads, ['1', 'ancien'])
      assert.deepEqual(interrupted.visible, [])
      const resumed = await poll(pos => pos === '1' ? page([13, 12, 11], 'nouveau')
        : pos === 'nouveau' ? page([9]) : { status: 410 })
      assert.deepEqual(resumed.reads, ['1', 'nouveau'])
      assert.deepEqual(resumed.visible, [9, 11, 12, 13].map(at))
    }
  })

  test(type + ' — migrer une ancienne suite refusée ou un curseur mal formé sans bloquer les tickets', async () => {
    const { poll, page } = await fixture(type)
    for (const denied of [true, false]) {
      const resumed = await poll(pos => pos === '1' ? page([12, 11]) : { status: 403 }, (state, stream) => {
        if (denied) state.refusals = { [type]: { list: 403 } }
        stream.page = 2
        stream.advance = true
        stream.nextCursor = denied ? (type === 'audit' ? 'cursor=' : 'after=') + 'ancien' : 'invalide=1'
      })
      assert.deepEqual(resumed.reads, ['1'])
      assert.deepEqual(resumed.visible, [at(11), at(12)])
      assert.equal(resumed.issues, 1)
    }
  })
}
