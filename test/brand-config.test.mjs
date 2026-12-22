// issue #11 : chaîne de configuration de la marque et des labels ack par défaut (Config → lib → /state → client).
//
// ces cas ne passent volontairement que par la surface publique : Config / resolveBrandConfig / formatWatchText / mergeWakeTexts /
// statusView / routes / outils / vrai client.js (rendu React factice). Pas de mock des fonctions internes,
// sinon les erreurs du type « la configuration n’est pas branchée » continueraient d’exister sous forme « de tests tous verts ».
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

const STATE_DIR = tempDir('zhuli-brand-config-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('brand-config.test.mjs')

const mod = await import('../lib/index.js?brand-config=' + Date.now())
const {
  Config,
  resolveBrandConfig,
  apply,
  __test,
} = mod
const {
  DEFAULT_ACK_LABEL,
  DEFAULT_BRAND_NAME,
  formatWatchText,
  mergeWakeTexts,
  normalizeBrandName,
  statusView,
} = await import('../lib/watch.js')
const { DEFAULT_ACK_LABEL_GITEE } = await import('../lib/gitee.js')
const { DEFAULT_ACK_LABEL_GITLAB } = await import('../lib/gitlab.js')

const BRAND = 'Rossignol'
const ACK_GITHUB = 'Rossignol:traité'
const ACK_GITEE = 'Rossignol-traite'

const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => { tools.push(tool) } },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { currentInitiator: () => ({ id: 'session-brand' }), get: () => null },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
}
apply(ctx, { brandName: BRAND, defaultAckLabel: ACK_GITHUB, defaultAckLabelGitee: ACK_GITEE })

/** crée un faux req/res juste assez pour /state (même forme que doctor-routes). */
async function getState() {
  const res = {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(key, value) { this.headers[key] = value },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
  }
  await routes.get('/session-superagent/state').handler({ method: 'GET', url: '/session-superagent/state', headers: {} }, res)
  assert.equal(res.statusCode, 200)
  return JSON.parse(res.chunks.join(''))
}

const issue = (number) => ({
  number,
  title: 'Configuration de la marque ' + number,
  state: 'open',
  html_url: 'https://github.com/acme/brand/issues/' + number,
  updated_at: '2026-01-01T00:00:00Z',
  user: { login: 'octocat' },
  labels: [],
})

test('Config : marque par défaut et trois labels ack par défaut, chaque champ personnalisé prend effet individuellement', () => {
  assert.equal(typeof Config, 'function', 'lib/index.js doit exporter la Config schemastery')
  const defaults = Config({})
  assert.equal(defaults.brandName, DEFAULT_BRAND_NAME)
  assert.equal(defaults.defaultAckLabel, DEFAULT_ACK_LABEL)
  assert.equal(defaults.defaultAckLabelGitee, DEFAULT_ACK_LABEL_GITEE)
  assert.equal(defaults.defaultAckLabelGitlab, DEFAULT_ACK_LABEL_GITLAB)

  const custom = Config({ brandName: BRAND })
  assert.equal(custom.brandName, BRAND)
  assert.equal(custom.defaultAckLabel, DEFAULT_ACK_LABEL, 'les champs non renseignés doivent recevoir leur valeur par défaut du schema')
  assert.equal(custom.defaultAckLabelGitee, DEFAULT_ACK_LABEL_GITEE)
  assert.equal(custom.defaultAckLabelGitlab, DEFAULT_ACK_LABEL_GITLAB)
})

test('normalize : trim, repli des valeurs vides, repli par défaut des labels Gitee invalides', () => {
  assert.equal(normalizeBrandName('  ' + BRAND + '  '), BRAND)
  assert.equal(normalizeBrandName(''), DEFAULT_BRAND_NAME)
  assert.equal(normalizeBrandName(null), DEFAULT_BRAND_NAME)
  // l’en-tête est une structure sur une ligne : une marque contenant un saut de ligne ne doit pas découper « [marque]… » en deux lignes
  assert.equal(normalizeBrandName('Oiseau\nde nuit'), 'Oiseau de nuit')

  const resolved = resolveBrandConfig({
    brandName: '  ' + BRAND + '  ',
    defaultAckLabel: '  ',
    defaultAckLabelGitee: 'Rossignol:traité',
  })
  assert.equal(resolved.brandName, BRAND)
  assert.equal(resolved.defaultAckLabels.github, DEFAULT_ACK_LABEL, 'les valeurs vides doivent retomber sur le défaut')
  assert.equal(resolved.defaultAckLabels.gitee, DEFAULT_ACK_LABEL_GITEE, 'les deux-points ASCII sont illégaux sur Gitee, doit retomber sur le défaut')

  const valid = resolveBrandConfig({ defaultAckLabelGitee: ACK_GITEE })
  assert.equal(valid.defaultAckLabels.gitee, ACK_GITEE, 'un label Gitee valide doit être conservé')
})

test('l’en-tête de réveil et l’en-tête fusionné utilisent tous les deux le nom de marque configuré ; le défaut reste « SuperAgent »', () => {
  const header = formatWatchText('acme/brand', [issue(1)], { brandName: BRAND }).split('\n')[0]
  assert.equal(header, '[' + BRAND + '] acme/brand — 1 nouvelle activité.')

  const firstSync = formatWatchText('acme/brand', [issue(1)], { brandName: BRAND, firstSync: true }).split('\n')[0]
  assert.equal(firstSync, '[' + BRAND + '] acme/brand — première synchronisation. 1 élément en attente était déjà présent dans le dépôt.')

  const merged = mergeWakeTexts([
    formatWatchText('acme/brand', [issue(1)], { brandName: BRAND }),
    formatWatchText('acme/other', [issue(2)], { brandName: BRAND }),
  ], { brandName: BRAND })
  assert.equal(merged.split('\n')[0], '[' + BRAND + '] 2 changements regroupés dans cette notification.')

  // sans brandName, le comportement est identique à 0.10.0
  assert.equal(formatWatchText('acme/brand', [issue(1)]).split('\n')[0], '[' + DEFAULT_BRAND_NAME + '] acme/brand — 1 nouvelle activité.')
  assert.equal(mergeWakeTexts(['a', 'b']).split('\n')[0], '[' + DEFAULT_BRAND_NAME + '] 2 changements regroupés dans cette notification.')
})

test('statusView utilise l’ack par défaut configuré (par provider), l’ack explicite n’est pas touché', () => {
  const options = { defaultAckLabels: { github: ACK_GITHUB, gitee: ACK_GITEE } }
  assert.equal(statusView([{ repo: 'a/b', provider: 'github', sessionId: 's' }], options).watchers[0].ackLabel, ACK_GITHUB)
  assert.equal(statusView([{ repo: 'a/b', provider: 'gitee', sessionId: 's' }], options).watchers[0].ackLabel, ACK_GITEE)
  assert.equal(
    statusView([{ repo: 'a/b', provider: 'github', sessionId: 's', ackLabel: 'team:done' }], options).watchers[0].ackLabel,
    'team:done',
  )
  // GitLab : quand la map de configuration n’a pas de clé gitlab, repli sur le défaut du plugin (même critère que GitHub/Gitee)
  assert.equal(statusView([{ repo: 'a/b', provider: 'gitlab', sessionId: 's' }], options).watchers[0].ackLabel, DEFAULT_ACK_LABEL_GITLAB)
  // sans paramètre passé, conserve l’ancien défaut
  assert.equal(statusView([{ repo: 'a/b', provider: 'github', sessionId: 's' }]).watchers[0].ackLabel, DEFAULT_ACK_LABEL)
  assert.equal(statusView([{ repo: 'a/b', provider: 'gitee', sessionId: 's' }]).watchers[0].ackLabel, DEFAULT_ACK_LABEL_GITEE)
})

test('/state renvoie brandName et defaultAckLabels en racine ; l’ack par défaut est dérivé de la marque, l’ack explicite n’est pas écrasé', async () => {
  const state = __test.readState()
  state.watchers = {
    'acme/legacy#session-brand': {
      id: 'acme/legacy#session-brand', repo: 'acme/legacy', provider: 'github',
      sessionId: 'session-brand', intervalSec: 60, enabled: false,
    },
    'gitee:acme/legacy#session-brand': {
      id: 'gitee:acme/legacy#session-brand', repo: 'acme/legacy', provider: 'gitee',
      sessionId: 'session-brand', intervalSec: 60, enabled: false,
    },
    'acme/explicit#session-brand': {
      id: 'acme/explicit#session-brand', repo: 'acme/explicit', provider: 'github',
      sessionId: 'session-brand', intervalSec: 60, enabled: false, ackLabel: 'team:done',
    },
    'gitlab:acme/legacy#session-brand': {
      id: 'gitlab:acme/legacy#session-brand', repo: 'acme/legacy', provider: 'gitlab',
      sessionId: 'session-brand', intervalSec: 60, enabled: false,
    },
  }
  __test.writeState(state)

  const body = await getState()
  assert.equal(body.brandName, BRAND, '/state doit renvoyer le nom de marque')
  assert.deepEqual(body.defaultAckLabels, { github: ACK_GITHUB, gitee: ACK_GITEE, gitlab: DEFAULT_ACK_LABEL_GITLAB })
  const byId = new Map(body.watchers.map((w) => [w.id, w]))
  assert.equal(byId.get('acme/legacy#session-brand').ackLabel, ACK_GITHUB)
  assert.equal(byId.get('gitee:acme/legacy#session-brand').ackLabel, ACK_GITEE)
  assert.equal(byId.get('acme/explicit#session-brand').ackLabel, 'team:done', 'un ack explicite existant ne doit pas être écrasé par le défaut')
  assert.equal(byId.get('gitlab:acme/legacy#session-brand').ackLabel, DEFAULT_ACK_LABEL_GITLAB, 'la veille GitLab dérive l’ack par défaut de la configuration')
})

test('les anciens labels stockés par les veilles Gitee historiques sont toujours migrés, sans avaler le défaut de configuration', () => {
  const state = __test.readState()
  state.watchers['gitee:acme/old#session-brand'] = {
    id: 'gitee:acme/old#session-brand', repo: 'acme/old', provider: 'gitee',
    sessionId: 'session-brand', intervalSec: 60, enabled: false, ackLabel: 'SuperAgent:traité',
  }
  __test.writeState(state)
  const migrated = __test.readState().watchers['gitee:acme/old#session-brand']
  assert.equal(migrated.ackLabel, 'SuperAgent-traite', 'l’ancienne valeur doit être remplacée par une forme que Gitee sait créer')
  // mais les entrées qui n’ont jamais écrit d’ackLabel restent vides, /state les dérive de la configuration
  assert.equal(__test.readState().watchers['gitee:acme/legacy#session-brand'].ackLabel, undefined)
})

test('watch_start crée avec l’ack par défaut de la marque ; l’ackLabel explicite prime, un start répété ne l’efface pas', async () => {
  const start = tools.find((tool) => tool.name === 'watch_start')
  assert.ok(start)
  await start.execute({ repo: 'acme/widget', format: 'json' })
  const created = __test.readState().watchers['acme/widget#session-brand']
  assert.ok(created, 'watch_start doit créer la veille')
  assert.equal(created.ackLabel, ACK_GITHUB)

  await start.execute({ repo: 'acme/widget', ackLabel: 'team:done', format: 'json' })
  assert.equal(__test.readState().watchers['acme/widget#session-brand'].ackLabel, 'team:done')

  await start.execute({ repo: 'acme/widget', format: 'json' })
  assert.equal(__test.readState().watchers['acme/widget#session-brand'].ackLabel, 'team:done', 'un start répété ne doit pas écraser le label explicite avec le défaut')
})

test('watch_ack utilise le label par défaut de la marque pour les veilles historiques sans ackLabel', async () => {
  const state = __test.readState()
  state.watchers['acme/legacy-ack#session-brand'] = {
    id: 'acme/legacy-ack#session-brand', repo: 'acme/legacy-ack', provider: 'github',
    sessionId: 'session-brand', intervalSec: 60, enabled: true,
  }
  __test.writeState(state)
  const ack = tools.find((tool) => tool.name === 'watch_ack')
  const out = JSON.parse(String(await ack.execute({ repo: 'acme/legacy-ack', number: 7, format: 'json' })))
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.equal(out.label, ACK_GITHUB)
})

test('la valeur ack par défaut de watch_doctor provient aussi de la configuration de marque', () => {
  const doctor = tools.find((tool) => tool.name === 'watch_doctor')
  const src = String(doctor.description || '')
  // la valeur par défaut dans la description de l’outil est générée par apply, l’ancienne marque ne doit plus être codée en dur
  assert.ok(!src.includes(DEFAULT_ACK_LABEL) || ACK_GITHUB === DEFAULT_ACK_LABEL)
  const tool = tools.find((t) => t.name === 'watch_ack')
  const labelParam = tool.parameters.properties.label.description
  assert.ok(labelParam.includes(ACK_GITHUB), 'la description du label de watch_ack doit afficher la valeur par défaut configurée : ' + labelParam)
})

test('le chemin de sondage (pollWithItems) filtre avec l’ack par défaut de la marque, pas avec l’ancien défaut', async () => {
  const makeEntry = () => ({
    id: 'acme/poll#session-brand', repo: 'acme/poll', provider: 'github', sessionId: 'session-brand',
    intervalSec: 60, enabled: false, observe: true, seen: {}, lastReported: {}, cursor: null,
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
  })
  const parsed = (item) => ({ status: 200, etag: null, body: JSON.stringify([item]) })
  const branded = { brandName: BRAND, defaultAckLabels: { github: ACK_GITHUB, gitee: ACK_GITEE } }

  // l’ancien label par défaut **n’est pas** un marqueur ack sous la nouvelle marque : cette entrée doit aller dans « réveillerait cette session » au lieu d’être sautée
  const stale = makeEntry()
  await __test.pollWithItems(ctx, stale, 60000, parsed({ ...issue(9), labels: [{ name: DEFAULT_ACK_LABEL }], updated_at: new Date().toISOString() }), branded)
  assert.equal(stale.deferReason, 'observe', 'l’ancien label par défaut ne doit plus être jugé « déjà acké »')
  assert.equal(stale.filterCounts['déjà traité'], undefined)

  // c’est le label par défaut de la marque qui est le marqueur ack
  const acked = makeEntry()
  await __test.pollWithItems(ctx, acked, 60000, parsed({ ...issue(9), labels: [{ name: ACK_GITHUB }], updated_at: new Date().toISOString() }), branded)
  assert.equal(acked.filterCounts['déjà traité'], 1, 'l’ack par défaut de la marque doit être sauté par le sondage')

  // sans configuration de marque, conserve l’ancien défaut
  const legacy = makeEntry()
  await __test.pollWithItems(ctx, legacy, 60000, parsed({ ...issue(9), labels: [{ name: DEFAULT_ACK_LABEL }], updated_at: new Date().toISOString() }))
  assert.equal(legacy.filterCounts['déjà traité'], 1)
})

// ── client.js : les trois replis d’ack lisent maintenant /state.defaultAckLabels ─────────────────

const deskRegistration = (client) => client.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
const orbitRegistration = (client) => client.registrations.find((r) => r.opts.id === 'session-superagent-orbit')
const textOf = (nodes) => nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')

const stateBody = (extra = {}) => ({
  sessionGoal: null,
  sessionTitle: 'Session de marque',
  credentials: { token: 'none', sshKeyPath: 'none' },
  gh: { ok: null, skipped: 'Aucune veille GitHub' },
  defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
  brandName: BRAND,
  defaultAckLabels: { github: ACK_GITHUB, gitee: ACK_GITEE },
  watchers: [],
  ...extra,
})

test('la ligne ack du client lit /state.defaultAckLabels (une pour GitHub, une pour Gitee)', () => {
  const client = loadClient()
  const desk = deskRegistration(client)
  const snap = {
    loading: false, error: null,
    body: stateBody({
      watchers: [
        watcher('acme/gh', { provider: 'github' }),
        watcher('acme/gitee', { provider: 'gitee' }),
      ],
    }),
  }
  const text = textOf(walk(client.render(desk, deskQueue(snap))))
  assert.ok(text.includes('Étiquette de traitement : ' + ACK_GITHUB), 'la ligne GitHub doit lire le défaut du state : ' + text.slice(0, 400))
  assert.ok(text.includes('Étiquette de traitement : ' + ACK_GITEE), 'la ligne Gitee doit lire le défaut du state : ' + text.slice(0, 400))
  assert.ok(!text.includes('Étiquette de traitement : ' + DEFAULT_ACK_LABEL), 'ne doit plus retomber sur l’ancien littéral')
})

test('le client par défaut (ancien serveur sans defaultAckLabels) retombe encore sur l’ancien littéral', () => {
  const client = loadClient()
  const desk = deskRegistration(client)
  const body = stateBody({
    watchers: [
      watcher('acme/gh', { provider: 'github' }),
      watcher('acme/gitee', { provider: 'gitee' }),
    ],
  })
  delete body.defaultAckLabels
  delete body.brandName
  const text = textOf(walk(client.render(desk, deskQueue({ loading: false, error: null, body }))))
  assert.ok(text.includes('Étiquette de traitement : ' + DEFAULT_ACK_LABEL), text.slice(0, 400))
  assert.ok(text.includes('Étiquette de traitement : ' + DEFAULT_ACK_LABEL_GITEE), text.slice(0, 400))
})

test('le brouillon ack en édition en ligne du client lit aussi /state.defaultAckLabels', () => {
  const client = loadClient()
  const desk = deskRegistration(client)
  const snap = {
    loading: false, error: null,
    body: stateBody({ watchers: [watcher('acme/gh', { provider: 'github' })] }),
  }
  const nodes = walk(client.render(desk, deskQueue(snap)))
  const opener = nodes.find((n) => n.type === 'button' && String(n.props.className || '').includes('dt-open'))
  assert.ok(opener, 'chaque ligne doit avoir un titre cliquable')
  opener.props.onClick()
  const drafts = client.stateCalls().map((call) => call.next).filter((next) => next && typeof next === 'object' && 'ackLabel' in next)
  assert.equal(drafts.length, 1, 'déplier l’édition doit écrire un brouillon')
  assert.equal(drafts[0].ackLabel, ACK_GITHUB, 'l’ack du brouillon doit venir de /state, pas d’être codé en dur')
})

test('le titre principal / le titre du dock / l’état vide du client utilisent /state.brandName ; le défaut reste SuperAgent', () => {
  const branded = loadClient()
  const desk = deskRegistration(branded)
  const deskText = textOf(walk(branded.render(desk, deskQueue({ loading: false, error: null, body: stateBody() }))))
  assert.ok(deskText.includes(BRAND), 'le titre de la page principale doit afficher le nom de marque : ' + deskText.slice(0, 300))

  // le brandName du dock est dans le 5e emplacement d’état (ajouté à la fin, les quatre premiers conservent le contrat d’origine)
  const orbit = orbitRegistration(branded)
  const orbitText = textOf(walk(branded.render(orbit, [[], null, true, { x: 720, y: 860 }, BRAND])))
  assert.ok(orbitText.includes(BRAND), 'le titre du dock doit afficher le nom de marque : ' + orbitText.slice(0, 400))
  assert.ok(orbitText.includes('Aucun suivi. Dans l’onglet « ' + BRAND + ' », saisissez le dépôt au format organisation/projet pour ajouter un suivi.'))

  const plain = loadClient()
  const plainText = textOf(walk(plain.render(deskRegistration(plain), deskQueue({ loading: false, error: null, body: { ...stateBody(), brandName: undefined } }))))
  assert.ok(plainText.includes('SuperAgent'), 'la marque par défaut reste SuperAgent')
})
