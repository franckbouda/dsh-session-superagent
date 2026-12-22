import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { repositoryRule, repositoryStatus } from '../lib/repository-rules.js'

process.env.DSH_HOME = tempDir('suivi-compte-hote-')
process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-compte-demarrage-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'GL_TOKEN']) delete process.env[name]
const { __test } = await import('../lib/index.js')
const brand = { locale: 'fr', gitlabHosts: ['git.exemple.fr'] }
const repo = 'demo/app'
const at = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
const ticket = { id: 1, iid: 1, number: 1, title: 'Ticket ordinaire', created_at: at(1) }

function fixture(provider, { mixed = false } = {}) {
  const dir = tempDir('suivi-compte-prive-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.GH_CONFIG_DIR = tempDir('suivi-compte-gh-')
  assertTempStateDir('suivi-compte-prive')
  const gl = provider === 'gitlab'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const id = gl ? 'repo:gitlab:git.exemple.fr/demo/app#suivi' : 'repo:demo/app#suivi'
  const routes = gl ? ['vulnerabilities', 'audit_events']
    : ['code-scanning/alerts', 'dependabot/alerts', 'secret-scanning/alerts']
  const types = gl ? ['vulnerability', 'audit'] : ['codeAlert', 'dependencyAlert', 'secretAlert']
  const rule = repositoryRule(mixed
    ? { families: ['issues', 'activity'], types: ['issue', ...types], delivery: 'inbox' }
    : { families: ['activity'], types, delivery: 'notify' })
  const watcher = { id, kind: 'repository', provider, repo, projectId: 12, sessionId: 'suivi',
    ...(gl ? { host: brand.gitlabHosts[0] } : {}), enabled: true, batchLimit: 5, createdAt: at(0), repositoryRule: rule }
  assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
  const live = () => __test.readState().watchers[id]
  const view = () => repositoryStatus(live())
  const messages = []
  const agent = { id: 'suivi', status: 'running', followup: m => messages.push(m.content[0].text) }
  const ctx = { agents: { get: sid => sid === agent.id ? agent : undefined } }
  const project = { id: 12, [gl ? 'path_with_namespace' : 'full_name']: repo,
    permissions: gl ? { project_access: { access_level: 40 } } : { pull: true, push: true, admin: true } }
  function signal(route, number, account) {
    if (route === 'audit_events') return { id: number, entity_type: 'Project', entity_id: 12,
      author_id: account || 35, created_at: at(number) }
    return { ...(gl ? { id: number, project_id: 12, state: 'detected' } : { number, state: 'open' }),
      created_at: at(number), updated_at: at(number) }
  }
  async function poll({ account, issues = [], signals = [] } = {}) {
    const calls = []
    const during = []
    const current = live()
    await __test.pollRepository(ctx, current, 60000, brand, {
      accountRequest: async path => {
        calls.push(path)
        return account ? { status: 200, data: { id: account, username: 'membre', login: 'membre' } } : { status: 503 }
      },
      request: async path => {
        const route = path === root ? 'projet' : path.slice(root.length + 1).split('?')[0]
        calls.push(route)
        during.push(view())
        if (path === root) return { status: 200, data: project }
        if (route === 'issues') return { status: 200, data: issues }
        if (routes.includes(route)) return { status: 200, data: signals.map(n => signal(route, n, account)) }
        return { status: 200, data: [] }
      },
    })
    assert.equal(calls[0], 'user')
    return { calls, during, privateReads: calls.filter(route => routes.includes(route)), status: view() }
  }

  // Produire une vraie file privée et un journal de décisions, puis rejouer
  // le format antérieur à la liaison du compte. Une notification déjà publiée
  // dans le panneau peut coexister avec les envois en attente de la session.
  async function orphan(backup) {
    await poll({ account: 35 })
    await poll({ account: 35, signals: [8] })
    const file = join(dir, 'watchers.json')
    const state = JSON.parse(readFileSync(file, 'utf8'))
    const saved = state.watchers[id]
    assert.equal(saved.forgeAccount.id, '35')
    delete saved.forgeAccount
    delete saved.forgeRights
    const journal = saved.repositoryJournal
    assert.deepEqual(journal.pending.map(row => row.type).sort(), [...types].sort())
    const oldIds = journal.pending.map(row => row.id)
    journal.inbox = [{ ...journal.pending.shift(), delivery: 'inbox', notificationId: 'a'.repeat(64), notifiedAt: at(9) }]
    journal.lastNotifiedAt = at(9)
    writeFileSync(file + '.bak', JSON.stringify(state))
    writeFileSync(file, backup ? '{' : JSON.stringify(state))
    assert.equal(live().id, id)
    assert.equal(live().forgeAccount, undefined)
    if (backup) assert.equal(JSON.parse(readFileSync(file, 'utf8')).watchers[id].id, id)
    agent.status = 'idle'
    return oldIds
  }
  return { live, view, messages, poll, orphan, routes, types }
}

function assertIsolated(status) {
  assert.deepEqual(status.decisions, [])
  assert.deepEqual(status.notifications || [], [])
  assert.equal(status.unread || 0, 0)
  assert.equal(status.pending, 0)
  assert.equal(status.pendingSince, null)
  assert.equal(status.lastReceivedAt, null)
  assert.ok(!status.lastNotifiedAt)
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · compte non vérifiable sans quota · les tickets continuent, les listes privées attendent', async () => {
    const f = fixture(provider, { mixed: true })
    const first = await f.poll()
    const next = await f.poll({ issues: [ticket], signals: [8] })
    for (const step of [first, next]) {
      assert.ok(step.calls.includes('projet') && step.calls.includes('issues'))
      assert.deepEqual(step.privateReads, [])
      assert.equal(step.status.coverage.issues.status, 'active')
      assert.notEqual(step.status.coverage.activity.status, 'active')
      assert.match(step.status.coverage.activity.reason, /compte|identité|authentifi/i)
    }
    assert.equal(f.live().forgeAccount, undefined)
    assert.deepEqual(next.status.notifications.map(row => row.title), [ticket.title])
    assert.deepEqual(next.status.decisions.map(row => row.type), ['issue'])
    const linked = await f.poll({ account: 99, issues: [ticket], signals: [8] })
    assert.equal(f.live().forgeAccount.id, '99')
    assert.deepEqual(linked.privateReads.sort(), [...f.routes].sort())
    assert.deepEqual(linked.status.notifications, next.status.notifications)
    const fresh = await f.poll({ account: 99, issues: [ticket], signals: [9, 8] })
    assert.deepEqual(fresh.status.notifications.map(row => row.type).sort(), ['issue', ...f.types].sort())
    assert.deepEqual(f.messages, [])
  })

  for (const backup of [false, true]) {
    const origin = backup ? 'restauration du .bak' : 'état principal'
    test(provider + ' · ' + origin + ' · une première liaison ne rattache aucune ancienne alerte au nouveau compte', async () => {
      const f = fixture(provider)
      const oldIds = await f.orphan(backup)
      assertIsolated(f.view())
      const linked = await f.poll({ account: 99, signals: [12] })
      assert.equal(f.live().forgeAccount.id, '99')
      assert.deepEqual(linked.privateReads.sort(), [...f.routes].sort())
      for (const view of linked.during) assertIsolated(view)
      assertIsolated(linked.status)
      const archive = f.live().repositoryJournal.unboundAlerts
      assert.deepEqual([...archive.inbox, ...archive.pending].map(x => x.id).sort(), [...oldIds].sort())
      assert.deepEqual(f.messages, [])
      const fresh = await f.poll({ account: 99, signals: [13, 12] })
      assert.deepEqual(fresh.status.decisions.map(row => row.type).sort(), [...f.types].sort())
      assert.ok(fresh.status.decisions.every(row => !oldIds.includes(row.id)))
      assert.equal(fresh.status.pending, 0)
      assert.equal(fresh.status.unread || 0, 0)
      assert.equal(f.messages.length, 1)
      const replay = await f.poll({ account: 99, signals: [13, 12] })
      assert.deepEqual(replay.status.decisions, fresh.status.decisions)
      assert.deepEqual(f.live().repositoryJournal.unboundAlerts, archive)
      assert.equal(f.messages.length, 1)
    })
  }
}
