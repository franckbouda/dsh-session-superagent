import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const now = '2026-03-01T10:00:00.000Z'
const github = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const gitlab = { ...github, provider: 'gitlab', host: 'gitlab.example.org' }
const repository = { id: 23, full_name: github.repo, html_url: 'https://github.com/demo/app' }
const project = { id: 23, path_with_namespace: gitlab.repo, web_url: 'https://gitlab.example.org/demo/app' }
const issue = { id: 30, number: 8, state: 'open', title: 'Une demande', updated_at: now }
const mr = { id: 42, iid: 10, state: 'opened', title: 'Une contribution', updated_at: now }
const batch = (events, rule = {}, previous = {}) => repositoryBatch(previous, { events, coverage: {} },
  repositoryRule({ delivery: 'notify', ...rule }), now)
const resume = value => JSON.parse(JSON.stringify(value))

function relay(target) {
  const token = randomUUID()
  const secret = randomUUID()
  const file = join(tempDir('superagent-transitions-'), 'events.json')
  const server = createRepositoryHookRelay({ ...target, token, secret, file, now: () => Date.parse(now) })
  return {
    file,
    send(kind, payload, delivery = randomUUID()) {
      const gh = target.provider === 'github'
      const raw = Buffer.from(JSON.stringify(gh ? { repository, ...payload } : { project, object_kind: kind, ...payload }))
      return server.post(gh ? {
        'x-github-delivery': delivery, 'x-github-event': kind,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
      } : { 'x-gitlab-token': secret, 'x-gitlab-event-uuid': delivery }, raw).status
    },
    read() {
      const result = server.get(new URLSearchParams({ ...target, after: 0 }), 'Bearer ' + token)
      assert.equal(result.status, 200)
      return result.data.events
    },
  }
}

function collector(target, families, pages) {
  const base = target === github ? 'repos/demo/app' : 'projects/demo%2Fapp'
  return state => collectRepositoryEvents({ ...target, state, families, now: Date.parse(now), request: async path => {
    assert.ok(path.startsWith(base))
    const key = path.slice(base.length).split('?')[0]
    const source = key ? pages[key] ?? [] : target === github ? repository : project
    return { status: 200, data: typeof source === 'function' ? source() : source }
  } })
}

test('Une suppression explicite survit à la même date native, à la relivraison et au rapprochement avec le sondage', async () => {
  const h = relay(github)
  assert.equal(h.send('issues', { action: 'opened', issue }), 202)
  assert.equal(h.send('issues', { action: 'deleted', issue }, 'suppression'), 202)
  assert.equal(h.send('issues', { action: 'deleted', issue }, 'suppression'), 200)
  const [opened, deleted] = h.read()
  const pages = {}
  const poll = collector(github, ['issues'], pages)
  const first = await poll()
  pages['/issues'] = [issue]
  const api = (await poll(first.state)).events
  assert.equal(api.length, 1)
  assert.equal(api[0].correlationKey, opened.correlationKey)
  assert.notEqual(opened.correlationKey, deleted.correlationKey)
  // L’empreinte des versions ordinaires doit rester lisible après la mise à jour.
  const legacy = createHash('sha256').update(JSON.stringify([
    'github', 'github.com', '23', 'issue', '30', now, 'open', '', issue.title, '', [], [], '', false,
  ])).digest('hex').slice(0, 32)
  assert.equal(opened.correlationKey, legacy)
  for (const [left, right] of [[api, h.read()], [h.read(), api]]) {
    const rule = { actions: ['deleted'] }
    const result = batch(right, rule, resume(batch(left, rule)))
    assert.deepEqual(result.pending.map(e => e.action), ['deleted'])
    assert.equal(result.duplicates, 1)
  }
})

test('Deux versions identiques à la publication et à la suppression produisent deux décisions', () => {
  const h = relay(github)
  const release = { id: 3, tag_name: 'v1', name: 'Version 1', created_at: now }
  for (const action of ['published', 'deleted']) assert.equal(h.send('release', { action, release }), 202)
  const journal = batch(h.read())
  assert.deepEqual(journal.pending.map(e => e.action), ['published', 'deleted'])
  assert.deepEqual(batch(h.read(), {}, resume(journal)).pending, journal.pending)
})

test('GitLab conserve les approbations simultanées par personne, les retraits et une nouvelle approbation', () => {
  const h = relay(gitlab)
  for (const [action, username] of [['approved', 'alice'], ['approved', 'bob'], ['unapproved', 'alice'], ['approved', 'alice']]) {
    assert.equal(h.send('merge_request', { user: { username }, object_attributes: { ...mr, action } }), 202)
  }
  assert.deepEqual(batch(h.read()).pending.map(e => [e.action, e.actor]), [
    ['approved', 'alice'], ['approved', 'bob'], ['unapproved', 'alice'], ['approved', 'alice'],
  ])
})

test('Un statut de commit GitHub en erreur rejoint les échecs sans assimiler un état inconnu à un échec', () => {
  const h = relay(github)
  for (const [id, state] of ['error', 'failure', 'success', 'nouveau'].entries()) {
    assert.equal(h.send('status', { id: id + 1, state, context: 'Tests', sha: 'a'.repeat(40) }), 202)
  }
  const events = h.read()
  assert.deepEqual(events.map(e => [e.rawStatus, e.status]), [
    ['error', 'failed'], ['failure', 'failed'], ['success', 'success'], ['nouveau', 'unknown'],
  ])
  assert.equal(batch(events, { statuses: ['failed'] }).pending.length, 2)
  assert.equal(batch(events, { preset: 'ci-incidents' }).pending.length, 0)
})

test('Le relais GitLab ignore les notes privées après contrôle du projet, avant toute écriture', () => {
  const h = relay(gitlab)
  for (const noteable_type of ['Commit', 'Issue', 'MergeRequest', 'Snippet']) {
    const row = { id: 43, noteable_type, action: 'create', note: '@interne texte masqué' }
    for (const flag of ['internal', 'confidential', 'system']) {
      assert.equal(h.send('note', { object_attributes: { ...row, [flag]: true } }), 200)
      assert.equal(h.send('note', { object_attributes: row, [flag]: true }), 200)
    }
    for (const key of ['issue', 'merge_request', 'snippet']) {
      assert.equal(h.send('note', { object_attributes: row, [key]: { confidential: true } }), 200)
    }
    assert.equal(h.send('note', { object_attributes: row, confidential: true, project: { ...project, id: 24 } }), 403)
  }
  assert.equal(existsSync(h.file), false)
  assert.deepEqual(h.read(), [])
  const note = { id: 43, noteable_type: 'Commit', action: 'create', note: '@public réponse' }
  assert.equal(h.send('note', { object_attributes: note }), 202)
  assert.deepEqual(h.read().map(e => e.mentions), [['public']])
})

test('Les notes internes de ticket et MR GitLab restent absentes des résultats et du curseur', async () => {
  const pages = {}
  const poll = collector(gitlab, ['comments'], pages)
  const initial = await poll()
  pages['/issues'] = [{ id: 5, iid: 5 }]
  pages['/merge_requests'] = [mr]
  for (const key of ['/issues/5/notes', '/merge_requests/10/notes']) {
    pages[key] = [
      { id: 1, internal: true, body: '@secret' }, { id: 2, confidential: true, body: '@secret' },
      { id: 3, system: true, body: '@secret' }, { id: 4, body: '@public', internal: false },
    ]
  }
  const result = await poll(initial.state)
  assert.deepEqual(result.events.map(e => [e.channel, e.mentions]).sort(), [
    ['issueNote', ['public']], ['pullNote', ['public']],
  ])
  assert.doesNotMatch(JSON.stringify(result), /secret/)
  for (const name of ['issueNote', 'pullNote']) assert.equal(result.state.streams[name].size, 1)
})

test('Une note en attente après une erreur de transport est écartée si le ticket devient confidentiel', async () => {
  const pages = {}
  const poll = collector(gitlab, ['comments'], pages)
  const initial = await poll()
  pages['/issues'] = [{ id: 5, iid: 5 }]
  pages['/issues/5/notes'] = () => { throw new Error('Détail confidentiel') }
  const outage = await poll(initial.state)
  assert.equal(outage.coverage.comments.status, 'partial')
  assert.equal(outage.state.queues.issueNote.length, 1)
  assert.doesNotMatch(JSON.stringify(outage), /Détail confidentiel/)
  pages['/issues'][0].confidential = true
  pages['/issues/5/notes'] = [{ id: 6, body: '@secret' }]
  const after = await poll(resume(outage.state))
  assert.deepEqual(after.events, [])
  assert.deepEqual(after.state.queues.issueNote, [])
})

test('La première lecture d’une ancienne MR ne rejoue pas un conflit, ses transitions suivantes sont visibles', async () => {
  const pages = { '/merge_requests': [{ ...mr, has_conflicts: true }], '/merge_requests/10/approvals': { approved_by: [] } }
  const poll = collector(gitlab, ['reviews'], pages)
  const old = resume((await poll()).state)
  const entry = Object.values(old.streams.pull.seen)[0]
  delete entry.hasConflicts
  const migrated = await poll(old)
  assert.deepEqual(migrated.events, [])
  assert.equal(Object.values(migrated.state.streams.pull.seen)[0].revision, entry.revision)
  assert.equal(Object.values(migrated.state.streams.pull.seen)[0].hasConflicts, true)
  assert.equal(entry.hasConflicts, undefined)
  const revisions = []
  let state = migrated.state
  for (const has_conflicts of [false, true, undefined, true, false]) {
    pages['/merge_requests'][0].has_conflicts = has_conflicts
    const result = await poll(resume(state))
    revisions.push(...result.events)
    state = result.state
  }
  assert.deepEqual(revisions.map(e => [e.action, e.hasConflicts]), [['resolved', false], ['conflict', true], ['resolved', false]])
  assert.equal(batch(revisions).pending.length, 3)
  assert.equal(batch(revisions, { actions: ['conflict'] }).pending.length, 1)
})

test('Un conflit puis sa résolution restent uniques entre le relais et le sondage dans chaque ordre de lecture', async () => {
  const pages = { '/merge_requests': [{ ...mr, has_conflicts: false }], '/merge_requests/10/approvals': { approved_by: [] } }
  const poll = collector(gitlab, ['reviews'], pages)
  let state = (await poll()).state
  const h = relay(gitlab)
  const rest = []
  for (const current of [true, false, true]) {
    pages['/merge_requests'][0].has_conflicts = current
    const result = await poll(state)
    state = result.state
    rest.push(...result.events)
    assert.equal(h.send('merge_request', {
      object_attributes: { ...mr, has_conflicts: current, action: 'update' },
      changes: { has_conflicts: { previous: !current, current } },
    }), 202)
  }
  for (const [first, second] of [[rest, h.read()], [h.read(), rest]]) {
    const journal = batch(second, {}, resume(batch(first)))
    assert.deepEqual(journal.pending.map(e => e.action), ['conflict', 'resolved', 'conflict'])
    assert.equal(journal.duplicates, 3)
  }
  const partial = relay(gitlab)
  assert.equal(partial.send('merge_request', { object_attributes: { ...mr, action: 'update' } }), 202)
  for (const [first, second] of [[rest.slice(0, 1), partial.read()], [partial.read(), rest.slice(0, 1)]]) {
    const journal = batch(second, {}, resume(batch(first)))
    assert.equal(journal.pending.length, 1)
    assert.equal(journal.duplicates, 1)
  }
})

test('Un étiquetage GitHub retenu est livré une fois même si la liste a déjà vu la modification', async () => {
  const pages = { '/issues': [issue] }
  const poll = collector(github, ['issues'], pages)
  const before = await poll()
  const row = { ...issue, labels: [{ name: 'important' }] }
  pages['/issues'] = [row]
  const api = (await poll(before.state)).events
  assert.deepEqual(api.map(e => e.action), ['updated'])
  const h = relay(github)
  assert.equal(h.send('issues', { action: 'labeled', issue: row, sender: { login: 'lea' } }), 202)
  const hook = h.read()
  assert.equal(api[0].correlationKey, hook[0].correlationKey)
  const rule = { delivery: 'inbox', actions: ['labeled'] }
  for (const [first, second] of [[api, hook], [hook, api]]) {
    const done = batch(second, rule, resume(batch(first, rule)))
    assert.deepEqual(done.pending.map(e => [e.action, e.actor]), [['labeled', 'lea']])
    assert.equal(done.decisions.length, 1)
    assert.equal(batch([...first, ...second], rule, resume(done)).pending.length, 1)
    for (const denied of [{ excludeActors: ['lea'] }, { excludeLabels: ['important'] }, { actors: ['paul'] }]) {
      assert.equal(batch([...first, ...second], { ...rule, ...denied }).pending.length, 0)
    }
  }
  assert.equal(batch(hook, { ...rule, labels: ['important'] }, resume(batch(api, rule))).pending.length, 0)
  assert.equal(batch([...api, ...hook], { delivery: 'inbox' }).pending.length, 1)
})

test('Un conflit GitLab précisé par le relevé reste soumis à la règle et au compte du relais', async () => {
  const pages = { '/merge_requests': [{ ...mr, has_conflicts: false }], '/merge_requests/10/approvals': { approved_by: [] } }
  const poll = collector(gitlab, ['reviews'], pages)
  const before = await poll()
  pages['/merge_requests'][0].has_conflicts = true
  const api = (await poll(before.state)).events
  assert.deepEqual(api.map(e => e.action), ['conflict'])
  for (const bot of [false, true]) {
    const h = relay(gitlab)
    assert.equal(h.send('merge_request', { user: { username: 'lea', bot }, object_attributes: { ...mr, action: 'update' } }), 202)
    const hook = h.read()
    assert.equal(hook[0].action, 'edited')
    for (const [first, second] of [[api, hook], [hook, api]]) {
      for (const [filters, amount] of [[{}, 1], [{ bots: false }, bot ? 0 : 1],
        [{ excludeActors: ['lea'] }, 0], [{ actors: ['lea'] }, 1], [{ actors: ['paul'] }, 0]]) {
        const rule = { delivery: 'inbox', actions: ['conflict'], ...filters }
        const done = batch(second, rule, resume(batch(first, rule)))
        assert.deepEqual(done.pending.map(e => e.action), amount ? ['conflict'] : [], JSON.stringify([first[0].source, filters, bot]))
        if (amount && filters.actors) assert.equal(done.pending[0].actor, 'lea')
        assert.equal(batch([...first, ...second], rule, resume(done)).pending.length, amount)
      }
    }
  }
})
