import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents, repositoryAccess } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
import { collectRepositoryHooks, createRepositoryHookRelay } from '../lib/repository-webhooks.js'

const repo = 'demo/app'
const instant = '2026-03-01T10:00:00.000Z'
const privateTitles = {
  code_scanning_alert: 'Alerte d’analyse du code',
  dependabot_alert: 'Alerte sur les dépendances',
  repository_vulnerability_alert: 'Alerte de vulnérabilité',
  secret_scanning_alert: 'Alerte de détection de secret',
  secret_scanning_alert_location: 'Emplacement d’un secret signalé',
  vulnerability: 'Alerte de vulnérabilité',
}
const hidden = /alerte|secret|vulnérabilité|confidentiel|acteur-interne/i
const activity = repositoryRule({ families: ['activity'], types: ['activity'], delivery: 'notify' })

function targetOf(provider) {
  return { provider, repo, projectId: '23', host: provider === 'github' ? 'github.com' : 'gitlab.example.org' }
}

function projectOf(target, id = 23) {
  const url = 'https://' + target.host + '/' + repo
  return target.provider === 'github'
    ? { id, full_name: repo, html_url: url, permissions: { pull: true, push: true, admin: true } }
    : { id, path_with_namespace: repo, web_url: url, permissions: { project_access: { access_level: 50 } } }
}

function fixture(target) {
  const directory = tempDir('superagent-relais-prive-')
  const file = join(directory, 'events.json')
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const relay = createRepositoryHookRelay({ ...target, file, token, secret, now: () => Date.parse(instant) })
  let seq = 0
  function send(kind, { unsigned = false, foreign = false } = {}) {
    const gh = target.provider === 'github'
    const project = projectOf(target, foreign ? 45 : 23)
    const actor = privateTitles[kind] ? 'acteur-interne' : 'camille'
    const item = { id: 82, number: 82, title: 'Titre confidentiel', secret: 'ne-pas-copier' }
    const body = Buffer.from(JSON.stringify(gh
      ? { repository: project, sender: { login: actor }, action: 'created', ...(privateTitles[kind] && { alert: item }) }
      : { project, user: { username: actor }, object_kind: kind,
        object_attributes: { action: 'create', ...(privateTitles[kind] && item) } }))
    const delivery = 'livraison-' + ++seq
    const headers = gh
      ? { 'x-github-event': kind, 'x-github-delivery': delivery,
        'x-hub-signature-256': unsigned ? 'invalide' : 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') }
      : { 'x-gitlab-token': unsigned ? 'invalide' : secret, 'webhook-id': delivery }
    return relay.post(headers, body).status
  }
  function page(after) {
    const response = relay.get(new URLSearchParams({ ...target, after: String(after) }), 'Bearer ' + token)
    assert.equal(response.status, 200)
    return response.data
  }
  return { directory, file, send, page }
}

async function survey(target, rows, state, rule = activity) {
  const root = target.provider === 'github' ? 'repos/' + repo : 'projects/' + encodeURIComponent(repo)
  const result = await collectRepositoryEvents({
    ...target, expectedProjectId: target.projectId, families: rule.families, comparisonRule: rule, state,
    now: Date.parse(instant),
    request: async path => ({ status: 200, data: path === root ? projectOf(target)
      : path.startsWith(root + '/events?') ? rows : [] }),
  })
  assert.equal(result.identityVerified, true)
  return result
}

// Avant la séparation, le journal ne conservait souvent ni le type natif
// ni la source. Une action « created » seule ne dit pas ce qui a été créé.
function legacy(title, i) {
  return { id: 'ancien-' + i, family: 'activity', type: 'activity', action: 'created', title, at: instant,
    actor: 'acteur-interne', delivery: 'notify', matched: true }
}

const ordinary = { ...legacy('Étoile du dépôt', 0), actor: 'camille' }
const oldRows = [...new Set(Object.values(privateTitles))].map((title, i) => legacy(title, i + 1))

for (const provider of ['github', 'gitlab']) {
  const gh = provider === 'github'
  const target = targetOf(provider)
  const kinds = Object.keys(privateTitles).filter(kind => (kind === 'vulnerability') !== gh)
  const standard = gh ? 'star' : 'emoji'
  for (const kind of kinds) {
    test(provider + ' · ' + kind + ' · authentifier puis ignorer sans créer de fichier ni numéro', () => {
      const relay = fixture(target)
      assert.equal(relay.send(kind, { unsigned: true }), 401)
      assert.equal(relay.send(kind, { foreign: true }), 403)
      assert.equal(relay.send(kind), 200)
      assert.deepEqual(readdirSync(relay.directory), [])
      assert.deepEqual(relay.page(0).events, [])
      assert.equal(relay.page(0).after, 0)
      assert.equal(relay.send(standard), 202)
      const before = readFileSync(relay.file, 'utf8')
      assert.equal(relay.send(kind), 200)
      assert.equal(readFileSync(relay.file, 'utf8'), before)
      const page = relay.page(0)
      assert.equal(page.after, 1)
      assert.equal(page.hasMore, false)
      assert.deepEqual(page.events.map(event => event.actor), ['camille'])
      assert.doesNotMatch(JSON.stringify(page), hidden)
      assert.deepEqual(relay.page(1).events, [])
    })
  }

  test(provider + ' · aucun titre confidentiel du journal général ne rejoint la file ou le réveil', async () => {
    const first = await survey(target, [])
    const kinds = gh ? ['SecurityAdvisoryEvent'] : ['Vulnerability', 'AuditEvent']
    const restricted = kinds.map((kind, i) => ({
      id: 80 + i, created_at: instant, target_title: 'Titre confidentiel', confidential: true,
      ...(gh ? { type: kind, repo: { id: 23, name: repo }, actor: { login: 'acteur-interne' } }
        : { target_type: kind, project_id: 23, action_name: 'created', author: { username: 'acteur-interne' } }),
    }))
    const visible = { id: 91, created_at: instant, ...(gh
      ? { type: 'WatchEvent', repo: { id: 23, name: repo }, actor: { login: 'camille' } }
      : { target_type: 'Project', action_name: 'starred', project_id: 23, author: { username: 'camille' } }) }
    const result = await survey(target, [...restricted, visible], first.state)
    const journal = repositoryBatch({}, result, activity, instant)
    assert.deepEqual(result.events.map(event => event.actor), ['camille'])
    assert.deepEqual(journal.pending.map(row => row.actor), ['camille'])
    assert.doesNotMatch(JSON.stringify({ result, journal }), hidden)
    assert.doesNotMatch(repositoryNotice(target, journal.pending), hidden)
  })

  for (const types of [[], ['settings']]) {
    const label = types.length ? 'seuls paramètres' : 'toutes les activités'
    test(provider + ' · ' + label + ' · le droit de lecture REST ne valide pas les alertes d’un ancien relais', async () => {
      const rule = repositoryRule({ families: ['activity'], types, delivery: 'notify' })
      const result = await survey(target, [], undefined, rule)
      const events = [...kinds.map((kind, i) => legacy(privateTitles[kind], i + 1)), ordinary].map(row => ({
        ...target, ...row, correlationKey: 'copie-' + row.id, resourceId: row.id, receivedAt: instant, source: 'webhook',
      }))
      const feed = await collectRepositoryHooks({
        ...target, token: 'fictif', endpoint: 'https://relais.example.org',
        fetchImpl: async () => Response.json({ schemaVersion: 1, target, events, after: events.length, hasMore: false }),
      })
      assert.equal(feed.ok, true)
      const { allowed } = repositoryAccess(result)
      const accepted = feed.events.filter(allowed)
      assert.deepEqual(accepted.map(row => row.id), [ordinary.id])
      const journal = repositoryBatch({}, { ...result, events: accepted }, rule, instant, instant)
      // Le catalogue de la veille identifie les listes consultées même
      // lorsqu’elles sont vides. Aucun résultat de l’ancien relais ne passe.
      assert.doesNotMatch(JSON.stringify([journal.decisions, journal.pending]), hidden)
      assert.doesNotMatch(JSON.stringify(journal), /acteur-interne|confidentiel|ancien-[1-9]/i)
      for (const title of Object.values(privateTitles)) assert.ok(!JSON.stringify(journal).includes(title))
      assert.deepEqual(journal.pending.map(row => row.id), types.length ? [] : [ordinary.id])
    })
  }
}

for (const suspended of [false, true]) {
  test('Anciennes alertes seules · aucun titre, compteur ou horodatage visible' + (suspended ? ' après suspension' : ''), () => {
    const repositoryJournal = { decisions: oldRows, pending: oldRows, inbox: oldRows, pendingSince: instant,
      lastReceivedAt: instant, accessSuspended: suspended }
    const status = repositoryStatus({ repositoryJournal })
    assert.deepEqual(status.decisions, [])
    assert.deepEqual(status.notifications || [], [])
    assert.equal(status.unread || 0, 0)
    assert.equal(status.pending, 0)
    assert.equal(status.pendingSince, null)
    assert.equal(status.lastReceivedAt, null)
    assert.doesNotMatch(JSON.stringify(status), hidden)
  })
}

test('Anciennes alertes dans un lot mixte · seul le changement ordinaire reste visible et compté', () => {
  const rows = [...oldRows, ordinary]
  const status = repositoryStatus({ repositoryJournal: { decisions: rows, pending: rows, inbox: rows,
    pendingSince: instant, lastReceivedAt: instant } })
  assert.deepEqual(status.decisions.map(row => row.id), [ordinary.id])
  assert.deepEqual(status.notifications.map(row => row.id), [ordinary.id])
  assert.equal(status.unread, 1)
  assert.equal(status.pending, 1)
  assert.doesNotMatch(JSON.stringify(status), hidden)
})
