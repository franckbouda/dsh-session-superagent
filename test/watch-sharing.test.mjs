import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CURRENT_STATE_SCHEMA } from '../lib/state-migration.js'
import { configureShare, refreshSharedWatches, sharedWatches, sharedWatchText } from '../lib/watch-sharing.js'
import { tempDir } from './fixtures/tmpdir.mjs'

const cli = fileURLToPath(new URL('../scripts/partager-veille.mjs', import.meta.url))
const session = 'session-source'
const viewer = 'lecteur-autorise'
const date = '2026-01-15T10:00:00.000Z'
const privateText = 'contenu-confidentiel'
const assertPublic = value => assert.doesNotMatch(JSON.stringify(value), /contenu-confidentiel|session-source|lecteur-autorise/)

function setup(owner = 'desktop', kind = 'issue') {
  const home = tempDir('superagent-partage-')
  const root = join(home, 'state', 'session-superagent')
  const web = join(root, 'profiles', 'web')
  mkdirSync(web, { recursive: true })
  const dir = owner === 'desktop' ? root : web
  const other = owner === 'desktop' ? web : root
  const reader = { home, name: owner === 'desktop' ? 'web' : 'desktop' }
  const profile = { home, name: owner }
  const file = join(dir, 'watchers.json')
  const registry = join(dir, 'partages-lecture.json')
  const target = owner === 'desktop'
    ? { provider: 'github', host: 'github.com', repo: 'equipe/app', kind }
    : { provider: 'gitlab', host: 'forge.example.org', repo: 'groupe/equipe/app', kind }
  const prefix = kind === 'repository' ? 'repo:' : kind === 'pr' ? 'pr:' : ''
  const id = prefix + (owner === 'web' ? 'gitlab:' + target.host + '/' : '') + target.repo + '#' + session
  const watcher = {
    ...target, id, sessionId: session, ownerSessionId: session, ownerProfile: owner, createdAt: date,
    projectId: 73, enabled: true, lastPoll: date, forgeAccount: { status: 'verified', id: '18', login: privateText },
    lastWake: privateText, seenComments: { 3: privateText },
  }
  const state = {
    schemaVersion: CURRENT_STATE_SCHEMA, profileMigration: { owner, version: 1 }, watchers: { [id]: watcher },
    drafts: { 3: { body: privateText } }, outbox: [{ body: privateText }],
  }
  const save = () => writeFileSync(file, JSON.stringify(state), { mode: 0o600 })
  save()
  writeFileSync(join(dir, 'secrets.json'), privateText, { mode: 0o600 })
  const request = { home, owner, session, viewer, watcher: id }
  const visible = () => sharedWatches(reader, viewer)
  const refresh = () => refreshSharedWatches(profile, state)
  return { home, dir, other, reader, profile, file, registry, target, watcher, state, request, save, visible, refresh }
}

function command(f, args, expected = 0) {
  const run = spawnSync(process.execPath, [cli, '--home', f.home, '--profil', f.profile.name, ...args], {
    cwd: f.home, encoding: 'utf8', timeout: 10000,
    env: { HOME: f.home, DSH_HOME: f.home, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_UPDATE_OFFLINE: '1' },
  })
  assertPublic([run.stdout, run.stderr])
  assert.equal(run.status, expected, run.error?.message || run.stderr)
  if (expected) {
    assert.equal(run.stdout, '')
    assert.match(run.stderr, /Partage refusé/)
    return
  }
  assert.equal(run.stderr, '')
  return JSON.parse(run.stdout)
}

function authorize(request) {
  const { confirmation } = configureShare(request)
  return configureShare({ ...request, confirm: confirmation })
}

for (const owner of ['desktop', 'web']) {
  test('Partage local depuis ' + owner + ' avec simulation, confirmation, relance et révocation', () => {
    const f = setup(owner)
    const before = readdirSync(f.dir)
    const state = readFileSync(f.file)
    const args = ['--veille', f.watcher.id, '--session', session, '--lecteur', viewer]
    const plan = command(f, args)
    assert.deepEqual(plan, configureShare(f.request))
    assert.equal(plan.applique, false)
    assert.equal(plan.profil, owner)
    assert.equal(plan.lecteur, f.reader.name)
    assert.equal(plan.operation, 'lecture seule')
    assert.deepEqual(plan.aperçu, { ...f.target, status: 'checked', lastPoll: date, lastCompleteAt: null })
    assert.match(plan.partage, /^[a-f0-9]{64}$/)
    assert.match(plan.confirmation, /^[a-f0-9]{64}$/)
    command(f, [...args, '--confirmer', plan.partage], 1)
    assert.deepEqual(readdirSync(f.dir), before)
    assert.deepEqual(f.visible(), [])
    const grant = command(f, [...args, '--confirmer', plan.confirmation])
    assert.deepEqual(grant, { ...plan, applique: true })
    assert.deepEqual(authorize(f.request), grant)
    if (process.platform !== 'win32') assert.equal(statSync(f.registry).mode & 0o777, 0o600)
    const raw = readFileSync(f.registry, 'utf8')
    assertPublic(raw)
    assert.equal(JSON.parse(raw).grants.length, 1)
    const expected = { ...plan.aperçu, ownerProfile: owner, readOnly: true }
    assert.deepEqual(f.visible(), [expected])
    assert.deepEqual(sharedWatches(f.reader, 'autre-session'), [])
    assert.deepEqual(sharedWatches(f.profile, viewer), [])
    assert.deepEqual(sharedWatches(f.reader, ''), [])
    const text = sharedWatchText(f.visible()[0])
    assert.match(text, owner === 'desktop' ? /Lecture seule depuis Desktop/ : /Lecture seule depuis Web/)
    assert.ok(text.includes(f.target.host + '/' + f.target.repo))
    assert.match(text, /Tickets · Vérifiée/)
    assertPublic(text)
    const revoke = ['--revoquer', plan.partage]
    const preview = command(f, revoke)
    assert.equal(preview.applique, false)
    assert.equal(preview.operation, 'révocation')
    assert.notEqual(preview.confirmation, plan.confirmation)
    assert.equal(readFileSync(f.registry, 'utf8'), raw)
    assert.deepEqual(f.visible(), [expected])
    assert.equal(command(f, [...revoke, '--confirmer', preview.confirmation]).applique, true)
    assert.deepEqual(f.visible(), [])
    assert.deepEqual(readFileSync(f.file), state)
    assert.equal(readFileSync(join(f.dir, 'secrets.json'), 'utf8'), privateText)
    assert.equal(existsSync(join(f.other, 'watchers.json')), false)
    assert.equal(existsSync(join(f.other, 'partages-lecture.json')), false)
    assert.equal(existsSync(join(f.other, 'secrets.json')), false)
  })
}

test('La confirmation lie la session, le profil et la génération sans remplacer un verrou actif', () => {
  const f = setup('web', 'pr')
  const { confirmation: confirm } = configureShare(f.request)
  for (const change of [{ session: 'autre' }, { viewer: 'autre' }, { viewer: '../autre' }, { owner: 'desktop' }, { owner: 'inconnu' }]) {
    assert.throws(() => configureShare({ ...f.request, ...change, confirm }))
  }
  writeFileSync(f.file + '.lock', 'autre processus')
  assert.throws(() => configureShare({ ...f.request, confirm }), /verrou/i)
  assert.equal(readFileSync(f.file + '.lock', 'utf8'), 'autre processus')
  renameSync(f.file + '.lock', f.file + '.ancien')
  f.watcher.createdAt = '2026-02-01T10:00:00.000Z'
  f.save()
  assert.throws(() => configureShare({ ...f.request, confirm }))
  assert.equal(existsSync(f.file + '.lock'), false)
  assert.equal(existsSync(f.registry), false)
  authorize(f.request)
  assert.match(sharedWatchText(f.visible()[0]), /Contributions/)
})

test('Seule la session dont le partage a été révoqué perd sa vue', () => {
  const f = setup()
  const first = authorize(f.request)
  const second = authorize({ ...f.request, viewer: 'lecteur-b' })
  assert.notEqual(first.partage, second.partage)
  const revoke = { home: f.home, owner: 'desktop', revoke: first.partage }
  assert.throws(() => configureShare({ ...revoke, confirm: first.confirmation }))
  assert.equal(f.visible().length, 1)
  const removed = authorize(revoke)
  assert.deepEqual(f.visible(), [])
  assert.equal(sharedWatches(f.reader, 'lecteur-b').length, 1)
  assert.throws(() => configureShare({ ...f.request, confirm: first.confirmation }))
  const fresh = authorize(f.request)
  assert.equal(fresh.partage, first.partage)
  assert.throws(() => configureShare({ ...revoke, confirm: removed.confirmation }))
  assert.equal(f.visible().length, 1)
})

for (const owner of ['desktop', 'web']) {
  test('Accès à rétablir sur ' + owner + ' · le retour du compte ne réactive aucun ancien droit', () => {
    const f = setup(owner, 'repository')
    const other = { ...f.watcher, sessionId: 'seconde', id: f.watcher.id.replace('#' + session, '#seconde') }
    f.state.watchers[other.id] = other
    f.save()
    const first = authorize(f.request)
    authorize({ ...f.request, viewer: 'second-lecteur' })
    authorize({ ...f.request, watcher: other.id, session: other.sessionId, viewer: 'autre-veille' })
    // Lors d’une divergence, la veille garde le compte attendu et signale
    // le défaut sur needsReauth. Son identifiant persistant ne change pas.
    f.watcher.needsReauth = true
    f.save()
    f.refresh()
    assert.deepEqual(f.visible(), [])
    assert.deepEqual(sharedWatches(f.reader, 'second-lecteur'), [])
    assert.equal(sharedWatches(f.reader, 'autre-veille').length, 1)
    assert.equal(JSON.parse(readFileSync(f.registry)).grants.length, 1)
    assert.throws(() => configureShare(f.request), /Partage refusé/)
    assert.throws(() => configureShare({ ...f.request, confirm: first.confirmation }))
    f.watcher.needsReauth = false
    f.save()
    f.refresh()
    assert.deepEqual(f.visible(), [])
    assert.throws(() => configureShare({ ...f.request, confirm: first.confirmation }))
    const fresh = authorize(f.request)
    assert.notEqual(fresh.confirmation, first.confirmation)
    assert.equal(f.visible().length, 1)
    assert.deepEqual(sharedWatches(f.reader, 'second-lecteur'), [])
    assertPublic([f.visible(), readFileSync(f.registry, 'utf8')])
  })
}

test('Un compte incompatible avec la forge ou son instance ne donne aucun droit de lecture', () => {
  for (const change of [{ provider: 'github' }, { host: 'autre.example.org' }, { status: 'denied' },
    { status: 'unknown' }, { status: 'anonymous' }, { id: 'inconnu' }, { id: 0 }]) {
    const f = setup('web')
    authorize(f.request)
    Object.assign(f.watcher.forgeAccount, change)
    f.save()
    f.refresh()
    assert.deepEqual(f.visible(), [])
    assert.throws(() => configureShare(f.request), /Partage refusé/)
  }
})

test('Une ancienne veille sans compte et une veille anonyme restent partageables jusqu’au premier rattachement', () => {
  for (const anonymous of [false, true]) {
    const f = setup('web')
    const identity = { provider: 'gitlab', host: f.target.host }
    if (anonymous) f.watcher.forgeAccount = { ...identity, status: 'anonymous' }
    else delete f.watcher.forgeAccount
    f.save()
    authorize(f.request)
    assert.equal(f.visible().length, 1)
    f.watcher.forgeAccount = { ...identity, id: '18', status: 'verified' }
    f.save()
    f.refresh()
    assert.deepEqual(f.visible(), [])
    authorize(f.request)
    f.watcher.forgeAccount.login = privateText
    f.save()
    f.refresh()
    assert.equal(f.visible().length, 1)
    assertPublic([f.visible(), readFileSync(f.registry, 'utf8')])
  }
})

test('La projection périmée disparaît jusqu’au prochain relevé et ne révèle aucun contenu ni détail d’erreur', () => {
  const f = setup('web', 'repository')
  const journal = { complete: false, state: { ...f.target, projectId: 73 }, decisions: [{ text: privateText }] }
  Object.assign(f.watcher, { repositoryJournal: journal, lastPoll: null })
  f.save()
  authorize(f.request)
  assert.equal(f.visible()[0].status, 'waiting')
  for (const [changes, status] of [
    [{ lastPoll: date }, 'partial'],
    [{ repositoryJournal: { ...journal, complete: true, lastCompleteAt: date } }, 'complete'],
    [{ lastError: privateText }, 'error'],
    [{ enabled: false }, 'paused'],
  ]) {
    Object.assign(f.watcher, changes)
    f.save()
    assert.deepEqual(f.visible(), [])
    f.refresh()
    assert.deepEqual(f.visible(), [{ ...f.target, ownerProfile: 'web', readOnly: true, status, lastPoll: date,
      lastCompleteAt: status === 'partial' ? null : date }])
    assertPublic([readFileSync(f.registry, 'utf8'), sharedWatchText(f.visible()[0])])
  }
})

test('Une recréation, un changement d’identité, une suppression ou un autre projet invalident le partage', () => {
  for (const mutate of [
    f => { f.watcher.createdAt = '2026-02-02T00:00:00Z' },
    f => { f.watcher.forgeAccount.id = '19' },
    f => { f.watcher.projectId++ },
    f => { f.watcher.ownerSessionId = 'nouvelle-session' },
    f => { f.state.deleted = { [f.watcher.id]: date } },
    f => { delete f.state.watchers[f.watcher.id] },
  ]) {
    const f = setup()
    const { confirmation: confirm } = authorize(f.request)
    assert.equal(f.visible().length, 1)
    mutate(f)
    f.save()
    f.refresh()
    assert.deepEqual(f.visible(), [])
    assert.deepEqual(JSON.parse(readFileSync(f.registry)).grants, [])
    assert.throws(() => configureShare({ ...f.request, confirm }))
  }
})

test('Les champs ajoutés à la vue sont ignorés et les fichiers illisibles ou trop ouverts ne donnent aucun accès', () => {
  const f = setup()
  authorize(f.request)
  const expected = f.visible()
  const data = JSON.parse(readFileSync(f.registry))
  data.grants[0].view.body = privateText
  writeFileSync(f.registry, JSON.stringify(data))
  assert.deepEqual(f.visible(), expected)
  writeFileSync(f.registry, JSON.stringify({ ...data, epoch: privateText }))
  assert.deepEqual(f.visible(), [])
  assert.throws(() => configureShare(f.request))
  writeFileSync(f.registry, JSON.stringify(data))
  if (process.platform !== 'win32') {
    chmodSync(f.registry, 0o644)
    assert.deepEqual(f.visible(), [])
    assert.throws(() => authorize(f.request))
    chmodSync(f.registry, 0o600)
  }
  data.grants[0].view.host = 'autre.example.org'
  writeFileSync(f.registry, JSON.stringify(data))
  assert.deepEqual(f.visible(), [])
  writeFileSync(f.registry, '{' + privateText)
  assert.deepEqual(f.visible(), [])
  assert.doesNotThrow(f.refresh)
  command(f, ['--veille', f.watcher.id, '--session', session, '--lecteur', viewer], 1)
  assert.equal(readFileSync(f.registry, 'utf8'), '{' + privateText)
})

test('Un lien symbolique vers un registre ou un état ne permet ni lecture ni remplacement', {
  skip: process.platform === 'win32' ? 'La création du lien peut nécessiter un privilège Windows supplémentaire.' : false,
}, () => {
  for (const key of ['registry', 'file']) {
    const f = setup()
    const { confirmation: confirm } = authorize(f.request)
    const original = readFileSync(f[key])
    renameSync(f[key], f[key] + '.source')
    symlinkSync(f[key] + '.source', f[key])
    assert.deepEqual(f.visible(), [])
    assert.throws(() => configureShare({ ...f.request, confirm }), /lien/i)
    f.refresh()
    assert.equal(statSync(f[key]).ino, statSync(f[key] + '.source').ino)
    assert.deepEqual(readFileSync(f[key] + '.source'), original)
  }
})

// Ces hôtes utilisent chacun leur propre contexte DSH. Le répertoire partagé
// est jetable et les sessions ne sont ni ouvertes ni réveillées par ce banc.
let instance = 0
async function panel(f, profile = f.profile) {
  process.env.DSH_HOME = f.home
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_STATE
  const { apply } = await import('../lib/index.js?partage=' + (++instance))
  const routes = new Map()
  const signals = { caller: null, active: new Set([session, viewer]), stored: null, wakes: 0 }
  const agents = {
    currentInitiator: () => signals.caller,
    get: id => signals.active.has(id) ? { id, followup() { signals.wakes++ } } : undefined,
  }
  const persistence = { stat: async id => id === signals.stored ? { header: { id } } : undefined }
  apply({
    agents,
    tools: { register() {} },
    webServer: { register(route) { routes.set(route.path, route.handler) } },
    get: key => ({ profileContext: profile, sessionPersistence: persistence, agents })[key],
    effect: fn => fn(), inject() {}, on() {},
  }, { locale: 'fr' })
  const call = async (path, query, payload, headers) => {
    const route = '/session-superagent/' + path
    const req = Object.assign(Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : []),
      { url: route + query, method: payload ? 'POST' : 'GET', headers })
    let body, etag
    const res = {
      setHeader(key, value) { if (key === 'etag') etag = value },
      end(text) { if (text) body = JSON.parse(text) },
    }
    await routes.get(route)(req, res)
    return { status: res.statusCode, body, etag }
  }
  const post = (body, query = '', headers = {}) => call('watch', query, body, headers)
  const get = (query, tag) => call('state', query, null, tag ? { 'if-none-match': tag } : {})
  const request = { action: 'share-preview', id: f.watcher.id, sessionId: session, createdAt: date, viewer }
  const confirm = ({ operation, confirmation }, more = {}) =>
    ({ ...request, action: 'share-apply', operation, confirmation, confirm: true, ...more })
  return { signals, get, post, request, confirm }
}

function denied(result, status, code) {
  assert.equal(result.status, status)
  assert.deepEqual(Object.keys(result.body).sort(), ['code', 'error', 'ok'])
  assert.equal(result.body.ok, false)
  assert.equal(result.body.code, code)
  assert.ok(result.body.error)
  assertPublic(result.body)
}

for (const owner of ['desktop', 'web']) {
  test('Panneau ' + owner + ' · l’aperçu ne modifie rien et la confirmation ne vaut que pour un seul lecteur', async () => {
    const f = setup(owner, 'repository')
    const { get, post, request, confirm, signals } = await panel(f)
    const binding = { ownerProfile: owner, readerProfile: f.reader.name }
    const local = await get('?sessionId=' + session)
    assert.deepEqual(local.body.sharing, binding)
    assert.equal(local.body.shared, undefined)
    const before = readFileSync(f.file)
    const preview = await post(request)
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.body, {
      ok: true, operation: 'grant', ...binding, applied: false, confirmation: preview.body.confirmation,
    })
    assert.match(preview.body.confirmation, /^[a-f0-9]{64}$/)
    assertPublic(preview.body)
    assert.equal(existsSync(f.registry), false)
    const grant = confirm(preview.body)
    denied(await post({ ...grant, viewer: 'autre' }), 409, 'share_changed')
    denied(await post({ ...grant, operation: 'revoke' }), 409, 'share_changed')
    denied(await post({ ...grant, confirmation: configureShare(f.request).confirmation }), 409, 'share_changed')
    assert.deepEqual(f.visible(), [])
    const accepted = await post(grant)
    assert.equal(accepted.status, 200)
    assert.deepEqual(accepted.body, { ok: true, operation: 'grant', ...binding, applied: true })
    assert.equal(f.visible().length, 1)
    denied(await post(grant), 409, 'share_changed')
    authorize({ ...f.request, viewer: 'autre' })
    const removal = await post(request)
    assert.equal(removal.body.operation, 'revoke')
    assert.notEqual(removal.body.confirmation, grant.confirmation)
    const revoke = confirm(removal.body)
    denied(await post({ ...revoke, viewer: 'autre' }), 409, 'share_changed')
    assert.equal(f.visible().length, 1)
    assert.deepEqual((await post(revoke)).body, { ok: true, operation: 'revoke', ...binding, applied: true })
    assert.deepEqual(f.visible(), [])
    denied(await post(revoke), 409, 'share_changed')
    denied(await post(grant), 409, 'share_changed')
    assert.equal(sharedWatches(f.reader, 'autre').length, 1)
    assertPublic(readFileSync(f.registry, 'utf8'))
    assert.deepEqual(readFileSync(f.file), before)
    assert.equal(signals.wakes, 0)
  })

  test('Lecture depuis ' + owner + ' · révocation visible avec un ETag conditionnel, sans importer la veille', async () => {
    const f = setup(owner === 'desktop' ? 'web' : 'desktop')
    const { get, signals } = await panel(f, f.reader)
    const query = '?sessionId=' + viewer
    const empty = await get(query)
    assert.deepEqual(empty.body.sharing, { ownerProfile: owner, readerProfile: f.profile.name })
    assert.equal(empty.body.shared, undefined)
    const first = authorize(f.request)
    const available = await get(query, empty.etag)
    assert.equal(available.status, 200)
    assert.notEqual(available.etag, empty.etag)
    assert.deepEqual(available.body.shared, f.visible())
    assert.equal(available.body.shared[0].readOnly, true)
    assertPublic(available.body.shared)
    assert.deepEqual(available.body.watchers, [])
    assert.equal(available.body.sessionUsage, null)
    assert.equal((await get(query, available.etag)).status, 304)
    authorize({ home: f.home, owner: f.profile.name, revoke: first.partage })
    const after = await get(query, available.etag)
    assert.equal(after.status, 200)
    assert.equal(after.body.shared, undefined)
    assert.notEqual(after.etag, available.etag)
    assert.equal(signals.wakes, 0)
  })
}

test('Aucune lecture partagée pour un périmètre global, une session absente ou un autre initiateur', async () => {
  const f = setup()
  authorize(f.request)
  const { get, signals } = await panel(f, f.reader)
  async function hidden(query) {
    const result = await get(query)
    assert.equal(result.status, 200)
    assert.equal(result.body.shared, undefined)
    assert.equal(result.body.sharing, undefined)
  }
  const query = '?sessionId=' + viewer
  await hidden('')
  await hidden('?scope=global')
  await hidden('?sessionId=absente')
  signals.active.add('worker-indiscret')
  await hidden('?sessionId=worker-indiscret')
  signals.caller = { id: session }
  await hidden(query)
  signals.caller = { id: viewer }
  assert.deepEqual((await get(query)).body.shared, f.visible())
  signals.caller = null
  signals.active.clear()
  await hidden(query)
  signals.stored = viewer
  assert.deepEqual((await get(query)).body.shared, f.visible())
  assert.equal(signals.wakes, 0)
})

test('Un partage ne peut emprunter ni la session déléguée, ni un rôle interne, ni une autre origine', async () => {
  const f = setup()
  f.watcher.ownerSessionId = 'delegataire'
  f.save()
  const { post, request, signals, confirm } = await panel(f)
  signals.active.add('delegataire')
  denied(await post({ ...request, sessionId: 'delegataire' }), 403, 'cross_session_write')
  signals.caller = { id: session }
  const grant = confirm((await post(request)).body)
  signals.caller = { id: 'delegataire' }
  denied(await post(request), 403, 'cross_session_write')
  denied(await post(grant), 403, 'cross_session_write')
  signals.caller = null
  signals.active.clear()
  denied(await post(grant), 403, 'cross_session_write')
  signals.stored = session
  assert.equal((await post(request)).status, 200)
  assert.equal((await post(grant, '', { origin: 'https://exemple.net' })).status, 403)
  assert.equal(existsSync(f.registry), false)
})

test('Refus des demandes ambiguës, des champs supplémentaires et des confirmations incomplètes', async () => {
  const f = setup()
  const { post, request, confirm } = await panel(f)
  const grant = confirm((await post(request)).body)
  for (const patch of [
    { home: f.home }, { owner: 'desktop' }, { revoke: 'a'.repeat(64) }, { repo: f.watcher.repo }, { confirm: true },
    { createdAt: undefined }, { createdAt: 'hier' }, { id: ['a'] }, { id: '' }, { sessionId: undefined },
    { viewer: '' }, { viewer: 'worker-interne' }, { viewer: '..' }, { viewer: 'x/y' }, { viewer: ['a'] },
    { viewer: 'a'.repeat(201) }, { viewer: 'glpat-' + 'x'.repeat(22) },
  ]) denied(await post({ ...request, ...patch }), 400, 'invalid_share')
  for (const patch of [
    { confirm: false }, { confirm: undefined }, { confirm: 'true' }, { confirmation: undefined },
    { confirmation: ['x'] }, { operation: 'supprimer' }, { viewer: null }, { profil: 'web' },
  ]) denied(await post({ ...grant, ...patch }), 400, 'invalid_share')
  for (const query of ['?viewer=autre', '?sessionId=' + session, '?scope=global', '?sessionId=a&sessionId=b']) {
    denied(await post(grant, query), 400, 'invalid_share')
  }
  assert.equal(existsSync(f.registry), false)
})

test('La confirmation relit la génération, le projet, le compte et le verrou sans exposer de détail privé', async () => {
  const f = setup('web')
  const { post, request, confirm } = await panel(f)
  const grant = confirm((await post(request)).body)
  const lock = f.file + '.lock'
  writeFileSync(lock, privateText)
  denied(await post(grant), 409, 'share_changed')
  assert.equal(readFileSync(lock, 'utf8'), privateText)
  renameSync(lock, lock + '.ancien')
  for (const patch of [
    { projectId: 99 }, { createdAt: '2026-01-16T10:00:00Z' }, { needsReauth: true },
    { forgeAccount: { status: 'verified', id: '19' } }, { ownerSessionId: 'autre' },
  ]) {
    f.state.watchers[f.watcher.id] = { ...f.watcher, ...patch }
    f.save()
    denied(await post(grant), 409, 'share_changed')
  }
  delete f.state.watchers[f.watcher.id]
  f.save()
  denied(await post(grant), 409, 'share_changed')
  assert.equal(existsSync(f.registry), false)
})

test('Un profil supplémentaire ne peut pas se faire passer pour Desktop ou Web', async () => {
  const f = setup()
  const { get, post, request } = await panel(f, { name: 'tiers', home: f.home })
  const result = await get('?sessionId=' + session)
  assert.equal(result.body.sharing, undefined)
  assert.equal(result.body.shared, undefined)
  denied(await post(request), 403, 'sharing_unavailable')
  assert.equal(existsSync(f.registry), false)
})
