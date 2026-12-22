// Recette indépendante T40 W9/W10/W11 : uniquement les vraies entrées outil / HTTP, sans modifier l’implémentation de production.
// Tout l’état repose dans un répertoire temporaire ; les requêtes Gitee sont toutes servies par un faux fetch local.
import assert from 'node:assert/strict'
import test from 'node:test'

import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'

const ENV_KEYS = ['DSH_SUPERAGENT_STATE', 'DSH_SUPERAGENT_NO_POLL']
const snapshotEnv = () => Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
const restoreEnv = (snapshot) => {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key]
    else process.env[key] = snapshot[key]
  }
}

// Pointer vers le répertoire temporaire avant l’import, pour exclure toute écriture vers le vrai ~/.dsh pendant le chargement.
const processEnv = snapshotEnv()
const processFetch = globalThis.fetch
process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-entry-parity-import-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const mod = await import('../lib/index.js')
const tools = []
const routes = new Map()
const sessionId = 'session-entry-parity-final'
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { currentInitiator: () => ({ id: sessionId }), get: () => null },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
  inject: () => {},
}
mod.apply(ctx)

const start = tools.find((tool) => tool.name === 'watch_start')
const stop = tools.find((tool) => tool.name === 'watch_stop')
const trace = tools.find((tool) => tool.name === 'watch_trace')
const traceRoute = routes.get('/session-superagent/trace')
assert.ok(start && stop && trace && traceRoute, 'Les outils et la route trace nécessaires à la recette sont tous enregistrés')

test.after(() => {
  globalThis.fetch = processFetch
  restoreEnv(processEnv)
})

function useTempState(prefix, noPoll) {
  const previous = snapshotEnv()
  process.env.DSH_SUPERAGENT_STATE = tempDir(prefix)
  process.env.DSH_SUPERAGENT_NO_POLL = noPoll
  assertTempStateDir(prefix)
  return () => restoreEnv(previous)
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(key, value) { this.headers[key] = value },
    end(chunk) { if (chunk !== undefined) this.chunks.push(String(chunk)) },
    json() { return JSON.parse(this.chunks.join('')) },
  }
}

test('W9 : Gitee — nouvelle veille avec vraie pré-vérification, les warnings JSON et entry.repoAccess atterrissent ensemble', async () => {
  const restore = useTempState('zhuli-entry-parity-gitee-', '0')
  const originalFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const pathname = new URL(url).pathname
    // mapGiteeRepoAccess mappe explicitement has_issues:false en hasIssues:false ;
    // repoStructureNote produit pour autant l’avertissement « Issues désactivées ». permissions utilise la vraie forme imbriquée de Gitee.
    const data = pathname === '/api/v5/repos/acme/demo'
      ? {
          full_name: 'acme/demo',
          has_issues: false,
          private: false,
          fork: false,
          permissions: { admin: false, push: false, pull: true },
        }
      : pathname === '/api/v5/user'
        ? { login: 'offline-acceptance' }
        : []
    return { ok: true, status: 200, text: async () => JSON.stringify(data) }
  }

  try {
    let raw
    try {
      raw = await start.execute({ repo: 'gitee:acme/demo', format: 'json' })
    } finally {
      // NO_POLL=0 installe un timer réel ; l’arrêter toujours, que les assertions réussissent ou non.
      await stop.execute({ repo: 'gitee:acme/demo', format: 'json' })
    }

    const result = JSON.parse(raw)
    assert.equal(result.ok, true)
    assert.equal(result.repo, 'acme/demo')
    assert.ok(Array.isArray(result.warnings) && result.warnings.length > 0, 'Le JSON de premier niveau doit porter les warnings de la pré-vérification')
    assert.ok(result.warnings.some((warning) => warning.includes('Les issues sont désactivées dans acme/demo')), JSON.stringify(result.warnings))
    assert.deepEqual(result.repos[0].warnings, result.warnings, 'Les warnings de chaque dépôt concordent avec le récapitulatif')
    assert.ok(requested.includes('https://gitee.com/api/v5/repos/acme/demo'), 'La pré-vérification doit réellement requêter l’endpoint du dépôt')

    const id = 'gitee:acme/demo#' + sessionId
    const entry = mod.__test.readState().watchers[id]
    assert.ok(entry, 'Le nouveau watcher est bien persisté')
    assert.ok(entry.repoAccess && typeof entry.repoAccess === 'object', 'Le résultat de la pré-vérification est écrit dans entry.repoAccess')
    assert.equal(entry.repoAccess.repo, 'acme/demo')
    assert.equal(entry.repoAccess.hasIssues, false)
    assert.equal(entry.repoAccess.push, false)
    assert.ok(entry.repoAccess.checkedAt, 'L’horodatage de la pré-vérification doit aussi être conservé')
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

test('W10 : isolated=true sans workdir fourni, l’entrée outil retombe sur process.cwd()', async () => {
  const restore = useTempState('zhuli-entry-parity-isolated-', '1')
  try {
    let raw
    try {
      raw = await start.execute({ repo: 'acme/iso', isolated: true })
    } finally {
      await stop.execute({ repo: 'acme/iso' })
    }
    assert.match(String(raw), /^Veille de acme\/iso /)

    const id = 'acme/iso#' + sessionId
    const entry = mod.__test.readState().watchers[id]
    assert.ok(entry, 'Le watcher isolé est bien persisté')
    assert.equal(entry.isolated, true)
    assert.equal(entry.workdir, process.cwd())
  } finally {
    restore()
  }
})

test('W11 : les textes normaux, anormaux/absorbés et sans trace sont identiques mot pour mot entre l’outil et HTTP', async () => {
  const restore = useTempState('zhuli-entry-parity-trace-', '1')
  const repo = 'acme/trace'
  const id = repo + '#' + sessionId
  try {
    mod.__test.writeState({
      watchers: {
        [id]: {
          id,
          repo,
          provider: 'github',
          sessionId,
          enabled: false,
          seen: {
            42: '2026-11-05T08:00:00.000Z',
            43: '2026-11-05T08:01:00.000Z',
          },
          lastReported: {
            42: '2026-11-05T08:02:00.000Z',
            43: '2026-11-05T08:03:00.000Z',
          },
          filteredLog: [
            { number: '42', at: '2026-11-05T08:04:00.000Z', reason: 'auteur hors sélection', title: 'Exemple d’erreur' },
          ],
          absorbedLog: [
            { number: '42', at: '2026-11-05T08:05:00.000Z', title: 'Exemple d’erreur' },
          ],
          history: [
            { numbers: [42], at: '2026-11-05T08:06:00.000Z', ok: false, reason: 'agent busy' },
            { numbers: [43], at: '2026-11-05T08:07:00.000Z', ok: true },
          ],
        },
      },
    })

    const parity = async (number) => {
      const toolText = String(await trace.execute({ repo, number }))
      const query = new URLSearchParams({ repo, number: String(number) })
      const res = makeRes()
      await traceRoute.handler({ method: 'GET', url: '/session-superagent/trace?' + query, headers: {} }, res)
      assert.equal(res.statusCode, 200)
      const body = res.json()
      assert.equal(body.ok, true)
      assert.equal(body.text, toolText, 'Le body.text HTTP doit être identique mot pour mot au texte de l’outil (#' + number + ')')
      return toolText
    }

    const abnormal = await parity(42)
    assert.match(abnormal, /Dernière version observée : 2026-11-05T08:00:00\.000Z/)
    assert.match(abnormal, /Dernier signalement : 2026-11-05T08:02:00\.000Z/)
    assert.match(abnormal, /Filtré \(auteur hors sélection\)/)
    assert.match(abnormal, /Ignoré pendant le délai entre deux réveils le 2026-11-05T08:05:00\.000Z/)
    assert.match(abnormal, /En attente le 2026-11-05T08:06:00\.000Z.*Session occupée/)
    assert.doesNotMatch(abnormal, /agent busy|échec/i)

    const normal = await parity(43)
    assert.match(normal, /Dernier réveil réussi le 2026-11-05T08:07:00\.000Z/)
    assert.doesNotMatch(normal, /Dernière version observée : /, 'La branche normale quiet=true doit aussi passer par le même formatter')

    const noTrace = await parity(999)
    assert.equal(noTrace, 'Aucune trace de #999 dans acme/trace. Vérifiez le numéro ou attendez la prochaine interrogation.')
  } finally {
    restore()
  }
})
