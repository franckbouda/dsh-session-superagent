import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { gitlabParameters, runGitlabAction } from '../lib/gitlab-actions.js'

const host = 'gitlab.example.org'
const repo = 'groupe/equipe/app'
const secret = randomBytes(24).toString('hex')
const project = { id: 17, path_with_namespace: repo, archived: false }
const item = { id: 123, iid: 42, project_id: 17, title: 'Interface', labels: ['urgent'], state: 'opened' }
const note = { id: 31, noteable_id: 123, noteable_iid: 42, body: 'Merci', author: { username: 'Alice' } }
const watcher = {
  id: 'repo:gitlab:' + host + '/' + repo + '#s', kind: 'repository', sessionId: 's',
  createdAt: '2026-03-01', repo, host, provider: 'gitlab', enabled: true, repositoryJournal: { state: { projectId: '17' } },
}
const detail = { action: 'detail', kind: 'issue', number: 42 }
const comment = { ...detail, action: 'comment', body: 'Merci', confirm: true }
const label = { ...detail, action: 'label', label: 'Interface', confirm: true }

function make(replies = [], patch = {}, changes = {}) {
  const w = structuredClone({ ...watcher, ...patch })
  const calls = []
  const context = {
    sessionId: 's', getWatchers: () => ({ [w.id]: w }), gitlabHosts: [host],
    tokenFor: which => which === host ? secret : 'autre-connexion',
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init })
      const reply = replies[calls.length - 1]
      if (typeof reply === 'function') return reply(w, context)
      return reply instanceof Response ? reply : Response.json(reply)
    },
    ...changes,
  }
  const run = args => runGitlabAction({ watcherId: w.id, ...args }, context)
  return { calls, w, run, json: async args => JSON.parse(await run({ ...args, format: 'json' })) }
}

test('Paramètres déclarés, détail épuré, chemin de sous-groupe encodé puis requêtes liées à l’identifiant natif', async () => {
  assert.deepEqual(Object.keys(gitlabParameters).filter(k => gitlabParameters[k].required), ['watcherId', 'action'])
  const { calls, json } = make([project, { ...item, title: 'Revue ' + secret, description: 'À vérifier', secret }])
  const result = await json(detail)
  assert.equal(result.schemaVersion, 1)
  assert.equal(result.ok, true)
  assert.equal(result.action, 'detail')
  assert.equal(result.data.projectId, 17)
  assert.equal(result.data.title, 'Revue ***')
  assert.equal(result.data.description, 'À vérifier')
  assert.ok(!JSON.stringify(result).includes(secret))
  assert.equal(result.data.url, 'https://' + host + '/' + repo + '/-/issues/42')
  assert.deepEqual(calls.map(c => c.url), [
    'https://' + host + '/api/v4/projects/groupe%2Fequipe%2Fapp',
    'https://' + host + '/api/v4/projects/17/issues/42',
  ])
  assert.ok(calls.every(c => c.redirect === 'error' && c.headers['private-token'] === secret && c.method === 'GET'))
  const { run } = make([project, item])
  assert.match(await run(detail), /Projet .*identifiant 17.*\nInterface/)
})

test('Les commentaires et les listes de CI exposent une page à la fois, sans variable ni journal de tâche', async () => {
  const { calls, json } = make([project, Response.json([note], { headers: { 'x-next-page': '4' } }),
    project, [{ id: 88, ref: 'main', status: 'failed', variables: [{ value: secret }] }],
    project, [{ id: 1234, pipeline: { id: 88, project_id: 17 }, status: 'failed', name: 'tests', trace: secret }]])
  const notes = await json({ ...detail, kind: 'mr', action: 'comments', page: 3 })
  assert.equal(notes.nextPage, 4)
  assert.equal(notes.data.items[0].author, 'Alice')
  assert.match(calls[1].url, /merge_requests\/42\/notes\?.*page=3$/)
  const pipelines = await json({ action: 'pipelines' })
  assert.equal(pipelines.data.items[0].ref, 'main')
  assert.equal(pipelines.nextPage, null)
  const jobs = await json({ action: 'jobs', pipelineId: 88 })
  assert.equal(jobs.data.items[0].name, 'tests')
  assert.match(calls[5].url, /projects\/17\/pipelines\/88\/jobs\?/)
  assert.ok(!JSON.stringify([pipelines, jobs]).includes(secret))
  const other = make([project, [{ id: 1, pipeline: { id: 87 } }]])
  assert.equal((await other.json({ action: 'jobs', pipelineId: 88 })).ok, false)
})

test('Les états des tickets, demandes de fusion et exécutions sont traduits uniquement dans le texte', async () => {
  const pipelines = [{ id: 88, ref: 'main', status: 'failed' }, { id: 89, ref: 'autre', status: 'success' }]
  const jobs = [{ id: 12, name: 'Essais', status: 'waiting_for_resource', pipeline: { id: 88 } }]
  const { run, json } = make([project, item, project, { ...item, state: 'merged' }, project, pipelines,
    project, jobs, project, item, project, pipelines, project, jobs])
  assert.match(await run(detail), /Interface · ouvert\n/)
  assert.match(await run({ ...detail, kind: 'mr' }), /Interface · fusionnée\n/)
  const text = await run({ action: 'pipelines' })
  assert.match(text, /#88 main · échec/)
  assert.match(text, /#89 autre · réussite/)
  assert.match(await run({ action: 'jobs', pipelineId: 88 }), /Essais · en attente de ressources/)
  assert.equal((await json(detail)).data.state, 'opened')
  assert.deepEqual((await json({ action: 'pipelines' })).data.items.map(row => row.status), ['failed', 'success'])
  assert.equal((await json({ action: 'jobs', pipelineId: 88 })).data.items[0].status, 'waiting_for_resource')
})

test('Écritures explicites sur les tickets et demandes de fusion, sans remplacement des autres étiquettes', async () => {
  for (const kind of ['issue', 'mr']) {
    const path = '/projects/17/' + (kind === 'issue' ? 'issues' : 'merge_requests') + '/42'
    const { json, calls } = make([project, item, project, note, project, item, { name: 'Interface' },
      project, { ...item, labels: ['urgent', 'Interface'] }])
    const posted = await json({ ...comment, kind })
    assert.equal(posted.data.noteId, 31)
    assert.equal(calls[2].url, calls[0].url)
    assert.equal(calls[3].method, 'POST')
    assert.ok(calls[3].url.endsWith(path + '/notes'))
    assert.deepEqual(JSON.parse(calls[3].body), { body: 'Merci' })
    const tagged = await json({ ...label, kind })
    assert.equal(tagged.data.changed, true)
    assert.ok(calls[6].url.endsWith('/projects/17/labels/Interface'))
    assert.equal(calls[7].url, calls[0].url)
    assert.equal(calls[8].method, 'PUT')
    assert.ok(calls[8].url.endsWith(path))
    assert.deepEqual(JSON.parse(calls[8].body), { add_labels: 'Interface' })
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET', 'POST', 'GET', 'GET', 'GET', 'GET', 'PUT'])
  }
  const existing = make([project, item])
  assert.equal((await existing.json({ ...label, label: 'urgent' })).data.changed, false)
  assert.equal(existing.calls.length, 2)
  const missing = make([project, item, Response.json({}, { status: 404 })])
  assert.equal((await missing.json(label)).ok, false)
  assert.ok(missing.calls.every(c => c.method === 'GET'))
})

test('Un projet GitLab archivé reste consultable et refuse tout commentaire ou ajout d’étiquette', async () => {
  const archived = { ...project, archived: true }
  for (const kind of ['issue', 'mr']) {
    const read = make([archived, item])
    assert.equal((await read.json({ ...detail, kind })).ok, true)
    for (const action of [comment, label]) {
      const { calls, json } = make([archived, item, note])
      const result = await json({ ...action, kind })
      assert.equal(result.ok, false)
      assert.match(result.error, /projet GitLab est archivé/)
      assert.deepEqual(calls.map(c => c.method), ['GET'])
    }
  }
})

test('Dernière lecture GitLab avant écriture même après la vérification d’une étiquette', async () => {
  for (const action of [comment, label]) {
    const before = action === comment ? [project, item] : [project, item, { name: 'Interface' }]
    for (const changed of [
      { ...project, archived: true }, { ...project, archived: undefined },
      { ...project, id: 18 }, { ...project, path_with_namespace: 'groupe/autre' },
      w => { w.createdAt = 'demain'; return Response.json(project) },
      (w, ctx) => { ctx.tokenFor = () => 'autre'; return Response.json(project) },
    ]) {
      const { calls, json } = make([...before, changed])
      const result = await json(action)
      assert.equal(result.ok, false)
      assert.equal(calls.length, before.length + 1)
      assert.equal(calls.at(-1).url, calls[0].url)
      assert.ok(calls.every(c => c.method === 'GET'))
    }
  }
})

test('Refus avant tout accès pour une mauvaise session, une autre instance ou des paramètres dangereux', async () => {
  for (const [args, patch, context] of [
    [detail, {}, { sessionId: 'autre' }], [detail, {}, { gitlabHosts: [] }], [detail, { host: 'gitlab.com' }],
    [detail, { provider: 'github' }], [detail, { repo: 'groupe/../app' }], [detail, { host: 'invalide/' }],
    [{ ...detail, number: '1?x=y' }], [{ ...detail, action: 'DELETE' }], [{ ...detail, host }],
    [{ ...comment, confirm: false }], [{ ...label, confirm: 'true' }], [{ ...comment, body: 'Merci\n /close' }],
    [{ ...comment, body: secret }], [{ ...label, label: 'deux,autres' }], [{ ...label, label: 'type::urgent' }],
    [{ ...comment, projectId: 2 }], [comment, { observe: true }], [comment, { repositoryRule: { delivery: 'inbox' } }], [comment, { enabled: 'false' }],
    [comment, {}, { tokenFor: () => '' }], [comment, { createdAt: undefined }], [comment, { repositoryJournal: {} }],
    [{ action: 'jobs', pipelineId: -1 }], [{ action: 'pipelines', page: 1.1 }], [detail, { kind: 'pr', id: 'pr:gitlab:' + host + '/' + repo + '#s' }],
  ]) {
    const fixture = make([], patch, context)
    const result = await fixture.json(args)
    assert.equal(result.ok, false)
    assert.equal(fixture.calls.length, 0)
    assert.ok(!JSON.stringify(result).includes(secret))
  }
})

test('Une veille classique sur GitLab.com exige de confirmer le projet lu et utilise son propre jeton', async () => {
  const classic = { id: 'gitlab:' + repo + '#s', kind: 'issue', host: undefined, repositoryJournal: undefined }
  const { json, calls } = make([project, item, project, item, project, note], classic)
  const read = await json(detail)
  assert.equal(read.data.host, 'gitlab.com')
  assert.equal((await json(comment)).ok, false)
  const posted = await json({ ...comment, projectId: read.data.projectId })
  assert.equal(posted.ok, true)
  assert.equal(calls.length, 6)
  assert.ok(calls.every(c => c.url.startsWith('https://gitlab.com/') && c.headers['private-token'] === 'autre-connexion'))
})

test('Changement de génération, de connexion ou de cible entre la consultation et l’écriture', async () => {
  for (const replies of [
    [{ ...project, id: 2 }], [{ ...project, path_with_namespace: 'autre/projet' }],
    [project, { ...item, project_id: 1 }], [project, { ...item, iid: 1 }],
    [project, w => { w.createdAt = 'demain'; return Response.json(item) }],
    [project, w => { w.enabled = false; return Response.json(item) }],
    [project, (w, ctx) => { ctx.tokenFor = () => 'remplacé'; return Response.json(item) }],
  ]) {
    const { json, calls } = make(replies)
    assert.equal((await json(comment)).ok, false)
    assert.ok(calls.every(c => c.method === 'GET'))
  }
})

test('Réponse distante épurée et confirmation incertaine sans double envoi', async () => {
  for (const response of [() => { throw new Error(secret) }, Response.json({ secret }, { status: 500 }), { ...note, noteable_id: 2 }]) {
    const { json, calls } = make([project, item, project, response])
    const result = await json(comment)
    assert.equal(result.ok, false)
    assert.match(result.error, /incertain/)
    assert.ok(!JSON.stringify(result).includes(secret))
    assert.equal(calls.filter(c => c.method === 'POST').length, 1)
  }
  for (const status of [401, 403, 404, 429]) {
    const { json } = make([Response.json({ secret }, { status })])
    const result = await json(detail)
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes(secret))
  }
})

test('GitLab ne reprend le lien work_items que pour le ticket exact du projet vérifié', async () => {
  const base = 'https://' + host + '/' + repo + '/-/'
  const canonical = base + 'work_items/42'
  for (const web_url of [canonical, canonical + '?secret=non', canonical + '1', canonical.replace(host, 'exemple.org'), canonical.replace(repo, 'autre/app')]) {
    const { json } = make([project, { ...item, web_url }])
    const result = await json(detail)
    assert.equal(result.data.url, web_url === canonical ? canonical : base + 'issues/42')
  }
  const { json } = make([project, { ...item, web_url: canonical }])
  assert.equal((await json({ ...detail, kind: 'mr' })).data.url, base + 'merge_requests/42')
})
