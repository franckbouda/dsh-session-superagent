import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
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
    async poll(...args) { return (await this.collect(...args)).events },
    async collect(names, meta = {}, expected = 'active') {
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
      return result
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

test('GitLab · après rapprochement, un retrait décalé ne masque pas un nouveau retrait confirmé', async () => {
  const h = simulation()
  await h.poll([])
  const [a, b, c, d] = [...await h.poll(['alice']), ...await h.poll([]), ...await h.poll(['alice']), ...await h.poll([])]
  for (const n of [1, 3, 2, 4]) assert.equal(h.send(n % 2 ? 'approval' : 'unapproval', 'alice',
    { updated_at: new Date(Date.parse(now) + n * 1000).toISOString() }), 202)
  const [first, again, late, last] = h.read()
  for (const head of [[a, first, b], [a, b, first], [first, a, b]]) {
    for (const tail of [[again, c, late], [again, late, c]]) {
      for (const filters of [{}, { actions: ['unapproval'] }, { excludeActors: ['alice'] }]) {
        const run = (rows, initial = {}) => rows.reduce((j, e) => batch([e], j, filters), initial)
        const n = filters.excludeActors ? 0 : filters.actions ? 1 : 3
        const journal = run([...head, ...tail])
        assert.equal(journal.pending.length, n)
        for (const end of [[last, d], [d, last], [d]]) {
          assert.equal(run(end, journal).pending.length, filters.excludeActors ? 0 : n + 1)
        }
      }
    }
  }
})

const voteBatch = (result, previous, filters = {}) => resume(repositoryBatch(previous, result,
  repositoryRule({ families: ['reviews'], delivery: 'notify', ...filters }), now, now))

test('GitLab · deux relevés ultérieurs confirment le dernier vote après un retrait tardif, y compris sans date', async () => {
  for (const bot of [true, false]) {
    const h = simulation()
    const names = [{ username: 'alice', bot }]
    await h.poll([])
    assert.equal(h.send('approval', names[0]), 202)
    assert.equal(h.send('approval', names[0]), 200)
    assert.equal(h.send('unapproval', names[0]), 202)
    const result = await h.collect(names)
    result.events.unshift(...h.read())
    const first = await h.collect(names)
    const second = await h.collect(names)
    for (const filters of [{}, { excludeActors: ['alice'] }, { bots: false }, { actions: ['approved'] }]) {
      const expected = filters.excludeActors || bot && filters.bots === false ? [] : filters.actions
        ? ['approval', 'approved'] : ['approval', 'unapproval', 'approved']
      const start = voteBatch(result, {}, filters)
      const pending = voteBatch(first, start, filters)
      assert.deepEqual(pending.pending, start.pending)
      assert.deepEqual(voteBatch(first, pending, filters).pending, start.pending)
      const end = voteBatch(second, pending, filters)
      assert.deepEqual(end.pending.map(row => row.action), expected)
      assert.deepEqual(voteBatch(await h.collect(names), end, filters).pending, end.pending)
    }
  }
})

test('GitLab · un retrait réel reste seul si le premier relevé tarde ou si la règle change', async () => {
  const h = simulation()
  await h.poll([])
  h.send('approval', 'alice')
  h.send('unapproval', 'alice')
  const result = await h.collect(['alice'])
  result.events.unshift(...h.read())
  const start = voteBatch(result, {})
  const waiting = voteBatch(await h.collect(['alice']), start)
  const rows = waiting.pending
  assert.deepEqual(rows.map(row => row.action), ['approval', 'unapproval'])
  assert.deepEqual(voteBatch(await h.collect(['alice']), waiting, { actors: ['alice'] }).pending, rows)
  const withdrawn = voteBatch(await h.collect([]), waiting)
  assert.deepEqual(withdrawn.pending, rows)
  assert.deepEqual(voteBatch(await h.collect([]), withdrawn).pending, rows)
  assert.equal(voteBatch(await h.collect(['alice']), withdrawn).pending.length, 3)
})

test('GitLab · une panne ou la suspension des droits interrompt la confirmation d’une approbation', async () => {
  const h = simulation()
  await h.poll([])
  h.send('approval', 'alice')
  h.send('unapproval', 'alice')
  const result = await h.collect(['alice'])
  result.events.unshift(...h.read())
  const waiting = voteBatch(await h.collect(['alice']), voteBatch(result, {}))
  const failure = { events: [], coverage: {}, state: waiting.state, sources: [{ key: 'approvals', status: 'unavailable' }] }
  for (const journal of [voteBatch(failure, waiting), { ...waiting, accessSuspended: true }]) {
    const recovered = voteBatch(await h.collect(['alice']), journal)
    assert.deepEqual(recovered.pending, waiting.pending)
    const first = voteBatch(await h.collect([]), recovered)
    assert.deepEqual(first.pending, waiting.pending)
    assert.equal(voteBatch(await h.collect(['alice']), first).pending.length, 3)
    await h.collect(['alice'])
  }
})

test('GitLab · le rapprochement respecte l’historique initial, la reprise discrète et les critères de la MR', async () => {
  const h = simulation({ ...mr, labels: ['interne'], draft: false, source_branch: 'sujet' })
  await h.poll([])
  h.send('approval', 'alice')
  h.send('unapproval', 'alice')
  const result = await h.collect(['alice'])
  result.events.unshift(...h.read())
  const first = await h.collect(['alice'])
  const second = await h.collect(['alice'])
  const replay = (initial, filters) => voteBatch(second, voteBatch(first, initial, filters), filters)
  const initial = resume(repositoryBatch({}, result, repositoryRule({ families: ['reviews'], delivery: 'notify' }), now))
  assert.deepEqual(replay(initial, {}).pending, [])
  const active = voteBatch(result, {})
  assert.deepEqual(replay({ ...active, quietBefore: first.approvalReads[0].receivedAt }, {}).pending, active.pending)
  for (const filters of [{ excludeLabels: ['interne'] }, { branches: ['main'] }]) {
    assert.deepEqual(replay(voteBatch(result, {}, filters), filters).pending, [])
  }
  assert.equal(Reflect.has(active, 'approvalReads'), false)
  assert.equal(Reflect.has(result.state, 'approvalReads'), false)
})

test('GitLab · un retrait confirmé sur une autre MR ou une autre instance ne corrige jamais le vote courant', async () => {
  const h = simulation()
  await h.poll(['alice'])
  h.send('unapproval', 'alice')
  h.send('approval', 'alice')
  const result = await h.collect([])
  result.events.unshift(...h.read())
  const waiting = voteBatch(result, {})
  const first = await h.collect([])
  const second = await h.collect([])
  for (const fields of [{ number: 9 }, { projectId: '23' }, { host: 'autre.example.org' }]) {
    const other = { ...first, approvalReads: [{ ...first.approvalReads[0], ...fields }] }
    assert.deepEqual(voteBatch(second, voteBatch(other, waiting)).pending, waiting.pending)
  }
  const end = voteBatch(second, voteBatch(first, waiting))
  assert.deepEqual(end.pending.map(row => row.action), ['unapproval', 'approval', 'withdrawn'])
})

const gapsOf = journal => repositoryStatus({ repositoryJournal: journal }).coverageGaps || []

test('GitLab · des copies possibles de plusieurs votes nous laissent une période à vérifier', async () => {
  for (const order of [[7, 8, 9], [7, 9, 8]]) {
    const h = simulation()
    await h.poll([])
    const send = i => assert.equal(h.send(i % 2 ? 'approval' : 'unapproval', 'alice',
      { updated_at: new Date(Date.parse(now) + 10 * i).toISOString() }), 202)
    const at = step => new Date(Date.parse(now) + step * 1000).toISOString()
    const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox' })
    let step = 0, journal = {}
    async function read(names, hooks = []) {
      const result = await h.collect(names)
      result.events.unshift(...hooks)
      journal = resume(repositoryBatch(journal, result, rule, at(++step), now))
    }
    for (const n of [1, 3, 2]) send(n)
    await read(['alice'], h.read())
    await read(['alice'])
    await read(['alice'])
    await read([])
    await read(['alice'])
    await read([])
    assert.equal(journal.pending.length, 6)
    assert.deepEqual(gapsOf(journal), [])
    for (const n of order) send(n)
    await read(['alice'], h.read().slice(3))
    const [gap] = gapsOf(journal)
    assert.equal(gap?.code, 'approvalOrder')
    assert.equal(gap.source, 'approvals')
    assert.equal(gap.from, at(3))
    assert.equal(gap.to, at(7))
    assert.match(gap.reason, /approbations.*retraits.*GitLab/)
    assert.doesNotMatch(JSON.stringify(gap), /alice|demo|example|ghp_/)
    assert.equal(journal.pending.length, 7)
    assert.equal(journal.pending.at(-1).action, 'approved')
    assert.equal(journal.coverage.reviews.status, 'active')
    await read(['alice'], h.read())
    await read(['alice'])
    assert.deepEqual(gapsOf(journal), [gap])
    assert.equal(journal.pending.length, 7)
    await read([])
    assert.equal(journal.pending.length, 8)
  }
})

test('GitLab · un vote isolé, son retrait et leur rejeu ne créent pas de période ambiguë', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice', 'bob']), ...await h.poll([])]
  for (const name of ['alice', 'bob']) {
    h.send('approval', name)
    h.send('unapproval', name)
  }
  for (const events of [[...api, ...h.read()], [...h.read(), ...api], ...[api, h.read()].map(rows => [...rows, ...rows])]) {
    const journal = events.reduce((j, e) => batch([e], j), {})
    assert.deepEqual(gapsOf(journal), [])
    assert.equal(journal.pending.length, 4)
  }
})

test('GitLab · une seule livraison confirmée au même passage ne crée pas de doute sur le nombre de votes', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice']), ...await h.poll([]), ...await h.poll(['alice']), ...await h.poll([])]
  const start = batch(api)
  const [fresh] = await h.poll(['alice'])
  h.send('approval', 'alice')
  const [hook] = h.read()
  for (const events of [[hook, fresh], [fresh, hook], [hook, hook, fresh]]) {
    const next = batch(events, start)
    assert.equal(next.pending.length, 5)
    assert.deepEqual(gapsOf(next), [])
  }
  const other = { ...fresh, id: 'autre', actor: 'bob', correlationKey: 'bob' }
  assert.equal(gapsOf(batch([hook, other], start))[0]?.code, 'approvalOrder')
})

test('GitLab · après mise à jour, les anciens relevés sans date ne donnent pas une borne fictive', async () => {
  const h = simulation()
  await h.poll([])
  const api = [...await h.poll(['alice']), ...await h.poll([]), ...await h.poll(['alice'])]
  const start = batch(api)
  for (const row of start.transitions) delete row.voteReadAt
  h.send('unapproval', 'alice')
  h.send('approval', 'alice')
  const old = batch(h.read(), start)
  assert.equal(gapsOf(old)[0]?.code, 'approvalOrder')
  assert.equal(gapsOf(old)[0]?.from, null)
  assert.deepEqual(gapsOf(batch(h.read(), old)), gapsOf(old))
})
