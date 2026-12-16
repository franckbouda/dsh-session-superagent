// Régressions des issues #43, #44, #45, #46, #47 — état des watchers + handlers HTTP.
//
// Chaque cas reproduit le constat de l'issue sur les vraies routes (apply(ctx) +
// req/res factices) ou sur les primitives de production (readState/writeState),
// avec injection de panne (répertoire d'état non inscriptible, fichier manquant,
// course entre deux vues). Aucun secret réel : jetons factices aux formes valides.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const STATE_DIR = tempDir('superagent-state-issues-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
// Audit T30 : ce fichier modifie process.env.DSH_SUPERAGENT_STATE — rétablir après chaque cas.
const __envBaseline = { ...process.env }
test.afterEach?.(() => {
  for (const key of Object.keys(process.env)) { if (!(key in __envBaseline)) delete process.env[key] }
  Object.assign(process.env, __envBaseline)
})
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const { apply, __test } = await import('../lib/index.js')
const { readState, writeState } = __test

// ---- Harnais de routes (même moule que routes.test.mjs) ----
const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    getOrigin: () => 'http://127.0.0.1:65466',
    register: (route) => { routes.set(route.path, route); return () => {} },
  },
  agents: { currentInitiator: () => ({ id: 'session-test' }), get: () => null },
  get: () => null,
  effect: (fn) => fn(),
  inject: () => {},
}
apply(ctx)

function makeReq(method, url, body, headers) {
  const handlers = {}
  const req = {
    method, url, headers: headers || {},
    on(event, cb) { (handlers[event] ||= []).push(cb); return req },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) for (const cb of handlers.data || []) cb(Buffer.from(body))
    for (const cb of handlers.end || []) cb()
  })
  return req
}

function makeRes() {
  return {
    statusCode: 200, headers: {}, chunks: [],
    setHeader(k, v) { this.headers[k] = v },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
    get body() { return this.chunks.join('') },
    json() { return JSON.parse(this.body) },
  }
}

async function call(method, path, body, headers) {
  const route = routes.get(path.split('?')[0])
  assert.ok(route, 'route inexistante : ' + path)
  const res = makeRes()
  await route.handler(makeReq(method, path, body === undefined ? undefined : JSON.stringify(body), headers), res)
  return res
}

function cleanState() {
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  rmSync(join(STATE_DIR, 'watchers.json.bak'), { force: true })
  rmSync(join(STATE_DIR, 'secrets.json'), { force: true })
}

function timersMap() {
  return globalThis[Symbol.for('dsh-session-superagent.timers')]
}

function clearAllTimers() {
  const timers = timersMap()
  if (!timers) return
  for (const handle of timers.values()) { try { clearInterval(handle) } catch { /* déjà arrêté */ } }
  timers.clear()
}

// ---- #43 : recréer un watcher supprimé depuis le panneau ----

test('#43 : POST /watch recrée un id supprimé (tombstone levé à la création)', async () => {
  cleanState()
  const created = await call('POST', '/session-superagent/watch', { repo: 'o/reborn', sessionId: 's1' })
  assert.equal(created.statusCode, 200)
  const id = created.json().id
  assert.equal(id, 'o/reborn#s1')

  const deleted = await call('POST', '/session-superagent/watch', { action: 'delete', id })
  assert.equal(deleted.statusCode, 200)
  assert.equal(deleted.json().deleted, true)
  assert.equal(readState().watchers[id], undefined, 'supprimé')
  assert.ok(readState().deleted && readState().deleted[id], 'tombstone posé')

  // Recréation depuis le panneau : doit réussir ; la relecture retrouve exactement un watcher.
  const recreated = await call('POST', '/session-superagent/watch', { repo: 'o/reborn', sessionId: 's1' })
  assert.equal(recreated.statusCode, 200, JSON.stringify(recreated.json()))
  const after = readState()
  assert.ok(after.watchers[id], 'la recréation doit retrouver le watcher')
  assert.equal(Object.keys(after.watchers).length, 1, 'exactement un watcher')
  assert.equal(after.deleted ? after.deleted[id] : undefined, undefined, 'tombstone levé')

  // Contre-exemple : une écriture d'instantané antérieur (sans revive) ne doit pas
  // réintroduire un watcher supprimé — la protection anti-réanimation tient toujours.
  const stale = readState()
  const deleted2 = await call('POST', '/session-superagent/watch', { action: 'delete', id })
  assert.equal(deleted2.statusCode, 200)
  const merged = writeState(stale)
  assert.equal(merged.watchers[id], undefined, 'sans revive, le tombstone doit tenir')
  clearAllTimers()
})

// ---- #44 : échec d'écriture visible sur les mutations de watcher ----

test('#44 : création avec état non inscriptible → échec visible, rien de planifié', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignore les bits de permission (conteneur du runner) : le chmod ne bloque pas les écritures — cas non représentatif' : false }, async () => {
  cleanState()
  chmodSync(STATE_DIR, 0o500)
  try {
    const created = await call('POST', '/session-superagent/watch', { repo: 'o/nowrite', sessionId: 's1' })
    assert.ok(created.statusCode >= 400, 'un échec d\'écriture durable doit produire un échec visible (code ' + created.statusCode + ')')
    assert.equal(created.json().ok, false)
  } finally {
    chmodSync(STATE_DIR, 0o700)
  }
  assert.equal(readState().watchers['o/nowrite#s1'], undefined, 'rien de persisté')
  assert.equal(timersMap()?.has('o/nowrite#s1') ?? false, false, 'aucun timer démarré')
})

test('#44 : pause et suppression avec état non inscriptible → échec visible, disque intact', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignore les bits de permission (conteneur du runner) : le chmod ne bloque pas les écritures — cas non représentatif' : false }, async () => {
  cleanState()
  const created = await call('POST', '/session-superagent/watch', { repo: 'o/frozen', sessionId: 's1' })
  assert.equal(created.statusCode, 200)
  const id = created.json().id

  chmodSync(STATE_DIR, 0o500)
  try {
    const paused = await call('POST', '/session-superagent/watch', { action: 'pause', id })
    assert.ok(paused.statusCode >= 400, 'la pause doit échouer visiblement')
    assert.equal(paused.json().ok, false)
    const deleted = await call('POST', '/session-superagent/watch', { action: 'delete', id })
    assert.ok(deleted.statusCode >= 400, 'la suppression doit échouer visiblement')
    assert.equal(deleted.json().ok, false)
  } finally {
    chmodSync(STATE_DIR, 0o700)
  }
  const disk = readState()
  assert.ok(disk.watchers[id], 'watcher toujours sur disque')
  assert.equal(disk.watchers[id].enabled, true, 'pause non appliquée')
  assert.equal(disk.deleted ? disk.deleted[id] : undefined, undefined, 'pas de tombstone')
  // La planification n'est pas conditionnée à l'écriture : le timer tourne encore.
  assert.equal(timersMap()?.has(id) ?? false, true, 'timer intact (non arrêté avant confirmation)')
  clearAllTimers()
})

// ---- #45 : échec de sauvegarde des identifiants ----

test('#45 : POST /credentials — panne d\'écriture → non-2xx, anciennes valeurs préservées', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignore les bits de permission (conteneur du runner) : le chmod ne bloque pas les écritures — cas non représentatif' : false }, async () => {
  cleanState()
  const token1 = 'ghp_' + 'a1b2c3d4e5'.repeat(4)
  const ok1 = await call('POST', '/session-superagent/credentials', { token: token1 })
  assert.equal(ok1.statusCode, 200)
  assert.equal(ok1.json().credentials.token, 'configured')
  const updatedAt1 = ok1.json().credentials.updatedAt
  assert.ok(updatedAt1, 'updatedAt posé au succès')

  chmodSync(STATE_DIR, 0o500)
  let failed
  try {
    failed = await call('POST', '/session-superagent/credentials', { token: 'ghp_' + 'z9y8x7w6v5'.repeat(4) })
  } finally {
    chmodSync(STATE_DIR, 0o700)
  }
  assert.ok(failed.statusCode >= 400, 'un échec de sauvegarde doit être visible (code ' + failed.statusCode + ')')
  assert.equal(failed.json().ok, false)

  // Les anciennes valeurs sont préservées (écriture atomique : rien de rennomé).
  const stored = JSON.parse(readFileSync(join(STATE_DIR, 'secrets.json'), 'utf8'))
  assert.equal(stored.token, token1, 'ancienne valeur préservée')
  assert.equal(stored.updatedAt, updatedAt1, 'updatedAt inchangé')

  // Succès après réouverture du répertoire.
  const token3 = 'ghp_' + 'c3d4e5f6a7'.repeat(4)
  const ok2 = await call('POST', '/session-superagent/credentials', { token: token3 })
  assert.equal(ok2.statusCode, 200)
  const stored2 = JSON.parse(readFileSync(join(STATE_DIR, 'secrets.json'), 'utf8'))
  assert.equal(stored2.token, token3, 'nouvelle valeur persistée après succès')
})

// ---- #46 : restauration .bak quand le fichier principal manque ----

test('#46 : fichier principal manquant + sauvegarde valide → restauration', async () => {
  const dir = tempDir('zhuli-missing-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?missing=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const state = rs()
  state.watchers['a/b#s'] = { id: 'a/b#s', repo: 'a/b', sessionId: 's', intervalSec: 60, enabled: true }
  ws(state)
  ws(rs()) // deuxième écriture : la première devient .bak
  assert.ok(existsSync(join(dir, 'watchers.json.bak')), 'sauvegarde produite')

  rmSync(join(dir, 'watchers.json'), { force: true })
  const recovered = rs()
  assert.ok(recovered.watchers && recovered.watchers['a/b#s'], 'principal manquant : restaurer depuis .bak')
  assert.ok(existsSync(join(dir, 'watchers.json')), 'la restauration réécrit le principal')
  rmSync(dir, { recursive: true, force: true })
})

test('#46 : fichier principal illisible + sauvegarde valide → restauration', async () => {
  const dir = tempDir('zhuli-unreadable-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?unreadable=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const state = rs()
  state.watchers['c/d#s'] = { id: 'c/d#s', repo: 'c/d', sessionId: 's', intervalSec: 60, enabled: true }
  ws(state)
  ws(rs())
  assert.ok(existsSync(join(dir, 'watchers.json.bak')))

  chmodSync(join(dir, 'watchers.json'), 0o000)
  let recovered
  try {
    recovered = rs()
  } finally {
    chmodSync(join(dir, 'watchers.json'), 0o600)
  }
  assert.ok(recovered.watchers && recovered.watchers['c/d#s'], 'principal illisible : restaurer depuis .bak')
  rmSync(dir, { recursive: true, force: true })
})

test('#46 : première installation (aucun fichier) → état vide sans erreur', async () => {
  const dir = tempDir('zhuli-firstinstall-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?firstinstall=' + Date.now())
  const recovered = mod.__test.readState()
  assert.deepEqual(recovered.watchers, {}, 'première installation : état vide')
  rmSync(dir, { recursive: true, force: true })
})

// ---- #47 : pause préservée lors d'une écriture concurrente ----

test('#47 : l\'ajout d\'un watcher pendant une suspension respecte une pause concurrente', async () => {
  cleanState()
  clearAllTimers()
  // Vue 1 : crée le watcher A (actif).
  const created = await call('POST', '/session-superagent/watch', { repo: 'o/pause-race', sessionId: 's1' })
  assert.equal(created.statusCode, 200)
  const idA = created.json().id

  // Vue 1 repart avec un instantané ANTÉRIEUR (A actif) et ajoute B ; la sonde
  // précheck (réseau) est bloquée par un fetch factice : pendant cette suspension,
  // une vue concurrente met A en pause sur le disque.
  const originalFetch = globalThis.fetch
  const originalNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  let releasePrecheck
  const precheckGate = new Promise((resolve) => { releasePrecheck = resolve })
  globalThis.fetch = async () => { await precheckGate; return { ok: false, status: 500, json: async () => ({}) } }
  delete process.env.DSH_SUPERAGENT_NO_POLL // le précheck doit réellement appeler fetch
  try {
    const res = makeRes()
    const req = makeReq('POST', '/session-superagent/watch', JSON.stringify({ repo: 'gitee:o/rB', sessionId: 's1' }))
    const handlerPromise = routes.get('/session-superagent/watch').handler(req, res)
    await new Promise((resolve) => setTimeout(resolve, 50)) // le handler est suspendu dans precheckRepo
    // Pause concurrente de A pendant que le handler est suspendu.
    const disk = readState()
    disk.watchers[idA].enabled = false
    writeState(disk)
    assert.equal(readState().watchers[idA].enabled, false, 'pause en place pendant la suspension')
    releasePrecheck()
    await handlerPromise
    assert.equal(res.statusCode, 200, JSON.stringify(res.json?.() ?? res.body))
    const after = readState()
    assert.ok(after.watchers['gitee:o/rB#s1'], 'B créé')
    assert.equal(after.watchers[idA].enabled, false, 'la pause de A doit survivre à l\'ajout de B')
    assert.equal(after.watchers[idA].enabled !== true, true, 'A n\'a pas été ré-activé par le snapshot')
  } finally {
    globalThis.fetch = originalFetch
    process.env.DSH_SUPERAGENT_NO_POLL = originalNoPoll
    clearAllTimers()
  }
})

test('#47 : l\'écriture minimale respecte la pause ; l\'instantané complet la perd (primitive)', async () => {
  // Au niveau primitif : une écriture qui ne porte QUE le watcher visé (le motif
  // du routeur corrigé) ne touche pas aux autres watchers ; l'ancien motif
  // (instantané complet) rollsback la pause — c'est ce que le routeur ne fait plus.
  cleanState()
  writeState({ watchers: { 'a/one#s': { id: 'a/one#s', repo: 'a/one', sessionId: 's', intervalSec: 60, enabled: true } } })
  const stale = readState() // instantané antérieur : A actif
  const pauseWrite = readState()
  pauseWrite.watchers['a/one#s'].enabled = false
  writeState(pauseWrite) // vue concurrente : pause durable
  assert.equal(readState().watchers['a/one#s'].enabled, false)

  // Ancien motif (routeur d'avant) : instantané complet → la pause est perdue.
  const rollback = writeState(stale)
  assert.equal(rollback.watchers['a/one#s'].enabled, true, 'contre-exemple : l\'instantané complet remet A actif (bug d\'origine)')

  // Nouveau motif : on repart du disque et on n'écrit que le watcher visé.
  writeState({ watchers: { 'a/one#s': { ...readState().watchers['a/one#s'], enabled: false } } })
  const fresh = readState()
  const diskPause = readState()
  diskPause.watchers['a/one#s'].enabled = false
  writeState(diskPause)
  writeState({ watchers: { 'b/two#s': { id: 'b/two#s', repo: 'b/two', sessionId: 's', intervalSec: 60, enabled: true } } })
  const final = readState()
  assert.equal(final.watchers['a/one#s'].enabled, false, 'l\'ajout minimal de B respecte la pause de A')
  assert.ok(final.watchers['b/two#s'], 'B présent')
})

// ---- #109 : structure invalide (null / tableau) → récupérer la sauvegarde, pas d'état vide ----

test('#109 : principal null + sauvegarde valide → restauration (pas treating as empty state)', async () => {
  const dir = tempDir('zhuli-null-main-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?null-main=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const state = rs()
  state.watchers['n/n#s'] = { id: 'n/n#s', repo: 'n/n', sessionId: 's', intervalSec: 60, enabled: true }
  ws(state)
  ws(rs()) // deuxième écriture : la première devient .bak (valide, avec la veille)
  assert.ok(existsSync(join(dir, 'watchers.json.bak')), 'sauvegarde produite')

  writeFileSync(join(dir, 'watchers.json'), 'null')
  const recovered = rs()
  assert.ok(recovered.watchers && recovered.watchers['n/n#s'],
    'principal null : restaurer depuis .bak (migrateState ne doit pas le normaliser en état vide)')
  rmSync(dir, { recursive: true, force: true })
})

test('#109 : principal tableau vide + sauvegarde valide → restauration', async () => {
  const dir = tempDir('zhuli-array-main-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?array-main=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const state = rs()
  state.watchers['a/a#s'] = { id: 'a/a#s', repo: 'a/a', sessionId: 's', intervalSec: 60, enabled: true }
  ws(state)
  ws(rs())
  writeFileSync(join(dir, 'watchers.json'), '[]')
  const recovered = rs()
  assert.ok(recovered.watchers && recovered.watchers['a/a#s'],
    'principal [] : restaurer depuis .bak (un tableau nest pas un état conforme)')
  rmSync(dir, { recursive: true, force: true })
})

test('#109 : objet conforme → utilisé tel quel (pas de restauration depuis .bak)', async () => {
  const dir = tempDir('zhuli-valid-main-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?valid-main=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const s1 = rs()
  s1.watchers['main/m#s'] = { id: 'main/m#s', repo: 'main/m', sessionId: 's', intervalSec: 60, enabled: true }
  ws(s1) // principal = main/m#s ; .bak bootstrappé = main/m#s
  // Écraser .bak avec UNE AUTRE veille pour distinguer principal et sauvegarde
  writeFileSync(join(dir, 'watchers.json.bak'), JSON.stringify({
    watchers: { 'bak/b#s': { id: 'bak/b#s', repo: 'bak/b', sessionId: 's', intervalSec: 60, enabled: true } },
  }))

  const loaded = rs()
  assert.ok(loaded.watchers['main/m#s'], 'objet conforme : le principal est utilisé')
  assert.ok(!loaded.watchers['bak/b#s'], "le .bak n'écrase pas le principal valide")
  rmSync(dir, { recursive: true, force: true })
})

test('#109 : rotation — un principal null/[] ne doit pas écraser la bonne sauvegarde', async () => {
  const dir = tempDir('zhuli-rot-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?rot-main=' + Date.now())
  const { readState: rs, writeState: ws } = mod.__test

  const state = rs()
  state.watchers['r/t#s'] = { id: 'r/t#s', repo: 'r/t', sessionId: 's', intervalSec: 60, enabled: true }
  ws(state) // .bak bootstrappé = state (avec la veille)
  const snapshot = rs() // état valide capturé AVANT de corrompre le principal
  writeFileSync(join(dir, 'watchers.json'), 'null') // principal invalide

  ws(snapshot) // écriture : la rotation lit le principal "null" → doit SAUTER la copie
  const bak = JSON.parse(readFileSync(join(dir, 'watchers.json.bak'), 'utf8'))
  assert.ok(bak.watchers && bak.watchers['r/t#s'],
    'la bonne sauvegarde est préservée (pas écrasée par le principal null)')
  rmSync(dir, { recursive: true, force: true })
})
