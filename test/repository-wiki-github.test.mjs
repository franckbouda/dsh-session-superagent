import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
import { collectRepositoryHooks, createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const repository = { id: 23, full_name: target.repo, html_url: 'https://github.com/demo/app' }
const author = { id: 84, login: 'camille', email: 'adresse@example.org' }
const now = Date.parse('2026-03-01T10:00:00Z')
const at = seconds => new Date(now + seconds * 1000).toISOString()
const rule = repositoryRule({ families: ['activity'], types: ['wiki'], delivery: 'inbox' })
const privateData = /resume-confidentiel|corps-confidentiel|@example\.org/i

function page(name, action = 'edited', sha = 'a'.repeat(40)) {
  return { page_name: name, title: name, action, sha, html_url: repository.html_url + '/wiki/' + name,
    summary: 'resume-confidentiel', content: 'corps-confidentiel', email: author.email }
}

// Trois pages dans un seul commit, dont deux portant la même action.
const pages = [page('Accueil', 'created'), page('Installation'), page('Astuces')]
function activity(entries, id = 100) {
  return { id: String(id), type: 'GollumEvent', repo: { id: 23, name: target.repo }, actor: author,
    created_at: at(1), payload: { pages: entries } }
}

function relayFixture() {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-wiki-'), 'journal.json')
  // Chaque appel rouvre le journal du relais, y compris entre deux pages de lecture.
  const relay = () => createRepositoryHookRelay({ ...target, file, secret, token, now: () => now + 3000 })
  return {
    send(entries, delivery = 'wiki-1', options = {}) {
      const raw = Buffer.from(JSON.stringify({ repository, sender: author, pages: entries, ...options }))
      return relay().post({
        'x-github-event': 'gollum', 'x-github-delivery': delivery,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
      }, raw).status
    },
    async read(after = 0) {
      const result = await collectRepositoryHooks({
        ...target, token, endpoint: 'https://relais.example.org', after,
        fetchImpl: async (url, init) => {
          const response = relay().get(new URL(url).searchParams, init.headers.authorization)
          return Response.json(response.data, { status: response.status })
        },
      })
      assert.ok(result.ok, result.error)
      if (result.after) assert.doesNotMatch(readFileSync(file, 'utf8'), privateData)
      assert.doesNotMatch(JSON.stringify(result), privateData)
      return result
    },
  }
}

function survey(repo = target.repo) {
  let state
  let cycle = 0
  return async (rows = []) => {
    const result = await collectRepositoryEvents({
      ...target, repo, expectedProjectId: target.projectId, families: rule.families, comparisonRule: rule,
      state, now: now + cycle++ * 5000,
      request: async path => {
        const route = path.split('?')[0].toLowerCase()
        if (route === 'repos/demo/app') return { status: 200, data: repository }
        if (route === 'repos/demo/app/events') return { status: 200, data: structuredClone(rows) }
        return { status: 404 }
      },
    })
    state = JSON.parse(JSON.stringify(result.state))
    assert.doesNotMatch(JSON.stringify(result), privateData)
    return result.events
  }
}

function decide(events, previous, selection = rule) {
  const result = repositoryBatch(previous && JSON.parse(JSON.stringify(previous)), { events, coverage: {} },
    selection, at(previous ? 10 : 5), at(0))
  assert.doesNotMatch(JSON.stringify(result), privateData)
  return result
}

function checkPages(events) {
  assert.equal(events.length, pages.length)
  assert.equal(new Set(events.map(e => e.id)).size, pages.length)
  const journal = decide(events)
  const { decisions } = repositoryStatus({ repositoryJournal: journal })
  assert.equal(decisions.length, pages.length)
  assert.equal(journal.pending.length, pages.length)
  const notification = repositoryNotice(target, journal.pending)
  assert.doesNotMatch(notification, privateData)
  assert.doesNotMatch(notification, /GollumEvent|\bgollum\b/i)
  for (const entry of pages) {
    const event = events.find(e => e.url === entry.html_url)
    assert.ok(event, entry.html_url)
    assert.deepEqual([event.type, event.family, event.actor, event.action, event.sha],
      ['wiki', 'activity', author.login, entry.action, entry.sha])
    const decision = decisions.find(d => d.url === entry.html_url)
    assert.ok(decision?.title.includes(entry.title), entry.title)
    assert.match(decision.title, /wiki|page|créée?|modifiée?/i)
    assert.ok(notification.includes(entry.html_url))
  }
}

test('GitHub · le sondage du wiki sépare les pages et ne rejoue pas le commit après reprise', async () => {
  const poll = survey()
  assert.deepEqual(await poll(), [])
  const row = activity(pages)
  checkPages(await poll([row]))
  assert.deepEqual(await poll([row]), [])
  assert.deepEqual(await poll([activity(pages.toReversed())]), [])
})

test('GitHub · les pages historiques du wiki restent silencieuses après le premier relevé', async () => {
  const poll = survey()
  const historical = { ...activity(pages), created_at: at(-1) }
  assert.deepEqual(await poll([historical]), [])
  assert.deepEqual(await poll([{ ...historical, payload: { pages: pages.toReversed() } }]), [])
})

test('GitHub · le relais signé produit des titres lisibles et un lien du wiki par page', async () => {
  const relay = relayFixture()
  assert.equal(relay.send(pages), 202)
  checkPages((await relay.read()).events)
})

for (const hookFirst of [true, false]) {
  for (const reverse of [true, false]) {
    const first = hookFirst ? 'relais' : 'sondage'
    const order = reverse ? 'ordre inversé' : 'même ordre'
    test('GitHub · chaque page du wiki est notifiée une fois, ' + first + ' en premier, ' + order, async () => {
      const relay = relayFixture()
      const poll = survey()
      await poll()
      assert.equal(relay.send(pages), 202)
      const hooks = (await relay.read()).events
      const events = await poll([activity(reverse ? pages.toReversed() : pages)])
      const before = decide(hookFirst ? hooks : events)
      assert.equal(before.pending.length, pages.length)
      const after = decide(hookFirst ? events : hooks, before)
      assert.equal(after.decisions.length, pages.length)
      assert.deepEqual(after.pending.map(row => row.url).sort(), pages.map(p => p.html_url).sort())
    })
  }
}

test('GitHub · deux éditions de la même page dans la même seconde gardent chacune leur notification', async () => {
  const relay = relayFixture()
  const poll = survey()
  await poll()
  const first = [page('Guide')]
  const second = [page('Guide', 'edited', 'b'.repeat(40))]
  assert.equal(relay.send(first), 202)
  assert.equal(relay.send(second, 'wiki-2'), 202)
  const hooks = (await relay.read()).events
  const rest = await poll([activity(second, 101), activity(first)])
  for (const events of [hooks, rest, [...hooks, ...rest], [...rest, ...hooks]]) {
    const journal = decide(events)
    assert.equal(journal.pending.length, 2)
    assert.equal(new Set(journal.pending.map(row => row.id)).size, 2)
  }
})

test('GitHub · une règle du wiki peut se limiter à la création et à son auteure', async () => {
  const relay = relayFixture()
  assert.equal(relay.send(pages), 202)
  const { events } = await relay.read()
  const select = actors => decide(events, undefined, repositoryRule({ ...rule, actions: ['created'], actors }))
  assert.deepEqual(select([author.login]).pending.map(row => row.url), [pages[0].html_url])
  assert.equal(select(['autre']).pending.length, 0)
})

test('GitHub · les 26 pages d’une livraison sont lues en deux lots après redémarrage du relais', async () => {
  const relay = relayFixture()
  const entries = Array.from({ length: 26 }, (_, index) => page('Guide-' + index))
  assert.equal(relay.send(entries), 202)
  const first = await relay.read()
  assert.deepEqual([first.events.length, first.after, first.hasMore], [25, 25, true])
  assert.equal(relay.send(entries), 200)
  const last = await relay.read(first.after)
  assert.deepEqual([last.events.length, last.after, last.hasMore], [1, 26, false])
  const journal = decide(last.events, decide(first.events))
  assert.deepEqual(journal.pending.map(row => row.url).sort(), entries.map(p => p.html_url).sort())
  assert.equal(decide(first.events, journal).pending.length, 26)
  assert.deepEqual((await relay.read(last.after)).events, [])
})

test('GitHub · le même identifiant de livraison ne peut remplacer une page du wiki', async () => {
  const relay = relayFixture()
  assert.equal(relay.send(pages), 202)
  assert.equal(relay.send([pages[0], page('Autre')]), 409)
  const { events } = await relay.read()
  assert.deepEqual(events.map(row => row.url).sort(), pages.map(p => p.html_url).sort())
})

test('GitHub · le relais refuse un événement de wiki provenant d’un autre projet ou d’une autre instance', async () => {
  const relay = relayFixture()
  for (const patch of [{ id: 24 }, { full_name: 'autre/app' }, { html_url: 'https://github.example.org/demo/app' }]) {
    assert.equal(relay.send(pages, 'autre', { repository: { ...repository, ...patch } }), 403)
  }
  assert.deepEqual((await relay.read()).events, [])
})

test('GitHub · le journal du wiki rejette les cibles étrangères même si les liens des pages sont locaux', async () => {
  const poll = survey()
  await poll()
  const rows = [
    { ...activity(pages), repo: { id: 24, name: target.repo } },
    { ...activity(pages, 101), repo: { id: 23, name: 'autre/app' } },
  ]
  assert.deepEqual(await poll(rows), [])
})

test('GitHub · un lien de wiki étranger ne peut pas être transmis par le sondage ou le relais', async () => {
  const poll = survey()
  await poll()
  for (const [index, html_url] of [
    'https://autre.example.org/demo/app/wiki/Guide', 'https://github.com/autre/app/wiki/Guide',
    'https://github.com/demo/app/issues/1', 'https://identifiant@github.com/demo/app/wiki/Guide',
  ].entries()) {
    const entries = [{ ...page('Guide'), html_url }]
    const relay = relayFixture()
    assert.ok([400, 403, 422].includes(relay.send(entries)), html_url)
    assert.deepEqual((await relay.read()).events, [])
    assert.deepEqual(await poll([activity(entries, 100 + index)]), [])
  }
})

test('GitHub · une seule page invalide fait refuser le lot entier sans avancer le curseur', async () => {
  const relay = relayFixture()
  assert.equal(relay.send([pages[0]]), 202)
  const invalid = [pages[1], { ...pages[2], sha: 'invalide' }]
  assert.ok([400, 422].includes(relay.send(invalid, 'wiki-2')))
  const before = await relay.read()
  assert.deepEqual([before.after, before.events.length], [1, 1])
  assert.equal(relay.send(pages.slice(1), 'wiki-2'), 202)
  checkPages((await relay.read()).events)
})

test('GitHub · une page invalide du journal ne consomme pas les voisines de la même livraison', async () => {
  const poll = survey()
  await poll()
  assert.deepEqual(await poll([activity([pages[0], { ...pages[1], sha: 'invalide' }])]), [])
  checkPages(await poll([activity(pages)]))
})

test('GitHub · sans clé pages, le relais garde l’ancienne notification générique', async () => {
  const relay = relayFixture()
  assert.equal(relay.send(undefined), 202)
  const { events } = await relay.read()
  const all = repositoryRule({ families: ['activity'], delivery: 'inbox' })
  const journal = decide(events, undefined, all)
  assert.equal(journal.pending.length, 1)
  assert.match(journal.pending[0].title, /wiki/i)
  assert.equal(decide(events).pending.length, 0)
})

test('GitHub · même sans liste de pages, une activité du wiki doit appartenir au projet vérifié', async () => {
  const poll = survey()
  await poll()
  const legacy = { ...activity(), payload: {} }
  assert.deepEqual(await poll([
    { ...legacy, repo: { id: 24, name: target.repo } },
    { ...legacy, id: '101', repo: { id: 23, name: 'autre/app' } },
  ]), [])
})

test('GitHub · la casse du chemin saisi ne masque pas les pages du dépôt identifié', async () => {
  const poll = survey('Demo/App')
  await poll()
  const events = await poll([activity(pages)])
  checkPages(events)
  assert.deepEqual(await poll([activity(pages)]), [])
})

test('GitHub · une livraison invalide reste à reprendre sans bloquer ni répéter les autres', async () => {
  const poll = survey()
  await poll()
  const first = activity([page('Introduction')], 101)
  const next = activity([page('Index')], 102)
  const bad = activity([pages[0], { ...pages[1], sha: 'invalide' }])
  const fixed = activity(pages.slice(0, 2))
  const one = await poll([bad, first])
  assert.deepEqual(one.map(event => event.url), [first.payload.pages[0].html_url])
  const two = await poll([next, bad, first])
  assert.deepEqual(two.map(event => event.url), [next.payload.pages[0].html_url])
  const recovered = await poll([next, fixed, first])
  assert.deepEqual(recovered.map(event => event.url).sort(), fixed.payload.pages.map(entry => entry.html_url).sort())
  assert.deepEqual(await poll([next, fixed, first]), [])
  const journal = decide(recovered, decide(two, decide(one)))
  assert.equal(journal.pending.length, 4)
  assert.equal(new Set(journal.pending.map(row => row.url)).size, 4)
})

test('GitHub · la migration du journal générique évite le rejeu sans masquer une nouvelle édition', async () => {
  const poll = survey()
  await poll()
  // Avant le découpage par page, le journal retenait seulement la ligne du dépôt.
  const legacy = { ...activity(), payload: {} }
  const old = await poll([legacy])
  assert.equal(old.length, 1)
  assert.equal(old[0].type, 'activity')
  const historical = activity(pages)
  const changed = activity([page('Installation', 'edited', 'c'.repeat(40))], 101)
  const updates = await poll([changed, historical])
  assert.deepEqual(updates.map(event => event.sha), ['c'.repeat(40)])
  assert.deepEqual(await poll([changed, historical]), [])
})
