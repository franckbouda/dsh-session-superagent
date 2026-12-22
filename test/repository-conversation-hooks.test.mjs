import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const now = '2026-03-01T10:00:00.000Z'
const github = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const gitlab = { ...github, provider: 'gitlab', host: 'gitlab.example.org' }
const repository = { id: 23, full_name: github.repo, html_url: 'https://github.com/demo/app' }
const project = { id: 23, path_with_namespace: gitlab.repo, web_url: 'https://gitlab.example.org/demo/app' }
const conversation = repositoryRule({ families: ['comments'], delivery: 'inbox' })
const batch = (events, previous = {}) => repositoryBatch(previous, { events, coverage: {} }, conversation, now)

function relay(target) {
  const gh = target === github
  const token = randomUUID()
  const key = randomBytes(32)
  const secret = (gh ? '' : 'whsec_') + key.toString('base64')
  const file = join(tempDir('superagent-conversations-'), 'events.json')
  const server = createRepositoryHookRelay({ ...target, token, secret, file, now: () => Date.parse(now) })
  return {
    file,
    send(kind, fields, id = randomUUID(), headers = {}) {
      const body = Buffer.from(JSON.stringify(gh ? { repository, ...fields } : { project, object_kind: kind, ...fields }))
      const at = String(Date.parse(now) / 1000)
      const signed = gh ? {
        'x-github-event': kind, 'x-github-delivery': id,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      } : {
        'webhook-id': id, 'webhook-timestamp': at,
        'webhook-signature': 'v1,' + createHmac('sha256', key).update(id + '.' + at + '.').update(body).digest('base64'),
      }
      return server.post({ ...signed, ...headers }, body).status
    },
    read() {
      const result = server.get(new URLSearchParams({ ...target, after: 0 }), 'Bearer ' + token)
      assert.equal(result.status, 200)
      return result.data.events
    },
  }
}

const discussion = { id: 47, number: 12, title: 'Quel calendrier ?', body: 'contenu masqué', updated_at: now, state: 'open' }
const comment = { id: 47, discussion_id: 47, body: discussion.body, updated_at: now }
const link = repository.html_url + '/discussions/12'

test('GitHub garde le sujet et sa réponse avec les mêmes identifiants, dates et contenus', () => {
  const h = relay(github)
  assert.equal(h.send('discussion', { action: 'created', discussion }), 202)
  assert.equal(h.send('discussion_comment', { action: 'created', discussion, comment }), 202)
  const events = h.read()
  assert.deepEqual(events.map(e => [e.family, e.type, e.resourceId, e.number, e.url]), [
    ['comments', 'discussion', '47', 12, link], ['comments', 'comment', '47', 12, link + '#discussioncomment-47'],
  ])
  assert.equal(events[0].title, discussion.title)
  assert.equal(events[1].channel, 'discussionNote')
  assert.match(events[1].title, /discussion/i)
  assert.notEqual(events[0].correlationKey, events[1].correlationKey)
  assert.deepEqual(batch(events).pending.map(row => row.type), ['discussion', 'comment'])
  assert.doesNotMatch(readFileSync(h.file, 'utf8'), /contenu masqué/)
})

test('GitHub garde les suppressions explicites du sujet et de la réponse sans répéter une suppression sans corps', () => {
  const h = relay(github)
  assert.equal(h.send('discussion_comment', { action: 'created', discussion, comment }), 202)
  assert.equal(h.send('discussion_comment', { action: 'deleted', discussion, comment }), 202)
  assert.equal(h.send('discussion_comment', { action: 'deleted', discussion, comment: { ...comment, body: undefined } }), 202)
  assert.equal(h.send('discussion', { action: 'deleted', discussion: { ...discussion, body: null } }), 202)
  const journal = batch(h.read())
  assert.deepEqual(journal.pending.map(e => [e.type, e.action]), [
    ['comment', 'created'], ['comment', 'deleted'], ['discussion', 'deleted'],
  ])
  assert.equal(journal.duplicates, 1)
})

test('GitHub accepte un fil de revue identifié par node_id et sa nouvelle résolution après réouverture', () => {
  const h = relay(github)
  const thread = { node_id: 'PRRT_kwDO-8', comments: [{ id: 431, body: 'texte privé @test' }] }
  const push = (action, id) => h.send('pull_request_review_thread', { action, thread, pull_request: { number: 8 }, updated_at: now }, id)
  assert.equal(push('resolved', 'r1'), 202)
  assert.equal(push('resolved', 'r1'), 200)
  assert.equal(push('unresolved', 'r2'), 202)
  assert.equal(push('resolved', 'r3'), 202)
  const events = h.read()
  assert.deepEqual(events.map(e => e.resolved), [true, false, true])
  for (const event of events) {
    assert.equal(event.resourceId, thread.node_id)
    assert.equal(event.number, 8)
    assert.equal(event.url, repository.html_url + '/pull/8#discussion_r431')
  }
  assert.deepEqual(batch(events).pending.map(e => e.action), ['resolved', 'reopened', 'resolved'])
  assert.doesNotMatch(readFileSync(h.file, 'utf8'), /texte privé|@test/)
})

test('GitHub refuse un rattachement ambigu et ne reprend pas un lien étranger au dépôt', () => {
  const h = relay(github)
  for (const fields of [
    { discussion, comment: { ...comment, discussion_id: 100 } },
    { discussion: { ...discussion, number: '../14' }, comment },
    { discussion },
  ]) assert.equal(h.send('discussion_comment', { action: 'created', ...fields }), 422)
  assert.equal(h.send('pull_request_review_thread', { thread: {}, action: 'resolved', pull_request: { number: 7 } }), 422)
  assert.equal(existsSync(h.file), false)
  const url = 'https://github.com/tiers/autre/discussions/12'
  assert.equal(h.send('discussion_comment', { action: 'edited', discussion: { ...discussion, html_url: url },
    comment: { ...comment, html_url: url + '#discussioncomment-47' } }), 202)
  assert.equal(h.read()[0].url, link + '#discussioncomment-47')
})

const note = { id: 56, noteable_type: 'Issue', project_id: 23, noteable_id: 500, system: false, internal: false,
  note: 'réponse modifiée', action: 'update', updated_at: now, url: project.web_url + '/-/issues/17#note_56' }
const issue = { id: 500, iid: 17, state: 'opened', web_url: project.web_url + '/-/issues/17' }

test('GitLab repère les éditions signées de notes de ticket, de MR, de commit et d’extrait', () => {
  const h = relay(gitlab)
  const sha = 'a'.repeat(40)
  const cases = [
    ['Issue', { issue }, 'issueNote', 'issues/17'], ['MergeRequest', { merge_request: { id: 500, iid: 18 } }, 'pullNote', 'merge_requests/18'],
    ['Commit', { commit: { id: sha } }, 'commitNote', 'commit/' + sha], ['Snippet', { snippet: { id: 500 } }, 'snippetNote', 'snippets/500'],
  ]
  for (const [type, subject, , path] of cases) {
    const row = { ...note, noteable_type: type, url: project.web_url + '/-/' + path + '#note_56' }
    if (type === 'Commit') Object.assign(row, { noteable_id: null, commit_id: sha })
    assert.equal(h.send('note', { ...subject, object_attributes: row, event_type: 'note' }), 202)
  }
  const events = h.read()
  assert.deepEqual(events.map(e => [e.channel, e.action, e.url]), cases.map(([, , channel, path]) =>
    [channel, 'edited', project.web_url + '/-/' + path + '#note_56']))
  assert.deepEqual(events.slice(0, 2).map(e => e.number), [17, 18])
  assert.equal(events[2].sha, sha)
  assert.equal(batch(events).pending.length, 4)
})

test('GitLab ignore les notes confidentielles avant toute écriture, après avoir contrôlé la signature et la cible', () => {
  const h = relay(gitlab)
  const payload = { event_type: 'confidential_note', object_attributes: { ...note, note: 'secret @interne' }, issue }
  assert.equal(h.send('note', payload, 'a', { 'webhook-signature': 'invalide' }), 401)
  assert.equal(h.send('note', { ...payload, project: { ...project, id: 88 } }), 403)
  assert.equal(h.send('note', payload), 200)
  assert.equal(h.send('note', { issue, object_attributes: { ...note, internal: true } }), 200)
  assert.equal(h.send('note', { issue: { ...issue, confidential: true }, object_attributes: note }), 200)
  assert.equal(h.send('note', { issue, object_attributes: { ...note, project_id: 88 } }), 422)
  assert.equal(h.send('note', { issue, object_attributes: { ...note, noteable_id: 600 } }), 422)
  assert.equal(existsSync(h.file), false)
  assert.deepEqual(h.read(), [])
})

test('GitLab rapproche la même édition de ticket par Note Hook et sondage dans les deux sens', async () => {
  const h = relay(gitlab)
  const poll = (state, body, updated_at) => collectRepositoryEvents({
    ...gitlab, state, families: ['comments'], now: Date.parse(now),
    request: async path => {
      const route = path.split('?')[0]
      const base = 'projects/demo%2Fapp'
      const data = route === base ? project : route === base + '/issues' ? [{ ...issue, updated_at }]
        : route === base + '/issues/17/notes' ? [{ id: note.id, updated_at, body, system: false }] : []
      return { status: 200, data }
    },
  })
  const before = await poll({}, 'première réponse', '2026-03-01T09:00:00.000Z')
  assert.deepEqual(before.events, [])
  const rest = await poll(before.state, note.note, note.updated_at)
  assert.equal(h.send('note', { issue, object_attributes: note }), 202)
  const [hook] = h.read()
  assert.equal(rest.events.length, 1)
  assert.equal(rest.events[0].correlationKey, hook.correlationKey)
  for (const [first, second] of [[hook, rest.events[0]], [rest.events[0], hook]]) {
    const initial = batch([first])
    const journal = batch([second], JSON.parse(JSON.stringify(initial)))
    assert.equal(journal.duplicates, 1)
    assert.deepEqual(journal.pending.map(e => [e.action, e.url]), [['edited', note.url]])
  }
})

// Chaque transport peut arriver le premier, y compris avant un redémarrage.
function bothOrders(hook, rest, { quietBefore, ...filters } = {}) {
  const rule = repositoryRule({ families: ['comments'], delivery: 'inbox', ...filters })
  return [[hook, rest], [rest, hook]].map(pair => {
    let journal = { quietBefore }
    for (const event of pair) {
      journal = repositoryBatch(JSON.parse(JSON.stringify(journal)), { events: [event], coverage: {} }, rule, now)
    }
    return journal
  })
}

test('GitHub date la suppression après la reprise même si le commentaire a été édité la veille', async () => {
  const h = relay(github)
  const quietBefore = '2026-03-01T09:50:00.000Z'
  const previous = '2026-02-28T08:30:00.000Z'
  const row = { id: 47, body: 'Réponse', updated_at: previous, issue_url: 'https://api.github.com/repos/demo/app/issues/17' }
  const poll = (state, at, visible) => collectRepositoryEvents({
    ...github, state, families: ['comments'], now: Date.parse(at),
    request: async path => ({ status: 200, data: path === 'repos/demo/app' ? repository :
      visible && path.startsWith('repos/demo/app/issues/comments?') ? [row] : [] }),
  })
  const present = await poll({}, '2026-03-01T09:55:00.000Z', true)
  assert.deepEqual(present.events, [])
  const send = (action, extra = {}) => h.send('issue_comment', {
    action, issue: { number: 17 }, sender: { login: 'alice' }, comment: { ...row, ...extra },
  })
  assert.equal(send('deleted'), 202)
  const [hook] = h.read()
  assert.equal(hook.at, now)
  assert.equal(hook.commentAt, previous)
  const missing = await poll(present.state, '2026-03-01T10:01:00.000Z', false)
  assert.deepEqual(missing.events, [])
  const [absent] = (await poll(missing.state, '2026-03-01T10:02:00.000Z', false)).events
  assert.equal(absent.action, 'unavailable')
  // Un ancien relais a déjà copié updated_at dans le champ at de la suppression.
  for (const event of [hook, { ...hook, at: previous }]) {
    for (const journal of bothOrders(event, absent, { quietBefore, actions: ['deleted'] })) {
      assert.deepEqual(journal.pending.map(e => [e.action, e.at]), [['deleted', now]])
      assert.equal(journal.duplicates, 1)
    }
    for (const journal of bothOrders(event, absent, { quietBefore })) assert.equal(journal.pending.length, 1)
    for (const journal of bothOrders(event, absent, { quietBefore, excludeActors: ['alice'] })) {
      assert.deepEqual(journal.pending, [])
    }
  }
  // Une suppression reçue avant la reprise, une suppression datée explicitement
  // et une édition ancienne restent silencieuses même si on les récupère après.
  assert.equal(send('deleted', { deleted_at: previous }), 202)
  assert.equal(send('edited'), 202)
  const [, dated, edited] = h.read()
  assert.equal(dated.at, previous)
  assert.equal(edited.at, previous)
  for (const event of [{ ...hook, receivedAt: previous }, dated, edited]) {
    assert.deepEqual(batch([event], { quietBefore }).pending, [])
  }
})

test('GitLab rapproche une édition de note déjà résolue malgré un relais sans état du fil', async () => {
  const h = relay(gitlab)
  const merge_request = { id: 500, iid: 18, web_url: project.web_url + '/-/merge_requests/18' }
  const url = merge_request.web_url + '#note_56'
  const earlier = '2026-03-01T09:00:00.000Z'
  const poll = (state, body, updated_at, resolved) => collectRepositoryEvents({
    ...gitlab, state, families: ['comments'], now: Date.parse(now),
    request: async path => {
      const route = path.split('?')[0]
      const base = 'projects/demo%2Fapp'
      const data = route === base ? project : route === base + '/merge_requests' ? [{ ...merge_request, updated_at }]
        : route === base + '/merge_requests/18/notes' ? [{ id: note.id, body, updated_at, resolvable: true, resolved }] : []
      return { status: 200, data }
    },
  })
  const send = (extra = {}) => {
    const object_attributes = { ...note, noteable_type: 'MergeRequest', url, ...extra }
    assert.equal(h.send('note', { merge_request, object_attributes, user: { username: 'alice' } }), 202)
    return h.read().at(-1)
  }
  const before = await poll({}, 'Avant', earlier, true)
  assert.deepEqual(before.events, [])
  const [edit] = (await poll(before.state, note.note, now, true)).events
  assert.equal(edit.action, 'edited')
  const unknown = send()
  assert.doesNotMatch(readFileSync(h.file, 'utf8'), /réponse modifiée/)
  assert.ok(!JSON.stringify(edit).includes(note.note))
  for (const hook of [unknown, send({ resolved: true })]) {
    for (const journal of bothOrders(hook, edit)) {
      assert.deepEqual(journal.pending.map(row => [row.action, row.url]), [['edited', url]])
      assert.equal(journal.duplicates, 1)
      assert.deepEqual(journal.commentPairs, [])
    }
    for (const journal of bothOrders(hook, edit, { actors: ['alice'] })) {
      assert.deepEqual(journal.pending.map(row => row.actor), ['alice'])
    }
    for (const journal of bothOrders(hook, edit, { excludeActors: ['alice'] })) assert.deepEqual(journal.pending, [])
  }
  // Aucun rapprochement sur le seul numéro de note. Deux états explicites
  // contraires, une autre date ou un autre texte désignent des versions distinctes.
  for (const hook of [send({ resolved: false }), send({ note: 'Autre texte' }), send({ updated_at: earlier })]) {
    for (const journal of bothOrders(hook, edit)) assert.equal(journal.pending.length, 2)
  }
  const open = await poll({}, 'Avant', earlier, false)
  const [resolved] = (await poll(open.state, note.note, now, true)).events
  assert.equal(resolved.action, 'resolved')
  // L’autrice de l’édition ne devient pas la personne qui a résolu le fil.
  for (const journal of bothOrders(unknown, resolved, { actions: ['resolved'], actors: ['alice'] })) {
    assert.deepEqual(journal.pending, [])
  }
})

// Une revue et son texte peuvent évoluer indépendamment des dates de la PR.
const reviewPull = { id: 72, number: 8, state: 'open', title: 'Une proposition', head: { ref: 'feature/a' },
  draft: true, labels: [{ name: 'interne' }], assignees: [{ login: 'max' }] }
const reviewByAlice = { id: 99, state: 'COMMENTED', user: { login: 'alice' }, submitted_at: now }

function reviewPoll() {
  let state
  return async (review, parent = reviewPull) => {
    const result = await collectRepositoryEvents({ ...github, families: ['reviews'], state, now: Date.parse(now),
      request: async path => {
        const route = path.split('?')[0]
        if (route === 'repos/demo/app') return { status: 200, data: repository }
        if (route === 'repos/demo/app/pulls') return { status: 200, data: [parent] }
        assert.equal(route, 'repos/demo/app/pulls/8/reviews')
        return { status: 200, data: review ? [review] : [] }
      } })
    state = JSON.parse(JSON.stringify(result.state))
    return result.events.filter(e => e.type === 'review')
  }
}

function reviewAlerts(groups, filters = {}) {
  const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox', ...filters })
  let result = {}
  for (const events of groups) {
    result = JSON.parse(JSON.stringify(repositoryBatch(result, { events, coverage: {} }, rule, now)))
  }
  return result.pending
}

test('GitHub · les retours au même texte de revue restent distincts sans rejouer la dernière édition', async () => {
  const h = relay(github)
  const poll = reviewPoll()
  const api = [], codes = []
  await poll()
  const versions = ['Premier avis', 'Second avis', 'Premier avis', 'Second avis', 'Second avis']
  for (const [i, body] of versions.entries()) {
    const review = { ...reviewByAlice, body }
    api.push(...await poll(review))
    const payload = { action: i ? 'edited' : 'submitted', review: { ...review, state: 'commented' },
      pull_request: reviewPull, sender: review.user }
    codes.push(h.send('pull_request_review', payload, 'revue-' + i))
    assert.equal(h.send('pull_request_review', payload, 'revue-' + i), 200)
  }
  const hooks = h.read()
  assert.equal(api.length, 4)
  assert.equal(reviewAlerts([api]).length, 4)
  assert.deepEqual(codes, [202, 202, 202, 202, 200])
  for (const [first, second] of [[api, hooks], [hooks, api]]) {
    assert.equal(reviewAlerts([first]).length, 4)
    assert.equal(reviewAlerts([first, second, first]).length, 4)
    assert.equal(reviewAlerts(first.map((entry, i) => [entry, second[i]])).length, 4)
    assert.equal(reviewAlerts([first, second], { actions: ['edited'] }).length, 3)
    assert.equal(reviewAlerts([first, second], { actions: ['commented'] }).length, 4)
  }
  assert.doesNotMatch(JSON.stringify([api, hooks, readFileSync(h.file, 'utf8')]), /Premier avis|Second avis/)
})

test('GitHub · une revue suit les filtres de la PR sans répéter la revue quand seule la PR change', async () => {
  const h = relay(github)
  const poll = reviewPoll()
  await poll()
  const api = await poll(reviewByAlice)
  assert.equal(h.send('pull_request_review', { action: 'submitted', review: reviewByAlice,
    pull_request: reviewPull, sender: reviewByAlice.user }), 202)
  const hooks = h.read()
  for (const groups of [[api], [hooks], [hooks, api], [api, hooks]]) {
    assert.equal(reviewAlerts(groups, { excludeLabels: ['interne'] }).length, 0)
    assert.equal(reviewAlerts(groups, { drafts: false }).length, 0)
    assert.equal(reviewAlerts(groups, { labels: ['interne'], branches: ['feature/*'], assignees: ['max'] }).length, 1)
  }
  assert.deepEqual(await poll(reviewByAlice, { ...reviewPull, draft: false, labels: [] }), [])
})

for (const [action, state] of [['dismissed', 'DISMISSED'], ['edited', 'COMMENTED']]) {
  test('GitHub · la personne qui change une revue est celle du relais pour ' + action, async () => {
    const poll = reviewPoll()
    await poll(reviewByAlice)
    const review = { ...reviewByAlice, state, body: 'Nouvelle décision' }
    const api = await poll(review)
    assert.equal(api[0].actor, '')
    const h = relay(github)
    assert.equal(h.send('pull_request_review', { review, action, pull_request: reviewPull,
      sender: { login: 'robot', type: 'Bot' } }), 202)
    const hook = h.read()
    assert.equal(reviewAlerts([api], { actors: ['alice'] }).length, 0)
    assert.equal(reviewAlerts([api], { excludeActors: ['robot'] }).length, 0)
    assert.equal(reviewAlerts([api], { bots: false }).length, 0)
    for (const groups of [[api, hook], [hook, api]]) {
      assert.equal(reviewAlerts(groups).length, 1)
      assert.equal(reviewAlerts(groups, { bots: false }).length, 0)
      assert.equal(reviewAlerts(groups, { excludeActors: ['robot'] }).length, 0)
      assert.equal(reviewAlerts(groups, { actors: ['robot'] }).length, 1)
      assert.equal(reviewAlerts(groups, { actors: ['alice'] }).length, 0)
    }
  })
}

test('GitHub · des attributs de PR absents ne permettent pas de contourner les exclusions', async () => {
  const poll = reviewPoll()
  await poll()
  const api = await poll(reviewByAlice, { ...reviewPull, draft: undefined, labels: undefined })
  assert.equal(reviewAlerts([api], { excludeLabels: ['interne'] }).length, 0)
  assert.equal(reviewAlerts([api], { drafts: false }).length, 0)
  assert.equal(reviewAlerts([api]).length, 1)
})

test('GitHub · une édition intermédiaire visible sur un seul canal rend possible le retour au texte initial', async () => {
  const h = relay(github)
  const poll = reviewPoll()
  await poll()
  const api = []
  for (const [i, body] of ['A', 'B', 'A', 'B'].entries()) {
    const review = { ...reviewByAlice, body }
    api.push(...await poll(review))
    assert.equal(h.send('pull_request_review', { action: i ? 'edited' : 'submitted',
      review, pull_request: reviewPull, sender: review.user }), 202)
  }
  const hooks = h.read()
  for (const [a, b] of [[api, hooks], [hooks, api]]) {
    for (const stream of [[a[0], b[1], b[2]], [a[0], b[1], a[2]], [a[0], b[1], b[2], a[3]]]) {
      const blocks = stream.map(e => [e])
      assert.equal(reviewAlerts(blocks).length, stream.length)
      assert.equal(reviewAlerts(blocks, { actions: ['edited'] }).length, stream.length - 1)
    }
  }
  // Une livraison en retard ne doit pas empêcher le relais de préciser
  // l’auteur d’une édition, même si le texte correspond à la soumission.
  const delayed = [hooks[0], hooks[2], hooks[1]]
  const rows = api.slice(0, 3)
  for (const groups of [[delayed, rows], [rows, delayed]]) {
    assert.equal(reviewAlerts(groups).length, 3)
    assert.equal(reviewAlerts(groups, { actors: ['alice'] }).length, 3)
    assert.equal(reviewAlerts(groups, { actors: ['alice'], actions: ['edited'] }).length, 2)
  }
})

test('GitHub · un ancien relais ne prouve ni le retrait d’une étiquette ni une nouvelle soumission', async () => {
  const poll = reviewPoll()
  await poll()
  const [submitted] = await poll({ ...reviewByAlice, body: 'A' })
  const changes = [...await poll({ ...reviewByAlice, body: 'B' }), ...await poll({ ...reviewByAlice, body: 'A' })]
  const key = createHash('sha256').update(JSON.stringify(['github', 'github.com', '23', 'review', '99',
    now, 'commented', '', 'Revue nº 8'])).digest('hex').slice(0, 32)
  const legacy = { ...submitted, id: 'ancien', source: 'webhook', labels: [], branch: '', correlationKey: key }
  delete legacy.draft
  delete legacy.assignees
  for (const groups of [[[submitted], [legacy]], [[legacy], [submitted]]]) {
    assert.equal(reviewAlerts(groups).length, 1)
    assert.equal(reviewAlerts(groups, { excludeLabels: ['interne'] }).length, 0)
    assert.equal(reviewAlerts(groups, { labels: ['interne'] }).length, 1)
    assert.equal(reviewAlerts([...groups, changes]).length, 3)
  }
})

test('GitHub · une revue soumise avant la reprise peut être modifiée ou révoquée après le premier relevé', async () => {
  const submitted_at = '2026-02-01T10:00:00.000Z'
  const original = { ...reviewByAlice, submitted_at, body: 'Ancien avis' }
  const poll = reviewPoll()
  const h = relay(github)
  await poll(original)
  const api = []
  for (const [action, state] of [['edited', 'COMMENTED'], ['dismissed', 'DISMISSED']]) {
    const review = { ...original, body: 'Autre avis', state }
    api.push(...await poll(review))
    assert.equal(h.send('pull_request_review', { action, review, pull_request: reviewPull, sender: review.user }), 202)
  }
  const hooks = h.read()
  const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox' })
  for (const events of [api, hooks, [...api, ...hooks], [...hooks, ...api]]) {
    const result = repositoryBatch({ quietBefore: '2026-02-12T10:00:00.000Z' }, { events, coverage: {} }, rule, now)
    assert.deepEqual(result.pending.map(e => [e.action, e.at]), [['edited', now], ['dismissed', now]])
  }
  const gap = { ...api[0], observedAfter: submitted_at }
  for (const events of [[gap], [gap, hooks[0]], [hooks[0], gap]]) {
    const silent = repositoryBatch({ quietBefore: '2026-02-12T10:00:00.000Z' }, { events, coverage: {} }, rule, now)
    assert.equal(silent.pending.length, 0)
  }
})

// La page de cette revue peut être reportée au tour suivant. La
// notification signée est néanmoins disponible dès le premier passage.
async function reviewResume() {
  const submitted_at = '2026-02-01T10:00:00.000Z'
  const quietBefore = '2026-02-20T10:00:00.000Z'
  const original = { ...reviewByAlice, submitted_at, body: 'A' }
  const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox' })
  async function poll(state, review, at = now) {
    return collectRepositoryEvents({ ...github, families: ['reviews'], state, now: Date.parse(at),
      request: async path => {
        const route = path.split('?')[0]
        if (route === 'repos/demo/app') return { status: 200, data: repository }
        if (route === 'repos/demo/app/pulls') return { status: 200, data: [reviewPull] }
        assert.equal(route, 'repos/demo/app/pulls/8/reviews')
        return { status: 200, data: [review] }
      } })
  }
  const start = await poll(undefined, original, '2026-02-10T10:00:00.000Z')
  const previous = { quietBefore, state: start.state }
  function hook(fields = {}, parent = reviewPull) {
    const h = relay(github)
    const review = { ...original, body: 'B', ...fields }
    const action = review.state === 'DISMISSED' ? 'dismissed' : 'edited'
    assert.equal(h.send('pull_request_review', { action, review, pull_request: parent, sender: review.user }), 202)
    return h.read()[0]
  }
  function pass(prior, events, state = prior.state) {
    return JSON.parse(JSON.stringify(repositoryBatch(prior, { state, events, coverage: {} }, rule, now)))
  }
  return { previous, original, hook, pass, poll }
}

test('GitHub · la reprise discrète respecte la dernière lecture même si la page de revue est différée', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  for (const state of ['COMMENTED', 'DISMISSED']) {
    const first = pass(previous, [hook({ state })])
    assert.equal(first.pending.length, 0)
    assert.equal(first.decisions[0].delivery, 'observe')
    assert.match(first.decisions[0].reason, /reprise/)
    const next = await poll(first.state, { ...original, body: 'B', state })
    assert.equal(next.events.filter(e => e.type === 'review').length, 1)
    const last = pass(first, next.events, next.state)
    assert.equal(last.pending.length, 0)
    assert.equal(last.decisions.length, 1)
  }
})

test('GitHub · une date native, une autre revue ou un nouveau relevé bornent la reprise discrète', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  const current = await poll(previous.state, original)
  assert.equal(pass(previous, [hook()], current.state).pending.length, 1)
  assert.equal(pass(previous, [hook({ id: 100 })]).pending.length, 1)
  assert.equal(pass(previous, [hook({}, { ...reviewPull, number: 9 })]).pending.length, 1)
  assert.equal(pass(previous, [hook({ updated_at: previous.quietBefore })]).pending.length, 1)
  assert.equal(pass(previous, [hook({ updated_at: now })]).pending.length, 1)
  assert.equal(pass({ ...previous, quietBefore: undefined }, [hook()]).pending.length, 1)
})

test('GitHub · la première édition encadrée par la pause ne masque pas les suivantes', async () => {
  const { previous, hook, pass } = await reviewResume()
  const first = hook()
  const second = hook({ body: 'C' })
  for (const result of [pass(pass(previous, [first]), [second]), pass(previous, [first, second])]) {
    assert.deepEqual(result.pending.map(e => e.id), [second.id])
    assert.equal(result.decisions.length, 2)
  }
})

test('GitHub · la date de révision fournie par le relais précise le sondage du même lot', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  const current = await poll(previous.state, { ...original, body: 'B' })
  const rest = current.events.find(e => e.type === 'review')
  for (const [updated_at, expected] of [['2026-02-17T10:00:00Z', 0], [now, 1]]) {
    const dated = hook({ updated_at })
    for (const events of [[dated, rest], [rest, dated]]) {
      const result = pass(previous, events, current.state)
      assert.equal(result.pending.length, expected)
      assert.equal(result.decisions.length, 1)
    }
  }
})

test('GitHub · une date reçue au passage suivant confirme ou écarte la seule édition concernée', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  for (const [updated_at, expected] of [['2026-02-17T10:00:00Z', 0], [now, 1]]) {
    for (const relayFirst of [true, false]) {
      const current = await poll(previous.state, { ...original, body: 'B', ...(relayFirst && { updated_at }) })
      const rest = current.events.find(e => e.type === 'review')
      const relay = hook(relayFirst ? {} : { updated_at })
      const first = relayFirst ? pass(previous, [relay]) : pass(previous, [rest], current.state)
      assert.equal(first.pending.length, 0)
      const result = pass(first, [relayFirst ? rest : relay], current.state)
      assert.equal(result.pending.length, expected)
      assert.equal(result.decisions.length, 1)
      assert.equal(pass(result, [rest, relay]).pending.length, expected)
    }
  }
})

test('GitHub · une confirmation tardive reste liée à la règle et au dépôt de la décision', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  const changed = { ...previous.state, projectId: '44' }
  assert.equal(pass(previous, [hook()], changed).pending.length, 1)
  const first = pass(previous, [hook()])
  const next = await poll(first.state, { ...original, body: 'B', updated_at: now })
  const otherRule = repositoryRule({ families: ['reviews'], delivery: 'inbox', types: ['review'] })
  const result = repositoryBatch(first, next, otherRule, now)
  assert.equal(result.pending.length, 0)
  assert.equal(result.decisions.length, 1)
})

test('GitHub · la date REST distingue les éditions et les révocations reçues au même tour que le relais', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  for (const state of ['COMMENTED', 'DISMISSED']) {
    const signed = hook({ state })
    for (const time of [-1000, 0, 1000]) {
      const updated_at = new Date(Date.parse(previous.quietBefore) + time).toISOString()
      const current = await poll(previous.state, { ...original, body: 'B', state, updated_at })
      const rest = current.events.find(e => e.type === 'review')
      for (const events of [[signed, rest], [rest, signed]]) {
        const result = pass(previous, events, current.state)
        assert.equal(result.pending.length, Number(time >= 0))
        assert.deepEqual(result.decisions.map(e => e.at), [updated_at])
        assert.equal(pass(result, events).pending.length, result.pending.length)
      }
    }
  }
})

test('GitHub · un même texte rencontré deux fois ne partage pas sa date avec la première occurrence', async () => {
  const { previous, original, hook, pass, poll } = await reviewResume()
  const current = await poll(previous.state, { ...original, body: 'B', updated_at: previous.quietBefore })
  const rest = current.events.find(e => e.type === 'review')
  const events = [hook(), hook({ body: 'C' }), hook(), rest]
  const result = pass({ ...previous, quietBefore: undefined }, events, current.state)
  assert.deepEqual(result.pending.map(e => e.at), [now, now, now])
})

test('GitHub · les 261 entrelacements de relevés complets ou partiels avec quatre livraisons signées', async () => {
  const versions = ['Premier avis', 'Second avis', 'Premier avis', 'Second avis']
  const h = relay(github)
  for (const [i, body] of versions.entries()) {
    assert.equal(h.send('pull_request_review', { action: i ? 'edited' : 'submitted',
      review: { ...reviewByAlice, body }, pull_request: reviewPull, sender: reviewByAlice.user }), 202)
  }
  function* orders(left, right) {
    if (!left.length || !right.length) yield [...left, ...right]
    else {
      for (const tail of orders(left.slice(1), right)) yield [left[0], ...tail]
      for (const tail of orders(left, right.slice(1))) yield [right[0], ...tail]
    }
  }
  const hooks = h.read()
  let total = 0, complete = 0
  for (let mask = 0; mask < 16; mask++) {
    const poll = reviewPoll()
    await poll()
    const rows = []
    for (const [i, body] of versions.entries()) {
      if (mask & (1 << i)) rows.push(...await poll({ ...reviewByAlice, body }))
    }
    for (const order of orders(rows, hooks)) {
      const blocks = order.map(event => [event])
      const sequence = order.map(e => e.source).join(' → ') + ' · ' + mask
      assert.equal(reviewAlerts(blocks).length, 4, sequence)
      assert.equal(reviewAlerts(blocks, { actors: ['alice'] }).length, 4, sequence)
      assert.equal(reviewAlerts(blocks, { actions: ['edited'] }).length, 3, sequence)
      total++
      if (mask === 15) complete++
    }
  }
  assert.deepEqual({ total, complete }, { total: 261, complete: 70 })
})

test('GitHub · le relais connaît la personne qui a modifié la revue et le sondage les critères de la PR', async () => {
  const poll = reviewPoll()
  await poll(reviewByAlice)
  const review = { ...reviewByAlice, body: 'Modification' }
  const api = await poll(review)
  const h = relay(github)
  assert.equal(h.send('pull_request_review', { review, action: 'edited', pull_request: { number: 8 },
    sender: { login: 'max' } }), 202)
  const hooks = h.read()
  const rule = { actors: ['max'], branches: ['feature/*'], labels: ['interne'], assignees: ['max'] }
  for (const groups of [[api, hooks], [hooks, api]]) {
    assert.equal(reviewAlerts(groups, rule).length, 1)
    assert.equal(reviewAlerts(groups, { ...rule, drafts: false }).length, 0)
    assert.equal(reviewAlerts(groups, { ...rule, excludeLabels: ['interne'] }).length, 0)
    assert.equal(reviewAlerts(groups, { ...rule, excludeActors: ['max'] }).length, 0)
  }
})
