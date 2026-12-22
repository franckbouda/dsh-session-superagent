// #52 · Les anciens profils et les navigateurs non francophones reçoivent aussi le panneau en français.
// Le moteur conserve la compatibilité des états existants. La projection publique reste en français.

import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { createModularRuntimeState, ensureTicket } from '../lib/rooms/modular-runtime.js'
import { deskQueue, loadClient, walk } from './fixtures/panel-harness.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('issue-52-locale-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('issue-52-locale-priority.test.mjs')

const { apply, __test } = await import('../lib/index.js?issue-52-locale=' + Date.now())

function mountRoutes(options) {
  const routes = new Map()
  const ctx = {
    tools: { register() {} },
    agents: { currentInitiator: () => ({ id: 's52' }), get: () => null },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  }
  apply(ctx, options)
  return routes
}

async function stateBody(routes) {
  const route = routes.get('/session-superagent/state')
  const res = { statusCode: 0, setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await route.handler({ method: 'GET', url: '/session-superagent/state', headers: {} }, res)
  assert.equal(res.statusCode, 200)
  return res.body
}

// ---------- serveur : état persisté, projection, route /state ----------

test('#52 serveur : le runtime modulaire n’écrit plus de locale « zh » implicite', () => {
  // État vierge : aucune locale en entrée → rien à persister.
  assert.equal(createModularRuntimeState({}).locale, undefined)
  // Locale explicite : conservée et normalisée (pas de régression).
  assert.equal(createModularRuntimeState({ locale: 'fr-FR' }).locale, 'fr')
  assert.equal(createModularRuntimeState({ locale: 'zh' }).locale, 'zh')
})

test('#52 serveur · la langue du panneau est le français par défaut', async () => {
  const body = await stateBody(mountRoutes({}))
  assert.equal(body.locale, 'fr')
  assert.equal(body.modular.locale, 'fr')
})

test('#52 serveur : hydratation par un ticket du moteur — aucune locale implicite persistée', async () => {
  // Le moteur (runtime modulaire) crée le premier ticket de démonstration sur
  // l’état vierge, puis le persiste via le mutateur CAS habituel.
  const ensured = ensureTicket(createModularRuntimeState({}), {
    threadKey: 'github:demo/engine#1', sessionId: 's-demo', workdir: '/work/demo',
  })
  assert.equal(ensured.ticket.id, 'ticket:github:demo/engine#1')
  const committed = __test.commitModularState(0, (disk) => ({ ...disk, ...ensured.state }))
  assert.ok(!committed.writeError, 'commit inattendu en échec : ' + (committed.writeError && committed.writeError.message))
  assert.equal(__test.readState().locale, undefined, 'l’état persisté ne doit pas contenir de locale implicite')
  const body = await stateBody(mountRoutes({}))
  assert.equal(body.modular.records.total, 1)
  assert.equal(body.modular.locale, 'fr', 'la projection garde sa langue après hydratation')
})

test('#52 serveur : la config « fr » explicite prime sur une locale stockée héritée', async () => {
  // État legacy pollué par l’ancien moteur (« zh » implicite déjà persisté).
  // Le CAS enchaîne sur le commit précédent (version 0 → 1 → 2).
  const committed = __test.commitModularState(1, (disk) => ({ ...disk, locale: 'zh' }))
  assert.ok(!committed.writeError, 'commit inattendu en échec : ' + (committed.writeError && committed.writeError.message))
  assert.equal(__test.readState().locale, 'zh', 'l’état legacy doit bien porter la locale implicite')
  const body = await stateBody(mountRoutes({ locale: 'fr' }))
  assert.equal(body.locale, 'fr')
  assert.equal(body.modular.locale, 'fr', 'la config explicite doit primer sur la locale stockée')
})

test('#52 serveur · une configuration héritée ne change pas la langue du panneau', async () => {
  const body = await stateBody(mountRoutes({ locale: 'zh' }))
  assert.equal(body.locale, 'fr')
  assert.equal(body.modular.locale, 'fr')
})

// ---------- client : lecture par le composant (onglet, filtres, navigation) ----------

const AT = '2026-12-10T00:00:00.000Z'

function ticketRow(id, status) {
  return {
    id,
    threadKey: 'github:demo/engine#1',
    status,
    ownerSessionId: status === 'assigned' ? 'session-a' : null,
    workdir: status === 'assigned' ? '/work/demo' : null,
    assignmentId: status === 'assigned' ? 'assignment-1' : null,
    resumeCount: 0,
    createdAt: AT,
    updatedAt: AT,
    endedAt: null,
    endReason: null,
    history: [],
    historyCount: 0,
  }
}

function countsOf(rows) {
  const counts = { open: 0, assigned: 0, waiting: 0, ended: 0 }
  for (const row of rows) if (counts[row.status] !== undefined) counts[row.status] += 1
  return counts
}

/**
 * Forme de projection proche de ce que buildModularProjection sert sur /state.
 * `locale` n’apparaît que quand le serveur affirme une locale explicite ;
 * son absence = « aucune affirmation » = le composant décide.
 */
function modularProjection({ locale, records = [] } = {}) {
  const counts = countsOf(records)
  return {
    ...(locale === undefined ? {} : { locale }),
    staleTickets: [],
    records: {
      records,
      total: records.length,
      counts,
      outbox: {
        records: [],
        total: 0,
        counts: { pending: 0, sending: 0, sent: 0, failed: 0, gone: 0 },
      },
    },
    execution: {
      current: null,
      assignment: null,
      total: records.length,
      activeCount: 0,
      counts,
      running: 0,
      queued: 0,
      maxWorkers: 2,
      paused: false,
    },
    deployment: {
      status: 'ready',
      stateDir: '/state',
      problem: null,
      health: [],
      counts: { total: 0, ready: 0, error: 0, starting: 0, paused: 0, unknown: 0 },
    },
    draft: null,
    actions: true,
  }
}

function renderMain(client, body) {
  const desk = client.registrations.find((registration) => registration.opts.name === 'main'
    && registration.opts.key === 'session-superagent')
  const snap = {
    loading: false,
    error: null,
    body: { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], ...body },
  }
  return walk(client.render(desk, deskQueue(snap, null, {}, 'modular'), { sessionId: 'session-a' }))
}

const flatText = (nodes) => nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' | ')

function nodeText(node) {
  return walk(node).filter((child) => child.type === '#text').map((child) => child.text).join('')
}

const tabLabels = (nodes) => nodes
  .filter((node) => node.type === 'button' && node.props.role === 'tab')
  .map(nodeText)

test('#52 client : navigateur fr + config sans locale + état vierge → onglet « Salles »', () => {
  const client = loadClient({ navigator: { language: 'fr' } })
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({}) })
  assert.deepEqual(tabLabels(nodes), ['Vue d’ensemble', 'Décisions', 'Déclencheurs', 'Réglages', 'Salles'])
  const text = flatText(nodes)
  assert.ok(text.includes('Exécution en cours'), 'vue modulaire en français attendue')
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})

test('#52 client : navigateur fr + ticket hydraté + config sans locale → toujours « Salles »', () => {
  const client = loadClient({ navigator: { language: 'fr' } })
  const rows = [ticketRow('ticket:github:demo/engine#1', 'assigned')]
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({ records: rows }) })
  assert.equal(tabLabels(nodes)[4], 'Salles', 'le ticket hydraté ne doit pas faire basculer l’onglet en chinois')
  const text = flatText(nodes)
  // Issue 147 : le texte de la ligne n'est plus l'identifiant technique — pour un ticket
  // sans titre, le repère lisible est dépôt#numéro (l'identifiant interne reste dans
  // l'attribut title pour le diagnostic).
  for (const expected of ['Liste des tickets', 'Exécution en cours', 'Déploiement et état des services', 'demo/engine#1']) {
    assert.ok(text.includes(expected), 'modular view missing: ' + expected)
  }
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})

test('#52 client : config « fr » explicite → français partout, même navigateur zh', () => {
  const client = loadClient({ navigator: { language: 'zh-CN' } })
  const rows = [ticketRow('ticket:github:demo/engine#1', 'assigned')]
  const nodes = renderMain(client, { locale: 'fr', modular: modularProjection({ locale: 'fr', records: rows }) })
  assert.equal(tabLabels(nodes)[0], 'Vue d’ensemble')
  assert.equal(tabLabels(nodes)[4], 'Salles')
  const text = flatText(nodes)
  assert.ok(text.includes('Liste des tickets'))
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})

test('#52 client · le panneau reste en français avec la configuration héritée et un navigateur zh', () => {
  const client = loadClient({ navigator: { language: 'zh-CN' } })
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({}) })
  assert.deepEqual(tabLabels(nodes), ['Vue d’ensemble', 'Décisions', 'Déclencheurs', 'Réglages', 'Salles'])
  const text = flatText(nodes)
  assert.ok(text.includes('Exécution en cours'))
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})

test('#52 client · un navigateur allemand sans préférence reçoit les onglets français', () => {
  const client = loadClient({ navigator: { language: 'de-DE' } })
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({}) })
  assert.equal(tabLabels(nodes)[4], 'Salles')
  const text = flatText(nodes)
  assert.ok(text.includes('Vue d’ensemble'))
})
