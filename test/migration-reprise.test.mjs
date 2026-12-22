import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { migrateProfiles } from '../scripts/migrer-etat.mjs'
import { applyWatcherAction, migrationPause } from '../lib/watch.js'

const host = 'lab.example.org'
const sessionId = 'cible'
const createdAt = '2026-03-19T13:03:00Z'
const reason = 'Migration suspendue. Vérifier la forge, le profil et la session avant toute reprise.'
const marker = { version: 1, owner: 'desktop' }
const base = { provider: 'gitlab', host, sessionId, createdAt, enabled: true, intervalSec: 60 }
const project = 'gitlab://' + host + '/demo/app'
const issue = { ...base, id: project + '#' + sessionId, repo: 'demo/app', projectId: 7, kind: 'issue' }
const pr = { ...issue, id: 'pr:' + issue.id, kind: 'pr', seenComments: {} }
const repo = { ...issue, id: 'repo:' + issue.id, kind: 'repository' }
const ordinary = { ...issue, id: 'gitlab:' + host + '/demo/libre#cible', repo: 'demo/libre', projectId: 8, enabled: false }
const rows = list => Object.fromEntries(list.map(w => [w.id, w]))

function setup(active = [issue, pr, repo]) {
  const home = tempDir('migration-reprise-')
  const dir = join(home, 'state', 'session-superagent')
  process.env.DSH_SUPERAGENT_STATE = dir
  assertTempStateDir('migration-reprise.test.mjs')
  const web = join(dir, 'profiles', 'web', 'watchers.json')
  const file = join(dir, 'watchers.json')
  mkdirSync(join(dir, 'profiles', 'web'), { recursive: true })
  const save = value => writeFileSync(file, JSON.stringify(value))
  save({ watchers: rows([...active, ordinary]) })
  const twins = active.map(w => ({ ...w, id: w.id.replace('gitlab://', 'gitlab:') }))
  writeFileSync(web, JSON.stringify({ watchers: rows(twins) }))
  const report = migrateProfiles({ home, gitlabHosts: [host], apply: true })
  assert.equal(report.suspended, active.length)
  const raw = () => readFileSync(file, 'utf8')
  return { home, file, save, raw,
    convert: () => migrateProfiles({ home, gitlabHosts: [host], apply: true }),
    emptyWeb: () => writeFileSync(web, JSON.stringify({ watchers: {} })),
    get: () => JSON.parse(raw()), web: () => readFileSync(web, 'utf8') }
}

process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
setup([])
const { apply, __test } = await import('../lib/index.js?reprise-migration')
const routes = new Map()
const tools = new Map()
const context = {
  agents: { currentInitiator: () => ({ id: sessionId }), get: id => ({ id, status: 'idle' }) },
  tools: { register: tool => tools.set(tool.name, tool) },
  webServer: { register: route => { routes.set(route.path, route); return () => {} } },
  get: () => null, on() {}, effect: fn => fn(), inject() {},
}
apply(context, { gitlabHosts: [host] })

async function request(body) {
  const url = '/session-superagent/' + (body ? 'watch' : 'state')
  const req = Object.assign(new EventEmitter(), { headers: {}, method: body ? 'POST' : 'GET', url })
  const res = { statusCode: 200, setHeader() {}, end(data) { this.body = JSON.parse(data) } }
  queueMicrotask(() => {
    if (body) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  await routes.get(url).handler(req, res)
  return res
}
const tool = async (name, args) => JSON.parse(await tools.get(name).execute({ ...args, format: 'json' }))

test('Une pause de migration nécessite le marqueur du profil et le motif reconnu', () => {
  for (const [profileMigration, migrationReason, blocked] of [
    [marker, reason, true], [marker, undefined, false], [undefined, reason, false],
    [{ owner: 'web', version: 1 }, reason, false], [{ ...marker, version: 2 }, reason, false],
    [marker, 'texte libre', false],
  ]) {
    const w = { ...ordinary, lastError: reason, migrationReason }
    const state = { profileMigration, watchers: rows([w]) }
    assert.equal(migrationPause(state, w), blocked ? reason : null)
    const result = applyWatcherAction(state, { id: w.id, action: 'resume' })
    assert.equal(result.ok, !blocked)
    assert.equal(w.enabled, !blocked)
    if (blocked) assert.equal(result.error, reason)
  }
})

test('Le serveur maintient le motif même après une réactivation par une ancienne version ou la restauration du secours', async () => {
  for (const backup of [false, true]) {
    const h = setup()
    const value = h.get()
    Object.assign(value.watchers[issue.id], { enabled: true, lastError: null })
    h.save(value)
    if (backup) {
      writeFileSync(h.file + '.bak', h.raw())
      writeFileSync(h.file, '{')
    }
    const state = await request()
    const w = state.body.watchers.find(row => row.id === issue.id)
    assert.equal(w.enabled, false)
    assert.equal(w.lastError, reason)
    assert.equal(w.migrationPending, true)
    assert.ok(!Object.hasOwn(state.body.watchers.find(row => row.id === ordinary.id), 'migrationPending'))
    assert.equal(state.body.watchers.find(row => row.id === ordinary.id).lastError, null)
    const result = __test.writeState({ watchers: {} })
    assert.ok(!result.writeError)
    assert.equal(h.get().watchers[issue.id].enabled, false)
    assert.equal(h.get().watchers[issue.id].migrationReason, reason)
  }
})

test('Un ancien secours Desktop ne peut pas réactiver une veille en conflit avec Web', async () => {
  for (const w of [issue, { ...issue, id: project + '2#' + sessionId, repo: 'demo/app2', projectId: '7' },
    { ...issue, enabled: false }]) {
    const h = setup([issue])
    const web = h.web()
    const before = h.raw()
    writeFileSync(h.file + '.bak', JSON.stringify({ watchers: rows([w]) }))
    h.convert()
    writeFileSync(h.file, '{')
    const state = await request()
    const blocked = state.body.watchers.find(row => row.id === issue.id)
    assert.equal(blocked?.enabled, false)
    assert.equal(blocked.migrationPending, true)
    assert.equal((await request({ action: 'resume', id: issue.id })).statusCode, 409)
    assert.equal(h.web(), web)
    const expected = JSON.parse(before).watchers
    // À la relecture, le serveur réinitialise les compteurs d’erreur des veilles suspendues.
    Object.assign(expected[issue.id], { lastErrorAt: null, consecutiveFailures: 0, needsReauth: false })
    assert.deepEqual(h.get().watchers, expected)
  }
})

function checkBackupOnly(compact) {
  const h = setup([issue])
  if (compact) h.save(h.get())
  const file = h.file + '.bak'
  const backup = JSON.stringify({ watchers: rows([issue]), drafts: { note: 'historique' } }) + '\r\n'
  writeFileSync(file, backup)
  const before = h.raw()
  const web = h.web()
  const plan = migrateProfiles({ home: h.home, gitlabHosts: [host] })
  assert.equal(plan.changed, true)
  assert.equal(plan.applied, false)
  assert.equal(readFileSync(file, 'utf8'), backup)
  const { backupId } = h.convert()
  assert.equal(backupId, plan.backupId)
  assert.ok(backupId)
  assert.equal(h.raw(), before)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.equal(h.convert().changed, false)
  assert.equal(h.convert().changed, false)
  const restore = () => migrateProfiles({ home: h.home, restore: backupId, apply: true })
  writeFileSync(file, before + '\n')
  assert.throws(restore, /modifié/)
  assert.equal(readFileSync(file, 'utf8'), before + '\n')
  writeFileSync(file, before)
  assert.equal(restore().applied, true)
  assert.equal(readFileSync(file, 'utf8'), backup)
  assert.equal(h.raw(), before)
  assert.equal(h.web(), web)
}

test('Corriger seulement le secours Desktop permet deux relances et une restauration exacte', () => checkBackupOnly(false))
test('Le secours dangereux reste corrigé quand le fichier principal est compact', () => checkBackupOnly(true))

test('Un secours Desktop sans risque garde ses propres données et sa révision', () => {
  const h = setup([issue])
  for (const state of [
    { watchers: rows([{ ...ordinary, enabled: true }]) },
    { watchers: rows([pr, { ...issue, sessionId: 'autre', id: project + '#autre' }]) },
    { ...h.get(), drafts: { note: 'historique' } },
  ]) {
    const backup = JSON.stringify({ ...state, modularVersion: 0 }) + '\r\n'
    writeFileSync(h.file + '.bak', backup)
    assert.equal(h.convert().changed, false)
    assert.equal(readFileSync(h.file + '.bak', 'utf8'), backup)
  }
})

test('Le secours Desktop ne peut pas recréer une veille retirée dont Web reste propriétaire', async () => {
  const h = setup([issue])
  assert.equal((await request({ action: 'delete', id: issue.id })).statusCode, 200)
  h.convert()
  const before = h.raw()
  writeFileSync(h.file + '.bak', JSON.stringify({ watchers: rows([issue]) }))
  assert.equal(h.convert().changed, true)
  assert.equal(h.raw(), before)
  writeFileSync(h.file, '{')
  assert.equal((await request({ sessionId, repo: project })).statusCode, 409)
  assert.equal(h.get().watchers[issue.id], undefined)
})

test('Les reprises individuelles, groupées ou discrètes ne réactivent aucune veille en conflit', async () => {
  const h = setup()
  const before = h.raw()
  const web = h.web()
  for (const payload of [
    { id: repo.id, catchUp: 'journal', sessionId },
    { id: issue.id, sessionId },
    ...[issue, pr, repo].map(row => ({ id: row.id, createdAt })),
  ]) {
    const response = await request({ action: 'resume', ...payload })
    assert.equal(response.statusCode, 409)
    assert.equal(response.body.error, reason)
    assert.equal(response.body.code, 'migration_pending')
    assert.equal(h.raw(), before)
    assert.equal(h.web(), web)
  }
  for (const { id } of [issue, pr, repo]) {
    const poll = await request({ action: 'poll', id })
    assert.equal(poll.statusCode, 409)
    assert.deepEqual(poll.body, { error: reason, code: 'paused' })
  }
  const paused = await request({ action: 'poll', id: ordinary.id })
  assert.equal(paused.statusCode, 409)
  assert.equal(paused.body.code, 'paused')
  assert.match(paused.body.error, /Reprendre/)
  assert.equal(h.raw(), before)
  assert.equal(h.web(), web)
  assert.equal((await request({ action: 'resume', id: ordinary.id })).statusCode, 200)
  assert.equal(h.get().watchers[ordinary.id].enabled, true)
  assert.ok(!h.get().watchers[repo.id].repositoryJournal?.quietBefore)
})

test('Sans dépôt, watch_ack explique le blocage des tickets sans masquer une cible active', async () => {
  const h = setup([issue])
  const before = h.raw()
  const args = { number: 42 }
  assert.deepEqual(await tool('watch_ack', args), { schemaVersion: 1, ok: false, error: reason })
  assert.ok((await tools.get('watch_ack').execute(args)).includes(reason))
  assert.equal(h.raw(), before)
  const state = h.get()
  Object.assign(state.watchers[ordinary.id], { enabled: true, observe: true })
  h.save(state)
  assert.match((await tool('watch_ack', args)).error, /observation seule/)
  assert.match((await tool('watch_ack', { ...args, repo: 'demo/inconnu' })).error, /watch_start/)
})

test('Lorsque la seule PR est suspendue par migration, les outils ne proposent pas de l’acquitter', async () => {
  const h = setup([pr])
  const state = h.get()
  delete state.watchers[ordinary.id]
  h.save(state)
  const before = h.raw()
  for (const args of [{ number: 42 }, { number: 42, repo: project }]) {
    assert.equal((await tool('watch_ack', args)).error, reason)
  }
  const status = await tool('watch_status', {})
  assert.equal(status.prWatchersOnly, 1)
  assert.deepEqual(status.watchers, [])
  assert.match(status.hint, /watch_pr_status/)
  assert.doesNotMatch(status.hint, /watch_pr_ack/)
  assert.ok(status.hint.includes(reason))
  assert.ok((await tools.get('watch_status').execute({})).includes(status.hint))
  assert.ok((await tools.get('watch_pr_status').execute({})).includes(reason))
  assert.equal(h.raw(), before)
  const active = { ...ordinary, id: 'pr:' + ordinary.id, enabled: true, kind: 'pr' }
  h.save({ ...state, watchers: { ...state.watchers, [active.id]: active } })
  const mixed = await tool('watch_status', {})
  assert.equal(mixed.prWatchersOnly, 2)
  assert.ok(mixed.hint.includes(pr.repo))
  assert.ok(!mixed.hint.includes(active.repo))
  assert.match((await tool('watch_ack', { number: 42, repo: active.repo })).error, /watch_pr_ack/)
  delete state.watchers[pr.id].migrationReason
  state.watchers[pr.id].enabled = true
  h.save(state)
  assert.match((await tool('watch_status', {})).hint, /watch_pr_ack/)
  assert.match((await tool('watch_ack', { number: 42 })).error, /watch_pr_ack/)
})

const github = { ...issue, provider: 'github', host: undefined, id: 'demo/app#cible' }

test('watch_status restitue le motif entier sur GitHub et GitLab, même si les noms se confondent', async () => {
  const h = setup([pr, github, issue, repo])
  const before = h.raw()
  const text = await tools.get('watch_status').execute({})
  assert.equal(text.split(reason).length - 1, 3)
  assert.doesNotMatch(text, /Dernier échec/)
  const { watchers } = await tool('watch_status', {})
  assert.equal(watchers.length, 4)
  assert.equal(watchers.filter(w => w.lastError === reason && !w.enabled).length, 3)
  assert.equal(watchers.find(w => w.id === ordinary.id).lastError, null)
  assert.equal(Object.hasOwn(watchers.find(w => w.provider === 'github'), 'id'), false)
  assert.ok(watchers.every(w => !Object.hasOwn(w, 'migrationPending')))
  assert.equal(h.raw(), before)
})

test('watch_doctor écarte les sondes GitLab en migration et conserve la vérification des autres dépôts', async t => {
  const h = setup()
  const before = h.raw()
  const probes = []
  t.mock.method(globalThis, 'fetch', async url => {
    const path = decodeURIComponent(new URL(url).pathname)
    probes.push(path)
    return Response.json(path.endsWith('/labels') ? [] : { id: 8 })
  })
  const result = await tool('watch_doctor', { repo: project })
  assert.deepEqual(probes, [])
  assert.equal(result.repoScan, null)
  assert.equal(result.checks.filter(row => row.status === 'warn' && row.text.includes(reason)).length, 3)
  assert.doesNotMatch(JSON.stringify(result), /watch_ack|watch_start/)
  const text = await tools.get('watch_doctor').execute({})
  assert.ok(text.includes(reason))
  assert.match(text, /watch_ack/)
  assert.deepEqual(probes, ['/api/v4/projects/demo/libre', '/api/v4/projects/demo/libre/labels'])
  assert.equal(h.raw(), before)
})

test('Une seule veille GitHub bloquée ne déclenche ni authentification ni découverte de dépôts', async t => {
  const h = setup([github])
  const state = h.get()
  delete state.watchers[ordinary.id]
  h.save(state)
  let probes = 0
  t.after(__test.setRepoScanExec(async () => { probes++; return { code: 1 } }))
  const result = await tool('watch_doctor', {})
  assert.equal(probes, 0)
  assert.equal(result.repoScan, null)
  assert.ok(result.checks.some(row => row.status === 'warn' && row.text.includes(reason)))
  assert.doesNotMatch(JSON.stringify(result), /authentification|watch_start|watch_ack/i)
  h.save({ watchers: {} })
  await tool('watch_doctor', {})
  assert.ok(probes > 0)
})

test('La découverte GitHub exclut la PR sous migration et examine les dépôts actifs ou sans veille', async t => {
  const blocked = { ...github, kind: 'pr', id: 'pr:' + github.id }
  const h = setup([blocked])
  const state = h.get()
  delete state.watchers[ordinary.id]
  const active = { ...blocked, repo: 'demo/actif', id: 'pr:demo/actif#cible', projectId: 9 }
  state.watchers[active.id] = active
  h.save(state)
  const queried = []
  t.after(__test.setRepoScanExec(async (args, options) => {
    if (args[1] !== 'graphql') {
      const list = ['Demo/App', 'demo/actif', 'demo/inconnu'].map(full_name => ({ full_name, push: true }))
      return { code: 0, stdout: JSON.stringify(list) }
    }
    const { query } = JSON.parse(options.input)
    const data = { viewer: { login: 'test' } }
    for (const [, alias, owner, name] of query.matchAll(/(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)) {
      queried.push(owner + '/' + name)
      const empty = { totalCount: 0, nodes: [] }
      data[alias] = { nameWithOwner: owner + '/' + name, issues: empty, pullRequests: empty }
    }
    return { code: 0, stdout: JSON.stringify({ data }) }
  }))
  const result = await tool('watch_doctor', {})
  assert.deepEqual(queried.sort(), ['demo/actif', 'demo/inconnu'])
  assert.equal(result.repoScan.scannedRepos, 2)
  assert.equal(result.repoScan.unwatched, 1)
  assert.ok(result.checks.some(row => row.text.includes(reason)))
})

test('Modifier la veille sans la réactiver reste possible, y compris si la cible est suspendue', async () => {
  const h = setup()
  const edit = { id: issue.id, repo: project, sessionId, createdAt, goal: 'conserver' }
  for (const enabled of [true, 1, 'true', null]) {
    const response = await request({ ...edit, enabled })
    assert.equal(response.statusCode, 409)
    assert.equal(response.body.error, reason)
  }
  const response = await request(edit)
  assert.equal(response.statusCode, 200)
  assert.equal(h.get().watchers[issue.id].goal, edit.goal)
  assert.equal(h.get().watchers[issue.id].enabled, false)
  assert.equal((await request({ action: 'resume', id: issue.id })).statusCode, 409)
  assert.equal((await request({ action: 'delete', id: issue.id })).statusCode, 200)
  assert.equal(h.get().watchers[issue.id], undefined)
})

test('Les commandes de création et les acquittements visent uniquement les veilles autorisées', async () => {
  const h = setup()
  const before = h.raw()
  for (const [name, params] of [
    ['watch_start', {}], ['watch_start', { resume: true }],
    ['watch_start', { repositoryRule: { preset: 'all', delivery: 'notify' } }],
    ['watch_pr_start', {}], ['watch_ack', { number: 42, comment: true, note: 'ne pas livrer' }],
    ['watch_pr_ack', { pr: 7, commentId: 5 }],
  ]) {
    const result = await tool(name, { repo: project, ...params })
    assert.equal(result.ok, false, name)
    assert.equal(result.error, reason, name)
    assert.equal(h.raw(), before)
  }
  const amend = await tool('watch_start', { repo: project, resume: false, goal: 'détail' })
  assert.equal(amend.ok, true)
  assert.equal(h.get().watchers[issue.id].enabled, false)
  assert.equal(h.get().watchers[issue.id].goal, 'détail')
  const ok = await tool('watch_start', { repo: 'gitlab://' + host + '/demo/libre' })
  assert.equal(ok.ok, true)
  assert.equal(h.get().watchers[ordinary.id].enabled, true)
})

test('Aucune application partielle d’un lot contenant une cible en conflit, même sous une autre casse', async () => {
  const h = setup()
  const before = h.raw()
  const alias = 'gitlab://' + host + '/Demo/App'
  for (const name of ['watch_start', 'watch_pr_start']) {
    const result = await tool(name, { repo: 'gitlab://' + host + '/demo/libre, ' + alias })
    assert.equal(result.ok, false)
    assert.equal(result.error, reason)
    assert.equal(h.raw(), before)
  }
  const result = await request({ sessionId, repo: alias })
  assert.equal(result.statusCode, 409)
  assert.equal(result.body.error, reason)
  assert.equal(h.raw(), before)
})

test('Sous verrou, une écriture ancienne ou un changement de chemin ne lève pas la suspension', () => {
  const h = setup()
  const before = h.raw()
  const alias = { ...issue, id: 'gitlab:' + host + '/demo/renomme#cible', repo: 'demo/renomme', projectId: '7' }
  for (const row of [issue, alias]) {
    const result = __test.writeState({ watchers: rows([row]) })
    assert.equal(result.writeError?.code, 'migration_pending')
    assert.equal(result.writeError?.message, reason)
    assert.equal(h.raw(), before)
  }
  const stale = { ...issue, enabled: false, migrationReason: null }
  const saved = __test.writeState({ profileMigration: null, watchers: rows([stale]) })
  assert.ok(!saved.writeError)
  assert.deepEqual(h.get().profileMigration, marker)
  assert.equal(h.get().watchers[issue.id].migrationReason, reason)
})

test('Une autre forge, une autre instance, un autre type ou une autre session restent indépendants', () => {
  setup([issue])
  const others = [
    { ...issue, provider: 'github', host: undefined, id: 'demo/app#cible' },
    { ...issue, host: undefined, id: 'gitlab:demo/app#cible' },
    { ...issue, sessionId: 'autre', id: project + '#autre' }, pr, repo,
  ]
  const result = __test.writeState({ watchers: rows(others) })
  assert.ok(!result.writeError)
  for (const item of others) assert.ok(result.watchers[item.id].enabled)
})

test('Le retrait de la copie Desktop ne permet pas de recréer un doublon avec Web', async () => {
  const h = setup([issue])
  const web = h.web()
  assert.equal((await request({ action: 'delete', id: issue.id })).statusCode, 200)
  assert.equal(h.get().watchers[issue.id], undefined)
  for (const step of ['suppression', 'nouvel examen']) {
    if (step === 'nouvel examen') h.convert()
    const before = h.raw()
    const create = await request({ sessionId, repo: project })
    assert.equal(create.statusCode, 409, step)
    assert.equal(create.body.code, 'migration_pending')
    const result = await tool('watch_start', { repo: project.replace('demo/app', 'Demo/App') })
    assert.equal(result.error, reason)
    const renamed = { ...issue, id: project + '2#' + sessionId, repo: 'demo/app2' }
    assert.equal(__test.writeState({ watchers: rows([renamed]) }).writeError?.code, 'migration_pending')
    assert.equal(h.raw(), before)
    assert.equal(h.web(), web)
  }
  assert.equal(h.convert().changed, false)
  h.emptyWeb()
  assert.equal((await request({ sessionId, repo: project })).statusCode, 409)
  assert.equal(h.convert().changed, true)
  assert.equal(h.convert().changed, false)
  assert.equal((await request({ sessionId, repo: project })).statusCode, 200)
})

test('La réservation d’une veille retirée ne vise ni une autre session ni un autre type', async () => {
  const h = setup([issue])
  assert.equal((await request({ action: 'delete', id: issue.id })).statusCode, 200)
  const ids = h.get().profileMigration.reserved
  assert.equal(ids.length, 2)
  assert.ok(ids.every(value => /^[a-f0-9]{64}$/.test(value)))
  const other = { ...issue, sessionId: 'distincte', id: project + '#distincte' }
  const ok = __test.writeState({ watchers: rows([pr, repo, other]) })
  assert.ok(!ok.writeError)
  for (const w of [pr, repo, other]) assert.equal(h.get().watchers[w.id].enabled, true)
  assert.equal((await request({ sessionId, repo: project })).statusCode, 409)
})
