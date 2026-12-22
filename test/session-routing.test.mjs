// Fonctions pures d’adressage et boîte de réception des non routés (phase 1 du Hub)
//
// Ce module répond à une question : « une veille doit-elle réveiller, et réveiller qui ? ». Comme
// `decideWake` / `filterReason`, il a la même raison de changer, d’où sa place dans
// `lib/watch.js` plutôt que dans un fichier séparé.
//
// Deux contrats à verrouiller absolument :
// 1. **Fonctions pures** : ni lecture d’env, ni réseau, ni modification des paramètres — une règle
//    mal écrite ne doit pas arrêter tout le polling ;
// 2. **Sans correspondance, jamais de perte silencieuse** : renvoyer `unrouted` et laisser l’appelant
//    l’envoyer dans la boîte de réception ; pas dans `filteredLog` (seulement 5 entrées en
//    fenêtre glissante, trois tours et il ne reste plus rien).
import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveTarget, pushUnrouted, UNROUTED_MAX } from '../lib/watch.js'

const CANDIDATES = ['session-a', 'session-b']

test('Règles vides : renvoie unrouted et laisse les candidats tels quels (config zéro sans effet sur l’ancien comportement)', () => {
  const r = resolveTarget({ subject: 'repo:acme/x', rules: [], candidates: CANDIDATES })
  assert.equal(r.targetSessionId, null)
  assert.equal(r.reason, 'unrouted')
  assert.deepEqual(r.candidates, CANDIDATES, 'Les candidats doivent transiter, sinon le preset n’a aucun moyen de choisir')
})

test('La liaison explicite prime sur tout, et ne regarde pas le subject', () => {
  const r = resolveTarget({
    subject: 'chaîne sans aucun rapport',
    rules: [
      { kind: 'pattern', match: 'acme', sessionId: 'session-b' },
      { kind: 'explicit', sessionId: 'session-a' },
    ],
    candidates: CANDIDATES,
  })
  assert.equal(r.targetSessionId, 'session-a', 'La décision humaine a la priorité la plus haute')
  assert.equal(r.reason, 'explicit')
})

test('Une regex qui correspond renvoie la session associée ; sensible à l’ordre (la première correspondance gagne)', () => {
  const rules = [
    { id: 'first', kind: 'pattern', match: '^repo:acme/', sessionId: 'session-a' },
    { id: 'second', kind: 'pattern', match: 'acme', sessionId: 'session-b' },
  ]
  const r = resolveTarget({ subject: 'repo:acme/x', rules, candidates: CANDIDATES })
  assert.equal(r.targetSessionId, 'session-a')
  assert.equal(r.ruleId, 'first', 'Doit exposer quelle règle a correspondu, sinon impossible de remonter au problème')
})

test('Une regex cassée est sautée au lieu de lever une erreur (une règle mal écrite ne doit pas arrêter le polling)', () => {
  const rules = [
    { id: 'broken', kind: 'pattern', match: '([', sessionId: 'session-a' },
    { id: 'good', kind: 'pattern', match: 'acme', sessionId: 'session-b' },
  ]
  const r = resolveTarget({ subject: 'repo:acme/x', rules, candidates: CANDIDATES })
  assert.equal(r.targetSessionId, 'session-b', 'Mauvaise règle sautée, les suivantes continuent de matcher')
})

test('Quand les regex ne correspondent pas, on continue et on finit en unrouted', () => {
  const r = resolveTarget({
    subject: 'repo:other/y',
    rules: [{ kind: 'pattern', match: '^repo:acme/', sessionId: 'session-a' }],
    candidates: CANDIDATES,
  })
  assert.equal(r.targetSessionId, null)
  assert.equal(r.reason, 'unrouted')
})

test('Le niveau llm ne fait que laisser transiter les candidats, sans choisir (le module n’appelle pas le modèle)', () => {
  const r = resolveTarget({
    subject: 'repo:acme/x',
    rules: [{ kind: 'llm', candidates: CANDIDATES }],
    candidates: CANDIDATES,
  })
  assert.equal(r.targetSessionId, null, 'Le module ne doit pas choisir à la place du preset')
  assert.equal(r.reason, 'llm')
  assert.deepEqual(r.candidates, CANDIDATES)
})

test('Une règle dont le sessionId est vide/blanc est sautée, sans renvoyer de cible vide', () => {
  for (const bad of ['', '   ', null, undefined]) {
    const r = resolveTarget({
      subject: 'repo:acme/x',
      rules: [{ kind: 'pattern', match: 'acme', sessionId: bad }],
      candidates: CANDIDATES,
    })
    assert.equal(r.targetSessionId, null, 'sessionId=' + JSON.stringify(bad) + ' ne doit pas être pris pour une cible')
    assert.equal(r.reason, 'unrouted')
  }
})

test('Les null / non-objets du tableau de règles sont sautés, sans crash', () => {
  const r = resolveTarget({ subject: 'x', rules: [null, 42, 'str', { kind: 'explicit', sessionId: 'session-a' }], candidates: CANDIDATES })
  assert.equal(r.targetSessionId, 'session-a')
})

test('Les valeurs vides des candidats sont filtrées', () => {
  const r = resolveTarget({ subject: 'x', rules: [], candidates: ['a', '', '  ', null, 'b'] })
  assert.deepEqual(r.candidates, ['a', 'b'])
})

test('Fonction pure : ne modifie pas les paramètres (rules / candidates inchangés)', () => {
  const rules = [{ kind: 'pattern', match: 'acme', sessionId: 'session-a' }]
  const candidates = [...CANDIDATES]
  const rulesSnapshot = JSON.stringify(rules)
  resolveTarget({ subject: 'repo:acme/x', rules, candidates })
  assert.equal(JSON.stringify(rules), rulesSnapshot, 'rules ne doit pas être modifié')
  assert.deepEqual(candidates, CANDIDATES, 'candidates ne doit pas être modifié')
})

// ── Boîte de réception des non routés ──────────────────────────────────
test('pushUnrouted : ajoute à la fin, sans modifier le paramètre', () => {
  const before = [{ at: 't1' }]
  const after = pushUnrouted(before, { at: 't2' })
  assert.equal(before.length, 1, 'Le paramètre ne doit pas être modifié (fonction pure)')
  assert.equal(after.length, 2)
  assert.equal(after[after.length - 1].at, 't2', 'Le nouveau est à la fin')
})

test('pushUnrouted : au-delà du plafond, jette le plus ancien, pas le plus récent', () => {
  // Horodatages réels : la troncature trie par `at` et jette le plus ancien ; de fausses chaînes ('t10' < 't2') trieraient mal
  const stamp = (i) => new Date(Date.UTC(2026, 11, 2, 10, 0, i)).toISOString()
  const many = Array.from({ length: UNROUTED_MAX }, (_, i) => ({ at: stamp(i) }))
  const after = pushUnrouted(many, { at: stamp(UNROUTED_MAX) })
  assert.equal(after.length, UNROUTED_MAX, 'La longueur est bornée')
  assert.ok(after.some((r) => r.at === stamp(UNROUTED_MAX)), 'Le plus récent doit être conservé')
  assert.ok(!after.some((r) => r.at === stamp(0)), 'C’est le plus ancien qui est jeté')
})

test('La capacité de pushUnrouted doit être nettement supérieure aux 5 entrées de filteredLog', () => {
  assert.ok(UNROUTED_MAX >= 20, 'La boîte de réception est une file traitée par des humains, pas une fenêtre de débogage de 5 entrées')
})

test('pushUnrouted : un paramètre non tableau est traité comme un tableau vide', () => {
  assert.equal(pushUnrouted(null, { at: 'x' }).length, 1)
  assert.equal(pushUnrouted(undefined, { at: 'x' }).length, 1)
})

// ── hub_route de bout en bout : décision + persistance dans la boîte de réception ──────────
test('hub_route : en cas de correspondance renvoie la cible, sinon enregistre dans la boîte de réception et laisse lire dans l’état', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { readFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-hubroute-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'

  const bag = []
  const me = { id: 'hub-a' }
  const mod = await import('../lib/index.js?hubroute=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => me, get: (id) => ({ id, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  assert.ok(route, 'hub_route doit être enregistré')

  // Correspondance
  const hit = JSON.parse(await route.execute({
    subject: 'repo:acme/x',
    rules: [{ kind: 'pattern', match: 'acme', sessionId: 'session-a' }],
    candidates: ['session-a'],
    format: 'json',
  }))
  assert.equal(hit.targetSessionId, 'session-a')
  assert.equal(hit.recorded, false, 'Une correspondance ne doit pas aller dans la boîte de réception')

  // Pas de correspondance → persistance
  const miss = JSON.parse(await route.execute({
    subject: 'repo:other/y',
    rules: [{ kind: 'pattern', match: 'acme', sessionId: 'session-a' }],
    candidates: ['session-a', 'session-b'],
    format: 'json',
  }))
  assert.equal(miss.targetSessionId, null)
  assert.equal(miss.recorded, true, 'Le non routé doit être enregistré dans la boîte de réception (jamais de perte silencieuse)')

  const state = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  assert.ok(Array.isArray(state.unrouted), 'L’état doit contenir un tableau unrouted')
  assert.equal(state.unrouted.length, 1)
  const row = state.unrouted[0]
  assert.equal(row.subject, 'repo:other/y', 'Doit enregistrer le subject de l’instant, sinon il sera impossible d’analyser ensuite ce qui manque à la règle')
  assert.deepEqual(row.candidates, ['session-a', 'session-b'], 'Doit enregistrer les candidats de l’instant')
  assert.ok(row.at, 'Doit avoir un horodatage')
})

test('hub_route : avec record=false, juge seulement, sans enregistrer', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { readFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  // Crée son propre répertoire, sans lire le process.env laissé par le test précédent — c’est un
  // couplage implicite qui rougit en CI quand l’ordre ou le parallélisme change (réellement rougi
  // deux fois le 2026-12-02).
  const dir = tempDir('zhuli-recfalse-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const before = (() => {
    try { return (JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted || []).length } catch { return 0 }
  })()
  const bag = []
  const mod = await import('../lib/index.js?hubroute2=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (id) => ({ id }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  const out = JSON.parse(await route.execute({ subject: 'x', rules: [], candidates: [], record: false, format: 'json' }))
  assert.equal(out.reason, 'unrouted')
  assert.equal(out.recorded, false, 'record=false ne doit rien enregistrer')
  const after = (() => {
    try { return (JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted || []).length } catch { return 0 }
  })()
  assert.equal(after, before, 'Le nombre d’entrées de la boîte de réception ne doit pas changer')
})

test('hub_route : les candidats incluent automatiquement « les sessions déjà configurées » (le plugin ne peut pas énumérer les sessions de l’hôte)', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-known-')
  mkdirSync(dir, { recursive: true })
  // Déjà dans l’état : une veille à soi (sessionId=a) + une veille déléguée (sessionId=b, owner=c)
  const base = { provider: 'github', enabled: true, intervalSec: 60, cursor: null, seen: {},
    lastReported: {}, cooldownMs: 0, ackLabel: 'SuperAgent:traité', priority: {}, executionMode: 'inline', kind: 'issue' }
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers: {
    'o/a#session-a': { ...base, id: 'o/a#session-a', repo: 'o/a', sessionId: 'session-a' },
    'o/b#session-b': { ...base, id: 'o/b#session-b', repo: 'o/b', sessionId: 'session-b', ownerSessionId: 'session-c' },
  } }), 'utf8')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'

  const bag = []
  const mod = await import('../lib/index.js?known=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    // Appel en tant que session-c : c’est l’ownerSessionId de la veille déléguée o/b.
    // Les candidats se déduisent des « sessions qui me concernent », donc l’appelant doit vraiment
    // être concerné (depuis 2.0.23, la fuite est verrouillée).
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'session-c' }), get: (id) => ({ id }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')

  // Sans candidats fournis : déduction par l’état
  const out = JSON.parse(await route.execute({ subject: 'x', rules: [{ kind: 'llm' }], format: 'json' }))
  assert.equal(out.reason, 'llm')
  // Ne devrait voir que « ce qui me concerne » : session-b est déléguée par moi (session-c),
  // session-a n’a rien à voir. Depuis 2.0.23, les candidats ne sont plus la liste complète des
  // sessions (cela reviendrait à fuiter les id des autres) — voir le test de fuite ci-dessous.
  assert.ok(out.candidates.includes('session-b'), 'Les candidats doivent inclure session-b, déléguée par moi-même :' + JSON.stringify(out.candidates))
  assert.ok(!out.candidates.includes('session-a'), 'Les sessions sans rapport ne devraient pas apparaître :' + JSON.stringify(out.candidates))
  assert.ok(!out.candidates.includes('session-c'), 'Ne devrait pas se mettre soi-même dans les candidats')

  // Ce que l’appelant fournit explicitement doit aussi être fusionné, sans doublon
  const out2 = JSON.parse(await route.execute({
    subject: 'x',
    rules: [{ kind: 'llm' }],
    candidates: ['session-a', 'session-extra'],
    format: 'json',
  }))
  assert.ok(out2.candidates.includes('session-extra'), 'Les candidats explicites doivent être conservés')
  assert.equal(out2.candidates.filter((v) => v === 'session-a').length, 1, 'Dédoublonnage')
})

// ── L’horodatage des instantanés doit être injectable (sinon les garde-fous dérivent avec la date) ──
// Incident mesuré : `first-run.mjs` fabriquait ses fixtures avec un NOW fixe (2026-11-02), mais
// `stalenessNote` n’utilisait pas le now fourni et retombait sur Date.now() ; « aujourd’hui
// 2026-12-02 » moins « fixture 2026-11-02 » faisait exactement 30 jours, et l’instantané affichait
// « inertie de 30 jours » sans raison. Ce bug s’était retrouvé écrit dans la référence
// d’instantanés : chez un tiers, changer de date en CI faisait rougir.
test('stalenessNote utilise le now fourni, sans retomber sur l’horloge réelle', async () => {
  const { stalenessNote } = await import('../lib/gh-format.js')
  // Une entrée « inactive depuis 60 jours »
  const item = { state: 'open', updated_at: '2026-01-01T00:00:00.000Z' }
  const fixedNow = Date.parse('2026-03-02T00:00:00.000Z') // exactement 60 jours
  const withNow = stalenessNote(item, { now: fixedNow })
  assert.match(withNow, /Inactif depuis 60 jours/, 'Quand un now est fourni, il doit servir au calcul :' + withNow)
  // Même entrée, now différent ⇒ le résultat doit changer (preuve que le paramètre est utilisé, pas le hasard)
  const laterNow = Date.parse('2026-03-12T00:00:00.000Z') // 70 jours
  assert.match(stalenessNote(item, { now: laterNow }), /Inactif depuis 70 jours/)
})

test('La génération d’instantanés passe le NOW fixe au rendu (sans dépendre du jour courant)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../scripts/first-run.mjs', import.meta.url), 'utf8')
  const calls = src.match(/formatWatchText\([^)]*\{[\s\S]*?\}\)/g) || []
  assert.ok(calls.length >= 2, 'Au moins deux appels à formatWatchText')
  for (const call of calls) {
    assert.ok(/now:\s*NOW/.test(call), 'Chacun doit passer now: NOW, sinon les instantanés dérivent avec la date :\n' + call.slice(0, 160))
  }
})

// ── Les raisons de report ne doivent pas être écrasées en une seule phrase ─────
// Sur une capture d’écran réelle, le panneau n’affichait que « en attente · session occupée,
// réessai au prochain tour » — alors que `decideWake` distingue pourtant « agent busy » et
// « N sous-tâches en cours ». Jeter la raison précise pour n’écrire qu’une phrase unique,
// le client ne sait plus s’il doit attendre, arrêter les sous-tâches, ou s’il s’agit d’autre chose.
test('Les raisons précises de decideWake doivent être distinguables (pas d’écrasement en une phrase par la couche supérieure)', async () => {
  const { decideWake } = await import('../lib/watch.js')
  const agentBusy = decideWake('running', { known: true, running: 0 })
  const subagentBusy = decideWake('idle', { known: true, running: 3 })

  assert.equal(agentBusy.ok, false)
  assert.equal(subagentBusy.ok, false)
  // Les deux raisons doivent différer, sinon la couche supérieure ne peut donner qu’un vague « session occupée »
  assert.notEqual(agentBusy.reason, subagentBusy.reason, 'Les deux causes d’occupation doivent être discernables')
  assert.match(subagentBusy.reason, /Sous-tâches/, 'Dire que des sous-tâches tournent')
  assert.match(agentBusy.reason, /Session occupée \(running\)/, 'Dire l’état de l’agent')
  // Libres tous les deux, on laisse passer
  assert.equal(decideWake('idle', { known: true, running: 0 }).ok, true)
  // Échec de la sonde de sous-tâches (known:false) ne doit pas bloquer la porte
  assert.equal(decideWake('idle', { known: false, running: 0 }).ok, true)
})

// ── Trois vrais défauts trouvés par le groupe A en double aveugle (Lead a reproduit
// indépendamment, 2026-12-02) ────
test('ReDoS : les répétitions de branches nullables / les quantificateurs imbriqués ne bloquent pas de façon synchrone (ont déjà bloqué 1107 ms)', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  const cases = [
    ['(a|a)*b', 'a'.repeat(24)],   // repetition d’une branche nullable
    ['(a+)+b', 'a'.repeat(24)],    // quantificateur imbriqué
    ['(a*)*c', 'a'.repeat(24)],
  ]
  for (const [pattern, subject] of cases) {
    const t0 = Date.now()
    let ticks = 0
    const timer = setInterval(() => { ticks += 1 }, 10)
    const r = resolveTarget({ subject, rules: [{ kind: 'pattern', match: pattern, sessionId: 's1' }], candidates: ['s1'] })
    const ms = Date.now() - t0
    clearInterval(timer)
    // Critère : ne pas bloquer longtemps la boucle d’événements (normalement quelques millisecondes)
    assert.ok(ms < 200, pattern + ' a bloqué ' + ms + 'ms (doit être <200ms)')
    assert.equal(r.targetSessionId, null, pattern + ' devrait être traité comme une non-correspondance et sauté')
  }
})

test('Les regex normales restent efficaces : la protection ne doit pas couper la fonctionnalité', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  const ok = resolveTarget({
    subject: 'repo:acme/widgets',
    rules: [{ kind: 'pattern', match: '^repo:acme/', sessionId: 's1' }],
    candidates: ['s1'],
  })
  assert.equal(ok.targetSessionId, 's1', 'Une regex normale doit toujours correspondre quand elle le doit')
  // Une regex normale avec groupes (non repetitive) doit aussi fonctionner
  const grouped = resolveTarget({
    subject: 'issue #42 bug',
    rules: [{ kind: 'pattern', match: '(issue|pr) #\\d+', sessionId: 's2' }],
    candidates: ['s2'],
  })
  assert.equal(grouped.targetSessionId, 's2', 'Une regex avec groupes mais sans répétition ne doit pas être tuée par erreur')
})

test('Un subject trop long n’est pas donné aux regex (une entrée externe ne peut pas être infinie)', async () => {
  const { resolveTarget, PATTERN_SUBJECT_MAX } = await import('../lib/watch.js')
  const r = resolveTarget({
    subject: 'a'.repeat(PATTERN_SUBJECT_MAX + 1),
    rules: [{ kind: 'pattern', match: '^a+$', sessionId: 's1' }],
    candidates: ['s1'],
  })
  assert.equal(r.targetSessionId, null, 'Un subject trop long est traité comme une non-correspondance')
})

test('Une règle llm ne doit pas avaler les règles qui suivent (a empêché toute évaluation des explicit)', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  // llm écrit avant, explicit écrit après : l’explicit doit toujours pouvoir correspondre
  const r = resolveTarget({
    subject: 'x',
    rules: [{ kind: 'llm' }, { kind: 'explicit', sessionId: 's9' }],
    candidates: ['s1', 's9'],
  })
  assert.equal(r.targetSessionId, 's9', 'La liaison explicite placée après llm doit rester accessible')
  assert.equal(r.reason, 'explicit')

  // S’il n’y a que llm et aucune autre règle, renvoie quand même les candidats llm au preset
  const only = resolveTarget({ subject: 'x', rules: [{ kind: 'llm' }], candidates: ['s1'] })
  assert.equal(only.reason, 'llm')
  assert.equal(only.targetSessionId, null, 'Le niveau llm ne choisit pas')
})

// ── Blocker 1 : hub_route ne doit pas mentir sur le « routé » ────────────────
// Auparavant, dès qu’une règle correspondait, targetSessionId était renvoyé, sans vérifier que la
// cible était livrable ; or watch_start refuse indépendamment les sessions mortes / worker-* / les
// id trop longs. Deux critères incohérents ⇒ l’événement n’est ni dans la boîte de réception, ni
// chez aucun watcher = disparition sans trace, ce qui viole « jamais de perte silencieuse ».
test('hub_route : quand la cible est inaccessible, rétrograde en non routé et laisse une trace, sans mentir sur le routage', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-unreach-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const bag = []
  const mod = await import('../lib/index.js?unreach=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    // Clé : aucune session n’existe (get renvoie undefined)
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'hub' }), get: () => undefined } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')

  // Le critère ne regarde que la **valeur de retour de l’outil**, sans lire le disque : les détails
  // de persistance relèvent du test de merge ci-dessus. Auparavant, ce test vérissait à la fois la
  // valeur de retour et le contenu disque — or celui-ci dépendait d’autres tests du même répertoire :
  // vert sur cette machine, rouge en CI quand l’ordre ou le parallélisme changeait (rougi deux fois
  // le 2026-12-02).
  const cases = [
    ['session morte', 'dead-session'],
    ['worker', 'worker-abc'],
    ['id trop long', 'x'.repeat(201)],
  ]
  for (const [label, sid] of cases) {
    const out = JSON.parse(await route.execute({
      subject: 'x', rules: [{ kind: 'explicit', sessionId: sid }], candidates: ['s1'], format: 'json',
    }))
    assert.equal(out.targetSessionId, null, label + ' : inaccessible, ne devrait pas donner de cible')
    assert.equal(out.recorded, true, label + ' : doit être enregistré dans la boîte de réception (sinon l’événement disparaît)')
    assert.equal(out.reason, 'unrouted', label + ' : le reason devrait rétrograder à unrouted')
  }
})

// ── Fusion concurrente de la boîte de réception (groupe A en double aveugle, High ; Lead a
// reproduit : 4 processus écrivant 20 entrées chacun, il n’en restait que 24) ──────
test('Fusion writeState : la boîte des non routés fusionne par union de contenu, pas d’écrasement du dernier écrivant', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-merge-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  // On pose d’abord une boîte « déjà sur le disque »
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({
    watchers: {},
    unrouted: [
      { at: '2026-12-02T01:00:00.000Z', subject: 'disk-a', reason: 'unrouted' },
      { at: '2026-12-02T02:00:00.000Z', subject: 'disk-b', reason: 'unrouted' },
    ],
  }), 'utf8')

  const bag = []
  const mod = await import('../lib/index.js?mgmerge=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'hub' }), get: (id) => ({ id, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  await route.execute({ subject: 'mem-c', rules: [], candidates: [], format: 'json' })

  const state = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const subjects = (state.unrouted || []).map((r) => r.subject)
  assert.ok(subjects.includes('disk-a'), 'Les entrées déjà sur le disque ne doivent pas être écrasées :' + JSON.stringify(subjects))
  assert.ok(subjects.includes('disk-b'))
  assert.ok(subjects.includes('mem-c'), 'Ce qui vient d’écrire doit aussi être là')
})

// ── La liste de candidats ne doit pas devenir un canal de fuite du roster des sessions
// (groupe A en double aveugle, High) ──────────
// Auparavant, knownSessions() renvoyait sans condition tous les id de sessions : n’importe quelle
// session appelait hub_route une fois et obtenait les id des autres (mesure du groupe A : CAROL
// obtainait ALICE/BOB).
test('Les candidats de hub_route ne contiennent que les sessions en rapport avec soi, sans fuiter les autres', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-scope-')
  mkdirSync(dir, { recursive: true })
  const base = {
    provider: 'github', enabled: true, intervalSec: 60, cursor: null, seen: {}, lastReported: {},
    cooldownMs: 0, ackLabel: 'x', priority: {}, executionMode: 'inline', kind: 'issue',
  }
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers: {
    'o/a#ALICE': { ...base, id: 'o/a#ALICE', repo: 'o/a', sessionId: 'ALICE' },
    'o/b#BOB': { ...base, id: 'o/b#BOB', repo: 'o/b', sessionId: 'BOB', ownerSessionId: 'ALICE' },
  } }), 'utf8')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const as = async (who) => {
    const bag = []
    const mod = await import('../lib/index.js?scope=' + who + '=' + Date.now())
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: who }), get: (id) => ({ id, status: 'idle' }) } : null),
      effect: (fn) => fn(), inject: () => {}, on() {},
    })
    const r = bag.find((t) => t.name === 'hub_route')
    const out = JSON.parse(await r.execute({ subject: 'x', rules: [{ kind: 'llm' }], candidates: [], format: 'json' }))
    return out.candidates
  }

  const alice = await as('ALICE')
  assert.ok(alice.includes('BOB'), 'ALICE devrait voir BOB, qu’elle a délégué :' + JSON.stringify(alice))
  assert.ok(!alice.includes('ALICE'), 'Ne devrait pas se mettre soi-même dans les candidats')
  const carol = await as('CAROL')
  assert.deepEqual(carol, [], 'Une session sans rapport ne devrait obtenir aucun id d’autrui :' + JSON.stringify(carol))
})

// ── Dédoublonnage de la boîte de réception (groupe A en double aveugle, Medium : le bruit
// répétitif chassait les vrais événements) ──────
test('pushUnroutedDedup : même subject+reason ne laisse qu’une entrée et cumule le comptage', async () => {
  const { pushUnroutedDedup, unroutedKey } = await import('../lib/watch.js')
  assert.equal(unroutedKey({ subject: 'a', reason: 'r' }), unroutedKey({ subject: 'a', reason: 'r' }))
  assert.notEqual(unroutedKey({ subject: 'a', reason: 'r' }), unroutedKey({ subject: 'a', reason: 'llm' }))

  let list = []
  // Répétitions dans la même minute (scénario réel : la même source oscille plusieurs fois par
  // minute) — doivent fusionner à la granularité minute
  for (let i = 0; i < 10; i += 1) {
    list = pushUnroutedDedup(list, { subject: 'noisy', reason: 'unrouted', at: '2026-12-02T10:00:0' + (i % 10) + 'Z' })
  }
  assert.equal(list.length, 1, 'La même entrée dans la même minute ne doit pas inonder jusqu’à 10 lignes')
  assert.equal(list[0].seenCount, 10, 'Doit noter qu’elle est en fait arrivée 10 fois')
  // Position inchangée : ne doit pas s’insérer en tête parce qu’elle revient souvent
  list = pushUnroutedDedup(list, { subject: 'other', reason: 'unrouted', at: '2026-12-02T10:00:09Z' })
  assert.equal(list[0].subject, 'noisy', 'Le premier arrivé reste en place')
})

test('Après déduplication, les vrais événements ne sont pas chassés du plafond par le bruit de même type', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-dedup-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const bag = []
  const mod = await import('../lib/index.js?dedup=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'hub' }), get: (id) => ({ id, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  // 60 entrées de bruit de même type + 2 vrais événements
  for (let i = 0; i < 60; i += 1) await route.execute({ subject: 'noisy', rules: [], candidates: [], format: 'json' })
  for (const s of ['real-1', 'real-2']) await route.execute({ subject: s, rules: [], candidates: [], format: 'json' })

  const rows = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted || []
  const subjects = rows.map((r) => r.subject)
  assert.ok(subjects.includes('real-1') && subjects.includes('real-2'), 'Les vrais événements doivent encore être là :' + JSON.stringify(subjects))
  assert.equal(subjects.filter((s) => s === 'noisy').length, 1, 'Le bruit de même type ne laisse qu’une seule entrée')
})

// ── Nettoyage de la boîte de réception (groupe A en double aveugle, Medium : entrée sans sortie) ──
// Une boîte qui n’accepte que des entrées = le bruit d’une mauvaise config occupe une place
// définitive ; l’utilisateur ni ne peut le traiter, ni ne voit l’ensemble. Ce n’est plus « jamais de
// perte silencieuse », mais « jamais de nettoyage ». Le nettoyage doit être déclenché par un humain.
test('dropUnrouted : correspond par subject (pas par clé interne)', async () => {
  const { dropUnrouted } = await import('../lib/watch.js')
  const list = [
    { subject: 'repo:a', reason: 'unrouted' },
    { subject: 'repo:b', reason: 'unrouted' },
    { subject: 'repo:a', reason: 'llm' },
  ]
  const out = dropUnrouted(list, ['repo:a'])
  assert.deepEqual(out.map((r) => r.subject), ['repo:b'], 'Les différents reason d’un même subject sont nettoyés ensemble')
  assert.equal(list.length, 3, 'Ne modifie pas le paramètre')
  assert.deepEqual(dropUnrouted(list, []).length, 3, 'Une liste vide ne touche aucune entrée')
})

test('hub_inbox : peut lister, supprimer par subject, vider, et exige confirm pour écrire', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-inbox-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const bag = []
  const mod = await import('../lib/index.js?inbox=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'hub' }), get: (id) => ({ id, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  const inbox = bag.find((t) => t.name === 'hub_inbox')
  assert.ok(inbox, 'hub_inbox doit être enregistré')
  for (const s of ['a', 'b', 'c']) await route.execute({ subject: s, rules: [], candidates: [], format: 'json' })

  const listed = JSON.parse(await inbox.execute({ format: 'json' }))
  assert.equal(listed.count, 3)

  // Sans confirm, l’écriture est interdite
  const refused = String(await inbox.execute({ clear: true }))
  assert.match(refused, /confirm/i, 'Une écriture sans confirm doit être refusée :' + refused)
  assert.equal(JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted.length, 3, 'En cas de refus, ne doit pas toucher aux données')

  // Suppression par subject
  const dropped = JSON.parse(await inbox.execute({ drop: ['a'], confirm: true, format: 'json' }))
  assert.equal(dropped.removed, 1)
  const left = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted.map((r) => r.subject)
  assert.deepEqual(left, ['b', 'c'], 'Le nettoyage doit vraiment écrire sur le disque (la logique de fusion ne doit pas le faire revenir) :' + JSON.stringify(left))

  // Vidage
  const cleared = JSON.parse(await inbox.execute({ clear: true, confirm: true, format: 'json' }))
  assert.equal(cleared.removed, 2)
  assert.equal(JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted.length, 0)

  // Après vidage, les nouveaux événements doivent encore entrer normalement
  await route.execute({ subject: 'after-clear', rules: [], candidates: [], format: 'json' })
  const after = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted.map((r) => r.subject)
  assert.deepEqual(after, ['after-clear'], 'Le vidage ne doit pas casser la boîte de réception')
})

// ── La déduplication ne doit pas fusionner à tort des événements distincts (vrai défaut trouvé par
// l’autocontrôle du Lead) ──────────
// La première version de la clé de déduplication n’avait que subject+reason : les issues #1 et #2
// d’un même dépôt étaient fusionnées comme un seul événement, la seconde étant alors perdue
// silencieusement — or tout le sens de la boîte de réception est « jamais de perte silencieuse ».
test('La déduplication suit l’identité de l’événement : issues distinctes non fusionnées, bruit de la même minute fusionné', async () => {
  const { pushUnroutedDedup } = await import('../lib/watch.js')
  // Les issues distinctes se distinguent par le **numéro porté par le subject lui-même** (le
  // subject est l’identifiant d’événement fourni par l’appelant) : `repo:acme/x#42` et
  // `repo:acme/x#43` sont naturellement différents.
  let byIssue = []
  byIssue = pushUnroutedDedup(byIssue, { subject: 'repo:acme/x#42', reason: 'unrouted', at: '2026-12-02T10:00:00Z' })
  byIssue = pushUnroutedDedup(byIssue, { subject: 'repo:acme/x#43', reason: 'unrouted', at: '2026-12-02T10:00:00Z' })
  assert.equal(byIssue.length, 2, 'Quand le subject porte un numéro, les issues distinctes doivent rester séparées')

  // Tandis qu’un même subject (l’appelant ne donne que le niveau dépôt) est « du mouvement
  // continu d’une même source » : le fusionner est correct
  let byRepo = []
  byRepo = pushUnroutedDedup(byRepo, { subject: 'repo:acme/x', reason: 'unrouted', at: '2026-12-02T10:00:00Z' })
  byRepo = pushUnroutedDedup(byRepo, { subject: 'repo:acme/x', reason: 'unrouted', at: '2026-12-02T10:00:01Z' })
  assert.equal(byRepo.length, 1, 'Un même subject doit fusionner (l’identité de déduplication ne contient pas le temps)')
  assert.equal(byRepo[0].seenCount, 2)

  // Sans identifiant mais dans la même minute : le bruit doit fusionner
  let noisy = []
  noisy = pushUnroutedDedup(noisy, { subject: 'noisy', reason: 'unrouted', at: '2026-12-02T10:00:01Z' })
  noisy = pushUnroutedDedup(noisy, { subject: 'noisy', reason: 'unrouted', at: '2026-12-02T10:00:45Z' })
  assert.equal(noisy.length, 1, 'Le bruit répétitif dans la même minute doit fusionner')
  assert.equal(noisy[0].seenCount, 2)

  // Un même subject à travers le temps : doit fusionner en une seule entrée (l’identité de
  // déduplication ne contient pas le temps). Emporter le temps ferait de chaque apparition d’un
  // même événement une nouvelle entrée — la déduplication serait totalement inefficace (mesuré :
  // une minute d’écart = 2 entrées).
  let spread = []
  spread = pushUnroutedDedup(spread, { subject: 'noisy', reason: 'unrouted', at: '2026-12-02T10:00:01Z' })
  spread = pushUnroutedDedup(spread, { subject: 'noisy', reason: 'unrouted', at: '2026-12-02T10:05:01Z' })
  assert.equal(spread.length, 1, 'Le mouvement répétitif d’un même subject doit fusionner')
  assert.equal(spread[0].seenCount, 2)
})

// ── Attente d’accusé de réception / canal de réponse (4e lot explicitement demandé dans l’objectif) ──
// Le document de conception 3.3 laissait une prémisse non vérifiée : le plugin peut-il utiliser
// l’API d’équipe de l’hôte ? Mesure du tour : non (ctx.get pendant apply et l’exécution des outils
// ne demande que agents, jamais agentTeams). On suit donc la branche « afficher livré, en
// attente, via l’historique de /state » — tous les critères reposent sur des champs existants.
test('receiptState : après livraison sans ack = livré, en attente ; après ack = traité', async () => {
  const { receiptState } = await import('../lib/watch.js')
  const now = Date.parse('2026-12-02T10:10:00Z')

  // Envoyé, l’autre n’a pas encore accusé réception
  const waiting = receiptState({ lastWake: '2026-12-02T10:00:00Z', lastAcked: null }, now)
  assert.equal(waiting.state, 'delivered-waiting', 'Envoyé sans ack = en attente')
  assert.equal(waiting.ageMs, 10 * 60 * 1000, 'Doit savoir calculer depuis combien de temps on attend')

  // L’autre a accusé réception, et après la livraison
  const acked = receiptState({
    lastWake: '2026-12-02T10:00:00Z',
    lastAcked: { at: '2026-12-02T10:05:00Z', numbers: [1] },
  }, now)
  assert.equal(acked.state, 'acked', 'Un ack postérieur à la livraison = traité')

  // L’ack date du tour précédent (antérieur à cette livraison) — ne doit pas compter comme traité cette fois
  const stale = receiptState({
    lastWake: '2026-12-02T10:08:00Z',
    lastAcked: { at: '2026-12-02T09:00:00Z' },
  }, now)
  assert.equal(stale.state, 'delivered-waiting', 'Un ancien ack ne doit pas compter comme traité pour cette livraison')
})

test('receiptState : échec de livraison et jamais livré doivent être séparés', async () => {
  const { receiptState } = await import('../lib/watch.js')
  // Échec de livraison = non livré, pas « en attente » (sinon l’utilisateur croirait l’autre occupé)
  assert.equal(receiptState({ lastWake: 'failed: busy' }).state, 'not-delivered')
  // Jamais livré
  assert.equal(receiptState({}).state, 'idle')
  assert.equal(receiptState(null).state, 'idle')
  // Les données cassées ne doivent pas lever d’erreur
  assert.equal(receiptState({ lastWake: 'not-a-date' }).state, 'idle')
})

// Le texte de l’accusé doit vraiment apparaître dans le résultat rendu.
// Attention : ne pas utiliser le render() de panel-harness pour l’assertion — le titre de ligne
// passe par le composant Orbit de l’hôte ; dans un harness nu, cette branche ne tient pas (mesuré :
// l’attribut title n’existe pas) et le test unitaire passerait à tort.
// On verrouille donc ici seulement « le serveur calcule le receipt et le place dans /state » ; le
// visuel est vérifié par un script de vrai navigateur.
test('La projection /state porte un receipt : les deux chemins issue et PR doivent l’avoir', async () => {
  const { receiptState } = await import('../lib/watch.js')
  // Critère côté serveur (fonction pure)
  const r = receiptState({
    lastWake: '2026-12-02T10:00:00Z',
    lastAcked: null,
  }, Date.parse('2026-12-02T10:30:00Z'))
  assert.equal(r.state, 'delivered-waiting')
  assert.equal(r.ageMs, 30 * 60 * 1000)

  // Dans le code de projection, les deux chemins appellent receiptState (assertion statique, pour
  // empêcher de ne modifier qu’un seul des deux)
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  // Depuis 2.0.80, receiptState a deux paramètres de plus (temps + sonde d’état de session) ; le
  // motif de correspondance est assoupli en conséquence. Les deux occurrences sont toujours exigées.
  const hits = (src.match(/receipt: receiptState\(w[,)]/g) || []).length
  assert.equal(hits, 2, 'Les deux projections issue et PR doivent porter un receipt, réel : ' + hits + ' occurrence(s)')
})

// ── Priorité des canaux de livraison et limite réelle de « l’injection pendant l’occupation » ──
// La documentation dit « l’injection pendant l’occupation peut renvoyer en double », mais ce point
// n’a jamais été vérifié. On verrouille ici la **partie vérifiable** : pendant l’occupation, on
// n’atteint jamais steer — wake() est bloqué par decideWake avant la livraison.
// Modifier cette porte n’est donc pas « aller plus vite », mais « ouvrir un chemin jamais parcouru ».
test('wake : pendant l’occupation, decideWake bloque et steer n’est jamais appelé', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-busy-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const calls = []
  const busy = { status: 'running', followup: () => calls.push('followup'), steer: () => calls.push('steer') }
  const mod = await import('../lib/index.js?busy=' + Date.now())
  mod.apply({
    tools: { register: () => {} },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'busy-1' }), get: () => busy } : undefined),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const wake = mod.__test && mod.__test.wake
  assert.equal(typeof wake, 'function', 'wake doit être exposé via __test, sinon cette assertion ne peut pas être vérifiée')

  const r = wake({ get: (n) => (n === 'agents' ? { get: () => busy } : undefined) }, 'busy-1', '[SuperAgent] a/b — 1 nouvelle activité.')
  assert.equal(r.ok, false, 'Pendant l’occupation, doit refuser')
  assert.equal(r.busy, true)
  assert.deepEqual(calls, [], 'Pendant l’occupation, aucun canal de livraison ne devrait être appelé (steer non plus)')
})

test('wake : à l’état libre, privilégie followup (steer n’est qu’un repli sans followup)', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-idle-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const calls = []
  const idle = { status: 'idle', followup: () => calls.push('followup'), steer: () => calls.push('steer') }
  const mod = await import('../lib/index.js?idle=' + Date.now())
  mod.apply({
    tools: { register: () => {} },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 's1' }), get: () => idle } : undefined),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const r = mod.__test.wake({ get: (n) => (n === 'agents' ? { get: () => idle } : undefined) }, 's1', '[SuperAgent] a/b — 1 nouvelle activité.')
  assert.equal(r.ok, true)
  assert.equal(r.via, 'followup', 'Quand les deux canaux sont là, choisit followup (il déclenche le moteur et devient un vrai tour utilisateur)')
  assert.deepEqual(calls, ['followup'], 'steer ne devrait pas être appelé')
})

// ── Blocker : le nettoyage doit se baser sur « la dernière valeur sous verrou », pas sur un
// instantané d’entrée (signalé par le groupe B en double aveugle, reproduit par Lead) ──
// Implémentation d’origine : list = readUnrouted() (instantané d’entrée) → next = drop(list) →
// writeState(unroutedReplace:true). Les événements écrits par d’autres entre « la lecture de l’instantané »
// et « l’écriture du retour » étaient effacés en bloc (mesuré : CONCURRENT disparaissait après drop).
// Correction : passer par unroutedMutator — ne calculer qu’après avoir obtenu la dernière valeur
// disque sous verrou.
//
// Ici, on verrouille directement le **contrat** plutôt que de simuler une chronologie : l’ancienne
// implémentation n’acceptait pas de mutator, donc l’assertion « la base reçue par le mutator est la
// dernière valeur disque » échoue nécessairement en cas de retour à l’ancien algorithme.
test('Nettoyage hub_inbox : calcule via unroutedMutator à partir de la dernière valeur sous verrou', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-conc-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const bag = []
  const mod = await import('../lib/index.js?conc=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'hub' }), get: (id) => ({ id, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')
  const inbox = bag.find((t) => t.name === 'hub_inbox')
  for (const s of ['a', 'b']) await route.execute({ subject: s, rules: [], candidates: [], format: 'json' })

  // Vérifie directement le contrat de writeState : la base reçue par le mutator doit être **la
  // dernière valeur sur le disque**
  const { __test } = mod
  assert.ok(__test && typeof __test.writeState === 'function', 'writeState doit être exposé via __test')

  // On place d’abord CONCURRENT sur le disque (simule un autre écrivain)
  const st = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  st.unrouted.push({ subject: 'CONCURRENT', reason: 'unrouted', at: new Date().toISOString() })
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify(st), 'utf8')

  let seenBase = null
  __test.writeState({ ...JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')), unrouted: [{ subject: 'STALE' }] }, {
    unroutedMutator: (current) => {
      seenBase = (current || []).map((r) => r.subject)
      return current
    },
  })
  assert.ok(seenBase && seenBase.includes('CONCURRENT'),
    'Le mutator doit recevoir la dernière valeur disque (y compris le CONCURRENT écrit en parallèle), réel : ' + JSON.stringify(seenBase))
  assert.ok(!seenBase.includes('STALE'),
    'Ne doit pas prendre pour base la liste périmée que tient l’appelant, réel : ' + JSON.stringify(seenBase))

  // De bout en bout : après drop, l’entrée concurrente est toujours là
  const after = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8')).unrouted.map((x) => x.subject)
  assert.ok(after.includes('CONCURRENT'), 'De bout en bout, ne doit pas non plus perdre :' + JSON.stringify(after))
})

// ── De bout en bout : corps du réveil → source.labels → subject → correspondance de règle ──────
// Cette chaîne était cassée : les labels n’étaient pas extraits (le côté source a été corrigé en
// 2.0.38), mais la documentation du preset n’indiquait pas au Hub d’emporter les labels quand il
// assemble le subject — le « routage par label » ne correspondait toujours pas. On parcourt ici
// toute la chaîne d’un coup ; maillon rompu = test rouge.
test('Routage par label de bout en bout : les labels du corps atteignent la correspondance de règle', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  const mod = await import('../lib/index.js?label-e2e=' + Date.now())
  const facts = mod.__test.wakeSourceFacts
  // La barre oblique inverse est construite via fromCharCode pour éviter d’être mangée par les
  // niveaux d’échappement du fichier de test
  const BS = String.fromCharCode(92)

  const body = '[SuperAgent] acme/widgets — 1 nouvelle activité.\n'
    + '- #42 (issue) Étiquettes : p1, bug Assignés : @x https://github.com/acme/widgets/issues/42'
  const src = facts(body, 'github')
  assert.equal(src.labels, 'p1,bug', 'Le côté source doit pouvoir extraire les labels')

  // Assemble le subject comme l’indique la doc du preset (tous les segments disponibles)
  const subject = [
    'channel:' + src.channel,
    'repo:' + src.repo,
    'cause:' + src.cause,
    src.labels ? 'labels:' + src.labels : null,
  ].filter(Boolean).join(' ')
  assert.ok(subject.includes('labels:p1,bug'), 'Le subject doit emporter le segment labels :' + subject)

  // Correspondance
  const hit = resolveTarget({ subject, rules: [{ kind: 'pattern', match: 'labels:p1' + BS + 'b', sessionId: 's-p1' }], candidates: [] })
  assert.equal(hit.targetSessionId, 's-p1', 'La règle de label doit correspondre')
  assert.equal(hit.reason, 'pattern')

  // Pas de fausse correspondance
  const miss = resolveTarget({ subject, rules: [{ kind: 'pattern', match: 'labels:p9' + BS + 'b', sessionId: 's-p9' }], candidates: [] })
  assert.equal(miss.targetSessionId, null, 'Un autre label ne doit pas correspondre par erreur')
  assert.equal(miss.reason, 'unrouted')
})

// ── deferReason doit être mis à jour avec l’erreur (défaut d’alerte mesuré) ───────
// Le panneau classe par deferReason : 'etag-stale' relève de « en attente » (gris), seul
// 'session-missing' utilise la couleur d’avertissement. Mesuré sur cette machine : la session cible
// d’une veille avait disparu depuis **1210 minutes**, lastError écrivait bien « la session n’est
// plus là », mais deferReason était resté au 'etag-stale' du tour précédent — le panneau
// l’affichait donc comme une douce « attente en cours », et l’utilisateur ne voyait pas du tout
// qu’il s’agissait d’une veille morte.
test('setEntryError : met à jour deferReason quand un code est fourni, efface l’ancienne valeur sinon', async () => {
  const mod = await import('../lib/index.js?defer=' + Date.now())
  const setErr = mod.__test.setEntryError
  assert.equal(typeof setErr, 'function', 'setEntryError doit être exposé aux tests unitaires')

  // Avec code : remplace l’ancienne classification douce
  const e1 = { deferReason: 'etag-stale', lastError: null }
  setErr(e1, 'Session introuvable', 'session-missing')
  assert.equal(e1.deferReason, 'session-missing', 'L’erreur doit remplacer le deferReason du tour précédent')
  assert.equal(e1.lastError, 'Session introuvable')
  assert.ok(e1.lastErrorAt, 'Doit enregistrer l’heure')

  // Sans code : l’ancienne valeur ne doit pas rester active au tour suivant (sinon elle s’affiche
// de nouveau comme « en attente »)
  const e2 = { deferReason: 'etag-stale' }
  setErr(e2, 'Autre erreur')
  assert.equal(e2.deferReason, undefined, 'L’ancien deferReason doit être effacé, sinon il masque la vraie panne')
})

// ── Boîte pleine : le nombre de perdus doit être signalé (la description de l’outil promet
// « never silently dropped ») ──
// Plafond de 50, au-delà on tronque en « jetant le plus ancien » — le compromis est juste (les
// événements récents méritent mieux de rester), mais **auparavant, c’était sans trace** : l’utilisateur
// ne voyait que 50 entrées, sans savoir que N avaient été chassées.
// Or la description de l’outil hub_route écrit « never silently dropped ». Promettre de ne rien
// perdre, en faire perdre, et se taire sur le nombre perdu — inadmissible.
test('hub_route : boîte pleine, doit signaler le nombre d’entrées chassées par le plafond', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-cap-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const bag = []
  const mod = await import('../lib/index.js?capmsg=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')

  // Remplir 50 entrées (sans déclencher de perte)
  for (let i = 0; i < 50; i++) await route.execute({ subject: 'e-' + i, rules: [], candidates: [] })
  const first = JSON.parse(await route.execute({ subject: 'e-50', rules: [], candidates: [], format: 'json' }))
  assert.equal(first.droppedByCap, 1, 'Quand la 51e entrée arrive, 1 devrait avoir été chassée')

  // Le mode texte doit aussi l’expliquer, pas seulement répondre « rien ne sera perdu »
  const txt = await route.execute({ subject: 'e-51', rules: [], candidates: [] })
  assert.match(String(txt), /entrées plus anciennes évincées/, 'La sortie texte doit signaler qu’une entrée a été chassée, réel : ' + txt)

  // Sans être pleine, ne rien inventer
  const dir2 = tempDir('zhuli-cap2-')
  mkdirSync(dir2, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir2
  const bag2 = []
  const mod2 = await import('../lib/index.js?capmsg2=' + Date.now())
  mod2.apply({
    tools: { register: (t) => bag2.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route2 = bag2.find((t) => t.name === 'hub_route')
  const ok = JSON.parse(await route2.execute({ subject: 'only', rules: [], candidates: [], format: 'json' }))
  assert.equal(ok.droppedByCap, undefined, 'Sans être pleine, droppedByCap ne devrait pas apparaître')
})

// ── Cible inaccessible : il faut dire « pourquoi » ──
// Correction du Blocker du groupe A en double aveugle : la règle a calculé une cible mais cette
// session n’existe pas — il faut rétrograder en non routé et laisser une trace (pas de disparition
// sans raison). Mais **la trace n’allait que dans la boîte de réception, invisible dans la valeur de
// retour** — l’appelant ne savait que « unrouted », pas « voulait livrer à gone, non livré car la
// session n’existe pas » ; pour diagnostiquer, il fallait fouiller le fichier d’état.
test('hub_route : cible inaccessible, renvoie rejectedTarget qui explique pourquoi', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-rej-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const bag = []
  const mod = await import('../lib/index.js?rejvis=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    // 'gone' est inaccessible ; les autres sessions sont normales
    get: (n) => (n === 'agents'
      ? { currentInitiator: () => ({ id: 'h' }), get: (i) => (i === 'gone' ? undefined : { id: i, status: 'idle' }) }
      : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')

  const r = JSON.parse(await route.execute({
    subject: 'evt', rules: [{ kind: 'explicit', sessionId: 'gone' }], candidates: ['alive'], format: 'json',
  }))
  assert.equal(r.targetSessionId, null, 'Une cible inaccessible doit rétrograder')
  assert.equal(r.reason, 'unrouted')
  assert.equal(r.recorded, true, 'Après rétrogradation, doit laisser une trace, pas disparaître sans raison')
  assert.ok(r.rejectedTarget, 'Doit signaler la cible rejetée, sinon l’appelant ignore ce qui s’est passé')
  assert.equal(r.rejectedTarget.sessionId, 'gone')
  assert.match(String(r.rejectedTarget.reason), /Session cible introuvable dans DSH/, 'Doit clarifier pourquoi la cible est inaccessible')

  // Le mode texte doit aussi l’expliquer
  const txt = await route.execute({ subject: 'e2', rules: [{ kind: 'explicit', sessionId: 'gone' }], candidates: ['alive'] })
  assert.match(String(txt), /est inaccessible/, 'La sortie texte doit expliquer la raison de la rétrogradation, réel : ' + txt)
})

// ── ack ne vaut pas classement (conclusion centrale de l’issue #82) ──────────
// « Traité » veut seulement dire que ce lot a été traité, pas que cette veille est terminée.
// Les tests d’accusé existants couvrent les quatre états, mais **aucun ne verrouille
// spécifiquement « un nouvel événement après ack doit redevenir en attente de réception »** — or c’est la clé de
// la sémantique de ack : si acked était un état final, un accusé et les événements suivants ne
// réveilleraient plus jamais.
test('receiptState : un nouveau réveil après ack doit revenir à delivered-waiting (ack n’est pas un état final)', async () => {
  const { receiptState } = await import('../lib/watch.js')
  const now = Date.parse('2026-12-03T00:00:00Z')

  // 1) Livré, pas encore ack
  const delivered = { lastWake: '2026-12-02T23:00:00Z', lastAcked: null }
  assert.equal(receiptState(delivered, now).state, 'delivered-waiting')

  // 2) ack postérieur à la livraison → traité
  const acked = { lastWake: '2026-12-02T23:00:00Z', lastAcked: { at: '2026-12-02T23:30:00Z' } }
  assert.equal(receiptState(acked, now).state, 'acked')

  // 3) Un nouveau réveil arrive (lastWake postérieur à l’ancien ack) → doit revenir en attente de
  // réception, sans rester affiché « traité »
  const again = { lastWake: '2026-12-02T23:50:00Z', lastAcked: { at: '2026-12-02T23:30:00Z' } }
  assert.equal(receiptState(again, now).state, 'delivered-waiting',
    'Si acked était un état final, un seul accusé et les événements suivants ne réveilleraient plus jamais — ce qui viole directement « jamais de perte silencieuse »')

  // 4) L’échec de livraison est un état à part, mélangeable avec « en attente »
  assert.equal(receiptState({ lastWake: 'failed: Erreur réseau' }, now).state, 'not-delivered')
})

// ── « Confier le choix au LLM » n’est pas « non routé » : ne doit pas aller dans la boîte ──
// Une règle llm renvoie targetSessionId:null + un réservoir de candidats : cela veut dire « le
// preset choisit parmi les candidats », alors que la boîte de réception est la dernière assurance
// des « événements sans aucun où aller ».
// Auparavant, on confondait les deux : chaque repli LLM glissait une entrée dans la boîte, qui
// finissait par se noyer dans des éléments « en attente de choix », sans pouvoir distinguer ceux qui n’ont
// vraiment personne pour s’en occuper.
test('hub_route : le repli llm n’est pas enregistré, le vrai non routé si', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('zhuli-llmrec-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const bag = []
  const mod = await import('../lib/index.js?llmrec=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (fn) => fn(), inject: () => {}, on() {},
  })
  const route = bag.find((t) => t.name === 'hub_route')

  // llm : réservoir de candidats fourni → le preset choisit, pas d’enregistrement
  const llm = JSON.parse(await route.execute({ subject: 'e1', rules: [{ kind: 'llm' }], candidates: ['s1'], format: 'json' }))
  assert.equal(llm.reason, 'llm')
  assert.equal(llm.recorded, false, '« Confier le choix au LLM » n’est pas « non routé » : ne devrait pas aller dans la boîte')

  // Vrai non routé : doit être enregistré (jamais de perte silencieuse)
  const none = JSON.parse(await route.execute({ subject: 'e2', rules: [], candidates: [], format: 'json' }))
  assert.equal(none.reason, 'unrouted')
  assert.equal(none.recorded, true, 'Ce qui n’a nulle part où aller doit laisser une trace')

  // La boîte de réception ne devrait contenir que e2
  const st = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const subjects = (st.unrouted || []).map((x) => x.subject)
  assert.deepEqual(subjects, ['e2'], 'La boîte de réception ne doit pas être polluée par des éléments en attente de choix :' + JSON.stringify(subjects))
})

// ── Rejouer le même événement après rechargement du module ne doit pas le réenregistrer ──────
// « L’injection et l’idempotence restent à la charge du plugin » est un point explicite de
// l’objectif. Recharger l’hôte = réimporter le module (variables de module neuves), mais le fichier
// d’état est persistant. L’idempotence doit donc reposer sur le fichier d’état, pas sur la liste en
// mémoire. modular-production.test.mjs couvre l’idempotence de rejouement du chemin worker, mais
// pas le chemin hub_route → boîte de réception.
test('hub_route : rejouer le même subject après rechargement du module, la boîte n’a toujours que 1 entrée', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = tempDir('zhuli-replay-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

  const mk = async (tag) => {
    const bag = []
    const mod = await import('../lib/index.js?' + tag + '=' + Date.now() + Math.random())
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
      effect: (fn) => fn(), inject: () => {}, on() {},
    })
    return bag
  }

  // Première instance : enregistre une entrée X
  const bag1 = await mk('replayA')
  await bag1.find((t) => t.name === 'hub_route').execute({ subject: 'X', rules: [], candidates: [] })

  // Simule le rechargement de l’hôte : instance de module toute neuve, rien en mémoire
  const bag2 = await mk('replayB')
  await bag2.find((t) => t.name === 'hub_route').execute({ subject: 'X', rules: [], candidates: [] })

  const s = JSON.parse(await bag2.find((t) => t.name === 'hub_inbox').execute({ format: 'json' }))
  assert.equal(s.count, 1, 'Rejouer le même événement ne doit pas en faire 2 — l’idempotence doit reposer sur l’état persistant, pas sur la mémoire')
  assert.deepEqual(s.entries.map((e) => e.subject), ['X'])
})

// ── L’ouverture d’accompagnement du non-enregistrement llm : l’entité doit pouvoir laisser une
// trace explicite ────────────────
// 2.0.44 a fait que llm n’enregistre plus la boîte par défaut (sinon chaque repli glisse du bruit
// et noie les vrais événements sans personne). Mais cela laissait un vide : quand le preset reçoit
// des candidats sans rien faire, l’événement **disparaît sans aucune trace** — mesuré : 0 entrée
// dans la boîte, rien dans watchers. Cela viole « jamais de perte silencieuse ».
// Correction : garder le défaut sans enregistrement, mais permettre à record: true de forcer la trace.
test('hub_route : llm ne laisse pas de trace par défaut, mais record:true doit pouvoir forcer l’enregistrement', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { mkdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const mk = async (tag) => {
    const dir = tempDir('zhuli-llmopt-' + tag + '-')
    mkdirSync(dir, { recursive: true })
    process.env.DSH_SUPERAGENT_STATE = dir
    process.env.DSH_SUPERAGENT_OFFLINE = '1'
    process.env.DSH_SUPERAGENT_NO_POLL = '1'
    const bag = []
    const mod = await import('../lib/index.js?' + tag + '=' + Date.now() + Math.random())
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
      effect: (fn) => fn(), inject: () => {}, on() {},
    })
    return { route: bag.find((t) => t.name === 'hub_route'), dir }
  }

  // ① Défaut : pas d’enregistrement (éviter le bruit)
  const a = await mk('a')
  const r1 = JSON.parse(await a.route.execute({ subject: 'X', rules: [{ kind: 'llm' }], candidates: ['s1'], format: 'json' }))
  assert.equal(r1.reason, 'llm')
  assert.equal(r1.recorded, false, 'Par défaut, llm ne doit pas glisser de bruit dans la boîte')
  assert.equal((JSON.parse(readFileSync(join(a.dir, 'watchers.json'), 'utf8')).unrouted || []).length, 0)

  // ② record:true explicite : doit laisser une trace (sinon « prendre les candidats sans rien
  // faire » = événement qui disparaît sans trace)
  const b = await mk('b')
  const r2 = JSON.parse(await b.route.execute({ subject: 'Y', rules: [{ kind: 'llm' }], candidates: ['s1'], record: true, format: 'json' }))
  assert.equal(r2.recorded, true, 'record:true doit pouvoir forcer une trace')
  const subs = (JSON.parse(readFileSync(join(b.dir, 'watchers.json'), 'utf8')).unrouted || []).map((x) => x.subject)
  assert.deepEqual(subs, ['Y'])

  // ③ unrouted n’est pas affecté, enregistré comme avant
  const c = await mk('c')
  const r3 = JSON.parse(await c.route.execute({ subject: 'Z', rules: [], candidates: [], format: 'json' }))
  assert.equal(r3.recorded, true, 'Le vrai non routé doit laisser une trace')
})

// ── « Pourquoi rien n’a été délégué » doit avoir une raison lisible (inspiré de l’unassigned
// reason d’Intercom) ──
// Auparavant, il n’y avait qu’un code machine reason:'unrouted' ; l’utilisateur qui voyait une
// entrée dans la boîte ne pouvait pas distinguer « règle non configurée », « configurée mais la
// session n’existe pas » ou « toutes les sessions sont occupées » — trois actions suivantes
// complètement différentes.
import { unroutedExplain } from '../lib/watch.js'

test('unroutedExplain : les quatre cas « non délégué » donnent des raisons différentes et actionnables', () => {
  // ① Aucun candidat et aucune veille jamais configurée
  const a = unroutedExplain({ reason: 'unrouted', candidates: [] }, { knownSessions: 0 })
  assert.equal(a.code, 'no-candidate')
  assert.match(a.text, /watch_start/, 'Doit dire à l’utilisateur de d’abord configurer une veille')
  assert.equal(a.pool.knownSessions, 0)

  // ② Il y a des candidats mais aucune règle ne correspond — action suivante différente de ①
  // (ajouter une règle, pas configurer une veille)
  const b = unroutedExplain({ reason: 'unrouted', candidates: ['s1', 's2'] }, { knownSessions: 2, liveSessions: 2 })
  assert.equal(b.code, 'rule-missed')
  assert.match(b.text, /Ajoutez une règle/, 'Doit dire à l’utilisateur d’ajouter une règle')
  assert.equal(b.pool.candidates, 2)

  // ③ La règle correspond mais la session cible est inaccessible — différent des deux précédents
  // (recréer la session ou changer la règle)
  const c = unroutedExplain({ reason: 'unrouted', candidates: ['s1'], rejectedTarget: 'gone' }, { knownSessions: 1 })
  assert.equal(c.code, 'target-unreachable')
  assert.match(c.text, /gone/, 'Doit nommer quelle cible est inaccessible')

  // ④ llm a pris des candidats sans pouvoir choisir
  const d = unroutedExplain({ reason: 'llm', candidates: ['s1'] }, { knownSessions: 1 })
  assert.equal(d.code, 'llm-undecided')

  // Les quatre codes doivent être tous distincts : sinon le problème de « confusion » n’a changé
  // que de nom
  assert.equal(new Set([a.code, b.code, c.code, d.code]).size, 4)
})

test('unroutedExplain : fonction pure, ne lit pas l’état, ne modifie pas les paramètres', () => {
  const decision = { reason: 'unrouted', candidates: ['s1'] }
  const pool = { knownSessions: 1, liveSessions: 1 }
  const dBefore = JSON.stringify(decision)
  const pBefore = JSON.stringify(pool)
  unroutedExplain(decision, pool)
  assert.equal(JSON.stringify(decision), dBefore, 'Ne doit pas modifier le paramètre decision')
  assert.equal(JSON.stringify(pool), pBefore, 'Ne doit pas modifier le paramètre pool')
  // Même sans paramètres, doit pouvoir renvoyer, sans lever d’erreur
  assert.ok(unroutedExplain(undefined).code)
})

// ── Exécuteur par défaut (inspiré de delegation-agent-defaults de codeg) ─────────
// Auparavant, le dernier cran de l’échelle à quatre étages était la « boîte des non routés » — un
// événement avec du mouvement mais sans règle correspondante : il fallait attendre que quelqu’un le
// regarde.
// Codeg a fait de cette place une **configuration de première classe de « valeur de délégation par
// défaut »** : l’humain choisit d’abord une cible par défaut.
//
// La priorité doit être explicit > pattern > **default** > llm > unrouted : default est « ce que
// l’humain a déjà décidé », llm est « pas encore décidé, on demande au modèle de choisir » —
// redemander au modèle une cible déjà explicitement fixée par un humain revient à lui reprendre
// son pouvoir de décision.
test('resolveTarget : le default sert de repli et passe avant llm', () => {
  const candidates = ['s1', 's2']

  // Quand pattern correspond, default ne devrait pas prendre
  const byPattern = resolveTarget({
    subject: 'repo:a/b', candidates,
    rules: [{ kind: 'pattern', match: 'a/b', sessionId: 's2' }, { kind: 'default', sessionId: 's1' }],
  })
  assert.equal(byPattern.targetSessionId, 's2', 'Une règle explicite prime sur la valeur par défaut')
  assert.equal(byPattern.reason, 'pattern')

  // Aucune règle plus explicite → retombe sur default
  const byDefault = resolveTarget({ subject: 'repo:x/y', candidates, rules: [{ kind: 'default', sessionId: 's1' }] })
  assert.equal(byDefault.targetSessionId, 's1')
  assert.equal(byDefault.reason, 'default')

  // ★ Assertion centrale : default et llm présents ensemble, la valeur par défaut humaine gagne
  const mixed = resolveTarget({ subject: 'repo:x/y', candidates, rules: [{ kind: 'default', sessionId: 's1' }, { kind: 'llm' }] })
  assert.equal(mixed.targetSessionId, 's1', 'Quand un humain a fixé une valeur par défaut, ne devrait plus laisser le modèle choisir')
  assert.equal(mixed.reason, 'default')

  // Sans default, l’ancien comportement de llm ne doit pas changer
  const llmOnly = resolveTarget({ subject: 'repo:x/y', candidates, rules: [{ kind: 'llm' }] })
  assert.equal(llmOnly.targetSessionId, null)
  assert.equal(llmOnly.reason, 'llm')

  // Un default avec sessionId vide compte comme absent ; la cible ne doit pas devenir une chaîne vide
  const blank = resolveTarget({ subject: 'x', candidates, rules: [{ kind: 'default', sessionId: '   ' }] })
  assert.equal(blank.targetSessionId, null, 'Une cible vide ne peut pas compter comme une correspondance')
  assert.equal(blank.reason, 'unrouted')
})

test('resolveTarget : plusieurs defaults, seul le premier compte (idempotent, les suivants ne rattrapent pas)', () => {
  const r = resolveTarget({
    subject: 'repo:x/y', candidates: ['s1', 's2'],
    rules: [{ kind: 'default', sessionId: 's1' }, { kind: 'default', sessionId: 's2' }],
  })
  assert.equal(r.targetSessionId, 's1', 'Le premier default s’applique ; les suivants ne devraient pas le remplacer')
})

// ── La priorité de explicit ne doit pas dépendre de sa position dans le tableau (Blocker du
// groupe B en double aveugle, 2026-12-04) ──
// Auparavant, explicit et pattern partageaient le même for avec « première correspondance =
// return » : pattern placé devant gagnait, explicit écrit derrière **n’était jamais évalué** —
// alors que la description de l’outil dit explicitement « explicit a la priorité la plus haute ».
// Deux phrases qui se contredisent.
//
// La conséquence n’est pas cosmétique : quand le preset Hub place la « session désignée par un
// humain » après la table de règles, les événements du projet A partent dans la session B, sans
// aucune trace côté A.
test('resolveTarget : explicit gagne quelle que soit sa position (ne doit pas se faire couper par un pattern devant)', async () => {
  const { resolveTarget } = await import('../lib/watch.js')
  const P = { kind: 'pattern', match: 'repo:acme', sessionId: 'sess-P' }
  const E = { kind: 'explicit', sessionId: 'sess-E' }
  const run = (rules) => resolveTarget({ subject: 'repo:acme', rules, candidates: ['sess-P', 'sess-E'] })

  const a = run([P, E])
  assert.equal(a.targetSessionId, 'sess-E', 'explicit écrit après pattern doit aussi gagner')
  assert.equal(a.reason, 'explicit')

  const b = run([E, P])
  assert.equal(b.targetSessionId, 'sess-E', 'explicit écrit devant gagne également')

  assert.equal(a.targetSessionId, b.targetSessionId, 'Les deux ordres doivent donner le même résultat')

  // Sans explicit, pattern correspond toujours normalement
  assert.equal(run([P]).targetSessionId, 'sess-P')

  // Un explicit avec sessionId blanc = non écrit ; ne doit pas tout avaler parce qu’il est placé devant
  const blank = run([{ kind: 'explicit', sessionId: '   ' }, P])
  assert.equal(blank.targetSessionId, 'sess-P', 'Un explicit avec sessionId blanc doit être ignoré et retomber')
})