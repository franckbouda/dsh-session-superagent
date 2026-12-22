import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { migrateProfiles } from '../scripts/migrer-etat.mjs'

const basic = { id: 'team/app#s', sessionId: 's', enabled: true, repo: 'team/app', createdAt: '2026-01-02T00:00:00Z' }
function setup(input = {}) {
  const home = tempDir('superagent-migration-')
  const root = join(home, 'state', 'session-superagent')
  const desktop = join(root, 'watchers.json')
  const web = join(root, 'profiles', 'web', 'watchers.json')
  mkdirSync(root, { recursive: true })
  const raw = JSON.stringify({ watchers: { [basic.id]: { ...basic, seen: { '3': basic.createdAt } } }, ...input })
  writeFileSync(desktop, raw)
  writeFileSync(desktop + '.bak', 'copie existante')
  writeFileSync(join(root, 'secrets.json'), 'hors du périmètre')
  return { home, root, desktop, web, raw }
}

test('La commande de migration produit son rapport à travers un lien de paquet pnpm', () => {
  const { home, root, desktop, raw } = setup()
  const link = join(home, 'dabou-dsh-superagent')
  symlinkSync(new URL('../', import.meta.url), link, 'junction')
  const before = readdirSync(root)
  const run = spawnSync(process.execPath, [join(link, 'scripts', 'migrer-etat.mjs'), '--home', home], {
    encoding: 'utf8', env: { HOME: home, DSH_HOME: home }, timeout: 10000,
  })
  assert.equal(run.status, 0, run.error?.message || run.stderr)
  assert.ok(run.stdout.trim(), 'La commande doit écrire le rapport de simulation.')
  assert.deepEqual(JSON.parse(run.stdout), migrateProfiles({ home }))
  assert.deepEqual(readdirSync(root), before)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
})

test('Simulation sans écriture, migration isolée, relance et restauration des octets originaux', () => {
  const { home, root, desktop, web, raw } = setup({
    drafts: { '42': { body: 'brouillon privé', revision: 3 } }, modularVersion: 2,
    outbox: { outbox: [{ id: 'sent', status: 'sent', body: 'contenu privé' }] },
  })
  const before = readdirSync(root)
  const simulation = migrateProfiles({ home })
  assert.equal(simulation.applied, false)
  assert.deepEqual(readdirSync(root), before)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.ok(!JSON.stringify(simulation).includes('privé'))
  const written = migrateProfiles({ home, apply: true })
  assert.equal(written.applied, true)
  assert.ok(written.backupId)
  const migrated = JSON.parse(readFileSync(desktop))
  assert.equal(migrated.watchers[basic.id].enabled, true)
  assert.equal(migrated.watchers[basic.id].provider, 'github')
  assert.ok(migrated.watchers[basic.id].obs['issue:3'])
  assert.deepEqual(migrated.drafts, JSON.parse(raw).drafts)
  assert.deepEqual(migrated.outbox, JSON.parse(raw).outbox)
  assert.equal(migrated.modularVersion, 3)
  assert.deepEqual(JSON.parse(readFileSync(web)).watchers, {})
  assert.equal(existsSync(join(root, 'profiles', 'web', 'secrets.json')), false)
  assert.equal(readFileSync(join(root, 'secrets.json'), 'utf8'), 'hors du périmètre')
  if (process.platform !== 'win32') assert.equal(statSync(desktop).mode & 0o077, 0)
  assert.equal(migrateProfiles({ home, apply: true }).changed, false)
  assert.equal(migrateProfiles({ home, restore: written.backupId }).applied, false)
  migrateProfiles({ home, restore: written.backupId, apply: true })
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(readFileSync(desktop + '.bak', 'utf8'), 'copie existante')
  assert.equal(existsSync(web), false)
})

function reopened() {
  const h = setup({ modularVersion: 4, outbox: [{ status: 'sent', id: 'm1' }] })
  migrateProfiles({ home: h.home, apply: true })
  const state = JSON.parse(readFileSync(h.desktop))
  // L’hôte persiste le JSON avec un espace, sans saut de ligne final.
  writeFileSync(h.desktop, JSON.stringify(state, null, 1))
  writeFileSync(h.desktop + '.bak', JSON.stringify({ ...state, modularVersion: 4 }) + '\r\n')
  writeFileSync(h.web + '.bak', readFileSync(h.web))
  return { ...h, state }
}

test('Après redémarrage, ni la simulation ni deux applications ne réécrivent les états ou leurs secours', () => {
  const { home, root, desktop, web } = reopened()
  const capture = () => [desktop, desktop + '.bak', web, web + '.bak'].map(file =>
    [readFileSync(file, 'utf8'), statSync(file).ino, statSync(file).mtimeMs])
  const contents = capture()
  const names = readdirSync(root)
  for (const apply of [false, true, true]) {
    const report = migrateProfiles({ home, apply })
    assert.equal(report.changed, false)
    assert.equal(report.applied, false)
    assert.equal(report.backupId, null)
    assert.equal(report.preserved, 1)
    assert.equal(report.before.modularVersion, 5)
    assert.deepEqual(report.after, report.before)
    assert.deepEqual(capture(), contents)
    assert.deepEqual(readdirSync(root), names)
  }
})

test('Un ordre différent des champs JSON ne consomme pas la dernière révision', () => {
  const { home, desktop, state } = reopened()
  state.modularVersion = Number.MAX_SAFE_INTEGER
  state.profileMigration = { owner: 'desktop', version: 1 }
  const raw = JSON.stringify(state) + '\r\n'
  writeFileSync(desktop, raw)
  assert.equal(migrateProfiles({ home, apply: true }).changed, false)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  delete state.watchers[basic.id].kind
  writeFileSync(desktop, JSON.stringify(state))
  assert.throws(() => migrateProfiles({ home, apply: true }), /maximale/)
  assert.equal(readFileSync(desktop, 'utf8'), JSON.stringify(state))
})

test('Un schéma incomplet au format du serveur est réellement converti et restaurable', () => {
  const { home, desktop, state } = reopened()
  delete state.watchers[basic.id].kind
  const raw = JSON.stringify(state, null, 1)
  writeFileSync(desktop, raw)
  const report = migrateProfiles({ home, apply: true })
  assert.equal(report.applied, true)
  assert.equal(report.after.modularVersion, 6)
  assert.equal(JSON.parse(readFileSync(desktop)).watchers[basic.id].kind, 'issue')
  assert.equal(migrateProfiles({ home }).changed, false)
  assert.equal(migrateProfiles({ home, apply: true, restore: report.backupId }).applied, true)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
})

test('Un profil Web manquant est initialisé sans remplacer l’état Desktop déjà converti', () => {
  const { home, desktop, web, raw } = setup({
    watchers: {}, schemaVersion: 1, profileMigration: { version: 1, owner: 'desktop' }, modularVersion: 9,
  })
  const report = migrateProfiles({ home, apply: true })
  assert.equal(report.applied, true)
  assert.equal(report.web, 'vierge')
  assert.equal(report.after.modularVersion, 9)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(readFileSync(desktop + '.bak', 'utf8'), 'copie existante')
  assert.deepEqual(JSON.parse(readFileSync(web)), { schemaVersion: 1, watchers: {} })
  assert.equal(migrateProfiles({ home, apply: true, restore: report.backupId }).applied, true)
  assert.equal(existsSync(web), false)
})

test('Une conversion de format interrompue en 1.0.85 termine le plan archivé et reste restaurable', () => {
  const { home, root, desktop, web, state } = reopened()
  const before = [desktop, desktop + '.bak'].map(file => readFileSync(file, 'utf8'))
  const digest = data => createHash('sha256').update(data).digest('hex')
  const output = JSON.stringify({ ...state, modularVersion: 6 }, null, 2) + '\n'
  const other = digest(readFileSync(web))
  const archive = JSON.stringify({ version: 1, before, web: other, webBackup: digest(readFileSync(web + '.bak')),
    hosts: [], hashes: [digest(output), digest(output), other] })
  const id = digest(archive)
  const pointer = join(root, '.migration-en-cours')
  writeFileSync(join(root, 'migration-' + id + '.json'), archive)
  writeFileSync(pointer, JSON.stringify({ id, restore: false }))
  writeFileSync(desktop + '.bak', output)
  assert.equal(migrateProfiles({ home, apply: true }).backupId, id)
  assert.equal(readFileSync(desktop, 'utf8'), output)
  assert.equal(existsSync(pointer), false)
  assert.equal(migrateProfiles({ home, apply: true, restore: id }).applied, true)
  assert.deepEqual([desktop, desktop + '.bak'].map(file => readFileSync(file, 'utf8')), before)
})

test('Un fil GitLab sans instance reste consultable mais suspendu avec les envois ambigus', () => {
  const host = 'gitlab.example.org'
  const watcher = { ...basic, provider: 'gitlab', id: 'gitlab:team/app#s' }
  const other = { ...watcher, host, id: 'gitlab:' + host + '/team/app#s' }
  const threadKey = 'gitlab:team/app#42'
  const ticketId = 'ticket:' + threadKey
  const { home, desktop } = setup({
    watchers: { [watcher.id]: watcher, [other.id]: other },
    tickets: { [ticketId]: { id: ticketId, threadKey, status: 'active' } },
    subscriptions: { subscriptions: { [threadKey]: { active: true, ticketId } }, seenEvents: { '1': {} } },
    outbox: [
      { id: 'a', status: 'pending', ticketId, channel: { type: 'ack', watcherId: watcher.id, number: '42' } },
      { id: 'b', status: 'sending', ticketId, channel: { type: 'worker' } },
      { id: 'c', status: 'sent', ticketId },
    ],
  })
  const options = { home, gitlabHosts: [host] }
  const planned = migrateProfiles(options)
  assert.equal(planned.suspended, 2)
  assert.equal(planned.held, 2)
  migrateProfiles({ ...options, apply: true })
  const after = JSON.parse(readFileSync(desktop))
  assert.ok(Object.values(after.watchers).every(w => !w.enabled && w.lastError))
  assert.equal(after.subscriptions.subscriptions[threadKey].active, false)
  assert.ok(after.tickets[ticketId])
  assert.deepEqual(after.subscriptions.seenEvents, { '1': {} })
  assert.deepEqual(after.outbox.map(r => r.status), ['gone', 'gone', 'sent'])
  assert.equal(migrateProfiles({ ...options, apply: true }).changed, false)
})

test('Une file qualifiée reste livrable, les anciennes générations et les profils étrangers sont écartés', () => {
  const pending = { id: 'a', status: 'pending', ticketId: 'ticket:github:team/app#1',
    channel: { type: 'ack', watcherId: basic.id, watcherCreatedAt: basic.createdAt, repo: basic.repo, number: '1' } }
  const other = { ...basic, id: 'pr:team/app#web', sessionId: 'web', profile: 'web' }
  const { home, desktop } = setup({
    watchers: { [basic.id]: basic, [other.id]: other },
    outbox: [pending, { ...pending, id: 'old', channel: { ...pending.channel, watcherCreatedAt: 'old' } }],
  })
  migrateProfiles({ home, apply: true })
  const after = JSON.parse(readFileSync(desktop))
  assert.equal(after.watchers[other.id].enabled, false)
  assert.equal(after.outbox[0].status, 'pending')
  assert.equal(after.outbox[0].channel.provider, 'github')
  assert.equal(after.outbox[0].channel.sessionId, 's')
  assert.equal(after.outbox[1].status, 'gone')
})

test('Respect du verrou et du Web existant, refus de restaurer sur une écriture ultérieure', () => {
  const { home, desktop, root, raw, web } = setup()
  const file = desktop + '.lock'
  writeFileSync(file, 'autre propriétaire')
  assert.throws(() => migrateProfiles({ home, apply: true }), /verrou/i)
  assert.equal(readFileSync(file, 'utf8'), 'autre propriétaire')
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  const another = setup()
  mkdirSync(join(another.root, 'profiles', 'web'), { recursive: true })
  const existing = JSON.stringify({ schemaVersion: 1, watchers: {}, profileMigration: { owner: 'web', version: 1 },
    drafts: { 1: { body: 'brouillon du Web' } } })
  writeFileSync(another.web, existing)
  const written = migrateProfiles({ home: another.home, apply: true })
  assert.equal(readFileSync(another.web, 'utf8'), existing)
  const archive = join(another.root, 'migration-' + written.backupId + '.json')
  assert.ok(!readFileSync(archive, 'utf8').includes('brouillon du Web'))
  writeFileSync(another.desktop, JSON.stringify({ watchers: {}, modularVersion: 9 }))
  assert.throws(() => migrateProfiles({ home: another.home, restore: written.backupId, apply: true }), /modifi/i)
  assert.equal(JSON.parse(readFileSync(another.desktop)).modularVersion, 9)
  assert.ok(!existsSync(web) && !existsSync(join(root, 'profiles', 'web', 'watchers.json.lock')))
})

test('Reprise automatique de la migration et du retour arrière après des écritures partielles', () => {
  const { home, root, desktop, web, raw } = setup()
  const { backupId } = migrateProfiles({ home, apply: true })
  const result = readFileSync(desktop, 'utf8')
  const pointer = join(root, '.migration-en-cours')
  writeFileSync(pointer, JSON.stringify({ id: backupId, restore: false }))
  writeFileSync(desktop, raw)
  assert.equal(migrateProfiles({ home }).backupId, backupId)
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(migrateProfiles({ home, apply: true }).applied, true)
  assert.equal(readFileSync(desktop, 'utf8'), result)
  assert.equal(existsSync(pointer), false)
  writeFileSync(pointer, JSON.stringify({ id: backupId, restore: true }))
  writeFileSync(desktop + '.bak', 'copie existante')
  assert.equal(migrateProfiles({ home, apply: true }).operation, 'restauration')
  assert.equal(readFileSync(desktop, 'utf8'), raw)
  assert.equal(existsSync(web), false)
  assert.equal(existsSync(pointer), false)
})

test('Identité de dépôt, hôte explicite et absence de reprise sur une sauvegarde altérée', () => {
  const host = 'gitlab.example.org'
  const watcher = { ...basic, id: 'repo:gitlab:' + host + '/team/app#s', kind: 'repository', host, provider: 'gitlab' }
  const { home, desktop, root } = setup({ watchers: { [watcher.id]: watcher } })
  assert.equal(migrateProfiles({ home }).suspended, 1)
  assert.throws(() => migrateProfiles({ home, gitlabHosts: ['https://' + host + '/'] }), /hôte/)
  const result = migrateProfiles({ home, gitlabHosts: [host], apply: true })
  assert.equal(result.suspended, 0)
  const migrated = readFileSync(desktop, 'utf8')
  assert.equal(JSON.parse(migrated).watchers[watcher.id].enabled, true)
  writeFileSync(join(root, 'migration-' + result.backupId + '.json'), '{}')
  assert.throws(() => migrateProfiles({ home, restore: result.backupId, apply: true }), /altérée/)
  assert.equal(readFileSync(desktop, 'utf8'), migrated)
})

test('Un travail en attente ne reprend que pour une affectation et une veille uniques', () => {
  const threadKey = 'github:team/app#12'
  const ticketId = 'ticket:' + threadKey
  const assignmentId = 'assign:' + ticketId + ':1'
  const worker = { ...basic, executionMode: 'worker' }
  const other = { ...worker, sessionId: 's2', id: 'team/app#s2' }
  const input = {
    tickets: { [ticketId]: { id: ticketId, threadKey, assignmentId, status: 'active' } },
    assignments: { [assignmentId]: { id: assignmentId, ticketId, status: 'active', sessionId: 'worker-' + ticketId } },
    outbox: [{ status: 'pending', ticketId, channel: { type: 'worker', assignmentId } }],
  }
  const one = setup({ ...input, watchers: { [worker.id]: worker } })
  const two = setup({ ...input, watchers: { [worker.id]: worker, [other.id]: other } })
  assert.equal(migrateProfiles({ home: one.home }).held, 0)
  assert.equal(migrateProfiles({ home: two.home }).held, 1)
})

test('Les états futurs, le JSON invalide et les chemins liés restent intacts', t => {
  for (const raw of ['null', '{', '{"schemaVersion":999,"watchers":{}}']) {
    const { home, desktop } = setup()
    writeFileSync(desktop, raw)
    assert.throws(() => migrateProfiles({ home, apply: true }))
    assert.equal(readFileSync(desktop, 'utf8'), raw)
  }
  if (process.platform === 'win32') return t.diagnostic('Création de liens réservée aux hôtes compatibles.')
  const { home, desktop, root, raw } = setup()
  const outside = tempDir('superagent-extérieur-')
  symlinkSync(outside, join(root, 'profiles'))
  assert.throws(() => migrateProfiles({ home, apply: true }), /lien/i)
  assert.deepEqual(readdirSync(outside), [])
  assert.equal(readFileSync(desktop, 'utf8'), raw)
})
