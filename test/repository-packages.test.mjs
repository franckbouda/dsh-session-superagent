import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { tempDir } from './fixtures/tmpdir.mjs'

const now = '2026-03-01T10:00:00Z'
const github = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
const gitlab = { ...github, provider: 'gitlab', host: 'gitlab.example.org' }
const repository = { id: 23, full_name: github.repo, html_url: 'https://github.com/demo/app' }
const project = { id: 23, path_with_namespace: gitlab.repo, web_url: 'https://gitlab.example.org/demo/app' }
const packages = repositoryRule({ families: ['releases'], types: ['package'], delivery: 'notify' })

// Passer par les en-têtes et les enveloppes propres à chaque forge, sans réseau.
function receive(target, messages) {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-paquets-'), 'journal.json')
  const relay = createRepositoryHookRelay({ ...target, secret, token, file, now: () => Date.parse(now) })
  for (const [i, [kind, data]] of messages.entries()) {
    const id = kind + '-livraison-' + i
    const raw = Buffer.from(JSON.stringify(target === github ? { repository, ...data } : { project, object_kind: kind, ...data }))
    const headers = target === github ? {
      'x-github-event': kind, 'x-github-delivery': id,
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
    } : { 'x-gitlab-token': secret, 'idempotency-key': id }
    assert.ok([200, 202].includes(relay.post(headers, raw).status), kind)
  }
  const response = relay.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
  assert.equal(response.status, 200)
  return response.data.events
}

function publication(kind, id, version, packageId = 40, updated = now) {
  return [kind, { action: 'published', [kind]: {
    id: packageId, name: 'outil', updated_at: updated, package_type: 'npm',
    package_version: { id, version, created_at: now },
  } }]
}

function add(events, previous, rule = packages) {
  return repositoryBatch(previous, { events, coverage: {} }, rule, now)
}

function readable(target, journal, versions) {
  const decisions = repositoryStatus({ repositoryJournal: journal }).decisions
  assert.equal(decisions.length, versions.length)
  assert.equal(journal.pending.length, versions.length)
  const notice = repositoryNotice(target, journal.pending)
  for (const version of versions) {
    assert.ok(decisions.some(row => row.title.includes('outil') && row.title.includes(version)), 'Journal · ' + version)
    assert.ok(notice.split('\n').some(line => line.includes('outil') && line.includes(version)), 'Notification · ' + version)
  }
}

for (const kind of ['package', 'registry_package']) {
  test('GitHub · ' + kind + ' distingue deux versions du même paquet publiées au même instant', () => {
    const journal = add(receive(github, [publication(kind, 10, '1.2.3'), publication(kind, 11, '1.2.4')]))
    readable(github, journal, ['1.2.3', '1.2.4'])
  })

  test('GitHub · ' + kind + ' conserve la version dans le journal et la notification', () => {
    readable(github, add(receive(github, [publication(kind, 10, '1.2.3-rc.2')])), ['1.2.3-rc.2'])
  })

  test('GitHub · ' + kind + ' et son autre canal annoncent une seule fois la même publication', () => {
    const other = kind === 'package' ? 'registry_package' : 'package'
    const first = add(receive(github, [publication(kind, 10, '1.2.3')]))
    // Le paquet parent a pu évoluer pendant le transport de la seconde copie.
    const copy = receive(github, [publication(other, 10, '1.2.3', 40, '2026-03-01T10:00:03Z')])
    const journal = add(copy, JSON.parse(JSON.stringify(first)))
    assert.equal(journal.decisions.length, 1)
    assert.equal(journal.pending.length, 1)
  })
}

test('GitHub · les paquets homonymes gardent chacun leur notification, même à version identique', () => {
  const journal = add(receive(github, [publication('package', 10, '1.2.3'), publication('package', 11, '1.2.3', 41)]))
  assert.equal(journal.decisions.length, 2)
  assert.equal(journal.pending.length, 2)
})

test('GitHub · une republication identifiée par la forge reste distincte malgré le même numéro de version', () => {
  const journal = add(receive(github, [publication('package', 10, '1.2.3'), publication('package', 11, '1.2.3')]))
  assert.equal(journal.decisions.length, 2)
  assert.equal(journal.pending.length, 2)
})

test('GitLab · le sondage affiche les versions ajoutées au registre sans rejouer les anciennes', async () => {
  const row = (id, version) => ({ id, version, name: 'outil', package_type: 'npm', created_at: now, status: 'default' })
  const rows = [row(100, '1.2.2')]
  const base = 'projects/demo%2Fapp'
  const poll = state => collectRepositoryEvents({
    ...gitlab, state, now: Date.parse(now), families: packages.families, comparisonRule: packages,
    request: async path => {
      const endpoint = path.split('?')[0]
      if (endpoint === base) return { status: 200, data: project }
      if (endpoint === base + '/packages') return { status: 200, data: structuredClone(rows) }
      throw new Error('Ressource inattendue · ' + endpoint)
    },
  })
  const initial = await poll()
  assert.deepEqual(initial.events, [])
  rows.unshift(row(102, '1.2.4'), row(101, '1.2.3'))
  const next = await poll(initial.state)
  readable(gitlab, add(next.events), ['1.2.3', '1.2.4'])
  assert.deepEqual((await poll(next.state)).events, [])
})

for (const [target, kind] of [[github, 'gollum'], [github, 'branch_protection_rule'], [gitlab, 'wiki_page']]) {
  test(target.provider + ' · le journal et la notification expliquent ' + kind + ' sans afficher le nom technique', () => {
    const data = target === github ? { action: 'created' } : { object_attributes: { action: 'create' } }
    const events = receive(target, [[kind, data]])
    const journal = add(events, undefined, repositoryRule({ families: ['activity'], delivery: 'notify' }))
    assert.equal(journal.decisions.length, 1)
    assert.equal(journal.pending.length, 1)
    const title = journal.decisions[0].title
    assert.ok(title.trim())
    assert.ok(!title.toLowerCase().includes(kind), title)
    const notice = repositoryNotice(target, journal.pending)
    assert.ok(notice.includes(title))
    assert.ok(!notice.toLowerCase().includes(kind), notice)
  })
}

async function packagePoll({ rule = packages, reply, limit = 12 } = {}) {
  const calls = []
  const result = await collectRepositoryEvents({
    ...github, expectedProjectId: github.projectId, families: rule.families,
    comparisonRule: rule, maxRequests: limit,
    request: async path => {
      calls.push(path)
      return reply || { status: 200, data: path === 'repos/demo/app' ? repository : [] }
    },
  })
  return { calls, ...result }
}

test('GitHub · les paquets seuls nécessitent la cible vérifiée, sans explorer les paquets du compte', async () => {
  const result = await packagePoll()
  assert.deepEqual(result.calls, ['repos/demo/app'])
  assert.equal(result.identityVerified, true)
  assert.equal(result.state.projectId, github.projectId)
  assert.equal(result.coverage.releases.status, 'partial')
  assert.match(result.coverage.releases.reason, /paquets.*relais/i)
  assert.deepEqual(result.events, [])
})

test('GitHub · paquets et déploiements ne prétendent pas couvrir les paquets par sondage', async () => {
  const result = await packagePoll({ rule: repositoryRule({ families: ['releases'], types: ['pack*', 'deployment'] }) })
  assert.equal(result.identityVerified, true)
  assert.equal(result.coverage.releases.status, 'partial')
  assert.match(result.coverage.releases.reason, /paquets.*relais/i)
  assert.deepEqual(result.calls.map(path => path.split('?')[0]), ['repos/demo/app', 'repos/demo/app/deployments'])
})

test('GitHub · pas de lecture du relais pour un projet remplacé, interdit ou sous quota', async () => {
  for (const [reply, status] of [
    [{ status: 200, data: { ...repository, id: 880 } }, 'partial'],
    [{ status: 403 }, 'forbidden'],
    [{ status: 429 }, 'partial'],
  ]) {
    const result = await packagePoll({ reply })
    assert.deepEqual(result.calls, ['repos/demo/app'])
    assert.notEqual(result.identityVerified, true)
    assert.equal(result.coverage.releases.status, status)
  }
  const empty = await packagePoll({ limit: 0 })
  assert.deepEqual(empty.calls, [])
  assert.notEqual(empty.identityVerified, true)
})

test('GitHub · un filtre inconnu ne déclenche pas la lecture du projet', async () => {
  const result = await packagePoll({ rule: repositoryRule({ families: ['releases'], types: ['inconnu'] }) })
  assert.deepEqual(result.calls, [])
  assert.equal(result.coverage.releases.status, 'unsupported')
})

test('GitHub · le numéro de version distingue les publications si son identifiant manque', () => {
  const messages = ['1.2.3', '1.2.4'].map(version => publication('package', undefined, version))
  readable(github, add(receive(github, messages)), ['1.2.3', '1.2.4'])
})

test('GitHub · une modification ne masque pas une publication de la même version', () => {
  const initial = publication('package', 10, '1.2.3')
  const changed = publication('package', 10, '1.2.3')
  changed[1].action = 'updated'
  const journal = add(receive(github, [initial, changed]))
  assert.deepEqual(journal.pending.map(row => row.action), ['published', 'updated'])
})

test('GitHub · un lien de version doit rester sur la forge et les métadonnées privées restent hors du journal', () => {
  const msg = publication('registry_package', 10, '1.0.0')
  const row = msg[1].registry_package
  row.html_url = 'https://github.com/demo/app/packages/40'
  row.package_version.html_url = 'https://github.com/demo/app/packages/40/10?prive=essai'
  row.package_version.body = 'contenu privé'
  const [event] = receive(github, [msg])
  assert.equal(event.url, 'https://github.com/demo/app/packages/40/10')
  assert.doesNotMatch(JSON.stringify(event), /prive|contenu privé/)
  row.package_version.html_url = 'https://exemple.invalid/cible'
  assert.equal(receive(github, [msg])[0].url, row.html_url)
})

test('GitLab · première lecture silencieuse, versions absentes incluses et auteur inconnu écarté si nécessaire', async () => {
  const paths = []
  const rows = []
  const poll = state => collectRepositoryEvents({
    ...gitlab, state, families: packages.families, comparisonRule: packages,
    request: async path => {
      paths.push(path)
      return { status: 200, data: path === 'projects/demo%2Fapp' ? project : rows }
    },
  })
  const baseline = await poll()
  const query = new URLSearchParams(paths[1].split('?')[1])
  assert.equal(query.get('include_versionless'), 'true')
  assert.equal(query.get('sort'), 'desc')
  rows.push({ id: 11, name: 'outil', version: null, status: 'default', created_at: now })
  const next = await poll(baseline.state)
  const journal = add(next.events)
  assert.equal(journal.pending.length, 1)
  assert.match(journal.pending[0].title, /outil.*11/)
  const filter = repositoryRule({ families: ['releases'], delivery: 'inbox', excludeActors: ['bot'] })
  assert.equal(add(next.events, undefined, filter).pending.length, 0)
  assert.deepEqual((await poll(next.state)).events, [])
})

test('GitLab · reprendre une ancienne pagination sans rejouer les paquets sans version', async () => {
  const prior = '2026-02-01T10:00:00Z'
  const rows = [{ id: 8, version: null, name: 'outil', created_at: prior },
    { id: 9, version: '2.0', name: 'outil', created_at: prior }]
  const calls = []
  const poll = state => collectRepositoryEvents({
    ...gitlab, state, families: packages.families, comparisonRule: packages, now: Date.parse(now),
    request: async path => {
      if (path === 'projects/demo%2Fapp') return { status: 200, data: project }
      calls.push(Number(new URLSearchParams(path.split('?')[1]).get('page')))
      return { status: 200, data: rows }
    },
  })
  const stream = { page: 2, advance: true, ready: true, seen: {}, size: 0 }
  const upgraded = await poll({ ...gitlab, schemaVersion: 1, streams: { package: stream } })
  assert.deepEqual(calls, [1])
  assert.deepEqual(upgraded.events.map(row => row.resourceId), ['9'])
  assert.deepEqual(stream, { page: 2, advance: true, ready: true, seen: {}, size: 0 })
  rows.unshift({ id: 10, version: null, name: 'outil', created_at: now })
  const next = await poll(upgraded.state)
  assert.deepEqual(next.events.map(row => row.resourceId), ['10'])
})

test('GitLab · une panne en deuxième page ne cache pas la publication suivante', async () => {
  let page2 = false
  let n = 0
  const rows = Array.from({ length: 101 }, (_, i) =>
    ({ id: 105 - i, version: '1.0.' + (105 - i), name: 'outil', created_at: '2026-02-01T10:00:00Z' }))
  const poll = state => collectRepositoryEvents({
    ...gitlab, state, families: packages.families, comparisonRule: packages, now: Date.parse(now) + n++ * 2000,
    request: async path => {
      if (path === 'projects/demo%2Fapp') return { status: 200, data: project }
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
      if (page === 2 && !page2) return { status: 503 }
      return { status: 200, data: rows.slice((page - 1) * 100, page * 100) }
    },
  })
  const start = await poll()
  assert.match(start.coverage.releases.reason, /503/)
  assert.equal(start.state.streams.package.page, 2)
  assert.deepEqual(start.events, [])
  page2 = true
  rows.unshift({ id: 106, version: '1.0.106', name: 'outil', created_at: '2026-03-01T10:00:01Z' })
  const next = await poll(start.state)
  assert.deepEqual(next.events.map(e => e.version), ['1.0.106'])
  assert.equal(next.state.streams.package.ready, true)
  assert.deepEqual((await poll(next.state)).events, [])
})

test('GitLab · le retour à un statut déjà observé reste une transition sans date de modification', async () => {
  const row = { id: 20, name: 'outil', version: '1.2.3', created_at: now }
  let state, journal
  for (const [i, status] of ['default', 'hidden', 'default', 'hidden', 'hidden'].entries()) {
    const result = await collectRepositoryEvents({
      ...gitlab, state, now: Date.parse(now) + i * 60000,
      families: packages.families, comparisonRule: packages,
      request: async path => ({ status: 200, data: path === 'projects/demo%2Fapp' ? project : [{ ...row, status }] }),
    })
    state = result.state
    assert.deepEqual(result.events.map(event => event.status), i === 0 || i === 4 ? [] : [status])
    journal = add(result.events, journal)
  }
  assert.deepEqual(journal.pending.map(event => event.status), ['hidden', 'default', 'hidden'])
})

test('GitHub · un second canal peut fournir l’auteur manquant de la même publication', () => {
  const rule = repositoryRule({ families: ['releases'], types: ['package'], delivery: 'notify', excludeActors: ['robot'] })
  const unknown = publication('package', 10, '1.2.3')
  const known = publication('registry_package', 10, '1.2.3')
  known[1].sender = { login: 'alice', type: 'User' }
  const events = receive(github, [unknown, known])
  for (const [first, second] of [events, [...events].reverse()]) {
    const initial = add([first], undefined, rule)
    const journal = add([second], JSON.parse(JSON.stringify(initial)), rule)
    assert.deepEqual(journal.pending.map(row => row.actor), ['alice'])
    assert.equal(journal.decisions.length, 1)
  }
})

test('GitHub · une publication a une seule notification quand un seul canal fournit l’identifiant de version', () => {
  const events = receive(github, [publication('package', 10, '1.2.3'), publication('registry_package', undefined, '1.2.3')])
  for (const [first, second] of [events, [...events].reverse()]) {
    const journal = add([second], JSON.parse(JSON.stringify(add([first]))))
    readable(github, journal, ['1.2.3'])
  }
})

test('GitHub · une copie sans identifiant ne confond pas deux publications identifiées de la même version', () => {
  const events = receive(github, [
    publication('package', 10, '1.2.3'),
    publication('registry_package', undefined, '1.2.3'),
    publication('package', 11, '1.2.3'),
  ])
  const journal = events.reduce((previous, event) => add([event], structuredClone(previous)), undefined)
  assert.deepEqual(journal.pending.map(row => row.id), [events[0].id, events[2].id])
  assert.equal(journal.decisions.length, 2)
})

test('GitHub · les modifications successives d’une ancienne version après la reprise gardent leurs dates', () => {
  const times = ['2026-03-01T09:01:00Z', '2026-03-01T09:02:00Z']
  const events = receive(github, times.map(time => {
    const message = publication('package', 10, '1.2.3', 40, time)
    message[1].action = 'updated'
    message[1].package.package_version.created_at = '2026-02-01T10:00:00Z'
    return message
  }))
  const journal = add(events, { quietBefore: '2026-03-01T09:00:00Z' })
  assert.deepEqual(journal.pending.map(row => row.at), times.map(time => new Date(time).toISOString()))
})
