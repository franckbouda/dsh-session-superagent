import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { collectRepositoryHooks, createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { decideRepositoryEvent, repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { repositorySeries } from '../lib/repository-events.js'
import { tempDir } from './fixtures/tmpdir.mjs'

const now = '2026-12-19T10:00:00.000Z'
const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const repository = { id: 23, full_name: 'demo/app', html_url: 'https://github.com/demo/app' }
const api = 'https://api.github.com/repos/demo/app'
const sender = { login: 'alice', type: 'User' }
const issue = { id: 71, number: 12, repository_url: api, url: api + '/issues/12',
  html_url: repository.html_url + '/issues/12', body: 'corps-local', title: 'titre-local', state: 'open' }
const remote = { id: 919191919191, number: 838383838383, html_url: 'https://github.com/ticket-distant/prive/issues/838383838383',
  title: 'titre-distant', body: 'corps-distant', labels: ['etiquette-distante'], user: { login: 'auteur-distant' } }
const forbidden = /919191919191|838383838383|distant|corps-local|titre-local/
const rule = overrides => repositoryRule({ families: ['issues'], types: ['issue'], delivery: 'inbox', ...overrides })

function setup(projectId = target.projectId, secret = randomBytes(32).toString('hex')) {
  const scope = { ...target, projectId }
  const file = join(tempDir('superagent-liens-'), 'journal.json')
  const token = randomBytes(32).toString('hex')
  const open = () => createRepositoryHookRelay({ ...scope, file, token, secret, now: () => Date.parse(now) })
  let relay = open()
  function send(kind, payload, delivery = 'essai') {
    const body = Buffer.from(JSON.stringify({ repository: { ...repository, id: Number(projectId) }, sender, ...payload }))
    return relay.post({ 'x-github-event': kind, 'x-github-delivery': delivery,
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') }, body).status
  }
  async function get(after = 0) {
    const feed = await collectRepositoryHooks({ ...scope, token, after, includePositions: true,
      endpoint: 'https://relais.example.org', fetchImpl: async (url, init) => {
        const response = relay.get(new URL(url).searchParams, init.headers.authorization)
        return Response.json(response.data, { status: response.status })
      } })
    assert.equal(feed.ok, true, feed.error)
    return { ...feed, coverage: {} }
  }
  return { file, send, get, reopen() { relay = open() } }
}

const links = [
  ['issue_dependencies', 'blocked_by', 'blocked_issue', 'blocking_issue'],
  ['issue_dependencies', 'blocking', 'blocking_issue', 'blocked_issue'],
  ['issue_relates_to', 'relates_to', 'issue', 'related_issue'],
  ['sub_issues', 'parent_issue', 'sub_issue', 'parent_issue'],
  ['sub_issues', 'sub_issue', 'parent_issue', 'sub_issue'],
]
for (const [kind, direction, local, other] of links) {
  for (const change of ['added', 'removed']) {
    const action = direction + '_' + change
    test('Liens GitHub · ' + action + ' conserve seulement le ticket local', async () => {
      const { send, file, get } = setup()
      const payload = { action, [local]: issue, [local + '_id']: issue.id,
        [other]: remote, [other + '_id']: remote.id, [other + '_repo']: { full_name: 'ticket-distant/prive' } }
      assert.equal(send(kind, payload), 202)
      assert.doesNotMatch(readFileSync(file, 'utf8'), forbidden)
      const feed = await get()
      assert.deepEqual(feed.positions, [1])
      const [event] = feed.events
      assert.deepEqual([event.type, event.family, event.action, event.actor, event.resourceId],
        ['issue', 'issues', action, 'alice', '71'])
      assert.equal(event.url, issue.html_url)
      assert.equal(event.number, 12)
      assert.match(event.title, /ticket nº 12/)
      assert.equal(event.status, undefined)
      assert.ok(decideRepositoryEvent(rule({ actions: [action], actors: ['alice'] }), event).matched)
      assert.ok(!decideRepositoryEvent(rule({ actions: ['deleted', 'closed', 'opened'] }), event).matched)
      assert.ok(!decideRepositoryEvent(rule({ statuses: ['open'] }), event).matched)
      assert.ok(!decideRepositoryEvent(rule({ excludeActors: ['alice'] }), event).matched)
    })
  }
}

test('Liens GitHub · toutes les opérations du catalogue sont couvertes par les témoins', () => {
  const { events } = JSON.parse(readFileSync(new URL('../scripts/catalogue-github.json', import.meta.url), 'utf8'))
  for (const kind of new Set(links.map(entry => entry[0]))) {
    const expected = links.filter(([name]) => name === kind)
      .flatMap(([, direction]) => ['added', 'removed'].map(change => direction + '_' + change))
    assert.deepEqual(events[kind].operations.map(op => op.split('/')[1].replaceAll('-', '_')).sort(), expected.sort())
  }
})

test('Liens GitHub · le signal minimal ne reprend jamais le numéro du ticket lié', async () => {
  const { send, get, file } = setup()
  for (const [kind, direction, , other] of links) {
    assert.equal(send(kind, { action: direction + '_added', [other]: remote }, direction), 202)
  }
  assert.equal(send('issue_dependencies', { action: 'blocking_removed', blocking_issue_id: 71 }, 'numero'), 202)
  const { events } = await get()
  assert.equal(events.length, 6)
  assert.equal(events.at(-1).resourceId, '71')
  assert.equal(new Set(events.map(e => e.id)).size, 6)
  assert.equal(new Set(events.map(e => e.correlationKey)).size, 6)
  for (const event of events) {
    assert.equal(event.number, undefined)
    assert.equal(event.url, repository.html_url + '/issues')
    assert.ok(decideRepositoryEvent(rule(), event).matched)
    assert.ok(!decideRepositoryEvent(rule({ excludeLabels: ['interne'] }), event).matched)
  }
  assert.doesNotMatch(readFileSync(file, 'utf8'), forbidden)
})

test('Liens GitHub · ne pas accepter de cible contradictoire ou d’action étrangère', () => {
  const { send, file } = setup()
  const sendLink = data => send('issue_relates_to', { action: 'relates_to_added', issue, ...data })
  for (const change of [
    { number: -1 }, { number: ['12'] }, { id: false }, { number: '9999999999999999999' },
    { repository: { full_name: 'autre/app' } }, { repository_id: 42 }, { repository_url: api + '-prive' },
    { html_url: remote.html_url }, { url: api + '/issues/3' }, { pull_request: {} }, { confidential: true },
  ]) assert.equal(sendLink({ issue: { ...issue, ...change } }), 422)
  for (const action of ['deleted', 'sub_issue_added', 'relates_to_edited', ['relates_to_added'], null]) {
    assert.equal(sendLink({ action }), 422)
  }
  assert.equal(sendLink({ issue_id: 45 }), 422)
  assert.equal(sendLink({ repository: { ...repository, id: 42 } }), 403)
  assert.equal(existsSync(file), false)
})

test('Liens GitHub · les filtres portent sur le compte de livraison et respectent les robots autorisés', async () => {
  const { send, get } = setup()
  assert.equal(send('sub_issues', { action: 'parent_issue_added', sub_issue: issue, parent_issue: remote,
    sender: { type: 'Bot', login: 'robot' } }), 202)
  assert.equal(send('issue_relates_to', { action: 'relates_to_removed', sender: null, issue }, 'sans-compte'), 202)
  const { events: [bot, unknown] } = await get()
  assert.ok(!decideRepositoryEvent(rule({ bots: false }), bot).matched)
  assert.ok(decideRepositoryEvent(rule({ bots: false, trustedBots: ['robot'] }), bot).matched)
  assert.ok(!decideRepositoryEvent(rule({ bots: false }), unknown).matched)
  assert.ok(!decideRepositoryEvent(rule({ excludeActors: ['alice'] }), unknown).matched)
})

test('Liens GitHub · relire après redémarrage, sans doublon ni perte après une action inverse', async () => {
  const { send, get, reopen } = setup()
  const add = { action: 'relates_to_added', issue, related_issue: remote }
  const remove = { ...add, action: 'relates_to_removed' }
  const link = (data, delivery) => send('issue_relates_to', data, delivery)
  const change = { action: 'closed', issue: { ...issue, state: 'closed' } }
  assert.equal(link(add, 'ajout'), 202)
  assert.equal(send('issues', change, 'fermeture'), 202)
  reopen()
  assert.equal(link(add, 'ajout'), 200)
  assert.equal(link(add, 'copie'), 200)
  assert.equal(link(remove, 'ajout'), 409)
  assert.equal(link(remove, 'retrait'), 202)
  assert.equal(link(add, 'retour'), 202)
  assert.equal(send('issues', change, 'doublon-fermeture'), 200)
  const feed = await get()
  const [first, closed, removed, again] = feed.events
  assert.notEqual(repositorySeries(first), repositorySeries(closed))
  assert.equal(repositorySeries(first), repositorySeries(removed))
  assert.notEqual(again.id, first.id)
  assert.notEqual(again.correlationKey, first.correlationKey)
  const journal = repositoryBatch({}, feed, rule(), now)
  assert.deepEqual(journal.pending.map(e => e.action), [add.action, 'closed', remove.action, add.action])
  assert.equal(journal.pending[1].status, 'closed')
  assert.deepEqual((await get(feed.after)).events, [])
  const replay = repositoryBatch(structuredClone(journal), await get(), rule(), now)
  assert.deepEqual(replay.pending, journal.pending)
  assert.equal(replay.decisions.length, 4)
})

test('Liens GitHub · deux relations différentes sur le même ticket à la même seconde restent visibles', async () => {
  const { send, get } = setup()
  for (const id of [919191919191, 919191919192]) {
    assert.equal(send('issue_dependencies', { action: 'blocked_by_added', blocked_issue: issue,
      blocking_issue: { ...remote, id } }, 'envoi-' + (id % 10)), 202)
  }
  // Une copie de la première relation après la seconde reste une copie.
  assert.equal(send('issue_dependencies', { action: 'blocked_by_added', blocked_issue: issue,
    blocking_issue: remote }, 'autre-livraison'), 200)
  const feed = await get()
  const journal = repositoryBatch({}, feed, rule(), now)
  assert.equal(journal.pending.length, 2)
  assert.equal(new Set(journal.pending.map(e => e.id)).size, 2)
  assert.doesNotMatch(JSON.stringify(journal), forbidden)
})

test('Liens GitHub · un même lien est impossible à rapprocher entre deux projets du relais', async () => {
  const secret = randomBytes(32).toString('hex')
  const series = []
  for (const project of ['23', '25']) {
    const { send, file, get } = setup(project, secret)
    assert.equal(send('sub_issues', { action: 'sub_issue_added', parent_issue: issue, sub_issue_id: remote.id }), 202)
    assert.doesNotMatch(readFileSync(file, 'utf8'), forbidden)
    const { events: [event] } = await get()
    series.push(repositorySeries(event))
  }
  assert.notEqual(series[0], series[1])
})

test('Liens GitHub · un lien entre dépôts ne comporte que le ticket destinataire', async () => {
  const { send, get } = setup()
  const local = { issue_id: issue.id, issue }
  for (const action of ['relates_to_added', 'relates_to_removed']) {
    assert.equal(send('issue_relates_to', { ...local, action }, action), 202)
  }
  const { events } = await get()
  assert.deepEqual(events.map(e => e.url), [issue.html_url, issue.html_url])
  assert.equal(repositorySeries(events[0]), repositorySeries(events[1]))
})
