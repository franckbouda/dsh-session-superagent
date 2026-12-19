import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const now = '2026-03-01T10:00:00.000Z'
const project = { id: 21, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' }
const target = { provider: 'gitlab', host: 'gitlab.example.org', projectId: '21', repo: 'demo/app' }
const mr = { id: 72, iid: 8, state: 'opened', title: 'Une contribution', author: { username: 'auteur' } }
const resume = value => JSON.parse(JSON.stringify(value))
const batch = (events, previous = {}, filters = {}) => resume(repositoryBatch(previous, { events, coverage: {} },
  repositoryRule({ families: ['reviews'], delivery: 'notify', ...filters }), now))

function simulation(parent = mr) {
  const token = randomUUID()
  const secret = randomUUID()
  const file = join(tempDir('superagent-approbations-'), 'events.json')
  const relay = createRepositoryHookRelay({ ...target, token, secret, file, now: () => Date.parse(now) })
  let state, step = 0
  return {
    async poll(names, meta = {}, expected = 'active') {
      const result = await collectRepositoryEvents({ ...target, families: ['reviews'], state, now: Date.parse(now) + 1000 * step++,
        request: async path => {
          const route = path.split('?')[0]
          if (route === 'projects/demo%2Fapp') return { status: 200, data: project }
          if (route === 'projects/demo%2Fapp/merge_requests') return { status: 200, data: [parent] }
          assert.equal(route, 'projects/demo%2Fapp/merge_requests/8/approvals')
          return { status: 200, data: { ...meta, approved_by: names.map(username => ({ user: typeof username === 'string' ? { username } : username })) } }
        } })
      assert.equal(result.coverage.reviews.status, expected)
      state = resume(result.state)
      return result.events
    },
    send(action, username, fields = {}) {
      const raw = Buffer.from(JSON.stringify({ project, object_kind: 'merge_request', user: typeof username === 'string' ? { username } : username,
        object_attributes: { ...parent, action, ...fields } }))
      return relay.post({ 'x-gitlab-token': secret, 'x-gitlab-event-uuid': randomUUID() }, raw).status
    },
    read() {
      const result = relay.get(new URLSearchParams({ ...target, after: 0 }), 'Bearer ' + token)
      assert.equal(result.status, 200)
      return result.data.events
    },
  }
}

test('GitLab · une approbation et son retrait produisent deux alertes avec ou sans relais, dans les deux ordres', async () => {
  const h = simulation()
  assert.deepEqual(await h.poll([]), [])
  const api = [...await h.poll(['alice']), ...await h.poll([])]
  assert.equal(h.send('approval', 'alice'), 202)
  assert.equal(h.send('unapproval', 'alice'), 202)
  const relay = h.read()
  assert.equal(batch(api).pending.length, 2)
  assert.equal(batch(relay).pending.length, 2)
  for (const [first, second] of [[api, relay], [relay, api]]) {
    const journal = batch(second, batch(first))
    assert.equal(journal.pending.length, 2)
    assert.equal(journal.duplicates, 2)
    assert.deepEqual(journal.pending.map(row => row.actor), ['alice', 'alice'])
    assert.deepEqual(batch([...first, ...second], journal).pending, journal.pending)
  }
})

test('GitLab · personnes simultanées, remplacement et nouvelle approbation à la même date après reprise', async () => {
  const h = simulation()
  const meta = { project_id: 21, iid: 8, updated_at: now }
  assert.deepEqual(await h.poll([], meta), [])
  const start = await h.poll(['bob', 'alice'], meta)
  assert.deepEqual(await h.poll(['alice', 'bob'], { ...meta, title: 'Modification indépendante' }), [])
  const swap = await h.poll(['bob', 'claire'], meta)
  const again = await h.poll(['alice', 'bob', 'claire'], meta)
  const api = [...start, ...swap, ...again]
  assert.deepEqual(api.map(e => [e.action, e.actor]), [
    ['approved', 'alice'], ['approved', 'bob'], ['withdrawn', 'alice'], ['approved', 'claire'], ['approved', 'alice'],
  ])
  assert.equal(new Set(api.map(e => e.id)).size, 5)
  assert.equal(api[0].correlationKey, api[4].correlationKey)
  for (const [i, event] of api.entries()) {
    const action = i === 2 ? 'unapproval' : 'approval'
    assert.equal(h.send(action, event.actor, { updated_at: now }), 202)
    if (i === 1) assert.equal(h.send('approval', 'alice', { updated_at: now }), 200)
  }
  const hooks = h.read()
  assert.deepEqual(hooks.map(e => e.correlationKey), api.map(e => e.correlationKey))
  for (const [first, second] of [[api, hooks], [hooks, api]]) {
    for (const input of [[...first, ...second], first.flatMap((e, i) => [e, second[i]])]) {
      const journal = input.reduce((saved, e) => batch([e], saved), {})
      assert.deepEqual(journal.pending.map(e => e.actor), ['alice', 'bob', 'alice', 'claire', 'alice'])
      assert.equal(journal.duplicates, 5)
    }
  }
})

test('GitLab · un autre projet, une autre MR, une autre personne et l’état global restent distincts', async () => {
  const h = simulation()
  await h.poll([])
  const [approval] = await h.poll(['alice'])
  for (const [action, actor, fields] of [
    ['approval', 'bob'], ['approval', 'alice', { iid: 9, id: 8 }], ['approved', 'alice'],
  ]) assert.equal(h.send(action, actor, fields), 202)
  const [other, mr9, global] = h.read()
  const copies = [{ ...other, id: 'projet', actor: 'alice', projectId: '23' },
    { ...other, id: 'instance', actor: 'alice', host: 'autre.example.org' }]
  const journal = batch([approval, other, mr9, global, ...copies])
  assert.equal(journal.pending.length, 6)
  assert.equal(journal.duplicates, 0)
})

test('GitLab · filtres équivalents et relais antérieur, aucune alerte répétée ni exclusion contournée', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice']), ...await h.poll([])]
  assert.equal(h.send('approval', 'alice'), 202)
  assert.equal(h.send('unapproval', 'alice'), 202)
  const relay = h.read().map((e, i) => ({ ...e, correlationKey: 'ancienne-' + i }))
  for (const events of [[...relay, ...api], [...api, ...relay]]) {
    for (const filters of [{ types: ['mr'], actions: ['approval', 'unapproval'] },
      { types: ['approvals'], actions: ['approved', 'withdrawn'] }, { actors: ['alice'] }]) {
      assert.equal(batch(events, {}, filters).pending.length, 2)
    }
    assert.equal(batch(events, {}, { actions: ['unapproval'] }).pending.length, 1)
    assert.deepEqual(batch(events, {}, { excludeActors: ['alice'] }).pending, [])
    assert.deepEqual(batch(events, {}, { actors: ['bob'] }).pending, [])
  }
})

test('GitLab · une approbation sans double ne masque pas une réapprobation après un retrait sur l’autre canal', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice']), ...await h.poll([]), ...await h.poll(['alice'])]
  for (const action of ['approval', 'unapproval', 'approval']) assert.equal(h.send(action, 'alice'), 202)
  const relay = h.read()
  for (const [left, right] of [[api, relay], [relay, api]]) {
    for (const rows of [[left[0], right[1], right[2]], [left[0], right[1], left[2]]]) {
      const journal = rows.reduce((saved, e) => batch([e], saved), {})
      assert.deepEqual(journal.pending.map(e => e.id), rows.map(e => e.id))
    }
  }
})

test('GitLab · une liste invalide ou destinée à une autre MR ne provoque aucun retrait', async () => {
  const h = simulation()
  assert.deepEqual(await h.poll(['alice']), [])
  assert.deepEqual(await h.poll([undefined], {}, 'partial'), [])
  assert.deepEqual(await h.poll([], { iid: 9 }, 'partial'), [])
  assert.deepEqual(await h.poll([], { project_id: 22 }, 'partial'), [])
  assert.deepEqual(await h.poll(['alice']), [])
  const removed = await h.poll([])
  assert.deepEqual(removed.map(e => [e.action, e.actor]), [['withdrawn', 'alice']])
})

test('GitLab · un retrait automatique ou sans utilisateur ne prend pas l’identité de l’auteur de la MR', async () => {
  const h = simulation()
  assert.deepEqual(await h.poll(['auteur']), [])
  const api = await h.poll([])
  assert.equal(h.send('unapproval', undefined), 202)
  assert.equal(h.send('unapproval', 'auteur', { system: true, system_action: 'approvals_reset_on_push' }), 202)
  for (const event of h.read()) {
    assert.equal(event.actor, '')
    assert.notEqual(event.correlationKey, api[0].correlationKey)
    assert.equal(batch([event, ...api], {}, { actors: ['auteur'] }).pending.length, 1)
  }
})

test('GitLab · approbation et retrait suivent les critères de la MR et le type de chaque compte', async () => {
  const parent = { ...mr, labels: ['interne'], draft: true, source_branch: 'feature/a', assignees: [{ username: 'max' }] }
  const h = simulation(parent)
  await h.poll([])
  const accounts = [{ username: 'alice', bot: false }, { username: 'robot', bot: true }]
  const api = [...await h.poll(accounts), ...await h.poll([])]
  for (const action of ['approval', 'unapproval']) {
    for (const user of accounts) assert.equal(h.send(action, user), 202)
  }
  const hooks = h.read()
  for (const groups of [[api], [hooks], [api, hooks], [hooks, api]]) {
    const alerts = filters => groups.reduce((j, events) => batch(events, j, filters), {}).pending
    assert.deepEqual(alerts({ excludeLabels: ['interne'] }), [])
    assert.deepEqual(alerts({ drafts: false }), [])
    assert.equal(alerts({ labels: ['interne'], branches: ['feature/*'], assignees: ['max'] }).length, 4)
    assert.deepEqual(alerts({ bots: false }).map(e => e.actor), ['alice', 'alice'])
    assert.equal(alerts({ bots: false, trustedBots: ['robot'] }).length, 4)
    assert.deepEqual(alerts({ excludeActors: ['alice'] }).map(e => e.actor), ['robot', 'robot'])
  }
})

test('GitLab · la connaissance du statut de robot peut arriver après la première lecture', async () => {
  const h = simulation()
  await h.poll(['robot'])
  assert.deepEqual(await h.poll([{ username: 'robot', bot: true }]), [])
  assert.deepEqual(await h.poll(['robot']), [])
  const api = await h.poll([])
  assert.equal(api.length, 1)
  assert.equal(api[0].bot, true)
  assert.deepEqual(batch(api, {}, { bots: false }).pending, [])
})

test('GitLab · un relais sans indication du type de compte ne contourne pas l’exclusion des robots', async () => {
  for (const bot of [true, false]) {
    const h = simulation()
    await h.poll([])
    const api = [...await h.poll([{ username: 'iris', bot }]), ...await h.poll([])]
    for (const action of ['approval', 'unapproval']) assert.equal(h.send(action, 'iris'), 202)
    const hooks = h.read()
    assert.equal(batch(hooks, {}, { bots: false }).pending.length, 0)
    assert.equal(batch(hooks, {}, { bots: false, trustedBots: ['iris'] }).pending.length, 2)
    for (const groups of [[api, hooks], [hooks, api]]) {
      const journal = groups.reduce((j, events) => batch(events, j, { bots: false }), {})
      assert.equal(journal.pending.length, bot ? 0 : 2)
    }
  }
})

test('GitLab · la copie tardive du retrait ne crée pas une quatrième alerte après réapprobation', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice']), ...await h.poll([]), ...await h.poll(['alice'])]
  for (const i of [1, 3, 2]) {
    assert.equal(h.send(i === 2 ? 'unapproval' : 'approval', 'alice',
      { updated_at: new Date(Date.parse(now) + 1000 * i).toISOString() }), 202)
  }
  const hooks = h.read()
  assert.equal(hooks.length, 3)
  for (const [first, second] of [[api, hooks], [hooks, api]]) {
    const pending = batch(second, batch(first)).pending
    assert.equal(pending.length, 3)
    assert.equal(pending.filter(row => ['unapproval', 'withdrawn'].includes(row.action)).length, 1)
  }
})
