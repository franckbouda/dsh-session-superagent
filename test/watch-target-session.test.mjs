// Délégation du Hub · phase 0 : résolution de la session cible et équivalence sans configuration (2026-12-02)
//
// Deux contrats que les tests doivent verrouiller :
//
// 1. **Équivalence sans configuration** : sans `targetSessionId`, le sessionId de la veille doit être celui de l’appelant,
//    et `routed` vaut false. C’est la forme vérifiable par machine de la contrainte dure « utilisateur léger, zéro changement » —
//    tout changement ajoutant un niveau de jugement à l’ancien chemin ou modifiant l’id doit devenir rouge ici.
//
// 2. **La cible doit être vivante** : si `targetSessionId` est passé mais n’est pas dans l’hôte, refuser et **ne faire avancer aucun état**.
//    sinon on crée une veille morte — c’est exactement le symptôme de l’issue #80 (« la session n’est plus là » au réveil).
import assert from 'node:assert/strict'
import test from 'node:test'

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-target-session-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test } = await import('../lib/index.js?target-session=' + Date.now())

/** Construit un service agents ne fournissant que currentInitiator / get. */
function makeCtx({ self = 'session-self', live = ['session-self'] } = {}) {
  const alive = new Set(live)
  return {
    get: (name) => (name === 'agents' ? {
      currentInitiator: () => (self ? { id: self } : undefined),
      get: (id) => (alive.has(id) ? { id, status: 'idle' } : undefined),
    } : null),
  }
}

test('Sans targetSessionId : la cible est l’appelant lui-même, routed=false', async () => {
  const r = await __test.resolveSessionTarget(makeCtx(), {})
  assert.equal(r.error, undefined)
  assert.equal(r.target, 'session-self')
  assert.equal(r.owner, 'session-self')
  assert.equal(r.routed, false, 'le chemin sans configuration ne doit jamais être marqué « délégué »')
})

test('Avec son propre id : équivalent à ne rien passer (l’écrire explicitement ne doit pas le rendre routed)', async () => {
  const r = await __test.resolveSessionTarget(makeCtx(), { targetSessionId: 'session-self' })
  assert.equal(r.routed, false)
  assert.equal(r.target, 'session-self')
})

test('Avec une autre session vivante : la cible la désigne, le owner reste l’appelant', async () => {
  const r = await __test.resolveSessionTarget(makeCtx({ live: ['session-self', 'session-other'] }), { targetSessionId: 'session-other' })
  assert.equal(r.error, undefined)
  assert.equal(r.target, 'session-other')
  assert.equal(r.owner, 'session-self', 'le créateur de la veille doit rester, sinon elle sera impossible à arrêter après création')
  assert.equal(r.routed, true)
})

test('La cible n’est pas dans l’hôte : refus, aucune cible exploitable en retour', async () => {
  const r = await __test.resolveSessionTarget(makeCtx(), { targetSessionId: 'session-gone' })
  assert.ok(r.error, 'une erreur doit être renvoyée')
  assert.match(r.error, /absente de l’hôte/)
  assert.equal(r.target, undefined, 'ne pas retomber sur l’appelant lui-même — cela enverrait la tâche à la mauvaise personne')
})

test('Les sous-sessions worker- sont refusées (elles entrent en concurrence avec executor/assignment sur la même session)', async () => {
  const r = await __test.resolveSessionTarget(makeCtx({ live: ['session-self', 'worker-abc'] }), { targetSessionId: 'worker-abc' })
  assert.ok(r.error)
  assert.match(r.error, /worker-/)
})

test('Le préfixe worker- est refusé quelle que soit la casse (le critère de refus ne doit pas dépendre de la casse)', async () => {
  for (const id of ['worker-abc', 'WORKER-abc', 'Worker-abc']) {
    const r = await __test.resolveSessionTarget(makeCtx({ live: ['session-self', id] }), { targetSessionId: id })
    assert.ok(r.error, id + ' doit être refusé')
    assert.match(r.error, /worker-/i)
  }
})

test('Un targetSessionId trop long est refusé (éviter de gonfler le fichier d’état)', async () => {
  const r = await __test.resolveSessionTarget(makeCtx(), { targetSessionId: 'x'.repeat(201) })
  assert.ok(r.error)
  assert.match(r.error, /200 caractères/)
})

test('Refus quand aucune session active (l’outil ne peut être appelé que depuis un tour de session)', async () => {
  const r = await __test.resolveSessionTarget(makeCtx({ self: null }), {})
  assert.ok(r.error)
})

test('Les espaces autour sont coupés : le modèle entoure souvent l’id d’espaces', async () => {
  const r = await __test.resolveSessionTarget(makeCtx({ live: ['session-self', 'session-other'] }), { targetSessionId: '  session-other  ' })
  assert.equal(r.target, 'session-other')
})
// ── Équivalence du fichier d’état : voici la preuve dure du « zéro changement pour l’utilisateur léger » ─────────────────────
// Créer une vraie veille (par le chemin d’exécution de l’outil) et affirmer que, sans configuration, l’entrée watcher **ne contient pas** ownerSessionId.
// Si un jour quelqu’un le rend inconditionnel, ce test deviendra rouge — ce sera exactement l’instant où notre promesse « inchangé champ par champ » sera rompue.

const tools = []
const stateDir = tempDir('zhuli-target-state-')
const toolCtx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-self' }) },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
}

test('Veille créée sans configuration : l’entrée watcher n’écrit pas ownerSessionId (fichier d’état équivalent à 2.0.8)', async () => {
  process.env.DSH_SUPERAGENT_STATE = stateDir
  const mod = await import('../lib/index.js?target-state=' + Date.now())
  mod.apply(toolCtx)
  const start = tools.find((tool) => tool.name === 'watch_start')
  assert.ok(start, 'watch_start doit être enregistré')
  await start.execute({ repo: 'acme/plain', format: 'json' })
  const state = JSON.parse(readFileSync(join(stateDir, 'watchers.json'), 'utf8'))
  const entry = Object.values(state.watchers || {})[0]
  assert.ok(entry, 'une veille doit avoir été créée')
  assert.equal(entry.ownerSessionId, undefined,
    'le chemin sans configuration ne doit pas écrire ownerSessionId — c’est la forme vérifiable par machine du « fichier d’état inchangé champ par champ pour l’utilisateur léger »')
  assert.equal(entry.sessionId, 'session-self')
})

// ── Propriété et dépassement de droits (cas inverses 7 / 8 de l’audit R1)─────────────────────────────
// Ces cas ont été ajoutés après que l’audit a percé : la première version n’avait que le « positif » de canManage, pas le « négatif »,
// deux défauts réels confirmés en pratique (une troisième session pouvait modifier la veille d’un autre ; stop arrêtait la mauvaise).

async function bootTools(sessionId, watchers) {
  const dir = tempDir('zhuli-owner-' + sessionId + '-')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers }), 'utf8')
  process.env.DSH_SUPERAGENT_STATE = dir
  const bag = []
  const me = { id: sessionId }
  const mod = await import('../lib/index.js?owner=' + sessionId + '=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? {
      currentInitiator: () => me,
      get: (id) => ({ id, status: 'idle' }),
    } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const find = (name) => bag.find((t) => t.name === name)
  const read = () => {
    return JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).watchers
  }
  return { dir, find, read, join, readFileSync: (await import('node:fs')).readFileSync }
}

const entryOf = (id, repo, sessionId, extra = {}) => ({
  id, repo, provider: 'github', sessionId, kind: 'issue', enabled: true, intervalSec: 60,
  cursor: null, seen: {}, lastReported: {}, cooldownMs: 0, ackLabel: 'SuperAgent:traité',
  priority: {}, executionMode: 'inline', ...extra,
})

test('cas 8 : un tiers (ni destinataire ni créateur de la veille) ne doit pas modifier la veille d’un autre', async () => {
  const t = await bootTools('session-B', {
    'acme/x#target-x': entryOf('acme/x#target-x', 'acme/x', 'target-x', { ownerSessionId: 'hub-a' }),
  })
  const start = t.find('watch_start')
  const out = String(await start.execute({ repo: 'acme/x', targetSessionId: 'target-x', intervalSec: 600, format: 'json' }))
  assert.match(out, /session propriétaire/, 'doit refuser et expliquer la propriété')
  const w = JSON.parse(t.readFileSync(t.join(t.dir, 'watchers.json'), 'utf8')).watchers['acme/x#target-x']
  assert.equal(w.intervalSec, 60, 'intervalSec ne doit pas être modifié — c’est un dépassement de droits confirmé en pratique')
  assert.equal(w.ownerSessionId, 'hub-a')
})

test('cas 7 : le créateur de la veille (owner) peut modifier la veille qu’il a déléguée', async () => {
  const t = await bootTools('hub-a', {
    'acme/x#target-x': entryOf('acme/x#target-x', 'acme/x', 'target-x', { ownerSessionId: 'hub-a' }),
  })
  const start = t.find('watch_start')
  const out = String(await start.execute({ repo: 'acme/x', targetSessionId: 'target-x', intervalSec: 600, format: 'json' }))
  assert.doesNotMatch(out, /session propriétaire/)
  const w = JSON.parse(t.readFileSync(t.join(t.dir, 'watchers.json'), 'utf8')).watchers['acme/x#target-x']
  assert.equal(w.intervalSec, 600, 'le owner doit pouvoir modifier')
})

test('cas 7/8 : stop doit arrêter la sienne, pas celle déléguée à un autre', async () => {
  const t = await bootTools('hub-a', {
    'acme/dup#hub-a': entryOf('acme/dup#hub-a', 'acme/dup', 'hub-a'),
    'acme/dup#target-y': entryOf('acme/dup#target-y', 'acme/dup', 'target-y', { ownerSessionId: 'hub-a' }),
  })
  const stop = t.find('watch_stop')
  await stop.execute({ repo: 'acme/dup', format: 'json' })
  const w = JSON.parse(t.readFileSync(t.join(t.dir, 'watchers.json'), 'utf8')).watchers
  assert.equal(w['acme/dup#hub-a'].enabled, false, 'sa propre veille doit être arrêtée (la recherche directe par id prime)')
  assert.equal(w['acme/dup#target-y'].enabled, true, 'celle déléguée à un autre ne doit pas être arrêtée par erreur')
})

test('complément du cas 8 : un tiers ne peut pas non plus arrêter la veille d’un autre par stop', async () => {
  const t = await bootTools('session-B', {
    'acme/secret#victim': entryOf('acme/secret#victim', 'acme/secret', 'victim'),
  })
  const stop = t.find('watch_stop')
  const out = String(await stop.execute({ repo: 'acme/secret', format: 'json' }))
  assert.match(out, /no watcher|error/i, 'doit être introuvable / refusé')
  const w = JSON.parse(t.readFileSync(t.join(t.dir, 'watchers.json'), 'utf8')).watchers
  assert.equal(w['acme/secret#victim'].enabled, true, 'la veille d’un autre doit toujours tourner')
})

// ── Visibilité et protection en écriture du panneau (finalisation de l’audit MEDIUM-1)───────────────────────────
// Ces trois cas verrouillent « la veille déléguée : le destinataire et le créateur peuvent l’utiliser ; un tiers ne la voit pas et ne peut pas la gérer ».

test('canManageWatcher : le destinataire et le créateur de la veille comptent, pas un tiers', () => {
  const w = { sessionId: 'target-x', ownerSessionId: 'hub-a' }
  assert.equal(__test.canManageWatcher(w, 'target-x'), true, 'le destinataire doit pouvoir gérer')
  assert.equal(__test.canManageWatcher(w, 'hub-a'), true, 'le créateur de la veille doit pouvoir gérer')
  assert.equal(__test.canManageWatcher(w, 'session-B'), false, 'un tiers ne doit pas pouvoir gérer')
  // Ancien état (sans ownerSessionId) : seul le destinataire peut gérer, comportement identique à l’ancienne version
  const old = { sessionId: 's1' }
  assert.equal(__test.canManageWatcher(old, 's1'), true)
  assert.equal(__test.canManageWatcher(old, 's2'), false)
  // les valeurs vides ne doivent pas passer inopinément
  assert.equal(__test.canManageWatcher(null, 's1'), false)
  assert.equal(__test.canManageWatcher(w, ''), false)
})

test('visibilité de watch_status : le créateur voit la veille qu’il a déléguée, un tiers non', async () => {
  const mkState = (dir, extra) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers: extra }), 'utf8')
  }
  const base = { provider: 'github', enabled: true, intervalSec: 60, cursor: null, seen: {},
    lastReported: {}, cooldownMs: 0, ackLabel: 'SuperAgent:traité', priority: {}, executionMode: 'inline', kind: 'issue' }
  const watchers = {
    'acme/x#target-x': { ...base, id: 'acme/x#target-x', repo: 'acme/x', sessionId: 'target-x', ownerSessionId: 'hub-a' },
  }

  for (const [who, shouldSee] of [['hub-a', true], ['target-x', true], ['session-B', false]]) {
    const dir = tempDir('zhuli-vis-' + who + '-')
    mkState(dir, watchers)
    process.env.DSH_SUPERAGENT_STATE = dir
    const bag = []
    const me = { id: who }
    const mod = await import('../lib/index.js?vis=' + who + '=' + Date.now())
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => me, get: (id) => ({ id, status: 'idle' }) } : null),
      effect: (fn) => fn(), inject: () => {}, on() {},
    })
    const status = JSON.parse(await bag.find((t) => t.name === 'watch_status').execute({ format: 'json' }))
    // les entrées de la sortie de statusView n’ont pas d’id (seulement repo/état etc.) : correspondance par repo
    const seen = (status.watchers || []).some((w) => w.repo === 'acme/x')
    assert.equal(seen, shouldSee, who + ' : visibilité incorrecte (attendu ' + shouldSee + ')')
  }
})

// ── Boucle d’accusé de réception (« attente d’accusé » de l’objective)──────────────────────────────
// La décision « l’accusé de réception ne demande aucun nouveau code » — ce test est la preuve exécutable de cette décision.
// Cœur : pour une veille créée par délégation, sessionId est celui du destinataire ; quand il acke,
// `currentInitiator() === w.sessionId` est naturellement égal : pas besoin d’ouvrir une brèche dans la protection inter-sessions de #54.
test('boucle d’accusé de réception : le destinataire peut acker la veille qu’il a reçue, un tiers non', async () => {
  const mkState = (dir) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers: {
      'acme/rx#target-x': {
        id: 'acme/rx#target-x', repo: 'acme/rx', provider: 'github', sessionId: 'target-x',
        ownerSessionId: 'hub-a', kind: 'issue', enabled: true, intervalSec: 60,
        cursor: null, seen: {}, lastReported: {}, cooldownMs: 0,
        ackLabel: 'SuperAgent:traité', priority: {}, executionMode: 'inline',
      },
    } }), 'utf8')
  }
  const boot = async (who, dir) => {
    const bag = []
    const mod = await import('../lib/index.js?ack=' + who + '=' + Date.now())
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: who }), get: (id) => ({ id, status: 'idle' }) } : null),
      effect: (fn) => fn(), inject: () => {}, on() {},
    })
    return bag
  }

  // Destinataire : doit réussir
  const dirA = tempDir('zhuli-rx-a-')
  mkState(dirA)
  process.env.DSH_SUPERAGENT_STATE = dirA
  const bagA = await boot('target-x', dirA)
  const okOut = String(await bagA.find((t) => t.name === 'watch_ack').execute({ repo: 'acme/rx', number: 1, format: 'json' }))
  assert.ok(/"ok":\s*true/.test(okOut), 'le destinataire doit pouvoir acker la veille qu’il a reçue (prémisse de la boucle d’accusé) : ' + okOut.slice(0, 200))

  // Tiers : doit être refusé
  const dirB = tempDir('zhuli-rx-b-')
  mkState(dirB)
  process.env.DSH_SUPERAGENT_STATE = dirB
  const bagB = await boot('stranger', dirB)
  const badOut = String(await bagB.find((t) => t.name === 'watch_ack').execute({ repo: 'acme/rx', number: 1, format: 'json' }))
  assert.ok(/error|autre session|aucune|no /i.test(badOut), 'un tiers ne doit pas pouvoir acker la veille d’un autre : ' + badOut.slice(0, 200))
})
