import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule } from '../lib/repository-rules.js'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const target = { provider: 'gitlab', host: 'gitlab.example.org', repo: 'groupe/equipe/app', projectId: '23' }
const project = { id: 23, path_with_namespace: target.repo, web_url: 'https://' + target.host + '/' + target.repo }
const base = 'projects/' + encodeURIComponent(target.repo)
const rule = repositoryRule({ families: ['activity'], types: ['wiki'], delivery: 'inbox' })
const at = seconds => new Date(Date.UTC(2026, 10, 20, 0, 0, seconds)).toISOString()
const privateData = /texte-prive|message-prive|identite-privee|@exemple\.invalid/i
const actions = result => result.events.map(event => event.action)
const page = (id, fields = {}) => ({ wiki_page_meta_id: id, slug: 'guides/page-' + id,
  title: 'Guide ' + id, format: 'markdown', content: 'texte-prive initial ' + id, ...fields })
const pages = count => Array.from({ length: count }, (_, i) => page(i + 1))

function checkPage(event, row) {
  assert.equal(event.family, 'activity')
  assert.equal(event.type, 'wiki')
  assert.ok(event.title.includes(row.title), event.title)
  const url = new URL(event.url)
  assert.equal(url.origin, 'https://' + target.host)
  assert.equal(decodeURIComponent(url.pathname), '/' + target.repo + '/-/wikis/' + row.slug)
  assert.equal(url.username + url.password + url.search + url.hash, '')
}

function checkPrivacy(value) {
  assert.doesNotMatch(JSON.stringify(value), privateData)
}

function fixture(selection = rule) {
  let journal = {}, tick = 0
  return async function poll(rows, { paginated, mode, brokenPage, denied, unstable, maxRequests = 12 } = {}) {
    const calls = [], requests = []
    const before = structuredClone(journal.state)
    const now = at(++tick * 5)
    const result = await collectRepositoryEvents({
      ...target, expectedProjectId: target.projectId, families: selection.families, comparisonRule: selection,
      state: journal.state, now: Date.parse(now), maxRequests,
      request: async path => {
        calls.push(path)
        const [endpoint, query] = path.split('?')
        if (endpoint === base) return { status: 200, data: project }
        if (endpoint === base + '/events') return { status: 200, data: [] }
        if (endpoint !== base + '/wikis') return { status: 404 }
        const index = Number(new URLSearchParams(query).get('page') || 1)
        requests.push(index)
        if (denied) return { status: 403 }
        if (index === brokenPage) return { status: 503 }
        // L’API peut livrer le wiki complet dans un seul tableau sans en-tête de pagination.
        if (!paginated) return { status: 200, data: structuredClone(rows) }
        const more = index * 100 < rows.length
        const total = rows.length + (unstable && index === 2 ? 1 : 0)
        return { status: 200, data: structuredClone(rows.slice((index - 1) * 100, index * 100)),
          headers: mode === 'pages' ? { 'x-page': String(index), 'x-total-pages': String(Math.ceil(total / 100)) }
            : mode === 'total' ? { 'x-total': String(total) }
            : { 'x-total': String(total), 'x-next-page': more ? String(index + 1) : '',
            ...(more ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}) } }
      },
    })
    assert.deepEqual(journal.state, before)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.equal(calls[0], base)
    for (const path of calls.slice(1)) {
      const [endpoint, query] = path.split('?')
      if (endpoint === base + '/events') continue
      assert.equal(endpoint, base + '/wikis')
      assert.equal(new URLSearchParams(query).get('with_content'), '1')
    }
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, selection, now)))
    checkPrivacy([result, journal, repositoryNotice(target, journal.pending)])
    return { ...result, requests, journal }
  }
}

test('GitLab · premier inventaire silencieux, création et lien public de la page du wiki', async () => {
  const poll = fixture()
  const initial = await poll([page(1)])
  assert.deepEqual(initial.requests, [1])
  assert.deepEqual(initial.events, [])
  const row = page(2, { url: 'https://ailleurs.invalid/page', message: 'message-prive',
    author: { name: 'identite-privee', email: 'redacteur@exemple.invalid' } })
  const addition = await poll([page(1), row])
  assert.deepEqual(actions(addition), ['created'])
  checkPage(addition.events[0], row)
  assert.ok(!addition.events[0].actor)
  assert.equal(addition.journal.pending.length, 1)
  assert.equal(addition.journal.pending[0].delivery, 'inbox')
  checkPage(addition.journal.pending[0], row)
  assert.deepEqual((await poll([{ ...row, message: 'message-prive suivant' }, page(1)])).events, [])
})

test('GitLab · chaque édition du seul contenu compte, y compris le retour à un texte antérieur', async () => {
  const poll = fixture()
  const original = page(7)
  const modified = page(7, { content: 'texte-prive corrigé' })
  await poll([original])
  for (const [i, row] of [modified, original, modified].entries()) {
    const updated = await poll([row])
    assert.deepEqual(actions(updated), ['edited'])
    checkPage(updated.events[0], row)
    assert.equal(new Set(updated.journal.pending.map(event => event.id)).size, i + 1)
    assert.deepEqual((await poll([row])).events, [])
  }
})

test('GitLab · deux pages de même titre et de même contenu dans deux dossiers restent distinctes', async () => {
  const poll = fixture()
  const a = page(1, { slug: 'debut/accueil', title: 'Accueil' })
  const b = page(2, { slug: 'fin/accueil', title: a.title, content: a.content })
  await poll([])
  const created = await poll([a, b])
  assert.deepEqual(actions(created), ['created', 'created'])
  assert.equal(new Set(created.journal.pending.map(ev => ev.url)).size, 2)
  const changed = await poll([{ ...b, content: 'texte-prive modifié' }, a])
  assert.deepEqual(actions(changed), ['edited'])
  checkPage(changed.events[0], b)
})

test('GitLab · deux absences consécutives puis un retour ne prouvent jamais une suppression', async () => {
  const poll = fixture()
  await poll([page(1)])
  assert.deepEqual((await poll([])).events, [])
  assert.deepEqual((await poll([page(1)])).events, [])
  assert.deepEqual((await poll([])).events, [])
  assert.deepEqual(actions(await poll([])), ['unavailable'])
  assert.deepEqual((await poll([])).events, [])
  const back = await poll([page(1)])
  assert.deepEqual(actions(back), ['available'])
  assert.deepEqual(back.journal.pending.map(ev => ev.action), ['unavailable', 'available'])
  assert.deepEqual((await poll([page(1)])).events, [])
})

for (const [name, options] of [
  ['un refus HTTP 403', { denied: true }],
  ['une panne HTTP 503 en deuxième page', { brokenPage: 2 }],
  ['un total qui varie entre deux pages', { unstable: true }],
  ['le chevauchement de deux pages', { overlap: true }],
]) {
  test('GitLab · ' + name + ' interrompt la confirmation d’une absence', async () => {
    const poll = fixture()
    const original = pages(102), remaining = original.slice(0, 101)
    const list = rows => poll(rows, { paginated: true })
    assert.deepEqual((await list(original)).events, [])
    assert.deepEqual((await list(remaining)).events, [])
    const incomplete = await poll(options.overlap ? [...remaining.slice(0, 100), page(100)] : remaining,
      { paginated: true, ...options })
    assert.deepEqual(incomplete.events, [])
    assert.notEqual(incomplete.coverage.activity.status, 'active')
    if (options.denied || options.brokenPage) assert.match(incomplete.coverage.activity.reason, options.denied ? /403/ : /503/)
    assert.deepEqual((await list(remaining)).events, [])
    assert.deepEqual(actions(await list(remaining)), ['unavailable'])
  })
}

for (const count of [100, 125]) {
  test('GitLab · un tableau complet de ' + count + ' pages sans en-tête ne déclenche pas de lecture supplémentaire', async () => {
    const poll = fixture()
    const rows = pages(count)
    const initial = await poll(rows)
    assert.deepEqual(initial.requests, [1])
    assert.deepEqual(initial.events, [])
    rows[count - 1].content = 'texte-prive de la dernière page'
    const changed = await poll(rows)
    assert.deepEqual(changed.requests, [1])
    assert.deepEqual(actions(changed), ['edited'])
    checkPage(changed.events[0], rows[count - 1])
  })
}

test('GitLab · les en-têtes explicites déclenchent une deuxième lecture sur la même forge', async () => {
  const poll = fixture()
  const rows = pages(101)
  const first = await poll(rows, { paginated: true })
  assert.deepEqual(first.requests, [1, 2])
  assert.deepEqual(first.events, [])
  const changed = await poll([...rows, page(102)], { paginated: true })
  assert.deepEqual(changed.requests, [1, 2])
  assert.deepEqual(actions(changed), ['created'])
  checkPage(changed.events[0], page(102))
})

test('GitLab · un seul appel après identification permet de reprendre les deux pages sans perte', async () => {
  const poll = fixture()
  const rows = pages(101)
  await poll(rows, { paginated: true })
  rows[100].content = 'texte-prive suivant'
  const requested = [], events = []
  for (let i = 0; i < 6; i++) {
    const result = await poll(rows, { paginated: true, maxRequests: 2 })
    requested.push(...result.requests)
    events.push(...result.events)
  }
  assert.deepEqual(requested.slice(0, 2), [1, 2])
  assert.deepEqual(events.map(event => event.action), ['edited'])
  checkPage(events[0], rows[100])
})

test('GitLab · le type de ressource sélectionne le wiki sans lire les pages pour une autre activité', async () => {
  const other = fixture(repositoryRule({ ...rule, types: ['activity'] }))
  assert.deepEqual((await other([page(1)])).requests, [])
  const wildcard = fixture(repositoryRule({ ...rule, types: ['wik*'] }))
  await wildcard([])
  assert.deepEqual(actions(await wildcard([page(1)])), ['created'])
})

function hooks(messages) {
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const file = join(tempDir('superagent-wiki-'), 'journal.json')
  let number = 0
  const relay = createRepositoryHookRelay({ ...target, file, token, secret, now: () => Date.parse(at(number)) })
  for (const [action, row] of messages) {
    number++
    const { slug, title, content, format } = row
    const raw = Buffer.from(JSON.stringify({ project, object_kind: 'wiki_page',
      user: { username: 'alice', name: 'identite-privee', email: 'redacteur@exemple.invalid' },
      object_attributes: { action, slug, title, content, format, message: 'message-prive',
        version_id: number.toString(16).padStart(40, 'a'), url: row.url || project.web_url + '/-/wikis/' + slug } }))
    assert.equal(relay.post({ 'x-gitlab-token': secret, 'idempotency-key': 'wiki-' + number }, raw).status, 202)
  }
  const response = relay.get(new URLSearchParams({ ...target, after: '0' }), 'Bearer ' + token)
  assert.equal(response.status, 200)
  assert.doesNotMatch(readFileSync(file, 'utf8'), privateData)
  checkPrivacy(response.data)
  return response.data.events
}

function decide(events, previous) {
  const journal = repositoryBatch(previous, { events, coverage: {} }, rule, at(30), at(0))
  checkPrivacy([journal, repositoryNotice(target, journal.pending)])
  return JSON.parse(JSON.stringify(journal))
}

test('GitLab · le relais distingue création, édition et suppression explicite sans publier le contenu', () => {
  const row = page(9)
  const updated = { ...row, content: 'texte-prive corrigé' }
  const events = hooks([['create', row], ['update', updated], ['delete', updated]])
  assert.deepEqual(events.map(event => event.action), ['created', 'edited', 'deleted'])
  for (const event of events) {
    checkPage(event, row)
    assert.equal(event.actor, 'alice')
  }
  assert.deepEqual(decide(events).pending.map(event => event.action), ['created', 'edited', 'deleted'])
})

test('GitLab · le relais ne redirige pas vers un autre site ou un projet homonyme fourni par la page', () => {
  const events = hooks([
    ['create', page(1, { url: 'https://ailleurs.invalid/guide?courriel=a@exemple.invalid' })],
    ['create', page(2, { url: 'https://' + target.host + '/autre/app/-/wikis/guides/page-2' })],
  ])
  assert.equal(events.length, 2)
  for (const [i, event] of events.entries()) checkPage(event, page(i + 1))
})

for (const first of ['relais', 'inventaire']) {
  test('GitLab · une seule notification par création puis édition, premier canal ' + first, async () => {
    const poll = fixture()
    const original = page(3)
    const changed = page(3, { content: 'texte-prive suivant' })
    const messages = hooks([['create', original], ['update', changed]])
    await poll([])
    let journal
    for (const [i, row] of [original, changed].entries()) {
      const survey = await poll([row])
      assert.equal(survey.events.length, 1)
      const channels = [[messages[i]], survey.events]
      if (first === 'inventaire') channels.reverse()
      for (const events of channels) journal = decide(events, journal)
    }
    assert.deepEqual(journal.pending.map(event => event.action), ['created', 'edited'])
    assert.equal(journal.decisions.length, 2)
  })
}

test('GitLab · une suppression explicite suivie de deux absences ne déclenche pas une deuxième notification', async () => {
  const poll = fixture()
  await poll([page(1)])
  const removed = decide(hooks([['delete', page(1)]]))
  assert.deepEqual((await poll([])).events, [])
  const missing = await poll([])
  assert.deepEqual(actions(missing), ['unavailable'])
  const journal = decide(missing.events, removed)
  assert.deepEqual(journal.pending.map(event => event.action), ['deleted'])
})

test('GitLab · une absence déjà observée ne masque pas une suppression explicite ultérieure', async () => {
  const poll = fixture()
  await poll([page(1)])
  await poll([])
  const missing = await poll([])
  assert.deepEqual(actions(missing), ['unavailable'])
  const journal = decide(hooks([['delete', page(1)]]), decide(missing.events))
  assert.equal(journal.pending.filter(event => event.action === 'deleted').length, 1)
})

test('GitLab · deux éditions livrées en ordre inverse se rapprochent chacune de leur relevé', async () => {
  const poll = fixture()
  const b = page(7, { content: 'texte-prive B' })
  const c = page(7, { content: 'texte-prive C' })
  await poll([page(7)])
  const first = await poll([b])
  assert.deepEqual(actions(first), ['edited'])
  // Le relais annonce C avant de livrer la révision B déjà vue par sondage.
  const messages = hooks([['update', c], ['update', b]])
  assert.notEqual(messages[0].sha, messages[1].sha)
  const relayed = decide(messages, decide(first.events))
  const last = await poll([c])
  assert.deepEqual(actions(last), ['edited'])
  const journal = decide(last.events, relayed)
  assert.deepEqual(journal.pending.map(event => event.action), ['edited', 'edited'])
  assert.equal(journal.decisions.length, 2)
})

test('GitLab · la recréation attestée au même chemin ne produit pas une édition supplémentaire', async () => {
  const poll = fixture()
  const original = page(7)
  const replacement = { ...original, wiki_page_meta_id: 8, content: 'texte-prive nouvelle page' }
  await poll([original])
  const relayed = decide(hooks([['delete', original], ['create', replacement]]))
  assert.deepEqual(relayed.pending.map(event => event.action), ['deleted', 'created'])
  // Les deux changements ont eu lieu entre deux listes complètes.
  const current = await poll([replacement])
  assert.deepEqual(actions(current), ['edited'])
  const journal = decide(current.events, relayed)
  assert.deepEqual(journal.pending.map(event => event.action), ['deleted', 'created'])
  assert.equal(journal.decisions.length, 2)
})

test('GitLab · le retour à B après rapprochement de C reste une nouvelle édition', async () => {
  const poll = fixture()
  const b = page(7, { content: 'texte-prive B' })
  const c = page(7, { content: 'texte-prive C' })
  await poll([page(7)])
  const relayed = decide(hooks([['update', b], ['update', c]]))
  const current = await poll([c])
  assert.deepEqual(actions(current), ['edited'])
  const paired = decide(current.events, relayed)
  assert.equal(paired.pending.length, 2)
  // Aucun nouveau message du relais. Le texte observé vient pourtant de changer.
  const reverted = await poll([b])
  assert.deepEqual(actions(reverted), ['edited'])
  const journal = decide(reverted.events, paired)
  assert.deepEqual(journal.pending.map(event => event.action), ['edited', 'edited', 'edited'])
  assert.equal(journal.pending[2].id, reverted.events[0].id)
  assert.equal(journal.decisions.length, 3)
})

for (const mode of ['pages', 'total']) {
  test('GitLab · reprise du wiki avec le seul en-tête ' + (mode === 'pages' ? 'x-total-pages' : 'x-total'), async () => {
    const poll = fixture()
    const rows = pages(101)
    await poll(rows)
    const result = await poll(rows, { paginated: true, mode })
    assert.deepEqual(result.requests, [1, 2])
    rows[100].content = 'texte-prive modifié'
    const changed = await poll(rows, { paginated: true, mode })
    assert.deepEqual(changed.requests, [1, 2])
    assert.deepEqual(actions(changed), ['edited'])
    checkPage(changed.events[0], rows[100])
  })
}

test('GitLab · les exclusions restent en attente jusqu’à réception de l’auteur du wiki', async () => {
  for (const excluded of ['alice', 'bob']) {
    const selection = repositoryRule({ ...rule, excludeActors: [excluded] })
    const poll = fixture(selection)
    await poll([])
    const { journal } = await poll([page(1)])
    assert.equal(journal.pending.length, 0)
    const events = hooks([['create', page(1)]])
    const enriched = repositoryBatch(journal, { events, coverage: {} }, selection, at(30), at(0))
    assert.equal(enriched.decisions.length, 1)
    assert.equal(enriched.decisions[0].actor, 'alice')
    assert.equal(enriched.pending.length, excluded === 'alice' ? 0 : 1)
    assert.equal(repositoryBatch(enriched, { events, coverage: {} }, selection, at(35), at(0)).pending.length, enriched.pending.length)
  }
})
