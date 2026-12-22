import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const repository = { id: 23, full_name: target.repo, html_url: 'https://github.com/demo/app' }
const sender = { id: 84, login: 'camille', email: 'adresse@example.org' }
const base = 'repos/' + target.repo
const at = seconds => new Date(Date.UTC(2026, 2, 1, 10, 0, seconds)).toISOString()
const privateData = /@example\.org|controle-prive|equipe-privee|ailleurs\.invalid|motif-prive|bypass_actors/i
const selection = (type, options = {}) => repositoryRule({
  families: ['activity'], types: [type], delivery: 'inbox', ...options,
})
const clone = value => JSON.parse(JSON.stringify(value))
const actions = result => result.events.map(event => event.action)
const conditions = ['controle-prive', 'tests']

function branch(name, contexts = conditions, sha = 'a'.repeat(40), enforcement = 'non_admins') {
  return { name, protected: true, commit: { sha, url: 'https://api.github.com/' + base + '/commits/' + sha },
    protection: { required_status_checks: { enforcement_level: enforcement, contexts } },
    protection_url: 'https://api.github.com/' + base + '/branches/' + name + '/protection' }
}

function ruleset(id, enforcement = 'active') {
  return { id, name: 'Règles ' + id, source_type: 'Repository', source: target.repo, target: 'branch', enforcement,
    created_at: at(-60), updated_at: at(-5), _links: { html: { href: repository.html_url + '/rules/' + id } } }
}

const cases = [
  { type: 'branchProtection', kind: 'branch_protection_rule', route: '/branches', query: 'protected',
    row: i => branch('stable/' + i), original: branch('main'), changed: branch('main', [...conditions, 'qualite']) },
  { type: 'ruleset', kind: 'repository_ruleset', route: '/rulesets', query: 'includes_parents',
    row: i => ruleset(100 + i), original: ruleset(42), changed: ruleset(42, 'disabled') },
]

function verifyLink(row) {
  const url = new URL(row.url)
  assert.equal(url.origin, 'https://' + target.host)
  assert.equal(url.username + url.password, '')
  assert.ok(url.pathname === '/' + target.repo || url.pathname.startsWith('/' + target.repo + '/'), row.url)
}

function decide(events, rule, previous) {
  const journal = repositoryBatch(previous && clone(previous), { events, coverage: {} }, rule, at(30), at(0))
  assert.doesNotMatch(JSON.stringify(journal), privateData)
  assert.doesNotMatch(repositoryNotice(target, journal.pending), privateData)
  return journal
}

function survey(spec, rule = selection(spec.type)) {
  let state
  let tick = 0
  return async (rows, { maxRequests = 12, denied, broken, repo = repository } = {}) => {
    const before = structuredClone(state)
    const calls = []
    const requests = []
    const result = await collectRepositoryEvents({
      ...target, expectedProjectId: target.projectId, families: rule.families, comparisonRule: rule,
      state, maxRequests, now: Date.parse(at(++tick * 5)),
      request: async path => {
        calls.push(path)
        const [endpoint, params] = path.split('?')
        if (endpoint === base) return { status: 200, data: repo }
        if (endpoint === base + '/events') return { status: 200, data: [] }
        if (endpoint !== base + spec.route) return { status: 404 }
        const query = new URLSearchParams(params)
        const page = Number(query.get('page') || 1)
        requests.push(page)
        if (denied) return { status: 403 }
        if (page === broken) return { status: 503 }
        const headers = page * 100 < rows.length ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}
        return { status: 200, data: clone(rows.slice((page - 1) * 100, page * 100)), headers }
      },
    })
    assert.deepEqual(state, before)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.equal(calls[0], base)
    for (const path of calls.slice(1)) {
      const [endpoint, params] = path.split('?')
      if (endpoint === base + '/events') continue
      assert.equal(endpoint, base + spec.route)
      assert.equal(new URLSearchParams(params).get(spec.query), 'true')
    }
    state = clone(result.state)
    assert.doesNotMatch(JSON.stringify(result), privateData)
    return { ...result, requests, calls }
  }
}

function payload(spec, action, field = 'name') {
  const edited = action === 'edited'
  if (spec.type === 'ruleset') {
    return { repository_ruleset: { ...(edited ? spec.changed : spec.original),
      bypass_actors: [{ actor_type: 'Team', actor_id: 905, bypass_mode: 'always' }],
      conditions: { ref_name: { include: ['refs/heads/motif-prive'], exclude: [] } } } }
  }
  return { rule: { id: 102, repository_id: repository.id, [field]: 'main', created_at: at(-60), updated_at: at(-5),
    required_status_checks_enforcement_level: 'non_admins', required_status_checks: edited ? [...conditions, 'qualite'] : conditions,
    authorized_actors: ['equipe-privee'] } }
}

function hooks(spec, offset = 0) {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-protections-'), 'journal.json')
  let number = 0
  const relay = createRepositoryHookRelay({ ...target, file, token, secret, now: () => Date.parse(at(offset + number)) })
  return {
    send(action, options = {}) {
      const raw = Buffer.from(JSON.stringify({ repository, sender, action, ...payload(spec, action), ...options }))
      return relay.post({ 'x-github-event': spec.kind, 'x-github-delivery': 'droits-' + ++number,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') }, raw).status
    },
    read() {
      const response = relay.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
      assert.equal(response.status, 200)
      if (response.data.after) assert.doesNotMatch(readFileSync(file, 'utf8'), privateData)
      return response.data.events
    },
  }
}

for (const spec of cases) {
  const { type, kind, original, changed } = spec
  const label = 'GitHub · ' + type + ' · '
  const rule = selection(type)

  test(label + 'création silencieuse de la référence et suivi des modifications dans le panneau', async () => {
    const poll = survey(spec)
    const initial = await poll([spec.row(1)])
    assert.deepEqual(initial.requests, [1])
    assert.deepEqual(initial.events, [])
    const added = await poll([spec.row(1), original])
    assert.deepEqual(actions(added), ['created'])
    const modified = await poll([changed, spec.row(1)])
    assert.deepEqual(actions(modified), ['edited'])
    for (const { events } of [added, modified]) {
      const [event] = events
      assert.equal(event.family, 'activity')
      assert.equal(event.type, type)
      assert.ok(!event.actor)
      if (type === 'branchProtection') assert.equal(event.branch, 'main')
      else assert.equal(String(event.resourceId), '42')
      verifyLink(event)
      const journal = decide(events, rule)
      assert.equal(journal.pending.length, 1)
      assert.equal(journal.pending[0].delivery, 'inbox')
      verifyLink(journal.pending[0])
      assert.equal(decide(events, selection(type, { excludeActors: ['robot'] })).pending.length, 0)
    }
    assert.deepEqual((await poll([spec.row(1), changed])).events, [])
  })

  test(label + 'deux absences complètes puis un retour ne prouvent pas la suppression', async () => {
    const poll = survey(spec)
    await poll([original])
    assert.deepEqual((await poll([])).events, [])
    assert.deepEqual(actions(await poll([])), ['unavailable'])
    assert.deepEqual((await poll([])).events, [])
    assert.deepEqual(actions(await poll([original])), ['available'])
  })

  test(label + 'un refus de lecture interrompt la confirmation de l’absence', async () => {
    const poll = survey(spec)
    await poll([original])
    await poll([])
    const refused = await poll([], { denied: true })
    assert.deepEqual(refused.events, [])
    assert.match(refused.coverage.activity.reason, /403/)
    assert.notEqual(refused.coverage.activity.status, 'active')
    assert.deepEqual((await poll([])).events, [])
    assert.deepEqual(actions(await poll([])), ['unavailable'])
  })

  test(label + 'une panne en deuxième page ne valide aucune modification de la première', async () => {
    const poll = survey(spec)
    const others = Array.from({ length: 100 }, (_, i) => spec.row(i))
    const initial = await poll([original, ...others])
    assert.deepEqual(initial.requests, [1, 2])
    const outage = await poll([changed, ...others], { broken: 2 })
    assert.deepEqual(outage.events, [])
    assert.match(outage.coverage.activity.reason, /503/)
    const recovery = await poll([changed, ...others])
    assert.deepEqual(recovery.requests, [1, 2])
    assert.deepEqual(actions(recovery), ['edited'])
  })

  test(label + 'un budget de deux lectures reprend la suite sans perdre la dernière modification', async () => {
    const poll = survey(spec)
    const others = Array.from({ length: 100 }, (_, i) => spec.row(i))
    await poll([...others, original])
    const pages = [], events = []
    for (let i = 0; i < 6; i++) {
      const result = await poll([...others, changed], { maxRequests: 2 })
      pages.push(...result.requests)
      events.push(...result.events)
    }
    assert.deepEqual(pages.slice(0, 2), [1, 2])
    assert.deepEqual(events.map(event => event.action), ['edited'])
  })

  test(label + 'le dépôt réattribué et la livraison pour un projet homonyme sont refusés', async () => {
    const other = { ...repository, id: 24 }
    const blocked = await survey(spec)([original], { repo: other })
    assert.deepEqual(blocked.calls, [base])
    assert.deepEqual(blocked.events, [])
    const relay = hooks(spec)
    assert.equal(relay.send('created', { repository: other }), 403)
    assert.deepEqual(relay.read(), [])
  })

  test(label + 'création, édition et suppression par ' + kind + ' sans les listes de contournement', () => {
    const relay = hooks(spec)
    for (const action of ['created', 'edited', 'deleted']) assert.equal(relay.send(action), 202)
    const events = relay.read()
    assert.deepEqual(events.map(event => event.action), ['created', 'edited', 'deleted'])
    for (const event of events) {
      assert.equal(event.type, type)
      assert.equal(event.family, 'activity')
      assert.equal(event.actor, sender.login)
      if (type === 'branchProtection') assert.equal(event.branch, 'main')
      else assert.equal(String(event.resourceId), '42')
      verifyLink(event)
    }
    assert.equal(decide(events, rule).pending.length, 3)
  })

  for (const field of type === 'branchProtection' ? ['name', 'pattern'] : ['name']) {
    for (const first of ['relais', 'inventaire']) {
      test(label + 'chaque création et modification est notifiée une seule fois, ' + field + ', premier canal ' + first, async () => {
        const relay = hooks(spec)
        for (const action of ['created', 'edited']) assert.equal(relay.send(action, payload(spec, action, field)), 202)
        const events = relay.read()
        const poll = survey(spec)
        await poll([])
        let journal
        for (const [i, row] of [original, changed].entries()) {
          const snapshot = await poll([row])
          assert.equal(snapshot.events.length, 1)
          const channels = [[events[i]], snapshot.events]
          if (first === 'inventaire') channels.reverse()
          for (const channel of channels) journal = decide(channel, rule, journal)
        }
        assert.deepEqual(journal.pending.map(event => event.action), ['created', 'edited'])
        assert.equal(journal.decisions.length, 2)
      })
    }
  }

  test(label + 'une suppression explicite précède deux absences sans seconde alerte', async () => {
    const poll = survey(spec)
    await poll([original])
    const relay = hooks(spec)
    assert.equal(relay.send('deleted'), 202)
    const removed = decide(relay.read(), rule)
    assert.deepEqual((await poll([])).events, [])
    const missing = await poll([])
    assert.deepEqual(actions(missing), ['unavailable'])
    const journal = decide(missing.events, rule, removed)
    assert.deepEqual(journal.pending.map(row => row.action), ['deleted'])
  })
}

test('GitHub · une poussée de commits ou un changement d’ordre des contrôles ne modifie pas la protection', async () => {
  const poll = survey(cases[0])
  await poll([branch('main')])
  const reordered = await poll([branch('main', conditions.toReversed(), 'b'.repeat(40))])
  assert.deepEqual(reordered.events, [])
  assert.deepEqual(actions(await poll([branch('main', conditions, 'c'.repeat(40), 'everyone')])), ['edited'])
})

test('GitHub · le filtre de branche distingue deux protections de même configuration', async () => {
  const poll = survey(cases[0])
  await poll([])
  const { events } = await poll([branch('main'), branch('stable/2')])
  const journal = decide(events, selection('branchProtection', { branches: ['stable/*'] }))
  assert.deepEqual(journal.pending.map(event => event.branch), ['stable/2'])
})

test('GitHub · deux ensembles de même nom, dont un hérité, gardent leurs identifiants et un lien local', async () => {
  const poll = survey(cases[1])
  await poll([])
  const inherited = { ...ruleset(43), name: ruleset(42).name, source_type: 'Organization', source: 'demo',
    _links: { html: { href: 'https://ailleurs.invalid/rules/43' } } }
  const { events } = await poll([ruleset(42), inherited])
  assert.deepEqual(events.map(e => String(e.resourceId)).sort(), ['42', '43'])
  for (const event of events) verifyLink(event)
  assert.equal(decide(events, selection('ruleset')).pending.length, 2)
})

function changedChecks(contexts) {
  const { rule } = payload(cases[0], 'edited')
  return { rule: { ...rule, required_status_checks: contexts } }
}

test('GitHub · un contrôle différent dans la liste des branches reste une édition distincte après le relais', async () => {
  const poll = survey(cases[0])
  await poll([branch('main', ['ancien'])])
  const relay = hooks(cases[0], 5)
  assert.equal(relay.send('edited', changedChecks(['tests'])), 202)
  const rule = selection('branchProtection')
  const before = decide(relay.read(), rule)
  const next = await poll([branch('main', ['qualite'])])
  const journal = decide(next.events, rule, before)
  assert.deepEqual(journal.pending.map(row => row.action), ['edited', 'edited'])
  assert.equal(journal.pending[0].actor, sender.login)
  assert.ok(!journal.pending[1].actor)
})

test('GitHub · deux changements successifs de contrôles gardent deux alertes après leurs copies tardives', async () => {
  const poll = survey(cases[0])
  const rule = selection('branchProtection')
  await poll([branch('main', ['ancien'])])
  const first = await poll([branch('main', ['tests', 'couverture'])])
  const second = await poll([branch('main', ['qualite'])])
  const before = decide(second.events, rule, decide(first.events, rule))
  assert.equal(before.pending.length, 2)
  assert.match(before.pending[0].title, /2 contrôles configurés/)
  assert.match(before.pending[1].title, /1 contrôle configuré/)
  assert.notEqual(before.pending[0].title, before.pending[1].title)
  const relay = hooks(cases[0], 15)
  assert.equal(relay.send('edited', changedChecks(['couverture', 'tests'])), 202)
  assert.equal(relay.send('edited', changedChecks(['qualite'])), 202)
  assert.deepEqual(relay.read().map(row => row.title), before.pending.map(row => row.title))
  const after = decide(relay.read(), rule, before)
  assert.equal(after.decisions.length, 2)
  assert.deepEqual(after.pending.map(row => row.id), before.pending.map(row => row.id))
})

test('GitHub · la casse du chemin source seule ne change pas un ensemble de règles', async () => {
  const poll = survey(cases[1])
  await poll([ruleset(42)])
  assert.deepEqual((await poll([{ ...ruleset(42), source: 'Demo/App' }])).events, [])
})

test('GitHub · masquer le courriel dans le nom des règles sans perdre la notification', async () => {
  const row = { ...ruleset(42), name: 'Validation par personne@example.org' }
  const relay = hooks(cases[1])
  assert.equal(relay.send('created', { repository_ruleset: row }), 202)
  const poll = survey(cases[1])
  await poll([])
  const { events } = await poll([row])
  const messages = relay.read()
  assert.equal(events.length, 1)
  assert.equal(messages.length, 1)
  const journal = decide([...messages, ...events], selection('ruleset'))
  assert.equal(journal.pending.length, 1)
  verifyLink(journal.pending[0])
})

test('GitHub · une nouvelle date de modification suffit pour signaler une évolution de règles à nom constant', async () => {
  const poll = survey(cases[1])
  await poll([ruleset(42)])
  const newer = { ...ruleset(42), updated_at: at(8) }
  const update = await poll([newer])
  assert.deepEqual(actions(update), ['edited'])
  assert.equal(decide(update.events, selection('ruleset')).pending.length, 1)
  assert.deepEqual((await poll([newer])).events, [])
})
