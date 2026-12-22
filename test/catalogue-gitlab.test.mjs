import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { extract, sources } from '../scripts/catalogue-gitlab.mjs'

const table = '| Event type | Trigger |\n|------------|---------|'
const example = (header, fields) => [
  '```plaintext', 'X-Gitlab-Event: ' + header, '```', '',
  '```json', JSON.stringify(fields, null, 2), '```',
].join('\n')

// Le guide contient des exemples répétés, des extraits de JSON et une
// rubrique de jetons de déploiement sans ligne dans la table des projets.
const guide = [
  '## Events triggered for both project and group webhooks', table,
  '| [Push event](#push-events) | Envoi |',
  '| [Job event](#job-events) | Tâche |',
  '## Events triggered for group webhooks only', table,
  '| [Project event](#project-events) | Projet |',
  '## Push events', example('Push Hook', { object_kind: 'push', event_name: 'push' }),
  '## Job events', example('Job Hook', { object_kind: 'build', commit: { event_name: 'imbrique' } }),
  '## Project events', example('Project Hook', { event_name: 'project_destroy' }),
  '### Création', example('Project Hook', { event_name: 'project_create' }),
  '## Project and group deploy token events',
  example('Resource Deploy Token Hook', { object_kind: 'deploy_token', event_name: 'expiring_deploy_token' }),
].join('\n')

test('GitLab distingue les portées et les noms transmis, même hors du tableau', () => {
  const events = extract({ guide })
  assert.deepEqual(Object.keys(events), ['job', 'project', 'push', 'resource_deploy_token'])
  assert.deepEqual(events.resource_deploy_token, {
    scopes: ['group', 'project'],
    operations: ['event_name:expiring_deploy_token', 'header:Resource Deploy Token Hook', 'object_kind:deploy_token'],
  })
  assert.deepEqual(events.project, {
    scopes: ['group'], operations: ['event_name:project_create', 'event_name:project_destroy', 'header:Project Hook'],
  })
  assert.deepEqual(events.job, { scopes: ['group', 'project'], operations: ['header:Job Hook', 'object_kind:build'] })
})

test('GitLab ignore les titres cités dans les exemples et les répétitions', () => {
  const extra = ['```plaintext', '## Autre rubrique', '```', example('Push Hook', { object_kind: 'push' })]
  const input = guide.replace('## Job events', [...extra, '## Job events'].join('\n')).replaceAll('\n', '\r\n')
  assert.deepEqual(extract({ guide: input }), extract({ guide }))
})

test('GitLab repère une rubrique ajoutée et un en-tête sans suffixe Hook', () => {
  const input = guide.replace('## Push events', '| [New event](#new-events) | Ajout |\n## Push events') +
    '\n## New events\n' + example('New Callback', { event_name: 'created' })
  assert.deepEqual(extract({ guide: input }).new_callback, {
    scopes: ['group'], operations: ['event_name:created', 'header:New Callback'],
  })
})

function reject(input) {
  assert.throws(() => extract({ guide: input }), error => {
    assert.match(error.message, /^Catalogue GitLab — /)
    assert.doesNotMatch(error.message, /contenu_prive/)
    return true
  })
}

test('GitLab refuse un guide tronqué ou une rubrique annoncée manquante', () => {
  reject(undefined)
  reject('<html>contenu_prive</html>')
  reject(guide.slice(0, -2))
  reject(guide.slice(0, guide.indexOf('## Project and group deploy token events')))
  reject(guide.replace('#job-events', '#contenu_prive'))
  reject(guide.replace('## Job events', '## Autre events'))
})

test('GitLab refuse les portées ambiguës ou les tableaux incomplets', () => {
  reject(guide.replace(table, ''))
  reject(guide.replace('[Job event](#job-events)', 'contenu_prive'))
  reject(guide.replace('#project-events', '#push-events'))
  reject(guide.replace('## Push events', '| [Jeton](#project-and-group-deploy-token-events) | Ajout |\n## Push events'))
  reject(guide + '\n## Autre events\n' + example('Autre Hook', { object_kind: 'autre' }))
})

test('GitLab refuse les en-têtes ambigus ou absents sans exposer la réponse', () => {
  reject(guide.replace('Job Hook', 'Push Hook'))
  reject(guide.replace('Job Hook', 'contenu_prive'))
  reject(guide.replace('X-Gitlab-Event: Job Hook', ''))
  reject(guide.replace('Project Hook', 'Other Hook'))
  reject(guide.replace('Job Hook', 'Constructor Hook'))
  reject(guide + '\n## Job events')
})

test('GitLab refuse une nature de livraison absente, mal formée ou contradictoire', () => {
  reject(guide.replace('"object_kind": "build"', '"object_kind": "contenu_prive?"'))
  reject(guide.replace('"object_kind": "build"', '"autre": "build"'))
  reject(guide.replaceAll('"event_name": "project_', '"autre": "project_'))
  reject(guide + '\n' + example('Resource Deploy Token Hook', { object_kind: 'contenu_prive' }))
})

const { events, classification } = JSON.parse(readFileSync(new URL('../scripts/catalogue-gitlab.json', import.meta.url)))

test('GitLab distingue les avis génériques et les exclusions du relais', () => {
  assert.deepEqual(Object.keys(classification), Object.keys(events).sort())
  assert.equal(sources.guide, 'https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/user/project/integrations/webhook_events.md')
  for (const [key, event] of Object.entries(extract({ guide }))) assert.deepEqual(events[key], event)
  for (const key of ['project', 'member', 'subgroup']) {
    assert.deepEqual(events[key].scopes, ['group'])
    assert.equal(classification[key].status, 'hors-projet')
  }
  assert.equal(classification.job.family, 'ci')
  assert.equal(classification.resource_deploy_token.status, 'generique')
  assert.equal(classification.vulnerability.status, 'filtre')
  assert.equal(classification.duo_flow_callback.family, null)
})

const project = { id: 8, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' }
const sha = 'a'.repeat(40)
const ticket = { id: 17, iid: 42, confidential: false, state: 'opened' }
const tokenInfo = { id: 25, name: 'contenu_prive', expires_at: '2026-12-26' }
const payloads = {
  deployment: { object_kind: 'deployment', deployment_id: 15, status: 'success', ref: 'main',
    deployable_id: 22, deployable_url: project.web_url + '/-/jobs/22', environment: 'recette', short_sha: sha.slice(0, 8) },
  duo_flow_callback: { object_kind: 'duo_workflow', event: 'flow.completed', version: '1',
    result: { message: 'contenu_prive' }, workflow: { id: 7, status: 'finished' } },
  emoji: { object_kind: 'emoji', event_type: 'award', note: { id: 363, note: 'contenu_prive' },
    object_attributes: { id: 1, action: 'award', name: 'thumbsup', awardable_type: 'Note', awardable_id: 363 } },
  feature_flag: { object_kind: 'feature_flag', object_attributes: { id: 6, active: true, name: 'contenu_prive' } },
  issue: { object_kind: 'issue', object_attributes: { ...ticket, action: 'open', title: 'Ticket' } },
  job: { object_kind: 'build', project_id: project.id, build_id: 22, build_name: 'Tests', build_stage: 'test',
    build_status: 'success', pipeline_id: 12, ref: 'main', sha, repository: { homepage: project.web_url } },
  merge_request: { object_kind: 'merge_request', object_attributes: { id: 18, iid: 9, state: 'opened',
    action: 'open', source_branch: 'essai', target_branch: 'main', last_commit: { id: sha } } },
  milestone: { object_kind: 'milestone', action: 'create', object_attributes: { id: 61, iid: 10, state: 'active' } },
  note: { object_kind: 'note', issue: ticket, object_attributes: { id: 363, project_id: project.id, action: 'create',
    noteable_type: 'Issue', noteable_id: ticket.id, note: 'Commentaire' } },
  pipeline: { object_kind: 'pipeline', object_attributes: { id: 12, ref: 'main', status: 'success', sha } },
  push: { object_kind: 'push', event_name: 'push', ref: 'refs/heads/main', before: 'b'.repeat(40), after: sha },
  release: { object_kind: 'release', id: 2, tag: 'v1', name: 'Version 1', action: 'create' },
  resource_access_token: { object_kind: 'access_token', event_name: 'expiring_access_token', object_attributes: tokenInfo },
  resource_deploy_token: { object_kind: 'deploy_token', event_name: 'expiring_deploy_token',
    object_attributes: { ...tokenInfo, deploy_token_type: 'project_type' }, interval: 'seven_days' },
  tag_push: { object_kind: 'tag_push', event_name: 'tag_push', ref: 'refs/tags/v1', before: '0'.repeat(40), after: sha },
  vulnerability: { object_kind: 'vulnerability', object_attributes: { project_id: project.id, title: 'contenu_prive',
    state: 'confirmed', url: project.web_url + '/-/security/vulnerabilities/3' } },
  wiki_page: { object_kind: 'wiki_page', object_attributes: { slug: 'accueil', action: 'create', title: 'Accueil',
    url: project.web_url + '/-/wikis/accueil', version_id: sha, format: 'markdown', content: 'contenu_prive' } },
}

function isolatedRelay(name) {
  const file = join(tempDir('superagent-catalogue-gitlab-'), 'events.json')
  const key = randomBytes(32)
  const now = Date.UTC(2026, 11, 19)
  const relay = createRepositoryHookRelay({ file, secret: 'whsec_' + key.toString('base64'),
    token: randomBytes(32).toString('hex'), provider: 'gitlab', host: 'gitlab.example.org',
    projectId: String(project.id), repo: project.path_with_namespace, now: () => now })
  const { operations } = events[name]
  const [header] = operations.filter(op => op.startsWith('header:'))
  const id = 'livraison-' + name
  const at = String(now / 1000)
  function send(data, alter = false) {
    const raw = Buffer.from(JSON.stringify(data))
    const mac = createHmac('sha256', key).update(id + '.' + at + '.').update(raw).digest('base64')
    return relay.post({ 'webhook-id': id, 'webhook-timestamp': at, 'webhook-signature': 'v1,' + mac,
      'x-gitlab-event': header.slice('header:'.length) }, alter ? Buffer.concat([raw, Buffer.from(' ')]) : raw).status
  }
  return { file, send }
}

test('GitLab vérifie sur le relais signé le classement de chaque événement de projet', () => {
  const projects = Object.keys(events).filter(name => events[name].scopes.includes('project'))
  const types = { merge_request: 'mr', note: 'comment', push: 'branch', tag_push: 'tag', wiki_page: 'wiki' }
  assert.deepEqual(Object.keys(payloads).sort(), projects)
  for (const [name, payload] of Object.entries(payloads)) {
    const { status, family } = classification[name]
    const { operations } = events[name]
    assert.ok(operations.includes('object_kind:' + payload.object_kind), name)
    if (payload.event_name) assert.ok(operations.includes('event_name:' + payload.event_name), name)
    const { file, send } = isolatedRelay(name)
    const data = { project, ...payload }
    assert.equal(send(data, true), 401, name)
    assert.equal(send({ ...data, project: { ...project, id: 99 } }), 403, name)
    assert.equal(existsSync(file), false, name)
    const code = send(data)
    if (status === 'absent' || status === 'filtre' || status === 'protocole') {
      assert.equal(code, status === 'absent' ? 422 : 200, name)
      assert.equal(existsSync(file), false, name)
      assert.equal(family, null, name)
      continue
    }
    assert.equal(code, 202, name)
    const journal = readFileSync(file, 'utf8')
    assert.doesNotMatch(journal, /contenu_prive/, name)
    const { records } = JSON.parse(journal)
    assert.deepEqual(records.map(row => row.event.family), [family], name)
    assert.equal(records[0].event.type, status === 'generique' ? 'activity' : types[name] ?? name, name)
  }
})

test('GitLab refuse sans stockage la vulnérabilité du guide sans projet vérifiable à la racine', () => {
  const { file, send } = isolatedRelay('vulnerability')
  assert.equal(send(payloads.vulnerability), 403)
  assert.equal(existsSync(file), false)
})
