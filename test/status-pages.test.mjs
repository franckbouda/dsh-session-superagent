import test from 'node:test'
import assert from 'node:assert/strict'
import { createStatusPager } from '../lib/status-pages.js'
import { displayExternal } from '../lib/redact.js'

const json = { format: 'json' }
const host = thresholdChars => ({ get: name => name === 'toolResultPruner' ? { config: { thresholdChars } } : null })
const session = { id: 'moi', used: 4, cap: 12, capped: 1 }
const shared = i => ({ ownerProfile: 'web', readOnly: true, host: 'gitlab.com', provider: 'gitlab',
  kind: 'issue', repo: 'partage/' + i, status: 'checked' })
const row = i => ({ id: 'exemple-' + i, createdAt: '2026-01-01', repo: 'projet/' + i, sessionId: 'moi',
  provider: 'github', labels: ['à traiter', 'branche de recette'], lastPoll: null })
const list = (n, grants = 0) => ({ schemaVersion: 1, session, watchers: Array.from({ length: n }, (_, i) => row(i)),
  ...(grants ? { shared: Array.from({ length: grants }, (_, i) => shared(i)) } : {}) })
const journal = () => ({ ...row(1), kind: 'repository', repositoryRule: { families: ['comments'], delivery: 'inbox' },
  repositoryStatus: {
    unread: 24,
    notifications: Array.from({ length: 12 }, (_, i) => ({ notificationId: String(i).padStart(64, '0'), title: 'Été '.repeat(91) + i })),
    decisions: Array.from({ length: 12 }, (_, i) => ({ id: 'd' + i, title: 'Contribution '.repeat(40) + i })),
  } })
const pointCount = v => Array.from(v).length
const read = (pager, data, cursor, tool = 'watch_status', who = 'moi') =>
  pager(tool, { ...json, cursor }, who, data.watchers, data)

function pages(data, limit = 8192, tool = 'watch_status') {
  const pager = createStatusPager(host(limit))
  const results = []
  const before = structuredClone(data)
  let cursor
  do {
    const raw = read(pager, data, cursor, tool)
    for (const text of [raw, displayExternal(raw)]) {
      assert.ok(pointCount(text) <= limit, 'Réponse de ' + pointCount(text) + ' caractères')
      assert.equal(JSON.parse(text).error, undefined)
    }
    const result = JSON.parse(raw)
    assert.equal(result.schemaVersion, 1)
    assert.deepEqual(result.session, data.session)
    assert.equal(result.page.totalWatchers, data.watchers.length)
    assert.equal(result.page.totalShared, data.shared?.length || 0)
    results.push(result)
    cursor = result.page.nextCursor
    assert.ok(cursor === null || typeof cursor === 'string' && cursor.length > 10)
    assert.ok(results.length < 500)
  } while (cursor)
  assert.deepEqual(data, before)
  return results
}

test('Une petite réponse conserve le JSON indenté et le format texte reste le défaut', () => {
  const data = list(2, 1)
  const pager = createStatusPager(host(8192))
  assert.equal(read(pager, data), JSON.stringify(data, null, 2))
  assert.equal(pager('watch_status', {}, 'moi', data.watchers, data, 'Situation du suivi'), 'Situation du suivi')
})

test('Un document compact de 8 192 caractères Unicode est conservé sans coupure', () => {
  const data = list(1)
  data.watchers[0].goal = ''
  data.watchers[0].goal = '🌱'.repeat(8192 - pointCount(JSON.stringify(data)))
  const pager = createStatusPager({ get() { throw new Error('Service indisponible') } })
  assert.equal(read(pager, data), JSON.stringify(data))
  data.watchers[0].goal += 'a'
  assert.equal(pages(data).map(result => result.page.fragment).join(''), JSON.stringify(data.watchers[0]))
})

test('Les 250 veilles et les partages ont une position unique et le vrai budget de session', () => {
  const data = list(250, 73)
  const results = pages(data)
  let offset = 0
  for (const result of results) {
    assert.equal(result.page.offset, offset)
    offset += result.watchers.length + (result.shared?.length || 0)
  }
  assert.equal(offset, 323)
  assert.deepEqual(results.flatMap(p => p.watchers), data.watchers)
  assert.deepEqual(results.flatMap(p => p.shared || []), data.shared)
})

test('Une session qui ne voit que des partages garde ses vues en lecture seule et son renvoi vers les PR', () => {
  const data = { ...list(0, 40), session: null, prWatchersOnly: 2, hint: 'Consultez watch_pr_status' }
  const results = pages(data, 850)
  assert.ok(results.length > 1)
  assert.ok(results.every(p => !p.watchers.length && p.prWatchersOnly === 2 && p.hint === data.hint))
  assert.deepEqual(results.flatMap(p => p.shared), data.shared)
})

test('Lecture de douze notifications et décisions entre deux autres veilles, sans doublon ni perte', () => {
  const data = list(3, 1)
  data.watchers[1] = journal()
  const results = pages(data, 1600)
  assert.equal(results[0].watchers[0].id, row(0).id)
  const details = results.filter(p => p.page.detailOffset != null)
  const statuses = details.map(p => p.watchers[0].repositoryStatus)
  let position = 0
  for (const [i, p] of details.entries()) {
    assert.equal(p.page.offset, 1)
    assert.equal(p.page.detailOffset, position)
    assert.equal(p.page.detailTotal, 24)
    assert.equal(statuses[i].unread, 24)
    position += statuses[i].notifications.length + statuses[i].decisions.length
  }
  assert.deepEqual(statuses.flatMap(s => s.notifications), data.watchers[1].repositoryStatus.notifications)
  assert.deepEqual(statuses.flatMap(s => s.decisions), data.watchers[1].repositoryStatus.decisions)
  assert.equal(results.at(-1).watchers.at(-1).id, row(2).id)
  assert.deepEqual(results.at(-1).shared, data.shared)
})

test('Une PR suivie sur plusieurs pages conserve chaque numéro et chaque position de lecture', () => {
  const data = list(1)
  const seenComments = Object.fromEntries(Array.from({ length: 621 }, (_, n) => [n + 1, n + 309]))
  Object.assign(data.watchers[0], { kind: 'pr', seenComments, tracked: 621 })
  const results = pages(data, 1100, 'watch_pr_status')
  const rows = results.flatMap(p => Object.entries(p.watchers[0].seenComments))
  assert.deepEqual(rows, Object.entries(seenComments))
  assert.ok(results.every(p => p.watchers[0].tracked === 621 && p.page.detailTotal === 621))
})

test('Le budget tient compte du texte masqué par DSH et des chaînes échappées', () => {
  const data = list(1)
  data.watchers[0].labels = Array(30).fill(String.fromCodePoint(0x4e00) + ' Éléphant 🌱"\\')
  const results = pages(data, 610)
  const source = displayExternal(JSON.stringify(data.watchers[0]))
  assert.equal(results.map(p => p.page.fragment).join(''), source)
  assert.ok(results.every(p => !p.watchers.length && p.page.collection === 'watchers' && p.page.fragmentTotal === pointCount(source)))
})

test('Une règle de trois fois 50 sélections conserve tout le JSON après réassemblage', () => {
  const data = list(1)
  data.watchers[0].repositoryRule = Object.fromEntries(['actors', 'paths', 'labels'].map(k => [k, Array(50).fill('a'.repeat(160))]))
  const results = pages(data)
  let content = ''
  for (const { page } of results) {
    assert.equal(page.fragmentOffset, pointCount(content))
    content += page.fragment
  }
  assert.deepEqual(JSON.parse(content), data.watchers[0])
})

test('Une ligne de diagnostic hors gabarit après une ligne courte ne rend pas la suite inaccessible', () => {
  const data = list(1)
  data.watchers[0] = journal()
  data.watchers[0].repositoryStatus.decisions[9].title = 'é'.repeat(9000)
  const results = pages(data)
  assert.deepEqual(JSON.parse(results.map(p => p.page.fragment).join('')), data.watchers[0])
})

test('Un curseur modifié, périmé, réutilisé après rechargement ou présenté par un tiers reste sans effet', () => {
  const pager = createStatusPager(host(950))
  const data = list(7, 4)
  const cursor = JSON.parse(read(pager, data)).page.nextCursor
  assert.ok(cursor)
  const attempts = [
    () => read(pager, data, cursor, 'watch_pr_status'),
    () => read(pager, data, cursor, 'watch_status', 'autre'),
    () => read(createStatusPager(host(950)), data, cursor),
    () => read(pager, { ...data, shared: [] }, cursor),
    () => read(pager, list(6, 4), cursor),
    ...['', false, null, {}, [cursor], '1', cursor + 'z', cursor.replace(/^w/, 'f')].map(v => () => read(pager, data, v)),
  ]
  data.watchers[0].nextPollAt = '2026-02-02T03:00:00Z'
  assert.ok(JSON.parse(read(pager, data, cursor)).page.offset > 0)
  for (const get of attempts) {
    const result = JSON.parse(get())
    assert.equal(result.ok, false)
    assert.deepEqual(result.watchers, [])
    assert.equal(result.shared, undefined)
    assert.doesNotMatch(result.error, /projet|partage|autre/)
  }
  data.watchers[0].createdAt = '2026-02-02T03:00:01Z'
  assert.equal(JSON.parse(read(pager, data, cursor)).ok, false)
})

test('Une notification lue entre deux pages impose une reprise explicite', () => {
  const data = list(1)
  data.watchers[0] = journal()
  const pager = createStatusPager(host(1600))
  const cursor = JSON.parse(read(pager, data)).page.nextCursor
  data.watchers[0].repositoryStatus.notifications.shift()
  assert.equal(JSON.parse(read(pager, data, cursor)).ok, false)
})

test('L’intégralité des lignes de texte reste lisible et le curseur du texte ne relit pas de JSON', () => {
  const data = list(40)
  const pager = createStatusPager(host(700))
  const source = data.watchers.map(w => w.repo + ' 🌱 résumé ' + 'é'.repeat(127)).join('\n') + '\n' + 'x'.repeat(1253)
  let cursor, output = ''
  do {
    const text = pager('watch_status', { cursor }, 'moi', data.watchers, data, source)
    assert.ok(pointCount(text) <= 700)
    const parts = text.split('\nSuite · watch_status({cursor:"')
    output += parts[0]
    cursor = parts[1]?.split('"')[0]
    if (cursor) assert.equal(JSON.parse(read(pager, data, cursor)).ok, false)
    assert.ok(output.length <= source.length)
  } while (cursor)
  assert.equal(output, source)
})

test('Le délai de réception d’une PR garde sa valeur initiale malgré le temps entre deux fragments', () => {
  const view = list(1)
  const receipt = { state: 'delivered-waiting', since: '2026-03-01T10:00:00Z', ageMs: 132 }
  Object.assign(view.watchers[0], { kind: 'pr', receipt, goal: 'é'.repeat(499) })
  const before = structuredClone(view.watchers[0])
  const pager = createStatusPager(host(690))
  let cursor, value = ''
  do {
    const { page } = JSON.parse(read(pager, view, cursor, 'watch_pr_status'))
    assert.ok(page.fragment)
    value += page.fragment
    cursor = page.nextCursor
    receipt.ageMs += 154
    assert.ok(value.length < 1300)
  } while (cursor)
  assert.deepEqual(JSON.parse(value), before)
})

test('Un renvoi vers les PR trop long garde le nom de la commande et le bon nombre de veilles', () => {
  const data = { ...list(0), session: null, prWatchersOnly: 3, hint: 'w'.repeat(350) }
  const pager = createStatusPager(host(320))
  const raw = read(pager, data)
  assert.ok(pointCount(raw) <= 320)
  assert.equal(JSON.parse(raw).prWatchersOnly, 3)
  assert.match(JSON.parse(raw).hint, /watch_pr_status/)
  const invalid = read(createStatusPager(host(128)), data, 'incorrect')
  assert.ok(pointCount(invalid) <= 128)
  assert.equal(JSON.parse(invalid).ok, false)
})

test('Les secrets des objectifs et des diagnostics sont masqués avant la pagination et restent du JSON valide', () => {
  const data = list(1)
  const secret = ['gh', 'p_', 'A'.repeat(31)].join('')
  const auth = 'Authorization: Bearer ' + secret
  Object.assign(data.watchers[0], { goal: 'x'.repeat(420) + secret, lastError: auth })
  const pager = createStatusPager(host(8192))
  const raw = read(pager, data)
  assert.ok(!raw.includes(secret))
  assert.equal(JSON.parse(raw).watchers[0].lastError, '***')
  const compact = pages(data, 500).map(p => p.page.fragment).join('')
  assert.deepEqual(JSON.parse(compact), JSON.parse(raw).watchers[0])
  assert.equal(pager('watch_status', {}, 'moi', data.watchers, data, auth), '***')
})

test('Le changement de compte, de cible, de droit ou de consigne invalide la suite des PR', () => {
  const pager = createStatusPager(host(1300))
  const data = list(1)
  Object.assign(data.watchers[0], { kind: 'pr', goal: 'Revue', projectId: '4', forgeAccount: { id: '90' },
    forgeRights: { read: 'verified' }, seenComments: Object.fromEntries(Array.from({ length: 250 }, (_, i) => [i, i])) })
  const cursor = JSON.parse(read(pager, data, undefined, 'watch_pr_status')).page.nextCursor
  assert.ok(cursor)
  for (const patch of [{ projectId: '8' }, { forgeAccount: { id: '67' } },
    { forgeRights: { read: 'denied' } }, { goal: 'Autre consigne' }]) {
    const next = structuredClone(data)
    Object.assign(next.watchers[0], patch)
    assert.equal(JSON.parse(read(pager, next, cursor, 'watch_pr_status')).ok, false)
  }
})

test('Le changement des droits d’une source invalide la suite des décisions', () => {
  const data = list(1)
  data.watchers[0] = journal()
  const status = data.watchers[0].repositoryStatus
  status.sources = [{ key: 'issue', status: 'active' }]
  const pager = createStatusPager(host(1800))
  const { page } = JSON.parse(read(pager, data))
  assert.equal(page.detailOffset, 0)
  assert.ok(page.nextCursor)
  status.sources[0].status = 'forbidden'
  assert.equal(JSON.parse(read(pager, data, page.nextCursor)).ok, false)
  status.sources = Array.from({ length: 32 }, (_, i) => ({ key: 's' + i, status: 'active', reason: 'Lecture réussie.' }))
  assert.deepEqual(JSON.parse(pages(data, 1800).map(p => p.page.fragment).join('')), data.watchers[0])
})

test('Les périodes à vérifier font partie de la révision des pages de statut', () => {
  const data = list(1)
  data.watchers[0] = journal()
  const pager = createStatusPager(host(1800))
  const { page } = JSON.parse(read(pager, data))
  assert.equal(page.detailOffset, 0)
  assert.ok(page.nextCursor)
  data.watchers[0].repositoryStatus.coverageGaps = [{ code: 'retention', source: 'relay' }]
  assert.equal(JSON.parse(read(pager, data, page.nextCursor)).ok, false)
})
