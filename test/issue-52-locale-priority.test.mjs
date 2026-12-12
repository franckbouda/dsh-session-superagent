// Issue #52 (régression de locale) — priorité documentée du panneau :
//
//   1. locale explicite de la config plugin (« fr ») ;
//   2. locale hôte/navigateur (navigator.language) ;
//   3. repli « zh ».
//
// Pourquoi le serveur ne peut pas affirmer « zh » : le schéma Config porte
// `locale: Schema.string().default('zh')` et cordis/schemastery remplit ce
// défaut avant apply() — vérifié empiriquement :
// `Config['~standard'].validate({})` renvoie `{ locale: 'zh' }`. « Non défini »
// et « zh explicite » sont donc indissociables sans toucher au contrat de
// configuration (interdit : territory version majeure, AGENTS.md §5). La
// projection ne devient donc « fr » que pour la seule préférence explicite
// non ambiguë ; sinon aucun(locale absent) et le composant retombe sur la
// locale navigateur, puis « zh ».
//
// Côté état : createModularRuntimeState n'écrit plus de « zh » implicite quand
// le moteur crée le premier ticket — sinon la locale stockée écrasait la config
// explicite et la locale navigateur (le « zh » legacy déjà persisté devient
// inerte : la projection ne le lit plus).
//
// Décision signalée (voir PR) : un navigateur français avec `locale: zh`
// explicite en config obtient le panneau en français — « zh » explicite et
// « non défini » étant la même donnée pour le plugin. Les utilisateurs en
// navigateur non français gardent le comportement actuel (zh partout).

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

test('#52 serveur : état vierge — /state n’affirme aucune locale panneau sans config « fr »', async () => {
  const body = await stateBody(mountRoutes({}))
  // Contrat serveur conservé : la locale de service reste « zh » (copies serveur).
  assert.equal(body.locale, 'zh')
  // Mais la projection panneau n’affirme aucune locale : le composant décidera
  // avec la locale navigateur, puis « zh » en repli.
  assert.equal(body.modular.locale, undefined)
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
  assert.equal(body.modular.locale, undefined, 'l’hydratation ne doit pas épingler une locale implicite')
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

test('#52 serveur : la config « zh » explicite est traitée comme absence de préférence panneau', async () => {
  // Décision documentée : le défaut du schéma rend « zh » explicite et « non
  // défini » indissociables. Le serveur garde « zh » pour ses copies mais
  // n’affirme aucune locale panneau ; le navigateur décide, repli « zh ».
  const body = await stateBody(mountRoutes({ locale: 'zh' }))
  assert.equal(body.locale, 'zh')
  assert.equal(body.modular.locale, undefined)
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
  assert.ok(!text.includes('房间'))
  assert.ok(!text.includes('当前执行'))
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
  assert.ok(!text.includes('房间'))
  assert.ok(!text.includes('当前执行'))
  assert.ok(!text.includes('全部'), 'les filtres chinois ne doivent plus apparaître')
})

test('#52 client : config « fr » explicite → français partout, même navigateur zh', () => {
  const client = loadClient({ navigator: { language: 'zh-CN' } })
  const rows = [ticketRow('ticket:github:demo/engine#1', 'assigned')]
  const nodes = renderMain(client, { locale: 'fr', modular: modularProjection({ locale: 'fr', records: rows }) })
  assert.equal(tabLabels(nodes)[0], 'Vue d’ensemble')
  assert.equal(tabLabels(nodes)[4], 'Salles')
  const text = flatText(nodes)
  assert.ok(text.includes('Liste des tickets'))
  assert.ok(!text.includes('房间'))
})

test('#52 client : navigateur zh + config « zh » → chinois partout (pas de régression)', () => {
  const client = loadClient({ navigator: { language: 'zh-CN' } })
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({}) })
  assert.deepEqual(tabLabels(nodes), ['总览', '判定', '触发', '设置', '房间'])
  const text = flatText(nodes)
  assert.ok(text.includes('当前执行'))
  assert.ok(text.includes('全部'))
})

test('#52 client : navigateur non-fr + config non définie → comportement actuel (zh) préservé', () => {
  const client = loadClient({ navigator: { language: 'de-DE' } })
  const nodes = renderMain(client, { locale: 'zh', modular: modularProjection({}) })
  assert.equal(tabLabels(nodes)[4], '房间', 'décision documentée : sans navigateur fr, le repli zh reste')
  const text = flatText(nodes)
  assert.ok(text.includes('总览'))
})
