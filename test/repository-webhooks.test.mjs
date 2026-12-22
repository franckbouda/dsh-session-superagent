import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents, contributionDetails } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { collectRepositoryHooks, createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { createHookServer } from '../scripts/webhooks.mjs'

const now = Date.parse('2026-03-01T10:00:00Z')
const token = randomBytes(32).toString('hex')
const secret = randomBytes(32).toString('hex')
const github = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const gitlab = { ...github, provider: 'gitlab', host: 'gitlab.example.org' }
const setup = (target = github, options = {}) => {
  const file = join(tempDir('superagent-relais-'), 'events.json')
  const config = { ...target, token, secret, file, now: () => now, ...options }
  const relay = createRepositoryHookRelay(config)
  const client = {
    ...target, token, endpoint: 'https://relais.example.org',
    fetchImpl: async (url, init) => {
      assert.equal(init.redirect, 'error')
      assert.equal(new URL(url).pathname, '/events')
      const result = relay.get(new URL(url).searchParams, init.headers.authorization)
      return Response.json(result.data, { status: result.status })
    },
  }
  return { config, relay, client }
}

function githubPayload(id = 1, conclusion = 'failure') {
  return {
    repository: { id: 23, full_name: 'demo/app', html_url: 'https://github.com/demo/app' },
    workflow_run: { id, head_branch: 'main', head_sha: 'abc', workflow_id: 7, run_attempt: 1, status: 'completed', conclusion },
  }
}

function send(relay, data = githubPayload(), delivery = 'abcd-1234', headers = {}) {
  const body = Buffer.from(JSON.stringify(data))
  return relay.post({
    'x-github-event': 'workflow_run', 'x-github-delivery': delivery,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
    ...headers,
  }, body)
}

const sha = 'a'.repeat(40)
const run = { id: 64, name: 'Qualité', head_sha: sha, status: 'completed', conclusion: 'failure',
  completed_at: '2026-03-01T09:30:00Z', app: { slug: 'qualite' } }
const commitStatus = { id: run.id, context: run.name, state: 'failure', updated_at: run.completed_at }

function sendCheck(relay, kind, row) {
  const payload = kind === 'status' ? { ...row, sha, status: 'failure' } : { [kind]: row, action: 'completed' }
  return send(relay, { repository: githubPayload().repository, ...payload }, kind, { 'x-github-event': kind })
}

test('GitHub authentifie les vérifications Actions avant de les ignorer au profit de la tâche', async () => {
  const { relay, client, config } = setup()
  const actions = { ...run, app: { slug: 'github-actions' } }
  for (const kind of ['check_run', 'check_suite']) {
    const payload = { [kind]: actions, repository: githubPayload().repository }
    const headers = { 'x-github-event': kind }
    assert.equal(send(relay, payload, kind, { ...headers, 'x-hub-signature-256': 'incorrecte' }).status, 401)
    assert.equal(send(relay, { ...payload, repository: { ...payload.repository, id: 24 } }, kind, headers).status, 403)
    assert.equal(sendCheck(relay, kind, actions).status, 200)
  }
  assert.throws(() => statSync(config.file), { code: 'ENOENT' })
  const job = { ...run, run_id: 512, workflow_name: 'Tests' }
  assert.equal(send(relay, { repository: githubPayload().repository, workflow_job: job }, 'job',
    { 'x-github-event': 'workflow_job' }).status, 202)
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(event => [event.type, event.title]), [['job', 'Qualité']])
})

test('GitHub distingue les trois canaux de contrôle à numéro, commit, titre et résultat identiques', async () => {
  const { relay, client } = setup()
  for (const kind of ['check_run', 'check_suite', 'status']) {
    assert.equal(sendCheck(relay, kind, kind === 'status' ? commitStatus : run).status, 202)
  }
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(event => event.channel), ['check_run', 'check_suite', 'status'])
  assert.equal(new Set(events.map(event => event.correlationKey)).size, 3)
  for (const event of events) {
    assert.deepEqual([event.type, event.resourceId, event.sha, event.title, event.status],
      ['check', '64', sha, 'Qualité', 'failed'])
  }
})

test('GitHub rapproche les vérifications et les statuts du relais et du sondage dans les deux sens', async () => {
  const { relay, client } = setup()
  assert.equal(sendCheck(relay, 'check_run', run).status, 202)
  assert.equal(sendCheck(relay, 'status', commitStatus).status, 202)
  const hooks = await collectRepositoryHooks(client)
  const rule = repositoryRule({ families: ['ci'], types: ['check'], delivery: 'inbox' })
  const base = 'repos/' + github.repo
  const responses = new Map([
    [base, githubPayload().repository],
    [base + '/actions/runs', { workflow_runs: [] }],
    [base + '/branches', [{ name: 'main', commit: { sha } }]],
    [base + '/commits/' + sha + '/check-runs', { check_runs: [run] }],
    // Le SHA du statut REST provient du chemin de la requête.
    [base + '/commits/' + sha + '/statuses', [commitStatus]],
  ])
  const rest = await collectRepositoryEvents({
    ...github, families: rule.families, comparisonRule: rule, includeInitial: true, now,
    request: async path => ({ status: 200, data: responses.get(path.split('?')[0]) }),
  })
  const keys = batch => batch.events.map(event => [event.channel, event.correlationKey]).sort()
  assert.equal(rest.events.length, 2)
  assert.deepEqual(keys(rest), keys(hooks))
  const add = (journal, batch) => repositoryBatch(journal, { ...rest, events: batch.events }, rule,
    new Date(now).toISOString(), new Date(now - 1000).toISOString())
  for (const [first, second] of [[hooks, rest], [rest, hooks]]) {
    const initial = add({}, first)
    assert.equal(initial.pending.length, 2)
    const result = add(JSON.parse(JSON.stringify(initial)), second)
    assert.deepEqual(result.pending, initial.pending)
    assert.equal(result.duplicates, 2)
    assert.equal(result.decisions.length, 2)
  }
})

test('Les envois forcés gardent le détail disponible des commits sans publier leur contenu', async () => {
  const { relay, client } = setup()
  for (const [index, forced] of [true, false, undefined].entries()) {
    const payload = { repository: githubPayload().repository, ref: 'refs/heads/main', forced,
      commits: [{ id: 'a'.repeat(40), message: 'détail confidentiel' }, { id: 'invalide' }],
      after: String(index + 1).repeat(40), before: 'b'.repeat(40) }
    assert.equal(send(relay, payload, 'envoi-' + index, { 'x-github-event': 'push' }).status, 202)
  }
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(e => e.pushKind), ['forced', 'normal', undefined])
  assert.deepEqual(events[0].commits, ['a'.repeat(40)])
  assert.equal(events[0].action, 'pushed')
  assert.doesNotMatch(JSON.stringify(events), /détail confidentiel|invalide/)
})

test('Le relais signale une configuration absente à travers un lien de paquet pnpm', () => {
  const home = tempDir('superagent-relais-')
  const link = join(home, 'dabou-dsh-superagent')
  symlinkSync(new URL('../', import.meta.url), link, 'junction')
  // Ne transmettre aucun secret de la machine. Une configuration absente doit échouer avant toute écoute.
  const run = spawnSync(process.execPath, [join(link, 'scripts', 'webhooks.mjs')], {
    encoding: 'utf8', env: { HOME: home, DSH_HOME: home }, timeout: 10000,
  })
  assert.equal(run.status, 1, run.error?.message || 'Le relais sans configuration doit échouer.')
  assert.match(run.stderr, /Configuration du relais invalide/)
  assert.equal(run.stdout, '')
})

test('GitHub authentifie le corps brut, persiste avant réponse, reprend sans doublon et rapproche le sondage', async () => {
  const { config, relay, client } = setup()
  assert.equal(send(relay).status, 202)
  const stored = readFileSync(config.file, 'utf8')
  assert.ok(!stored.includes(secret) && !stored.includes(token))
  if (process.platform !== 'win32') assert.equal(statSync(config.file).mode & 0o077, 0)
  const restored = createRepositoryHookRelay(config)
  assert.equal(send(restored).status, 200)
  const first = await collectRepositoryHooks(client)
  assert.equal(first.ok, true)
  assert.equal(first.events.length, 1)
  assert.equal(first.events[0].action, 'failed')
  const snapshot = await collectRepositoryEvents({
    ...github, families: ['ci'], includeInitial: true,
    request: async path => ({ status: 200, data: path.includes('/runs?')
      ? { workflow_runs: [githubPayload().workflow_run] } : path.includes('/jobs?') ? { jobs: [] } : githubPayload().repository }),
  })
  assert.equal(first.events[0].correlationKey, snapshot.events[0].correlationKey)
  assert.equal(send(restored, githubPayload(2, 'success'), 'delivery-2').status, 202)
  const second = await collectRepositoryHooks({ ...client, after: first.after })
  assert.equal(second.events[0].action, 'recovered')
  assert.equal(second.after, 2)
  assert.deepEqual((await collectRepositoryHooks({ ...client, after: 2 })).events, [])
})

test('Un commentaire édité sans date de modification ne prend pas sa date de création pour celle de l’édition', async () => {
  const { relay, client } = setup()
  const payload = { repository: githubPayload().repository, action: 'edited', issue: { number: 7 },
    comment: { id: 17, body: 'Révision', created_at: '2026-01-02T00:00:00Z' } }
  assert.equal(send(relay, payload, 'modification-17', { 'x-github-event': 'issue_comment' }).status, 202)
  const batch = await collectRepositoryHooks(client)
  assert.equal(batch.events[0].action, 'edited')
  assert.equal(batch.events[0].commentAt, '')
})

test('Une recréation de branche au même commit reste visible et la même livraison ne peut être rejouée', async () => {
  for (const target of [github, gitlab]) {
    const { relay, client } = setup(target)
    const submit = (created, delivery, branch = 'essai') => {
      const data = { ref: 'refs/heads/' + branch, before: created ? '0000' : 'abcd', after: created ? 'abcd' : '0000' }
      if (target === github) return send(relay, { ...data, repository: githubPayload().repository }, delivery, { 'x-github-event': 'push' })
      return sendGitlab(relay, { ...data, object_kind: 'push', project: gitlabProject }, delivery)
    }
    assert.equal(submit(true, 'creation').status, 202)
    assert.equal(submit(true, 'autre-branche', 'autre').status, 202)
    assert.equal(submit(true, 'copie').status, 200)
    assert.equal(submit(false, 'suppression').status, 202)
    assert.equal(submit(true, 'creation').status, 200)
    assert.equal(submit(true, 'copie').status, 200)
    assert.equal(submit(false, 'copie').status, 409)
    assert.equal(submit(true, 'nouvelle-creation').status, 202)
    assert.equal(submit(false, 'nouvelle-creation').status, 409)
    const batch = await collectRepositoryHooks(client)
    const changes = batch.events.filter(e => e.branch === 'essai')
    assert.deepEqual(changes.map(e => e.action), ['created', 'deleted', 'created'])
    const read = await collectRepositoryEvents({ ...target, families: ['git'], includeInitial: true,
      request: async path => ({ status: 200, data: path.includes('/events?')
        ? [{ id: 8, type: 'CreateEvent', payload: { ref: 'essai', ref_type: 'branch' } },
          { id: 9, type: 'DeleteEvent', payload: { ref: 'essai', ref_type: 'branch' } }]
        : { id: 23 } }) })
    assert.deepEqual(changes.slice(0, 2).map(e => e.correlationKey), read.events.map(e => e.correlationKey))
  }
})

test('Un échec de signature, de cible ou de jeton ne donne aucun accès', async () => {
  const { relay, client } = setup()
  assert.equal(send(relay, githubPayload(), 'test', { 'x-hub-signature-256': 'sha256=1234' }).status, 401)
  const data = githubPayload()
  data.repository.id = 99
  assert.equal(send(relay, data).status, 403)
  data.repository.id = 23
  data.repository.html_url = 'https://autre.example.org/demo/app'
  assert.equal(send(relay, data).status, 403)
  assert.equal((await collectRepositoryHooks({ ...client, token: 'wrong' })).ok, false)
  assert.equal((await collectRepositoryHooks({ ...client, projectId: '12' })).ok, false)
  assert.deepEqual((await collectRepositoryHooks(client)).events, [])
})

function signedGitlab(key, id, body, at) {
  const mac = createHmac('sha256', key).update(id + '.' + at + '.').update(body).digest('base64')
  return { 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': 'v1,' + mac }
}

test('GitLab vérifie la signature horodatée et refuse le repli implicite sur un jeton', async () => {
  const key = randomBytes(32)
  const { relay, client } = setup(gitlab, { secret: 'whsec_' + key.toString('base64') })
  const data = {
    object_kind: 'note', project: { id: 23, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' },
    issue: { iid: 10 }, object_attributes: { id: 56, noteable_type: 'Issue', note: 'texte privé', action: 'update' },
  }
  const body = Buffer.from(JSON.stringify(data))
  const signed = at => signedGitlab(key, 'hook-42', body, at)
  assert.equal(relay.post(signed(now / 1000 - 310), body).status, 401)
  assert.equal(relay.post({ 'x-gitlab-token': secret }, body).status, 401)
  assert.equal(relay.post(signed(now / 1000), body).status, 202)
  const result = await collectRepositoryHooks(client)
  assert.equal(result.events[0].action, 'edited')
  assert.equal(result.events[0].number, 10)
  assert.ok(!JSON.stringify(result).includes('texte privé'))
})

test('GitLab historique refuse un autre jeton et accepte une livraison identifiée', async () => {
  const { relay, client } = setup(gitlab)
  const body = Buffer.from(JSON.stringify({
    object_kind: 'pipeline', project: { id: 23, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' },
    object_attributes: { id: 7, ref: 'main', status: 'failed', source: 'push' },
  }))
  const headers = { 'idempotency-key': 'd-1', 'x-gitlab-token': 'wrong' }
  assert.equal(relay.post(headers, body).status, 401)
  headers['x-gitlab-token'] = secret
  assert.equal(relay.post(headers, body).status, 202)
  assert.equal((await collectRepositoryHooks(client)).events[0].status, 'failed')
})

test('Le relais signale une lacune de rétention sans faire avancer le lecteur', async () => {
  const { relay, client } = setup(github, { maxEvents: 2 })
  for (let id = 1; id <= 3; id++) assert.equal(send(relay, githubPayload(id), 'id-' + id).status, 202)
  const result = await collectRepositoryHooks(client)
  assert.equal(result.ok, false)
  assert.equal(result.after, 0)
  assert.match(result.error, /rétention/)
  assert.equal((await collectRepositoryHooks({ ...client, after: 1 })).events.length, 2)
})

test('Relais · la lacune authentifiée indique la position exacte avant le premier élément conservé', async () => {
  const { relay, client, config } = setup(github, { maxEvents: 2 })
  for (let id = 1; id <= 4; id++) assert.equal(send(relay, githubPayload(id), 'livraison-' + id).status, 202)
  const query = new URLSearchParams({ ...github, after: 1 })
  assert.deepEqual(relay.get(query, 'Bearer incorrect'), { status: 401, data: {} })
  assert.deepEqual(relay.get(new URLSearchParams({ ...github, projectId: '44', after: 1 }), 'Bearer ' + token),
    { status: 403, data: {} })
  const before = readFileSync(config.file, 'utf8')
  const { generation } = JSON.parse(before)
  assert.ok(/^[a-f0-9]{32}$/.test(generation))
  const gap = relay.get(query, 'Bearer ' + token)
  assert.equal(gap.status, 410)
  assert.deepEqual(gap.data, { schemaVersion: 1, target: github, generation, requestedAfter: 1,
    resumeAfter: 2, first: 3, last: 4, count: 2 })
  const calls = []
  const result = await collectRepositoryHooks({ ...client, after: 1, generation, fetchImpl: (url, init) => {
    calls.push(url)
    return client.fetchImpl(url, init)
  } })
  assert.equal(calls.length, 1)
  assert.ok(!calls[0].includes(generation))
  assert.equal(result.code, 'retention')
  assert.equal(result.ok, false)
  assert.equal(result.after, 1)
  assert.equal(result.resumeAfter, 2)
  assert.equal(result.knownThrough, 4)
  // Un nouveau 410 cohérent ne remplace pas une borne connue plus haute.
  const rollback = await collectRepositoryHooks({ ...client, after: 1, generation, knownThrough: 5 })
  assert.equal(rollback.code, 'reset')
  assert.equal(rollback.after, 1)
  assert.equal(rollback.resumeAfter, undefined)
  assert.equal(rollback.knownThrough, undefined)
  assert.equal(result.generation, generation)
  assert.ok(!result.error.includes(generation))
  assert.deepEqual(result.events, [])
  const page = await collectRepositoryHooks({ ...client, after: result.resumeAfter, generation: result.generation })
  assert.equal(page.generation, generation)
  assert.deepEqual(page.events.map(event => event.resourceId), ['3', '4'])
  assert.equal(page.after, 4)
  assert.equal(readFileSync(config.file, 'utf8'), before)
})

test('Relais · un 410 ancien ou incohérent ne prouve aucune position de reprise', async () => {
  const { client } = setup()
  const valid = { schemaVersion: 1, target: github, requestedAfter: 2, resumeAfter: 4, first: 5, last: 6, count: 2 }
  const attempt = body => collectRepositoryHooks({ ...client, after: 2, fetchImpl: async () =>
    typeof body === 'string' ? new Response(body, { status: 410 }) : Response.json(body, { status: 410 }) })
  for (const change of [
    '', 'incomplet', null, [], {}, { ...valid, schemaVersion: 2 }, { ...valid, requestedAfter: 1 },
    { ...valid, resumeAfter: 2, first: 3, count: 4 }, { ...valid, resumeAfter: '4' },
    { ...valid, first: 4 }, { ...valid, first: 5.5 }, { ...valid, last: 7 }, { ...valid, count: '2' },
    { ...valid, last: 4, count: 0 }, { ...valid, last: 5005, count: 5001 },
    { ...valid, resumeAfter: 4.5, first: 5.5, last: 6.5 },
    { ...valid, resumeAfter: Number.MAX_SAFE_INTEGER, first: 2 ** 53, last: 2 ** 53, count: 1 },
    { ...valid, generation: null }, { ...valid, generation: 'TEXTE_EXTERNE' },
    { ...valid, events: [{ title: 'TEXTE_EXTERNE' }] },
    ...[{ provider: 'gitlab' }, { host: 'autre.test' }, { repo: 'autre/app' }, { projectId: 23 }, { extra: 'inattendu' }]
      .map(change => ({ ...valid, target: { ...github, ...change } })),
  ]) {
    const result = await attempt(change)
    assert.equal(result.code, 'retention')
    assert.equal(result.knownThrough, undefined)
    assert.equal(result.ok, false)
    assert.equal(result.after, 2)
    assert.deepEqual(result.events, [])
    assert.equal(result.resumeAfter, undefined)
    assert.equal(result.generation, undefined)
    assert.doesNotMatch(JSON.stringify(result), /TEXTE_EXTERNE/)
  }
})

test('Relais GitLab · la reprise explicite garde chaque position et filtre la date sur toutes les pages', async () => {
  let time = now
  const { relay, client } = setup(gitlab, { maxEvents: 27, now: () => time })
  const since = new Date(now + 5000).toISOString()
  const expected = []
  for (let i = 1; i <= 30; i++) {
    // Une horloge en retrait produit aussi des événements anciens au milieu d’une page.
    time = now + (i === 12 || i === 29 ? 1 : i) * 1000
    const title = time < Date.parse(since) ? 'ANCIEN_TITRE_' + i : 'Ticket ' + i
    if (time >= Date.parse(since)) expected.push(title)
    assert.equal(sendGitlab(relay, issueHook({ id: i, iid: i, title }), 'livraison-' + i).status, 202)
  }
  const gap = await collectRepositoryHooks({ ...client, after: 1, since })
  assert.equal(gap.code, 'retention')
  assert.equal(gap.after, 1)
  assert.equal(gap.resumeAfter, 3)
  const first = await collectRepositoryHooks({ ...client, after: gap.resumeAfter, since, generation: gap.generation })
  assert.equal(first.hasMore, true)
  assert.equal(first.after, 28)
  const last = await collectRepositoryHooks({ ...client, after: first.after, since, generation: first.generation })
  assert.equal(last.hasMore, false)
  assert.equal(last.after, 30)
  assert.deepEqual([...first.events, ...last.events].map(event => event.title), expected)
  assert.doesNotMatch(JSON.stringify([gap, first, last]), /ANCIEN_TITRE/)
})

test('Relais · une reprise à zéro signale la purge même si la deuxième livraison est antérieure au suivi', async () => {
  let time = now + 1
  const { relay, client } = setup(gitlab, { maxEvents: 2, now: () => time })
  const since = new Date(now).toISOString()
  const push = i => sendGitlab(relay, issueHook({ id: i, iid: i, title: 'Ticket ' + i }), 'lot-' + i)
  assert.equal(push(1).status, 202)
  time = now - 1
  assert.equal(push(2).status, 202)
  const first = await collectRepositoryHooks({ ...client, since })
  assert.equal(first.after, 2)
  assert.deepEqual(first.events.map(e => e.title), ['Ticket 1'])
  const replay = { ...client, after: 0, since, generation: first.generation, knownThrough: first.after }
  const retained = await collectRepositoryHooks(replay)
  assert.deepEqual(retained.events.map(e => e.title), ['Ticket 1'])
  time = now + 2
  assert.equal(push(3).status, 202)
  const gap = await collectRepositoryHooks(replay)
  assert.equal(gap.code, 'retention')
  assert.equal(gap.resumeAfter, 1)
  const resumed = await collectRepositoryHooks({ ...replay, after: gap.resumeAfter })
  assert.deepEqual(resumed.events.map(e => e.title), ['Ticket 3'])
})

test('Relais · une date de réception invérifiable ne valide pas une reprise filtrée', async () => {
  const { relay, client } = setup(gitlab)
  assert.equal(sendGitlab(relay, issueHook(), 'historique').status, 202)
  const [event] = (await collectRepositoryHooks(client)).events
  for (const receivedAt of [undefined, 'date illisible', ['2026-03-01T10:00:00Z']]) {
    const result = await collectRepositoryHooks({ ...client, after: 1, since: new Date(now).toISOString(),
      fetchImpl: async () => Response.json({ schemaVersion: 1, target: gitlab,
        events: [{ ...event, receivedAt }], after: 2, hasMore: false }) })
    assert.equal(result.ok, false)
    assert.equal(result.after, 1)
    assert.doesNotMatch(JSON.stringify(result), /TITRE_MASQUÉ/)
  }
})

test('Relais · une suite non booléenne ou une identité de journal invalide interdit la reprise', async () => {
  const { relay, client } = setup()
  assert.equal(send(relay).status, 202)
  const { events, generation } = await collectRepositoryHooks(client)
  const partial = { schemaVersion: 1, target: github, events, after: 2 }
  for (const patch of [
    ...[null, 0, 'false', {}, []].map(hasMore => ({ hasMore })),
    { generation }, { generation: 'incorrecte', hasMore: false },
  ]) {
    const result = await collectRepositoryHooks({ ...client, after: 1,
      fetchImpl: async () => Response.json({ ...partial, ...patch }) })
    assert.equal(result.ok, false)
    assert.equal(result.after, 1)
    assert.deepEqual(result.events, [])
    assert.equal(result.generation, undefined)
  }
})

test('Relais · les signaux historiques non datés ne transmettent aucun texte et restent silencieux', async () => {
  const { client } = setup()
  const since = new Date(now).toISOString()
  const signal = { ...github, family: 'ci', type: 'pipeline', action: 'failed', id: '1', correlationKey: 'essai1',
    branch: 'BRANCHE_MASQUÉE', actor: 'ACTEUR_MASQUÉ', url: 'https://exemple.test/MASQUÉ' }
  const attempt = (event, after = 0) => collectRepositoryHooks({ ...client, after, since, fetchImpl: async () =>
    Response.json({ schemaVersion: 1, target: github, events: [event], after: after + 1 }) })
  for (const rejected of [await attempt({ ...signal, title: 'TITRE_MASQUÉ' }), await attempt(signal, 1)]) {
    assert.equal(rejected.ok, false)
    assert.deepEqual(rejected.events, [])
    assert.doesNotMatch(JSON.stringify(rejected), /MASQUÉ/)
  }
  const legacy = await attempt(signal)
  assert.equal(legacy.ok, true)
  assert.equal(legacy.after, 1)
  assert.doesNotMatch(JSON.stringify(legacy), /ACTEUR_MASQUÉ|exemple\.test/)
  const rule = repositoryRule({ preset: 'ci-incidents', delivery: 'inbox', branches: [signal.branch] })
  const journal = repositoryBatch({}, { events: legacy.events, coverage: {} }, rule, since, since)
  assert.doesNotMatch(JSON.stringify(journal), /MASQUÉ/)
  assert.equal(journal.decisions[0].matched, true)
  assert.equal(journal.decisions[0].delivery, 'observe')
  assert.deepEqual(journal.pending, [])
})

test('Relais · un numéro de position épuisé ou une génération corrompue ne réécrit pas le journal', async () => {
  const { relay, config } = setup()
  assert.equal(send(relay).status, 202)
  const state = JSON.parse(readFileSync(config.file, 'utf8'))
  for (const patch of [
    { after: Number.MAX_SAFE_INTEGER, records: [{ ...state.records[0], position: Number.MAX_SAFE_INTEGER }] },
    { generation: 'invalide' },
  ]) {
    const before = JSON.stringify({ ...state, ...patch })
    writeFileSync(config.file, before)
    assert.equal(send(relay, githubPayload(2), 'autre').status, 503)
    assert.equal(readFileSync(config.file, 'utf8'), before)
  }
})

test('Relais · un journal remplacé invalide le lecteur même si son compteur a rattrapé ou dépassé le précédent', async () => {
  const original = setup()
  assert.equal(send(original.relay).status, 202)
  const read = await collectRepositoryHooks(original.client)
  const replacement = setup(github, { maxEvents: 1 })
  for (let i = 0; i <= 3; i++) {
    if (i) assert.equal(send(replacement.relay, githubPayload(i + 10), 'autre-' + i).status, 202)
    // Journal vide, compteur égal, page disponible, puis lacune de rétention.
    const result = await collectRepositoryHooks({ ...replacement.client, after: read.after, generation: read.generation })
    assert.equal(result.code, 'reset')
    assert.equal(result.ok, false)
    assert.deepEqual(result.events, [])
    assert.equal(result.after, 1)
    assert.equal(result.resumeAfter, undefined)
    assert.equal(result.generation, undefined)
    assert.ok(!result.error.includes(read.generation))
  }
  const backwards = await collectRepositoryHooks({ ...replacement.client, after: 4 })
  assert.equal(backwards.code, 'reset')
  assert.equal(backwards.after, 4)
})

test('Relais · un journal historique reste intact en lecture et reçoit sa génération au prochain ajout', async () => {
  const { relay, client, config } = setup(github, { maxEvents: 2 })
  assert.deepEqual((await collectRepositoryHooks(client)).events, [])
  assert.equal(existsSync(config.file), false)
  for (let i = 1; i <= 3; i++) assert.equal(send(relay, githubPayload(i), 'id-' + i).status, 202)
  const state = JSON.parse(readFileSync(config.file, 'utf8'))
  delete state.generation
  const legacy = JSON.stringify(state)
  writeFileSync(config.file, legacy)
  const gap = await collectRepositoryHooks(client)
  assert.equal(gap.code, 'retention')
  assert.equal(gap.generation, undefined)
  assert.equal(gap.resumeAfter, 1)
  const old = await collectRepositoryHooks({ ...client, after: 1 })
  assert.equal(old.generation, undefined)
  assert.equal(old.after, 3)
  for (const after of [0, 1]) {
    const mismatch = await collectRepositoryHooks({ ...client, after, generation: 'f'.repeat(32) })
    assert.equal(mismatch.code, 'reset')
    assert.equal(mismatch.resumeAfter, undefined)
    assert.deepEqual(mismatch.events, [])
  }
  assert.equal(readFileSync(config.file, 'utf8'), legacy)
  assert.equal(send(relay, githubPayload(4), 'id-4').status, 202)
  const current = await collectRepositoryHooks({ ...client, after: old.after })
  assert.ok(/^[a-f0-9]{32}$/.test(current.generation))
  assert.equal(current.after, 4)
  const restarted = createRepositoryHookRelay(config)
  assert.equal(send(restarted, githubPayload(5), 'id-5').status, 202)
  const latest = await collectRepositoryHooks({ ...client, after: current.after, generation: current.generation })
  assert.equal(latest.generation, current.generation)
  assert.equal(latest.after, 5)
})

test('Le démarrage du relais ignore l’historique avant la création et garde les pages plus récentes', async () => {
  let time = now
  const { relay, client } = setup(github, { maxEvents: 28, now: () => time })
  for (let id = 1; id <= 31; id++) {
    time = now + id * 1000
    assert.equal(send(relay, githubPayload(id), 'livraison-' + id).status, 202)
  }
  const since = new Date(now + 6000).toISOString()
  const result = await collectRepositoryHooks({ ...client, since })
  assert.equal(result.ok, true)
  assert.equal(result.hasMore, true)
  assert.equal(result.after, 30)
  assert.equal(result.events[0].resourceId, '6')
  const last = await collectRepositoryHooks({ ...client, since, after: result.after })
  assert.equal(last.after, 31)
  assert.equal(last.hasMore, false)
  assert.deepEqual(last.events.map(e => e.resourceId), ['31'])
  const old = await collectRepositoryHooks({ ...client, since: new Date(now + 1000).toISOString() })
  assert.equal(old.after, 0)
  assert.match(old.error, /rétention/)
  const recent = await collectRepositoryHooks({ ...client, since: new Date(time + 1000).toISOString() })
  assert.equal(recent.after, 31)
  assert.deepEqual(recent.events, [])
  const wrongStart = async () => Response.json({ schemaVersion: 1, target: github, events: [], since: 'incorrect', from: 30, after: 30 })
  assert.equal((await collectRepositoryHooks({ ...client, since, fetchImpl: wrongStart })).ok, false)
  assert.equal((await collectRepositoryHooks({ ...client, after: 2, fetchImpl: wrongStart })).ok, false)
})

test('Un relais non sécurisé ou un lot d’une autre cible ne peut valider la position', async () => {
  const { client } = setup()
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return Response.json({ after: 12, events: [{ ...github, repo: 'other/app', id: 'foreign' }] })
  }
  assert.equal((await collectRepositoryHooks({ ...client, fetchImpl, endpoint: 'http://relais.example.org' })).ok, false)
  assert.equal(calls, 0)
  const rejected = await collectRepositoryHooks({ ...client, fetchImpl, after: 11 })
  assert.equal(calls, 1)
  assert.equal(rejected.after, 11)
  assert.equal(rejected.ok, false)
  assert.deepEqual(rejected.events, [])
})

test('Le serveur autonome reçoit et relit un événement uniquement sur une adresse de bouclage', async t => {
  const { config } = setup()
  const server = createHookServer(config)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const content = JSON.stringify(githubPayload())
  const response = await fetch(endpoint + '/hooks', {
    method: 'POST', body: content, headers: {
      'content-type': 'application/json', 'x-github-delivery': 'id-loopback', 'x-github-event': 'workflow_run',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(content).digest('hex'),
    },
  })
  assert.equal(response.status, 202)
  const read = await collectRepositoryHooks({ ...github, token, endpoint })
  assert.equal(read.events[0].action, 'failed')
  assert.equal(read.after, 1)
  assert.equal((await fetch(endpoint + '/events')).status, 401)
  assert.equal((await fetch(endpoint + '/session-superagent/state')).status, 404)
})

const gitlabProject = { id: 23, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' }

const deployment = { id: 15, ref: 'main', sha, environment: 'recette', url: 'https://api.github.com/repos/demo/app/deployments/15' }
const deploymentStatus = { id: 98, state: 'failure', created_at: '2026-03-01T09:55:00Z',
  deployment_url: deployment.url, url: deployment.url + '/statuses/98', log_url: 'https://github.com/demo/app/actions/runs/129' }

function sendDeploymentStatus(relay, parent, status) {
  return send(relay, { repository: githubPayload().repository, action: 'created', deployment: parent, deployment_status: status },
    'deploiement-98', { 'x-github-event': 'deployment_status' })
}

async function assertDeploymentReconciled(target, client, type, pages) {
  const rule = repositoryRule({ families: ['releases'], types: [type], actions: ['failed'], branches: ['main'], delivery: 'inbox' })
  const base = target === github ? 'repos/demo/app' : 'projects/demo%2Fapp'
  const project = target === github ? githubPayload().repository : gitlabProject
  const rest = await collectRepositoryEvents({
    ...target, families: rule.families, comparisonRule: rule, includeInitial: true, now,
    request: async path => ({ status: 200, data: path === base ? project : pages[path.slice(base.length).split('?')[0]] || [] }),
  })
  const hooks = await collectRepositoryHooks(client)
  const rows = rest.events.filter(event => event.type === type)
  assert.equal(rows.length, 1)
  assert.equal(hooks.events.length, 1)
  const [event] = hooks.events
  assert.deepEqual([event.type, event.branch, event.title, event.action], [type, 'main', 'recette', 'failed'])
  for (const key of ['branch', 'title', 'url', 'action', 'correlationKey']) assert.equal(rows[0][key], event[key], key)
  for (const events of [[event, ...rows], [...rows, event]]) {
    const journal = repositoryBatch({}, { ...rest, events }, rule, new Date(now).toISOString(), new Date(now - 1000).toISOString())
    assert.deepEqual(journal.pending.map(row => [row.type, row.branch, row.url]), [[type, 'main', event.url]])
    assert.equal(journal.duplicates, 1)
  }
  return event
}

test('GitHub rattache le statut signé à la branche, à la révision et au journal du déploiement', async () => {
  const { relay, client } = setup()
  assert.equal(sendDeploymentStatus(relay, deployment, deploymentStatus).status, 202)
  const event = await assertDeploymentReconciled(github, client, 'deploymentStatus', {
    '/deployments': [deployment], '/deployments/15/statuses': [deploymentStatus],
  })
  assert.deepEqual([event.resourceId, event.deploymentId, event.sha, event.url], ['98', '15', sha, deploymentStatus.log_url])
})

test('Un statut GitHub mal rattaché ne doit pas valider une livraison', async () => {
  const { relay, client } = setup()
  for (const [parent, status] of [
    [undefined, deploymentStatus],
    [deployment, { ...deploymentStatus, state: '' }],
    [deployment, { ...deploymentStatus, id: [98] }],
    [{ ...deployment, id: 19 }, deploymentStatus],
    [{ ...deployment, url: deployment.url + '2' }, deploymentStatus],
    [deployment, { ...deploymentStatus, id: 99 }],
    [deployment, { ...deploymentStatus, deployment_url: deployment.url.replace('demo/app', 'autre/app') }],
    [{ ...deployment, url: deployment.url + '2' }, { ...deploymentStatus, deployment_url: undefined }],
  ]) assert.equal(sendDeploymentStatus(relay, parent, status).status, 422)
  assert.deepEqual((await collectRepositoryHooks(client)).events, [])
  assert.equal(sendDeploymentStatus(relay, deployment, deploymentStatus).status, 202)
})

function gitlabDeploymentRelay() {
  const key = randomBytes(32)
  const { relay, client } = setup(gitlab, { secret: 'whsec_' + key.toString('base64') })
  const payload = {
    object_kind: 'deployment', project: gitlabProject, deployment_id: 15, status: 'failed',
    status_changed_at: '2026-03-01T09:55:00Z', ref: 'main', short_sha: sha.slice(0, 8),
    environment: 'recette', user: { username: 'alice' }, deployable_id: 796,
    deployable_url: gitlabProject.web_url + '/-/jobs/796',
  }
  const post = (id, fields = {}) => {
    const body = Buffer.from(JSON.stringify({ ...payload, ...fields }))
    return relay.post(signedGitlab(key, id, body, now / 1000), body).status
  }
  return { post, client, payload }
}

test('GitLab rapproche le SHA court du déploiement signé et son SHA complet malgré des horodatages différents', async () => {
  const { post, client, payload } = gitlabDeploymentRelay()
  assert.equal(post('deploiement-15'), 202)
  const event = await assertDeploymentReconciled(gitlab, client, 'deployment', {
    '/deployments': [{ id: 15, iid: 3, ref: 'main', sha, environment: { id: 9, name: 'recette' },
      status: 'failed', updated_at: '2026-03-01T09:55:02Z', deployable: { id: 796 }, user: payload.user }],
  })
  assert.deepEqual([event.resourceId, event.sha, event.actor, event.url], ['15', payload.short_sha, 'alice', payload.deployable_url])
})

test('GitLab refuse un déploiement sans identité ou état et respecte une tâche sans lien', async () => {
  const { post, client } = gitlabDeploymentRelay()
  for (const fields of [{ deployment_id: undefined }, { deployment_id: [15] }, { status: '' }]) {
    assert.equal(post('invalide', fields), 422)
  }
  assert.equal(post('sans-tache', { deployable_url: null }), 202)
  assert.equal(post('autre-cible', { deployment_id: 16, deployable_url: 'https://ailleurs.invalid/autre/-/jobs/91' }), 202)
  const { events } = await collectRepositoryHooks(client)
  assert.equal(events.length, 2)
  assert.equal(events[0].resourceId, '15')
  assert.doesNotMatch(events[0].url, /\/jobs\//)
  assert.equal(events[1].url, gitlabProject.web_url + '/-/jobs/796')
})

test('Deux approbateurs du même déploiement GitLab restent distincts et le commentaire reste privé', async () => {
  const { post, client } = gitlabDeploymentRelay()
  assert.equal(post('contradiction', { status: 'approved', approval: { status: 'rejected' } }), 422)
  for (const [id, username, status] of [[1, 'marie', 'approved'], [2, 'sam', 'approved'], [3, 'sam', 'rejected']]) {
    assert.equal(post('decision-' + id, { status, approver: { username }, approval: { id, status, comment: 'texte privé' } }), 202)
  }
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(event => [event.actor, event.action]), [['marie', 'approved'], ['sam', 'approved'], ['sam', 'rejected']])
  assert.equal(new Set(events.map(event => event.correlationKey)).size, 3)
  assert.doesNotMatch(JSON.stringify(events), /texte privé/)
})

function gitlabJob(overrides = {}) {
  return {
    object_kind: 'build', project_id: 23, project_name: 'demo/app',
    repository: { homepage: gitlabProject.web_url, git_http_url: gitlabProject.web_url + '.git' },
    build_id: 1977, pipeline_id: 2366, build_name: 'Tests', build_stage: 'test', build_status: 'failed',
    build_created_at: '2026-03-01T09:00:00Z', build_finished_at: '2026-03-01T09:01:00Z',
    build_status_changed_at_iso: '2026-03-01T09:01:02Z', retries_count: 2,
    ref: 'main', sha: 'abc123', commit: { id: 2366, sha: 'abc123', message: 'information confidentielle' },
    ...overrides,
  }
}

function sendGitlab(relay, data, id) {
  return relay.post({ 'idempotency-key': id, 'x-gitlab-token': secret }, Buffer.from(JSON.stringify(data)))
}

for (const target of [github, gitlab]) {
  test(target.provider + ' · le relais redémarré distingue un retour aux relecteurs initiaux d’une répétition', async () => {
    const gl = target === gitlab
    const { client, config } = setup(target)
    const project = gl ? gitlabProject : githubPayload().repository
    const at = new Date(now).toISOString()
    const row = { id: 8, updated_at: at, title: 'Revue', ...(gl ? { iid: 42 } : { number: 42 }) }
    const reviewers = ids => ids.map(id => ({ id, [gl ? 'username' : 'login']: 'lecteur-privé-' + id }))
    const accept = (ids, delivery, top = false) => {
      const relay = createRepositoryHookRelay(config)
      return gl ? sendGitlab(relay, { object_kind: 'merge_request', project,
        object_attributes: { ...row, action: 'update', ...(!top && { reviewer_ids: ids }) },
        ...(top && { reviewers: reviewers(ids) }) }, delivery).status
        : send(relay, { repository: project, action: 'edited', pull_request: { ...row, requested_reviewers: reviewers(ids) } },
          delivery, { 'x-github-event': 'pull_request' }).status
    }
    assert.equal(accept([3, 5], 'initial'), 202)
    assert.equal(accept([3, 7], 'modification', true), 202)
    assert.equal(accept([3, 5], 'retour'), 202)
    assert.equal(accept([3, 5], 'copie'), 200)
    assert.equal(readFileSync(config.file, 'utf8').includes('lecteur-privé-'), false)
    const hooks = await collectRepositoryHooks(client)
    assert.equal(hooks.events.length, 3)
    const rest = []
    let state
    for (const ids of [[], [5, 3], [7, 3], [5, 3]]) {
      const result = await collectRepositoryEvents({ ...target, families: ['reviews'], state, now,
        request: async path => ({ status: 200, data: path.includes(gl ? '/merge_requests?' : '/pulls?')
          ? [{ ...row, [gl ? 'reviewers' : 'requested_reviewers']: reviewers(ids) }]
          : path.includes('/approvals') ? { approved_by: [] } : path.includes('/reviews') ? [] : project }) })
      rest.push(...result.events)
      state = result.state
    }
    assert.deepEqual(rest.map(contributionDetails), hooks.events.map(contributionDetails))
    const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox' })
    for (const sources of [[rest, hooks.events], [hooks.events, rest]]) {
      let journal = {}
      for (const events of sources) journal = repositoryBatch(structuredClone(journal), { events, coverage: {} }, rule, at)
      assert.equal(journal.pending.length, 3)
      assert.equal(journal.duplicates, 3)
    }
  })
}

test('GitLab · l’exclusion du déclencheur du pipeline ne dépend pas de l’ordre des sources', async () => {
  const at = new Date(now).toISOString()
  const pipeline = { id: 2366, ref: 'main', source: 'push', sha: 'abc123', status: 'failed', updated_at: at }
  const rule = repositoryRule({ preset: 'ci-incidents', delivery: 'notify', excludeActors: ['automate'] })
  const rest = await collectRepositoryEvents({ ...gitlab, families: rule.families, includeInitial: true, now,
    request: async path => ({ status: 200, data: path.includes('/jobs?') || path.includes('source=parent_pipeline')
      ? [] : path.includes('/pipelines?') ? [pipeline] : gitlabProject }) })
  assert.equal(rest.events.length, 1)
  assert.equal(rest.events[0].actor, '')
  const batch = (journal, events) => repositoryBatch(journal, { events, coverage: {} }, rule, at, at)
  for (const username of ['automate', 'alice']) {
    const { relay, client } = setup(gitlab)
    assert.equal(sendGitlab(relay, { object_kind: 'pipeline', project: gitlabProject,
      object_attributes: pipeline, user: { username } }, 'pipeline-1').status, 202)
    const hooks = await collectRepositoryHooks(client)
    assert.equal(hooks.events[0].correlationKey, rest.events[0].correlationKey)
    for (const [first, second] of [[rest.events, hooks.events], [hooks.events, rest.events]]) {
      const start = batch({}, first)
      const end = batch(JSON.parse(JSON.stringify(start)), second)
      assert.deepEqual(end.pending.map(e => e.actor), username === 'automate' ? [] : ['alice'])
      assert.equal(end.decisions.length, 1)
      if (username === 'automate') assert.equal(end.decisions[0].reason, 'Auteur exclu.')
    }
  }
})

test('GitLab rapproche une tâche build du sondage et distingue les transitions et nouvelles tentatives', async () => {
  const { relay, client, config } = setup(gitlab)
  assert.equal(sendGitlab(relay, gitlabJob(), 'job-1').status, 202)
  assert.equal(sendGitlab(relay, gitlabJob(), 'job-replay').status, 200)
  assert.equal(sendGitlab(relay, gitlabJob({ build_status: 'running' }), 'job-running').status, 202)
  assert.equal(sendGitlab(relay, gitlabJob({ build_id: 1999 }), 'job-retry').status, 202)
  const pipeline = { id: 2366, ref: 'main', source: 'push', sha: 'abc123', status: 'failed' }
  assert.equal(sendGitlab(relay, { object_kind: 'pipeline', project: gitlabProject,
    object_attributes: pipeline, builds: [{ id: 1999, status: 'failed' }] }, 'pipeline-1').status, 202)
  const result = await collectRepositoryHooks(client)
  const [failed, running, retried, failedPipeline] = result.events
  assert.deepEqual([failed.type, failed.status, failed.title, failed.branch, failed.sha, failed.pipelineId],
    ['job', 'failed', 'Tests', 'main', 'abc123', '2366'])
  assert.equal(failed.at, '2026-03-01T09:01:02.000Z')
  assert.equal(failed.url, gitlabProject.web_url + '/-/jobs/1977')
  assert.equal(failedPipeline.jobUrl, retried.url)
  assert.notEqual(failed.correlationKey, running.correlationKey)
  assert.notEqual(failed.correlationKey, retried.correlationKey)
  assert.ok(!readFileSync(config.file, 'utf8').includes('information confidentielle'))
  const collected = await collectRepositoryEvents({
    ...gitlab, families: ['ci'], includeInitial: true, request: async path => ({ status: 200, data:
      path.includes('/jobs?') ? [{ id: 1977, status: 'failed', pipeline: { id: 2366 }, name: 'Tests', commit: { id: 'abc123' } }]
        : path.includes('source=parent_pipeline') ? [] : path.includes('/pipelines?') ? [pipeline] : gitlabProject }),
  })
  assert.equal(collected.events.find(e => e.type === 'job')?.correlationKey, failed.correlationKey)
  assert.equal(collected.events.find(e => e.type === 'pipeline')?.jobUrl, failed.url)
})

test('Un pipeline reçu par webhook GitLab ne reprend le nom source que pour une MR concordante', async () => {
  const { relay, client } = setup(gitlab)
  const ref = 'refs/merge-requests/7/head'
  const sha = 'e'.repeat(40)
  for (const id of [1, 2]) {
    assert.equal(sendGitlab(relay, { object_kind: 'pipeline', project: gitlabProject,
      object_attributes: { id, ref, sha, status: 'failed' },
      merge_request: { iid: id === 1 ? 7 : 8, target_project_id: gitlabProject.id, source_project_id: gitlabProject.id,
        source_branch: 'essais/recette', last_commit: { id: sha } } }, 'pipeline-mr-' + id).status, 202)
  }
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(e => [e.branch, e.nativeBranch]), [['essais/recette', ref], [ref, undefined]])
})

test('Un job GitLab sans bloc project doit prouver l’identité, le chemin et l’hôte dans les champs dédiés', async () => {
  const { relay, client } = setup(gitlab)
  for (const change of [
    { project_id: 24 }, { project_id: undefined }, { repository: {} },
    { repository: { homepage: 'https://gitlab.example.org/demo/other' } },
    { repository: { homepage: 'https://gitlab.example.org.evil.invalid/demo/app' } },
    { repository: { homepage: 'https://intrus@gitlab.example.org/demo/app' } },
    { project: { ...gitlabProject, id: 71 } },
  ]) assert.equal(sendGitlab(relay, gitlabJob(change), 'bad-target').status, 403)
  for (const change of [{ build_id: undefined }, { pipeline_id: '../other' }, { build_status: '' }]) {
    assert.equal(sendGitlab(relay, gitlabJob(change), 'bad-job').status, 422)
  }
  assert.deepEqual((await collectRepositoryHooks(client)).events, [])
  const legacy = gitlabJob({ pipeline_id: undefined, sha: undefined, build_status_changed_at_iso: undefined })
  assert.equal(sendGitlab(relay, legacy, 'older-job').status, 202)
  const [event] = (await collectRepositoryHooks(client)).events
  assert.equal(event.pipelineId, '2366')
  assert.equal(event.sha, 'abc123')
  assert.equal(event.at, '2026-03-01T09:01:00.000Z')
})

for (const target of [github, gitlab]) {
  test(target.provider + ' rapproche les publications et les éditions dans les deux ordres, sans confondre un retour au texte précédent', async () => {
    const { relay, client, config } = setup(target)
    const gl = target === gitlab
    const at = new Date(now).toISOString()
    const base = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
    const project = gl ? gitlabProject : githubPayload().repository
    const rule = repositoryRule({ families: ['releases'], types: ['release'], delivery: 'inbox' })
    let state
    const rest = []
    for (const [i, note] of ['Première version', 'Ancienne note', 'Nouvelle note', 'Ancienne note'].entries()) {
      const row = { tag_name: 'v1', name: 'Version 1', created_at: at, ...(gl
        ? { description: note, released_at: at } : { body: note, id: 45, published_at: at, draft: false }) }
      const post = delivery => gl
        ? sendGitlab(relay, { object_kind: 'release', project, ...row, tag: row.tag_name, id: 45,
            action: i === 0 ? 'create' : 'update' }, delivery)
        : send(relay, { repository: project, release: row, action: i === 0 ? 'created' : 'edited' },
            delivery, { 'x-github-event': 'release' })
      assert.equal(post('version-' + i).status, 202)
      assert.equal(post('copie-' + i).status, 200)
      const result = await collectRepositoryEvents({
        ...target, families: rule.families, comparisonRule: rule, includeInitial: true, state, now,
        request: async path => ({ status: 200, data: path === base ? project : [row] }),
      })
      state = result.state
      assert.equal(result.events.length, 1)
      rest.push(result.events[0])
    }
    const hooks = await collectRepositoryHooks(client)
    assert.equal(hooks.events.length, 4)
    assert.equal(readFileSync(config.file, 'utf8').includes('Ancienne note'), false)
    assert.deepEqual(hooks.events.map(e => e.correlationKey), rest.map(e => e.correlationKey))
    for (const [actions, expected] of [[['published'], 1], [['created'], 1], [['edited'], 3], [['updated'], 3], [[], 4]]) {
      const filter = repositoryRule({ ...rule, actions })
      for (const [first, second] of [[hooks.events, rest], [rest, hooks.events]]) {
        const batch = (journal, events) => repositoryBatch(journal, { events, coverage: {} }, filter, at, at)
        const journal = batch(JSON.parse(JSON.stringify(batch({}, first))), second)
        assert.equal(journal.pending.length, expected)
        assert.equal(journal.duplicates, 4)
        assert.equal(journal.decisions.length, 4)
      }
    }
  })
}

test('GitLab rapproche le webhook de programmation et attend la preuve REST après avancement de la parution', async () => {
  const { relay, client } = setup(gitlab)
  const at = n => new Date(now + n * 1000).toISOString()
  const row = { tag_name: 'v3', created_at: at(-3), name: 'Version 3', released_at: at(50) }
  const receive = action => sendGitlab(relay, { object_kind: 'release', project: gitlabProject, id: 45,
    tag: row.tag_name, name: row.name, released_at: row.released_at, created_at: row.created_at, action }, action)
  const rule = repositoryRule({ families: ['releases'], types: ['release'], actions: ['published'], delivery: 'inbox' })
  const poll = (state, n) => collectRepositoryEvents({
    ...gitlab, families: rule.families, comparisonRule: rule, state, includeInitial: true, now: Date.parse(at(n)),
    request: async path => ({ status: 200, data: path.includes('/releases?') ? [row] : gitlabProject }),
  })
  assert.equal(receive('create').status, 202)
  const planned = await poll({}, 0)
  row.released_at = at(-1)
  assert.equal(receive('update').status, 202)
  const published = await poll(planned.state, 1)
  const { events } = await collectRepositoryHooks(client)
  assert.deepEqual(events.map(e => [e.action, e.status]), [['created', 'upcoming'], ['edited', '']])
  assert.deepEqual(published.events.map(e => [e.action, e.at]), [['published', at(-1)]])
  assert.deepEqual(events.map(e => e.correlationKey), [planned, published].map(r => r.events[0].correlationKey))
  const batch = (journal, events) => repositoryBatch(journal, { events, coverage: {} }, rule, at(1), at(-5))
  for (const first of [true, false]) {
    const start = batch({}, first ? [events[0], ...planned.events] : [...planned.events, events[0]])
    assert.deepEqual(start.pending, [])
    const next = batch(start, first ? [events[1]] : published.events)
    if (first) assert.deepEqual(next.pending, [])
    const end = batch(JSON.parse(JSON.stringify(next)), first ? published.events : [events[1]])
    assert.deepEqual(end.pending.map(e => e.action), ['published'])
    assert.equal(end.duplicates, 2)
  }
  row.description = 'Après parution'
  assert.deepEqual((await poll(published.state, 2)).events.map(e => e.action), ['updated'])
})

test('GitLab attend l’auteur de la parution avant de lever les exclusions de personnes et de robots', async () => {
  const { relay, client } = setup(gitlab)
  const at = new Date(now).toISOString()
  const row = { name: 'Version 1', created_at: at, released_at: at }
  assert.equal(sendGitlab(relay, { ...row, project: gitlabProject, object_kind: 'release',
    id: 45, tag: 'v1', action: 'create' }, 'edition-1').status, 202)
  const hooks = await collectRepositoryHooks(client)
  for (const [filters, author, expected] of [
    [{ excludeActors: ['alice'] }, { username: 'alice' }, 0],
    [{ bots: false }, { username: 'robot', bot: true }, 0],
    [{ excludeActors: ['alice'] }, { username: 'bob' }, 1],
  ]) {
    const rule = repositoryRule({ families: ['releases'], types: ['release'], delivery: 'inbox', ...filters })
    const rest = await collectRepositoryEvents({ ...gitlab, families: rule.families, comparisonRule: rule, includeInitial: true, now,
      request: async path => ({ status: 200, data: path.includes('/releases?') ? [{ ...row, tag_name: 'v1', author }] : gitlabProject }) })
    const batch = (journal, events) => repositoryBatch(journal, { events, coverage: {} }, rule, at, at)
    assert.deepEqual(batch({}, hooks.events).pending, [])
    for (const events of [[...hooks.events, ...rest.events], [...rest.events, ...hooks.events]]) {
      assert.equal(batch({}, events).pending.length, expected)
    }
  }
})

test('GitHub rapproche le retour en brouillon, une édition puis la republication malgré une date antérieure', async () => {
  const { relay, client } = setup()
  const at = n => new Date(now + n * 1000).toISOString()
  const row = { id: 45, tag_name: 'v3', draft: false, created_at: at(-15), published_at: at(-10) }
  const rule = repositoryRule({ families: ['releases'], types: ['release'], delivery: 'notify' })
  const poll = state => collectRepositoryEvents({ ...github, families: rule.families, comparisonRule: rule, state, now,
    request: async path => ({ status: 200, data: path.includes('/releases?') ? [row] : githubPayload().repository }) })
  let { state } = await poll()
  const rest = []
  for (const [action, edit] of [['unpublished', { draft: true, published_at: null }],
    ['edited', { body: 'Révision' }], ['published', { draft: false, published_at: at(0) }]]) {
    Object.assign(row, edit)
    assert.equal(send(relay, { repository: githubPayload().repository, release: row, action },
      action, { 'x-github-event': 'release' }).status, 202)
    const result = await poll(state)
    state = JSON.parse(JSON.stringify(result.state))
    rest.push(...result.events)
  }
  assert.deepEqual(rest.map(e => [e.action, e.status, e.at]), [
    ['unpublished', 'draft', at(0)], ['updated', 'draft', at(0)], ['published', '', at(0)],
  ])
  const hooks = await collectRepositoryHooks(client)
  assert.deepEqual(hooks.events.map(e => e.correlationKey), rest.map(e => e.correlationKey))
  for (const events of [[...hooks.events, ...rest], [...rest, ...hooks.events]]) {
    const onlyPublished = repositoryRule({ ...rule, actions: ['published'] })
    const batch = filter => repositoryBatch({}, { events, coverage: {} }, filter, at(0), at(-20))
    assert.equal(batch(rule).pending.length, 3)
    assert.deepEqual(batch(onlyPublished).pending.map(e => e.action), ['published'])
  }
  assert.deepEqual((await poll(state)).events, [])
})

test('GitHub ne confond pas la création d’un brouillon avec une publication', async () => {
  const { relay, client } = setup()
  const release = { id: 45, tag_name: 'v1', draft: true }
  assert.equal(send(relay, { repository: githubPayload().repository, release, action: 'created' },
    'brouillon', { 'x-github-event': 'release' }).status, 202)
  const hooks = await collectRepositoryHooks(client)
  const rule = repositoryRule({ families: ['releases'], actions: ['published'], delivery: 'notify' })
  const at = new Date(now).toISOString()
  const journal = repositoryBatch({}, { ...hooks, coverage: {} }, rule, at, at)
  assert.deepEqual(journal.decisions.map(e => e.action), ['created'])
  assert.deepEqual(journal.pending, [])
})

test('Les paquets et les fils de revue passent, les alertes privées restent hors du relais commun', async () => {
  const { relay, client } = setup()
  const sendKind = (kind, body) => send(relay, { repository: githubPayload().repository, ...body }, kind, { 'x-github-event': kind })
  assert.equal(sendKind('pull_request_review_thread', {
    action: 'resolved', thread: { id: 'thread-21' }, pull_request: { number: 7 },
  }).status, 202)
  assert.equal(sendKind('registry_package', { action: 'published', registry_package: { id: 2, name: 'app' } }).status, 202)
  assert.equal(sendKind('secret_scanning_alert', { action: 'created', alert: { secret: 'ne pas conserver' } }).status, 200)
  const result = await collectRepositoryHooks(client)
  assert.deepEqual(result.events.map(event => [event.family, event.action]), [
    ['comments', 'resolved'], ['releases', 'published'],
  ])
  assert.equal(result.events[0].number, 7)
  assert.ok(!JSON.stringify(result).includes('ne pas conserver'))
  const gl = setup(gitlab)
  for (const object_kind of ['milestone', 'feature_flag', 'vulnerability', 'access_token']) {
    assert.equal(sendGitlab(gl.relay, { object_kind, project: gitlabProject,
      object_attributes: { id: 12, action: 'update', name: 'information privée' } }, object_kind).status, object_kind === 'vulnerability' ? 200 : 202)
  }
  const received = await collectRepositoryHooks(gl.client)
  assert.deepEqual(received.events.map(e => e.family), ['issues', 'activity', 'activity'])
  assert.ok(!JSON.stringify(received).includes('information privée'))
})

const issueHook = (attrs = {}, changes = {}) => ({
  object_kind: 'issue', project: gitlabProject, user: { username: 'camille' },
  object_attributes: { id: 8, iid: 42, title: 'TITRE_MASQUÉ', action: 'open', confidential: false, ...attrs },
  ...changes,
})

for (const kind of ['issue', 'work_item']) {
  for (const [label, row, change, header] of [
    ['attribut', { confidential: true }],
    ['attribut manquant', { confidential: undefined }],
    ['attribut ambigu', { confidential: 'false' }],
    ['événement', {}, { event_type: 'confidential_issue' }],
    ['marqueur externe', {}, { confidential: true }],
    ['parent', {}, { issue: { confidential: true } }],
    ['changement', {}, { changes: { confidential: { current: true } } }],
    ['en-tête', {}, {}, 'Confidential Issue Hook'],
  ]) {
    test('Relais GitLab · ' + kind + ' · écarter le ticket avant stockage · ' + label, async () => {
      const { relay, client, config } = setup(gitlab)
      const data = issueHook(row, { object_kind: kind, ...change })
      const headers = { 'x-gitlab-token': secret, 'webhook-id': 'test-1', 'x-gitlab-event': header || 'Issue Hook' }
      const raw = Buffer.from(JSON.stringify(data))
      assert.equal(relay.post({ ...headers, 'x-gitlab-token': 'invalide' }, raw).status, 401)
      assert.equal(sendGitlab(relay, { ...data, project_id: 98 }, 'autre').status, 403)
      assert.equal(relay.post(headers, raw).status, 200)
      assert.equal(existsSync(config.file), false)
      assert.equal((await collectRepositoryHooks(client)).after, 0)
      const open = issueHook({ id: 9, iid: 43, title: 'Ticket visible' }, { object_kind: kind })
      assert.equal(sendGitlab(relay, open, 'test-1').status, 202)
      assert.equal(sendGitlab(relay, open, 'test-1').status, 200)
      const result = await collectRepositoryHooks(client)
      assert.equal(result.after, 1)
      assert.deepEqual(result.events.map(event => event.title), ['Ticket visible'])
      assert.doesNotMatch(readFileSync(config.file, 'utf8'), /TITRE_MASQUÉ/)
    })
  }
}

test('GitLab · un type confidentiel authentifié ne laisse aucune position dans le relais', async () => {
  const { relay, client, config } = setup(gitlab)
  for (const object_kind of ['confidential_issue', 'confidential_work_item', 'confidential_note']) {
    assert.equal(sendGitlab(relay, issueHook({}, { object_kind }), 'essai-' + object_kind).status, 200)
  }
  assert.equal(existsSync(config.file), false)
  assert.equal((await collectRepositoryHooks(client)).after, 0)
})

test('Relais GitLab · les anciens tickets sans preuve de visibilité ne traversent ni le serveur ni le client', async () => {
  const { relay, client, config } = setup(gitlab)
  assert.equal(sendGitlab(relay, issueHook(), 'historique').status, 202)
  const state = JSON.parse(readFileSync(config.file, 'utf8'))
  const old = state.records[0].event
  delete old.projectVisible
  old.actor = 'ACTEUR_MASQUÉ'
  old.labels = ['ÉTIQUETTE_MASQUÉE']
  writeFileSync(config.file, JSON.stringify(state))
  const next = issueHook({ id: 9, iid: 43, title: 'Ticket visible' })
  assert.equal(sendGitlab(relay, next, 'suivant').status, 202)
  const page = relay.get(new URLSearchParams({ ...gitlab, after: 0 }), 'Bearer ' + token).data
  assert.equal(page.after, 2)
  assert.equal(page.events.length, 2)
  assert.doesNotMatch(JSON.stringify(page), /MASQUÉ/)
  for (const first of [page.events[0], old, { ...old, projectVisible: true, confidential: true }]) {
    const result = await collectRepositoryHooks({ ...client, fetchImpl: async () => Response.json({
      ...page, events: [first, page.events[1]],
    }) })
    assert.equal(result.ok, true)
    assert.equal(result.after, 2)
    assert.deepEqual(result.events.map(event => event.title), ['Ticket visible'])
    assert.doesNotMatch(JSON.stringify(result), /MASQUÉ/)
    assert.equal(result.visibilityUnknown, true)
  }
  const last = await collectRepositoryHooks({ ...client, after: 1 })
  assert.deepEqual(last.events.map(event => event.title), ['Ticket visible'])
  assert.equal(last.visibilityUnknown, undefined)
  const rule = repositoryRule({ families: ['issues'], delivery: 'inbox' })
  const journal = repositoryBatch({}, { events: [old, page.events[1]], coverage: {} }, rule, new Date(now).toISOString())
  assert.deepEqual(journal.pending.map(row => row.title), ['Ticket visible'])
  assert.doesNotMatch(JSON.stringify(journal), /MASQUÉ/)
})

async function localRelay(t, options) {
  const { config, relay } = setup(github, options)
  const server = createHookServer(config)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const head = async (after, params = {}, headers = {}) => {
    const query = new URLSearchParams({ ...github, after, ...params })
    const res = await fetch(endpoint + '/events?' + query, {
      method: 'HEAD', headers: { authorization: 'Bearer ' + token, ...headers },
    })
    assert.equal(await res.text(), '')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('content-length'), null)
    assert.equal(res.headers.has('x-superagent-generation'), false)
    return [res.status, res.headers.get('x-superagent-events')]
  }
  return { config, relay, head, client: { ...github, endpoint, token } }
}

test('Présence du relais · authentification et cible avant consultation du journal', async t => {
  const { config, head } = await localRelay(t)
  writeFileSync(config.file, 'invalide')
  assert.deepEqual(await head(0, {}, { authorization: '' }), [401, null])
  for (const params of [{ host: 'autre.test' }, { repo: 'autre/app' }, { projectId: 99 }, { provider: 'gitlab' }]) {
    assert.deepEqual(await head(0, params), [403, null])
  }
  for (const bad of ['-1', '1e2', '1.1', '9007199254740993']) assert.deepEqual(await head(bad), [400, null])
  assert.deepEqual(await head(0, { since: 'incorrect' }), [400, null])
  assert.deepEqual(await head(0), [503, null])
})

test('Présence du relais · un HEAD sans corps ne consomme ni ne confirme aucun événement', async t => {
  const { relay, head, client, config } = await localRelay(t)
  const empty = await collectRepositoryHooks(client)
  assert.equal(empty.probe, true)
  assert.deepEqual(await head(0), [200, 'idle'])
  assert.equal(existsSync(config.file), false)
  assert.equal(send(relay).status, 202)
  const snapshot = readFileSync(config.file)
  for (let i = 0; i < 2; i++) assert.deepEqual(await head(0), [200, 'pending'])
  const batch = await collectRepositoryHooks(client)
  assert.equal(batch.events.length, 1)
  assert.equal(batch.after, 1)
  assert.deepEqual(await head(1, {}, { 'x-superagent-generation': batch.generation }), [200, 'idle'])
  assert.deepEqual(await head(2), [409, null])
  assert.deepEqual(await head(1, {}, { 'x-superagent-generation': 'incorrect' }), [400, null])
  assert.deepEqual(await head(1, {}, { 'x-superagent-generation': 'a'.repeat(32) }), [409, null])
  assert.deepEqual(readFileSync(config.file), snapshot)
  assert.equal(send(relay, githubPayload(2), 'autre').status, 202)
  assert.deepEqual(await head(1), [200, 'pending'])
  writeFileSync(config.file, '{')
  assert.deepEqual(await head(1), [503, null])
})

test('Présence du relais · la rétention ne livre ni les bornes ni les données par HEAD', async t => {
  const { relay, head, client } = await localRelay(t, { maxEvents: 1 })
  assert.equal(send(relay).status, 202)
  assert.equal(send(relay, githubPayload(3), 'suivante').status, 202)
  assert.deepEqual(await head(0), [410, null])
  assert.deepEqual(await head(1), [200, 'pending'])
  assert.equal((await collectRepositoryHooks(client)).resumeAfter, 1)
  assert.deepEqual(await head(0), [410, null])
})

test('Présence du relais · le quota des sondes laisse passer les lectures ordinaires', async t => {
  const { head, client } = await localRelay(t)
  const stamp = Date.now()
  t.mock.method(Date, 'now', () => stamp)
  for (let i = 0; i < 300; i++) assert.deepEqual(await head(0), [200, 'idle'])
  assert.deepEqual(await head(0), [429, null])
  assert.equal((await collectRepositoryHooks(client)).ok, true)
})

test('Présence du relais · aucune redirection, seul le signal explicite accélère une collecte', async () => {
  const { probeRepositoryHooks } = await import('../lib/repository-webhooks.js')
  const seen = []
  const probe = (status, header, extra = {}) => probeRepositoryHooks({
    ...github, token, endpoint: 'https://relais.exemple.test/api/', after: 12, generation: 'c'.repeat(32),
    fetchImpl: async (url, opts) => {
      seen.push({ url, opts })
      return new Response(null, { status, headers: { 'x-superagent-events': header, 'retry-after': '71' } })
    }, ...extra,
  })
  assert.equal((await probe(200, 'pending')).pending, true)
  assert.equal((await probe(200, 'idle')).pending, false)
  for (const code of [301, 401, 403, 404, 405, 409, 410, 429, 500]) assert.equal((await probe(code, 'pending')).pending, false)
  assert.equal((await probe(429, 'pending')).waitMs, 71000)
  assert.equal((await probe(200, 'pending, idle')).pending, false)
  const { url, opts } = seen[0]
  assert.equal(opts.redirect, 'error')
  assert.equal(opts.method, 'HEAD')
  assert.equal(opts.headers.authorization, 'Bearer ' + token)
  assert.equal(opts.headers['x-superagent-generation'], 'c'.repeat(32))
  assert.equal(new URL(url).pathname, '/api/events')
  assert.equal(new URL(url).searchParams.get('after'), '12')
  assert.equal(url.includes(token), false)
  const count = seen.length
  for (const bad of [{ endpoint: 'http://exemple.test' }, { endpoint: 'https://a@b.test' }, { token: '' },
    { after: -1 }, { generation: 'non valide' }, { projectId: '' }]) {
    assert.equal((await probe(200, 'pending', bad)).pending, false)
  }
  assert.equal(seen.length, count)
})

test('Présence du relais · paramètres répétés ou incompatibles refusés avant la lecture', () => {
  const { relay } = setup()
  for (const [key, value] of Object.entries({ ...github, after: 0, since: new Date(now).toISOString() })) {
    const params = new URLSearchParams({ ...github, after: 0, since: new Date(now).toISOString() })
    params.append(key, value)
    assert.equal(relay.get(params, 'Bearer ' + token).status, 400, key)
    params.delete('since')
    if (key !== 'since') assert.equal(relay.head(params, 'Bearer ' + token).status, 400, key)
  }
})

test('Présence du relais · délai fini et diagnostics locaux conservés avant toute requête', async () => {
  const { probeRepositoryHooks } = await import('../lib/repository-webhooks.js')
  const { client } = setup()
  for (const value of ['9'.repeat(320), '4000000', 'invalide']) {
    const result = await probeRepositoryHooks({ ...client, after: 0, fetchImpl: async () =>
      new Response(null, { status: 429, headers: { 'Retry-After': value } }) })
    assert.ok(result.waitMs >= 60000 && result.waitMs <= 86400000)
  }
  assert.equal((await collectRepositoryHooks({ ...client, after: -1 })).error, 'Configuration du relais invalide.')
  assert.equal((await collectRepositoryHooks({ ...client, since: 'incorrect' })).error, 'Date de début du relais invalide.')
})

for (const status of [429, 503]) {
  test('Relais · respecter le délai HTTP ' + status + ' sans avancer le journal ni conserver les identifiants', async () => {
    const { client } = setup()
    const base = Date.now()
    const deadline = new Date(base + 113000).toUTCString()
    const wait = status === 429 ? '113' : deadline
    let calls = 0
    const fetchImpl = async () => {
      calls++
      return new Response(null, { status, headers: { 'Retry-After': wait } })
    }
    const request = { ...client, after: 12, fetchImpl }
    const first = await collectRepositoryHooks(request)
    assert.equal(first.ok, false)
    assert.equal(first.after, 12)
    assert.equal(first.hookRetry.status, status)
    assert.ok(first.hookRetry.until >= (status === 429 ? base + 113000 : Date.parse(deadline)))
    assert.equal(JSON.stringify(first).includes(token), false)
    assert.equal(JSON.stringify(first).includes('relais.example.org'), false)
    const hookRetry = JSON.parse(JSON.stringify(first.hookRetry))
    const deferred = await collectRepositoryHooks({ ...request, endpoint: client.endpoint + '/', after: 9, hookRetry })
    assert.equal(calls, 1)
    assert.deepEqual(deferred.hookRetry, hookRetry)
    assert.deepEqual(deferred.events, [])
    assert.equal(deferred.after, 9)
    assert.match(deferred.error, /reportée/)
    await collectRepositoryHooks({ ...request, hookRetry, endpoint: client.endpoint + '/autre' })
    await collectRepositoryHooks({ ...request, hookRetry, projectId: '24' })
    assert.equal(calls, 3)
    const done = await collectRepositoryHooks({ ...request, hookRetry: { ...hookRetry, until: Date.now() - 1 },
      fetchImpl: async () => {
        calls++
        return Response.json({ schemaVersion: 1, target: github, events: [], after: 12 })
      } })
    assert.equal(calls, 4)
    assert.equal(done.ok, true)
    assert.equal(done.hookRetry, undefined)
  })
}

test('Relais · un quota sans date exploitable diffère la lecture, une panne sans consigne laisse le rythme habituel', async () => {
  const { client } = setup()
  for (const [status, value, expected] of [[429, '', 60000], [429, '-1', 60000], [429, '1.5', 60000],
    [429, '9999999999999999999999', 86400000], [503, '', 0], [503, 'invalide', 0], [403, '60', 0]]) {
    const base = Date.now()
    const result = await collectRepositoryHooks({ ...client, fetchImpl: async () =>
      new Response(null, { status, headers: { 'retry-after': value } }) })
    if (!expected) assert.equal(result.hookRetry, undefined)
    else {
      assert.ok(result.hookRetry.until >= base + expected)
      assert.ok(result.hookRetry.until <= Date.now() + expected)
    }
  }
})

test('GitHub · Pages conserve la révision, le résultat et le filtre CI sans le détail de compilation', () => {
  const { relay, config } = setup()
  const push = (status, revision, delivery) => send(relay, {
    repository: githubPayload().repository, id: 61,
    build: { commit: revision, status, error: { message: 'DÉTAIL NON DIFFUSABLE' } },
  }, delivery, { 'x-github-event': 'page_build' }).status
  assert.equal(push('errored', 'invalide', 'invalide'), 422)
  assert.equal(push('errored', sha, 'echec'), 202)
  assert.equal(push('errored', sha, 'echec'), 200)
  assert.equal(push('built', sha, 'reprise'), 202)
  const raw = readFileSync(config.file, 'utf8')
  assert.doesNotMatch(raw, /DÉTAIL NON DIFFUSABLE/)
  const rows = JSON.parse(raw).records.map(r => r.event)
  assert.deepEqual(rows.map(e => [e.family, e.type, e.status, e.channel, e.sha]), [
    ['ci', 'check', 'failed', 'page_build', sha], ['ci', 'check', 'success', 'page_build', sha],
  ])
  assert.notEqual(rows[0].correlationKey, rows[1].correlationKey)
  assert.match(rows[1].title, /Pages/)
})

test('GitHub · propriétés, import, retrait de webhook et tableaux ne divulguent pas leur contenu', () => {
  const { relay, config } = setup()
  const changes = [
    ['custom_property_values', { action: 'updated', new_property_values: ['INTERNE'] }, /propriétés/i],
    ['repository_import', { status: 'cancelled' }, /annul/i],
    ['repository_import', { status: 'failure' }, /échou/i],
    ['repository_import', { status: 'success' }, /réussi/i],
    ['meta', { action: 'deleted', hook: { config: { url: 'INTERNE' } } }, /supprim/i],
    ['project', { action: 'created', project: { body: 'INTERNE' } }, /tableau/i],
    ['project_column', { action: 'edited', project_column: { name: 'INTERNE' } }, /colonne/i],
    ['project_card', { action: 'moved', project_card: { note: 'INTERNE' } }, /carte/i],
  ]
  for (const [i, [kind, fields]] of changes.entries()) {
    const post = (repository, data) => send(relay, { repository, ...data }, 'gen-' + i, { 'x-github-event': kind }).status
    assert.equal(post(undefined, fields), 403)
    assert.equal(post({ ...githubPayload().repository, id: 7 }, fields), 403)
    assert.equal(post(githubPayload().repository, {action:'INTERNE', status:'INTERNE'}), 422)
    assert.equal(post(githubPayload().repository, fields), 202)
    assert.equal(post(githubPayload().repository, fields), 200)
  }
  const raw = readFileSync(config.file, 'utf8')
  assert.doesNotMatch(raw, /INTERNE/)
  const records = JSON.parse(raw).records
  assert.equal(records.length, changes.length)
  for (const [i, {event}] of records.entries()) {
    assert.equal(event.family, 'activity')
    assert.equal(event.type, 'activity')
    assert.match(event.title, changes[i][2])
  }
})

test('Les analyses réservées et les rappels individuels de GitLab Duo ne laissent aucune trace', () => {
  const {relay, config} = setup()
  for (const kind of ['code_scanning_analysis', 'secret_scanning_custom_pattern', 'secret_scanning_scan']) {
    assert.equal(send(relay, githubPayload(), 'reserve', { 'x-github-event': kind }).status, 200)
  }
  assert.equal(existsSync(config.file), false)
  const gl = setup(gitlab)
  assert.equal(sendGitlab(gl.relay, { object_kind:'duo_workflow', project:gitlabProject }, 'duo').status, 200)
  assert.equal(existsSync(gl.config.file), false)
})

test('GitLab · les jalons acceptent l’action de la racine et celle des attributs sans confondre les transitions', () => {
  const { relay, config } = setup(gitlab)
  for (const [i, action] of ['create', 'close', 'reopen', 'delete'].entries()) {
    for (const nested of [false, true]) {
      const row = { id: nested ? 6 : 5, iid: 10, title: 'Ne pas diffuser le titre' }
      const payload = { object_kind: 'milestone', project: gitlabProject, object_attributes: row }
      if (nested) row.action = action
      else payload.action = action
      assert.equal(sendGitlab(relay, payload, 'jalon-' + i + '-' + nested).status, 202)
    }
  }
  const raw = readFileSync(config.file, 'utf8')
  assert.doesNotMatch(raw, /Ne pas diffuser/)
  const entries = JSON.parse(raw).records.map(r => [r.event.type, r.event.action])
  assert.deepEqual(entries, ['created','closed','reopened','deleted'].flatMap(a => [['milestone', a], ['milestone', a]]))
})
