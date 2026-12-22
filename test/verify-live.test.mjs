import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { liveOptions, verifyLive } from '../scripts/verify-live.mjs'

const script = fileURLToPath(new URL('../scripts/verify-live.mjs', import.meta.url))
const browserScript = execFileSync(process.execPath, [script, '--browser'], { encoding: 'utf8' })
const { expected, routeCount } = liveOptions
const origin = 'http://127.0.0.1:65466'
const prefix = origin + '/session-superagent/'

// Rejoue l'expression autonome dans un contexte dépourvu de process et de modules Node.
function fixture(overrides = {}) {
  const calls = []
  const bodies = {
    state: { serverVersion: expected, runningVersion: expected, installedVersion: expected, locale: 'fr', watchers: [] },
    diagnose: { text: `Routes chargées : ${routeCount} · Échecs : 0 · Chemin : /\ncontenu confidentiel` },
    update: { current: expected }, tickets: { records: {}, execution: {} }, outbox: { outbox: {} }, draft: { draft: null },
    ...overrides,
  }
  const context = {
    URL, AbortSignal,
    location: { origin },
    document: {
      getElementById: (id) => id === 'dsh-zhuli-ported-css' && { sheet: { cssRules: [{}] } },
      get cookie() { throw new Error('Une lecture des cookies est interdite') },
    },
    performance: {
      getEntriesByType: () => [{ name: prefix + 'client-note?key=client-version&value=' + expected }],
    },
    fetch: async (url, options) => {
      const key = url.slice(prefix.length)
      calls.push({ url, options })
      if (options.headers['If-None-Match'] === '"v1"') return new Response(null, { status: 304 })
      const body = bodies[key]
      if (body instanceof Error) throw body
      if (body instanceof Response) return body
      return Response.json(body, { headers: { etag: '"v1"' } })
    },
  }
  return { calls, context, run: () => runInNewContext(browserScript, context) }
}

test('la page Web authentifiée fait six lectures et une revalidation, sans exposer de contenu', async () => {
  const { calls, run } = fixture()
  const result = await run()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(calls.map(({ url }) => url), ['state', 'state', 'diagnose', 'update', 'tickets', 'outbox', 'draft'].map((path) => prefix + path))
  for (const { options } of calls) {
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.method ?? 'GET', 'GET')
    assert.ok(Object.keys(options.headers).every((key) => key === 'If-None-Match'))
  }
  assert.equal(calls[1].options.headers['If-None-Match'], '"v1"')
  assert.doesNotMatch(JSON.stringify(result), /confidentiel/)
})

test('page.evaluate peut recevoir verifyLive sans dépendance de module ni cible externe', async () => {
  const { calls, context } = fixture()
  const run = runInNewContext('(' + verifyLive.toString() + ')', context)
  const result = await run({ ...liveOptions, base: 'https://ailleurs.invalid' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(calls.every(({ url }) => url.startsWith(prefix)))
})

for (const [status, message] of [[401, /Authentification/], [403, /Accès refusé/], [404, /Route absente/], [302, /Redirection refusée/]]) {
  test(`HTTP ${status} sur /state ne donne aucune conclusion de version`, async () => {
    const { run, calls } = fixture({ state: new Response('message privé', { status }) })
    const result = await run()
    assert.equal(result.ok, false)
    assert.equal(calls.length, 1)
    assert.equal(result.rows.length, 1)
    assert.match(result.rows[0].detail, message)
    assert.doesNotMatch(JSON.stringify(result), /privé|Version serveur/)
  })
}

test('une page de connexion HTML ou un serveur absent ont un diagnostic distinct et non sensible', async () => {
  const html = await fixture({ state: new Response('<html>connexion</html>') }).run()
  const offline = await fixture({ state: new Error('information sensible') }).run()
  assert.equal(html.ok, false)
  assert.equal(offline.ok, false)
  assert.match(html.rows[0].detail, /JSON invalide/)
  assert.match(offline.rows[0].detail, /Serveur inaccessible/)
  assert.doesNotMatch(JSON.stringify(offline), /sensible/)
})

test('les écarts de version, de montage, de style, de langue et de routes ne passent pas inaperçus', async () => {
  const { context, run } = fixture({
    state: { serverVersion: expected, installedVersion: '1.0.0-ancienne', locale: 'en', watchers: [null] },
    diagnose: { text: 'routes=14 failed=2' },
    tickets: new Response('interdit', { status: 403 }),
    draft: {},
  })
  context.document.getElementById = () => null
  context.performance.getEntriesByType = () => []
  const result = await run()
  assert.equal(result.ok, false)
  const errors = Array.from(result.rows.filter((row) => !row.ok), (row) => row.name)
  assert.deepEqual(errors, ['Version installée', 'Langue française', 'Suivis', 'Routes déclarées par DSH',
    '/tickets', 'Contenu /draft', 'Styles du panneau', 'Version client annoncée'])
})

test('une réponse sans ETag ne déclenche pas la seconde lecture', async () => {
  const { calls, run } = fixture({ state: Response.json({ serverVersion: expected, installedVersion: expected, watchers: [] }) })
  const result = await run()
  assert.equal(result.ok, false)
  assert.equal(result.rows.some((row) => row.name === 'ETag' && !row.ok), true)
  assert.equal(calls.filter(({ url }) => url.endsWith('/state')).length, 1)
})

test('une réponse 200 à la revalidation échoue sans conclure que le plugin est absent', async () => {
  const { context, run } = fixture()
  const fetch = context.fetch
  context.fetch = (url, options) => fetch(url, { ...options, headers: {} })
  const result = await run()
  assert.equal(result.ok, false)
  assert.match(result.rows.find((row) => !row.ok).detail, /304 attendue/)
})

test('les paramètres de connexion fournis sur la ligne de commande sont refusés sans écho', () => {
  const result = spawnSync(process.execPath, [script, origin + '?invalide=confidentiel'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.doesNotMatch(result.stdout + result.stderr, /confidentiel/)
})
