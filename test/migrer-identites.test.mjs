import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { migrateProfiles } from '../scripts/migrer-etat.mjs'

const host = 'lab.example.org'
const at = '2026-01-02T03:04:05Z'
const short = 'gitlab:lab.example.org/demo/app#unique'
const custom = 'gitlab://lab.example.org/demo/app#unique'
const cloud = 'gitlab://gitlab.com/lab.example.org/demo/app#unique'
const hosted = { provider: 'gitlab', id: custom, repo: 'demo/app', host, projectId: 7, sessionId: 'unique', enabled: true, createdAt: at }
const publicGroup = { ...hosted, id: cloud, repo: host + '/demo/app', host: '' }
const contents = file => readFileSync(file, 'utf8')
const rows = watchers => Object.fromEntries(watchers.map(w => [w.id, w]))

function setup(watchers = [], other, fields = {}) {
  const home = tempDir('migration-cibles-')
  const root = join(home, 'state', 'session-superagent')
  mkdirSync(root, { recursive: true })
  const file = join(root, 'watchers.json')
  const web = join(root, 'profiles', 'web', 'watchers.json')
  const raw = JSON.stringify({ watchers: rows(watchers), ...fields })
  writeFileSync(file, raw)
  writeFileSync(file + '.bak', 'copie historique\r\n')
  if (other) {
    mkdirSync(join(root, 'profiles', 'web'), { recursive: true })
    writeFileSync(web, JSON.stringify({ watchers: rows(other), privateText: 'texte réservé au profil Web' }))
  }
  const run = options => migrateProfiles({ home, gitlabHosts: [host], ...options })
  const apply = options => run({ ...options, apply: true })
  const state = () => JSON.parse(contents(file))
  const pointer = join(root, '.migration-en-cours')
  const archive = id => join(root, 'migration-' + id + '.json')
  return { home, root, file, web, raw, run, apply, state, pointer, archive }
}

for (const [prefix, kind] of [['', 'issue'], ['pr:', 'pr'], ['repo:', 'repository']]) {
  for (const [a, b] of [[hosted, publicGroup], [publicGroup, hosted]]) {
    test('Deux projets GitLab valides sous les identifiants court et explicite · ' + kind + ' · ' + b.id, () => {
      const pair = [{ ...a, kind, id: prefix + short }, { ...b, kind, id: prefix + b.id }]
      const h = setup(pair)
      assert.equal(h.apply().suspended, 0)
      assert.deepEqual(Object.keys(h.state().watchers), pair.map(w => w.id))
      assert.ok(Object.values(h.state().watchers).every(w => w.enabled))
      assert.equal(h.run().changed, false)
    })
  }
}

test('À clé identique, la cible de chaque profil fait foi', () => {
  for (const [left, right] of [[hosted, publicGroup], [publicGroup, hosted]]) {
    const h = setup([{ ...left, id: short }], [{ ...right, id: short }])
    const original = contents(h.web)
    assert.equal(h.apply().suspended, 0)
    assert.equal(h.state().watchers[short].enabled, true)
    assert.equal(contents(h.web), original)
    assert.equal(h.run().changed, false)
  }
  const collision = setup([{ ...hosted, id: short }], [{ ...hosted, id: short }])
  assert.equal(collision.apply().suspended, 1)
  const malformed = setup([{ ...hosted, id: short }], [{ ...publicGroup, id: short, sessionId: 'ailleurs' }])
  assert.equal(malformed.apply().suspended, 1)
})

for (const alias of [
  { ...hosted, id: short },
  { ...hosted, id: short, projectId: 99 },
  { ...hosted, id: 'gitlab:lab.example.org/demo/renomme#unique', repo: 'demo/renomme', projectId: '7' },
  { ...hosted, id: 'gitlab:lab.example.org/Demo/App#unique', repo: 'Demo/App', projectId: undefined },
]) {
  test('Même chemin ou même projet sous deux clés · ' + alias.id + ' · ' + alias.projectId, () => {
    for (const [a, b] of [[hosted, alias], [alias, hosted]]) {
      const local = setup([a, b])
      assert.equal(local.run().duplicates, 2)
      assert.equal(local.apply().suspended, 2)
      assert.ok(Object.values(local.state().watchers).every(w => !w.enabled && w.migrationReason))
      assert.equal(local.run().changed, false)
      const shared = setup([a], [b])
      const original = contents(shared.web)
      assert.equal(shared.run().duplicates, 1)
      assert.equal(shared.apply().suspended, 1)
      assert.equal(shared.state().watchers[a.id].enabled, false)
      assert.equal(contents(shared.web), original)
    }
  })
}

test('Un doublon actif déjà présent dans Web est signalé sans réécriture des profils', () => {
  const h = setup([publicGroup], [hosted, { ...hosted, id: short }])
  const original = contents(h.web)
  assert.equal(h.run().webDuplicates, 2)
  assert.throws(() => h.apply(), /double.*Web/)
  assert.equal(contents(h.web), original)
  assert.equal(contents(h.file), h.raw)
  assert.ok(!existsSync(h.pointer))
})

test('Le type, la forge, le projet, l’hôte et la session restent indépendants', () => {
  const cloudHosted = { ...hosted, host: 'gitlab.com', id: 'gitlab://gitlab.com/demo/app#unique' }
  const candidates = [
    { ...hosted, kind: 'pr', id: 'pr:' + custom },
    { ...hosted, kind: 'repository', id: 'repo:' + custom },
    { ...hosted, provider: 'github', host: undefined, id: 'demo/app#unique' },
    { ...hosted, repo: 'demo/autre', projectId: 9, id: 'gitlab://lab.example.org/demo/autre#unique' },
    { ...hosted, sessionId: 'seconde', id: 'gitlab://lab.example.org/demo/app#seconde' },
    cloudHosted,
  ]
  assert.equal(setup([hosted, ...candidates]).apply().suspended, 0)
  assert.equal(setup([hosted], candidates).apply().suspended, 0)
  assert.equal(setup([cloudHosted], [{ ...cloudHosted, host: undefined, id: 'gitlab:demo/app#unique' }]).apply().suspended, 1)
})

test('Une autorité explicite contradictoire ou non déclarée ne donne aucune autorisation', () => {
  for (const w of [{ ...hosted, id: cloud }, { ...publicGroup, id: custom },
    { ...hosted, host: 'https://' + host }, { ...hosted, projectId: 0 }, { ...hosted, id: custom + '/autre' }]) {
    const h = setup([w])
    assert.equal(h.apply().suspended, 1)
  }
  assert.equal(setup([hosted]).apply({ gitlabHosts: [] }).suspended, 1)
})

function ack(w, patch = {}) {
  const ticketId = 'ticket:gitlab@' + host + ':demo/app#42'
  return { id: 'message', ticketId, status: 'pending', body: 'contenu privé', channel: {
    type: 'ack', provider: w.provider, watcherId: w.id, watcherCreatedAt: w.createdAt,
    host: w.host, number: '42', repo: w.repo, sessionId: w.sessionId, projectId: w.projectId, ...patch,
  } }
}

test('Identifiant de projet divergent, absent ou non vérifiable, génération ou session différente et observation seule', () => {
  for (const [w, fields, held] of [
    [hosted, { projectId: '7' }, false],
    [hosted, { projectId: 99 }, true],
    [hosted, { projectId: undefined }, true],
    [hosted, { projectId: ['7'] }, true],
    [{ ...hosted, projectId: undefined }, { projectId: 7 }, true],
    [{ ...hosted, observe: true }, {}, true],
    [hosted, { sessionId: 'tiers' }, true],
    [hosted, { watcherCreatedAt: '2021-01-01T00:00:00Z' }, true],
    [hosted, { host: '' }, true],
  ]) {
    const h = setup([w], undefined, { outbox: [ack(w, fields)] })
    assert.equal(h.apply().held, Number(held))
    assert.equal(h.state().outbox[0].status, held ? 'gone' : 'pending')
    assert.equal(h.run().changed, false)
  }
})

test('Une collision entre profils interdit les envois actifs mais préserve les reçus', () => {
  const sent = { ...ack(hosted), id: 'confirmé', status: 'sent' }
  const h = setup([hosted], [{ ...hosted, id: short }], { outbox: { outbox: [ack(hosted), sent] } })
  const plan = h.apply()
  assert.equal(plan.held, 1)
  assert.equal(plan.preserved, 1)
  assert.equal(h.state().outbox.outbox[0].status, 'gone')
  assert.deepEqual(h.state().outbox.outbox[1], sent)
})

test('Un worker ne reçoit que les envois rattachés à son affectation et à son projet', () => {
  const w = { ...hosted, executionMode: 'worker' }
  const threadKey = 'gitlab@lab.example.org:demo/app#42'
  const ticketId = 'ticket:' + threadKey
  const assignmentId = 'assign:' + ticketId + ':1'
  for (const [origin, projectId, held] of [['unique', 7, 0], ['autre', 7, 1], ['unique', 88, 1]]) {
    const h = setup([w], undefined, {
      tickets: { [ticketId]: { id: ticketId, threadKey, status: 'assigned', assignmentId } },
      assignments: { [assignmentId]: { id: assignmentId, sessionId: 'worker-' + ticketId, ticketId,
        originSessionId: origin, status: 'assigned' } },
      outbox: [{ status: 'pending', ticketId, channel: { type: 'worker', projectId, assignmentId } }],
    })
    assert.equal(h.apply().held, held)
  }
})

test('La simulation donne les compteurs, le schéma et la révision sans divulgation ni écriture', () => {
  const h = setup([hosted], undefined, {
    modularVersion: 4, drafts: { dossier: { body: 'brouillon privé' } }, outbox: [ack(hosted)],
  })
  const initial = readdirSync(h.root)
  const report = h.run()
  assert.deepEqual(readdirSync(h.root), initial)
  assert.equal(contents(h.file), h.raw)
  const counts = { watchers: 1, enabled: 1, drafts: 1, tickets: 0, subscriptions: 0, assignments: 0, outbox: 1 }
  assert.deepEqual(report.before, { ...counts, schemaVersion: 0, modularVersion: 4 })
  assert.deepEqual(report.after, { ...counts, schemaVersion: 1, modularVersion: 5 })
  for (const secret of [host, hosted.sessionId, hosted.repo, 'privé', 'brouillon', 'dossier']) {
    assert.ok(!JSON.stringify(report).includes(secret))
  }
  assert.deepEqual(h.apply(), { ...report, applied: true })
  assert.deepEqual(h.run().before, report.after)
  assert.throws(() => setup([hosted], undefined, { modularVersion: Number.MAX_SAFE_INTEGER }).apply(), /maximale/)
})

// L'ancienne migration suspendait la clé explicite. Reproduire les octets et
// l'identifiant émis par cette version, indépendamment du convertisseur courant.
function oldArchive() {
  const h = setup([hosted])
  const reason = 'Migration suspendue. Vérifier la forge, le profil et la session avant toute reprise.'
  const previous = { ...hosted, enabled: false, kind: 'issue', watermarkVersion: 2, round: 0,
    obs: {}, v1Migrated: true, lastError: reason, migrationReason: reason }
  const text = JSON.stringify({ watchers: rows([previous]), schemaVersion: 1,
    profileMigration: { version: 1, owner: 'desktop' }, modularVersion: 1 }, null, 2) + '\n'
  const blank = JSON.stringify({ schemaVersion: 1, watchers: {} })
  const digest = data => createHash('sha256').update(data).digest('hex')
  const archive = JSON.stringify({ version: 1, before: [h.raw, contents(h.file + '.bak')], web: null,
    hosts: [host], hashes: [digest(text), digest(text), digest(blank)] })
  const id = digest(archive)
  assert.equal(id, '6e6bbda2291c61931c8e20bb2851ea7be6b070b8c087487bbdfec0502a2d56e4')
  writeFileSync(h.archive(id), archive)
  writeFileSync(h.file, text)
  writeFileSync(h.file + '.bak', text)
  mkdirSync(join(h.root, 'profiles', 'web'), { recursive: true })
  writeFileSync(h.web, blank)
  return { ...h, id, text }
}

for (const interrupted of [false, true]) {
  test('Une archive v1 reste restaurable à l’octet près malgré la nouvelle conversion · interruption ' + interrupted, () => {
    const h = oldArchive()
    if (interrupted) {
      writeFileSync(h.pointer, JSON.stringify({ id: h.id, restore: true }))
      writeFileSync(h.file + '.bak', 'copie historique\r\n')
    }
    const options = interrupted ? {} : { restore: h.id }
    const report = h.run(options)
    assert.equal(report.operation, 'restauration')
    assert.equal(report.backupId, h.id)
    assert.equal(contents(h.file), h.text)
    h.apply(options)
    assert.equal(contents(h.file), h.raw)
    assert.equal(contents(h.file + '.bak'), 'copie historique\r\n')
    assert.ok(!existsSync(h.web) && !existsSync(h.pointer))
    assert.ok(existsSync(h.archive(h.id)))
    assert.equal(h.run().suspended, 0)
  })
}

test('Une reprise ancienne incompatible est refusée et autorise la restauration explicite', () => {
  const h = oldArchive()
  writeFileSync(h.file, h.raw)
  writeFileSync(h.pointer, JSON.stringify({ id: h.id, restore: false }))
  assert.throws(() => h.apply(), /incompatible/)
  assert.equal(contents(h.file), h.raw)
  assert.equal(contents(h.file + '.bak'), h.text)
  assert.ok(existsSync(h.pointer))
  h.apply({ restore: h.id })
  assert.equal(contents(h.file + '.bak'), 'copie historique\r\n')
  assert.ok(!existsSync(h.pointer))
})

for (const interruption of [false, true]) {
  test('Aucun fichier modifié depuis une migration v1 ne peut être écrasé · reprise ' + interruption, () => {
    for (const index of [0, 1, 2]) {
      const h = oldArchive()
      if (interruption) writeFileSync(h.pointer, JSON.stringify({ id: h.id, restore: true }))
      const paths = [h.file, h.file + '.bak', h.web]
      writeFileSync(paths[index], 'changement depuis la migration')
      const before = paths.map(contents)
      assert.throws(() => h.apply({ restore: h.id }), /modifi/i)
      assert.deepEqual(paths.map(contents), before)
    }
  })
}

test('Une archive inconnue ou un marqueur de reprise mal formé ne sont pas interprétés', () => {
  const h = oldArchive()
  const archive = JSON.stringify({ ...JSON.parse(contents(h.archive(h.id))), version: 42 })
  const id = createHash('sha256').update(archive).digest('hex')
  writeFileSync(h.archive(id), archive)
  assert.throws(() => h.apply({ restore: id }), /incompatible/)
  for (const invalid of ['null', 'false', '{}']) {
    writeFileSync(h.pointer, invalid)
    assert.throws(() => h.apply(), /invalide/)
    assert.equal(contents(h.pointer), invalid)
  }
  assert.equal(contents(h.file), h.text)
})

test('Le numéro du projet peut n’exister que dans le journal historique de dépôt', () => {
  const repository = { ...hosted, id: 'repo:' + custom, kind: 'repository', projectId: undefined,
    repositoryJournal: { state: { schemaVersion: 1, projectId: '7', provider: 'gitlab', host, repo: hosted.repo } } }
  const renamed = { ...hosted, kind: 'repository', repo: 'autre/chemin', id: 'repo:gitlab:lab.example.org/autre/chemin#unique' }
  assert.equal(setup([repository]).apply().suspended, 0)
  assert.equal(setup([repository, renamed]).apply().suspended, 2)
  assert.equal(setup([renamed], [repository]).apply().suspended, 1)
  assert.equal(setup([repository], [renamed]).apply().suspended, 1)
  assert.equal(setup([{ ...repository, projectId: 55 }]).apply().suspended, 1)
  for (const fields of [{ provider: 'github' }, { host: 'gitlab.com' }, { repo: 'autre/chemin' }]) {
    const state = { ...repository.repositoryJournal.state, ...fields }
    assert.equal(setup([{ ...repository, repositoryJournal: { state } }]).apply().suspended, 1)
  }
})

test('Un numéro de ticket ambigu ou une date de génération illisible ne qualifient aucun envoi', () => {
  const malformed = { ...hosted, createdAt: 'absent' }
  assert.equal(setup([malformed], undefined, { outbox: [ack(malformed)] }).apply().held, 1)
  assert.equal(setup([hosted], undefined, { outbox: [ack(hosted, { number: ['42'] })] }).apply().held, 1)
})

test('Le secours Web encore actif maintient le blocage même après retrait du jumeau', () => {
  const h = setup([hosted], [])
  const backup = enabled => JSON.stringify({ watchers: rows([{ ...hosted, id: short, enabled }]), privateText: 'texte privé du secours' })
  writeFileSync(h.web + '.bak', backup(true))
  const plan = h.run()
  assert.equal(plan.backupConflicts, 1)
  assert.equal(plan.duplicates, 1)
  assert.equal(plan.suspended, 1)
  const { backupId } = h.apply()
  assert.equal(h.state().watchers[custom].enabled, false)
  assert.ok(h.state().watchers[custom].migrationReason)
  assert.equal(contents(h.web + '.bak'), backup(true))
  assert.ok(!contents(h.archive(backupId)).includes('texte privé du secours'))
  assert.equal(h.run().changed, false)
  writeFileSync(h.web + '.bak', backup(false))
  assert.throws(() => h.apply({ restore: backupId }), /modifié/)
  assert.equal(h.apply().backupConflicts, 0)
  assert.equal(h.state().watchers[custom].migrationReason, undefined)
  assert.equal(h.state().watchers[custom].enabled, false)
  assert.equal(h.run().changed, false)
})

test('Un secours Web sans rapport ne bloque pas la cible et reste intact à la restauration', () => {
  const h = setup([hosted], [])
  const backup = JSON.stringify({ watchers: rows([publicGroup]) })
  writeFileSync(h.web + '.bak', backup)
  const result = h.apply()
  assert.equal(result.backupConflicts, 0)
  assert.equal(result.suspended, 0)
  h.apply({ restore: result.backupId })
  assert.equal(contents(h.web + '.bak'), backup)
  assert.equal(contents(h.file), h.raw)
})

test('Une destination de session dédiée ne doit pas contredire le fil du ticket', () => {
  const w = { ...hosted, executionMode: 'worker' }
  const threadKey = 'gitlab@lab.example.org:demo/app#42'
  const ticketId = 'ticket:' + threadKey
  const assignmentId = 'assign:' + ticketId + ':1'
  for (const [repo, number, held] of [[w.repo, '42', 0], [w.repo, 42, 0],
    [threadKey, threadKey, 0], ['demo/autre', '42', 1], [w.repo, '43', 1],
    [threadKey, '42', 1], [undefined, '42', 1], [w.repo, undefined, 1], [w.repo, ['42'], 1]]) {
    const h = setup([w], undefined, {
      tickets: { [ticketId]: { id: ticketId, threadKey, status: 'assigned', assignmentId } },
      assignments: { [assignmentId]: { id: assignmentId, sessionId: 'worker-' + ticketId, ticketId, status: 'assigned' } },
      outbox: [{ status: 'pending', ticketId, channel: { type: 'worker', repo, number, assignmentId } }],
    })
    assert.equal(h.apply().held, held)
    assert.equal(h.state().outbox[0].status, held ? 'gone' : 'pending')
  }
})

test('Un fichier tronqué au milieu d’un caractère reste intact et bloque la migration', () => {
  for (const target of ['file', 'web', 'secours']) {
    const h = setup([hosted], [])
    const path = target === 'secours' ? h.file + '.bak' : h[target]
    const raw = Buffer.concat([Buffer.from(target === 'secours' ? 'Copie ' : '{"watchers":{},"x":"'),
      Buffer.from([0xc3]), Buffer.from(target === 'secours' ? '' : '"}')])
    writeFileSync(path, raw)
    const snapshot = readdirSync(h.root).sort()
    assert.throws(() => h.run(), /UTF-8/)
    assert.throws(() => h.apply(), /UTF-8/)
    assert.deepEqual(readFileSync(path), raw)
    assert.deepEqual(readdirSync(h.root).sort(), snapshot)
  }
})
