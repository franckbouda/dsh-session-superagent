// Issue #30 — instances GitLab auto-hébergées : hôte configurable, identité (hôte, chemin),
// migration des veilles existantes et erreurs explicites.
//
// Hors ligne : tout passe par un faux fetch (même discipline que gitlab.test.mjs).
// Deux instances au MÊME chemin doivent produire deux identités distinctes ; les veilles
// existantes (sans champ host) doivent continuer vers gitlab.com sans action.
import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  GITLAB_API, DEFAULT_GITLAB_HOST, normalizeGitlabHost, gitlabApiBase, isGitlabDefaultHost,
  listGitlabItems, gitlabRepo, request, classifyGitlabFailure,
} from '../lib/gitlab.js'
import { parseRepoSpec, parseGitRemoteUrl, gitlabWatcherLabel, statusView } from '../lib/watch.js'
import { serverCopy } from '../lib/server-copy.js'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const say = serverCopy()
const HOSTS = ['gitlab.dabou.best']

// ---------------------------------------------------------------------------
// 1. Hôte : normalisation, base d'API, identifiant par défaut.
// ---------------------------------------------------------------------------

test('normalizeGitlabHost : autorité normalisée, chemin et schéma retirés, entrées invalides → chaîne vide', () => {
  assert.equal(normalizeGitlabHost('gitlab.dabou.best'), 'gitlab.dabou.best')
  assert.equal(normalizeGitlabHost('  GitLab.Dabou.Best  '), 'gitlab.dabou.best', 'insensible à la casse et aux espaces')
  assert.equal(normalizeGitlabHost('https://gitlab.dabou.best'), 'gitlab.dabou.best')
  assert.equal(normalizeGitlabHost('http://gitlab.dabou.best/ia/dsh/proj'), 'gitlab.dabou.best', 'le chemin ne fait pas partie de l’identité')
  assert.equal(normalizeGitlabHost('gitlab.dabou.best:8443'), 'gitlab.dabou.best:8443', 'le port fait partie de l’identité')
  assert.equal(normalizeGitlabHost(''), '')
  assert.equal(normalizeGitlabHost(null), '')
  assert.equal(normalizeGitlabHost(undefined), '')
  assert.equal(normalizeGitlabHost('https://'), '')
  assert.equal(normalizeGitlabHost('git@gitlab.dabou.best:o/r'), '', 'userinfo refusé')
  assert.equal(normalizeGitlabHost('hôte example'), '', 'espaces internes refusés')
})

test('gitlabApiBase : défaut gitlab.com inchangé, instance personnalisée sous https://<hôte>/api/v4', () => {
  assert.equal(DEFAULT_GITLAB_HOST, 'gitlab.com')
  assert.equal(gitlabApiBase(), GITLAB_API)
  assert.equal(gitlabApiBase(''), GITLAB_API)
  assert.equal(gitlabApiBase('gitlab.com'), GITLAB_API, 'aucune régression : la forge publique garde l’API historique')
  assert.equal(gitlabApiBase('gitlab.dabou.best'), 'https://gitlab.dabou.best/api/v4')
  assert.equal(gitlabApiBase('gitlab.dabou.best:8443'), 'https://gitlab.dabou.best:8443/api/v4')
  assert.equal(isGitlabDefaultHost(''), true)
  assert.equal(isGitlabDefaultHost('gitlab.com'), true)
  assert.equal(isGitlabDefaultHost('gitlab.dabou.best'), false)
})

// ---------------------------------------------------------------------------
// 2. Reconnaissance d’URL : instances personnalisées, sous-groupes, contre-exemples.
// ---------------------------------------------------------------------------

test('parseRepoSpec : URL d’une instance déclarée → provider gitlab + host, sous-groupes préservés', () => {
  const r = parseRepoSpec('https://gitlab.dabou.best/ia/dsh/dsh-session-superagent', say, { gitlabHosts: HOSTS })
  assert.equal(r.ok, true)
  assert.equal(r.provider, 'gitlab')
  assert.equal(r.host, 'gitlab.dabou.best')
  assert.equal(r.repo, 'ia/dsh/dsh-session-superagent', 'les sous-groupes gardent tous les segments')
  assert.equal(r.spec, 'gitlab:gitlab.dabou.best/ia/dsh/dsh-session-superagent', 'l’identité de veille encode l’hôte')
})

test('parseRepoSpec : CONTRE-EXEMPLE — hôte inconnu refusé, même avec des instances déclarées', () => {
  const r = parseRepoSpec('https://gitlab.evil.example/o/r', say, { gitlabHosts: HOSTS })
  assert.equal(r.ok, false, 'un hôte non déclaré ne doit pas devenir une veille GitLab')
  const r2 = parseRepoSpec('https://bitbucket.org/o/r', say, { gitlabHosts: HOSTS })
  assert.equal(r2.ok, false)
  const r3 = parseRepoSpec('https://gitlab.dabou.best/ia/dsh/proj', say)
  assert.equal(r3.ok, false, 'sans configuration, l’instance personnalisée n’est pas reconnaissable')
})

test('parseRepoSpec : gitlab.com et github.com/gitee.com gardent leur comportement (pas deRegression)', () => {
  const com = parseRepoSpec('https://gitlab.com/o/r', say, { gitlabHosts: HOSTS })
  assert.equal(com.ok, true)
  assert.equal(com.provider, 'gitlab')
  assert.equal(com.host, undefined, 'la forge publique n’a pas de host explicite — comportement existant')
  assert.equal(com.repo, 'o/r')
  assert.equal(com.spec, 'gitlab:o/r')
  const gh = parseRepoSpec('https://github.com/o/r', say, { gitlabHosts: HOSTS })
  assert.equal(gh.provider, 'github')
  assert.equal(gh.host, undefined)
  const gt = parseRepoSpec('gitee:o/r', say, { gitlabHosts: HOSTS })
  assert.equal(gt.provider, 'gitee')
  assert.equal(gt.host, undefined)
})

test('parseRepoSpec : préfixe gitlab: inchangé ; hôte déclaré consommé seulement s’il est configuré', () => {
  const plain = parseRepoSpec('gitlab:acme/tools', say, { gitlabHosts: HOSTS })
  assert.equal(plain.ok, true)
  assert.equal(plain.repo, 'acme/tools')
  assert.equal(plain.host, undefined)
  const withHost = parseRepoSpec('gitlab:gitlab.dabou.best/ia/dsh/proj', say, { gitlabHosts: HOSTS })
  assert.equal(withHost.ok, true)
  assert.equal(withHost.host, 'gitlab.dabou.best')
  assert.equal(withHost.repo, 'ia/dsh/proj')
  assert.equal(withHost.spec, 'gitlab:gitlab.dabou.best/ia/dsh/proj')
  // CONTRE-EXEMPLE : sans configuration, les segments restent un chemin gitlab.com (comportement historique).
  const unconfigured = parseRepoSpec('gitlab:gitlab.dabou.best/ia/dsh/proj', say)
  assert.equal(unconfigured.ok, true)
  assert.equal(unconfigured.host, undefined)
  assert.equal(unconfigured.repo, 'gitlab.dabou.best/ia/dsh/proj')
})

test('parseRepoSpec : casse et declared hosts normalisés ; port accepté', () => {
  const r = parseRepoSpec('https://GITLAB.Dabou.Best/o/r', say, { gitlabHosts: ['GitLab.Dabou.Best'] })
  assert.equal(r.ok, true)
  assert.equal(r.host, 'gitlab.dabou.best')
  const port = parseRepoSpec('https://gl.example.com:8443/o/r', say, { gitlabHosts: ['gl.example.com:8443'] })
  assert.equal(port.ok, true)
  assert.equal(port.host, 'gl.example.com:8443')
})

test('parseGitRemoteUrl : remote git d’une instance déclarée → gitlab + host ; sans déclaration → null', () => {
  const https = parseGitRemoteUrl('https://gitlab.dabou.best/ia/dsh/proj.git', { gitlabHosts: HOSTS })
  assert.deepEqual(https, { provider: 'gitlab', host: 'gitlab.dabou.best', repo: 'ia/dsh/proj' })
  const scp = parseGitRemoteUrl('git@gitlab.dabou.best:ia/dsh/proj.git', { gitlabHosts: HOSTS })
  assert.deepEqual(scp, { provider: 'gitlab', host: 'gitlab.dabou.best', repo: 'ia/dsh/proj' })
  // CONTRE-EXEMPLE : sans configuration, on ne devine pas (comportement #39 conservé).
  assert.equal(parseGitRemoteUrl('https://gitlab.dabou.best/ia/dsh/proj.git'), null)
  assert.equal(parseGitRemoteUrl('git@gitlab.dabou.best:ia/dsh/proj.git'), null)
  // La forge publique reste devinée sans configuration.
  assert.deepEqual(parseGitRemoteUrl('https://gitlab.com/o/r.git'), { provider: 'gitlab', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('https://github.com/o/r.git'), { provider: 'github', repo: 'o/r' })
})

test('gitlabWatcherLabel : libellé d’identité stable par (hôte, chemin)', () => {
  assert.equal(gitlabWatcherLabel('acme/tools', ''), 'acme/tools')
  assert.equal(gitlabWatcherLabel('acme/tools', undefined), 'acme/tools')
  assert.equal(gitlabWatcherLabel('acme/tools', 'gitlab.com'), 'acme/tools', 'la forge publique reste le libellé historique')
  assert.equal(gitlabWatcherLabel('acme/tools', 'gitlab.dabou.best'), 'gitlab.dabou.best/acme/tools')
})

// ---------------------------------------------------------------------------
// 3. Deux instances au MÊME chemin : URL, jeton et résultats indépendants.
// ---------------------------------------------------------------------------

const okRes = (data, headers = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(data), headers })
const errRes = (status, body = 'boom') => ({ ok: false, status, text: async () => body })

test('listGitlabItems : même chemin sur deux instances → deux URL et deux jetons distincts', async () => {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return okRes([]) }
  const a = await listGitlabItems({ repo: 'acme/tools', token: 'glpat-aaa', host: '', fetchImpl })
  const b = await listGitlabItems({ repo: 'acme/tools', token: 'glpat-bbb', host: 'gitlab.dabou.best', fetchImpl })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.match(calls[0].url, /^https:\/\/gitlab\.com\/api\/v4\/projects\/acme%2Ftools\/issues\?/)
  assert.match(calls[1].url, /^https:\/\/gitlab\.dabou\.best\/api\/v4\/projects\/acme%2Ftools\/issues\?/)
  assert.equal(calls[0].init.headers['private-token'], 'glpat-aaa')
  assert.equal(calls[1].init.headers['private-token'], 'glpat-bbb', 'le jeton voyage avec son instance')
})

test('listGitlabItems : sous-groupes sur instance personnalisée → chemin URL-encodé complet', async () => {
  let seen = ''
  const fetchImpl = async (url) => { seen = String(url); return okRes([]) }
  await listGitlabItems({ repo: 'ia/dsh/dsh-session-superagent', host: 'gitlab.dabou.best', fetchImpl })
  assert.match(seen, /projects\/ia%2Fdsh%2Fdsh-session-superagent\/issues\?/)
})

test('listGitlabItems : CONTRE-EXEMPLE — sans host, l’URL reste celle de gitlab.com (non-régression)', async () => {
  let seen = ''
  const fetchImpl = async (url) => { seen = String(url); return okRes([]) }
  await listGitlabItems({ repo: 'o/r', fetchImpl })
  assert.match(seen, /^https:\/\/gitlab\.com\/api\/v4\//)
})

// ---------------------------------------------------------------------------
// 4. Erreurs explicites : hôte injoignable, jeton absent/malsé, projet introuvable.
// ---------------------------------------------------------------------------

test('erreurs GitLab : statut 0 → injoignable avec l’hôte ; 401 → jeton ; 404 → projet', async () => {
  const unreachable = await listGitlabItems({ repo: 'acme/tools', host: 'gitlab.dabou.best', fetchImpl: async () => { throw new Error('ECONNREFUSED') } })
  assert.equal(unreachable.ok, false)
  assert.equal(unreachable.status, 0)
  assert.equal(unreachable.code, 'unreachable')
  assert.match(String(unreachable.error), /gitlab\.dabou\.best/, 'le message cite l’hôte concerné')

  const noToken = await listGitlabItems({ repo: 'acme/tools', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(401, '401 Unauthorized') })
  assert.equal(noToken.code, 'auth-missing', 'sans jeton envoyé, le 401 est un jeton absent')
  const badToken = await listGitlabItems({ repo: 'acme/tools', token: 'glpat-x', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(401, '401 Unauthorized') })
  assert.equal(badToken.code, 'auth-rejected', 'avec jeton envoyé, le 401 est un jeton rejeté')
  const forbidden = await gitlabRepo({ repo: 'acme/tools', token: 'glpat-x', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(403, '403 Forbidden') })
  assert.equal(forbidden.code, 'auth-forbidden')
  const missing = await gitlabRepo({ repo: 'ia/dsh/absent', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(404, '404 Project Not Found') })
  assert.equal(missing.code, 'not-found')
  assert.match(String(missing.error), /ia\/dsh\/absent/, 'le message cite le projet')
  assert.match(String(missing.error), /gitlab\.dabou\.best/, 'le message cite l’hôte')
})

test('GitLab · un HTTP 500 reste une erreur de serveur sans reprendre le corps distant', async () => {
  const r = await listGitlabItems({ repo: 'acme/tools', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(500, 'internal boom') })
  assert.equal(r.ok, false)
  assert.equal(r.status, 500)
  assert.equal(r.code, 'http')
  assert.match(r.error, /serveur.*HTTP 500/i)
  assert.doesNotMatch(JSON.stringify(r), /internal boom/)
})

test('erreurs GitLab : messages localisés en français via serverCopy', async () => {
  const fr = serverCopy('fr')
  const r = await listGitlabItems({ repo: 'acme/tools', host: 'gitlab.dabou.best', fetchImpl: async () => { throw new Error('ECONNREFUSED') }, say: fr })
  assert.equal(r.code, 'unreachable')
  assert.match(String(r.error), /injoignable/i, 'le français traduit l’éreur d’hôte injoignable')
  const r2 = await gitlabRepo({ repo: 'acme/tools', host: 'gitlab.dabou.best', fetchImpl: async () => errRes(404, 'nope'), say: fr })
  assert.equal(r2.code, 'not-found')
  assert.match(String(r2.error), /introuvable/i)
})

// ---------------------------------------------------------------------------
// 5. Migration : les veilles existantes (sans champ host) restent sur gitlab.com.
// ---------------------------------------------------------------------------

test('statusView : une veille sans host reste gitlab.com ; une veille avec host le projette', () => {
  const legacy = { id: 'gitlab:acme/tools#s1', repo: 'acme/tools', provider: 'gitlab', sessionId: 's1', enabled: true }
  const custom = { id: 'gitlab:gitlab.dabou.best/acme/tools#s1', repo: 'acme/tools', provider: 'gitlab', host: 'gitlab.dabou.best', sessionId: 's1', enabled: true }
  const view = statusView([legacy, custom])
  assert.equal(view.watchers.length, 2)
  assert.equal(view.watchers[0].repo, 'acme/tools')
  assert.equal('host' in view.watchers[0], false, 'une veille existante ne voit aucun nouveau champ')
  assert.equal(view.watchers[1].host, 'gitlab.dabou.best')
})

// ---------------------------------------------------------------------------
// 6. Câblage plugin : résolveur de jeton par hôte + création d’veille via watch_start.
// ---------------------------------------------------------------------------

function tempState() {
  // Fixture commune (audit-tmp-dirs) : le répertoire est supprimé à la sortie du processus.
  const dir = tempDir('zhuli-issue30-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  assertTempStateDir('gitlab-instance')
  return dir
}

test('gitlabTokenFor : jeton gitlab.com distinct des jetons par hôte (isolation)', async () => {
  const dir = tempState()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'secrets.json'), JSON.stringify({
    gitlabToken: 'glpat-com',
    gitlabHostTokens: { 'gitlab.dabou.best': 'glpat-dabou' },
  }))
  try {
    const mod = await import('../lib/index.js?i30=' + Date.now())
    const tokenFor = mod.__test.gitlabTokenFor
    assert.equal(tokenFor(''), 'glpat-com')
    assert.equal(tokenFor('gitlab.com'), 'glpat-com')
    assert.equal(tokenFor('gitlab.dabou.best'), 'glpat-dabou')
    assert.equal(tokenFor('autre.host'), '', 'CONTRE-EXEMPLE : un hôte sans jeton déclaré ne prend pas celui de gitlab.com')
  } finally {
    delete process.env.DSH_SUPERAGENT_STATE
    delete process.env.DSH_SUPERAGENT_NO_POLL
  }
})

test('watch_start : deux instances au même chemin → deux veilles aux identités distinctes', async () => {
  const dir = tempState()
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => okRes({ id: 1, path_with_namespace: 'acme/tools', visibility: 'private' })
  const tools = []
  try {
    const mod = await import('../lib/index.js?i30b=' + Date.now())
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { get: () => null, currentInitiator: () => ({ id: 'session-30' }) },
      get: () => null, effect: (fn) => fn(), inject: () => {},
    }, { gitlabHosts: HOSTS })
    const start = tools.find((tool) => tool.name === 'watch_start')
    const out1 = JSON.parse(await start.execute({ repo: 'https://gitlab.dabou.best/acme/tools', format: 'json' }))
    const out2 = JSON.parse(await start.execute({ repo: 'https://gitlab.com/acme/tools', format: 'json' }))
    assert.equal(out1.ok, true, JSON.stringify(out1))
    assert.equal(out2.ok, true, JSON.stringify(out2))
    const state = mod.__test.readState()
    const ids = Object.keys(state.watchers)
    assert.ok(ids.includes('gitlab:gitlab.dabou.best/acme/tools#session-30'), 'identité avec hôte : ' + ids.join(', '))
    assert.ok(ids.includes('gitlab:acme/tools#session-30'), 'identité gitlab.com inchangée : ' + ids.join(', '))
    const custom = state.watchers['gitlab:gitlab.dabou.best/acme/tools#session-30']
    assert.equal(custom.host, 'gitlab.dabou.best')
    assert.equal(custom.repo, 'acme/tools', 'le repo reste le chemin pur — l’hôte est un champ séparé')
    assert.equal(custom.provider, 'gitlab')
    const legacyView = state.watchers['gitlab:acme/tools#session-30']
    assert.equal(legacyView.host, undefined, 'la veille gitlab.com ne porte pas de host')
  } finally {
    globalThis.fetch = previousFetch
    delete process.env.DSH_SUPERAGENT_STATE
    delete process.env.DSH_SUPERAGENT_NO_POLL
  }
})

test('watch_stop : arrêt par URL d’instance personnalisée et par préfixe hôte', async () => {
  const dir = tempState()
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => okRes({ id: 1, path_with_namespace: 'acme/tools', visibility: 'private' })
  const tools = []
  try {
    const mod = await import('../lib/index.js?i30c=' + Date.now())
    mod.apply({
      tools: { register: (tool) => tools.push(tool) },
      webServer: { register: () => () => {} },
      agents: { get: () => null, currentInitiator: () => ({ id: 'session-30' }) },
      get: () => null, effect: (fn) => fn(), inject: () => {},
    }, { gitlabHosts: HOSTS })
    const start = tools.find((tool) => tool.name === 'watch_start')
    await start.execute({ repo: 'https://gitlab.dabou.best/acme/tools', format: 'json' })
    const stop = tools.find((tool) => tool.name === 'watch_stop')
    const byUrl = JSON.parse(await stop.execute({ repo: 'https://gitlab.dabou.best/acme/tools', format: 'json' }))
    assert.equal(byUrl.ok, true, JSON.stringify(byUrl))
    assert.equal(byUrl.id, 'gitlab:gitlab.dabou.best/acme/tools#session-30')
    // Recréation puis arrêt par la forme préfixée.
    await start.execute({ repo: 'gitlab:gitlab.dabou.best/acme/tools', format: 'json' })
    const byPrefix = JSON.parse(await stop.execute({ repo: 'gitlab:gitlab.dabou.best/acme/tools', format: 'json' }))
    assert.equal(byPrefix.ok, true, JSON.stringify(byPrefix))
    const state = mod.__test.readState()
    assert.equal(state.watchers['gitlab:gitlab.dabou.best/acme/tools#session-30'].enabled, false)
  } finally {
    globalThis.fetch = previousFetch
    delete process.env.DSH_SUPERAGENT_STATE
    delete process.env.DSH_SUPERAGENT_NO_POLL
  }
})

test('GitLab · les erreurs HTTP interrompent le flux sans lecture et conservent le diagnostic local', async () => {
  const cases = [
    [401, 'auth-missing', /aucun jeton/i],
    [401, 'auth-rejected', /rejeté/i, { token: 'exemple' }],
    [403, 'auth-forbidden', /droits/i],
    [404, 'not-found', /ressource introuvable/i],
    [404, 'not-found', /groupe\/sous-groupe\/demo/, { repo: 'groupe/sous-groupe/demo' }],
    [422, 'http', /requête/i],
    [429, 'ratelimit', /quota/i],
    [503, 'http', /serveur/i],
  ]
  for (const [status, code, advice, options] of cases) {
    let reads = 0
    let cancelled = 0
    const fetchImpl = async () => ({
      ok: false, status, headers: { 'set-cookie': 'PriveTemoin' },
      body: { async cancel() {
        cancelled++
        if (status === 503) throw new Error('PriveTemoinAnnulation')
      } },
      async text() { reads++; return 'PriveTemoinCorps' },
    })
    const failure = await request('/user', { host: 'gitlab.example', ...options, fetchImpl })
    assert.equal(reads, 0)
    assert.equal(cancelled, 1)
    assert.equal(failure.ok, false)
    assert.equal(failure.status, status)
    assert.equal(failure.code, code)
    assert.equal(failure.host, 'gitlab.example')
    assert.match(failure.error, /gitlab\.example/)
    assert.ok(failure.error.includes('HTTP ' + status))
    assert.match(failure.error, advice)
    assert.doesNotMatch(JSON.stringify(failure), /PriveTemoin|undefined|exemple/)
    if (status === 404 && !options?.repo) assert.doesNotMatch(failure.error, /projet/i)
  }
})

test('GitLab · un refus HTTP 403 avec délai ou solde épuisé est un quota, sans fuite d’en-têtes', async () => {
  for (const [status, headers, code, seconds] of [
    [403, { 'Retry-After': '37' }, 'ratelimit', 37],
    [403, { 'RateLimit-Remaining': '0' }, 'ratelimit', 60],
    [403, { 'x-ratelimit-remaining': '0' }, 'ratelimit', 60],
    [403, { 'Retry-After': 'PriveTemoin' }, 'auth-forbidden', undefined],
    [429, { 'Retry-After': '14' }, 'ratelimit', 14],
    [503, { 'retry-after': '5' }, 'http', 5],
    [401, { 'Retry-After': '3' }, 'auth-missing', 3],
  ]) {
    const fetchImpl = async () => ({ ok: false, status, headers: { ...headers, 'set-cookie': 'PriveTemoin' } })
    const reply = await listGitlabItems({ repo: 'g/p', fetchImpl })
    assert.equal(reply.status, status)
    assert.equal(reply.code, code)
    assert.equal(reply.retryAfter, seconds)
    if (code === 'ratelimit') assert.match(reply.error, /quota/i)
    assert.doesNotMatch(JSON.stringify(reply), /PriveTemoin|set-cookie/)
  }
})

test('GitLab · les exceptions du transport et de la lecture ne sont jamais consultées', async () => {
  let leaked = false
  const cause = { get message() { leaked = true; return 'PriveTemoin' } }
  for (const fetchImpl of [
    async () => { throw cause },
    async () => ({ ok: true, status: 200, text: async () => { throw cause } }),
  ]) {
    const reply = await request('/user', { host: 'https://gitlab.example/private', fetchImpl })
    assert.equal(leaked, false)
    assert.equal(reply.status, 0)
    assert.equal(reply.code, 'unreachable')
    assert.equal(reply.host, 'gitlab.example')
    assert.match(reply.error, /injoignable/i)
    assert.doesNotMatch(JSON.stringify(reply), /PriveTemoin|private/)
  }
  const rejected = classifyGitlabFailure({ status: 401, error: 'PriveTemoin', hasToken: true })
  assert.equal(rejected.code, 'auth-rejected')
  assert.doesNotMatch(rejected.message, /PriveTemoin/)
})

test('GitLab · un quota de page suivante conserve les tickets lus sans joindre le corps du refus', async () => {
  const fetchImpl = async url => new URL(url).searchParams.get('page') === '1'
    ? Response.json([{ iid: 42, title: 'Reçu' }], { headers: { 'x-next-page': '2' } })
    : new Response('PriveTemoin', { status: 403, headers: { 'Retry-After': '9' } })
  const batch = await listGitlabItems({ repo: 'g/p', fetchImpl })
  assert.equal(batch.ok, true)
  assert.equal(batch.truncated, true)
  assert.deepEqual(batch.items.map(row => row.number), ['42'])
  assert.equal(batch.failure.code, 'ratelimit')
  assert.equal(batch.failure.status, 403)
  assert.equal(batch.failure.retryAfter, 9)
  assert.doesNotMatch(JSON.stringify(batch), /PriveTemoin/)
})
