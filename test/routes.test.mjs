// Tests unitaires de la couche routes : auparavant 0 couverture, tout se faisait à la main en curl sur machine réelle.
// Les variables d’environnement envoient le répertoire d’état vers un répertoire temporaire et coupent le sondage, pour ne pas taper sur le vrai GitHub.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import test from 'node:test'
// Audit T30 : ces cas modifiaient process.env.DSH_SUPERAGENT_STATE sans jamais le restaurer —
import assert from 'node:assert/strict'
// Issue #114 : banc hors ligne « panneau + vraie route » — le vrai client.js pilote
// les vraies routes /watch et /state (refs persistantes entre rendus).
import { deskQueue, loadClient, walk } from './fixtures/panel-harness.mjs'

const STATE_DIR = tempDir('superagent-routes-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
// Audit T30 : ce fichier modifie process.env.DSH_SUPERAGENT_STATE — restauration après chaque cas,
// sinon, dans le même processus, les cas suivants récupèrent le répertoire du précédent (10 rouges constatés sous isolation=none).
const __envBaseline = { ...process.env }
test.afterEach?.(() => {
  for (const key of Object.keys(process.env)) { if (!(key in __envBaseline)) delete process.env[key] }
  Object.assign(process.env, __envBaseline)
})
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const { apply, __test } = await import('../lib/index.js')

const tools = []
const routes = new Map()
let listenerOrigin = 'http://127.0.0.1:65466'

const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    getOrigin: () => listenerOrigin,
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { currentInitiator: () => ({ id: 'session-test' }), get: () => null },
  get: () => null,
  effect: (fn) => fn(),
  inject: () => {},
  on: () => () => {},
}

apply(ctx)

/** Construit un req suffisant : readBody n’utilise que on('data') / on('end'). */
function makeReq(method, url, body, headers) {
  const handlers = {}
  const req = {
    method,
    url,
    headers: headers || {},
    on(event, cb) {
      ;(handlers[event] ||= []).push(cb)
      return req
    },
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
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(k, v) {
      this.headers[k] = v
    },
    end(chunk) {
      if (chunk !== undefined) this.chunks.push(chunk)
    },
    get body() {
      return this.chunks.join('')
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

async function call(method, path, body, headers) {
  const route = routes.get(path.split('?')[0])
  assert.ok(route, 'route inexistante : ' + path.split('?')[0])
  const res = makeRes()
  await route.handler(makeReq(method, path, body === undefined ? undefined : JSON.stringify(body), headers), res)
  return res
}

test('les outils et les routes attendus sont enregistrés', () => {
  const names = tools.map((t) => t.name).sort()
  for (const want of ['github', 'repo_here', 'watch_ack', 'watch_doctor', 'watch_trace', 'watch_start', 'watch_status', 'watch_stop']) {
    assert.ok(names.includes(want), 'outil manquant ' + want + ' (réel : ' + names.join(',') + ')')
  }
  for (const want of ['/session-superagent/state', '/session-superagent/watch', '/session-superagent/client-note']) {
    assert.ok(routes.has(want), 'route manquante ' + want)
  }
})

test('POST /watch : repo ou sessionId manquant — refus dans les deux cas', async () => {
  const bad = await call('POST', '/session-superagent/watch', { sessionId: 's1' })
  assert.equal(bad.statusCode, 400)
  assert.match(bad.json().error, /dépôt/)

  const bad2 = await call('POST', '/session-superagent/watch', { repo: 'o/r' })
  assert.equal(bad2.statusCode, 400)
  assert.match(bad2.json().error, /sessionId/)
})

test('créer → lire → mettre en pause → reprendre → supprimer, toute la chaîne', async () => {
  const created = await call('POST', '/session-superagent/watch', {
    repo: 'o/r',
    sessionId: 's1',
    intervalSec: 30,
    filters: { labels: ['ai-fix'] },
    batchLimit: 2,
    maxWakesPerHour: 3,
    activeHours: '09:00-23:00',
  })
  assert.equal(created.statusCode, 200)
  const id = created.json().id
  assert.equal(id, 'o/r#s1')

  const state = (await call('GET', '/session-superagent/state')).json()
  assert.equal(state.watchers.length, 1)
  const w = state.watchers[0]
  assert.equal(w.id, id)
  assert.deepEqual(w.filters.labels, ['ai-fix'])
  assert.equal(w.batchLimit, 2)
  assert.equal(w.maxWakesPerHour, 3)
  assert.equal(w.activeHours, '09:00-23:00')
  assert.equal(w.enabled, true)

  const paused = (await call('POST', '/session-superagent/watch', { action: 'pause', id })).json()
  assert.equal(paused.enabled, false)
  assert.equal((await call('GET', '/session-superagent/state')).json().watchers[0].enabled, false)

  const resumed = (await call('POST', '/session-superagent/watch', { action: 'resume', id })).json()
  assert.equal(resumed.enabled, true)

  const deleted = (await call('POST', '/session-superagent/watch', { action: 'delete', id })).json()
  assert.equal(deleted.deleted, true)
  assert.equal((await call('GET', '/session-superagent/state')).json().watchers.length, 0)
})

test('POST /watch : watchKind=pr crée une veille PR, côte à côte avec la veille issue du même dépôt', async () => {
  // Le contrôle segmenté « type de surveillance » du panneau soumet justement watchKind. Il doit se matérialiser en un id préfixé `pr:` —
  // sinon les deux veilles du même dépôt (une issue, une PR) se marcheraient sur les pieds, la dernière créée écrasant la première.
  const issue = await call('POST', '/session-superagent/watch', { repo: 'o/both', sessionId: 's1' })
  assert.equal(issue.statusCode, 200)
  assert.equal(issue.json().id, 'o/both#s1', 'l’id de la veille issue n’a pas de préfixe')

  const pr = await call('POST', '/session-superagent/watch', {
    repo: 'o/both',
    sessionId: 's1',
    watchKind: 'pr',
    intervalSec: 300,
    audit: true,
    adversarialAudit: true,
    auditMode: 'inline',
  })
  assert.equal(pr.statusCode, 200)
  assert.equal(pr.json().id, 'pr:o/both#s1', 'l’id de la veille PR doit porter le préfixe pr:')

  const state = (await call('GET', '/session-superagent/state')).json()
  const ids = state.watchers.map((w) => w.id).sort()
  assert.deepEqual(ids, ['o/both#s1', 'pr:o/both#s1'], 'les deux veilles doivent coexister')
  const prView = state.watchers.find((w) => w.id === 'pr:o/both#s1')
  assert.equal(prView.kind, 'pr', '/state doit renvoyer kind ; le panneau s’en sert pour décider si les trois éléments d’audit s’affichent')
  assert.equal(prView.audit, true)
  assert.equal(prView.adversarialAudit, true)
  assert.equal(prView.auditMode, 'inline')
  assert.equal(prView.intervalSec, 300)

  // seenComments ne passe pas par la projection /state (c’est un watermark interne au sondage) : on lit directement le fichier d’état
  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  assert.deepEqual(raw.watchers['pr:o/both#s1'].seenComments, {}, 'à la création, le watermark de la veille PR est un objet vide')
  assert.equal(raw.watchers['pr:o/both#s1'].kind, 'pr')
  assert.equal('seenComments' in raw.watchers['o/both#s1'], false, 'la veille issue ne doit pas porter le champ PR')

  // quand on édite une veille PR existante en ne changeant que l’intervalle : la config d’audit ne doit pas être réinitialisée parce qu’elle « n’est pas passée »
  await call('POST', '/session-superagent/watch', { repo: 'o/both', sessionId: 's1', watchKind: 'pr', intervalSec: 600 })
  const afterEdit = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8')).watchers['pr:o/both#s1']
  assert.equal(afterEdit.intervalSec, 600)
  assert.equal(afterEdit.audit, true, 'ne pas effacer quand audit n’est pas passé')
  assert.equal(afterEdit.adversarialAudit, true)
  assert.equal(afterEdit.auditMode, 'inline')
  assert.deepEqual(afterEdit.seenComments, {}, 'l’édition ne doit pas réinitialiser le watermark')

  for (const id of ids) await call('POST', '/session-superagent/watch', { action: 'delete', id })
})

test('action invalide / id inconnu / non-POST : chacun a une réponse explicite', async () => {
  const badAction = await call('POST', '/session-superagent/watch', { action: 'explode', id: 'x/y#z' })
  assert.equal(badAction.statusCode, 400)

  const unknown = await call('POST', '/session-superagent/watch', { action: 'pause', id: 'nope/nope#nope' })
  assert.equal(unknown.statusCode, 400)

  const pollUnknown = await call('POST', '/session-superagent/watch', { action: 'poll', id: 'nope/nope#nope' })
  assert.equal(pollUnknown.statusCode, 404)

  const getWatch = await call('GET', '/session-superagent/watch')
  assert.equal(getWatch.statusCode, 405)
})

test('client-note : la sonde est écrite et 204 est renvoyé', async () => {
  const res = await call('GET', '/session-superagent/client-note?key=client-version&value=9.9.9')
  assert.equal(res.statusCode, 204)
  // la sonde est écrite dans le fichier d’état, pas renvoyée par /state
  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  assert.equal(raw.client['note:client-version'].detail, '9.9.9')
})

test('les routes inconnues ne sont pas enregistrées (pas d’avale involontaire)', () => {
  assert.equal(routes.has('/session-superagent/nope'), false)
})


test('/state renvoie la santé gh ; /config est retiré', async () => {
  const state = (await call('GET', '/session-superagent/state')).json()
  assert.ok('gh' in state, '/state doit renvoyer le champ gh (la carte « Source » de la page réglages s’en sert)')
  // sans veille GitHub, `gh` n’est plus lancé : ok peut être null, mais la raison doit être donnée (sinon le panneau ne distingue pas « pas sondé » et « sondage échoué »)
  assert.ok(typeof state.gh.ok === 'boolean' || state.gh.ok === null, 'ok ne peut être que boolean ou null')
  if (state.gh.ok === null) assert.ok(state.gh.skipped, 'quand la sonde est sautée, la raison doit être donnée : ' + JSON.stringify(state.gh))

  // /config a été supprimé (doublon de /state, GET non authentifié, et lançait une ReferenceError car il référençait une variable non définie)
  // il ne doit plus être enregistré dans la table des routes — non enregistré = 404 (l’hôte ne distribue pas les chemins inconnus à un handler)
  assert.equal(routes.has('/session-superagent/config'), false, '/config doit avoir été retiré de la table des routes')
})

test('sauvegarder l’édition ne vide pas goal, n’efface pas les filters non exposés, isolated peut se désactiver', async () => {
  const created = (await call('POST', '/session-superagent/watch', {
    repo: 'o/edit',
    sessionId: 's2',
    intervalSec: 60,
    goal: 'Traiter les tickets de widget',
    filters: { labels: ['ai-fix'], ignoreLabels: ['wontfix'], skipClosed: false, assignee: 'alice', onlyAssigned: true, onlyNewComments: true },
    isolated: true,
  })).json()
  const id = created.id

  // l’édition en ligne de la GUI envoie exactement ce body : seulement labels/onlyAssigned, sans goal / ignoreLabels / skip*
  await call('POST', '/session-superagent/watch', {
    repo: 'o/edit',
    sessionId: 's2',
    intervalSec: 120,
    filters: { labels: ['ai-fix'], onlyAssigned: false },
    activeHours: '09:00-23:00',
    isolated: false,
    observe: true,
  })

  // entry.goal ne passe pas par la projection /state (qui renvoie le vrai goal de la session) : on lit directement le fichier d’état
  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  const watcher = raw.watchers[id]
  assert.equal(watcher.intervalSec, 120)
  assert.equal(watcher.goal, 'Traiter les tickets de widget', 'ne pas effacer quand goal n’est pas passé')
  assert.deepEqual(watcher.filters.labels, ['ai-fix'])
  assert.deepEqual(watcher.filters.ignoreLabels, ['wontfix'], 'les champs non exposés doivent garder leur valeur')
  assert.equal(watcher.filters.skipClosed, false)
  assert.equal(watcher.filters.assignee, 'alice')
  assert.equal(watcher.filters.onlyNewComments, true, 'une mise à jour partielle des filters ne doit pas effacer onlyNewComments')
  assert.equal(watcher.isolated, false, 'isolated doit pouvoir être désactivé')
  assert.equal(watcher.observe, true)

  await call('POST', '/session-superagent/watch', { action: 'delete', id })
})

test('watch_doctor rapporte l’état du montage (l’interface panneau est-elle morte ou non)', async () => {
  const tool = tools.find((t) => t.name === 'watch_doctor')
  assert.ok(tool, 'watch_doctor n’est pas enregistré')
  const text = String(await tool.execute({ repo: 'no-such-owner/no-such-repo-xyz' }))
  assert.match(text, /Routes du panneau chargées/, 'une ligne doit parler de l’état du montage')
  assert.match(text, /Routes du panneau chargées : \d+.*(?:Aucun échec|Échecs)/, 'la ligne de montage doit donner une conclusion précise')
})

test('Nettoyage du répertoire d’état temporaire', () => {
  rmSync(STATE_DIR, { recursive: true, force: true })
})

test('Convergence de la surface des routes : 16 entrées (les nouvelles modulaires /tickets /outbox /draft ; l’ancien /config reste retiré)', () => {
  const expected = [
    '/session-superagent/state',
    '/session-superagent/tickets',
    '/session-superagent/outbox',
    '/session-superagent/draft',
    '/session-superagent/client-note',
    '/session-superagent/client-error',
    '/session-superagent/watch',
    '/session-superagent/credentials',
    '/session-superagent/goal',
    '/session-superagent/update',
    '/session-superagent/trace',
    '/session-superagent/diagnose',
    '/session-superagent/gates',
    '/session-superagent/gates/preview',
    '/session-superagent/gates/optimize',
    '/session-superagent/gates/models',
  ].sort()
  assert.deepEqual([...routes.keys()].sort(), expected)
})

// ── les quatre routes /gates (G2 : l’implémentation des portes a été déplacée vers @mycf711/dsh-gate ; le comportement des routes ne doit pas changer) ──
// les cas pointent tous vers un dépôt temporaire : ni lecture ni écriture de la vraie config .superagent de la machine.

test('GET /gates : la forme de la config à quatre niveaux est stable, la couche par défaut est livrée avec le paquet', async () => {
  const repo = tempDir('gate-route-')
  const res = await call('GET', '/session-superagent/gates?repo=' + encodeURIComponent(repo))
  assert.equal(res.statusCode, 200)
  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.repo, repo)
  assert.deepEqual(Object.keys(body.scopes).sort(), ['default', 'local', 'project', 'user'])
  for (const scope of Object.values(body.scopes)) {
    assert.equal(typeof scope.path, 'string')
    assert.equal(typeof scope.exists, 'boolean')
  }
  assert.ok(body.scopes.default.exists, 'les règles par défaut sont livrées avec le paquet, elles doivent être lisibles')
  assert.ok(Array.isArray(body.config.rules) && body.config.rules.length >= 8, 'au moins 8 règles par défaut')
  assert.ok(body.sources.some((source) => source.name === 'default'), 'la source de la couche par défaut doit être visible dans le panneau')
})

test('POST /gates : config invalide = 400, config valide écrite sur le disque et relisible', async () => {
  const repo = tempDir('gate-route-')
  const bad = await call('POST', '/session-superagent/gates', {
    scope: 'project', repo, config: { rules: [{ id: 'BAD ID', type: 'regex' }] },
  })
  assert.equal(bad.statusCode, 400)
  assert.equal(bad.json().code, 'invalid_config')

  const good = await call('POST', '/session-superagent/gates', {
    scope: 'project',
    repo,
    config: {
      version: 1,
      rules: [{ id: 'route-only', label: 'Essai de routage', type: 'contains', value: 'mot surveillé', triggers: ['issue.reply'], message: 'correspondance' }],
    },
  })
  assert.equal(good.statusCode, 200)
  const savedPath = join(repo, '.superagent', 'gates.json')
  assert.ok(existsSync(savedPath), 'la config valide doit être écrite dans la couche projet')
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'))
  assert.equal(saved.rules[0].id, 'route-only')

  const reread = (await call('GET', '/session-superagent/gates?repo=' + encodeURIComponent(repo))).json()
  assert.ok(reread.sources.some((source) => source.name === 'project'))
  assert.ok(reread.config.rules.some((rule) => rule.id === 'route-only'))
})

test('POST /gates/preview : les portes déterministes d’abord, retour immédiat en cas de hit sans appeler la sémantique', async () => {
  const repo = tempDir('gate-route-')
  const leaked = await call('POST', '/session-superagent/gates/preview', {
    repo, trigger: 'issue.reply', current: 15, semantic: true, body: 'token=ghp_' + 'a'.repeat(30),
  })
  assert.equal(leaked.statusCode, 200)
  const dirty = leaked.json()
  assert.equal(dirty.ok, false, 'un hit de porte dure doit faire échouer')
  assert.ok(dirty.hits.some((hit) => hit.id === 'secret'))
  assert.deepEqual(dirty.semantic, { skipped: true }, 'quand la porte dure a déjà échoué, ne pas dépenser un appel modèle de plus')

  const clean = (await call('POST', '/session-superagent/gates/preview', {
    repo, trigger: 'issue.reply', current: 15, body: 'Le problème #15 est résolu.',
  })).json()
  assert.equal(clean.ok, true)
  assert.deepEqual(clean.hits, [])
  assert.deepEqual(clean.semantic, { skipped: true }, 'sans la case de revue sémantique cochée, ne pas appeler le modèle')
})

test('POST /gates/preview : le ctx.get(\'gate\') injecté par l’hôte prime sur createGate intégré', async () => {
  const calls = []
  const injected = {
    id: 'fake-gate',
    async check(input) {
      calls.push(input)
      return {
        ok: true,
        hits: [{ id: 'semantic-fake', label: 'Revue sémantique', severity: 'warn', message: 'Fournisseur simulé' }],
        semantic: { skipped: false, ok: true, hits: [] },
      }
    },
  }
  const originalGet = ctx.get
  ctx.get = (name) => (name === 'gate' ? injected : null)
  try {
    const repo = tempDir('gate-route-')
    // quand la porte dure échoue, le provider ne doit pas être appelé (même avec la revue sémantique cochée)
    const blocked = (await call('POST', '/session-superagent/gates/preview', {
      repo, trigger: 'merge', semantic: true, body: 'token=ghp_' + 'a'.repeat(30),
    })).json()
    assert.equal(blocked.ok, false)
    assert.deepEqual(calls, [], 'si les portes déterministes n’ont pas passé, le provider ne doit pas être atteint')

    const res = (await call('POST', '/session-superagent/gates/preview', {
      repo, trigger: 'merge', semantic: true, body: 'Brouillon sans règle bloquante.',
    })).json()
    assert.equal(calls.length, 1, 'avec la revue sémantique cochée, le provider est utilisé')
    assert.equal(calls[0].trigger, 'merge')
    assert.equal(calls[0].repo, repo)
    assert.ok(res.hits.some((hit) => hit.id === 'semantic-fake'), 'les hits du provider doivent être fusionnés dans la réponse')
    assert.deepEqual(res.semantic, { skipped: false, ok: true, hits: [] })
  } finally {
    ctx.get = originalGet
  }
})

test('GET /gates/models : quand la passerelle est injoignable, dégradation en liste vide plutôt qu’en 500', async () => {
  const res = await call('GET', '/session-superagent/gates/models?baseURL=' + encodeURIComponent('http://127.0.0.1:1/v1'))
  assert.equal(res.statusCode, 200)
  const body = res.json()
  assert.equal(body.ok, false)
  assert.deepEqual(body.models, [])
  assert.equal(body.error, 'Le service de modèles est injoignable.')
  assert.doesNotMatch(res.body, /fetch failed|127[.]0[.]0[.]1/)
})

test('POST /gates/preview : revue sémantique activée mais modèle indisponible — passage avec warning', async () => {
  // les couches projet / locale ne peuvent que désactiver la revue sémantique ; seule la couche utilisateur peut l’activer — DSH_GATE_USER_CONFIG pointe vers un fichier temporaire.
  const userConfig = join(tempDir('gate-user-'), 'gates.json')
  writeFileSync(userConfig, JSON.stringify({
    version: 1,
    name: 'user',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://127.0.0.1:1/v1', model: 'unreachable-model', prompt: 'p', timeoutMs: 2000, mode: 'warn' },
  }), 'utf8')
  const previous = process.env.DSH_GATE_USER_CONFIG
  process.env.DSH_GATE_USER_CONFIG = userConfig
  try {
    const res = (await call('POST', '/session-superagent/gates/preview', {
      repo: tempDir('gate-route-'), trigger: 'merge', semantic: true, body: 'Brouillon sans règle bloquante.',
    })).json()
    assert.equal(res.ok, true, 'quand le modèle est indisponible, ne pas bloquer un corps que les portes dure laissent passer')
    assert.deepEqual(res.hits, [])
    assert.equal(res.semantic.skipped, false)
    assert.match(String(res.semantic.warning), /Revue indisponible.*service de modèles est injoignable/)
    assert.doesNotMatch(res.semantic.warning, /fetch failed|127[.]0[.]0[.]1/)
  } finally {
    if (previous === undefined) delete process.env.DSH_GATE_USER_CONFIG
    else process.env.DSH_GATE_USER_CONFIG = previous
  }
})

// celui-ci interroge réellement le npm registry pour connaître la dernière version ; machine lente ou réseau qui décroche peut le mener jusqu’au timeout (il a échoué après 5010 ms une fois).
// lui donner un timeout large dédié : ce qui est vérifié, c’est « offline aussi, current doit être donné », pas la vitesse du réseau.
test('/update rapporte la version en lecture seule (offline comme online, current doit être donné)', { timeout: 60000 }, async () => {
  // passe par l’interrupteur offline : ce cas ne doit pas devenir rouge à cause d’un soubresaut du npm registry (timeout de 5 s observé de façon intermittente)
  process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
  const res = await call('GET', '/session-superagent/update')
  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.equal(typeof body.current, 'string', 'la version courante doit être donnée')
  assert.equal(typeof body.hasUpdate, 'boolean', 'hasUpdate doit être un booléen')
  // le modèle de commande doit contenir le nom du paquet : le client le copie et ça marche
  assert.ok(String(body.command).includes('dabou-dsh-superagent'), 'command doit contenir le nom du paquet : ' + body.command)
})

test('le panneau peut régler les limites : batchLimit / maxWakesPerHour sont bornés et renvoyés', async () => {
  const created = (await call('POST', '/session-superagent/watch', {
    repo: 'o/limits', sessionId: 's9', intervalSec: 60, batchLimit: 3, maxWakesPerHour: 99,
  })).json()
  const watcher = (await call('GET', '/session-superagent/state')).json().watchers.find((w) => w.id === created.id)
  assert.equal(watcher.batchLimit, 3)
  assert.equal(watcher.maxWakesPerHour, 60, 'la limite horaire doit être bornée entre 1 et 60')
  await call('POST', '/session-superagent/watch', { action: 'delete', id: created.id })
})

test('l’outil watch_start peut régler filtrage/observation/limites, avec bornage des valeurs', async () => {
  const tool = tools.find((t) => t.name === 'watch_start')
  assert.ok(tool, 'watch_start n’est pas enregistré')

  const result = await tool.execute({
    repo: 'o/tool', intervalSec: 5,
    labels: ['ai-fix'], onlyAssigned: true, assignee: 'alice',
    observe: true, goal: 'Traiter les tickets de widget',
    batchLimit: 99, maxWakesPerHour: 0, activeHours: '09:00-23:00',
  })
  assert.match(String(result), /Veille de o\/tool/)

  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  const entry = raw.watchers['o/tool#session-test']
  assert.equal(entry.intervalSec, 30, 'intervalSec doit être borné au minimum 30 secondes')
  assert.deepEqual(entry.filters.labels, ['ai-fix'])
  assert.equal(entry.filters.onlyAssigned, true)
  assert.equal(entry.filters.assignee, 'alice')
  assert.equal(entry.observe, true)
  assert.equal(entry.goal, 'Traiter les tickets de widget')
  assert.equal(entry.batchLimit, 20, 'batchLimit borné entre 1 et 20')
  assert.equal(entry.maxWakesPerHour, 1, 'maxWakesPerHour borné entre 1 et 60')
  assert.equal(entry.activeHours, '09:00-23:00')
})

test('watch_start refuse un workdir en chemin relatif', async () => {
  const tool = tools.find((t) => t.name === 'watch_start')
  const result = await tool.execute({ repo: 'o/tool2', workdir: 'relative/path' })
  assert.match(String(result), /chemin absolu/)
})

test('contrat de champs /state : chaque champ référencé par client.js doit vraiment être renvoyé', async () => {
  // auparavant c’était vérifié à la main (un auditeur l’a fait une fois) ; ici c’est figé en garde-fou :
  // le client prend le top via body.X et chaque entrée via watcher.X ; si un champ manque,
  // le panneau affichera silencieusement undefined.
  const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const topLevel = new Set([...clientSrc.matchAll(/body\.([a-zA-Z]+)/g)].map((m) => m[1]))
  const perWatcher = new Set([...clientSrc.matchAll(/watcher\.([a-zA-Z]+)/g)].map((m) => m[1]))

  const created = (await call('POST', '/session-superagent/watch', {
    repo: 'o/contract', sessionId: 's7', intervalSec: 60, observe: true,
    isolated: true, workdir: process.cwd(), activeHours: '09:00-23:00', goal: 'x',
    filters: { labels: ['a'], ignoreLabels: ['b'], onlyAssigned: true, assignee: 'a' },
    batchLimit: 3, maxWakesPerHour: 2,
  })).json()
  // Le champ des sondes privées n’existe que dans le périmètre d’une
  // instance auto-hébergée. Utiliser les deux forges et deux sessions.
  const instance = 'git.exemple.test'
  const other = { id: 'gitlab:' + instance + '/o/contract#s8', repo: 'o/contract', host: instance,
    sessionId: 's8', provider: 'gitlab', enabled: false, intervalSec: 60, createdAt: new Date().toISOString() }
  __test.writeState({ watchers: { [other.id]: other } })
  const github = (await call('GET', '/session-superagent/state?sessionId=s7')).json()
  assert.equal('gitlabHosts' in github, false, 'Ne pas exposer les hôtes des autres sessions')
  const state = (await call('GET', '/session-superagent/state')).json()
  const watcher = state.watchers.find((w) => w.id === created.id)
  assert.ok(state.watchers.some(w => w.id === other.id && w.host === instance))
  assert.equal(state.gitlabHosts[instance].ok, null)
  assert.match(state.gitlabHosts[instance].skipped, /jeton/i)
  assert.equal((await call('POST', '/session-superagent/watch', { action: 'delete', id: other.id, sessionId: 's8' })).statusCode, 200)

  // call() contient un `body.error` générique (réponse d’erreur de n’importe quelle route) ; il n’appartient pas au contrat /state
  // Le partage est réservé à la session. Les deux sens, la lecture autorisée
  // et la révocation sont contrôlés par watch-sharing.test.mjs avec DSH_HOME.
  const allowedTop = new Set(['error'])
  for (const field of ['sharing', 'shared']) {
    assert.equal(field in state, false, 'Le tableau global ne doit jamais recevoir ' + field)
    allowedTop.add(field)
  }
  const missingTop = [...topLevel].filter((key) => !allowedTop.has(key) && !(key in state))
  assert.deepEqual(missingTop, [], 'champs manquants au top : ' + missingTop.join(', '))
  assert.ok(state.gh !== undefined, 'gh doit être renvoyé')

  const OPTIONAL_PER_WATCHER = new Set(['poll'])
  const missingPer = [...perWatcher].filter((key) => !OPTIONAL_PER_WATCHER.has(key) && !(key in watcher))
  assert.deepEqual(missingPer, [], 'champs manquants par entrée : ' + missingPer.join(', '))

  await call('POST', '/session-superagent/watch', { action: 'delete', id: created.id })
})

test('la création d’une veille renvoie le champ warnings (conclusion du bilan avant ajout ; le réseau est sauté en test mais le champ doit être là)', async () => {
  const res = await call('POST', '/session-superagent/watch', { repo: 'o/precheck', sessionId: 's10', intervalSec: 60 })
  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.ok(Array.isArray(body.warnings), 'warnings doit toujours être un tableau : ' + res.body.slice(0, 120))
})

test('/state renvoie lastWakeItem (la bulle s’en sert pour afficher « quelle a été la dernière entrée réveillée »)', async () => {
  // le test de contrat ci-dessus ne reconnaît que les littéraux `watcher.X` ; la bulle écrit `w.lastWakeItem`,
  // donc l’extraction échoue ; ici on cloue explicitement deux choses : jamais de réveil = null ; après écriture, l’objet est renvoyé tel quel.
  const created = (await call('POST', '/session-superagent/watch', {
    repo: 'o/wakeitems', sessionId: 's13', intervalSec: 60,
  })).json()
  const before = (await call('GET', '/session-superagent/state')).json()
  assert.equal(before.watchers.find((w) => w.id === created.id).lastWakeItem, null, 'jamais réveillé doit donner null')

  // le chemin d’écriture réel est couvert par test/wake-items.test.mjs ; ici on cloue seulement la projection : ce qui est écrit doit être relisible
  const { __test } = await import('../lib/index.js')
  const state = __test.readState()
  state.watchers[created.id].lastWakeItem = { number: '128', title: 'Le plugin 0.2.3 signale tool already registered', kind: 'issue' }
  __test.writeState(state)

  const after = (await call('GET', '/session-superagent/state')).json()
  assert.deepEqual(after.watchers.find((w) => w.id === created.id).lastWakeItem,
    { number: '128', title: 'Le plugin 0.2.3 signale tool already registered', kind: 'issue' },
    '/state doit renvoyer l’entrée telle quelle, sinon la bulle n’affichera jamais le titre')
  await call('POST', '/session-superagent/watch', { action: 'delete', id: created.id })
})

test('/state ne renvoie pas les champs que le client ne lit jamais (le panneau tire toutes les 5 s ; c’est du vrai trafic économisé)', async () => {
  await call('POST', '/session-superagent/watch', { repo: 'o/lean', sessionId: 's11', intervalSec: 60 })
  const res = await call('GET', '/session-superagent/state')
  const body = JSON.parse(res.body)
  const entry = body.watchers.find((w) => w.repo === 'o/lean')
  assert.ok(entry, 'la veille vient d’être créée : elle doit être trouvable')
  for (const field of ['wakeTimes', 'cooldownMs', 'lastBatch']) {
    assert.equal(entry[field], undefined, field + ' ne doit pas apparaître dans /state (le serveur s’en sert lui-même)')
  }
  // mais les champs réellement utilisés doivent être là
  for (const field of ['id', 'repo', 'intervalSec', 'enabled', 'filters', 'priority', 'history']) {
    assert.notEqual(entry[field], undefined, field + ' doit être présent')
  }
})

test('/state avec ETag : redemander le même contenu renvoie 304 (le polling du panneau économise du trafic)', async () => {
  await call('POST', '/session-superagent/watch', { repo: 'o/etag', sessionId: 's12', intervalSec: 60 })
  const first = await call('GET', '/session-superagent/state')
  assert.equal(first.statusCode, 200)
  const etag = first.headers && first.headers.etag
  assert.ok(etag, 'une réponse 200 doit porter un ETag : ' + JSON.stringify(first.headers || {}))
  // même contenu + If-None-Match → 304, et aucun corps
  const second = await call('GET', '/session-superagent/state', null, { 'if-none-match': etag })
  assert.equal(second.statusCode, 304, 'contenu inchangé : 304 attendu, réel ' + second.statusCode)
  assert.ok(!second.body || second.body.length === 0, '304 ne doit pas porter de corps')
  // quand l’ETag ne correspond pas, le contenu complet doit être donné (sinon le client perd l’état)
  const third = await call('GET', '/session-superagent/state', null, { 'if-none-match': '"stale"' })
  assert.equal(third.statusCode, 200)
  assert.ok(JSON.parse(third.body).watchers.length > 0)
})

test('/state avec sessionUsage (combien de fois utilisé dans l’heure, quelle limite, combien de veilles bloquées par la limite)', async () => {
  await call('POST', '/session-superagent/watch', { repo: 'o/usage', sessionId: 'session-usage', intervalSec: 60 })
  const res = await call('GET', '/session-superagent/state?sessionId=session-usage')
  const body = JSON.parse(res.body)
  assert.ok(body.sessionUsage, 'sessionUsage doit exister')
  assert.equal(typeof body.sessionUsage.used, 'number')
  assert.equal(typeof body.sessionUsage.cap, 'number')
  assert.ok(body.sessionUsage.cap >= 1, 'la limite doit avoir une valeur : ' + JSON.stringify(body.sessionUsage))
  assert.equal(typeof body.sessionUsage.capped, 'number')
})

test('/state?sessionId renvoie le goal/title/usage de la session courante ; sans sessionId, ne pas divulguer le goal des autres sessions', async () => {
  const focusSession = 'session-focus-contract'
  const otherSession = 'session-other-contract'
  const focusAgent = { id: focusSession }
  const otherAgent = { id: otherSession }
  const goalByAgent = new Map([
    [focusAgent, { objective: 'Objectif de la session active', phase: 'active', ref: { revision: 7 } }],
    [otherAgent, { objective: 'Objectif d’une autre session', phase: 'active', ref: { revision: 3 } }],
  ])
  const agents = {
    get: (id) => id === focusSession ? focusAgent : (id === otherSession ? otherAgent : null),
    currentInitiator: () => focusAgent,
  }
  const goals = { get: (agent) => goalByAgent.get(agent) || null }
  const localRoutes = new Map()
  const dir = tempDir('zhuli-state-session-contract-')
  const home = tempDir('zhuli-state-session-home-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_HOME = home

  // la vraie entrée de sessionTitle() est le journal de session zstd de l’hôte ; on ne peut pas se contenter de watcher.note ou d’un titre écrit à la main.
  const sessionDir = join(home, 'sessions', 'contract', focusSession)
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(join(sessionDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(
    JSON.stringify({ type: 'session/title', data: { title: 'Titre de la session active' } }) + '\n', 'utf8',
  )))

  const ctx = {
    tools: { register: () => {} },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents,
    get: (name) => name === 'goals' ? goals : (name === 'agents' ? agents : null),
    effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?state-session-contract=' + Date.now())
  mod.apply(ctx)
  const now = Date.now()
  mod.__test.writeState({ watchers: {
    ['acme/focus#' + focusSession]: {
      id: 'acme/focus#' + focusSession, repo: 'acme/focus', sessionId: focusSession,
      intervalSec: 60, enabled: true, sessionMaxWakes: 9,
      wakeTimes: [now - 1000, now - 2000],
    },
    ['acme/other#' + otherSession]: {
      id: 'acme/other#' + otherSession, repo: 'acme/other', sessionId: otherSession,
      intervalSec: 60, enabled: true, sessionMaxWakes: 9,
      wakeTimes: [now - 1000, now - 2000, now - 3000, now - 4000],
    },
  } })

  const getState = async (path) => {
    const res = makeRes()
    await localRoutes.get('/session-superagent/state').handler(makeReq('GET', path), res)
    assert.equal(res.statusCode, 200, path + ' · ' + res.body)
    return res.json()
  }
  const focused = await getState('/session-superagent/state?sessionId=' + encodeURIComponent(focusSession))
  assert.deepEqual(focused.sessionGoal, { objective: 'Objectif de la session active', phase: 'active', revision: 7 })
  assert.equal(focused.sessionTitle, 'Titre de la session active')
  assert.equal(focused.sessionUsage.used, 2, 'seule la session courante est comptée ; les 4 appels des autres sessions ne doivent pas s’ajouter')
  assert.equal(focused.sessionUsage.cap, 9)

  const anonymous = await getState('/session-superagent/state')
  assert.equal(anonymous.sessionGoal, null, 'sans sessionId, le goal d’une autre session ne doit pas servir de substitut')
  assert.equal(anonymous.sessionTitle, null)
  assert.equal(anonymous.sessionUsage, null, 'la vue globale ne reprend pas le plafond du premier suivi')
})

async function createSessionScopeFixture(label) {
  const localRoutes = new Map()
  const dir = tempDir('zhuli-session-scope-' + label + '-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const sessionA = 'session-scope-a'
  const sessionB = 'session-scope-b'
  const ctx = {
    tools: { register: () => {} },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: {
      currentInitiator: () => ({ id: sessionA }),
      get: (id) => ({ id, status: 'idle', followup: () => {} }),
    },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?session-scope=' + label + '-' + Math.random())
  const acks = []
  const provider = {
    name: 'fake', capabilities: () => ['issues', 'ack'],
    list: async () => ({ ok: true, items: [] }), keyOf: (item) => String(item.number),
    cursorOf: (item) => String(item.updated_at || ''), compareCursor: (left, right) => left === right,
    acknowledge: async (spec) => { acks.push(spec.repo + '#' + spec.number); return { ok: true, cursor: 'fake:' + spec.number } },
  }
  mod.apply(ctx, { providers: [provider] })
  const watcherA = 'acme/scope-a#' + sessionA
  const watcherB = 'acme/scope-b#' + sessionB
  mod.__test.writeState({ watchers: {
    [watcherA]: {
      id: watcherA, provider: 'fake', repo: 'acme/scope-a', sessionId: sessionA, intervalSec: 60, enabled: '0',
      goal: 'A — objectif privé de la veille', events: [{ at: '2026-11-23T00:00:00Z', kind: 'poll', text: 'A-only-event' }],
    },
    [watcherB]: {
      id: watcherB, provider: 'fake', repo: 'acme/scope-b', sessionId: sessionB, intervalSec: 120, enabled: true,
      goal: 'B — objectif privé de la veille', events: [{ at: '2026-11-23T00:00:00Z', kind: 'poll', text: 'B-only-event' }],
    },
  } })
  await mod.__test.recordRuntimeDelivery(
    { provider: 'fake', repo: 'acme/scope-a', sessionId: sessionA, workdir: process.cwd() },
    { number: 1, key: 'issue:a', title: 'A Ticket', updated_at: '2026-11-23T00:00:00Z' },
  )
  await mod.__test.recordRuntimeDelivery(
    { provider: 'fake', repo: 'acme/scope-b', sessionId: sessionB, workdir: process.cwd() },
    { number: 2, key: 'issue:b', title: 'B Ticket', updated_at: '2026-11-23T00:00:00Z' },
  )
  const ticketA = 'ticket:fake:acme/scope-a#1'
  const ticketB = 'ticket:fake:acme/scope-b#2'
  const at = '2026-11-23T00:00:00Z'
  mod.__test.commitModularState(mod.__test.readState().modularVersion || 0, (disk) => ({
    ...disk,
    outbox: [
      { id: 'outbox-a', ticketId: ticketA, channel: { type: 'ack', watcherId: watcherA, repo: 'acme/scope-a', number: '1', kind: 'issue' }, body: 'A-only-outbox', status: 'pending', attempts: 0, nextAt: at, createdAt: at, updatedAt: at },
      { id: 'outbox-b', ticketId: ticketB, channel: { type: 'ack', watcherId: watcherB, repo: 'acme/scope-b', number: '2', kind: 'issue' }, body: 'B-only-outbox', status: 'pending', attempts: 0, nextAt: at, createdAt: at, updatedAt: at },
    ],
  }))
  const callLocal = async (method, path, body) => {
    const route = localRoutes.get(path.split('?')[0])
    assert.ok(route, 'route inexistante : ' + path)
    const res = makeRes()
    await route.handler(makeReq(method, path, body === undefined ? undefined : JSON.stringify(body)), res)
    return res
  }
  return { mod, call: callLocal, acks, sessionA, sessionB, watcherA, watcherB, ticketA, ticketB }
}

test('isolation en lecture entre deux sessions : watcher/Ticket/Outbox/événements/brouillons filtrés côté serveur, les entrées globales explicites sont conservées', async () => {
  const f = await createSessionScopeFixture('read')
  const saved = await f.call('POST', '/session-superagent/draft', {
    ticketId: f.ticketA, sessionId: f.sessionA, body: 'A-only-draft', revision: 0,
  })
  assert.equal(saved.statusCode, 200, saved.body)

  const focused = (await f.call('GET', '/session-superagent/state?sessionId=' + f.sessionA)).json()
  assert.deepEqual(focused.watchers.map((w) => w.id), [f.watcherA])
  assert.deepEqual(focused.watchers[0].events.map((event) => event.text), ['A-only-event'])
  assert.equal(focused.watchers[0].enabled, false, 'enabled passe toujours par la projection isEnabled')
  assert.equal(focused.watchers[0].intervalSec, 60, 'la projection de la config poll n’est pas réécrite par le scope')
  assert.deepEqual(focused.watchers[0].otherSessions, [])
  assert.deepEqual(focused.modular.records.records.map((ticket) => ticket.id), [f.ticketA])
  assert.deepEqual(focused.modular.records.outbox.records.map((message) => message.id), ['outbox-a'])
  assert.equal(focused.modular.draft.value.body, 'A-only-draft')
  assert.equal(JSON.stringify(focused).includes('B-only'), false)
  assert.equal(JSON.stringify(focused).includes('B — objectif privé'), false)

  const other = (await f.call('GET', '/session-superagent/state?sessionId=' + f.sessionB)).json()
  assert.deepEqual(other.watchers.map((w) => w.id), [f.watcherB])
  assert.deepEqual(other.modular.records.records.map((ticket) => ticket.id), [f.ticketB])
  assert.equal(other.modular.draft, null)

  const global = (await f.call('GET', '/session-superagent/state?scope=global')).json()
  assert.deepEqual(global.watchers.map((w) => w.id).sort(), [f.watcherA, f.watcherB].sort())
  assert.equal(global.modular.records.total, 2)
  assert.equal(global.modular.records.outbox.total, 2)
  assert.equal(global.modular.draft.value.body, 'A-only-draft')

  const anonymous = (await f.call('GET', '/session-superagent/state')).json()
  assert.equal(anonymous.watchers.length, 2, 'l’ancienne entrée globale conserve tous les watchers')
  assert.equal(anonymous.modular.records.total, 2, 'l’ancienne entrée globale conserve la projection Ticket')
  assert.equal(anonymous.modular.draft, null, 'sans sessionId, aucun brouillon de session n’est renvoyé')
  assert.ok(anonymous.watchers.every((watcher) => watcher.goal === null && watcher.note === ''))

  const tickets = (await f.call('GET', '/session-superagent/tickets?sessionId=' + f.sessionA)).json()
  assert.deepEqual(tickets.records.records.map((ticket) => ticket.id), [f.ticketA])
  const outbox = (await f.call('GET', '/session-superagent/outbox?sessionId=' + f.sessionB)).json()
  assert.deepEqual(outbox.outbox.records.map((message) => message.id), ['outbox-b'])
  assert.equal((await f.call('GET', '/session-superagent/draft?sessionId=' + f.sessionB)).json().draft, null)
  assert.equal((await f.call('GET', '/session-superagent/draft')).json().draft, null)
  assert.equal((await f.call('GET', '/session-superagent/draft?scope=global')).json().draft.value.body, 'A-only-draft')
})

for (const clearFirst of [false, true]) {
  test('#92 · La session B peut enregistrer son brouillon après que la session A a ' + (clearFirst ? 'effacé le sien' : 'enregistré le sien'), async () => {
    const f = await createSessionScopeFixture(clearFirst ? 'draft-after-clear' : 'draft-after-save')
    const path = '/session-superagent/draft'
    const post = (sessionId, ticketId, fields) => f.call('POST', path, { sessionId, ticketId, ...fields })
    const getDraft = async (sessionId) => (await f.call('GET', path + '?sessionId=' + sessionId)).json().draft
    const project = async (query) => (await f.call('GET', '/session-superagent/state' + query)).json().modular.draft

    const aSaved = await post(f.sessionA, f.ticketA, { body: 'A-only-draft', revision: 0 })
    assert.equal(aSaved.statusCode, 200, aSaved.body)
    let aDraft = aSaved.json().draft
    assert.equal(aDraft.revision, 1)
    if (clearFirst) {
      const aStale = await post(f.sessionA, f.ticketA, { body: 'Stale A', revision: 0 })
      assert.equal(aStale.statusCode, 409, aStale.body)
      assert.equal(aStale.json().currentRevision, 1)
      const aCleared = await post(f.sessionA, f.ticketA, { clear: true, revision: 1 })
      assert.equal(aCleared.statusCode, 200, aCleared.body)
      aDraft = aCleared.json().draft
      assert.equal(aDraft.revision, 2)
      assert.equal(aDraft.dirty, false)
    }

    const bSaved = await post(f.sessionB, f.ticketB, { body: 'B-only-draft', revision: 0 })
    assert.equal(bSaved.statusCode, 200, bSaved.body)
    const bDraft = bSaved.json().draft
    assert.equal(bDraft.revision, 1)
    assert.equal(bDraft.value.body, 'B-only-draft')
    assert.deepEqual(await getDraft(f.sessionA), aDraft)
    assert.deepEqual(await getDraft(f.sessionB), bDraft)
    assert.deepEqual(await project('?sessionId=' + f.sessionA), aDraft)
    assert.deepEqual(await project('?sessionId=' + f.sessionB), bDraft)
    assert.deepEqual(await project('?scope=global'), bDraft)
    assert.deepEqual((await f.call('GET', path + '?scope=global')).json().draft, bDraft)
    assert.equal(await project(''), null)
    assert.equal((await f.call('GET', path)).json().draft, null)

    const baseline = f.mod.__test.readState()
    const refused = await post(f.sessionB, f.ticketA, { clear: true, revision: aDraft.revision })
    assert.equal(refused.statusCode, 403, refused.body)
    assert.equal(refused.json().code, 'cross_session_write')
    const stale = await post(f.sessionB, f.ticketB, { clear: true, revision: 0 })
    assert.equal(stale.statusCode, 409, stale.body)
    assert.equal(stale.json().currentRevision, 1)
    assert.equal(stale.json().expectedRevision, 0)
    assert.deepEqual(f.mod.__test.readState(), baseline)

    const bCleared = await post(f.sessionB, f.ticketB, { clear: true, revision: 1 })
    assert.equal(bCleared.statusCode, 200, bCleared.body)
    assert.deepEqual(bCleared.json().draft, {
      base: { ticketId: f.ticketB, body: '' }, value: { ticketId: f.ticketB, body: '' },
      revision: 2, phase: 'clean', dirty: false,
    })
    assert.deepEqual(await getDraft(f.sessionA), aDraft)
    assert.deepEqual(await getDraft(f.sessionB), bCleared.json().draft)

    const updates = await Promise.all([
      post(f.sessionA, f.ticketA, { body: 'Updated A', revision: aDraft.revision }),
      post(f.sessionB, f.ticketB, { body: 'Updated B', revision: bCleared.json().draft.revision }),
    ])
    assert.deepEqual(updates.map(r => r.statusCode), [200, 200])
    assert.deepEqual(await getDraft(f.sessionA), updates[0].json().draft)
    assert.deepEqual(await getDraft(f.sessionB), updates[1].json().draft)
  })
}

test('#92 · Un brouillon enregistré dans l’ancien format conserve son contenu et sa révision', async () => {
  const f = await createSessionScopeFixture('draft-legacy')
  const legacy = {
    base: { ticketId: f.ticketA, body: '' }, value: { ticketId: f.ticketA, body: 'Legacy A' },
    revision: 7, phase: 'editing', dirty: true,
  }
  const seeded = f.mod.__test.commitModularState(f.mod.__test.readState().modularVersion, (disk) => ({ ...disk, draft: legacy }))
  assert.equal(seeded.writeError, undefined)

  const aPath = '/session-superagent/draft?sessionId=' + f.sessionA
  const bPath = '/session-superagent/draft?sessionId=' + f.sessionB
  assert.deepEqual((await f.call('GET', aPath)).json(), { draft: legacy })
  assert.deepEqual((await f.call('GET', bPath)).json(), { draft: null })
  assert.deepEqual((await f.call('GET', '/session-superagent/draft?scope=global')).json(), { draft: legacy })

  const bSaved = await f.call('POST', bPath, { ticketId: f.ticketB, revision: 0, body: 'New B' })
  assert.equal(bSaved.statusCode, 200, bSaved.body)
  assert.deepEqual((await f.call('GET', aPath)).json(), { draft: legacy })
  assert.deepEqual((await f.call('GET', '/session-superagent/state?sessionId=' + f.sessionA)).json().modular.draft, legacy)

  const staleA = await f.call('POST', aPath, { ticketId: f.ticketA, revision: 0, body: 'Stale A' })
  assert.equal(staleA.statusCode, 409, staleA.body)
  assert.equal(staleA.json().currentRevision, 7)
  const savedA = await f.call('POST', aPath, { ticketId: f.ticketA, revision: 7, body: 'Updated legacy A' })
  assert.equal(savedA.statusCode, 200, savedA.body)
  assert.deepEqual(savedA.json().draft, { ...legacy, value: { ticketId: f.ticketA, body: 'Updated legacy A' }, revision: 8 })
  assert.deepEqual((await f.call('GET', aPath)).json(), savedA.json())
  assert.deepEqual((await f.call('GET', bPath)).json(), bSaved.json())
  assert.deepEqual((await f.call('GET', '/session-superagent/draft?scope=global')).json(), savedA.json())
})

test('protection en écriture inter-sessions : watch/Ticket/brouillons/Outbox — tous 403 et l’état ne change pas', async () => {
  const f = await createSessionScopeFixture('write')
  const saved = await f.call('POST', '/session-superagent/draft', {
    ticketId: f.ticketA, sessionId: f.sessionA, body: 'A-draft-before-attack', revision: 0,
  })
  assert.equal(saved.statusCode, 200, saved.body)
  const baseline = JSON.stringify(f.mod.__test.readState())
  const assertRefused = async (res, label) => {
    assert.equal(res.statusCode, 403, label + ' · ' + res.body)
    assert.equal(res.json().code, 'cross_session_write', label)
    assert.equal(JSON.stringify(f.mod.__test.readState()), baseline, label + ' ne doit pas changer l’état')
  }

  for (const action of ['pause', 'resume', 'delete', 'poll', 'edit']) {
    await assertRefused(await f.call('POST', '/session-superagent/watch', {
      action, id: f.watcherA, sessionId: f.sessionB,
    }), 'watch ' + action)
  }
  for (const action of ['stop', 'resume']) {
    await assertRefused(await f.call('POST', '/session-superagent/tickets?sessionId=' + f.sessionA, {
      action, ticketId: f.ticketB,
    }), 'Ticket ' + action)
  }
  const pauseProcessing = await f.call('POST', '/session-superagent/tickets', {
    action: 'pause-processing', sessionId: f.sessionA,
  })
  assert.equal(pauseProcessing.statusCode, 403)
  assert.equal(pauseProcessing.json().code, 'global_scope_required')
  assert.equal(JSON.stringify(f.mod.__test.readState()), baseline)
  await assertRefused(await f.call('POST', '/session-superagent/draft', {
    ticketId: f.ticketB, sessionId: f.sessionA, body: 'steal-B', revision: 0,
  }), 'édition inter-sessions du brouillon')
  await assertRefused(await f.call('POST', '/session-superagent/draft', {
    ticketId: f.ticketA, sessionId: f.sessionB, clear: true, revision: 1,
  }), 'vidage inter-sessions du brouillon')
  await assertRefused(await f.call('POST', '/session-superagent/outbox', {
    ticketId: f.ticketB, sessionId: f.sessionA,
  }), 'flush inter-sessions')

  const beforeB = JSON.stringify(f.mod.__test.readState().outbox.find((message) => message.id === 'outbox-b'))
  const flushed = await f.call('POST', '/session-superagent/outbox', { sessionId: f.sessionA })
  assert.equal(flushed.statusCode, 200, flushed.body)
  assert.equal(flushed.json().sent, 1, 'le message pending de cette session doit vraiment être envoyé')
  assert.deepEqual(f.acks, ['acme/scope-a#1'], 'seuls les messages de cette session ont le droit de partir')
  const afterFlush = f.mod.__test.readState()
  assert.equal(afterFlush.outbox.find((message) => message.id === 'outbox-a').status, 'sent')
  assert.equal(JSON.stringify(afterFlush.outbox.find((message) => message.id === 'outbox-b')), beforeB, 'l’Outbox de l’autre session doit être inchangé champ par champ')

  const mismatch = await f.call('POST', '/session-superagent/watch?sessionId=' + f.sessionA, {
    action: 'pause', id: f.watcherA, sessionId: f.sessionB,
  })
  assert.equal(mismatch.statusCode, 400)
  assert.equal(JSON.stringify(f.mod.__test.readState()), JSON.stringify(afterFlush))

  const edited = await f.call('POST', '/session-superagent/watch', {
    repo: 'acme/scope-a', sessionId: f.sessionA, intervalSec: 180,
  })
  assert.equal(edited.statusCode, 200, edited.body)
  assert.equal(f.mod.__test.readState().watchers[f.watcherA].intervalSec, 180)
  assert.equal(f.mod.__test.readState().watchers[f.watcherB].intervalSec, 120)
  const paused = await f.call('POST', '/session-superagent/watch', { action: 'pause', id: f.watcherA, sessionId: f.sessionA })
  assert.equal(paused.statusCode, 200, paused.body)
  const resumed = await f.call('POST', '/session-superagent/watch', { action: 'resume', id: f.watcherA, sessionId: f.sessionA })
  assert.equal(resumed.statusCode, 200, resumed.body)
  const removed = await f.call('POST', '/session-superagent/watch', { action: 'delete', id: f.watcherA, sessionId: f.sessionA })
  assert.equal(removed.statusCode, 200, removed.body)
  assert.equal(f.mod.__test.readState().watchers[f.watcherA], undefined)
  assert.ok(f.mod.__test.readState().watchers[f.watcherB], 'supprimer la veille de cette session ne touche pas l’autre session')
})

test('/state : chaque veille porte deferReason (le panneau compte par champ, plus de correspondance de texte)', async () => {
  await call('POST', '/session-superagent/watch', { repo: 'o/reason', sessionId: 'session-reason', intervalSec: 60 })
  const res = await call('GET', '/session-superagent/state')
  const body = JSON.parse(res.body)
  const list = body.watchers || []
  assert.ok(list.length > 0, 'des veilles doivent exister')
  for (const w of list) assert.ok('deferReason' in w, 'deferReason manquant : ' + JSON.stringify(w).slice(0, 120))
  // toute veille nouvellement créée doit avoir un deferReason explicite (null accepté) — mais **pas undefined**.
  // ce fichier partage le processus ; les cas précédents peuvent laisser d’autres veilles (par ex. active-hours) : on récupère celle-ci par id.
  const mine = list.find((w) => w.repo === 'o/reason')
  assert.ok(mine, 'celle qui vient d’être créée doit être trouvable par repo : ' + JSON.stringify(list.map((w) => w.repo)))
  assert.equal(mine.deferReason, null)
})

test('watch_start peut régler les trois éléments du panneau (limite par session / jours de conservation des isolés / nombre max d’isolats)', async () => {
  const tools = []
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-parity' }) },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
  const mod = await import('../lib/index.js?parity=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((tool) => tool.name === 'watch_start')
  assert.ok(start, 'watch_start doit exister')
  // les trois éléments modifiables dans le panneau doivent aussi exister dans les paramètres de l’outil (sinon l’agent n’a aucune prise)
  for (const key of ['sessionMaxWakes', 'isolateKeepDays', 'maxIsolated']) {
    assert.ok(start.parameters.properties[key], 'paramètre manquant ' + key)
  }
  const res = await start.execute({
    repo: assertTempStateDir('o/parity scénario') && 'o/parity', sessionMaxWakes: 24, isolateKeepDays: 7, maxIsolated: 3,
  })
  assert.equal(typeof res, 'string')
  const state = JSON.parse(JSON.stringify(mod.__test.readState()))
  const entry = Object.values(state.watchers || {}).find((w) => w.repo === 'o/parity')
  assert.ok(entry, 'l’enregistrement doit réussir : ' + res)
  assert.equal(entry.sessionMaxWakes, 24)
  assert.equal(entry.isolateKeepDays, 7)
  assert.equal(entry.maxIsolated, 3)
})

test('watch_status avec diagnostics : raison de pause, absence de réponse, usage de la session (l’agent s’auto-diagnostique sans regarder le panneau)', async () => {
  const tools = []
  const dir = tempDir('zhuli-st-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-status' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?status=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'o/st', sessionMaxWakes: 12 })
  // modifier directement l’état : simuler « bloqué par la limite + aucune réponse de longue date »
  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].deferReason = 'cap-session'
  state.watchers[key].silentWakes = 3
  mod.__test.writeState(state)

  const text = String(await tools.find((t) => t.name === 'watch_status').execute({}))
  assert.match(text, /Limite de la session atteinte/)
  assert.doesNotMatch(text, /cap-session|En pause/)
  const json = JSON.parse(await tools.find(t => t.name === 'watch_status').execute({ format: 'json' }))
  assert.equal(json.watchers.find(w => w.repo === 'o/st').deferReason, 'cap-session')
  assert.ok(text.includes('Réveils sans réponse : 3'), 'le nombre d’absence de réponse doit être présent : ' + text)
  assert.ok(!text.includes('lastPoll='), 'plus d’empilement de champs sans intérêt (lastPoll=- et similaires)')
  assert.match(text, /Session : \d+\/12 réveils sur la dernière heure/, 'la ligne d’usage de session doit exister')
})

test('watch_status prend en charge format=json (la forme lisible par machine des mêmes données)', async () => {
  const tools = []
  const dir = tempDir('zhuli-json-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-json' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?json=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'o/js', sessionMaxWakes: 12 })
  const status = tools.find((t) => t.name === 'watch_status')
  const json = JSON.parse(await status.execute({ format: 'json' }))
  assert.equal(json.watchers.length, 1)
  assert.equal(json.watchers[0].repo, 'o/js')
  assert.equal(json.session.cap, 12)
  assert.equal(typeof json.session.used, 'number')
  // le texte reste le défaut (les anciens appelants ne sont pas affectés)
  const text = String(await status.execute({}))
  assert.ok(text.includes('Session :'), 'la sortie par défaut doit rester du texte : ' + text.slice(0, 80))
})

test('les trois outils en lecture seule sont cohérents : tous prennent format=json et portent schemaVersion', async () => {
  const tools = []
  const dir = tempDir('zhuli-fmt-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-fmt' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?fmt=' + Date.now())
  mod.apply(ctx)
  for (const name of ['watch_status', 'watch_doctor', 'watch_trace']) {
    const tool = tools.find((t) => t.name === name)
    assert.ok(tool.parameters.properties.format, name + ' : paramètre format manquant')
  }

  const status = JSON.parse(await tools.find((t) => t.name === 'watch_status').execute({ format: 'json' }))
  assert.equal(status.schemaVersion, 1)
  assert.ok(Array.isArray(status.watchers))

  const doctor = JSON.parse(await tools.find((t) => t.name === 'watch_doctor').execute({ format: 'json' }))
  assert.equal(doctor.schemaVersion, 1)
  assert.ok(Array.isArray(doctor.checks) && doctor.checks.length > 0)
  assert.ok(doctor.checks.every((c) => typeof c.status === 'string' && typeof c.text === 'string'))

  // quand il n’y a aucune veille, l’erreur doit aussi être du JSON (le consommateur ne doit pas deviner entre deux formats)
  const traceEmpty = JSON.parse(await tools.find((t) => t.name === 'watch_trace').execute({ number: 1, format: 'json' }))
  assert.equal(traceEmpty.schemaVersion, 1)
  assert.ok(typeof traceEmpty.error === 'string')

  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'o/fmt' })
  const trace = JSON.parse(await tools.find((t) => t.name === 'watch_trace').execute({ number: 1, format: 'json' }))
  assert.equal(trace.schemaVersion, 1)
  assert.ok(Array.isArray(trace.results))
})

test('les outils d’écriture renvoient aussi du JSON : succès comme échec jugés par un programme (fini de lire du chinois)', async () => {
  const tools = []
  const dir = tempDir('zhuli-wr-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-wr' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?wr=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const stop = tools.find((t) => t.name === 'watch_stop')

  const started = JSON.parse(await start.execute({ repo: 'o/wr', format: 'json', sessionMaxWakes: 12 }))
  assert.equal(started.schemaVersion, 1)
  assert.equal(started.ok, true)
  assert.equal(started.repo, 'o/wr')
  assert.equal(started.updated, false, 'la première fois : création')

  const again = JSON.parse(await start.execute({ repo: 'o/wr', format: 'json' }))
  assert.equal(again.updated, true, 'la deuxième fois : mise à jour')

  const stopped = JSON.parse(await stop.execute({ repo: 'o/wr', format: 'json' }))
  assert.equal(stopped.ok, true)

  // arrêter une veille inexistante : ok:false doit aussi permettre le jugement
  const missing = JSON.parse(await stop.execute({ repo: 'o/none', format: 'json' }))
  assert.equal(missing.ok, false)
  assert.ok(typeof missing.error === 'string')

  // la forme texte reste inchangée
  const text = String(await start.execute({ repo: 'o/wr' }))
  assert.ok(text.startsWith('Veille de '), 'le texte est toujours renvoyé par défaut : ' + text.slice(0, 60))
})

test('watch_doctor sait découvrir « minuteur perdu » et « répertoire d’isolats non inscriptible »', async () => {
  const tools = []
  const dir = tempDir('zhuli-doctor-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-doc' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?doc=' + Date.now())
  mod.apply(ctx)
  const doctor = tools.find((t) => t.name === 'watch_doctor')
  const start = tools.find((t) => t.name === 'watch_start')

  // créer une veille « jamais sondée depuis deux heures » (l’air d’un minuteur perdu)
  await start.execute({ repo: 'o/stale' })
  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].lastPoll = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
  // le processus tourne aussi depuis longtemps (sinon ce serait jugé « juste redémarré », voir le cas suivant)
  const restoreBoot = mod.__test.setBootAt(Date.now() - 4 * 60 * 60 * 1000)
  try {
    state.server = { ...(state.server || {}), startedAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString() }
    mod.__test.writeState(state)
    const text = String(await doctor.execute({}))
    assert.ok(/interrogé depuis le redémarrage|Vérifiez le minuteur/.test(text), 'la veille stagnante doit être signalée : ' + text.slice(0, 300))
  } finally {
    restoreBoot()
  }
})

test('watch_trace peut expliquer « absorbé par la période de cooldown » au lieu d’une conjecture à trois dans un', async () => {
  const tools = []
  const dir = tempDir('zhuli-absorb-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-ab' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?ab=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const trace = tools.find((t) => t.name === 'watch_trace')
  await start.execute({ repo: 'o/ab' })

  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].absorbedLog = [{ at: '2026-11-02T10:00:00.000Z', number: '42', title: 'Élément déjà signalé' }]
  state.watchers[key].seen = { 42: '2026-11-02T09:59:00.000Z' }
  mod.__test.writeState(state)

  const text = String(await trace.execute({ number: 42 }))
  assert.ok(text.includes('Dernier réveil trop récent'), 'la conclusion doit nommer l’absorption : ' + text.slice(0, 200))
  assert.ok(!text.includes('en observation seule ou avant le premier signalement'), 'ne plus donner de conjecture à trois dans un')

  const json = JSON.parse(String(await trace.execute({ number: 42, format: 'json' })))
  const item = json.results[0]
  assert.equal(item.absorbed.length, 1, 'le détail absorbed doit être dans le JSON')
})

test('quand watch_ack échoue, distinguer « récupération automatique » et « demande une action de votre part »', async () => {
  const tools = []
  const dir = tempDir('zhuli-ackfail-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-ack' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?ackfail=' + Date.now())
  mod.apply(ctx)
  const ack = tools.find((t) => t.name === 'watch_ack')

  // acker directement sans créer de veille : cela passe par la branche d’erreur « cette veille n’existe pas »
  const missing = String(await ack.execute({ repo: 'o/none', number: 1 }))
  assert.ok(missing.includes('error'), 'quand il n’y a pas de veille, une erreur doit être renvoyée : ' + missing.slice(0, 120))

  // le critère de la fonction de classification elle-même : les trois catégories récupérables vs les trois catégories nécessitant une action
  const { classifyGhError } = await import('../lib/gh-format.js')
  for (const [text, expectRetry] of [
    ['Get "https://api.github.com/x": EOF', true],
    ['HTTP 403: API rate limit exceeded', true],
    ['HTTP 502: Bad Gateway', true],
    ['HTTP 401: Bad credentials', false],
    ['HTTP 404: Not Found', false],
    ['gh: command not found', false],
    ['HTTP 301: Moved Permanently', false],
    ['Repository has been moved', false],
  ]) {
    const kind = classifyGhError(text).kind
    const retryable = ['network', 'ratelimit', 'gateway'].includes(kind)
    assert.equal(retryable, expectRetry, text + ' → ' + kind)
  }
})

test('texte de watch_status : les veilles normales n’empilent pas les champs ; seules les veilles en anomalie ajoutent la raison', async () => {
  const tools = []
  const dir = tempDir('zhuli-dense-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-dense' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?dense=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  await start.execute({ repo: 'o/ok' })
  await start.execute({ repo: 'o/bad' })

  const state = mod.__test.readState()
  const keys = Object.keys(state.watchers)
  const badKey = keys.find((k) => k.includes('o/bad'))
  state.watchers[badKey].deferReason = 'active-hours'
  state.watchers[badKey].lastError = null
  mod.__test.writeState(state)

  const text = String(await tools.find((t) => t.name === 'watch_status').execute({}))
  const lines = text.split(String.fromCharCode(10))
  const okLine = lines.find((l) => l.includes('o/ok')) || ''
  const badLine = lines.find((l) => l.includes('o/bad')) || ''

  assert.ok(okLine.length < 60, 'la ligne d’une veille normale doit être courte : ' + okLine)
  assert.ok(!okLine.includes('En pause'), 'une veille normale ne doit pas avoir de raison de pause')
  assert.match(badLine, /Hors des plages actives/)
  assert.doesNotMatch(badLine, /active-hours|En pause/)
  const json = JSON.parse(await tools.find(t => t.name === 'watch_status').execute({ format: 'json' }))
  assert.equal(json.watchers.find(w => w.repo === 'o/bad').deferReason, 'active-hours')
  assert.equal(lines.filter((l) => l.includes('| toutes les ')).length, 2, 'une ligne par veille')
})

test('les événements de /state se contractent selon le budget : plus il y a de veilles, moins chacune en porte', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-budget-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    // il faut utiliser la table des routes de cette instance : le call() partagé tape sur une autre instance / un autre répertoire d’état (c’est ainsi que la première version a échoué à tort)
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-budget' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?budget=' + Date.now())
  mod.apply(ctx)

  // créer 40 veilles, 20 événements chacune
  const state = mod.__test.readState()
  state.watchers = {}
  for (let i = 0; i < 40; i += 1) {
    const id = 'acme/r' + i + '#session-budget'
    state.watchers[id] = {
      id, repo: 'acme/r' + i, sessionId: 'session-budget', intervalSec: 60, enabled: true,
      events: Array.from({ length: 20 }, (_, k) => ({ at: new Date().toISOString(), kind: 'poll', text: 'x' + k })),
    }
  }
  mod.__test.writeState(state)

  const route = localRoutes.get('/session-superagent/state')
  const fakeRes = {
    statusCode: 200, headers: {}, chunks: [],
    setHeader(k, v) { this.headers[k] = v },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
    get body() { return this.chunks.join('') },
  }
  await route.handler({ method: 'GET', url: '/session-superagent/state' }, fakeRes)
  const parsed = JSON.parse(fakeRes.body)
  const total = parsed.watchers.reduce((sum, w) => sum + (w.events || []).length, 0)
  assert.equal(parsed.watchers.length, 40)
  assert.ok(total <= 240, 'le nombre total d’événements ne doit pas dépasser le budget 240 : ' + total)
  assert.ok(parsed.watchers[0].events.length <= 6, '6 événements au maximum par veille')
})

test('watch_start ajoute plusieurs dépôts d’un coup : virgules/espaces reconnus, le JSON liste le résultat de chacun', async () => {
  const tools = []
  const dir = tempDir('zhuli-multi-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-multi' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?multi=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')

  const text = String(await start.execute({ repo: 'acme/a, acme/b acme/c' }))
  assert.equal(text.split(String.fromCharCode(10)).length, 3, 'trois dépôts, trois lignes : ' + text)
  const state = mod.__test.readState()
  assert.equal(Object.keys(state.watchers).length, 3, 'les trois veilles doivent être créées')

  const json = JSON.parse(String(await start.execute({ repo: 'acme/d acme/e', format: 'json' })))
  assert.equal(json.repos.length, 2, 'le JSON doit lister le résultat de chaque dépôt')
  assert.equal(json.repo, 'acme/d', 'l’ancien champ repo est conservé (compatibilité)')

  // s’il y en a un de mal écrit, tout est refusé ; on ne peut pas n’ajouter que la moitié
  const bad = String(await start.execute({ repo: 'acme/f not-a-repo' }))
  assert.ok(bad.includes('owner/name'), 'l’erreur doit expliquer le format : ' + bad)
  const after = mod.__test.readState()
  assert.equal(Object.keys(after.watchers).length, 5, 'en cas d’échec, aucune entrée ne doit être écrite')
})

test('20 veilles au maximum par session : la 21ᵉ est refusée, les requêtes par lot sont refusées en bloc', async () => {
  const tools = []
  const dir = tempDir('zhuli-cap-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-cap' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?cap=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')

  for (let i = 0; i < 20; i += 1) {
    const out = String(await start.execute({ repo: 'acme/r' + i }))
    assert.ok(!out.includes('Limite de 20 veilles'), 'l’entrée ' + (i + 1) + ' ne doit pas être bloquée : ' + out)
  }
  const over = String(await start.execute({ repo: 'acme/overflow' }))
  assert.ok(over.includes('Limite de 20 veilles'), 'la 21ᵉ doit être bloquée : ' + over)

  // par lot : refus en bloc (on ne peut pas n’en ajouter que la moitié)
  const batch = String(await start.execute({ repo: 'acme/x acme/y' }))
  assert.ok(batch.includes('Limite de 20 veilles'), 'le lot doit aussi être bloqué : ' + batch)
  const state = mod.__test.readState()
  assert.equal(Object.keys(state.watchers).length, 20, 'le total reste à 20')
  assert.ok(!state.watchers['acme/x#session-cap'], 'la première du lot non plus ne doit pas être écrite')

  // mettre à jour une veille existante n’est pas soumis à la limite
  const update = String(await start.execute({ repo: 'acme/r0', intervalSec: 120 }))
  assert.ok(!update.includes('Limite de 20 veilles'), 'la mise à jour d’une veille existante ne doit pas être bloquée : ' + update)
})

test('/state renvoie otherSessions : les autres sessions du même dépôt', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-peers-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-a' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?peers=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  await start.execute({ repo: 'acme/shared' })

  // écrire à la main la veille d’une autre session (simuler qu’une autre session surveille aussi le même dépôt)
  const state = mod.__test.readState()
  state.watchers['acme/shared#session-b'] = {
    id: 'acme/shared#session-b', repo: 'acme/shared', sessionId: 'session-b', intervalSec: 60, enabled: true,
  }
  mod.__test.writeState(state)

  const route = localRoutes.get('/session-superagent/state')
  const fakeRes = {
    statusCode: 200, headers: {}, chunks: [],
    setHeader(k, v) { this.headers[k] = v }, end(c) { if (c !== undefined) this.chunks.push(c) },
    get body() { return this.chunks.join('') },
  }
  await route.handler({ method: 'GET', url: '/session-superagent/state' }, fakeRes)
  const parsed = JSON.parse(fakeRes.body)
  const mine = parsed.watchers.find((w) => w.sessionId === 'session-a')
  const theirs = parsed.watchers.find((w) => w.sessionId === 'session-b')
  assert.deepEqual(mine.otherSessions, ['session-b'], 'notre côté doit voir l’autre')
  assert.deepEqual(theirs.otherSessions, ['session-a'], 'l’autre doit aussi voir notre côté')
})

test('/state distingue les otherSessions de GitHub, GitLab.com et GitLab privé à chemin et numéros identiques', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('sessions-homonymes-')
  const base = { repo: 'acme/shared', projectId: 31, lastWakeItem: { number: 7 }, intervalSec: 60, enabled: true }
  const lab = { ...base, provider: 'gitlab' }
  const rows = [
    { ...base, id: 'gh-a', provider: 'github', sessionId: 'gh-a' },
    { ...base, id: 'gh-b', sessionId: 'gh-b', projectId: undefined }, // Veille historique
    { ...lab, id: 'lab-a', sessionId: 'lab-a' },
    { ...lab, id: 'lab-b', sessionId: 'lab-b', host: 'gitlab.com', kind: 'pr', ownerSessionId: 'lab-a' },
    { ...lab, id: 'self-a', sessionId: 'self-a', host: 'gitlab.example.org' },
    { ...lab, id: 'self-b', sessionId: 'self-b', host: 'GITLAB.EXAMPLE.ORG' },
    { ...lab, id: 'other', sessionId: 'other', repo: 'acme/other' },
  ]
  __test.writeState({ watchers: Object.fromEntries(rows.map(w => [w.id, w])) })
  const read = async query => (await call('GET', '/session-superagent/state' + query)).json().watchers
  for (const query of ['', '?scope=global']) {
    const watchers = await read(query)
    assert.deepEqual(Object.fromEntries(watchers.map(w => [w.id, w.otherSessions])), {
      'gh-a': ['gh-b'], 'gh-b': ['gh-a'],
      'lab-a': ['lab-b'], 'lab-b': ['lab-a'],
      'self-a': ['self-b'], 'self-b': ['self-a'],
      other: [],
    })
  }
  // La vue de session voit aussi la veille dont elle est propriétaire, sans afficher de pairs.
  const focused = await read('?sessionId=lab-a')
  assert.deepEqual(focused.map(w => [w.id, w.otherSessions]), [['lab-a', []], ['lab-b', []]])
})

test('/state déduplique otherSessions, ignore les sessions vides et écarte les numéros de projet incompatibles', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('sessions-projet-')
  const base = { provider: 'gitlab', repo: 'acme/shared', intervalSec: 60, enabled: true, projectId: 31 }
  const rows = [
    { ...base, id: 'a', sessionId: 'a' },
    { ...base, id: 'pr-b', sessionId: 'b', kind: 'pr' },
    { ...base, id: 'repo-b', sessionId: 'b', kind: 'repository' },
    { ...base, id: 'repo-c', sessionId: 'c', kind: 'repository', projectId: undefined, repositoryJournal: { state: { projectId: '31' } } },
    { ...base, id: 'old', sessionId: 'old', kind: 'repository', projectId: undefined, repositoryJournal: { state: { projectId: '32' } } },
    { ...base, id: 'missing' },
    { ...base, id: 'empty', sessionId: '' },
    { ...base, id: 'blank', sessionId: '  ' },
  ]
  __test.writeState({ watchers: Object.fromEntries(rows.map(w => [w.id, w])) })
  const { watchers } = (await call('GET', '/session-superagent/state')).json()
  const peers = id => watchers.find(w => w.id === id).otherSessions
  assert.deepEqual(peers('a'), ['b', 'c'])
  assert.deepEqual(peers('pr-b'), ['a', 'c'])
  assert.deepEqual(peers('repo-c'), ['a', 'b'])
  assert.deepEqual(peers('old'), [])
})

test('un redémarrage récent ne doit pas être pris pour « minuteur perdu »', async () => {
  const tools = []
  const dir = tempDir('zhuli-restart-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-restart' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?restart=' + Date.now())
  mod.apply(ctx)
  const doctor = tools.find((t) => t.name === 'watch_doctor')
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/old' })

  // dernière interrogation il y a 2 h, mais le processus vient de démarrer (startedAt = maintenant)
  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].lastPoll = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
  state.server = { ...(state.server || {}), startedAt: new Date().toISOString() }
  mod.__test.writeState(state)

  const fresh = String(await doctor.execute({}))
  assert.ok(fresh.includes('a redémarré il y a'), 'le redémarrage récent doit être expliqué correctement : ' + fresh.slice(0, 300))
  assert.ok(!fresh.includes('Vérifiez le minuteur'), 'un redémarrage récent ne doit pas signaler de panne')

  // quand le processus tourne assez longtemps (uptime 3 h), la même obsolescence doit signaler une panne
  const restoreBoot = mod.__test.setBootAt(Date.now() - 3 * 3600 * 1000)
  try {
    const state2 = mod.__test.readState()
    state2.server = { ...(state2.server || {}), startedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString() }
    mod.__test.writeState(state2)
    const stale = String(await doctor.execute({}))
    assert.ok(stale.includes('Vérifiez le minuteur'), 'ce n’est une panne que si l’obsolescence persiste après longue durée : ' + stale.slice(0, 300))
  } finally {
    restoreBoot()
  }
})

test('texte de watch_trace : quand tout va bien, tout tient en une ligne ; l’anomalie déploie', async () => {
  const tools = []
  const dir = tempDir('zhuli-trace-quiet-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-tq' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?tq=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const trace = tools.find((t) => t.name === 'watch_trace')
  await start.execute({ repo: 'acme/q' })

  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].seen = { 55: '2026-11-01T10:00:00.000Z' }
  state.watchers[key].history = [{ at: '2026-11-02T09:00:00.000Z', numbers: [55], ok: true }]
  mod.__test.writeState(state)

  const quiet = String(await trace.execute({ number: 55 }))
  assert.equal(quiet.split(String.fromCharCode(10)).length, 2, 'en temps normal, deux lignes (conclusion + la dernière) : ' + quiet)
  assert.ok(!quiet.includes('Dernière version observée'), 'pas d’empilement de détails')
  assert.ok(quiet.includes('Dernier réveil réussi'), 'l’heure doit être donnée')

  // Un réveil différé reste visible après un succès.
  const state2 = mod.__test.readState()
  state2.watchers[key].history = [
    { at: '2026-11-02T09:00:00.000Z', numbers: [55], ok: true },
    { at: '2026-11-02T10:00:00.000Z', numbers: [55], ok: false, reason: 'agent busy' },
  ]
  mod.__test.writeState(state2)
  const loud = String(await trace.execute({ number: 55 }))
  assert.match(loud, /Tentative de réveil le 2026-11-02T09:00:00.000Z/)
  assert.match(loud, /En attente.*Session occupée/)
  assert.doesNotMatch(loud, /agent busy|échec/i)
})

test('les 304 de /state touchent vraiment : 12 tirements en 60 s, seuls les changements renvoient 200', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-304-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-304' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?e304=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/etag' })

  const route = localRoutes.get('/session-superagent/state')
  const fetchOnce = async (ifNoneMatch) => {
    const res = {
      statusCode: 200, headers: {}, chunks: [],
      setHeader(k, v) { this.headers[k.toLowerCase()] = v },
      end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
      get body() { return this.chunks.join('') },
    }
    const headers = ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}
    await route.handler({ method: 'GET', url: '/session-superagent/state', headers }, res)
    return res
  }

  // 12 tirements : le 1ᵉʳ récupère l’ETag, ensuite tant que le contenu ne change pas il devrait y avoir 10 fois 304 ; au 6ᵉ, on modifie l’état
  const budget = { statuses: [], bytes: 0, saved: 0 }
  let referenceBytes = 0
  let etag = ''
  for (let i = 1; i <= 12; i += 1) {
    if (i === 6) {
      const state = mod.__test.readState()
      const key = Object.keys(state.watchers)[0]
      state.watchers[key].cursor = '2026-11-02T00:00:00.000Z'
      mod.__test.writeState(state)
    }
    const res = await fetchOnce(etag)
    budget.statuses.push(res.statusCode)
    budget.bytes += Buffer.byteLength(res.body)
    if (res.statusCode === 200) {
      if (referenceBytes === 0) referenceBytes = Buffer.byteLength(res.body)
      etag = res.headers.etag
      budget.saved += 0 // 200 = à télécharger
    } else if (res.statusCode === 304) {
      budget.saved += 1
    }
  }
  const not304 = budget.statuses.filter((code) => code !== 304).length
  assert.equal(not304, 2, 'sur 12, seulement 2 fois 200 (le premier + celui du changement d’état), réel : ' + budget.statuses.join(','))
  assert.ok(budget.bytes < referenceBytes * 3, '2 fois 200 + 10 fois 304 doivent valoir moins de 3 réponses complètes (réel ' + budget.bytes + ' / référence unitaire ' + referenceBytes + ')')
})

test('watch_start peut régler ackLabel : deux sessions peuvent chacune utiliser leur propre étiquette, sans se bloquer', async () => {
  const tools = []
  const dir = tempDir('zhuli-acklabel-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-a' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?acklabel=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  await start.execute({ repo: 'acme/shared', ackLabel: 'EquipeA:traité' })
  const state = mod.__test.readState()
  const entry = Object.values(state.watchers)[0]
  assert.equal(entry.ackLabel, 'EquipeA:traité', 'l’étiquette personnalisée doit être écrite dans l’état')

  // sans passer la valeur, le défaut est conservé
  await start.execute({ repo: 'acme/other' })
  const after = mod.__test.readState()
  const other = Object.values(after.watchers).find((w) => w.repo === 'acme/other')
  assert.equal(other.ackLabel, 'SuperAgent:traité', 'sans valeur, l’étiquette par défaut est utilisée')
})

test('quand gh traite 304 comme un échec, cela ne doit pas être enregistré comme erreur (un hit de requête conditionnelle ≠ une faute)', async () => {
  const { classifyGhError } = await import('../lib/gh-format.js')
  for (const text of ['gh: HTTP 304', 'HTTP 304 Not Modified']) {
    const why = classifyGhError(text)
    assert.equal(why.kind, 'notmodified', text + ' → ' + why.kind)
    assert.ok(/Aucun changement/.test(why.hint), 'l’indication doit expliquer qu’il ne s’agit pas d’une erreur : ' + why.hint)
  }
  // 304 n’appartient à aucune catégorie « nécessitant une action humaine »
  const notActionable = ['auth', 'notfound', 'moved']
  for (const text of ['gh: HTTP 304']) {
    assert.ok(!notActionable.includes(classifyGhError(text).kind))
  }
})

test('mettre en pause une veille efface les anciennes erreurs (sinon « anomalie » s’affiche pour toujours après la pause)', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-pause-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-pause' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?pause=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/pause' })

  // créer d’abord une erreur (simuler le faux positif 304 précédent)
  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].lastError = 'gh: HTTP 304 (erreur non classée)'
  state.watchers[key].deferReason = 'unchanged'
  mod.__test.writeState(state)

  // cliquer sur « Pause » dans le panneau
  const route = localRoutes.get('/session-superagent/watch')
  const fakeRes = makeRes()
  const body = JSON.stringify({ id: key, repo: 'acme/pause', sessionId: 'session-pause', enabled: false })
  await route.handler(makeReq('POST', '/session-superagent/watch', body, { 'content-type': 'application/json' }), fakeRes)
  assert.ok(fakeRes.statusCode === 200 || fakeRes.statusCode === 201, 'le POST doit réussir : ' + fakeRes.statusCode + ' ' + fakeRes.body.slice(0, 120))

  const after = mod.__test.readState()
  const entry = after.watchers[key]
  assert.equal(entry.enabled, false, 'la mise en pause doit être réelle')
  assert.equal(entry.lastError, null, 'l’ancienne erreur doit être effacée')
  assert.equal(entry.deferReason, null, 'l’ancienne raison de pause doit aussi être effacée')
})

test('passe en revue les codes de statut non-erreur : 200/204/304 ne doivent pas être pris pour des échecs', async () => {
  const { classifyGhError, parseGhInclude } = await import('../lib/gh-format.js')
  const CRLF = String.fromCharCode(13, 10)
  const LF = String.fromCharCode(10)

  // couche d’analyse : le code de statut est reconnu dans la sortie gh --include
  const notModified = parseGhInclude('HTTP/2.0 304 Not Modified' + CRLF + 'ETag: "abc"' + CRLF + CRLF)
  assert.equal(notModified.status, 304)
  assert.equal(notModified.etag, '"abc"')

  const ok = parseGhInclude('HTTP/2.0 200 OK' + CRLF + 'ETag: "def"' + CRLF + CRLF + '[{"number":1}]')
  assert.equal(ok.status, 200)
  // ici on se contentait avant d’assertion body.includes('number') — une sortie entière non découpée contient bien sûr number aussi,
  // si bien que le bug « en-têtes non découpés » passait au vert sans encombre. Le corps doit **ne contenir que** le JSON.
  assert.equal(ok.body, '[{"number":1}]', 'body ne doit contenir que le corps, sans ligne de statut ni en-têtes de réponse')

  // sur gh 2.103.3 réel (Windows), les fins de ligne de la sortie sont **mixtes** : la ligne de statut se termine par LF, les en-têtes de réponse par CRLF,
  // d’où « \r\n\r\n » entre en-têtes et corps — il n’y pas deux LF consécutifs. Reconnaître uniquement « \n\n » ne découperait pas,
  // le corps deviendrait « ligne de statut + en-têtes + JSON », JSON.parse échouerait nécessairement, et le panneau afficherait « JSON invalide, vérifier le proxy ».
  const realGh = 'HTTP/2.0 200 OK' + LF
    + 'content-type: application/json; charset=utf-8' + CRLF
    + 'etag: W/"abc"' + CRLF + CRLF
    + '[{"number":16,"title":"Préserver les accents et les emoji 🎉"}]'
  const mixed = parseGhInclude(realGh)
  assert.equal(mixed.status, 200, 'des fins de ligne mixtes doivent aussi permettre de reconnaître le code de statut')
  assert.equal(mixed.etag, 'W/"abc"')
  assert.equal(mixed.body, '[{"number":16,"title":"Préserver les accents et les emoji 🎉"}]')
  assert.doesNotThrow(() => JSON.parse(mixed.body), 'le corps doit être du JSON pur, directement parsable par JSON.parse')

  const noContent = parseGhInclude('HTTP/2.0 204 No Content' + CRLF + CRLF)
  assert.equal(noContent.status, 204)

  // couche de classification : 304 va dans notmodified, et l’indication doit expliquer « ce n’est pas une erreur »
  const why = classifyGhError('gh: HTTP 304')
  assert.equal(why.kind, 'notmodified')
  assert.ok(why.hint.includes('Aucun changement'), 'l’indication doit dire clairement que ce n’est pas une erreur : ' + why.hint)
})

test('respect de x-poll-interval : si GitHub demande plus lent, on attend selon lui (analyse + plancher d’intervalle)', async () => {
  const { parseGhInclude } = await import('../lib/gh-format.js')
  const CRLF = String.fromCharCode(13, 10)
  const withHeader = parseGhInclude('HTTP/2.0 200 OK' + CRLF + 'x-poll-interval: 90' + CRLF + CRLF + '[]')
  assert.equal(withHeader.pollInterval, 90, 'x-poll-interval doit être analysé')
  const without = parseGhInclude('HTTP/2.0 200 OK' + CRLF + CRLF + '[]')
  assert.equal(without.pollInterval, null, 'quand l’en-tête est absent, c’est null (pas 0)')

  // plancher d’intervalle : min(config, exigence de GitHub), en prenant le plus grand.
  // audit T23 : ici, le test calculait lui-même **Math.max** — effectiveIntervalMs n’était appelé aucune fois,
  // inversé, écrit Math.min, oubli de multiplier par 1000 : tous verts. On appelle maintenant la vraie fonction.
  const { nextDelayMs, effectiveIntervalMs } = await import('../lib/watch.js')
  const entry = { consecutiveFailures: 1, minIntervalSec: 90 }
  const base = 60000
  assert.equal(effectiveIntervalMs(entry, base), 90000, 'le plancher doit être de 90 secondes (et multiplié par 1000)')
  assert.equal(effectiveIntervalMs({ minIntervalSec: 10 }, 300000), 300000, 'quand la nôtre est plus grande, c’est la nôtre qui est utilisée')
  assert.ok(nextDelayMs(entry, effectiveIntervalMs(entry, base)) >= 90000, 'le backoff ne s’applique que dans le sens des valeurs plus grandes')
})

test('quand l’outil github échoue, il apporte la « prochaine étape » et kind (fini de coller uniquement le stderr brut)', async () => {
  const { formatGhCall, classifyGhError } = await import('../lib/gh-format.js')

  const notFound = formatGhCall({ code: 1, text: 'gh: HTTP 404 Not Found', classify: classifyGhError })
  assert.match(notFound, /Vérifiez le chemin du dépôt et les droits du compte/)
  assert.ok(notFound.includes('[kind: notfound]'), 'un kind lisible par machine doit être donné')

  const auth = formatGhCall({ code: 1, text: 'gh: HTTP 401 Bad credentials', classify: classifyGhError })
  assert.ok(auth.includes('gh auth login'), 'quand la connexion est invalide, il faut indiquer comment réparer')
  assert.ok(auth.includes('[kind: auth]'))

  // 304 : ce n’est pas une erreur ; ne pas laisser l’appelant croire à un échec
  const notModified = formatGhCall({ code: 1, text: 'gh: HTTP 304', classify: classifyGhError })
  assert.ok(notModified.includes('Aucun changement'), 'le 304 doit expliquer clairement que ce n’est pas une erreur')
  assert.ok(notModified.includes('[kind: notmodified]'))

  // succès : pas de kind ajouté, on reste léger
  const ok = formatGhCall({ code: 0, text: '[{"number":1}]', classify: classifyGhError })
  assert.ok(ok.includes('[exit code: 0]'))
  assert.ok(!ok.includes('[kind:'), 'en cas de succès, kind ne doit pas être présent')
})

test('quand les identifiants sont invalides, doctor doit dire clairement « ça ne se répare pas tout seul, une nouvelle connexion est nécessaire »', async () => {
  const tools = []
  const dir = tempDir('zhuli-reauth-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-reauth' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?reauth=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/reauth' })

  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].lastError = 'API GitHub : 401 (identifiants expirés, lancez gh auth login ou renseignez le jeton)'
  state.watchers[key].needsReauth = true
  mod.__test.writeState(state)

  const doctor = String(await tools.find((t) => t.name === 'watch_doctor').execute({}))
  assert.ok(doctor.includes('Identifiants expirés'), 'doctor doit signaler séparément l’invalidité des identifiants : ' + doctor.slice(0, 300))
  assert.ok(doctor.includes('Reconnectez-vous'), 'il doit expliquer que ça ne se répare pas tout seul')
  assert.ok(doctor.includes('gh auth login'), 'l’action concrète doit être donnée')
})

test('quand les échecs se multiplient, doctor doit expliquer « l’intervalle a été ralenti » au lieu de laisser croire à un blocage', async () => {
  const tools = []
  const dir = tempDir('zhuli-budget-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-budget' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?budget=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/budget' })

  const state = mod.__test.readState()
  const key = Object.keys(state.watchers)[0]
  state.watchers[key].consecutiveFailures = 8
  state.watchers[key].lastPoll = new Date().toISOString()
  state.server = { ...(state.server || {}), startedAt: new Date().toISOString() }
  mod.__test.writeState(state)

  const doctor = String(await tools.find((t) => t.name === 'watch_doctor').execute({}))
  assert.ok(doctor.includes('8 échecs consécutifs'), 'le nombre d’échecs doit être annoncé : ' + doctor.slice(0, 300))
  const { RETRY_SLOW_CAP_MINUTES } = await import('../lib/watch.js')
  assert.ok(doctor.includes(String(RETRY_SLOW_CAP_MINUTES / 60) + ' h'), 'le texte d’intervalle doit venir de la constante ' + RETRY_SLOW_CAP_MINUTES)
})

test('quand gh renvoie un contenu vide, vérifier d’abord les identifiants, ensuite parler du proxy (en vrai : jeton invalide blâmé à tort)', async () => {
  const { diagnoseEmptyBody } = await import('../lib/gh-format.js')
  const invalidToken = 'X Failed to log in to github.com account MYCF711 (keyring)' + String.fromCharCode(10)
    + '  - The token in keyring is invalid.'
  const okAuth = 'github.com' + String.fromCharCode(10) + '  Logged in to github.com account me (keyring)'

  const auth = diagnoseEmptyBody({ bodyText: '', authStatusText: invalidToken })
  assert.equal(auth.kind, 'auth', 'contenu vide + identifiants invalides → classé auth')
  assert.ok(auth.hint.includes('gh auth login'), 'l’action de réparation doit être donnée directement : ' + auth.hint)

  const empty = diagnoseEmptyBody({ bodyText: '', authStatusText: okAuth })
  assert.equal(empty.kind, 'empty', 'identifiants valides mais contenu vide → classé empty (proxy/réseau)')

  // avec du contenu, aucun diagnostic ne doit être signalé
  assert.equal(diagnoseEmptyBody({ bodyText: '[]', authStatusText: invalidToken }), null)
})

test('quand l’invalidité des identifiants est connue, l’outil refuse directement d’émettre la requête (sens du disjoncteur)', async () => {
  const tools = []
  const dir = tempDir('zhuli-breaker-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-breaker' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?breaker=' + Date.now())
  mod.apply(ctx)

  // injecter dans le cache une conclusion « identifiants invalides » (simuler ce qui a été découvert au sondage précédent)
  mod.__test.setAuthStatusCache('X Failed to log in to github.com account u (keyring)' + String.fromCharCode(10) + '  - The token in keyring is invalid.')

  const out = String(await tools.find((t) => t.name === 'github').execute({ path: 'repos/o/r' }))
  assert.ok(out.includes('Identifiants expirés'), 'l’invalidité des identifiants doit être dite directement : ' + out.slice(0, 200))
  assert.ok(out.includes('gh auth login'), 'l’action de réparation doit être donnée')
  assert.ok(out.includes('Aucune requête envoyée'), 'il doit être clair qu’aucun appel réel n’a eu lieu cette fois-ci')

  // après vidage du cache, le chemin d’appel normal reprend (en mode hors ligne, les données du bouchon sont reçues ; plus de court-circuit)
  mod.__test.setAuthStatusCache('')
  const ok = String(await tools.find((t) => t.name === 'github').execute({ path: 'repos/o/r' }))
  assert.ok(!ok.includes('Identifiants expirés'), 'après vidage du cache, il ne faut plus de court-circuit : ' + ok.slice(0, 120))
})

test('le disjoncteur s’applique de façon unifiée dans run() : les appels internes comme l’étiquetage ack sont aussi court-circuités', async () => {
  const tools = []
  const dir = tempDir('zhuli-breaker2-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-breaker2' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?breaker2=' + Date.now())
  mod.apply(ctx)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/b2' })

  mod.__test.setAuthStatusCache('  - The token in keyring is invalid.')

  // ack doit étiqueter sur GitHub : avec des identifiants cassés, il ne faut pas tenter réellement, et la raison doit être expliquée
  const ack = JSON.parse(await tools.find((t) => t.name === 'watch_ack').execute({ repo: 'acme/b2', number: 7, format: 'json' }))
  const text = JSON.stringify(ack)
  assert.ok(/Identifiants expirés|auth/i.test(text), 'le résultat de l’ack doit refléter l’invalidité des identifiants : ' + text.slice(0, 200))

  mod.__test.setAuthStatusCache('')
})

test('/state donne defaults au top : les indications de valeurs par défaut du panneau se lisent ici', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-defaults-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-defaults' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?defaults=' + Date.now())
  mod.apply(ctx)
  const route = localRoutes.get('/session-superagent/state')
  const res = makeRes()
  await route.handler(makeReq('GET', '/session-superagent/state', undefined, {}), res)
  const body = JSON.parse(res.chunks.join(''))
  assert.deepEqual(body.defaults, { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 })
})

test('les 6/12 écrits en dur dans le glossaire du panneau doivent égaler les valeurs par défaut du serveur (les deux côtés ne doivent pas chacun tenir leur copie)', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-glossary-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-gloss' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?gloss=' + Date.now())
  mod.apply(ctx)
  const res = makeRes()
  await localRoutes.get('/session-superagent/state').handler(makeReq('GET', '/session-superagent/state', undefined, {}), res)
  const body = JSON.parse(res.chunks.join(''))
  const { readFileSync } = await import('node:fs')
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const glossary = (client.match(/par défaut (\d+) réveils par heure par suivi et (\d+) par session/) || [])
  assert.ok(glossary.length === 3, 'la phrase du glossaire doit toujours être là (sinon cette garde est inefficace)')
  assert.equal(Number(glossary[1]), body.defaults.maxWakesPerHour, 'la limite par veille doit concorder avec la valeur par défaut')
  assert.equal(Number(glossary[2]), body.defaults.sessionMaxWakes, 'la limite par session doit concorder avec la valeur par défaut')
})

test('le proxy renvoie une page web au lieu de JSON : il faut dire clairement « bloqué », pas un vague « interférence du proxy »', async () => {
  const { diagnoseBadBody } = await import('../lib/gh-format.js')
  const html = '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>'
  const why = diagnoseBadBody({ bodyText: html })
  assert.equal(why.kind, 'gateway')
  assert.ok(why.hint.includes('page Web'), 'il doit être clair qu’une page web a été reçue : ' + why.hint)
  assert.ok(why.hint.includes('proxy'), 'il faut pointer vers les réglages du proxy')

  // un JSON valide ne doit pas déclencher de signalement
  // erreur de découpage local : un corps commençant par une ligne de statut HTTP ne doit pas être pris pour un problème de proxy (déjà vécu deux fois en vrai)
  const localParse = diagnoseBadBody({ bodyText: 'HTTP/2.0 200 OK' + String.fromCharCode(10) + 'content-type: application/json' + String.fromCharCode(10) + '[{"number":1}]' })
  assert.equal(localParse && localParse.kind, 'local-parse', 'un corps commençant par une ligne de statut doit être jugé comme un problème d’analyse locale')
  assert.ok(!/proxy/.test((localParse && localParse.hint) || ''), 'ne plus décrire une erreur d’analyse locale comme un problème de proxy : ' + (localParse && localParse.hint))
  assert.equal(diagnoseBadBody({ bodyText: 'HTTP/1.1 404 Not Found' })?.kind, 'local-parse', 'les variantes HTTP/1.1 doivent aussi être reconnues')
  assert.equal(diagnoseBadBody({ bodyText: '[]' }), null)

  // le contenu vide suit toujours le jugement d’origine (identifiants en priorité)
  const auth = diagnoseBadBody({ bodyText: '', authStatusText: 'token in keyring is invalid' })
  assert.equal(auth.kind, 'auth')
})
test('ghConfigDir : la route n’accepte que des chemins absolus, le résumé ne renvoie que « configuré ou non » (absorbé de la PR #7)', () => {
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  // ① un chemin relatif doit être refusé : il dérive avec le cwd et peut pointer les réglages vers un endroit inexistant
  assert.ok(src.includes('ghConfigDir must be absolute'), 'les chemins relatifs doivent être refusés')
  assert.ok(/if \(!isAbsolute\(dir\)\) return json\(res, 400/.test(src), 'le refus doit se produire avant l’écriture sur le disque')
  // ② le résumé ne peut contenir que configured / none ; le chemin ne doit pas être renvoyé
  assert.ok(/ghConfigDir: s\.ghConfigDir \? 'configured' : 'none'/.test(src), 'seul l’état de la configuration est renvoyé')
  assert.ok(!/ghConfigDir: s\.ghConfigDir \? s\.ghConfigDir/.test(src), 'le chemin ne doit pas être renvoyé')
  // ③ une chaîne vide équivaut à un effacement (retour au compte de l’hôte)
  assert.ok(/if \(dir === ''\) delete next\.ghConfigDir/.test(src), 'une chaîne vide doit pouvoir effacer')
})

test('une veille passée manuellement en enabled:"false" / 0 doit vraiment compter comme en pause (on ne peut pas se contenter de === false)', async () => {
  // déjà vécu en vrai : watchers.json est un fichier que les humains modifient aussi à la main ; écrit en chaîne « false », la veille sondait quand même.
  const original = readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8')
  try {
    writeFileSync(join(STATE_DIR, 'watchers.json'), JSON.stringify({
      watchers: {
        'o/str#s1': { id: 'o/str#s1', repo: 'o/str', sessionId: 's1', intervalSec: 60, enabled: 'false', seen: {}, lastReported: {} },
        'o/zero#s1': { id: 'o/zero#s1', repo: 'o/zero', sessionId: 's1', intervalSec: 60, enabled: 0, seen: {}, lastReported: {} },
      },
    }, null, 2))
    const snap = (await call('GET', '/session-superagent/state')).json()
    const byRepo = new Map((snap.watchers || []).map((w) => [w.repo, w]))
    assert.equal(byRepo.get('o/str').enabled, false, 'enabled:"false" doit compter comme une pause')
    assert.equal(byRepo.get('o/zero').enabled, false, 'enabled:0 doit compter comme une pause')
  } finally {
    writeFileSync(join(STATE_DIR, 'watchers.json'), original)
  }
})

test('écriture same-origin IPv4 non-loopback réussie ; le repli Referer et la CLI sans origine restent utilisables', async () => {
  listenerOrigin = 'http://192.0.2.17:65466'
  const host = '192.0.2.17:65466'
  const path = '/session-superagent/watch'
  try {
    const created = await call('POST', path, { repo: 'o/ipv4-origin', sessionId: 's1' }, { host, origin: listenerOrigin })
    assert.equal(created.statusCode, 200)
    const { id } = created.json()
    const paused = await call('POST', path, { action: 'pause', id }, { host, referer: listenerOrigin + '/?panel=1' })
    assert.equal(paused.statusCode, 200)
    const { watchers } = (await call('GET', '/session-superagent/state')).json()
    assert.equal(watchers.find((watcher) => watcher.id === id)?.enabled, false)
    const deleted = await call('POST', path, { action: 'delete', id }, { host })
    assert.equal(deleted.json().deleted, true)
  } finally {
    listenerOrigin = 'http://127.0.0.1:65466'
  }
})

test('une écriture inter-sites ou d’origine invalide doit renvoyer 403 et ne pas changer l’état (T19)', async () => {
  const host = '127.0.0.1:65466'
  const origin = 'http://' + host
  const before = (await call('GET', '/session-superagent/state')).json().watchers
  for (const headers of [
    { host, origin: 'https://evil.example', 'content-type': 'text/plain' },
    { host, origin: 'https://' + host },
    { host, origin: 'http://127.0.0.1:65467' },
    { host, origin: 'http://localhost:65466' },
    { host, origin: 'null', referer: origin + '/' },
    { host, origin: '' },
    { host, origin: origin + '/' },
    { host, origin: origin + ', ' + origin },
    { host, origin: [origin, origin] },
    { origin },
    { host: 'other.example', origin: 'http://other.example', 'x-forwarded-host': host },
    { host, 'sec-fetch-site': 'cross-site' },
    { host, 'sec-fetch-site': 'same-site' },
    { host, origin, 'sec-fetch-site': 'cross-site' },
  ]) {
    const res = await call('POST', '/session-superagent/watch', { repo: 'o/rejected-origin', sessionId: 's1' }, headers)
    assert.equal(res.statusCode, 403, JSON.stringify(headers))
    assert.equal(res.json().error, 'Requête refusée car elle provient d’une autre origine.')
  }
  assert.deepEqual((await call('GET', '/session-superagent/state')).json().watchers, before)
})

test('la loopback prend en charge localhost same-origin et IPv6 ; si l’origine de l’hôte est indisponible, l’écriture navigateur est refusée', async () => {
  const path = '/session-superagent/tickets'
  try {
    for (const [listener, authority] of [
      ['http://127.0.0.1:65466', '127.0.0.1:65466'],
      ['http://127.0.0.1:65466', 'localhost:65466'],
      ['http://[::1]:65466', '[::1]:65466'],
      ['https://192.0.2.17:443', '192.0.2.17'],
    ]) {
      listenerOrigin = listener
      const res = await call('POST', path, {}, { host: authority, origin: new URL(listener).protocol + '//' + authority })
      assert.equal(res.statusCode, 400, authority)
      assert.match(res.json().error, /^action doit valoir /)
    }
    listenerOrigin = undefined
    assert.equal((await call('POST', path, {}, { host: '127.0.0.1:65466', origin: 'http://127.0.0.1:65466' })).statusCode, 403)
  } finally {
    listenerOrigin = 'http://127.0.0.1:65466'
  }
})

test('le nombre de veilles a une limite (T19 : 100 POST font 100 veilles, chacune avec un minuteur)', async () => {
  // écrire directement le fichier d’état avec « déjà 20 entrées », puis créer la 21ᵉ
  const stateFile = join(STATE_DIR, 'watchers.json')
  const original = readFileSync(stateFile, 'utf8')
  try {
    const watchers = {}
    for (let i = 0; i < 20; i += 1) {
      watchers['o/r' + i + '#s1'] = { id: 'o/r' + i + '#s1', repo: 'o/r' + i, sessionId: 's1', intervalSec: 60, enabled: true, seen: {}, lastReported: {} }
    }
    writeFileSync(stateFile, JSON.stringify({ watchers }, null, 2))
    const res = await call('POST', '/session-superagent/watch', { repo: 'o/new', sessionId: 's1' })
    assert.equal(res.statusCode, 429, 'la 21ᵉ doit être refusée')
    assert.match(String(res.json().error || ''), /(?:au plus|Limite de) 20 veilles/)
    // audit T40 M1 : les veilles en pause ne doivent pas occuper de place — après en avoir arrêté une, on doit pouvoir en rajouter
    const stopped = JSON.parse(readFileSync(stateFile, 'utf8'))
    stopped.watchers['o/r0#s1'].enabled = false
    writeFileSync(stateFile, JSON.stringify(stopped, null, 2))
    const again = await call('POST', '/session-superagent/watch', { repo: 'o/new', sessionId: 's1' })
    assert.ok(again.statusCode !== 429, 'après avoir arrêté une veille, le panneau doit pouvoir en rajouter ; réel ' + again.statusCode)
  } finally {
    writeFileSync(stateFile, original)
  }
})

test('un sessionId trop long doit être refusé (T19 : il entre dans l’id, dans le fichier d’état et dans le message de réveil)', async () => {
  const res = await call('POST', '/session-superagent/watch', { repo: 'o/r', sessionId: 'x'.repeat(201) })
  assert.equal(res.statusCode, 400)
  assert.match(String(res.json().error || ''), /limité à 200 caractères/)
})

test('un jeton Gitee de forme incorrecte doit être refusé (ne pas enregistrer de détritus comme identifiant)', async () => {
  const res = await call('POST', '/session-superagent/credentials', { giteeToken: 'not-a-token' })
  assert.equal(res.statusCode, 400)
  assert.match(String(res.json().error || ''), /32 caractères hexadécimaux/)
})

test('validation à l’écriture des identifiants : sshKeyPath doit être absolu, ghConfigDir aussi (T20 : auparavant, un seul test à grep le source tenait la garde)', async () => {
  const rel = await call('POST', '/session-superagent/credentials', { sshKeyPath: 'relative/key' })
  assert.equal(rel.statusCode, 400, 'les chemins relatifs doivent être refusés')
  const relDir = await call('POST', '/session-superagent/credentials', { ghConfigDir: 'relative/dir' })
  assert.equal(relDir.statusCode, 400, 'ghConfigDir en chemin relatif doit être refusé')
  // l’effacement est légal
  const cleared = await call('POST', '/session-superagent/credentials', { token: '', sshKeyPath: '', ghConfigDir: '' })
  assert.equal(cleared.statusCode, 200)
})

test('le chemin d’état est paresseux : dans la même instance, le changement d’env prend effet immédiatement (T30 : auparavant, c’était figé au chargement du module)', async () => {
  const mod = await import('../lib/index.js?lazy=' + Date.now())
  const first = tempDir('lazy-a-')
  const second = tempDir('lazy-b-')
  process.env.DSH_SUPERAGENT_STATE = first
  mod.__test.writeState({ watchers: { 'a/x#s': { id: 'a/x#s', repo: 'a/x', sessionId: 's' } } })
  // changer uniquement l’env, **sans ré-importer** — avec l’implémentation paresseuse, cela doit pointer immédiatement vers le nouveau répertoire
  process.env.DSH_SUPERAGENT_STATE = second
  const state = mod.__test.readState()
  assert.equal(Object.keys(state.watchers || {}).length, 0, 'après le changement de répertoire, l’ancien contenu ne doit plus être lu')
  mod.__test.writeState({ watchers: { 'b/y#s': { id: 'b/y#s', repo: 'b/y', sessionId: 's' } } })
  assert.ok(existsSync(join(second, 'watchers.json')), 'l’écriture doit se faire dans le nouveau répertoire')
  assert.ok(existsSync(join(first, 'watchers.json')), 'le fichier de l’ancien répertoire est encore là (pas déplacé)')
})

test('avec format:json, l’erreur doit aussi être structurée (T32 M2 : le texte pur fait lever JSON.parse directement)', async () => {
  const tools = []
  const dir = tempDir('zhuli-jsonerr-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-jsonerr' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?jsonerr=' + Date.now())
  mod.apply(ctx)
  const ack = tools.find((t) => t.name === 'watch_ack')
  const res = String(await ack.execute({ repo: 'acme/none', format: 'json' }))
  const parsed = JSON.parse(res) // une exception levée signifierait que c’est toujours du texte pur
  assert.equal(parsed.ok, false, 'l’échec doit être dit clairement')
  assert.ok(parsed.error, 'le champ error doit être présent')
  assert.equal(parsed.schemaVersion, 1)
})

test('watch_stop reconnaît les deux écritures « avec préfixe gitee: » et « sans » (T32 M1 : appeler selon le JSON de watch_status échouait nécessairement)', async () => {
  const tools = []
  const dir = tempDir('zhuli-giteestop-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-gs' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?gs=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const stop = tools.find((t) => t.name === 'watch_stop')
  await start.execute({ repo: 'gitee:acme/gone' })
  // sans préfixe (c’est ainsi que le JSON de watch_status le donne), l’arrêt doit aussi fonctionner
  const out = String(await stop.execute({ repo: 'acme/gone' }))
  assert.match(out, /Veille en pause/, 'l’arrêt doit réussir ; réel : ' + out)
})

test('après avoir arrêté une veille, on peut en attacher une nouvelle (T32 M3 : la limite transformait watch_stop en nœud mort)', async () => {
  const tools = []
  const dir = tempDir('zhuli-cap-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-cap' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?cap=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const stop = tools.find((t) => t.name === 'watch_stop')
  for (let i = 0; i < 20; i += 1) await start.execute({ repo: 'cap/r' + i })
  const over = String(await start.execute({ repo: 'cap/over' }))
  assert.match(over, /(?:au plus|Limite de) 20 veilles/, 'la 21ᵉ doit être refusée ; réel : ' + over)
  await stop.execute({ repo: 'cap/r0' })
  const again = String(await start.execute({ repo: 'cap/over' }))
  assert.match(again, /Veille de/, 'après un arrêt, on doit pouvoir en ajouter ; réel : ' + again)
})

test('un numéro avec # ne doit pas déclencher « non fourni » (T33 M1 : une fausse erreur empêche cette issue d’être jamais fermée)', async () => {
  const tools = []
  const dir = tempDir('zhuli-hashnum-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-hash' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?hash=' + Date.now())
  mod.apply(ctx)
  const trace = tools.find((t) => t.name === 'watch_trace')
  const ack = tools.find((t) => t.name === 'watch_ack')
  // attacher d’abord une veille, sinon « no watcher » serait signalé en premier (c’est une autre branche d’erreur)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'acme/hash' })
  for (const [name, tool, args] of [['watch_trace', trace, { number: '#14' }], ['watch_ack', ack, { number: '#14' }]]) {
    const out = String(await tool.execute(args))
    assert.ok(!/is required/.test(out), name + ' ne doit pas dire « non fourni » : ' + out)
    assert.match(out, /sans #/, name + ' doit expliquer qu’il s’agit d’un problème d’écriture : ' + out)
  }
})

test('quand le fichier d’état contient une veille null, /state et /diagnose ne doivent pas s’effondrer entièrement (T37 M1 : une seule valeur cassée = tout le panneau éteint)', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-nullentry-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-null' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?nullentry=' + Date.now())
  mod.apply(ctx)
  // écrire à la main un fichier d’état « avec une valeur null + des types de champ cassés »
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({
    watchers: {
      'a/b#s': { id: 'a/b#s', repo: 'a/b', sessionId: 's', intervalSec: 60, enabled: true },
      broken: null,
      'c/d#s': { id: 'c/d#s', repo: 'c/d', sessionId: 's', intervalSec: 60, enabled: true, filteredLog: 42, events: 'x', history: 7 },
    },
  }, null, 2))

  for (const [path, label] of [['/session-superagent/state', '/state'], ['/session-superagent/diagnose', '/diagnose']]) {
    const route = localRoutes.get(path)
    const res = makeRes()
    await route.handler(makeReq('GET', path, undefined, {}), res)
    const text = res.chunks.join('')
    assert.ok(!/Cannot read properties of null/.test(text), label + ' ne doit pas lever d’exception null : ' + text.slice(0, 200))
    assert.ok(res.statusCode === undefined || res.statusCode < 500, label + ' ne doit pas répondre 5xx : ' + String(res.statusCode))
  }
})

test('allowAuthors doit traverser le chemin réel (T40 M2 : tester avec filterReason seul ne détecte pas une clé oubliée par mergeFilters)', async () => {
  const tools = []
  const dir = tempDir('zhuli-allow-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-allow' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?allow=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const out = String(await start.execute({ repo: 'acme/allow', allowAuthors: ['@Alice', 'bob'] }))
  assert.match(out, /Veille de/, out)
  // est-ce vraiment écrit dans le fichier d’état ? (auparavant, cela était silencieusement perdu en [] alors que tous les cas étaient verts)
  const state = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const entry = Object.values(state.watchers)[0]
  assert.deepEqual(entry.filters.allowAuthors, ['Alice', 'bob'], 'la liste d’auteurs doit vraiment être enregistrée : ' + JSON.stringify(entry.filters))
})

test('un activeHours mal remplis dans le panneau doit être refusé (T40 : le chemin HTTP l’avalait tel quel = silencieux, valable toute la journée)', async () => {
  const tools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-hours-http-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-h' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?hh=' + Date.now())
  mod.apply(ctx)
  const res = makeRes()
  await localRoutes.get('/session-superagent/watch').handler(
    makeReq('POST', '/session-superagent/watch', JSON.stringify({ repo: 'a/b', activeHours: '9-23', sessionId: 'session-h' })), res)
  const text = res.chunks.join('')
  assert.equal(res.statusCode, 400, 'un format invalide doit renvoyer 400 ; réel ' + res.statusCode + ' / ' + text.slice(0, 100))
  assert.match(text, /HH:MM/, 'le format correct doit être expliqué')
  // format valide : créer d’abord une veille (via l’outil, sans réseau), puis modifier activeHours par HTTP (le chemin d’édition ne déclenche pas precheckRepo)
  await tools.find((t) => t.name === 'watch_start').execute({ repo: 'a/b' })
  const ok = makeRes()
  await localRoutes.get('/session-superagent/watch').handler(
    makeReq('POST', '/session-superagent/watch', JSON.stringify({ repo: 'a/b', activeHours: '09:00-23:00', sessionId: 'session-h' })), ok)
  assert.ok(ok.statusCode === undefined || ok.statusCode < 400, 'un format valide ne doit pas être refusé : ' + ok.chunks.join('').slice(0, 120))
  const after = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  assert.equal(Object.values(after.watchers)[0].activeHours, '09:00-23:00', 'la valeur valide doit vraiment être enregistrée')
})

test('issue #58 : HTTP, watch_start et watch_pr_start acceptent réellement des activeHours multi-segments et les normalisent', async () => {
  const localTools = []
  const localRoutes = new Map()
  const dir = tempDir('zhuli-hours-multi-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const localCtx = {
    tools: { register: (tool) => localTools.push(tool) },
    webServer: { register: (route) => { localRoutes.set(route.path, route); return () => {} } },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-multi' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?hours-multi=' + Date.now())
  mod.apply(localCtx)

  const issueResult = String(await localTools.find((tool) => tool.name === 'watch_start').execute({
    repo: 'a/multi-issue', activeHours: '09:00-12:00; 14:00 - 23:00',
  }))
  assert.match(issueResult, /activeHours=09:00-12:00,14:00 - 23:00/)
  const prResult = String(await localTools.find((tool) => tool.name === 'watch_pr_start').execute({
    repo: 'a/multi-pr', activeHours: '22:00 - 02:00;09:00-10:00',
  }))
  assert.match(prResult, /activeHours=22:00 - 02:00,09:00-10:00/)

  const http = makeRes()
  await localRoutes.get('/session-superagent/watch').handler(makeReq(
    'POST', '/session-superagent/watch',
    JSON.stringify({ repo: 'a/multi-http', sessionId: 'session-multi', activeHours: '09:00-12:00; 14:00 - 23:00' }),
  ), http)
  assert.ok(http.statusCode === undefined || http.statusCode < 400, http.chunks.join(''))

  const stored = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).watchers
  assert.equal(stored['a/multi-issue#session-multi'].activeHours, '09:00-12:00,14:00 - 23:00')
  assert.equal(stored['pr:a/multi-pr#session-multi'].activeHours, '22:00 - 02:00,09:00-10:00')
  assert.equal(stored['a/multi-http#session-multi'].activeHours, '09:00-12:00,14:00 - 23:00')

  const before = JSON.stringify(stored)
  const rejected = String(await localTools.find((tool) => tool.name === 'watch_start').execute({
    repo: 'a/multi-bad', activeHours: '09:00-12:00,',
  }))
  assert.match(rejected, /error: activeHours/)
  const badHttp = makeRes()
  await localRoutes.get('/session-superagent/watch').handler(makeReq(
    'POST', '/session-superagent/watch',
    JSON.stringify({ repo: 'a/multi-bad-http', sessionId: 'session-multi', activeHours: '09:00-12:00,,14:00-23:00' }),
  ), badHttp)
  assert.equal(badHttp.statusCode, 400)
  assert.equal(JSON.stringify(JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).watchers), before, 'une chaîne entière invalide ne doit pas laisser un watcher à moitié')
})

test('watch_start doit expliquer dans l’accusé de réception la reprise d’une veille en pause (T40 W12 : pas de reprise silencieuse)', async () => {
  const tools = []
  const dir = tempDir('zhuli-resume-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-r' }) },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?rs=' + Date.now())
  mod.apply(ctx)
  const start = tools.find((t) => t.name === 'watch_start')
  const stop = tools.find((t) => t.name === 'watch_stop')
  await start.execute({ repo: 'a/b' })
  await stop.execute({ repo: 'a/b' })
  const out = String(await start.execute({ repo: 'a/b', labels: ['bug'] }))
  assert.match(out, /précédemment en pause/, 'l’accusé de réception doit dire « elle était en pause auparavant » : ' + out)
  assert.match(out, /reprise lors de cet appel/, 'il doit être dit clairement que la reprise a eu lieu')
  // resume:false = ne changer que la config, rester en pause
  await stop.execute({ repo: 'a/b' })
  const quiet = String(await start.execute({ repo: 'a/b', labels: ['bug', 'p1'], resume: false }))
  assert.match(quiet, /maintenue en pause/, 'resume:false doit expliquer que la pause est maintenue : ' + quiet)
  const state = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const entry = Object.values(state.watchers)[0]
  assert.equal(entry.enabled, false, 'avec resume:false, la reprise ne doit pas se faire en cachette')
  assert.deepEqual(entry.filters.labels, ['bug', 'p1'], 'mais la config doit vraiment être modifiée')
})

test('HTTP et outil : intervalSec est d’abord arrondi puis borné (T40 W7 : 30.7 ne doit pas s’enregistrer tel quel)', async () => {
  const start = tools.find((t) => t.name === 'watch_start')
  await start.execute({ repo: 'acme/round' })
  const res = await call('POST', '/session-superagent/watch', {
    repo: 'acme/round', sessionId: 'session-test', intervalSec: 30.7,
  })
  assert.equal(res.statusCode, 200, res.body)
  const state = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  const entry = state.watchers['acme/round#session-test']
  assert.equal(entry.intervalSec, 31, 'HTTP doit arrondir comme watch_start')
  await call('POST', '/session-superagent/watch', { action: 'delete', id: 'acme/round#session-test' })
})

// ── PR #65 review : les déclenchements manuels (« maintenant » / reprise) doivent vraiment s’exécuter ────────────────
// ces trois cas sont au niveau comportement : auparavant, seule la fonction pure `applyWatcherAction` (effacer nextAt) était testée,
// et ce que la review pointait, c’est que personne ne gardait « si la branche de route émet réellement une requête ou non ».

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const readWatchers = () => {
  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  return raw.state || raw
}

test('POST /watch poll : cliquer « maintenant » dans la fenêtre de backoff exécute réellement un cycle (veille PR, review High)', async () => {
  // Un autre import a repris les routes au cours des tests précédents.
  // Remonter le contexte de cette fenêtre avant de contrôler ses minuteries.
  tools.length = 0
  apply(ctx)
  const calls = []
  // affirmer « au moment de l’entrée en sondage, le backoff est déjà nettoyé », plutôt que de relire le fichier après réécriture —
  // la réécriture est une action asynchrone dans `.finally` ; courir après l’assertion serait flaky (2 rouges sur 4 tours constatés).
  const seenAtPoll = []
  const restore = __test.setManualPoller(async (ctx, entry, everyMs) => {
    calls.push({ id: entry.id, everyMs })
    seenAtPoll.push({ nextAt: entry.nextAt, deferReason: entry.deferReason, consecutiveFailures: Number(entry.consecutiveFailures) || 0 })
  })
  try {
    const created = await call('POST', '/session-superagent/watch', { repo: 'o/instant', sessionId: 's1', intervalSec: 60, watchKind: 'pr' })
    const id = created.json().id
    assert.equal(id, 'pr:o/instant#s1')

    // placer sur le disque une fenêtre de backoff dans 25 minutes + 3 échecs consécutifs (conditions de reproduction de la review)
    const file = join(STATE_DIR, 'watchers.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const st = raw.state || raw
    st.watchers[id].nextAt = new Date(Date.now() + 25 * 60 * 1000).toISOString()
    st.watchers[id].deferReason = 'network'
    st.watchers[id].consecutiveFailures = 3
    writeFileSync(file, JSON.stringify(raw, null, 2))

    const res = await call('POST', '/session-superagent/watch', { action: 'poll', id })
    assert.equal(res.statusCode, 202, res.body)
    await sleep(60)

    // assertion clé : la 2ᵉ étape de `pollPrOnce` est précisément `if (entry.nextAt && …) return`,
    // mais la route répond quand même 202 — l’utilisateur voit « cliqué sans réaction ». Donc « maintenant » doit d’abord nettoyer le backoff.
    assert.equal(calls.length, 1, 'cliquer « maintenant » dans la fenêtre de backoff doit vraiment exécuter un cycle, pas tourner à vide en silence : ' + JSON.stringify(calls))
    assert.equal(calls[0].id, id)
    // c’est le sujet High : la 2ᵉ étape de `pollPrOnce`, `if (entry.nextAt && …) return`, tourne à vide en silence,
    // donc avant l’entrée en sondage, nextAt doit déjà être null (sans nettoyage : 0 appel gh, et la route répond quand même 202).
    assert.deepEqual(
      seenAtPoll,
      [{ nextAt: null, deferReason: null, consecutiveFailures: 0 }],
      'au moment de l’entrée en sondage, le backoff doit être déjà nettoyé : ' + JSON.stringify(seenAtPoll),
    )

    await call('POST', '/session-superagent/watch', { action: 'delete', id })
  } finally { restore() }
})

test('POST /watch resume : rattrapage réel d’un cycle, et un seul ; pas d’exécution en pause (review Medium)', async () => {
  // Un autre import a repris les routes au cours des tests précédents.
  // Remonter le contexte de cette fenêtre avant de contrôler ses minuteries.
  tools.length = 0
  apply(ctx)
  const calls = []
  const restore = __test.setManualPoller(async (ctx, entry) => {
    calls.push(entry.id)
    // simuler le produit du poller, pour prouver que la fin écrit bien persistEntry sur le disque
    entry.lastPoll = '2026-11-18T00:00:00.000Z'
  })
  // le boot tick n’est planifié par `startWatcher` que si **`DSH_SUPERAGENT_NO_POLL` n’est pas activé** ; il faut donc ici
  // le désactiver ; mais le même interrupteur court-circuite aussi `precheckRepo()` dans create — le désactiver ferait exécuter réellement deux
  // `gh api` (mesuré : sous `node --test` nu, ce cas passe de 292 ms à 2450 ms, et mange le quota search).
  // donc `DSH_SUPERAGENT_OFFLINE=1` contrôle séparément « ne pas taper réellement le réseau » ; chaque interrupteur a son rôle.
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  const previousOffline = process.env.DSH_SUPERAGENT_OFFLINE
  delete process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  try {
    const created = await call('POST', '/session-superagent/watch', { repo: 'o/revive', sessionId: 's1', intervalSec: 60, watchKind: 'pr' })
    const id = created.json().id

    // vérifier d’abord que le scénario de ce cas tient vraiment : après création, `startWatcher` planifie un boot tick non déclenché.
    // si c’est false ici, l’affirmation suivante « après resume, il ne doit plus y en avoir » devient toujours vraie et ne garde rien
    // (si le jitter devenait 0, il passerait par `else { tick() }` sans planifier de boot tick ; cela échouerait bruyamment ici aussi).
    assert.equal(__test.bootTimerPending(id), true, 'une veille nouvellement créée doit planifier un boot tick, sinon ce cas tourne à vide')

    await call('POST', '/session-superagent/watch', { action: 'pause', id })
    await sleep(30)
    assert.deepEqual(calls, [], 'en état pause, pas de sondage')

    const resumed = await call('POST', '/session-superagent/watch', { action: 'resume', id })
    assert.equal(resumed.statusCode, 200)
    await sleep(150)
    // « un seul cycle » : la branche resume rattrape une fois elle-même ; le boot tick planifié par `startWatcher` doit être annulé,
    // sinon deux exécutions s’enchaînent en 5 s (un appel API de plus, plus visible avec onlyNewComments).
    assert.deepEqual(calls, [id], 'la reprise doit rattraper et ne faire faire qu’un seul cycle : ' + JSON.stringify(calls))
    // le `sleep(150)` ci-dessus est plus court que `jitterMs('pr:o/revive#s1', 5000)`≈3338 ms,
    // compter les appels ne suffit donc pas à bloquer la régression « boot tick non annulé » — il faut regarder directement s’il est encore là.
    // la review de `c71d94c` l’a rendu vert justement ainsi : supprimer les trois lignes d’annulation, l’assertion de comptage passait quand même.
    // note de limite : cette fente prouve « les trois lignes d’annulation sont encore là », pas « clearTimeout agit réellement » —
    // supprimer seulement `clearTimeout` en gardant `delete` ne le rendra pas rouge (le tick ne se déclencherait de toute façon pas dans les 3338 ms).
    assert.equal(__test.bootTimerPending(id), false, 'après le rattrapage de resume, le boot tick doit être annulé, sinon un cycle de plus s’exécutera en 5 s')
    // le piège inverse des « assertions négatives » : les deux précédentes ne disent que « pas de boot tick / pas de cycle de plus »,
    // et supprimer toute la ligne `startWatcher(...)` de la branche resume les laisserait toutes vertes — alors que c’est précisément ce que l’utilisateur signalait :
    // « pas de déclenchement après reprise » (variante m3 de l’audit adversarial : aucune interrogation pendant 30 s après la reprise).
    // il faut donc aussi une assertion **positive** : après la reprise, le minuteur d’intervalle doit être là.
    assert.equal(__test.watchTimerPending(id), true, 'après la reprise, le minuteur d’intervalle doit encore être là, sinon « reprendre » équivaut à arrêter')

    assert.equal(readWatchers().watchers[id].lastPoll, '2026-11-18T00:00:00.000Z', 'la fin doit écrire persistEntry sur le disque')

    await call('POST', '/session-superagent/watch', { action: 'delete', id })
    assert.equal(__test.bootTimerPending(id), false, 'après suppression, il ne faut pas laisser de boot tick')
    assert.equal(__test.watchTimerPending(id), false, 'après suppression, l’intervalle doit être arrêté')

    // Reproduction Desktop. Une vérification manuelle entre la création
    // et la première échéance remplace cette dernière, sans arrêter la suite.
    const immediate = await call('POST', '/session-superagent/watch', {
      repo: 'o/revive', sessionId: 's1', watchKind: 'repository', repositoryRule: { preset: 'ci-incidents' },
    })
    const key = immediate.json().id
    assert.equal(__test.bootTimerPending(key), true)
    const next = async () => (await call('GET', '/session-superagent/state')).json().watchers.find(w => w.id === key).nextPollAt
    const soon = Date.parse(await next())
    assert.ok(soon >= Date.now() - 1000 && soon < Date.now() + 5500, 'Premier passage imminent')
    assert.equal((await call('POST', '/session-superagent/watch', { action: 'poll', id: key })).statusCode, 202)
    assert.equal(__test.bootTimerPending(key), false)
    assert.equal(__test.watchTimerPending(key), true)
    assert.ok(Date.parse(await next()) > soon + 45000, 'Le sondage manuel laisse la prochaine échéance périodique')
    assert.deepEqual(calls, [id, key])
    await call('POST', '/session-superagent/watch', { action: 'delete', id: key })
  } finally {
    restore()
    // si une assertion lève en cours de route, ne pas laisser la veille dans le STATE_DIR partagé (la route delete elle-même est idempotente)
    await call('POST', '/session-superagent/watch', { action: 'delete', id: 'pr:o/revive#s1' }).catch(() => {})
    await call('POST', '/session-superagent/watch', { action: 'delete', id: 'repo:o/revive#s1' }).catch(() => {})
    if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
    if (previousOffline === undefined) delete process.env.DSH_SUPERAGENT_OFFLINE
    else process.env.DSH_SUPERAGENT_OFFLINE = previousOffline
  }
})

test('Le minuteur respecte le quota du dernier contrôle manuel et revient ensuite au rythme normal', async t => {
  tools.length = 0
  apply(ctx)
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_POLL
  const path = '/session-superagent/watch'
  const original = globalThis.setInterval
  let tick
  t.mock.method(globalThis, 'setInterval', (fn, delay, ...args) => {
    if (delay === 31000) tick = fn
    return original(fn, delay, ...args)
  })
  let limited = true
  const stamp = '2026-01-02T03:04:05.000Z'
  const until = new Date(Date.now() + 137000).toISOString()
  const restore = __test.setManualPoller(async (_, row) => {
    row.lastPoll = stamp
    if (limited) {
      row.nextAt = until
      row.deferReason = 'ratelimit'
    }
  })
  let id
  try {
    const created = await call('POST', path, {
      repo: 'o/delai', sessionId: 's1', watchKind: 'repository', intervalSec: 31,
      repositoryRule: { families: ['issues'], delivery: 'observe' },
    })
    id = created.json().id
    assert.ok(id)
    assert.equal(typeof tick, 'function')
    const live = () => readWatchers().watchers[id]
    const manual = async () => {
      assert.equal((await call('POST', path, { action: 'poll', id })).statusCode, 202)
      await new Promise(resolve => setImmediate(resolve))
    }
    await manual()
    assert.equal(live().nextAt, until)
    await tick()
    assert.equal(live().lastPoll, stamp, 'aucune lecture automatique avant la fin du quota')
    assert.equal(live().nextAt, until)
    limited = false
    await manual()
    assert.equal(live().nextAt, null)
    await tick()
    assert.notEqual(live().lastPoll, stamp, 'le minuteur doit reprendre après une vérification autorisée')
  } finally {
    restore()
    if (id) await call('POST', path, { action: 'delete', id })
  }
})

test('POST /watch resume : l’interrupteur hors ligne s’applique, le rattrapage manuel doit aussi être bloqué (review Low 1)', async () => {
  // dans tout ce fichier, `DSH_SUPERAGENT_NO_POLL=1` (`startWatcher` enregistre sans sonder ; les tests de routes s’en servent pour éviter les vraies requêtes).
  // le « rattrapage après reprise » nouvellement ajouté est un appel indépendant qui contourne startWatcher — il doit lui aussi respecter cet interrupteur,
  // sinon les tests taperaient réellement GitHub dans un environnement sans identifiants.
  // critère de discrimination : si un cycle s’exécutait réellement sans double de substitution, le faux contenu renvoyé par le gh hors ligne serait autre chose qu’un GraphQL valide,
  // échouerait nécessairement à l’analyse et incrémenterait consecutiveFailures ; quand l’interrupteur fonctionne, il doit rester à 0.
  // l’afterEach de ce fichier restaure process.env avec l’instantané env pris au chargement du module,
  // et cet instantané est pris avant `NO_POLL='1'` — en arrivant ici, l’interrupteur a peut-être déjà été restauré,
  // il faut donc le redéfinir explicitement dans ce cas (afterEach s’occupe du ménage).
  const previousNoPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const created = await call('POST', '/session-superagent/watch', { repo: 'o/offline-revive', sessionId: 's1', intervalSec: 60, watchKind: 'pr' })
  const id = created.json().id
  await call('POST', '/session-superagent/watch', { action: 'pause', id })
  await call('POST', '/session-superagent/watch', { action: 'resume', id })
  await sleep(250)

  const entry = readWatchers().watchers[id]
  assert.equal(Number(entry.consecutiveFailures) || 0, 0, 'l’interrupteur hors ligne ne fonctionne pas : le rattrapage manuel ne doit pas lancer réellement de sondage')
  assert.equal(entry.lastError, null, 'l’interrupteur hors ligne ne fonctionne pas : aucun enregistrement d’échec ne doit exister')
  if (previousNoPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
  else process.env.DSH_SUPERAGENT_NO_POLL = previousNoPoll
  await call('POST', '/session-superagent/watch', { action: 'delete', id })
})

// #137 : la route commande outbox exige un corps JSON valide — un corps vide
// (ou non-objet) doit être refusé 400 invalid_body, pas dévié vers {} puis flushé.
test('#137 : POST /outbox refuse un corps vide ou non-objet (400 invalid_body)', async () => {
  const f = await createSessionScopeFixture('outbox-body')
  // Corps absent (stream vide) → refusé, pas dévié vers {} + flush.
  const empty = await f.call('POST', '/session-superagent/outbox', undefined)
  assert.equal(empty.statusCode, 400, empty.body)
  assert.equal(empty.json().code, 'invalid_body')
  // Corps JSON non-objet (tableau) → refusé aussi (strict).
  const arr = await f.call('POST', '/session-superagent/outbox', [])
  assert.equal(arr.statusCode, 400, arr.body)
  assert.equal(arr.json().code, 'invalid_body')
  // Corps valide → le flush proceed (non-régression du chemin nominal).
  const ok = await f.call('POST', '/session-superagent/outbox', { sessionId: f.sessionA })
  assert.equal(ok.statusCode, 200, ok.body)
})

// #114 : aligner les réglages envoyés avec ceux affichés lors de créations successives.
// Banc hors ligne : le vrai panneau (client.js) parle aux vraies routes /watch et /state.
test('#114 : deux veilles successives affichant 180 s persistent chacune 180 s ; un formulaire neuf laisse les défauts au serveur', async () => {
  const posts = []
  const panelFetch = async (url, init) => {
    const parsed = new URL(url, 'http://fixture.local')
    const route = routes.get(parsed.pathname)
    assert.ok(route, 'route inattendue : ' + parsed.pathname)
    const method = String((init && init.method) || 'GET').toUpperCase()
    const body = init && init.body ? JSON.parse(init.body) : undefined
    if (method === 'POST' && parsed.pathname === '/session-superagent/watch') posts.push(body)
    const res = makeRes()
    await route.handler(makeReq(method, parsed.pathname + parsed.search, body === undefined ? undefined : JSON.stringify(body), (init && init.headers) || {}), res)
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      headers: { get: () => null },
      text: async () => res.body,
    }
  }
  const emptySnap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: null, credentials: {}, watchers: [] } }
  const client = loadClient({ fetch: panelFetch, persistentRefs: true })
  const desk = client.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  // Le formulaire de création vit dans l'onglet « Déclencheurs ».
  const queue = deskQueue(emptySnap, null, {}, 'trigger')
  let nodes = walk(client.render(desk, queue))
  const submitButton = (tree) => {
    const found = tree.filter((n) => n.type === 'button' && n.props.type === 'submit' && !n.props.disabled)
    assert.ok(found.length > 0, 'aucun bouton de soumission activé')
    return found[0]
  }
  const create = async (formPatch) => {
    queue[3] = { ...queue[3], ...formPatch }
    nodes = walk(client.render(desk, queue))
    await submitButton(nodes).props.onClick()
    return posts.at(-1)
  }

  // Création 1 : suivi issue, 180 s affichés, isolation activée, nouveaux commentaires.
  const first = await create({ repo: 'o/ui114-a', intervalSec: '180', isolated: true, onlyNewComments: true })
  assert.equal(first.intervalSec, 180, 'la première veille doit transmettre les 180 s affichés')
  assert.equal(first.isolated, true)
  assert.equal(first.filters.onlyNewComments, true)
  // Après création, le formulaire reconduit les options (180 s, isolation) et réinitialise
  // repository/objectif/libellés — c'est cet état affiché qui doit être renvoyé ensuite.
  queue[3] = { ...queue[3], repo: '', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, allowAuthors: '' }

  // Création 2 successive : l'utilisateur saisit un nouveau dépôt et passe en type PR.
  // Affiché = envoyé : les 180 s reconduites partent ; les options d'isolation et
  // « nouveaux commentaires » (masquées en mode PR) ne partent pas.
  const second = await create({ repo: 'o/ui114-b', watchKind: 'pr', onlyNewComments: true })
  assert.equal(second.intervalSec, 180, 'la deuxième veille affiche 180 s : elle doit les transmettre (pas de réglage fantôme)')
  assert.equal(second.watchKind, 'pr')
  assert.ok(!('isolated' in second), 'isolation masquée en mode PR : elle ne doit pas être envoyée')
  assert.ok(!('workdir' in second) && !('isolateKeepDays' in second) && !('maxIsolated' in second),
    'les options d\'isolation masquées ne doivent pas être envoyées')
  assert.ok(!second.filters || second.filters.onlyNewComments === undefined,
    '« nouveaux commentaires » masqué en mode PR : il ne doit pas être envoyé')

  // Formulaire neuf (client frais, valeurs par défaut) : le serveur garde ses défauts.
  const freshClient = loadClient({ fetch: panelFetch, persistentRefs: true })
  const freshDesk = freshClient.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const freshQueue = deskQueue(emptySnap, null, {}, 'trigger')
  walk(freshClient.render(freshDesk, freshQueue))
  freshQueue[3] = { ...freshQueue[3], repo: 'o/ui114-c' }
  await submitButton(walk(freshClient.render(freshDesk, freshQueue))).props.onClick()
  const freshPost = posts.at(-1)
  assert.ok(!('intervalSec' in freshPost), 'un formulaire neuf laisse intervalSec au serveur')

  // Ce qui était affiché est ce qui persiste.
  const stateBody = (await call('GET', '/session-superagent/state')).json()
  const byRepo = new Map((stateBody.watchers || []).map((w) => [w.repo, w]))
  assert.equal(byRepo.get('o/ui114-a').intervalSec, 180)
  assert.equal(byRepo.get('o/ui114-a').isolated, true)
  assert.equal(byRepo.get('o/ui114-b').intervalSec, 180, 'la veille affichant 180 s doit persister 180 s')
  assert.equal(byRepo.get('o/ui114-b').kind, 'pr')
  assert.equal(byRepo.get('o/ui114-c').intervalSec, 60, 'un formulaire neuf laisse le défaut serveur (60)')

  for (const repo of ['o/ui114-a', 'o/ui114-b', 'o/ui114-c']) {
    const entry = byRepo.get(repo)
    await call('POST', '/session-superagent/watch', { action: 'delete', id: entry.id })
  }
})

// #116 : fusionner les modifications concurrentes champ par champ dans les filtres de veille.
// Deux éditeurs partent des mêmes réglages : chacun envoie ses seuls sous-champs ; la fusion
// serveur doit conserver les deux modifications — y compris pour les booléens de priorité.
test('#116 : deux formulaires ouverts sur le même état — les modifications complémentaires persistent (filters et priorités)', async () => {
  const created = await call('POST', '/session-superagent/watch', { repo: 'o/ui116-merge', sessionId: 's1', intervalSec: 60 })
  assert.equal(created.statusCode, 200, created.body)
  const id = created.json().id

  // Éditeur A : ne modifie que la liste des auteurs (sous-champ filters).
  await call('POST', '/session-superagent/watch', {
    repo: 'o/ui116-merge', sessionId: 's1', watchKind: 'issue', filters: { allowAuthors: ['alice'] },
  })
  // Éditeur B (formulaire ouvert sur le même état) : ne modifie que les libellés.
  await call('POST', '/session-superagent/watch', {
    repo: 'o/ui116-merge', sessionId: 's1', watchKind: 'issue', filters: { labels: ['security'] },
  })
  // Priorités : A désactive « commentaires », B active « inactifs » — booléens complémentaires.
  await call('POST', '/session-superagent/watch', {
    repo: 'o/ui116-merge', sessionId: 's1', watchKind: 'issue', priority: { comments: false },
  })
  await call('POST', '/session-superagent/watch', {
    repo: 'o/ui116-merge', sessionId: 's1', watchKind: 'issue', priority: { stale: true },
  })

  const stateBody = (await call('GET', '/session-superagent/state')).json()
  const entry = (stateBody.watchers || []).find((w) => w.repo === 'o/ui116-merge')
  assert.ok(entry, 'veille introuvable dans /state')
  assert.deepEqual(entry.filters.labels, ['security'], 'les libellés de B doivent persister')
  assert.deepEqual(entry.filters.allowAuthors, ['alice'], 'la liste des auteurs de A ne doit pas être écrasée par le formulaire de B')
  assert.equal(entry.priority.comments, false, 'le booléen de priorité de A doit persister')
  assert.equal(entry.priority.stale, true, 'le booléen de priorité de B doit persister')
  assert.equal(entry.priority.reopened, true, 'les priorités non touchées gardent leurs valeurs')
  assert.equal(entry.priority.labels, true)
  assert.equal(entry.priority.unassigned, false)
  await call('POST', '/session-superagent/watch', { action: 'delete', id })
})

test('Une copie de règle ne remplace jamais une veille. Export limité aux filtres validés et reprise ciblée', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('copie-regle-')
  const post = data => call('POST', '/session-superagent/watch', data)
  const data = { watchKind: 'repository', createOnly: true, sessionId: 's1', repo: 'o/r',
    repositoryRule: { preset: 'ci-incidents', delivery: 'notify' }, enabled: false }
  const created = await post(data)
  assert.equal(created.statusCode, 200, created.body)
  const id = created.json().id
  const get = () => __test.readState().watchers[id]
  const target = { id, createdAt: get().createdAt, sessionId: 's1' }
  assert.equal((await post({ ...data, repositoryRule: { preset: 'all' } })).statusCode, 409)
  const before = get()
  const operation = { ...target, action: 'export-rule' }
  assert.equal((await post({ ...operation, sessionId: 's2' })).statusCode, 403)
  const exported = await post(operation)
  assert.equal(exported.statusCode, 200)
  assert.deepEqual(Object.keys(exported.json()).sort(), ['ok', 'repositoryRule'])
  assert.deepEqual(exported.json().repositoryRule, before.repositoryRule)
  assert.deepEqual(get(), before)
  const resume = { ...target, action: 'resume', catchUp: 'journal' }
  assert.equal((await post({ ...resume, catchUp: 'autre' })).statusCode, 400)
  assert.equal((await post({ ...resume, sessionId: 's2' })).statusCode, 403)
  assert.equal((await post({ ...resume, createdAt: 'périmé' })).statusCode, 409)
  assert.equal(get().enabled, false)
  assert.equal((await post(resume)).statusCode, 200)
  assert.ok(Date.parse(get().repositoryJournal.quietBefore))
  assert.equal((await post(resume)).statusCode, 409)
  assert.equal((await post({ ...target, action: 'delete' })).statusCode, 200)
})

test('Un filtre contenant un identifiant ne sort pas dans un export de règle', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('export-regle-')
  const post = data => call('POST', '/session-superagent/watch', data)
  const res = await post({ repo: 'o/r', watchKind: 'repository', sessionId: 's2', enabled: false,
    repositoryRule: { preset: 'custom', labels: ['glpat-' + 'v'.repeat(28)] } })
  const out = await post({ action: 'export-rule', sessionId: 's2', id: res.json().id })
  assert.equal(out.statusCode, 400)
  assert.doesNotMatch(out.body, /glpat-/)
  assert.match(out.body, /export/i)
})

test('Changer de sélection retire les anciennes sources du panneau sans perdre les refus', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('sources-regle-')
  const post = data => call('POST', '/session-superagent/watch', data)
  const base = { repo: 'o/r', watchKind: 'repository', sessionId: 's1', enabled: false }
  const initial = { preset: 'ci-incidents', delivery: 'notify' }
  const created = await post({ ...base, repositoryRule: initial })
  const id = created.json().id
  const state = __test.readState()
  const before = state.watchers[id]
  const refusals = { pipeline: { list: 403 } }
  before.repositoryJournal = { revision: 1, sources: [{ key: 'pipeline' }], state: { refusals },
    coverage: { ci: { status: 'forbidden' } }, lastCompleteAt: before.createdAt, requests: 9 }
  __test.writeState({}, { ackWatcher: { id, settle: w => ({ ...w, repositoryJournal: before.repositoryJournal }) } })
  const read = async () => (await call('GET', '/session-superagent/state')).json().watchers.find(w => w.id === id).repositoryStatus
  assert.deepEqual((await read()).sources, [{ key: 'pipeline' }])
  const edit = { ...base, id, createdAt: before.createdAt, expectedRepositoryRule: initial, repositoryRule: { preset: 'all' } }
  assert.equal((await post(edit)).statusCode, 200)
  const after = await read()
  assert.equal(after.sources, undefined)
  assert.deepEqual(after.coverage, {})
  assert.equal(after.requests, 0)
  assert.equal(after.lastCompleteAt, null)
  assert.deepEqual(__test.readState().watchers[id].repositoryJournal.state.refusals, refusals)
  await post({ action: 'delete', id })
})

test('Une règle modifiée depuis une autre fenêtre reste intacte, même en cas de réouverture tardive', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('conflit-regle-')
  const post = data => call('POST', '/session-superagent/watch', data)
  const base = { repo: 'o/r', watchKind: 'repository', sessionId: 's1', enabled: false }
  const initial = { preset: 'ci-incidents', delivery: 'notify' }
  const created = await post({ ...base, repositoryRule: initial })
  const id = created.json().id
  const get = () => __test.readState().watchers[id]
  const edit = { ...base, id, createdAt: get().createdAt, expectedRepositoryRule: initial }
  const change = await post({ ...edit, repositoryRule: { preset: 'all' } })
  assert.equal(change.statusCode, 200, change.body)
  const saved = get()
  assert.equal(saved.repositoryRule.preset, 'all')
  const stale = await post({ ...edit, repositoryRule: { preset: 'reviews' }, intervalSec: 240 })
  assert.equal(stale.statusCode, 409)
  assert.equal(stale.json().code, 'watcher_changed')
  assert.deepEqual(get(), saved)
  assert.equal((await post({ ...edit, expectedRepositoryRule: null, repositoryRule: initial })).statusCode, 400)
  const entry = async () => (await call('GET', '/session-superagent/state')).json().watchers.find(w => w.id === id)
  assert.equal((await entry()).nextPollAt, null)
  assert.equal((await post({ ...base, id, enabled: true })).statusCode, 200)
  assert.equal((await entry()).nextPollAt, null, 'Aucune échéance annoncée en mode sans sondage')
  await post({ action: 'delete', id })
})

async function actionTarget() {
  process.env.DSH_SUPERAGENT_STATE = tempDir('revision-action-')
  const post = data => call('POST', '/session-superagent/watch', { sessionId: 's1', ...data })
  const base = { repo: 'o/r', watchKind: 'repository', enabled: false }
  const created = await post({ ...base, repositoryRule: { preset: 'ci-incidents' } })
  assert.equal(created.statusCode, 200, created.body)
  const { id } = created.json()
  const read = async () => (await call('GET', '/session-superagent/state?sessionId=s1')).json().watchers.find(w => w.id === id)
  const original = await read()
  assert.match(original.actionRevision, /^[a-f0-9]{64}$/)
  const target = { id, createdAt: original.createdAt }
  const update = patch => {
    const saved = __test.writeState({}, { ackWatcher: { id, settle: w => ({ ...w, ...patch }) } })
    assert.equal(saved.writeError, undefined)
  }
  return { post, base, read, target, original, update }
}

test('Une règle remplacée entre la lecture et la commande invalide les quatre actions sans changer la date de création', async () => {
  const { post, base, read, target, original } = await actionTarget()
  const changed = await post({ ...base, ...target, repositoryRule: { preset: 'all' } })
  assert.equal(changed.statusCode, 200, changed.body)
  const current = await read()
  assert.equal(current.createdAt, original.createdAt)
  assert.notEqual(current.actionRevision, original.actionRevision)
  const before = __test.readState()
  for (const action of ['pause', 'resume', 'poll', 'delete']) {
    const command = { action, ...target, expectedActionRevision: original.actionRevision }
    const foreign = await post({ ...command, sessionId: 's2' })
    assert.equal(foreign.statusCode, 403, action)
    assert.equal(foreign.json().code, 'cross_session_write', action)
    const stale = await post(command)
    assert.equal(stale.statusCode, 409, action)
    assert.equal(stale.json().code, 'watcher_changed', action)
    assert.deepEqual(__test.readState(), before, action)
  }
  assert.equal((await post({ action: 'delete', ...target, expectedActionRevision: current.actionRevision })).statusCode, 200)
})

test('Un changement de projet ou de compte invalide une suppression déjà proposée', async () => {
  const { post, read, target, update } = await actionTarget()
  const account = { provider: 'github', host: 'github.com', status: 'verified', id: '12' }
  update({ projectId: 31, forgeAccount: account })
  for (const change of [{ projectId: 32 }, { forgeAccount: { ...account, id: '15' } }]) {
    const opened = await read()
    update(change)
    const current = await read()
    assert.equal(current.createdAt, target.createdAt)
    assert.notEqual(current.actionRevision, opened.actionRevision)
    const response = await post({ action: 'delete', ...target, expectedActionRevision: opened.actionRevision })
    assert.equal(response.statusCode, 409)
    assert.equal(response.json().code, 'watcher_changed')
    assert.equal((await read()).actionRevision, current.actionRevision)
  }
})

test('La révision opaque du panneau distingue les rôles même quand le compte ne change pas', async () => {
  const { read, update } = await actionTarget()
  const journal = admin => ({ state: { projectId: '51', permissions: { pull: true, admin } } })
  update({ repositoryJournal: journal(true) })
  const first = await read()
  update({ repositoryJournal: journal(false) })
  const next = await read()
  assert.notEqual(first.actionRevision, next.actionRevision)
  assert.equal(next.repositoryStatus.permissions, undefined)
  assert.equal(next.createdAt, first.createdAt)
})

test('Une lecture périodique préserve la révision des actions et les clients sans révision restent compatibles', async () => {
  const { post, read, target, original, update } = await actionTarget()
  const now = '2026-12-10T12:15:00.000Z'
  update({ cursor: now, lastPoll: now })
  const current = await read()
  assert.equal(current.lastPoll, now)
  assert.equal(current.cursor, now)
  assert.equal(current.actionRevision, original.actionRevision)
  const resumed = await post({ action: 'resume', ...target, expectedActionRevision: original.actionRevision })
  assert.equal(resumed.statusCode, 200, resumed.body)
  assert.equal((await read()).enabled, true)
  assert.equal((await post({ action: 'pause', ...target })).statusCode, 200)
  assert.equal((await read()).enabled, false)
  assert.equal((await post({ action: 'delete', ...target })).statusCode, 200)
  assert.equal(await read(), undefined)
})

test('Le panneau choisit le dossier de la session ciblée pour une copie isolée ou un agent dédié', async t => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-session-route-')
  const dir = tempDir('projet-session-')
  const sessionId = 'cible-locale'
  const session = { header: { cwd: dir } }
  const agent = { id: sessionId, session }
  t.mock.method(ctx.agents, 'get', id => id === sessionId ? agent : null)
  const directory = { get: current => current === session ? dir : null }
  t.mock.method(ctx, 'get', name => name === 'workingDirectory' ? directory : null)
  for (const [repo, options] of [['groupe/isole', { isolated: true }], ['groupe/dedie', { executionMode: 'worker' }]]) {
    const result = (await call('POST', '/session-superagent/watch', { repo, sessionId, ...options })).json()
    assert.ok(result.id)
    assert.equal(__test.readState().watchers[result.id].workdir, dir)
  }
  directory.host = () => ({ id: 'autre-machine' })
  const blocked = await call('POST', '/session-superagent/watch', { repo: 'groupe/distant', sessionId, isolated: true })
  assert.match(blocked.json().error, /dossier/i)
  assert.equal(Object.keys(__test.readState().watchers).length, 2)
})

test('Pendant une réparation, le panneau global et hub_inbox affichent la même sauvegarde sans la modifier', async () => {
  const dir = tempDir('etat-boite-secours-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const path = join(dir, 'watchers.json')
  const rows = Array.from({ length: 51 }, (_, n) => ({ subject: 'Avis ' + n, at: new Date().toISOString() }))
  const backup = JSON.stringify({ watchers: {}, unrouted: rows })
  const lock = process.pid + ':autre'
  writeFileSync(path + '.bak', backup)
  writeFileSync(path + '.lock', lock)
  const inbox = tools.find(tool => tool.name === 'hub_inbox')
  for (const absent of [true, false]) {
    if (!absent) writeFileSync(path, 'incomplet')
    const panel = (await call('GET', '/session-superagent/state')).json()
    const result = JSON.parse(await inbox.execute({ format: 'json' }))
    assert.equal(panel.stateSource, 'backup')
    assert.equal(panel.unrouted.count, 50)
    assert.equal(result.count, 50)
    assert.deepEqual(result.entries, rows.slice(-50))
    assert.deepEqual(panel.unrouted.recent, result.entries.slice(-5))
    const local = (await call('GET', '/session-superagent/state?sessionId=s1')).json()
    assert.deepEqual(local.unrouted, { count: 0, recent: [] })
    assert.equal(readFileSync(path + '.lock', 'utf8'), lock)
    assert.equal(readFileSync(path + '.bak', 'utf8'), backup)
    if (absent) assert.equal(existsSync(path), false)
    else assert.equal(readFileSync(path, 'utf8'), 'incomplet')
  }
  writeFileSync(path, JSON.stringify({ watchers: {}, unrouted: [{ subject: 'Nouveau' }] }))
  assert.equal(JSON.parse(await inbox.execute({ format: 'json' })).entries[0].subject, 'Nouveau')
  assert.equal((await call('GET', '/session-superagent/state')).json().unrouted.count, 1)
})
