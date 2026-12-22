import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { gateDisplayRules } from '../packages/dsh-gate/lib/display-fr.js'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { describeToolFr } from '../lib/tool-descriptions-fr.js'
import { serverCopy, MISSING_FRENCH } from '../lib/server-copy.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('dsh-fr-server-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '5'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('server-fr.test.mjs')

const { apply, Config, resolveBrandConfig, __test } = await import('../lib/index.js')
const { classifyGhError } = await import('../lib/gh-format.js')

function mount(options, withRoutes = false) {
  const tools = new Map()
  const routes = new Map()
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool) } },
    agents: { currentInitiator: () => ({ id: 'fr-session' }), get: () => null },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
  if (withRoutes) ctx.webServer = { register(route) { routes.set(route.path, route); return () => {} } }
  apply(ctx, options)
  return { tools, routes, ctx }
}

test('Les descriptions d’outils françaises couvrent chaque outil et chaque paramètre enregistrés sans changer les types du schéma', async () => {
  const options = { locale: 'fr_CA', defaultAckLabel: 'étiquette-{0}' }
  const baseline = mount({}).tools
  const french = mount(options).tools
  assert.deepEqual([...french.keys()], [...baseline.keys()])
  for (const [name, tool] of french) {
    const source = baseline.get(name)
    const fr = describeToolFr(name, resolveBrandConfig(options))
    assert.ok(fr, name)
    assert.equal(tool.description, fr.description)
    assert.doesNotMatch(source.description, /\p{Script=Han}/u)
    assert.deepEqual(tool.parameters.required, source.parameters.required)
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), Object.keys(source.parameters.properties).sort())
    for (const [key, spec] of Object.entries(tool.parameters.properties)) {
      assert.deepEqual(spec.type, source.parameters.properties[key].type, name + '.' + key)
      if (source.parameters.properties[key].description) {
        assert.ok(fr.parameters[key], name + '.' + key)
        assert.equal(spec.description, fr.parameters[key])
      }
    }
  }
  assert.match(french.get('watch_ack').parameters.properties.label.description, /étiquette-\{0\}/)
  assert.match(Config.dict.locale.meta.description.fr, /français/)
})

test('La langue d’affichage des outils survit au fonctionnement headless et préserve les valeurs brutes et les reçus JSON', async () => {
  const zh = mount({ locale: 'zh' }).tools
  const fr = mount({ locale: 'fr-FR' }).tools
  for (const [name, args, expected] of [
    ['watch_status', {}, '(Aucune veille)'],
    ['watch_pr_status', {}, '(Aucune veille de PR)'],
    ['github', {}, '[error: paramètre obligatoire manquant : "path"]'],
    ['watch_pr_ack', { pr: -1 }, '[error: pr doit être un entier positif.]'],
    ['watch_trace', { number: 12, repo: 'exemple-{0}-$&' }, 'Aucune veille ne suit exemple-{0}-$&.'],
    ['hub_inbox', {}, 'La boîte de réception est vide.'],
    ['session_create', { repo: 'a/b', workdir: 'relative' }, 'workdir doit être un chemin absolu'],
    ['watch_doctor', { repo: 'a/b' }, 'Aucune veille configurée'],
  ]) {
    const result = await fr.get(name).execute(args)
    assert.ok(result.includes(expected), name + ': ' + result)
    if (name !== 'github') {
      const structured = { ...args, format: 'json' }
      assert.equal(await fr.get(name).execute(structured), await zh.get(name).execute(structured), name + ' JSON')
    }
  }
  const hint = classifyGhError('HTTP 401', serverCopy('fr'))
  assert.match(hint.hint, /Authentification gh expirée/)
  assert.equal(hint.kind, 'auth')
  assert.equal(hint.short, 'HTTP 401')
})

test('L’état français est disponible avant l’existence d’un veilleur ou d’un enregistrement modulaire', async () => {
  const { routes } = mount({ locale: 'fr-FR' }, true)
  const route = routes.get('/session-superagent/state')
  const res = { statusCode: 0, setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await route.handler({ method: 'GET', url: '/session-superagent/state', headers: {} }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.locale, 'fr')
  assert.equal(res.body.modular.locale, 'fr')
  assert.deepEqual(res.body.watchers, [])
  assert.equal(res.body.triageSignals[0].label, 'Réouverture')
  const diagnostic = routes.get('/session-superagent/diagnose')
  await diagnostic.handler({ method: 'GET', url: '/session-superagent/diagnose', headers: {} }, res)
  assert.match(res.body.text, /Veilles configurées : 0/)
  assert.doesNotMatch(res.body.text, /[\p{Script=Han}]/u)
})

test('session_create traduit le refus de résolution dans le texte et le reçu JSON sans déclencher de création', async () => {
  const { ctx, tools } = mount({ locale: 'fr-CA' })
  let creations = 0
  const create = () => { creations++ }
  ctx.workspaceRegistry = { create }
  ctx.sessionController = {
    create,
    resolveAgent() { throw Object.assign(new Error('Permission denied PriveTemoin'), { code: 'EACCES' }) },
  }
  const args = { repo: 'exemple/test', workdir: '/exemple' }
  const tool = tools.get('session_create')
  const text = await tool.execute(args)
  const receipt = JSON.parse(await tool.execute({ ...args, format: 'json' }))
  assert.equal(receipt.schemaVersion, 1)
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'resolve-threw')
  assert.match(receipt.reason, /recherche de session.*accès refusé/i)
  assert.ok(text.includes(receipt.reason))
  assert.doesNotMatch(text + JSON.stringify(receipt), /Permission denied|PriveTemoin/)
  assert.equal(creations, 0)
})

test('La précédence des langues de la CLI et les compteurs utilisent les chemins état-manquant et sonde-échouée', () => {
  const cli = fileURLToPath(new URL('../bin/check.mjs', import.meta.url))
  const env = {
    ...process.env,
    DSH_SUPERAGENT_STATE: join(process.env.DSH_SUPERAGENT_STATE, 'missing'),
    DSH_SUPERAGENT_LOCALE: 'zh',
    LC_ALL: 'zh',
  }
  // Le port invalide doit être refusé avant toute connexion.
  const args = [cli, 'check', '--port', '99999']
  const result = spawnSync(process.execPath, [...args, '--locale', 'fr-CA'], { encoding: 'utf8', env })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /Aucun répertoire d’état/)
  assert.match(result.stdout, /Autodiagnostic réussi\. Contrôles réussis : 3\. Avertissements : 2\./)
  assert.match(result.stdout, /Port invalide.*--port.*65\s535/)
  assert.doesNotMatch(result.stdout, /[\p{Script=Han}]|Failed to parse URL|127\.0\.0\.1/u)
  const zh = spawnSync(process.execPath, args, { encoding: 'utf8', env })
  assert.equal(zh.status, 0)
  assert.match(zh.stdout, /Autodiagnostic réussi/)
  assert.equal(zh.stdout, result.stdout)
})

test('Les routes de gate françaises gardent séparées les règles natives, personnalisées et enregistrées à travers les rechargements', async (t) => {
  const { routes, ctx } = mount({ locale: 'fr' }, true)
  const repo = tempDir('fr-gate-project-')
  const url = '/session-superagent/gates'
  async function call(path, body) {
    const req = new EventEmitter()
    Object.assign(req, { method: body === undefined ? 'GET' : 'POST', url: path, headers: {} })
    const res = { setHeader() {}, end(text) { this.json = JSON.parse(text) } }
    queueMicrotask(() => {
      if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
      req.emit('end')
    })
    await routes.get(path.split('?')[0]).handler(req, res)
    return res
  }
  const get = () => call(url + '?repo=' + encodeURIComponent(repo))
  const preview = () => call(url + '/preview', { repo, trigger: 'issue.reply', body: ' ' })
  const initial = (await get()).json
  const native = initial.config.rules.find((rule) => rule.id === 'empty')
  assert.equal(Object.keys(initial.displayRules).length, initial.config.rules.length)
  assert.deepEqual(initial.displayRules.empty, initial.scopes.default.displayRules.empty)
  assert.match(initial.displayRules.empty.label, /Rédiger/)
  assert.equal(native.label, initial.displayRules.empty.label)
  const firstHit = (await preview()).json.hits[0]
  assert.equal(firstHit.message, native.message)
  assert.equal(firstHit.displayMessage, initial.displayRules.empty.message)

  // Un utilisateur peut délibérément réutiliser exactement le libellé et la description d’origine.
  const custom = { ...native, message: 'Consigne personnalisée originale {0}' }
  const saved = await call(url, { repo, scope: 'project', config: { version: 1, rules: [custom] } })
  assert.equal(saved.statusCode, 200)
  const after = (await get()).json
  assert.deepEqual(after.scopes.project.config.rules[0], saved.json.config.rules[0])
  assert.equal(after.config.rules.find((rule) => rule.id === 'empty').label, native.label)
  assert.equal(after.displayRules.empty, undefined)
  assert.equal(after.scopes.default.displayRules.empty.label, initial.displayRules.empty.label)
  assert.ok(after.displayRules.secret)
  const customHit = (await preview()).json.hits[0]
  assert.equal(customHit.message, custom.message)
  assert.equal(customHit.displayMessage, undefined)
  assert.equal(customHit.displayLabel, undefined)

  const invalid = await call(url, { repo, scope: 'project', config: { rules: [{ id: 'XX?!' }] } })
  assert.equal(invalid.statusCode, 400)
  assert.equal(invalid.json.code, 'invalid_config')
  assert.equal(invalid.json.displayError, 'Identifiant de règle invalide : XX?!')
  assert.equal(invalid.json.error, invalid.json.displayError)

  const userConfig = join(repo, 'user.json')
  const former = process.env.DSH_GATE_USER_CONFIG
  process.env.DSH_GATE_USER_CONFIG = userConfig
  t.after(() => {
    if (former === undefined) delete process.env.DSH_GATE_USER_CONFIG
    else process.env.DSH_GATE_USER_CONFIG = former
  })
  writeFileSync(userConfig, JSON.stringify({
    rules: [],
    semantic: { enabled: true, mode: 'block', baseURL: 'http://127.0.0.1:1', model: 'fixture' },
  }))
  const semanticPreview = (body) => call(url + '/preview', { repo, trigger: 'merge', body, semantic: true })
  const empty = (await semanticPreview('')).json
  assert.equal(empty.hits[0].label, 'Revue sémantique')
  assert.equal(empty.hits[0].displayLabel, 'Revue sémantique')
  assert.equal(empty.hits[0].message, 'La revue exige un texte non vide.')
  assert.equal(empty.hits[0].displayMessage, 'La revue exige un texte non vide.')
  assert.equal(empty.semantic.warning, 'Le texte est vide. Le modèle n’a pas été sollicité.')
  assert.equal(empty.semantic.displayWarning, 'Le texte est vide. Le modèle n’a pas été sollicité.')

  const external = 'Avis externe sur le texte'
  let content = JSON.stringify({ pass: false, issues: [{ rule: 'scope', reason: external }] })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content } }] }))
  const modelHit = (await semanticPreview('Texte')).json.hits[0]
  assert.equal(modelHit.message, external)
  assert.equal(modelHit.displayMessage, undefined)
  assert.equal(modelHit.displayLabel, 'Revue sémantique')
  content = ''
  const optimized = await call(url + '/optimize', { repo, prompt: 'utilisateur' })
  assert.equal(optimized.statusCode, 502)
  assert.equal(optimized.json.error, 'Échec de la reformulation de la consigne : Le modèle a renvoyé un contenu vide.')
  assert.equal(optimized.json.displayError, 'Échec de la reformulation de la consigne : Le modèle a renvoyé un contenu vide.')

  const thirdParty = { id: 'semantic-empty', label: 'Revue sémantique', message: external, severity: 'warn' }
  let providerInput
  ctx.get = (name) => name === 'gate' ? { check: async (input) => {
    providerInput = input
    return { ok: true, hits: [thirdParty], semantic: { skipped: false, warning: external } }
  } } : null
  const projected = (await semanticPreview('Texte')).json
  assert.deepEqual(providerInput, { trigger: 'merge', text: 'Texte', current: undefined, repo })
  assert.deepEqual(projected.hits, [thirdParty])
  assert.deepEqual(projected.semantic, { skipped: false, warning: external })
})

test('Les fichiers de gate partagés gardent leur propre formulation même quand elle correspond au texte embarqué', () => {
  const dir = tempDir('fr-gate-shared-')
  const original = JSON.parse(readFileSync(new URL('../packages/dsh-gate/gates/default.json', import.meta.url), 'utf8'))
  const empty = original.rules.find((rule) => rule.id === 'empty')
  writeFileSync(join(dir, 'shared.json'), JSON.stringify({ rules: [{ ...empty }] }))
  const scopes = {
    default: { config: original },
    project: { path: join(dir, 'gates.json'), config: { extends: './shared.json', rules: [] } },
  }
  const result = gateDisplayRules(original, scopes)
  assert.equal(result.effective.empty, undefined)
  assert.ok(result.effective.secret)
  assert.ok(result.builtin.empty)
})

test('Les nouveaux événements utilisent la langue du veilleur sans changer les curseurs, les codes de raison ni les anciens enregistrements', async (t) => {
  const prior = { at: '2025-01-01T00:00:00Z', kind: 'legacy', text: 'Texte historique' }
  const who = { locale: 'fr' }
  let status = 429
  const external = 'Source externe {0} $&'
  t.mock.method(globalThis, 'fetch', async () => new Response(external, { status }))
  for (const provider of ['gitlab', 'gitee']) {
    const watcher = { id: 'fr-' + provider, repo: 'o/r', provider, sessionId: 'fr-session', events: [prior] }
    await __test.pollOnce({}, watcher, 60_000, who)
    assert.equal(watcher.deferReason, 'ratelimit')
    assert.equal(watcher.events.at(-1).kind, 'ratelimit')
    assert.equal(watcher.events.at(-1).text, 'Quota ' + (provider === 'gitlab' ? 'GitLab' : 'Gitee') + ' atteint. Délai minimal de 60 s.')
    assert.deepEqual(watcher.events[0], prior)
    const zh = { ...watcher, events: [] }
    await __test.pollOnce({}, zh, 60_000, { locale: 'zh' })
    assert.equal(zh.events.at(-1).kind, 'ratelimit')
    assert.match(zh.events.at(-1).text, /Quota (?:GitLab|Gitee) atteint/)
  }
  status = 502
  const failed = { id: 'fr-gitlab', repo: 'o/r', provider: 'gitlab' }
  await __test.pollOnce({}, failed, 60_000, who)
  assert.equal(failed.lastError, 'Erreur du serveur GitLab gitlab.com (HTTP 502). Réessayez plus tard.')
  assert.ok(!JSON.stringify(failed).includes(external))
  const stale = { etag: '"old"', events: [prior] }
  assert.equal(__test.settleNotModified(stale, Date.now(), serverCopy('fr')), 'etag-stale')
  assert.equal(stale.etag, undefined)
  assert.match(stale.events.at(-1).text, /ETag peut être périmé/)

  const { ctx } = mount(who)
  const messages = []
  const agent = { status: 'running', followup(message) { messages.push(message.content[0].text) } }
  ctx.agents.get = () => agent
  t.after(() => __test.clearWakeQueues(ctx))
  const results = []
  __test.wakeMerged(ctx, 'fr-session', external, (result) => results.push(result), 'fr-event', undefined, 'github', serverCopy('fr'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(results[0].queued, true)
  assert.match(results[0].reason, /Session occupée. Position dans la file : 1/)
  assert.deepEqual(messages, [])
  agent.status = 'idle'
  await __test.flushWakeQueue(ctx, 'fr-session')
  assert.deepEqual(messages, [external])
  assert.equal(results.at(-1).ok, true)
})

test('Les sondages d’issue et de PR classifient les réponses invalides en français sans reprendre les erreurs GitHub externes', async () => {
  const brand = { locale: 'fr' }
  const entry = () => ({ id: 'fr-poll', sessionId: 'fr-session', repo: 'o/r', provider: 'github', seenComments: {} })
  const issue = entry()
  await __test.pollWithItems({}, issue, 60_000, { body: '{}', etag: '"new"' }, brand)
  assert.match(issue.lastError, /La réponse doit être un tableau/)
  assert.equal(issue.etag, undefined)
  assert.ok(issue.nextAt)
  const pr = entry()
  await __test.pollPrOnce({}, pr, 60_000, brand, { selfLogin: '' })
  assert.match(pr.events.at(-1).text, /^Compte courant indisponible/)
  assert.equal(pr.events.at(-1).kind, 'error')
  const raw = 'Le serveur distant signale un objet JSON invalide'
  const external = entry()
  await __test.pollPrOnce({}, external, 60_000, brand, {
    selfLogin: 'me', ghRun: async () => ({ code: 4, stderr: raw, stdout: '' }),
  })
  assert.equal(external.lastError, 'Sondage des demandes de fusion : GitHub · Erreur non classée. Lancez watch_doctor.')
  assert.ok(!JSON.stringify(external).includes(raw))
  const bad = entry()
  await __test.pollPrOnce({}, bad, 60_000, brand, {
    selfLogin: 'me', ghRun: async () => ({ code: 0, stdout: 'truncated' }),
  })
  assert.match(bad.lastError, /Sondage des demandes de fusion : La réponse contient du JSON invalide/)
})

test('La validation HTTP française garde le statut et les codes d’erreur de mise à jour stables', async () => {
  const routes = mount({ locale: 'fr' }, true).routes
  async function request(method, name, raw) {
    const req = Object.assign(new EventEmitter(), { method, url: '/session-superagent/' + name, headers: {} })
    const res = { setHeader() {}, end(text) { this.json = JSON.parse(text) } }
    queueMicrotask(() => { if (raw !== undefined) req.emit('data', Buffer.from(raw)); req.emit('end') })
    await routes.get(req.url.split('?')[0]).handler(req, res)
    return res
  }
  const invalid = await request('POST', 'update', '[')
  assert.equal(invalid.statusCode, 400)
  assert.deepEqual(invalid.json, { ok: false, code: 'invalid_body', error: 'Le corps de la requête doit être un objet JSON valide.' })
  const unsupported = await request('DELETE', 'diagnose')
  assert.equal(unsupported.statusCode, 405)
  assert.equal(unsupported.json.error, 'Méthode HTTP non autorisée.')
  const conflict = await request('GET', 'state?scope=global&sessionId=s')
  assert.equal(conflict.statusCode, 400)
  assert.equal(conflict.json.error, 'scope=global et sessionId sont incompatibles.')
  const badRepo = await request('POST', 'watch', JSON.stringify({ repo: 'invalid', sessionId: 's' }))
  assert.equal(badRepo.statusCode, 400)
  assert.equal(badRepo.json.error, 'Indiquez le dépôt sous la forme owner/name.')
  const unknown = await request('POST', 'watch', JSON.stringify({ action: 'poll', id: 'utilisateur-{0}' }))
  assert.equal(unknown.statusCode, 404)
  assert.equal(unknown.json.code, 'unknown_watcher')
  assert.match(unknown.json.error, /^Veille introuvable \(utilisateur-\{0\}\)/)
  const latest = await request('POST', 'update', '{}')
  assert.equal(latest.statusCode, 503)
  assert.equal(latest.json.code, 'latest_unavailable')
  assert.match(latest.json.error, /version latest au format SemVer strict/)
})

test('Le serveur produit du français par défaut et traite les données externes comme des valeurs', () => {
  const external = String.fromCodePoint(0x20000)
  for (const language of [undefined, '', 'en', 'fr-CA', 'inconnue']) {
    const say = serverCopy(language)
    assert.equal(say('method not allowed'), 'Méthode HTTP non autorisée.')
    assert.equal(say(external), MISSING_FRENCH)
    assert.equal(say(['Dépôt ', ''], external), 'Dépôt ' + external)
    assert.equal(say([external, ''], 2), MISSING_FRENCH)
  }
  assert.equal(serverCopy('zh')('method not allowed'), 'Méthode HTTP non autorisée.')
})

test('Un quota GitLab HTTP 403 reporte la lecture sans inviter à changer les identifiants', async () => {
  for (const quota of [true, false]) {
    const entry = { id: 'fr-gl', repo: 'o/r', provider: 'gitlab', sessionId: 'fr-session', needsReauth: true }
    await __test.pollOnce({}, entry, 60000, { locale: 'fr' }, {
      fetchImpl: async () => new Response('DETAIL_DISTANT', {
        status: 403, headers: quota ? { 'Retry-After': '37' } : {},
      }),
    })
    assert.equal(entry.needsReauth, !quota)
    assert.doesNotMatch(JSON.stringify(entry), /DETAIL_DISTANT/)
    if (quota) {
      assert.equal(entry.deferReason, 'ratelimit')
      assert.equal(entry.lastDeferred, 'Quota GitLab atteint. Délai minimal de 37 s.')
      assert.equal(entry.lastError, null)
    } else {
      assert.match(entry.lastError, /Accès GitLab refusé.*HTTP 403/)
      assert.notEqual(entry.deferReason, 'ratelimit')
    }
  }
})
