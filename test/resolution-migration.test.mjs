import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { migrateProfiles } from '../scripts/migrer-etat.mjs'

const host = 'lab.example.org'
const project = 'gitlab://' + host + '/demo/app'
const sessionId = 'cible'
const createdAt = '2026-03-19T13:03:00Z'
const issue = { id: project + '#' + sessionId, repo: 'demo/app', projectId: 7, kind: 'issue',
  provider: 'gitlab', host, sessionId, createdAt, enabled: true, intervalSec: 3600, goal: 'objectif conservé',
  seen: { 43: createdAt }, ackLabel: 'déjà traité', filters: { labels: ['priorité'] } }
const short = { ...issue, id: issue.id.replace('gitlab://', 'gitlab:') }
const rows = list => Object.fromEntries(list.map(w => [w.id, w]))

process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
process.env.DSH_SUPERAGENT_STATE = tempDir('migration-initial-')
assertTempStateDir('resolution-migration.test.mjs')
const { apply } = await import('../lib/index.js?resolution-migration')
const routes = new Map()
const tools = new Map()
const context = {
  agents: { currentInitiator: () => ({ id: sessionId }), get: id => ({ id, status: 'idle' }) },
  tools: { register: tool => tools.set(tool.name, tool) },
  webServer: { register: route => { routes.set(route.path, route); return () => {} } },
  get: () => null, on() {}, effect: fn => fn(), inject() {},
}
apply(context, { gitlabHosts: [host] })

function setup(desktop, web) {
  const home = tempDir('migration-resolution-')
  const root = join(home, 'state', 'session-superagent')
  const dirs = { desktop: root, web: join(root, 'profiles', 'web') }
  mkdirSync(dirs.web, { recursive: true })
  const file = p => join(dirs[p], 'watchers.json')
  const read = (p = 'desktop') => readFileSync(file(p), 'utf8')
  const state = p => JSON.parse(read(p))
  const use = p => {
    process.env.DSH_SUPERAGENT_STATE = dirs[p]
    assertTempStateDir('resolution-migration.test.mjs')
  }
  writeFileSync(file('desktop'), JSON.stringify({ watchers: rows(desktop),
    drafts: { exemple: { body: 'brouillon de test' } },
    outbox: [{ status: 'pending', ticketId: 'ticket:gitlab@' + host + ':demo/app#43',
      channel: { type: 'ack', provider: 'gitlab', host, sessionId, repo: issue.repo, number: '43',
        watcherId: issue.id, watcherCreatedAt: createdAt, projectId: 7 } }] }))
  writeFileSync(file('web'), JSON.stringify({ watchers: rows(web) }))
  const run = (args = {}) => migrateProfiles({ home, gitlabHosts: [host], ...args })
  const convert = () => run({ apply: true })
  convert()
  use('desktop')
  return { use, read, state, run, convert }
}

async function action(w, action) {
  const url = '/session-superagent/watch'
  const req = Object.assign(new EventEmitter(), { headers: {}, method: 'POST', url })
  const res = { statusCode: 200, setHeader() {}, end(data) { this.body = JSON.parse(data) } }
  queueMicrotask(() => {
    req.emit('data', Buffer.from(JSON.stringify({ id: w.id, createdAt, sessionId, action })))
    req.emit('end')
  })
  await routes.get(url).handler(req, res)
  return res.statusCode
}
const tool = async (name, args) => JSON.parse(await tools.get(name).execute({ ...args, format: 'json' }))

function assertRetained(h, keep, expected) {
  const state = h.state()
  const w = state.watchers[keep.id]
  assert.equal(w.enabled, expected)
  assert.equal(w.migrationReason, undefined)
  assert.ok(!w.lastError)
  assert.equal(w.createdAt, createdAt)
  assert.equal(w.goal, issue.goal)
  assert.equal(w.ackLabel, issue.ackLabel)
  assert.deepEqual(w.seen, issue.seen)
  assert.deepEqual(w.filters, issue.filters)
  assert.equal(state.drafts.exemple.body, 'brouillon de test')
  assert.equal(state.outbox[0].status, 'gone')
}

test('Après arbitrage entre profils, conserver la veille choisie et réexaminer les deux profils avant toute reprise', async () => {
  const other = { ...short, repo: 'demo/renomme', id: 'gitlab:' + host + '/demo/renomme#cible', projectId: '7' }
  for (const twin of [short, other]) {
    const h = setup([issue], [twin])
    assert.equal(await action(issue, 'resume'), 409)
    h.use('web')
    assert.equal((await tool('watch_stop', { repo: twin.id })).ok, true)
    assert.equal(h.convert().duplicates, 1, 'Une simple pause ne décide pas du propriétaire')
    assert.equal((await tool('watch_stop', { repo: twin.id, delete: true })).id, twin.id)
    h.use('desktop')
    assert.equal(await action(issue, 'resume'), 409)
    const web = h.read('web')
    const before = h.read()
    const plan = h.run()
    assert.equal(plan.duplicates, 0)
    assert.equal(plan.changed, true)
    assert.equal(h.read(), before)
    assert.equal(await action(issue, 'resume'), 409)
    const converted = h.convert()
    assert.equal(converted.backupId, plan.backupId)
    assert.equal(h.convert().changed, false)
    assertRetained(h, issue, false)
    assert.equal(h.read('web'), web)
    assert.equal(await action(issue, 'resume'), 200)
    assertRetained(h, issue, true)
    assert.equal(h.read('web'), web)
  }
  const h = setup([issue], [short])
  const before = h.read('web')
  assert.equal(await action(issue, 'delete'), 200)
  assert.equal(h.convert().duplicates, 0)
  assert.equal(h.read('web'), before)
  assert.deepEqual(h.state().watchers, {})
  assert.equal(h.state('web').watchers[short.id].enabled, true)
})

test('Un doublon local se règle par sa clé exacte, sans perdre la génération, les filtres ni les reçus de la veille conservée', async () => {
  for (const [keep, drop] of [[issue, short], [short, issue]]) {
    const h = setup([issue, short], [])
    assert.equal(h.run().duplicates, 2)
    assert.equal(await action(keep, 'resume'), 409)
    const removed = await tool('watch_stop', { repo: drop.id, delete: true })
    assert.equal(removed.id, drop.id)
    assert.equal(removed.deleted, true)
    assert.equal((await tool('watch_start', { repo: project })).ok, false)
    h.run({ gitlabHosts: [], apply: true })
    assert.equal(await action(keep, 'resume'), 409, 'L’hôte doit aussi être vérifié')
    const before = h.read()
    const result = h.convert()
    assert.equal(result.duplicates, 0)
    assert.equal(h.convert().changed, false)
    assertRetained(h, keep, false)
    h.run({ restore: result.backupId, apply: true })
    assert.equal(h.read(), before)
    assert.equal(await action(keep, 'resume'), 409)
    h.convert()
    assert.equal((await tool('watch_start', { repo: project })).ok, true)
    assert.equal(Object.keys(h.state().watchers).length, 1)
    assertRetained(h, keep, true)
  }
})
