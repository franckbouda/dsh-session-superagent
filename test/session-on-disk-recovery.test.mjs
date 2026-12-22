// Adaptation française des tests de MYCF711, dsh-session-superagent #215 (e1da126).
// Les doubles de DSH remplacent les points d’injection globaux pour tester les véritables appels aux services.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { repositoryRule } from '../lib/repository-rules.js'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-recover-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const home = tempDir('superagent-recover-home-')
process.env.DSH_HOME = home
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '10'

const { __test } = await import('../lib/index.js?recover=' + Date.now())
const { DEFAULT_ACK_LABEL } = await import('../lib/watch.js')

const SESSION_ID = 'session-recover-target'

function seedSessionOnDisk(sessionId, group = 'group-r') {
  const dir = join(home, 'sessions', group, sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.from('zstd-placeholder'))
  return dir
}

const sessionExistsOnDisk = id => ['stored', 'uncertain'].includes(__test.localSessionEvidence(id))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

const freshItem = (number = 11) => ({
  number,
  title: 'x',
  user: { login: 'a' },
  updated_at: '2026-12-11T00:00:00Z',
  html_url: 'u',
  state: 'open',
})

let resume
function makeCtx(kind) {
  const base = {
    sessionController: resume ? { resolveAgent: async id => ({ agent: await resume(id) }) } : undefined,
    tools: { register() {} },
    webServer: { register: () => () => {} },
    effect: (fn) => fn(),
    inject: () => {},
  }
  if (kind === 'normal') {
    return { ...base, get: (n) => (n === 'agents' ? { get: () => ({ status: 'idle', followup() {} }), list: () => [] } : null) }
  }
  if (kind === 'service-nosess') {
    return { ...base, get: (n) => (n === 'agents' ? { get: () => undefined, list: () => [] } : null) }
  }
  if (kind === 'inactive') {
    return { ...base, get: () => undefined }
  }
  if (kind === 'throws') {
    return { ...base, get: () => { throw new Error('cannot get required service "agents" in inactive context') } }
  }
  if (kind === 'list-only') {
    const agent = { id: SESSION_ID, status: 'idle', followup() {} }
    return { ...base, get: (n) => (n === 'agents' ? { get: () => undefined, list: () => [agent] } : null) }
  }
  throw new Error('Contexte non prévu, ' + kind)
}

function makeEntry(id, over = {}) {
  const entry = {
    id,
    repo: 'o/r',
    provider: 'github',
    sessionId: SESSION_ID,
    intervalSec: 60,
    enabled: true,
    observe: false,
    ackLabel: DEFAULT_ACK_LABEL,
    batchLimit: 5,
    wakeTimes: [],
    history: [],
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
    watermarkVersion: 2,
    round: 1,
    obs: {},
    ...over,
  }
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

const ghStub = async () => ({ code: 0, stdout: '{}', stderr: '' })

test.beforeEach(() => {
  __test.resetSessionIndex()
  resume = null
})
test('Un agent chargé reçoit la notification sans demande de reprise', async () => {
  const entry = makeEntry('o/r#in-memory', { sessionId: 'session-in-memory-ok' })
  let woke = 0
  let resumeCalls = 0
  resume = (sid) => { resumeCalls += 1; return { id: sid, status: 'idle', followup() {} } }

  await __test.pollWithItems(makeCtx('normal'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true, via: 'probe' } },
    ghRun: ghStub,
  })

  assert.equal(woke, 1, 'Livrer à l’agent déjà chargé.')
  assert.equal(resumeCalls, 0, 'Une reprise serait inutile.')
  assert.equal(entry.deferReason, undefined, 'Pas de motif de report.')
  assert.equal(entry.sessionRecoveredAt, undefined, 'Aucune date de reprise attendue.')
})
test('Une session enregistrée peut être reprise et notifiée dans le même cycle', async () => {
  const sessionId = 'session-recoverable'
  seedSessionOnDisk(sessionId)
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), true, 'Le journal est présent.')

  const entry = makeEntry('o/r#recoverable', { sessionId })
  let woke = 0
  resume = (sid) => ({ id: sid, status: 'idle', followup() {} })

  await __test.pollWithItems(makeCtx('service-nosess'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true, via: 'probe' } },
    ghRun: ghStub,
  })
  assert.equal(woke, 1,
    'La reprise doit permettre une remise immédiate.')
  assert.equal(entry.deferReason, null,
    'La reprise doit lever le report. Motif reçu, ' + String(entry.deferReason))
  assert.ok(entry.sessionRecoveredAt,
    'Conserver l’instant de reprise.')
  const kinds = (entry.events || []).map((e) => e.kind)
  assert.ok(kinds.includes('session-recovered'),
    'L’historique doit signaler la reprise. Événements reçus, ' + JSON.stringify(kinds))
  const recoveredEvent = (entry.events || []).find((e) => e.kind === 'session-recovered')
  assert.ok(String(recoveredEvent.text).includes('repris la session'),
    'Le message doit indiquer la reprise. Message reçu, ' + recoveredEvent.text)
  assert.equal(entry.sessionMissingSince, null, 'Réinitialiser la durée d’absence après reprise.')
})
test('Une session absente de la mémoire et du stockage reste introuvable', async () => {
  const entry = makeEntry('o/r#really-gone', {
    sessionId: 'session-never-existed-anywhere',
    sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
  })
  let woke = 0
  let resumeCalls = 0
  resume = (sid) => { resumeCalls += 1; return { id: sid, status: 'idle' } }

  await __test.pollWithItems(makeCtx('service-nosess'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true } },
    ghRun: ghStub,
  })

  assert.equal(woke, 0, 'Aucune remise fictive.')
  assert.equal(entry.deferReason, 'session-missing', 'Conserver le signal de disparition.')
  assert.equal(entry.enabled, false, 'Arrêter la veille après une absence durable confirmée.')
  assert.equal(resumeCalls, 0,
    'Ne jamais recréer une session absente.')
  assert.ok(String(entry.lastError || '').includes('archivée ou supprimée'),
    'Le diagnostic d’arrêt doit indiquer la disparition. Message reçu, ' + entry.lastError)
})
test('Un service des agents inaccessible appelle un diagnostic distinct', async () => {
  const sessionId = 'session-service-missing'
  seedSessionOnDisk(sessionId, 'group-svc')
  __test.resetSessionIndex()

  const entry = makeEntry('o/r#svc-missing', { sessionId })
  resume = () => { throw new Error('Reprise inattendue') }
  let woke = 0

  await __test.pollWithItems(makeCtx('inactive'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true } },
    ghRun: ghStub,
  })

  assert.equal(woke, 0, 'Aucune remise possible sans service.')
  assert.equal(entry.deferReason, 'agents-unavailable',
    'Ne pas confondre la panne du service avec un agent déchargé.')
  const text = String(entry.lastDeferred || '')
  assert.ok(text.includes('service des sessions DSH est inaccessible'),
    'Nommer le service inaccessible. Message reçu, ' + text)
  assert.ok(text.includes('rechargez'),
    'Proposer de recharger DSH. Message reçu, ' + text)
  assert.ok(!text.includes('session fermée'),
    'Ne pas présenter une panne du service comme une session fermée. Message reçu, ' + text)
  assert.ok(!/ouvrez.*(?:rétabl|reprendr)/i.test(text),
    'Ouvrir une fenêtre ne répare pas le service. Message reçu, ' + text)
  assert.ok(!text.includes('archivée ou supprimée'),
    'Le journal existe. Message reçu, ' + text)
})
test('Un agent présent dans list reste accessible lorsque get ne le trouve pas', async () => {
  const agent = { id: SESSION_ID, status: 'idle', followup() {} }
  const found = __test.findLiveAgent({ get: () => undefined, list: () => [agent] }, SESSION_ID)
  assert.equal(found.via, 'list', 'Consulter la liste des agents.')
  assert.equal(found.agent, agent, 'Réutiliser directement l’agent trouvé.')
  const none = __test.findLiveAgent({ get: () => undefined, list: () => [] }, SESSION_ID)
  assert.equal(none.agent, undefined, 'Aucun agent ne correspond.')
  assert.equal(none.via, null, 'Ne pas signaler de méthode en cas d’échec.')
  const onlySessionId = { session: { id: SESSION_ID }, status: 'idle' }
  const viaSession = __test.findLiveAgent({ get: () => undefined, list: () => [onlySessionId] }, SESSION_ID)
  assert.equal(viaSession.agent, onlySessionId, 'Utiliser session.id quand agent.id manque.')
})
test('Une reprise refusée explique son motif et permet un nouvel essai', async () => {
  const sessionId = 'session-recover-fails'
  seedSessionOnDisk(sessionId, 'group-fail')
  __test.resetSessionIndex()

  const entry = makeEntry('o/r#recover-fails', { sessionId })
  resume = () => { throw new Error('session is archived') }
  let woke = 0

  await __test.pollWithItems(makeCtx('service-nosess'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true } },
    ghRun: ghStub,
  })

  assert.equal(woke, 0, 'Ne pas livrer après un refus.')
  assert.equal(entry.deferReason, 'session-on-disk', 'Conserver le statut de session enregistrée.')
  const text = String(entry.lastDeferred || '')
  assert.ok(text.includes('Échec de la reprise automatique'),
    'Indiquer la tentative de reprise. Message reçu, ' + text)
  assert.ok(text.includes('la session est archivée'),
    'Conserver le motif fourni par DSH en français. Message reçu, ' + text)
  assert.notEqual(entry.enabled, false,
    'La veille peut reprendre plus tard.')
  assert.equal(entry.sessionMissingSince, null,
    'Le journal interdit de démarrer le délai de disparition.')
})
test('Sans prise en charge de la reprise, la remise attend la disponibilité de la session', async () => {
  const sessionId = 'session-inject-off'
  seedSessionOnDisk(sessionId, 'group-inject')
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), true, 'Le journal existe.')

  const entry = makeEntry('o/r#inject-off', { sessionId })
  resume = null
  let woke = 0

  await __test.pollWithItems(makeCtx('service-nosess'), entry, 60000, parsed([freshItem()]), null, {
    wake: () => { woke += 1; return { ok: true } },
    ghRun: ghStub,
  })
  assert.equal(woke, 0, 'L’absence de mécanisme de reprise doit empêcher la livraison.')
  assert.equal(entry.deferReason, 'session-on-disk', 'La session déchargée reste détectée.')
  assert.equal(entry.sessionRecoveredAt, undefined, 'Ne pas enregistrer de reprise fictive.')
  assert.ok(!(entry.events || []).some((e) => e.kind === 'session-recovered'),
    'L’historique reste sans évènement de reprise.')
})
test('#80 Une session déchargée peut recevoir la délégation sans recréer de veille', async () => {
  const sessionId = 'session-revived-by-disk'
  seedSessionOnDisk(sessionId, 'group-80')
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), true, 'La cible existe sur disque.')
  const ctx = {
    get: (name) => (name === 'agents'
      ? { currentInitiator: () => ({ id: 'session-self' }), get: () => undefined, list: () => [] }
      : null),
  }
  const r = await __test.resolveSessionTarget(ctx, { targetSessionId: sessionId })

  assert.equal(r.error, undefined,
    'Accepter la session enregistrée.')
  assert.equal(r.target, sessionId, 'Conserver la cible au lieu de choisir l’appelant.')
  assert.equal(r.routed, true, 'La délégation reste explicite.')
  assert.equal(r.revived, true,
    'Signaler la reprise à venir dans l’accusé de réception.')
})

test('#80 Une cible absente de la mémoire et du stockage est refusée sans redirection', async () => {
  const ctx = {
    get: (name) => (name === 'agents'
      ? { currentInitiator: () => ({ id: 'session-self' }), get: () => undefined, list: () => [] }
      : null),
  }
  const r = await __test.resolveSessionTarget(ctx, { targetSessionId: 'session-nowhere-at-all' })

  assert.ok(r.error, 'Signaler la cible introuvable.')
  assert.equal(r.target, undefined, 'Ne jamais revenir à la session appelante.')
  assert.match(r.error, /Aucune session enregistrée/,
    'Préciser l’absence en mémoire et sur disque. Message reçu, ' + r.error)
})

test('#80 Une session déjà chargée ne demande aucune reprise', async () => {
  const ctx = {
    get: (name) => (name === 'agents'
      ? {
          currentInitiator: () => ({ id: 'session-self' }),
          get: (id) => (id === 'session-live' ? { id, status: 'idle' } : undefined),
          list: () => [],
        }
      : null),
  }
  const r = await __test.resolveSessionTarget(ctx, { targetSessionId: 'session-live' })
  assert.equal(r.error, undefined)
  assert.equal(r.routed, true)
  assert.equal(r.revived, false, 'Une cible active est déjà chargée.')
})

test('#80 Une cible fournie par list est active même si get ne la trouve pas', async () => {
  const sessionId = 'session-list-only-80'
  const ctx = {
    get: (name) => (name === 'agents'
      ? {
          currentInitiator: () => ({ id: 'session-self' }),
          get: () => undefined,
          list: () => [{ id: sessionId, status: 'idle' }],
        }
      : null),
  }
  const r = await __test.resolveSessionTarget(ctx, { targetSessionId: sessionId })
  assert.equal(r.error, undefined, 'Accepter la session disponible dans la liste.')
  assert.equal(r.revived, false, 'Ne pas annoncer de reprise depuis le stockage.')
})
test('Le réveil reçoit directement l’agent repris sans refaire une recherche', async () => {
  const sessionId = 'session-pass-agent-through'
  seedSessionOnDisk(sessionId, 'group-pass')
  __test.resetSessionIndex()

  const entry = makeEntry('o/r#pass-through', { sessionId })
  const recoveredAgent = { id: sessionId, status: 'idle', followup() {} }
  resume = () => recoveredAgent
  let woke = 0

  await __test.pollWithItems(makeCtx('service-nosess'), entry, 60000, parsed([freshItem(31)]), null, {
    wake: () => { woke += 1; return { ok: true } },
    ghRun: ghStub,
  })

  assert.equal(woke, 1,
    'Livrer après reprise même si le registre ne connaît pas encore l’agent.')
  assert.equal(entry.deferReason, null, 'Pas de motif de report attendu. Reçu, ' + String(entry.deferReason))
  assert.ok(!(entry.events || []).some((e) => e.kind === 'wake-failed'),
    'Utiliser l’agent repris sans nouvelle recherche.')
  const direct = __test.wake(makeCtx('service-nosess'), sessionId, 'Corps du message de test', null, 'github', undefined, recoveredAgent)
  assert.equal(direct.ok, true,
    'Le réveil doit privilégier l’agent transmis. Résultat reçu, ' + JSON.stringify(direct))
  assert.equal(direct.via, 'followup', 'Passer par followup.')
})

test('Sans agent transmis, le réveil retrouve lui-même sa cible', () => {
  const agent = { id: SESSION_ID, status: 'idle', followup() {} }
  const ctx = {
    tools: { register() {} }, webServer: { register: () => () => {} },
    effect: (fn) => fn(), inject: () => {},
    get: (n) => (n === 'agents' ? { get: () => undefined, list: () => [agent] } : null),
  }
  const r = __test.wake(ctx, SESSION_ID, 'Corps du message de test')
  assert.equal(r.ok, true, 'La liste des agents doit permettre la livraison. Résultat reçu, ' + JSON.stringify(r))
})

// Scénarios du fork. L’hôte de test expose uniquement les métadonnées du stockage
// actif et le contrôleur. Aucun fichier de session, réseau ou vrai compte n’est requis.
function storedHost(sessionId, overrides = {}) {
  const calls = { stat: 0, resume: 0, messages: [] }
  const agent = { id: sessionId, status: 'idle', followup(message) { calls.messages.push(message) } }
  const services = {
    agents: { get: () => undefined, list: () => [], currentInitiator: () => ({ id: 'principal' }) },
    sessionPersistence: { stat: async (id, { signal }) => {
      assert.equal(id, sessionId)
      assert.ok(signal instanceof AbortSignal)
      calls.stat++
      return { header: { id }, revision: 'v1', formatStatus: 'current' }
    } },
    sessionController: { resolveAgent: async id => {
      assert.equal(id, sessionId)
      calls.resume++
      return { agent }
    } },
    ...overrides,
  }
  return { ctx: { get: name => services[name] }, calls, agent, services }
}

async function until(predicate) {
  const deadline = Date.now() + 3000
  while (!predicate() && Date.now() < deadline) await wait(10)
  assert.ok(predicate(), 'Le réveil et sa confirmation doivent se terminer dans le délai prévu.')
}

test('La présence seule, une observation et un cycle vide ne réactivent aucun agent', async () => {
  const sessionId = 'cible-sans-reveil'
  const { ctx, calls } = storedHost(sessionId)
  const target = await __test.resolveSessionTarget(ctx, { targetSessionId: sessionId })
  assert.equal(target.revived, true)
  const entry = makeEntry('o/r#sans-reveil', { sessionId })
  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { ghRun: ghStub })
  assert.equal(entry.deferReason, 'session-on-disk')
  entry.observe = true
  await __test.pollWithItems(ctx, entry, 60000, parsed([freshItem(41)]), null, { ghRun: ghStub })
  assert.equal(entry.deferReason, 'observe')
  assert.deepEqual(calls, { stat: 2, resume: 0, messages: [] })
})

test('Un échec de lecture, un format à migrer ou un en-tête incohérent ne désactivent pas la veille', async () => {
  for (const stat of [
    () => { throw new Error('détail confidentiel') },
    () => ({ header: { id: 'autre' } }),
    id => ({ header: { id }, formatStatus: 'migration-required' }),
  ]) {
    const sessionId = 'cible-incertaine'
    const { ctx, calls } = storedHost(sessionId, { sessionPersistence: { stat } })
    const entry = makeEntry('o/r#incertain', { sessionId, sessionMissingSince: new Date(1).toISOString() })
    await __test.pollWithItems(ctx, entry, 60000, parsed([freshItem(42)]), null, { ghRun: ghStub })
    assert.equal(entry.enabled, true)
    assert.equal(entry.sessionMissingSince, null)
    assert.match(entry.deferReason, /^session-(?:unknown|on-disk)$/)
    assert.doesNotMatch(entry.lastDeferred, /confidentiel/)
    assert.equal(calls.resume, 0)
    assert.deepEqual(calls.messages, [])
  }
})

test('Le contrôleur ne peut pas substituer un autre destinataire à la session enregistrée', async () => {
  const sessionId = 'cible-protegee'
  const { ctx, calls, agent } = storedHost(sessionId)
  agent.id = 'mauvaise-session'
  const entry = makeEntry('o/r#protegee', { sessionId })
  await __test.pollWithItems(ctx, entry, 60000, parsed([freshItem(43)]), null, { ghRun: ghStub })
  assert.equal(entry.deferReason, 'session-on-disk')
  assert.equal(entry.sessionRecoveredAt, undefined)
  assert.equal(calls.resume, 1)
  assert.deepEqual(calls.messages, [])
  assert.equal(__test.wake(ctx, sessionId, 'Test', null, null, undefined, agent).ok, false)
})

test('La pause pendant la reprise interdit toute livraison à la session qui vient de revenir', async () => {
  const sessionId = 'cible-pause'
  const { ctx, agent, services, calls } = storedHost(sessionId)
  const entry = makeEntry('o/r#pause', { sessionId })
  services.sessionController.resolveAgent = async () => {
    const state = __test.readState()
    state.watchers[entry.id].enabled = false
    __test.writeState(state)
    return { agent }
  }
  await __test.pollWithItems(ctx, entry, 60000, parsed([freshItem(44)]), null, { ghRun: ghStub })
  assert.match(entry.lastDeferred, /suspendue/)
  assert.equal(__test.readState().watchers[entry.id].enabled, false)
  assert.deepEqual(calls.messages, [])
})

test('Deux veilles reprises simultanément partagent une seule résolution sur leur hôte', async () => {
  const sessionId = 'cible-commune'
  const { ctx, calls } = storedHost(sessionId)
  const entries = ['a', 'b'].map(id => makeEntry('o/' + id + '#partage', { sessionId, repo: 'o/' + id }))
  const results = await Promise.all(entries.map(entry => __test.sessionForPoll(ctx, entry, 60000)))
  assert.equal(calls.resume, 1)
  assert.ok(results.every(item => item.agent.id === sessionId && item.resumed))
  assert.ok(entries.every(entry => entry.sessionRecoveredAt))
})

test('La remise groupée conserve la cible reprise et l’information de reprise survit à la sauvegarde', async () => {
  const sessionId = 'cible-livraison'
  const { ctx, calls } = storedHost(sessionId)
  const entry = makeEntry('o/r#livraison', { sessionId })
  await __test.pollWithItems(ctx, entry, 60000, parsed([freshItem(45)]), null, { ghRun: ghStub })
  await until(() => Boolean(__test.readState().watchers[entry.id]?.lastWake))
  assert.equal(calls.messages.length, 1)
  assert.match(calls.messages[0].content[0].text, /#45/)
  const saved = __test.readState().watchers[entry.id]
  assert.equal(saved.sessionRecoveredAt, entry.sessionRecoveredAt)
  assert.ok(saved.events.some(event => event.kind === 'session-recovered'))
})

test('Une session occupée après reprise conserve la notification de dépôt jusqu’à sa libération', async () => {
  const sessionId = 'cible-depot'
  const { ctx, calls, agent, services } = storedHost(sessionId)
  const entry = makeEntry('repo:o/r#cible-depot', { sessionId, kind: 'repository',
    repositoryRule: repositoryRule({ preset: 'ci-incidents', delivery: 'notify' }) })
  const live = () => __test.readState().watchers[entry.id]
  const event = { id: 'incident-1', family: 'ci', type: 'pipeline', action: 'failed', branch: 'main' }
  const poll = () => __test.pollRepository(ctx, live(), 60000, null, {
    collect: async () => ({ identityVerified: true, coverage: {}, events: [event], state: {} }),
  })
  agent.status = 'running'
  await poll()
  assert.equal(live().repositoryJournal.pending.length, 1)
  assert.equal(calls.messages.length, 0)
  agent.status = 'idle'
  services.agents.get = () => agent
  await poll()
  await poll()
  assert.equal(calls.messages.length, 1)
  assert.equal(calls.resume, 1)
  assert.equal(live().repositoryJournal.pending.length, 0)
})

test('Un commentaire de PR réveille la session reprise et confirme le curseur après remise', async () => {
  const sessionId = 'cible-pr'
  const { ctx, calls } = storedHost(sessionId)
  const entry = makeEntry('pr:o/r#cible-pr', { sessionId, kind: 'pr', seenComments: { 7: 10 } })
  const createdAt = '2026-12-11T00:00:00Z'
  const comment = { databaseId: 11, author: { login: 'alice' }, createdAt, body: 'Vérifier la CI' }
  const pr = { number: 7, title: 'Test', headRefName: 'feature', isDraft: false,
    headRepository: { nameWithOwner: 'fork/r' }, baseRepository: { nameWithOwner: 'o/r' },
    comments: { nodes: [comment] } }
  const ghRun = async () => ({ code: 0, stdout: JSON.stringify({ data: { search: { nodes: [pr] } } }), stderr: '' })
  await __test.pollPrOnce(ctx, entry, 60000, null, { ghRun, selfLogin: 'moi' })
  await until(() => __test.readState().watchers[entry.id]?.seenComments?.[7] === 11)
  assert.equal(calls.resume, 1)
  assert.equal(calls.messages.length, 1)
  assert.match(calls.messages[0].content[0].text, /Vérifier la CI/)
})
