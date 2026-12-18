import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule } from '../lib/repository-rules.js'
import { rapprocherEnvoi } from '../scripts/rapprocher-envoi.mjs'

const script = 'scripts/rapprocher-envoi.mjs'
const creation = '2020-03-26T14:00:00.000Z'
const session = 'session-privee'
const id = 'repo:gitlab://git.exemple.fr/equipe/demo#' + session
const at = '2026-03-30T00:15:00.000Z'
const apply = plan => ['--appliquer-hors-ligne', '--creation', plan.creation, '--lot', plan.lot]

function options(home, profile, watcher, action, extra = []) {
  return ['--home', home, '--profil', profile, '--veille', watcher,
    '--session', session, '--decision', action, ...extra]
}

function command(...args) {
  return spawnSync(process.execPath, [script, ...options(...args)], { encoding: 'utf8' })
}

function simulate(...args) {
  const plan = rapprocherEnvoi(options(...args))
  assert.doesNotMatch(JSON.stringify(plan), /session-privee|titre-prive|privee-existante|git\.exemple\.fr/)
  assert.equal(plan.applique, false)
  assert.match(plan.lot, /^[0-9a-f]{64}$/)
  assert.equal(plan.creation, creation)
  return plan
}

function fixture() {
  const home = tempDir('rapprochement-')
  const dir = join(home, 'state', 'session-superagent')
  const dirWeb = join(dir, 'profiles', 'web')
  mkdirSync(dirWeb, { recursive: true })
  const desktop = join(dir, 'watchers.json')
  const web = join(dirWeb, 'watchers.json')
  const rule = repositoryRule({ preset: 'all', delivery: 'notify' })
  const pending = ['1', '2', '3'].map(n => ({ id: n.repeat(32), title: 'titre-prive', delivery: 'notify', matched: true }))
  const entry = {
    id, kind: 'repository', provider: 'gitlab', host: 'git.exemple.fr', repo: 'equipe/demo',
    sessionId: session, createdAt: creation, enabled: false, batchLimit: 2, maxWakesPerHour: 3,
    sessionMaxWakes: 7, wakeTimes: ['2026-03-29T23:59:00Z'], repositoryRule: rule,
    repositoryJournal: {
      state: { schemaVersion: 1, provider: 'gitlab', host: 'git.exemple.fr', repo: 'equipe/demo', projectId: '23' },
      revision: 14, pending, pendingSince: at, reservation: { at, ids: pending.slice(0, 2).map(row => row.id) },
      receipts: [{ ids: ['ancienne'], at: creation }], seen: pending.map(row => row.id),
    },
  }
  const state = { schemaVersion: 1, modularVersion: 34, watchers: { [id]: entry, autre: { enabled: false } },
    drafts: { texte: 'privee-existante' } }
  const raw = JSON.stringify(state)
  for (const file of [desktop, web]) writeFileSync(file, raw)
  return { home, desktop, web, entry, state, raw, dir }
}

test('Un lot reçu ne retire que les premiers éléments réservés de la bonne veille Web', () => {
  const { home, desktop, web, raw, state, entry } = fixture()
  const input = [home, 'web', id, 'recu']
  const plan = simulate(...input)
  assert.equal(plan.nombre, 2)
  assert.equal(plan.attenteApres, 1)
  assert.equal(readFileSync(web, 'utf8'), raw)
  assert.ok(!existsSync(web + '.bak'))
  const result = command(...input, apply(plan))
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).applique, true)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(readFileSync(web + '.bak', 'utf8'), raw)
  if (process.platform !== 'win32') {
    for (const path of [web, web + '.bak']) assert.equal(statSync(path).mode & 0o077, 0)
  }
  const current = JSON.parse(readFileSync(web, 'utf8'))
  const w = current.watchers[id], journal = w.repositoryJournal
  assert.deepEqual({ ...current, watchers: { ...current.watchers, [id]: entry } }, state)
  assert.equal(w.enabled, false)
  assert.equal(w.maxWakesPerHour, 3)
  assert.equal(w.sessionMaxWakes, 7)
  assert.deepEqual(w.wakeTimes, [Date.parse(entry.wakeTimes[0]), Date.parse(at)])
  assert.deepEqual(journal, { ...entry.repositoryJournal, revision: 15, reservation: null, lastDeliveredAt: at,
    receipts: [...entry.repositoryJournal.receipts, entry.repositoryJournal.reservation], pending: entry.repositoryJournal.pending.slice(2) })
  assert.equal(command(...input, apply(plan)).status, 1, 'Une confirmation ne se rejoue pas')
  assert.deepEqual(JSON.parse(readFileSync(web, 'utf8')), current)
  assert.equal(existsSync(web + '.lock'), false)
})

test('Remettre le lot en attente ne déclenche aucun réveil et conserve le quota et les reçus', () => {
  const { home, desktop, web, raw, entry } = fixture()
  const input = [home, 'desktop', id, 'rejouer']
  const plan = simulate(...input)
  assert.equal(plan.attenteApres, 3)
  const result = command(...input, apply(plan))
  assert.equal(result.status, 0, result.stderr)
  const w = JSON.parse(readFileSync(desktop, 'utf8')).watchers[id]
  assert.equal(w.enabled, false)
  assert.deepEqual(w.wakeTimes, entry.wakeTimes)
  assert.deepEqual(w.repositoryJournal, { ...entry.repositoryJournal, reservation: null, revision: 15 })
  assert.match(w.events.at(-1).text, /attente/)
  assert.equal(readFileSync(web, 'utf8'), raw)
})

test('Une décision hors ligne périmée ou destinée à un autre profil, action ou session est refusée', () => {
  const { home, desktop, web, raw, state, entry } = fixture()
  const input = [home, 'desktop', id, 'recu']
  const plan = simulate(...input)
  const flags = apply(plan)
  for (const args of [
    [home, 'web', id, 'recu', flags],
    [home, 'desktop', id, 'rejouer', flags],
    [...input, [...flags, '--session', 'autre']],
    [...input, ['--appliquer-hors-ligne']],
    [...input, apply({ ...plan, creation: at })],
    [...input, [...flags, '--decision', 'recu']],
    [fixture().home, 'desktop', id, 'recu', flags],
  ]) {
    assert.throws(() => rapprocherEnvoi(options(...args)))
  }
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(readFileSync(web, 'utf8'), raw)
  entry.repositoryJournal.revision++
  writeFileSync(desktop, JSON.stringify(state))
  const result = command(...input, flags)
  assert.equal(result.status, 1)
  assert.doesNotMatch(result.stdout + result.stderr, /session-privee|titre-prive|privee-existante|git\.exemple\.fr/)
  assert.equal(readFileSync(desktop, 'utf8'), JSON.stringify(state))
  assert.equal(existsSync(desktop + '.bak'), false)
})

test('Un verrou existant, une migration en cours ou une réservation ambiguë interdisent la reprise', () => {
  for (const name of ['watchers.json.lock', '.migration-en-cours']) {
    const { home, desktop, dir, raw } = fixture()
    const input = [home, 'desktop', id, 'recu']
    const plan = simulate(...input)
    writeFileSync(join(dir, name), 'existant')
    assert.throws(() => rapprocherEnvoi(options(...input, apply(plan))))
    assert.equal(readFileSync(join(dir, name), 'utf8'), 'existant')
    assert.equal(readFileSync(desktop, 'utf8'), raw)
  }
  for (const change of [
    (j, s) => { s.schemaVersion++ },
    (j, s) => { s.profileMigration = { version: 1, owner: 'web' } },
    (j, s) => { s.deleted = { [id]: at } },
    (j, s) => { s.watchers[id].sessionId = 'mauvaise-session' },
    j => { j.state.host = 'autre.exemple.fr' },
    j => { j.pending[0].matched = false },
    j => { j.revision = true },
    j => { j.reservation.ids.reverse() },
    j => { j.pending[2].id = j.pending[0].id },
    j => { j.receipts.push(j.reservation) },
  ]) {
    const { home, desktop, dir, state, entry } = fixture()
    change(entry.repositoryJournal, state)
    writeFileSync(desktop, JSON.stringify(state))
    assert.throws(() => rapprocherEnvoi(options(home, 'desktop', id, 'recu')))
    assert.deepEqual(readdirSync(dir).sort(), ['profiles', 'watchers.json'])
  }
  const { home, desktop, web, raw } = fixture()
  const input = [home, 'desktop', id, 'recu']
  const plan = simulate(...input)
  linkSync(web, desktop + '.bak')
  assert.throws(() => rapprocherEnvoi(options(...input, apply(plan))), /Lien de fichiers/)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(readFileSync(web, 'utf8'), raw)
  assert.equal(existsSync(desktop + '.lock'), false)
})

test('Une réservation saisie pendant le réveil DSH suit le règlement normal du résumé de la journée', async () => {
  const { home, desktop, dir } = fixture()
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  globalThis.fetch = async () => { throw new Error('Réseau interdit') }
  const { readState, pollRepository, writeState } = (await import('../lib/index.js')).__test
  const watcher = 'repo:demo/app#' + session
  const rule = repositoryRule({ preset: 'all', delivery: 'digest', digestAt: '00:00', timeZone: 'Europe/Paris' })
  const entry = { id: watcher, repo: 'demo/app', provider: 'github', enabled: true, sessionId: session, kind: 'repository',
    repositoryRule: rule, createdAt: creation, batchLimit: 1, sessionMaxWakes: 5 }
  const inFlight = []
  const agent = { id: session, status: 'idle', followup: () => inFlight.push(readFileSync(desktop, 'utf8')) }
  const ctx = { agents: { get: () => agent }, get: () => null }
  const brand = { locale: 'fr', gitlabHosts: [] }
  const events = Array.from({ length: 24 }, (_, i) => ({ id: String(i).padStart(32, '0'), family: 'issues', type: 'issue', action: 'created' }))
  const collect = async () => ({ identityVerified: true, coverage: {}, events, state: {
    schemaVersion: 1, provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '14',
  } })
  writeState({ watchers: { [watcher]: entry } })
  const live = () => readState().watchers[watcher]
  await pollRepository(ctx, live(), 60000, brand, { collect })
  assert.equal(inFlight.length, 1)
  const expected = live()
  assert.equal(JSON.parse(inFlight[0]).watchers[watcher].repositoryJournal.reservation.digestDay, expected.repositoryJournal.digestDay)
  assert.equal(expected.repositoryJournal.pending.length, 0)
  for (const legacy of [false, true]) {
    const snapshot = JSON.parse(inFlight[0])
    if (legacy) delete snapshot.watchers[watcher].repositoryJournal.reservation.digestDay
    writeFileSync(desktop, JSON.stringify(snapshot))
    const input = [home, 'desktop', watcher, 'recu']
    const plan = simulate(...input)
    assert.equal(plan.nombre, 24)
    assert.equal(rapprocherEnvoi(options(...input, apply(plan))).applique, true)
    const current = live()
    assert.deepEqual(current.wakeTimes, expected.wakeTimes)
    assert.equal(current.repositoryJournal.digestDay, expected.repositoryJournal.digestDay)
    assert.equal(current.repositoryJournal.pendingSince, null)
    assert.equal(current.repositoryJournal.revision, expected.repositoryJournal.revision)
    assert.deepEqual(current.repositoryJournal.receipts.at(-1).ids, expected.repositoryJournal.receipts.at(-1).ids)
    await pollRepository(ctx, current, 60000, brand, { collect })
    assert.equal(inFlight.length, 1, 'Le sondage suivant ne réveille pas de nouveau la session')
  }
})
