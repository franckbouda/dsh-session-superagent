// Régression #36 — sonde et état par forge dans /state.
//
// Bug d'origine : `needsGh = visibleWatchers.some((w) => w && w.provider !== 'gitee')`
// ne excluait que Gitee — une session à watchers GitLab seuls déclenchait quand même
// tokenScopes() + ghHealth() (spawn `gh --version`), et aucune sonde GitLab n'existait :
// impossible de voir si le jeton GitLab est valide depuis le panneau.
//
// Correction : needsGh ne couvre plus que GitHub (provider 'github' ou absent) ;
// une sonde GitLab (GET /user via le jeton stocké, cache 5 min comme ghHealth) ne
// tourne que s'il existe des watchers GitLab ; /state expose `gitlab` à côté de `gh` ;
// /credentials invalide le cache GitLab (jeton ajouté/modifié/supprimé).
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-forge-probe-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('state-forge-probe.test.mjs')

const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => {} },
  },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-probe' }) },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
  inject: () => {},
}

const mod = await import('../lib/index.js?forge-probe=' + Date.now())
mod.apply(ctx)

function makeReq(method, url, body) {
  const handlers = {}
  const req = {
    method, url, headers: {},
    on(event, cb) { (handlers[event] ||= []).push(cb); return req },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) for (const cb of handlers.data || []) cb(Buffer.from(JSON.stringify(body)))
    for (const cb of handlers.end || []) cb()
  })
  return req
}

function makeRes() {
  return {
    statusCode: 200, headers: {}, chunks: [],
    setHeader(k, v) { this.headers[k] = v },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
    json() { return JSON.parse(this.chunks.join('')) },
  }
}

async function getState() {
  const res = makeRes()
  await routes.get('/session-superagent/state').handler(makeReq('GET', '/session-superagent/state'), res)
  assert.equal(res.statusCode, 200)
  return res.json()
}

async function setGitlabToken(token) {
  const res = makeRes()
  await routes.get('/session-superagent/credentials').handler
    ? undefined : undefined
  const route = [...routes.values()].find((r) => r.path === '/session-superagent/credentials')
  await route.handler(makeReq('POST', '/session-superagent/credentials', token === null ? { gitlabToken: '' } : { gitlabToken: token }), res)
  return res
}

const TOKEN = 'glpat-testtesttesttest1234'

function cleanState() {
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  rmSync(join(STATE_DIR, 'watchers.json.bak'), { force: true })
  rmSync(join(STATE_DIR, 'secrets.json'), { force: true })
}

function watcher(id, repo, provider, over = {}) {
  return { id, repo, provider, sessionId: 'session-probe', intervalSec: 60, enabled: true, ...over }
}

const originalFetch = globalThis.fetch
test.after(() => { globalThis.fetch = originalFetch })

test('#36 : session GitLab seule — sonde GitLab présente, aucun spawn gh', async () => {
  cleanState()
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ username: 'testuser' }), text: async () => JSON.stringify({ username: 'testuser' }) })
  const credRes = await setGitlabToken(TOKEN)
  assert.equal(credRes.statusCode, 200, JSON.stringify(credRes.json?.() ?? credRes.chunks.join('')))
  mod.__test.writeState({ watchers: { 'gitlab:acme/gl#session-probe': watcher('gitlab:acme/gl#session-probe', 'acme/gl', 'gitlab') } })

  const body = await getState()
  assert.equal(body.gitlab && body.gitlab.ok, true, 'la sonde GitLab doit tourner et réussir')
  assert.equal(body.gitlab.login, 'testuser', 'le login résolu doit remonter')
  assert.equal(body.gh.ok, null, 'aucune sonde gh en session GitLab seule (branche skip)')
  assert.ok(body.gh.skipped, 'la branche skip doit dire pourquoi')
})

test('#36 : jeton GitLab supprimé — sonde en « non configuré », cache invalidé', async () => {
  cleanState()
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ username: 'testuser' }), text: async () => JSON.stringify({ username: 'testuser' }) })
  await setGitlabToken(TOKEN)
  mod.__test.writeState({ watchers: { 'gitlab:acme/gl2#session-probe': watcher('gitlab:acme/gl2#session-probe', 'acme/gl2', 'gitlab') } })
  const first = await getState()
  assert.equal(first.gitlab.ok, true, 'jeton posé : sonde OK')

  const cleared = await setGitlabToken(null)
  assert.equal(cleared.statusCode, 200)
  const after = await getState()
  assert.equal(after.gitlab.ok, null, 'jeton supprimé : sonde non configurable (cache invalidé par /credentials)')
  assert.ok(after.gitlab.skipped, 'la raison doit être exposée')
})

test('#36 : session mixte GitHub + GitLab — les deux sondes utiles, indépendantes', async () => {
  cleanState()
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ username: 'testuser' }), text: async () => JSON.stringify({ username: 'testuser' }) })
  await setGitlabToken(TOKEN)
  mod.__test.writeState({
    watchers: {
      'acme/mix#session-probe': watcher('acme/mix#session-probe', 'acme/mix', 'github'),
      'gitlab:acme/mix#session-probe': watcher('gitlab:acme/mix#session-probe', 'acme/mix', 'gitlab'),
    },
  })
  const body = await getState()
  assert.notEqual(body.gh.ok, null, 'la sonde gh doit tourner en session mixte')
  assert.equal(body.gitlab.ok, true, 'la sonde GitLab doit tourner en session mixte')
})

test('#36 : session Gitee seule — comportement actuel préservé (gh ignoré)', async () => {
  cleanState()
  mod.__test.writeState({ watchers: { 'gitee:acme/gt#session-probe': watcher('gitee:acme/gt#session-probe', 'acme/gt', 'gitee') } })
  const body = await getState()
  assert.equal(body.gh.ok, null, 'Gitee seul : pas de sonde gh (comportement préservé)')
  assert.equal(body.gitlab.ok, null, 'pas de watchers GitLab : sonde GitLab ignorée')
})

test('#36 : session GitHub seule — sonde GitLab ignorée', async () => {
  cleanState()
  mod.__test.writeState({ watchers: { 'acme/gh#session-probe': watcher('acme/gh#session-probe', 'acme/gh', 'github') } })
  const body = await getState()
  assert.notEqual(body.gh.ok, null, 'GitHub : la sonde gh tourne')
  assert.equal(body.gitlab.ok, null, 'pas de watchers GitLab : sonde GitLab ignorée')
})

// issue 159 : le cache tokenScopes est global au module. Dans un périmètre sans veille
// GitHub, /state ne doit plus réexposer le résultat précédent (il vient d'un autre
// périmètre) ni null (côté client null = « vérification en cours ») : la sonde étant
// ignorée, l'état explicite est { ok: null, skipped }. Transition demandée par l'issue :
// sans veille → GitHub → GitLab seul.
test('issue 159 : sans veille GitHub, /state ne réutilise pas le résultat tokenScopes précédent', async () => {
  cleanState()
  // 1) Session GitHub : la sonde tokenScopes (fire-and-forget) se pose dans le cache.
  mod.__test.writeState({ watchers: { 'acme/gh#session-probe': watcher('acme/gh#session-probe', 'acme/gh', 'github') } })
  let settled = null
  for (let attempt = 0; attempt < 50 && settled === null; attempt += 1) {
    const body = await getState()
    assert.notEqual(body.gh.ok, null, 'GitHub : la sonde gh tourne')
    if (body.tokenScopes) settled = body.tokenScopes
    else await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.ok(settled, 'la sonde tokenScopes doit finir par se poser en session GitHub')

  // 2) Plus aucune veille GitHub : le résultat précédent ne doit pas être réutilisé.
  cleanState()
  const none = await getState()
  assert.equal(none.tokenScopes && none.tokenScopes.ok, null,
    'sans veille GitHub : le résultat tokenScopes précédent ne doit pas être réexposé')
  assert.ok(none.tokenScopes && none.tokenScopes.skipped,
    'sans veille GitHub : la sonde ignorée doit exposer un état « sans objet » (skipped)')
  assert.equal(none.gh && none.gh.ok, null, 'sans veille GitHub : la sonde gh reste ignorée')

  // 3) Transition vers GitLab seul : même état « sans objet » pour GitHub, sonde GitLab active.
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ username: 'testuser' }), text: async () => JSON.stringify({ username: 'testuser' }) })
  await setGitlabToken(TOKEN)
  mod.__test.writeState({ watchers: { 'gitlab:acme/gl#session-probe': watcher('gitlab:acme/gl#session-probe', 'acme/gl', 'gitlab') } })
  const gitlabOnly = await getState()
  assert.equal(gitlabOnly.tokenScopes && gitlabOnly.tokenScopes.ok, null,
    'GitLab seul : les autorisations GitHub restent « sans objet »')
  assert.ok(gitlabOnly.tokenScopes && gitlabOnly.tokenScopes.skipped,
    'GitLab seul : la raison doit être exposée')
  assert.equal(gitlabOnly.gitlab && gitlabOnly.gitlab.ok, true, 'GitLab seul : sa propre sonde tourne')
})

async function gitlabProbe(fetch) {
  cleanState()
  const id = 'gitlab:acme/gl#session-probe'
  globalThis.fetch = fetch
  assert.equal((await setGitlabToken(TOKEN)).statusCode, 200)
  mod.__test.writeState({ watchers: { [id]: watcher(id, 'acme/gl', 'gitlab') } })
}

test('GitLab · une panne ne renvoie ni le texte de la forge ni le jeton dans le panneau', async () => {
  let calls = 0
  await gitlabProbe(async () => {
    calls++
    return new Response('DETAIL_DISTANT ' + TOKEN + String.fromCodePoint(Number.parseInt('4e00', 16)), { status: 503 })
  })
  for (let i = 0; i < 2; i++) {
    const body = await getState()
    assert.equal(body.gitlab.ok, false)
    assert.equal(body.gitlab.status, 503)
    assert.doesNotMatch(JSON.stringify(body), /DETAIL_DISTANT|glpat-test/)
    assert.equal(body.gitlab.error, 'Erreur du serveur GitLab gitlab.com (HTTP 503). Réessayez plus tard.')
  }
  assert.equal(calls, 1)
})

test('GitLab · refuser un nom de compte vide, confidentiel ou étranger au format attendu', async () => {
  for (const username of ['', TOKEN, 'bonjour ' + TOKEN, { id: 2 }]) {
    await gitlabProbe(async () => Response.json({ username }))
    const { gitlab } = await getState()
    assert.equal(gitlab.ok, false)
    assert.equal(gitlab.login, undefined)
    assert.doesNotMatch(gitlab.error, /bonjour|glpat-test/)
  }
})

test('GitLab · une réponse tardive ne rétablit pas le compte déconnecté', async () => {
  const started = Promise.withResolvers()
  const reply = Promise.withResolvers()
  await gitlabProbe(() => { started.resolve(); return reply.promise })
  const pending = getState()
  await started.promise
  assert.equal((await setGitlabToken(null)).statusCode, 200)
  reply.resolve(Response.json({ username: 'ancien.compte' }))
  for (const state of [await pending, await getState()]) {
    assert.equal(state.gitlab.ok, null)
    assert.ok(state.gitlab.skipped)
    assert.equal(state.gitlab.login, undefined)
  }
})

test('GitHub · les erreurs des commentaires, des tickets et de GraphQL restent locales', async () => {
  cleanState()
  const marker = 'DETAIL_DISTANT'
  const ghRun = async () => ({ code: 1, stderr: marker + ' (HTTP 403)', stdout: '' })
  const entry = watcher('acme/gh#session-probe', 'acme/gh', 'github')
  mod.__test.writeState({ watchers: { [entry.id]: entry } })
  const receipt = await mod.__test.findOutboxComment(entry, 1, 'issue', 'test', { run: ghRun })
  assert.doesNotMatch(receipt.error, /DETAIL_DISTANT/)
  assert.match(receipt.error, /HTTP 403/)
  await mod.__test.pollOnce({}, entry, 300000, null, { ghRun, selfLogin: 'moi' })
  assert.match(entry.lastError, /HTTP 403/)
  assert.doesNotMatch(JSON.stringify(entry), /DETAIL_DISTANT/)
  const pr = { ...watcher('acme/gh#session-probe', 'acme/gh', 'github'), kind: 'pr' }
  const graph = async () => ({ code: 0, stdout: JSON.stringify({ errors: [{ message: marker }] }) })
  await mod.__test.pollPrOnce({}, pr, 300000, null, { ghRun: graph, selfLogin: 'moi' })
  assert.ok(pr.lastError)
  assert.doesNotMatch(JSON.stringify(pr), /DETAIL_DISTANT/)
})

test('Une sonde de compte lente ne doit pas montrer un titre devenu inaccessible dans /state', async () => {
  const started = Promise.withResolvers()
  const reply = Promise.withResolvers()
  await gitlabProbe(() => { started.resolve(); return reply.promise })
  const id = 'gitlab:acme/gl#session-probe'
  const entry = watcher(id, 'acme/gl', 'gitlab', {
    kind: 'repository', repositoryRule: { families: ['issues'] },
    repositoryJournal: { state: { provider: 'gitlab' }, decisions: [
      { id: 'secret-1', family: 'issues', type: 'issue', title: 'TITRE_AVANT_RETRAIT' },
    ] },
  })
  mod.__test.writeState({ watchers: { [id]: entry } })
  const pending = getState()
  await started.promise
  const next = mod.__test.readState()
  next.watchers[id].repositoryJournal.state.refusals = { issue: { list: 403 } }
  mod.__test.writeState({}, { ackWatcher: { id, settle: () => next.watchers[id] } })
  assert.equal(mod.__test.readState().watchers[id].repositoryJournal.state.refusals.issue.list, 403)
  reply.resolve(Response.json({ username: 'testuser' }))
  const delayed = await pending
  assert.doesNotMatch(JSON.stringify(delayed), /TITRE_AVANT_RETRAIT/)
  assert.deepEqual(delayed.watchers[0].repositoryStatus.decisions, [])
  assert.equal(delayed.gitlab.login, 'testuser')
})

test('Aucune sonde de compte ne subsiste si la dernière veille de l’instance a disparu', async () => {
  const started = Promise.withResolvers()
  const reply = Promise.withResolvers()
  await gitlabProbe(() => { started.resolve(); return reply.promise })
  const pending = getState()
  await started.promise
  mod.__test.writeState({ deleted: { 'gitlab:acme/gl#session-probe': new Date().toISOString() } })
  assert.deepEqual(mod.__test.readState().watchers, {})
  reply.resolve(Response.json({ username: 'ancien-compte' }))
  const delayed = await pending
  assert.equal(delayed.gitlab.ok, null)
  assert.deepEqual(delayed.watchers, [])
  assert.doesNotMatch(JSON.stringify(delayed), /ancien-compte/)
})
