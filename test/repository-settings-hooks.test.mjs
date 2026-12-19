import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const repository = { id: 23, full_name: target.repo, html_url: 'https://github.com/demo/app', visibility: 'private' }
const sender = { login: 'camille', email: 'adresse@example.org' }
const at = seconds => new Date(Date.UTC(2026, 2, 1, 10, 0, seconds)).toISOString()
const rule = repositoryRule({ families: ['activity'], delivery: 'inbox' })
const hidden = /@example\.org|confidentiel|ailleurs\.invalid|donnee-privee|renseignements|branche-privee/i

function hooks(offset = 0) {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-parametres-'), 'journal.json')
  let number = offset
  const relay = createRepositoryHookRelay({ ...target, file, token, secret, now: () => Date.parse(at(number)) })
  return {
    send(action, values = {}, options = {}, kind = 'repository') {
      const raw = Buffer.from(JSON.stringify({ repository: { ...repository, ...values }, sender, action, ...options }))
      return relay.post({ 'x-github-event': kind, 'x-github-delivery': 'parametres-' + ++number,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') }, raw).status
    },
    read() {
      const response = relay.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
      assert.equal(response.status, 200)
      if (response.data.after) assert.doesNotMatch(readFileSync(file, 'utf8'), hidden)
      return response.data.events
    },
  }
}

async function poll(values, state, rows = [], second = 5) {
  const result = await collectRepositoryEvents({
    ...target, expectedProjectId: target.projectId, families: rule.families, comparisonRule: rule, state,
    now: Date.parse(at(state ? second : 0)), request: async path => ({ status: 200, data:
      path === 'repos/demo/app' ? { ...repository, ...values } : path.includes('/events?') ? rows : [] }),
  })
  assert.doesNotMatch(JSON.stringify(result), hidden)
  return result
}

const batch = (events, previous = {}, selection = rule) =>
  repositoryBatch(structuredClone(previous), { events, coverage: {} }, selection, at(7), at(0))

const changes = { description: { from: null }, default_branch: { from: 'main' }, homepage: { from: null },
  renseignements: { from: 'donnee-privee' } }
const values = { description: 'confidentiel', default_branch: 'branche-privee', homepage: 'https://ailleurs.invalid' }

test('Paramètres GitHub · un envoi signé multi-champs ne conserve ni les valeurs ni les champs étrangers', async () => {
  const relay = hooks()
  assert.equal(relay.send('edited', values, { changes }), 202)
  assert.equal(relay.send('edited', values, { changes }), 200)
  const events = relay.read()
  assert.deepEqual(events.map(e => e.resourceId), ['description', 'default_branch', 'homepage'])
  assert.equal(new Set(events.map(e => e.id)).size, 3)
  assert.ok(events.every(e => e.actor === 'camille' && e.action === 'updated' && e.type === 'settings'))
  const first = await poll({ description: null, default_branch: 'main', homepage: null })
  const next = await poll(values, first.state)
  for (const [a, b] of [[events, next.events], [next.events, events]]) {
    const journal = batch(b, batch(a))
    assert.equal(journal.pending.length, 3)
    assert.equal(journal.duplicates, 3)
    assert.doesNotMatch(JSON.stringify(journal), hidden)
  }
})

test('Paramètres GitHub · seul un auteur identifié et admissible débloque la décision en attente', async () => {
  const first = await poll({ archived: false })
  const next = await poll({ archived: true }, first.state)
  assert.equal(next.events.length, 1)
  const selection = repositoryRule({ families: ['activity'], types: ['settings'], bots: false,
    excludeActors: ['alex'], delivery: 'notify' })
  for (const [actor, count] of [[sender, 1], [{ login: 'alex' }, 0], [{ login: 'ci', type: 'Bot' }, 0]]) {
    const relay = hooks()
    assert.equal(relay.send('archived', {}, { sender: actor }), 202)
    const journal = batch(next.events, {}, selection)
    assert.equal(journal.pending.length, 0)
    const informed = batch(relay.read(), journal, selection)
    assert.equal(informed.pending.length, count)
    assert.equal(informed.decisions.length, 1)
    if (count) assert.equal(informed.pending[0].actor, actor.login)
    assert.equal(batch(next.events, batch(relay.read(), {}, selection), selection).pending.length, count)
  }
})

test('Paramètres GitHub · la mise en visibilité publique arrive par trois sources dans un ordre quelconque', async () => {
  const first = await poll({})
  const publicEvent = { type: 'PublicEvent', id: '925', repo: { id: 23, name: target.repo }, actor: sender, created_at: at(4) }
  const next = await poll({ visibility: 'public' }, first.state, [publicEvent])
  const relay = hooks()
  assert.equal(relay.send(undefined, {}, {}, 'public'), 202)
  assert.equal(relay.send('publicized'), 202)
  assert.deepEqual(next.events.map(e => e.source), ['event', 'snapshot'])
  for (const sources of [[relay.read(), next.events], [next.events, relay.read()], [[next.events[1]], relay.read(), [next.events[0]]]]) {
    const journal = sources.reduce((j, events) => batch(events, j), {})
    assert.equal(journal.pending.length, 1)
    assert.equal(journal.duplicates, 3)
    assert.match(journal.pending[0].title, /visibilité/i)
  }
  assert.equal((await poll({ visibility: 'public' }, next.state, [publicEvent])).events.length, 0)
})

test('Paramètres GitHub · les changements successifs d’archivage restent distincts et les copies sont écartées', async () => {
  const relay = hooks()
  let state = (await poll({ archived: false })).state
  let journal = {}
  for (const archived of [true, false, true]) {
    const next = await poll({ archived }, state)
    state = next.state
    assert.equal(relay.send(archived ? 'archived' : 'unarchived'), 202)
    journal = batch(relay.read(), batch(next.events, journal))
  }
  assert.equal(journal.pending.length, 3)
  assert.equal(new Set(journal.pending.map(e => e.id)).size, 3)
})

test('Paramètres GitHub · ignorer un projet homonyme et conserver une opération générique sans inventer de réglage', async () => {
  const relay = hooks()
  assert.equal(relay.send('archived', { id: 77 }), 403)
  assert.equal(relay.send('archived', {}, { sender: { login: 'adresse@example.org' } }), 422)
  assert.equal(relay.send('edited', values, { changes: { organisation: { from: 12 } } }), 202)
  assert.deepEqual(relay.read().map(e => e.type), ['activity'])
  const first = await poll({})
  const next = await poll({}, first.state, [{ type: 'PublicEvent', id: 58, repo: { id: 77, name: target.repo } }])
  assert.deepEqual(next.events, [])
})

test('Paramètres GitHub · l’âge du relevé antérieur empêche de réveiller pour une période silencieuse', async () => {
  const first = await poll({ archived: false })
  const next = await poll({ archived: true }, first.state)
  const journal = batch(next.events, { quietBefore: at(2) })
  assert.equal(journal.pending.length, 0)
  assert.equal(journal.decisions[0].delivery, 'observe')
})

test('Paramètres · un aller-retour antérieur au branchement du relais ne neutralise pas le suivant', async () => {
  const first = await poll({ archived: false })
  const on = await poll({ archived: true }, first.state)
  const off = await poll({ archived: false }, on.state)
  const relay = hooks(8)
  relay.send('archived')
  relay.send('unarchived')
  const history = batch(off.events, batch(on.events))
  const journal = batch(relay.read(), history)
  assert.equal(journal.pending.length, 4)
  assert.equal(journal.duplicates, 0)
})

test('Paramètres · deux livraisons ne neutralisent pas les changements observés après une relecture stable', async () => {
  const relay = hooks()
  relay.send('archived')
  relay.send('unarchived')
  const first = await poll({ archived: false })
  const stable = await poll({ archived: false }, first.state)
  const on = await poll({ archived: true }, stable.state)
  const off = await poll({ archived: false }, on.state)
  const journal = batch(off.events, batch(on.events, batch(relay.read())))
  assert.equal(journal.pending.length, 4)
  assert.equal(journal.duplicates, 0)
})

test('Paramètres · une livraison ancienne isolée ne masque pas un changement postérieur à la dernière lecture', async () => {
  const relay = hooks()
  relay.send('archived')
  const first = await poll({ archived: false })
  const stable = await poll({ archived: false }, first.state)
  const on = await poll({ archived: true }, stable.state)
  const journal = batch(on.events, batch(relay.read()))
  assert.equal(journal.pending.length, 2)
})

test('Paramètres · la réception tardive d’un auteur conserve la borne de la reprise silencieuse', async () => {
  const relay = hooks(5)
  relay.send('archived')
  const first = await poll({ archived: false })
  const on = await poll({ archived: true }, first.state)
  const selection = repositoryRule({ families: ['activity'], types: ['settings'], bots: false, delivery: 'notify' })
  const history = batch(on.events, { quietBefore: at(1) }, selection)
  const journal = batch(relay.read(), history, selection)
  assert.equal(journal.pending.length, 0)
  assert.equal(journal.decisions[0].delivery, 'observe')
})

test('Paramètres · une date native permet de rapprocher deux livraisons décalées après un retour', async () => {
  const first = await poll({ archived: false })
  const on = await poll({ archived: true }, first.state, [], 4)
  const off = await poll({ archived: false }, on.state, [], 7)
  const relay = hooks(9)
  relay.send('archived', { updated_at: at(2) })
  relay.send('unarchived', { updated_at: at(6) })
  const journal = batch(relay.read(), batch(off.events, batch(on.events)))
  assert.equal(journal.pending.length, 2)
  assert.equal(journal.duplicates, 2)
})

test('Paramètres · le relais daté respecte la période silencieuse même sans relevé', async () => {
  for (const [second, expected] of [[2, 0], [4, 1]]) {
    const relay = hooks(5)
    relay.send('archived', { updated_at: at(second) })
    const journal = batch(relay.read(), { quietBefore: at(3) })
    assert.equal(journal.pending.length, expected)
  }
})

test('Paramètres · sans date native, le premier relevé après la pause borne aussi le relais du même lot', async () => {
  const first = await poll({ archived: false })
  const on = await poll({ archived: true }, first.state)
  const relay = hooks(5)
  relay.send('archived')
  for (const events of [[...relay.read(), ...on.events], [...on.events, ...relay.read()]]) {
    const journal = batch(events, { quietBefore: at(3) })
    assert.equal(journal.pending.length, 0)
    assert.equal(journal.duplicates, 1)
    assert.equal(journal.decisions[0].delivery, 'observe')
    assert.equal(batch(events, { quietBefore: at(-1) }).pending.length, 1)
  }
})
