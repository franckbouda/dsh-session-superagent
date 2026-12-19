import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { previewRepositoryAccess } from '../lib/forge-access.js'
import { repositoryRule } from '../lib/repository-rules.js'

const endpoint = '/session-superagent/watch'
const host = 'git.exemple.fr:8443'
const repo = 'groupe/equipe/depot'
const form = { sessionId: 'session', repo: 'gitlab://' + host + '/' + repo, watchKind: 'repository' }
const check = { ...form, action: 'previewAccess' }
const sentry = 'valeur-confidentielle-du-test'
const auth = { gitlabToken: 'compte-public', gitlabHostTokens: { [host]: sentry } }
const account = { id: 76, username: 'lea', email: sentry }
const project = { id: 12, path_with_namespace: repo, description: sentry,
  permissions: { group_access: { access_level: 30 }, project_access: { access_level: 10 } } }
const possible = { read: 'verified', comment: 'possible', label: 'possible', ci: 'denied' }
const ok = data => ({ status: 200, ok: true, data })
const fields = ({ expectedProjectId, expectedAccountId, expectedTarget }) => ({ expectedProjectId, expectedAccountId, expectedTarget })

test('GitHub vérifie le projet et les deux lectures du compte sans reprendre les en-têtes ou le profil privé', async () => {
  const paths = []
  const request = async path => {
    paths.push(path)
    const data = path === 'user' ? { id: 51, login: 'lea', email: sentry }
      : { id: 36, full_name: 'EQUIPE/Depot', permissions: { triage: true }, description: sentry }
    return { ...ok(data), headers: { authorization: sentry } }
  }
  const result = await previewRepositoryAccess({ provider: 'github', repo: 'equipe/depot', request })
  assert.deepEqual(paths, ['user', 'repos/equipe/depot', 'user'])
  assert.equal(result.status, 200)
  assert.equal(result.body.host, 'github.com')
  assert.equal(result.body.projectId, '36')
  assert.deepEqual(result.body.forgeAccount, { provider: 'github', host: 'github.com', status: 'verified', id: '51', login: 'lea' })
  assert.deepEqual(result.body.forgeRights, possible)
  assert.equal(JSON.stringify(result).includes(sentry), false)
})

test('GitHub distingue un quota d’un refus et vérifie le compte après la lecture du projet', async () => {
  const use = request => previewRepositoryAccess({ provider: 'github', repo: 'equipe/depot', request })
  assert.equal((await use(() => ({ status: 403, headers: { 'X-RateLimit-Remaining': 0 } }))).status, 429)
  assert.equal((await use(() => ({ status: 403 }))).status, 403)
  const replies = [{ id: 51 }, { id: 36, full_name: 'equipe/depot' }, { id: 52 }]
  assert.equal((await use(() => ok(replies.shift()))).body.code, 'account_changed')
  const error = await use(() => { throw new Error(sentry) })
  assert.equal(error.status, 503)
  assert.equal(JSON.stringify(error).includes(sentry), false)
})

async function fixture(t, credentials = auth) {
  const dir = tempDir('superagent-preview-')
  const env = { ...process.env }
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  t.after(() => {
    for (const key of ['DSH_SUPERAGENT_STATE', 'DSH_SUPERAGENT_NO_POLL']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  })
  const write = (value, file = 'watchers.json') => writeFileSync(join(assertTempStateDir(), file),
    typeof value === 'string' ? value : JSON.stringify(value))
  const read = () => JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const snapshot = () => readdirSync(dir).sort().map(file => {
    const path = join(dir, file)
    const stat = statSync(path)
    return [file, stat.mtimeMs, stat.isFile() ? readFileSync(path, 'utf8') : null]
  })
  write(credentials, 'secrets.json')
  const forge = { user: account, project, calls: [], session: 'session' }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const key = url.endsWith('/user') ? 'user' : 'project'
    forge.calls.push({ url, method: init.method, redirect: init.redirect, token: init.headers['private-token'] })
    forge.onCall?.(key)
    const value = forge[key]
    return new Response(JSON.stringify(value), { status: value.status || 200 })
  })
  let handler
  const { apply } = await import('../lib/index.js')
  apply({
    tools: { register() {} },
    webServer: { getOrigin: () => 'http://127.0.0.1:65466', register(route) { if (route.path === endpoint) handler = route.handler } },
    agents: { currentInitiator: () => forge.session ? { id: forge.session } : undefined,
      get: id => id === 'session' ? { id } : undefined },
    get: name => name === 'sessionPersistence' ? { stat: async () => undefined } : null,
    effect: fn => fn(), inject() {}, on: () => () => {},
  }, { gitlabHosts: [host] })
  const call = async (data, suffix = '') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
      method: 'POST', url: endpoint + suffix, headers: {},
    })
    let response
    const res = { setHeader() {}, end(text) { response = JSON.parse(text) } }
    await handler(req, res)
    assert.equal(JSON.stringify(response).includes(sentry), false)
    return { status: res.statusCode, body: response }
  }
  return { forge, call, write, read, snapshot }
}

test('le diagnostic GitLab du panneau lit seulement l’instance autorisée et laisse le profil intact', async t => {
  const { forge, call, snapshot } = await fixture(t)
  const before = snapshot()
  const { status, body } = await call(check)
  assert.equal(status, 200)
  assert.equal(body.repo, repo)
  assert.equal(body.host, host)
  assert.deepEqual(body.forgeAccount, { provider: 'gitlab', host, id: '76', login: 'lea', status: 'verified' })
  assert.deepEqual(body.forgeRights, possible)
  assert.equal(body.expectedProjectId, '12')
  assert.equal(body.expectedAccountId, '76')
  assert.match(body.expectedTarget, /^[a-f0-9]{64}$/)
  assert.ok(body.limits.some(text => text.includes('CI')))
  assert.deepEqual(forge.calls, ['user', 'projects/groupe%2Fequipe%2Fdepot', 'user'].map(path => ({
    url: 'https://' + host + '/api/v4/' + path, method: 'GET', redirect: 'error', token: sentry,
  })))
  assert.deepEqual(snapshot(), before)
})

test('un dépôt anonyme n’hérite pas de la connexion publique et ne peut changer de compte à la création', async t => {
  const { forge, call, snapshot, write } = await fixture(t, { gitlabToken: 'compte-public' })
  const { body } = await call(check)
  assert.equal(body.expectedAccountId, 'anonymous')
  assert.equal(body.forgeAccount.status, 'anonymous')
  assert.deepEqual(body.forgeRights, { read: 'verified', comment: 'denied', label: 'denied', ci: 'denied' })
  assert.equal(forge.calls.length, 1)
  assert.equal(forge.calls[0].token, undefined)
  write(auth, 'secrets.json')
  const before = snapshot()
  assert.equal((await call({ ...form, ...fields(body) })).body.code, 'account_changed')
  assert.deepEqual(snapshot(), before)
})

test('le diagnostic refuse la portée globale, les homonymes ambigus, les secrets et les règles invalides avant le réseau', async t => {
  const { forge, call, snapshot } = await fixture(t)
  const before = snapshot()
  for (const bad of [{ repo: 'https://autre.gitlab.com/' + repo }, { repo: 'https://github.com/groupe/depot/issues' },
    { repo: 'https://' + sentry + '@gitlab.com/groupe/depot' }, { repo: 'gitlab://inconnu.fr/groupe/depot' },
    { repo: 'gitee:groupe/depot' }, { sessionId: '' }, { sessionId: 'worker-interne' }, { watchKind: 'pr' },
    { repositoryRule: { families: [sentry] } }]) assert.equal((await call({ ...check, ...bad })).status, 400)
  assert.equal((await call(check, '?sessionId=autre')).status, 400)
  assert.equal((await call({ ...check, sessionId: 'autre' })).status, 403)
  forge.session = ''
  assert.equal((await call({ ...check, sessionId: 'absente' })).status, 403)
  assert.equal(forge.calls.length, 0)
  assert.deepEqual(snapshot(), before)
})

test('les erreurs de forge restent confidentielles et un projet sans identité exploitable est refusé', async t => {
  const { forge, call, snapshot } = await fixture(t)
  const before = snapshot()
  for (const [status, code] of [[401, 403], [403, 403], [404, 404], [429, 429], [502, 503]]) {
    forge.project = { status, message: sentry }
    assert.equal((await call(check)).status, code)
  }
  for (const invalid of [{ id: 12 }, { ...project, id: 0 }, { ...project, id: Number.MAX_SAFE_INTEGER + 1 }]) {
    forge.project = invalid
    assert.equal((await call(check)).status, 503)
  }
  forge.project = { ...project, path_with_namespace: 'groupe/autre' }
  assert.equal((await call(check)).status, 409)
  forge.project = { ...project, web_url: 'https://gitlab.com/' + repo }
  assert.equal((await call(check)).status, 409)
  forge.project = project
  forge.user = { status: 401, message: sentry }
  assert.equal((await call(check)).status, 403)
  forge.user = { status: 429, message: sentry }
  assert.equal((await call(check)).status, 429)
  forge.user = { ...account, username: sentry }
  assert.equal((await call(check)).body.forgeAccount.login, undefined)
  assert.deepEqual(snapshot(), before)
})

test('une identité inconnue autorise le diagnostic sans garantir une activation', async t => {
  const { forge, call, snapshot } = await fixture(t)
  const before = snapshot()
  forge.user = { status: 502, message: sentry }
  const { body } = await call(check)
  assert.equal(body.forgeAccount.status, 'unknown')
  assert.equal(body.forgeRights.comment, 'unknown')
  assert.equal((await call({ ...form, ...fields(body) })).status, 400)
  assert.equal((await call({ ...form, expectedAccountId: '76' })).status, 400)
  assert.equal((await call({ ...form, expectedProjectId: '12' })).status, 400)
  assert.deepEqual(snapshot(), before)
})

test('la création vérifie de nouveau le projet, le compte et l’instance puis ne conserve que les ancrages', async t => {
  const { forge, call, snapshot, read, write } = await fixture(t)
  const save = { ...form, ...fields((await call(check)).body), enabled: false }
  const before = snapshot()
  assert.equal((await call({ ...save, repo: 'gitlab://gitlab.com/' + repo })).status, 409)
  assert.equal((await call({ ...save, watchKind: 'issue' })).status, 400)
  assert.equal((await call({ ...save, action: 'resume' })).status, 400)
  forge.project = { ...project, id: 13 }
  assert.equal((await call(save)).body.code, 'project_changed')
  forge.project = project
  forge.user = { ...account, id: 77 }
  assert.equal((await call(save)).body.code, 'account_changed')
  assert.deepEqual(snapshot(), before)
  write({}, 'secrets.json')
  assert.equal((await call(save)).body.code, 'account_changed')
  write(auth, 'secrets.json')
  forge.user = { ...account, username: 'lea-renommee' }
  const saved = await call(save)
  assert.equal(saved.status, 200)
  const persisted = read().watchers[saved.body.id]
  assert.equal(persisted.projectId, 12)
  assert.equal(persisted.forgeAccount.id, '76')
  assert.equal(persisted.forgeAccount.login, 'lea-renommee')
  assert.deepEqual(persisted.forgeRights, possible)
  assert.equal(JSON.stringify(persisted).includes(sentry), false)
  for (const key of Object.keys(fields(save))) assert.equal(Object.hasOwn(persisted, key), false)
})

test('l’édition et le diagnostic refusent tout changement d’identité, une autre session ou une veille remplacée', async t => {
  const { forge, call, snapshot, write, read } = await fixture(t)
  const id = 'repo:gitlab:' + host + '/' + repo + '#session'
  const createdAt = '2026-04-04T10:00:00Z'
  const existing = { id, createdAt, provider: 'gitlab', repo, host, kind: 'repository', sessionId: 'session', enabled: false,
    repositoryRule: repositoryRule(), forgeAccount: { provider: 'gitlab', host, status: 'verified', id: '76' },
    repositoryJournal: { state: { projectId: '12' } } }
  const set = value => write({ watchers: { [id]: value } })
  set(existing)
  const preview = { ...check, id, createdAt }
  const result = await call(preview)
  assert.equal(result.status, 200)
  const edit = { ...form, id, createdAt, ...fields(result.body), intervalSec: 90 }
  const before = snapshot()
  for (const request of [preview, edit]) {
    forge.project = { ...project, id: 99 }
    assert.equal((await call(request)).body.code, 'project_changed')
    forge.project = project
    forge.user = { ...account, id: 44 }
    assert.equal((await call(request)).body.code, 'account_changed')
    forge.user = { status: 500 }
    assert.equal((await call(request)).status, 503)
    forge.user = account
  }
  assert.deepEqual(snapshot(), before)
  set({ ...existing, sessionId: 'autre' })
  assert.equal((await call(preview)).status, 403)
  set({ ...existing, createdAt: '2026-04-04T10:01:00Z' })
  assert.equal((await call(edit)).status, 409)
  set(existing)
  const updated = await call(edit)
  assert.equal(updated.status, 200, updated.body.error)
  assert.equal(read().watchers[id].intervalSec, 90)
  forge.onCall = key => { if (key === 'project') set({ ...existing, projectId: 99 }) }
  assert.equal((await call(edit)).status, 409)
  assert.equal(read().watchers[id].projectId, 99)
})

test('une sauvegarde disponible ne déclenche aucune réparation du profil pendant le diagnostic', async t => {
  const { forge, call, snapshot, write } = await fixture(t)
  const file = join(assertTempStateDir(), 'watchers.json')
  if (existsSync(file)) renameSync(file, file + '.initial')
  write({ watchers: {} }, 'watchers.json.bak')
  for (const broken of [undefined, '{', [], { schemaVersion: 999 }, { watchers: null }]) {
    if (broken !== undefined) write(broken)
    const before = snapshot()
    assert.equal((await call(check)).status, 503, 'Cas refusé ' + JSON.stringify(broken))
    assert.deepEqual(snapshot(), before)
  }
  assert.equal(forge.calls.length, 0)
})

test('un fichier de connexion endommagé bloque les deux forges et l’enregistrement sans repli anonyme', async t => {
  const { forge, call, snapshot, write } = await fixture(t)
  const save = { ...form, ...fields((await call(check)).body), enabled: false }
  const before = forge.calls.length
  for (const damaged of ['{"token":"' + sentry, null, [], { token: 5 }, { gitlabToken: {} },
    { gitlabHostTokens: [] }, { gitlabHostTokens: { [host]: false } }, { ghConfigDir: 'relatif' }]) {
    write(damaged, 'secrets.json')
    const baseline = snapshot()
    for (const input of [check, { ...check, repo: 'equipe/depot' }, save]) {
      const { status, body } = await call(input)
      assert.equal(status, 503)
      assert.equal(body.code, 'credentials_unavailable')
    }
    assert.deepEqual(snapshot(), baseline)
  }
  assert.equal(forge.calls.length, before)
  const file = join(assertTempStateDir(), 'secrets.json')
  renameSync(file, file + '.abime')
  assert.equal((await call(check)).body.forgeAccount.status, 'anonymous')
  mkdirSync(file)
  const baseline = snapshot()
  assert.equal((await call(check)).body.code, 'credentials_unavailable')
  assert.deepEqual(snapshot(), baseline)
})

test('une corruption pendant la modification ne remplace ni le compte lié ni les réglages', async t => {
  const { forge, call, read, write } = await fixture(t)
  const saved = await call({ ...form, ...fields((await call(check)).body), enabled: false })
  const { id } = saved.body
  const original = read()
  const edit = { ...form, id, createdAt: original.watchers[id].createdAt, intervalSec: 90 }
  const request = { ...edit, ...fields((await call({ ...edit, action: 'previewAccess' })).body) }
  forge.onCall = key => { if (key === 'project') write('{', 'secrets.json') }
  for (let i = 0; i < 2; i++) {
    const { status, body } = await call(request)
    assert.equal(status, 503)
    assert.equal(body.code, 'credentials_unavailable')
    assert.deepEqual(read(), original)
  }
})
