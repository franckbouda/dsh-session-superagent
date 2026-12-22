import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents, repositoryAccess } from '../lib/repository-events.js'
import { repositoryRule, repositoryBatch } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const repository = { id: 23, full_name: target.repo, html_url: 'https://github.com/demo/app' }
const actor = { id: 17, login: 'alice', email: 'adresse@example.org' }
const now = Date.parse('2026-03-01T10:00:00Z')
const at = seconds => new Date(now + seconds * 1000).toISOString()
const rule = repositoryRule({ families: ['activity'], types: ['activity'], delivery: 'inbox' })
const copy = id => ({ forkee: { id, full_name: 'alice/app-' + id, description: 'description privée' } })
const star = seconds => ({ action: 'created', starred_at: at(seconds) })
const watch = { action: 'started' }
function record(id, type, payload, seconds = 1, account = actor) {
  return { id: String(id), type, actor: account, repo: { id: 23, name: target.repo }, payload, created_at: at(seconds) }
}

function relay() {
  const token = randomBytes(32).toString('hex')
  const secret = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-activite-'), 'journal.json')
  let time = 0
  const hooks = createRepositoryHookRelay({ ...target, token, secret, file, now: () => now + time * 1000 })
  return {
    send(kind, seconds, fields, delivery = kind + '-' + seconds, status = 202) {
      time = seconds
      const body = Buffer.from(JSON.stringify({ repository, sender: actor, ...fields }))
      const headers = { 'x-github-event': kind, 'x-github-delivery': delivery,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') }
      assert.equal(hooks.post(headers, body).status, status)
    },
    read() {
      const result = hooks.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
      assert.equal(result.status, 200)
      assert.doesNotMatch(JSON.stringify(result.data), /adresse@example|description privée/)
      return result.data.events
    },
  }
}

async function poll(rows) {
  const survey = (events, state, seconds) => collectRepositoryEvents({
    ...target, expectedProjectId: target.projectId, families: rule.families, comparisonRule: rule, state,
    now: now + seconds * 1000, request: async path => ({ status: 200, data: path === 'repos/demo/app'
      ? repository : path.split('?')[0] === 'repos/demo/app/events' ? events : [] }),
  })
  const baseline = await survey([], {}, 0)
  const result = await survey(rows, baseline.state, 10)
  assert.deepEqual((await survey(rows, result.state, 20)).events, [])
  assert.doesNotMatch(JSON.stringify(result), /adresse@example|description privée/)
  return result.events
}

function decide(events, filters = {}) {
  const selected = repositoryRule({ ...rule, ...filters })
  return events.reduce((journal, event, index) => repositoryBatch(structuredClone(journal),
    { events: [event], coverage: {} }, selected, at(30 + index), at(0)), {})
}

for (const apiFirst of [true, false]) {
  const order = apiFirst ? 'journal puis relais' : 'relais puis journal'
  const combine = (rest, hooks) => apiFirst ? [...rest, ...hooks] : [...hooks, ...rest]
  test('GitHub · deux copies du même auteur au même instant · ' + order, async () => {
    const hooks = relay()
    hooks.send('fork', 1, copy(42))
    hooks.send('fork', 1, copy(42), 'fork-1', 200)
    hooks.send('fork', 1, copy(43), 'fork-2')
    const rest = await poll([record(72, 'ForkEvent', copy(43)), record(73, 'ForkEvent', copy(42))])
    const events = combine(rest, hooks.read())
    const journal = decide(events)
    assert.equal(journal.pending.length, 2)
    assert.equal(journal.duplicates, 2)
    assert.equal(decide([...events, ...events]).pending.length, 2)
    for (const action of ['fork', 'ForkEvent']) assert.equal(decide(events, { actions: [action] }).pending.length, 2)
  })

  test('GitHub · une étoile par les trois sources · ' + order, async () => {
    const hooks = relay()
    hooks.send('star', 2, star(1))
    hooks.send('watch', 3, watch)
    const events = combine(await poll([record(74, 'WatchEvent', watch)]), hooks.read())
    const journal = decide(events)
    assert.equal(journal.pending.length, 1)
    assert.equal(journal.duplicates, 2)
    assert.equal(decide([...events, ...events]).pending.length, 1)
    for (const action of ['WatchEvent', 'started', 'created']) assert.equal(decide(events, { actions: [action] }).pending.length, 1)
    assert.equal(decide(events, { excludeActors: ['alice'] }).pending.length, 0)
    assert.equal(repositoryAccess({ state: { refusals: { event: {} } } }).allowed(journal.pending[0]), false)
  })

  test('GitHub · retrait puis nouvel ajout, y compris si le message watch est identique · ' + order, async () => {
    const hooks = relay()
    hooks.send('star', 1, star(1))
    hooks.send('watch', 2, watch)
    hooks.send('star', 3, { action: 'deleted', starred_at: null })
    hooks.send('star', 4, star(4))
    hooks.send('watch', 5, watch)
    hooks.send('watch', 5, watch, 'watch-5', 200)
    const rest = await poll([record(75, 'WatchEvent', watch, 4), record(74, 'WatchEvent', watch)])
    const events = combine(rest, hooks.read())
    const journal = decide(events)
    assert.equal(journal.pending.length, 3)
    assert.equal(journal.duplicates, 4)
    assert.equal(decide(events, { actions: ['created'] }).pending.length, 2)
    assert.equal(decide(events, { actions: ['deleted'] }).pending.length, 1)
  })
}

test('GitHub · ne pas confondre deux comptes ni deux étoiles du même compte à des dates différentes', async () => {
  const hooks = relay()
  hooks.send('star', 1, star(1))
  const rest = await poll([record(76, 'WatchEvent', watch, 1, { id: 18, login: 'bob' }),
    record(75, 'WatchEvent', watch, 8)])
  assert.equal(decide([...hooks.read(), ...rest]).pending.length, 3)
})

test('GitHub · une identité manquante ne suffit pas pour rapprocher deux activités du même titre', async () => {
  const hooks = relay()
  hooks.send('fork', 1, copy(42))
  hooks.send('star', 1, star(1))
  const rest = await poll([record(74, 'WatchEvent', watch, 1, { login: 'alice' }),
    record(73, 'ForkEvent', {}), { ...record(75, 'ForkEvent', copy(43)), repo: { id: 99, name: target.repo } }])
  assert.equal(rest.length, 2)
  assert.equal(decide([...hooks.read(), ...rest]).pending.length, 4)
})

test('GitHub · un retrait sépare deux ajouts dans la même seconde même si un canal est incomplet', async () => {
  const hooks = relay()
  hooks.send('star', 1, star(1))
  hooks.send('star', 1, { action: 'deleted', starred_at: null }, 'retrait')
  hooks.send('watch', 1, watch)
  assert.equal(decide(hooks.read()).pending.length, 3)
  hooks.send('star', 1, star(1), 'nouvel-ajout')
  const rest = await poll([record(75, 'WatchEvent', watch), record(74, 'WatchEvent', watch)])
  for (const events of [[...rest, ...hooks.read()], [...hooks.read(), ...rest]]) {
    assert.equal(decide(events).pending.length, 3)
    assert.equal(decide(events, { actions: ['started'] }).pending.length, 2)
  }
})

test('GitHub · le relais sans auteur ne contourne pas les exclusions et le journal peut compléter la copie', async () => {
  const hooks = relay()
  hooks.send('fork', 1, { ...copy(42), sender: {} })
  const rest = await poll([record(72, 'ForkEvent', copy(42))])
  const filter = { excludeActors: ['bob'] }
  assert.equal(decide(hooks.read(), filter).pending.length, 0)
  assert.deepEqual(decide([...hooks.read(), ...rest], filter).pending.map(row => row.actor), ['alice'])
  assert.equal(decide([...hooks.read(), ...rest], { excludeActors: ['alice'] }).pending.length, 0)
})

test('GitHub · sans date native, watch ne complète pas une étoile après quinze minutes', async () => {
  const hooks = relay()
  hooks.send('watch', 902, watch)
  const rest = await poll([record(74, 'WatchEvent', watch)])
  assert.equal(decide([...hooks.read(), ...rest]).pending.length, 2)
})

test('GitHub · deux pages du journal séparées par une livraison du relais', async () => {
  const hooks = relay()
  hooks.send('watch', 1, watch)
  hooks.send('star', 2, star(1))
  hooks.send('star', 3, { action: 'deleted', starred_at: null })
  hooks.send('star', 4, star(4))
  const [recent] = await poll([record(75, 'WatchEvent', watch, 4)])
  const [older] = await poll([record(74, 'WatchEvent', watch)])
  const [first, ...later] = hooks.read()
  // Le watch livré à la première seconde ne peut pas annoncer le second ajout.
  assert.equal(decide([recent, first]).pending.length, 2)
  assert.equal(decide([recent, first, older, ...later]).pending.length, 3)
})

test('GitHub · deux ajouts simultanés du même compte, avec une interruption du journal', async () => {
  const hooks = relay()
  hooks.send('star', 1, star(1))
  hooks.send('watch', 1, watch)
  hooks.send('star', 1, { action: 'deleted', starred_at: null }, 'retrait')
  hooks.send('star', 1, star(1), 'nouvel-ajout')
  const [one, two] = await poll([record(75, 'WatchEvent', watch), record(74, 'WatchEvent', watch)])
  const [first, ...later] = hooks.read()
  const journal = decide([one, first, two, ...later])
  assert.equal(journal.pending.length, 3)
  assert.equal(journal.duplicates, 3)
})
