import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { collectRepositoryHooks, createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { repositoryBatch, repositoryRule, simulateRepositoryEvent } from '../lib/repository-rules.js'

const now = Date.parse('2026-03-01T10:00:00Z')
const at = offset => new Date(now + offset).toISOString()
const repo = 'demo/app'
const families = { issue: 'issues', pull: 'reviews', comment: 'comments' }

// Même révision dans une liste REST et une notification de la forge.
// La liste nomme le créateur. Le relais identifie la personne qui agit.
async function revision(provider, kind, action, { author = 'alice', actor = 'bob', native, anonymous = false } = {}) {
  const gl = provider === 'gitlab'
  const host = gl ? 'gitlab.example.org' : 'github.com'
  const target = { provider, host, repo, projectId: '23' }
  const project = gl ? { id: 23, path_with_namespace: repo, web_url: 'https://' + host + '/' + repo }
    : { id: 23, full_name: repo, html_url: 'https://github.com/' + repo }
  const account = name => gl ? { username: name, bot: name === 'machine' }
    : { login: name, type: name === 'machine' ? 'Bot' : 'User' }
  const creator = gl ? { author: account(author) } : { user: account(author) }
  const created = at(action === 'created' ? 0 : -600000)
  const base = {
    id: 8, title: 'Demande témoin', created_at: created, updated_at: at(-500000),
    ...(gl ? { iid: 42, confidential: false, state: 'opened' } : { number: 42, state: 'open' }),
  }
  const current = {
    ...base, updated_at: at(0),
    ...(action === 'edited' ? { title: 'Demande modifiée' } : {}),
    ...(action === 'closed' ? { state: 'closed', closed_at: at(0) } : {}),
    ...(action === 'merged' ? { state: gl ? 'merged' : 'closed', merged_at: at(0) } : {}),
    ...(native ? { [native]: account(actor) } : {}),
  }
  const note = {
    id: 12, created_at: created, updated_at: at(0), body: 'Réponse modifiée',
    ...(gl ? { project_id: 23, noteable_type: 'Issue', noteable_id: 8, noteable_iid: 42 }
      : { issue_url: 'https://api.github.com/repos/demo/app/issues/42' }),
  }
  const family = families[kind]
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const resource = kind !== 'pull' ? 'issues' : gl ? 'merge_requests' : 'pulls'
  const read = state => collectRepositoryEvents({
    ...target, families: [family], state, now: state ? now : now - 60000,
    request: async path => {
      if (path === root) return { status: 200, data: project }
      const key = path.slice(root.length + 1).split('?')[0]
      let data = []
      if (key === resource && (state || action !== 'created')) data = [{ ...creator, ...(state ? current : base) }]
      if (kind === 'comment' && key === (gl ? 'issues/42/notes' : 'issues/comments')) {
        data = [{ ...creator, ...note, ...(state ? {} : { updated_at: base.updated_at, body: 'Réponse' }) }]
      }
      if (key === 'merge_requests/42/approvals') data = { iid: 42, approved_by: [] }
      return { status: 200, data }
    },
  })
  const baseline = await read()
  assert.deepEqual(baseline.events, [])
  const snapshot = await read(baseline.state)
  assert.equal(snapshot.events.length, 1)
  const [rest] = snapshot.events

  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-acteur-'), 'events.json')
  const relay = createRepositoryHookRelay({ ...target, secret, token, file, now: () => now })
  const githubKind = { issue: 'issues', pull: 'pull_request', comment: 'issue_comment' }[kind]
  const gitlabKind = { issue: 'issue', pull: 'merge_request', comment: 'note' }[kind]
  const data = gl ? {
    object_kind: gitlabKind, project, user: account(actor),
    object_attributes: {
      ...(kind === 'comment' ? { ...note, note: note.body } : current),
      action: { created: 'open', edited: 'update', closed: 'close', merged: 'merge' }[action],
    },
    ...(kind === 'comment' ? { issue: current } : {}),
  } : {
    repository: project, sender: account(actor),
    action: { created: 'opened', edited: 'edited', closed: 'closed', merged: 'closed' }[action],
    [kind === 'pull' ? 'pull_request' : 'issue']: { ...creator, ...current, merged: action === 'merged' },
    ...(kind === 'comment' ? { comment: { ...creator, ...note } } : {}),
  }
  if (anonymous) {
    delete data.sender
    delete data.user
    delete (gl ? data.object_attributes : data.issue).closed_by
  }
  const body = Buffer.from(JSON.stringify(data))
  const headers = gl ? { 'idempotency-key': 'envoi-1', 'x-gitlab-token': secret } : {
    'x-github-delivery': 'envoi-1', 'x-github-event': githubKind,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
  }
  assert.equal(relay.post(headers, body).status, 202)
  const feed = await collectRepositoryHooks({
    ...target, token, endpoint: 'https://relais.example.org',
    fetchImpl: async (url, init) => {
      const result = relay.get(new URL(url).searchParams, init.headers.authorization)
      return Response.json(result.data, { status: result.status })
    },
  })
  assert.equal(feed.events.length, 1)
  const [hook] = feed.events
  assert.equal(hook.actor, anonymous ? '' : actor)
  assert.equal(hook.correlationKey, rest.correlationKey)
  return { family, rest, hook }
}

function check({ family, rest, hook }, filters, expected) {
  const rule = repositoryRule({ families: [family], delivery: 'notify', ...filters })
  const batch = (events, previous = {}) => repositoryBatch(structuredClone(previous),
    { events, coverage: {} }, rule, at(1000), at(-60000))
  assert.equal(simulateRepositoryEvent(rule, hook).matched, expected)
  for (const journal of [batch([hook], batch([rest])), batch([rest], batch([hook])), batch([hook, rest])]) {
    assert.equal(journal.duplicates, 1)
    assert.equal(journal.decisions.length, 1)
    assert.equal(journal.decisions[0].matched, expected)
    assert.deepEqual(journal.pending.map(row => row.actor), expected ? [hook.actor] : [])
  }
}

function unknownActor(pair) {
  const { family, rest } = pair
  assert.equal(rest.actor, '')
  const plain = repositoryRule({ families: [family], delivery: 'notify' })
  assert.equal(repositoryBatch({}, { events: [rest], coverage: {} }, plain, at(1000)).pending.length, 1)
  for (const filter of [{ actors: ['alice'] }, { excludeActors: ['bob'] }, { bots: false }]) {
    const rule = repositoryRule({ families: [family], delivery: 'notify', ...filter })
    assert.equal(simulateRepositoryEvent(rule, rest).matched, false)
    assert.deepEqual(repositoryBatch({}, { events: [rest], coverage: {} }, rule, at(1000)).pending, [])
  }
  check(pair, { actors: ['bob'] }, true)
  check(pair, { actors: ['alice'] }, false)
  if (rest.action === 'updated' && pair.hook.action === 'edited') {
    for (const action of ['edited', 'updated']) {
      check(pair, { actions: [action], actors: ['bob'] }, true)
      check(pair, { actions: [action], excludeActors: ['bob'] }, false)
    }
  }
  check(pair, { excludeActors: ['bob'] }, false)
  check(pair, { excludeActors: ['alice'] }, true)
}

for (const provider of ['github', 'gitlab']) {
  const label = provider === 'github' ? 'GitHub' : 'GitLab'
  for (const [action, detail] of [['closed', 'fermeture'], ['edited', 'modification']]) {
    test(label + ' · ' + detail + ' de ticket ou de contribution par un tiers identifié par le relais', async () => {
      for (const kind of ['issue', 'pull']) unknownActor(await revision(provider, kind, action))
    })
  }

  test(label + ' · le rédacteur du commentaire peut différer de la personne qui le modifie', async () => {
    unknownActor(await revision(provider, 'comment', 'edited'))
  })

  test(label + ' · un robot modifie une contribution humaine, avec ou sans autorisation explicite', async () => {
    const pair = await revision(provider, 'pull', 'edited', { actor: 'machine' })
    check(pair, { bots: false }, false)
    check(pair, { bots: false, trustedBots: ['machine'] }, true)
    check(pair, { bots: false, trustedBots: ['machine'], excludeActors: ['machine'] }, false)
  })

  test(label + ' · un humain qui modifie un texte de robot reste identifié comme humain', async () => {
    for (const kind of ['issue', 'pull', 'comment']) {
      const pair = await revision(provider, kind, 'edited', { author: 'machine' })
      assert.equal(pair.hook.bot, false)
      check(pair, { bots: false }, true)
    }
  })

  test(label + ' · la personne indiquée par closed_by suffit pour identifier la fermeture du ticket', async () => {
    const pair = await revision(provider, 'issue', 'closed', { native: 'closed_by' })
    assert.equal(pair.rest.actor, 'bob')
    check(pair, { actors: ['bob'] }, true)
    check(pair, { excludeActors: ['bob'] }, false)

    // Dans le sens inverse, l’émetteur manque au relais et seul le sondage le précise.
    const { rest, hook } = await revision(provider, 'issue', 'closed', { native: 'closed_by', anonymous: true })
    const rule = repositoryRule({ families: ['issues'], delivery: 'notify', excludeActors: ['alice'] })
    const first = repositoryBatch({}, { events: [hook], coverage: {} }, rule, at(1000), at(-60000))
    assert.deepEqual(first.pending, [])
    const second = repositoryBatch(first, { events: [rest], coverage: {} }, rule, at(2000), at(-60000))
    assert.deepEqual(second.pending.map(row => row.actor), ['bob'])
    assert.equal(second.decisions.length, 1)
  })

  test(label + ' · la forge identifie le compte qui fusionne la contribution', async () => {
    for (const native of provider === 'gitlab' ? ['merge_user', 'merged_by'] : ['merged_by']) {
      const pair = await revision(provider, 'pull', 'merged', { native, actor: 'machine' })
      assert.equal(pair.rest.action, 'merged')
      assert.equal(pair.rest.actor, 'machine')
      assert.equal(pair.rest.bot, true)
      check(pair, { bots: false }, false)
      check(pair, { actors: ['machine'] }, true)
    }
  })

  test(label + ' · à la création le rédacteur du ticket est bien connu dès le sondage', async () => {
    const pair = await revision(provider, 'issue', 'created', { actor: 'alice' })
    assert.equal(pair.rest.actor, 'alice')
    check(pair, { actors: ['alice'] }, true)
    check(pair, { excludeActors: ['alice'] }, false)
  })
}
