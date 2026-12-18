import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const now = Date.parse('2026-03-01T10:00:00Z')
const at = seconds => new Date(now + seconds * 1000).toISOString()
const github = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const gitlab = { ...github, provider: 'gitlab', host: 'gitlab.example.org' }
const repository = { id: 23, full_name: github.repo, html_url: 'https://github.com/demo/app' }
const rule = repositoryRule({ families: ['activity'], types: ['member'], delivery: 'inbox' })
const sender = { id: 17, login: 'responsable', name: 'NomCritique', email: 'responsable@example.org' }
const member = { id: 71, login: 'elliot-71', name: 'IdentitePrivee', email: 'nouveau@example.org' }
const collaborator = { ...member, role_name: 'write', permissions: { pull: true, push: true, admin: false } }
const privateData = /IdentitePrivee|NomCritique|@example\.org/i

function hooks(target = github) {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-membres-'), 'journal.json')
  let number = 0
  const relay = createRepositoryHookRelay({ ...target, file, token, secret, now: () => now + number * 1000 })
  return {
    send(action, options = {}) {
      const delivery = 'membre-' + ++number
      const raw = Buffer.from(JSON.stringify(target === github
        ? { repository, sender, member, action, ...options }
        : { object_kind: 'member', event_name: 'user_add_to_group', group_id: 23, user_id: 71, ...options }))
      const headers = target === github ? {
        'x-github-event': 'member', 'x-github-delivery': delivery,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
      } : { 'idempotency-key': delivery, 'x-gitlab-token': secret }
      return relay.post(headers, raw).status
    },
    read() {
      const result = relay.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
      assert.equal(result.status, 200)
      if (result.data.after) assert.doesNotMatch(readFileSync(file, 'utf8'), privateData)
      return result.data.events
    },
  }
}

function activity(id = 80, who = member) {
  return { id: String(id), type: 'MemberEvent', actor: sender, repo: { id: 23, name: github.repo },
    payload: { member: who, action: 'added' }, created_at: at(1) }
}

function survey() {
  let state
  let cycle = 0
  return async ({ events = [], collaborators = [], repo = repository } = {}) => {
    const calls = []
    const result = await collectRepositoryEvents({
      ...github, expectedProjectId: github.projectId, families: rule.families, comparisonRule: rule,
      state, now: now + cycle++ * 5000,
      request: async path => {
        const [endpoint, params] = path.split('?')
        calls.push([endpoint, new URLSearchParams(params)])
        const base = 'repos/' + github.repo
        const data = endpoint === base ? repo : endpoint === base + '/events' ? events
          : endpoint === base + '/collaborators' ? collaborators : null
        return { status: data ? 200 : 404, data: structuredClone(data) }
      },
    })
    state = JSON.parse(JSON.stringify(result.state))
    assert.doesNotMatch(JSON.stringify(result), privateData)
    return { ...result, calls }
  }
}

function decide(events, previous, selection = rule) {
  const result = repositoryBatch(previous, { events, coverage: {} }, selection, at(previous ? 10 : 5), at(0))
  assert.doesNotMatch(JSON.stringify(result), privateData)
  return result
}

function checkMember(events, actor) {
  assert.equal(events.length, 1)
  const [event] = events
  assert.deepEqual([event.family, event.type, String(event.resourceId)], ['activity', 'member', String(member.id)])
  assert.equal(event.actor || '', actor)
  const journal = decide(events)
  assert.equal(journal.pending.length, 1)
  const [decision] = repositoryStatus({ repositoryJournal: journal }).decisions
  assert.equal(decision.actor || '', actor)
  assert.match(decision.title, /elliot-71/)
  const notice = repositoryNotice(github, journal.pending)
  assert.match(notice, /elliot-71/)
  assert.match(notice, /membre|collaborat|accès|ajout|retrait|modification/i)
  assert.doesNotMatch(notice, privateData)
}

for (const action of ['added', 'edited', 'removed']) {
  test('GitHub · le relais identifie le membre et la personne responsable de l’action ' + action, () => {
    const relay = hooks()
    assert.equal(relay.send(action), 202)
    checkMember(relay.read(), sender.login)
  })
}

test('GitHub · la chronologie du dépôt identifie la cible du changement et son auteur', async () => {
  const poll = survey()
  assert.deepEqual((await poll()).events, [])
  const events = [activity()]
  checkMember((await poll({ events })).events, sender.login)
  assert.deepEqual((await poll({ events })).events, [])
})

test('GitHub · l’inventaire complet ne transforme pas le nouveau membre en auteur de son ajout', async () => {
  const poll = survey()
  const initial = await poll()
  const list = initial.calls.find(([path]) => path === 'repos/demo/app/collaborators')
  assert.equal(list?.[1].get('affiliation'), 'all')
  assert.deepEqual(initial.events, [])
  const collaborators = [collaborator]
  const { events } = await poll({ collaborators })
  checkMember(events, '')
  const restricted = repositoryRule({ ...rule, actors: [member.login] })
  assert.equal(decide(events, undefined, restricted).pending.length, 0)
  assert.deepEqual((await poll({ collaborators })).events, [])
})

test('GitHub · un filtre d’auteur accepte la personne qui ajoute un membre et non le bénéficiaire', () => {
  const relay = hooks()
  assert.equal(relay.send('added'), 202)
  const events = relay.read()
  const forActor = login => decide(events, undefined, repositoryRule({ ...rule, actors: [login] }))
  assert.equal(forActor(member.login).pending.length, 0)
  assert.equal(forActor(sender.login).pending.length, 1)
})

test('GitHub · ajout, modification et retrait conservent trois décisions distinctes', () => {
  const relay = hooks()
  for (const action of ['added', 'edited', 'removed']) assert.equal(relay.send(action), 202)
  const journal = decide(relay.read())
  assert.equal(journal.pending.length, 3)
  assert.equal(new Set(journal.pending.map(row => row.action)).size, 3)
})

test('GitHub · un retrait autorise un nouvel ajout au contenu identique', () => {
  const relay = hooks()
  for (const action of ['added', 'removed', 'added']) assert.equal(relay.send(action), 202)
  const journal = decide(relay.read())
  assert.equal(journal.pending.length, 3)
  assert.equal(journal.pending[0].action, journal.pending[2].action)
  assert.notEqual(journal.pending[0].action, journal.pending[1].action)
})

test('GitHub · un identifiant de connexion réattribué ne fusionne pas deux comptes homonymes', () => {
  const relay = hooks()
  assert.equal(relay.send('added'), 202)
  assert.equal(relay.send('added', { member: { ...member, id: 72 } }), 202)
  const events = relay.read()
  assert.deepEqual(events.map(event => String(event.resourceId)), ['71', '72'])
  assert.equal(decide(events).pending.length, 2)
})

for (const first of ['ensemble', 'relais', 'inventaire', 'chronologie']) {
  test('GitHub · un seul ajout par les trois sources, premier relevé ' + first, async () => {
    const poll = survey()
    await poll()
    const relay = hooks()
    assert.equal(relay.send('added'), 202)
    const hooksAdded = relay.read()
    const events = [activity()]
    const collaborators = [collaborator]
    const before = await poll({
      events: first === 'chronologie' || first === 'ensemble' ? events : [],
      collaborators: first === 'inventaire' || first === 'ensemble' ? collaborators : [],
    })
    const webhookFirst = first === 'ensemble' || first === 'relais'
    const initial = decide([...(webhookFirst ? hooksAdded : []), ...before.events])
    assert.equal(initial.pending.length, 1)
    const after = await poll({ events, collaborators })
    const journal = decide([...(webhookFirst ? [] : hooksAdded), ...after.events], JSON.parse(JSON.stringify(initial)))
    assert.equal(journal.decisions.length, 1)
    assert.equal(journal.pending.length, 1)
    assert.match(journal.pending[0].title, /elliot-71/)
  })
}

test('GitHub · le relais refuse les membres d’un dépôt homonyme ou d’une autre instance', () => {
  const relay = hooks()
  for (const patch of [{ id: 24 }, { full_name: 'autre/app' }, { html_url: 'https://github.example.org/demo/app' }]) {
    assert.equal(relay.send('added', { repository: { ...repository, ...patch } }), 403)
  }
  assert.deepEqual(relay.read(), [])
})

test('GitHub · un projet réattribué bloque la lecture de ses membres et de son activité', async () => {
  const poll = survey()
  await poll()
  const result = await poll({ repo: { ...repository, id: 24 }, events: [activity()], collaborators: [collaborator] })
  assert.deepEqual(result.calls.map(([path]) => path), ['repos/demo/app'])
  assert.deepEqual(result.events, [])
})

test('GitHub · ignorer un ajout provenant de la chronologie d’un dépôt différent', async () => {
  const poll = survey()
  await poll()
  const row = { ...activity(), repo: { id: 24, name: github.repo } }
  const { events } = await poll({ events: [row] })
  assert.deepEqual(events, [])
})

test('GitLab · un ajout au groupe seul ne prouve aucune appartenance au projet du même numéro', () => {
  const relay = hooks(gitlab)
  assert.equal(relay.send('added'), 403)
  assert.deepEqual(relay.read(), [])
})

test('GitHub · une hausse de droits le lendemain ne se confond pas avec la précédente', async () => {
  const poll = survey()
  const read = { ...member, role_name: 'read', permissions: { pull: true } }
  const initial = await poll({ collaborators: [read] })
  const relay = hooks()
  assert.equal(relay.send('edited', { changes: { permission: { from: 'read', to: 'write' } } }), 202)
  const before = decide(relay.read())
  assert.deepEqual(before.pending.map(row => row.status), ['write'])
  const admin = { ...member, role_name: 'admin', permissions: { pull: true, push: true, admin: true } }
  const next = await collectRepositoryEvents({
    ...github, expectedProjectId: github.projectId, families: rule.families, comparisonRule: rule,
    state: initial.state, now: now + 86_400_000,
    request: async path => {
      const endpoint = path.split('?')[0]
      if (endpoint === 'repos/demo/app') return { status: 200, data: repository }
      if (endpoint === 'repos/demo/app/events') return { status: 200, data: [] }
      if (endpoint === 'repos/demo/app/collaborators') return { status: 200, data: [admin] }
      throw new Error('Ressource inattendue · ' + endpoint)
    },
  })
  const journal = repositoryBatch(JSON.parse(JSON.stringify(before)), next, rule, at(86_400), at(0))
  assert.deepEqual(journal.pending.map(row => row.status), ['write', 'admin'])
  assert.equal(journal.pending[1].actor || '', '')
})

test('GitHub · un ajout du journal reçu après le retrait ne crée pas une nouvelle adhésion', async () => {
  const poll = survey()
  await poll()
  const relay = hooks()
  assert.equal(relay.send('added'), 202)
  assert.equal(relay.send('removed'), 202)
  const delayed = await poll({ events: [activity()] })
  assert.equal(delayed.events.length, 1)
  const expected = relay.read()
  const journal = decide([...expected, ...delayed.events])
  assert.deepEqual(journal.pending.map(row => row.action), expected.map(event => event.action))
})

test('GitHub · deux ajouts séparés par un retrait sont chacun rapprochés une seule fois', async () => {
  const poll = survey()
  await poll()
  const relay = hooks()
  for (const action of ['added', 'removed', 'added']) assert.equal(relay.send(action), 202)
  const expected = relay.read()
  // Le journal présente les ajouts du plus récent au plus ancien et omet le retrait.
  const second = { ...activity(81), created_at: at(3) }
  const delayed = await poll({ events: [second, activity()], collaborators: [collaborator] })
  const journal = decide([...expected, ...delayed.events])
  assert.deepEqual(journal.pending.map(row => row.action), expected.map(event => event.action))
})

for (const hookFirst of [true, false]) {
  const channel = hookFirst ? 'relais' : 'inventaire'
  test('GitHub · l’auteur et le rôle du même ajout satisfont ensemble les deux filtres, premier canal ' + channel, async () => {
    const poll = survey()
    await poll()
    const relay = hooks()
    assert.equal(relay.send('added'), 202)
    const snapshot = await poll({ collaborators: [collaborator] })
    const [first, second] = hookFirst ? [relay.read(), snapshot.events] : [snapshot.events, relay.read()]
    const selection = repositoryRule({ ...rule, actors: [sender.login], statuses: ['write'] })
    const initial = decide(first, undefined, selection)
    assert.equal(initial.pending.length, 0)
    const journal = decide(second, JSON.parse(JSON.stringify(initial)), selection)
    assert.equal(journal.decisions.length, 1)
    assert.equal(journal.pending.length, 1)
    assert.equal(journal.pending[0].actor, sender.login)
    assert.equal(journal.pending[0].status, 'write')
  })
}

test('GitHub · ne pas attribuer une modification du rôle à l’auteur d’une autre modification', async () => {
  const poll = survey()
  await poll({ collaborators: [collaborator] })
  const relay = hooks()
  assert.equal(relay.send('edited', { changes: { permission: { to: 'read' } } }), 202)
  const next = await poll({ collaborators: [{ ...member, role_name: 'admin' }] })
  const journal = decide([...relay.read(), ...next.events])
  assert.deepEqual(journal.pending.map(row => [row.status, row.actor]), [['read', sender.login], ['admin', '']])
})

test('GitHub · un courriel placé dans le champ de connexion ne passe pas dans le journal', () => {
  const relay = hooks()
  assert.equal(relay.send('added', { sender: { login: 'contact@example.org' } }), 422)
  assert.deepEqual(relay.read(), [])
})

test('GitHub · un filtre excluant l’auteur interrompt tout complément fourni par le journal', async () => {
  const relay = hooks()
  assert.equal(relay.send('added'), 202)
  const poll = survey()
  await poll()
  const snapshot = await poll({ collaborators: [collaborator] })
  const selection = repositoryRule({ ...rule, excludeActors: [sender.login] })
  const journal = decide([...snapshot.events, ...relay.read()], undefined, selection)
  assert.deepEqual(journal.pending, [])
  assert.equal(journal.decisions.length, 1)
  assert.equal(journal.decisions[0].matched, false)
})
