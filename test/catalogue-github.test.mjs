import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'
import { extract, sources } from '../scripts/catalogue-github.mjs'
import { tempDir } from './fixtures/tmpdir.mjs'

const catalogue = JSON.parse(readFileSync(new URL('../scripts/catalogue-github.json', import.meta.url), 'utf8'))
const { events, classification } = catalogue
const hook = (operationId, subcategory, ...scopes) => ({ post: {
  operationId, 'x-github': { category: 'webhooks', subcategory, 'supported-webhook-types': scopes },
} })
const sample = { openapi: '3.1.0', webhooks: {
  push: hook('push', 'push', 'repository'),
  linked: hook('issue-relates-to/relates-to-added', 'issue-relates-to', 'repository', 'app'),
  opened: hook('issues/opened', 'issues', 'repository', 'app'),
  closed: hook('issues/closed', 'issues', 'app', 'repository'),
  dispatch: hook('workflow-dispatch', 'workflow_dispatch', 'app'),
} }
const guide = [
  '## About webhook events and payloads',
  '## Common payload parameters',
  '## workflow\\_dispatch', '### Availability', '* `app`', '### Webhook payload object',
  '## push', '### Availability', '* `repository`', '### Webhook payload object',
  '## issues', '### Availability', '* `repository`', '* `app`', '### Webhook payload object',
  '**Action type:** `opened`, `closed`', '#### `closed`', '#### `opened`',
  '## issue\\_relates\\_to', '### Availability', '* `app`', '* `repository`', '### Webhook payload object',
].join('\n')
const schema = JSON.stringify(sample)

test('Catalogue GitHub · identifiants normalisés, opérations intactes et portées triées', () => {
  const result = extract({ schema, guide: guide.replaceAll('\n', '\r\n') })
  assert.deepEqual(Object.keys(result), ['issue_relates_to', 'issues', 'push', 'workflow_dispatch'])
  assert.deepEqual(result, {
    issue_relates_to: { scopes: ['app', 'repository'], operations: ['issue-relates-to/relates-to-added'] },
    issues: { scopes: ['app', 'repository'], operations: ['issues/closed', 'issues/opened'] },
    push: { scopes: ['repository'], operations: ['push'] },
    workflow_dispatch: { scopes: ['app'], operations: ['workflow-dispatch'] },
  })
})

function invalid(input) {
  assert.throws(() => extract(input), error => {
    assert.match(error.message, /^Catalogue GitHub — /)
    assert.doesNotMatch(error.message, /DONNEES_SENSIBLES/)
    return true
  })
}

test('Catalogue GitHub · rejeter les sources vides ou altérées sans en afficher le contenu', () => {
  for (const value of ['', '<html>DONNEES_SENSIBLES</html>', 'null', '{}', '{"openapi":"3.1.0","webhooks":{}}']) {
    invalid({ schema: value, guide })
    invalid({ schema, guide: value })
  }
})

test('Catalogue GitHub · échec si un champ, une action ou une portée OpenAPI manque ou se contredit', () => {
  for (const change of [
    hooks => { delete hooks.closed },
    hooks => { hooks.opened.post = null },
    hooks => { hooks.closed = hooks.opened },
    hooks => { hooks.extra = hook('issues', 'issues', 'repository', 'app') },
    hooks => { hooks.closed.post.operationId = 'DONNEES_SENSIBLES' },
    hooks => { hooks.opened.post['x-github'].subcategory = 'push' },
    hooks => { hooks.opened.post['x-github']['supported-webhook-types'] = [] },
    hooks => { hooks.closed.post['x-github']['supported-webhook-types'] = ['app'] },
    hooks => { hooks.linked.post['x-github']['supported-webhook-types'] = ['app', 'app'] },
    hooks => { hooks.extra = hook('futur', 'futur', 'repository') },
  ]) {
    const data = structuredClone(sample)
    change(data.webhooks)
    invalid({ schema: JSON.stringify(data), guide })
  }
})

test('Catalogue GitHub · le guide doit concorder sur les événements, les actions et les portées', () => {
  for (const changed of [
    guide + '\n## DONNEES_SENSIBLES',
    guide + '\n## push',
    guide.slice(0, guide.indexOf('## issue\\_relates')),
    guide.replace('* `app`', '* `repository`'),
    guide.replace('### Availability', '### Portées'),
    guide.replace('`opened`, `closed`', '`opened`, `deleted`'),
    guide.replace('#### `closed`', ''),
    guide.replaceAll('### Webhook payload object', ''),
  ]) invalid({ schema, guide: changed })
})

test('Catalogue GitHub · les opérations versionnées permettent de reproduire chaque entrée', () => {
  assert.deepEqual(Object.keys(classification), Object.keys(events).sort())
  assert.equal(new URL(sources.schema).hostname, 'raw.githubusercontent.com')
  assert.equal(new URL(sources.guide).hostname, 'docs.github.com')
  const webhooks = {}
  const lines = []
  for (const [name, { scopes, operations }] of Object.entries(events)) {
    lines.push('## ' + name, '### Availability', ...scopes.map(s => '* `' + s + '`'), '### Webhook payload object')
    for (const operation of operations) webhooks[operation] = hook(operation, name, ...scopes)
    if (operations.length > 1) {
      const actions = operations.map(op => '`' + op.split('/')[1].replaceAll('-', '_') + '`')
      lines.push('**Action type:** ' + actions.join(', '), ...actions.map(action => '#### ' + action))
    }
  }
  assert.deepEqual(extract({ schema: JSON.stringify({ openapi: '3.1.0', webhooks }), guide: lines.join('\n') }), events)
})

const repository = { id: 8, full_name: 'demo/app', html_url: 'https://github.com/demo/app' }
const sha = 'a'.repeat(40)
const check = { id: 4, head_sha: sha, status: 'completed', conclusion: 'success' }
const issue = { id: 6, number: 12, state: 'open' }
const comment = { id: 7 }
const deployment = { id: 3, ref: 'main', sha, environment: 'recette' }
const payloads = {
  page_build: { id: 33, build: { status: 'built', commit: sha } },
  custom_property_values: { action: 'updated' },
  meta: { action: 'deleted' },
  repository_import: { status: 'success' },
  project: { action: 'reopened' },
  project_column: { action: 'created' },
  project_card: { action: 'moved' },
  branch_protection_rule: { action: 'created', rule: { id: 1, name: 'main',
    required_status_checks_enforcement_level: 'non_admins', required_status_checks: ['test'] } },
  check_run: { check_run: check },
  check_suite: { check_suite: check },
  commit_comment: { comment: { ...comment, commit_id: sha } },
  create: { ref_type: 'branch', ref: 'essai' },
  delete: { ref_type: 'branch', ref: 'essai' },
  deployment: { deployment },
  deployment_status: { deployment, deployment_status: { id: 1, state: 'success' } },
  discussion: { discussion: issue },
  discussion_comment: { discussion: issue, comment },
  fork: { forkee: { id: 9 } },
  gollum: { pages: [{ action: 'created', title: 'Accueil', html_url: repository.html_url + '/wiki/Accueil', sha }] },
  issue_comment: { issue, comment },
  issue_dependencies: { action: 'blocking_added', blocking_issue: issue },
  issue_relates_to: { action: 'relates_to_added', issue },
  issues: { issue, action: 'opened' },
  label: { action: 'created', label: { id: 4, name: 'suivi' } },
  member: { action: 'added', member: { id: 5, login: 'demo' } },
  milestone: { action: 'created', milestone: { id: 2, title: 'Cible' } },
  package: { package: { id: 12 } },
  public: {},
  pull_request: { pull_request: issue, action: 'opened' },
  pull_request_review: { pull_request: issue, review: { id: 5, state: 'approved' } },
  pull_request_review_comment: { pull_request: issue, comment },
  pull_request_review_thread: { pull_request: issue, thread: { id: 6 }, action: 'resolved' },
  push: { ref: 'refs/heads/main', before: 'b'.repeat(40), after: sha },
  registry_package: { registry_package: { id: 12 } },
  release: { release: { id: 2, tag_name: 'v1' } },
  repository: { action: 'archived' },
  repository_ruleset: { action: 'created', repository_ruleset: { id: 6, name: 'Règles', enforcement: 'active' } },
  star: { action: 'created' },
  status: { id: 4, sha, state: 'success' },
  sub_issues: { action: 'sub_issue_added', parent_issue: issue },
  watch: { action: 'started' },
  workflow_job: { workflow_job: { ...check, run_id: 18 } },
  workflow_run: { workflow_run: check },
}

test('Catalogue GitHub · une livraison signée par événement de dépôt vérifie le classement du relais', () => {
  const dir = tempDir('superagent-catalogue-')
  const secret = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  for (const [name, { status, family }] of Object.entries(classification)) {
    assert.equal(status === 'hors-projet', !events[name].scopes.includes('repository'), name)
    if (status === 'hors-projet') continue
    const file = join(dir, name + '.json')
    const relay = createRepositoryHookRelay({ file, secret, token, provider: 'github', host: 'github.com',
      projectId: '8', repo: repository.full_name, now: () => Date.UTC(2026, 11, 19) })
    if (status === 'direct') assert.ok(Object.hasOwn(payloads, name), name)
    const raw = Buffer.from(JSON.stringify({ repository, sender: { id: 3, login: 'alice' }, ...payloads[name] }))
    const { status: code } = relay.post({
      'x-github-event': name, 'x-github-delivery': 'livraison-1',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
    }, raw)
    if (status === 'absent' || status === 'filtre' || status === 'protocole') {
      assert.equal(code, status === 'absent' ? 422 : 200, name)
      assert.equal(existsSync(file), false, name)
      assert.equal(family, null, name)
      continue
    }
    assert.equal(code, 202, name)
    const { records } = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(records.map(row => row.event.family), [family], name)
    const { type, social } = records[0].event
    assert.equal(type === 'activity' && !social, status === 'generique', name)
  }
})
