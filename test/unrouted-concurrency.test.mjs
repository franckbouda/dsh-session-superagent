// vérification concurrente de l’« aucun abandon silencieux » de la boîte de réception.
//
// contexte : `writeState` fait « lire l’ancien snapshot → fusionner → écrire sur le disque ». Quand plusieurs instances alternent en écriture,
// celui qui écrit en dernier recouvre de son `unrouted` périmé ce que les autres viennent d’écrire — les événements disparaissent.
// mergeUnrouted a été ajouté en 2.0.23 pour corriger cela, mais **il n’y a jamais eu de vrai test de concurrence** :
// cross-instance.test.mjs ne couvre que le disposer des routes, pas la boîte de réception.
//
// leçon clé (la première version passait à tort) : `execFileSync` est **synchrone et séquentiel**, il n’y a aucune concurrence entre les processus,
// remettre la logique de fusion en « le dernier écrit gagne » faisait quand même passer le test — une exécution à vide.
// il faut spawn + Promise.all pour que 4 processus tournent vraiment en même temps.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKER = join(HERE, 'fixtures', 'inbox-worker.mjs')

/** lance un worker en parallèle, renvoie { code, stderr }. */
function runWorker(env, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WORKER, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (c) => { err += c })
    const timer = setTimeout(() => { child.kill(); resolve({ code: -1, stderr: err + ' timeout' }) }, 120000)
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr: err }) })
  })
}

test('la boîte de réception attend sans bloquer le processus et conserve la dernière écriture concurrente', async (t) => {
  const dir = tempDir('inbox-attente-')
  const path = join(dir, 'watchers.json')
  const old = process.env.DSH_SUPERAGENT_STATE
  process.env.DSH_SUPERAGENT_STATE = dir
  t.after(() => {
    if (old === undefined) delete process.env.DSH_SUPERAGENT_STATE
    else process.env.DSH_SUPERAGENT_STATE = old
  })
  const mod = await import('../lib/index.js?attente=' + Date.now())
  const tools = []
  mod.apply({
    tools: { register: tool => tools.push(tool) }, webServer: { register: () => () => {} },
    get: name => name === 'agents' ? { currentInitiator: () => ({ id: 'ici' }) } : null,
    effect: fn => fn(), inject() {}, on() {},
  })
  const route = tools.find(tool => tool.name === 'hub_route')
  writeFileSync(path + '.lock', process.pid + ':autre')
  const release = setTimeout(() => {
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.unrouted = [{ subject: 'autre', at: new Date().toISOString() }]
    state.watchers = { exemple: { id: 'exemple', sessionId: 'ailleurs', enabled: false } }
    writeFileSync(path, JSON.stringify(state))
    unlinkSync(path + '.lock')
  }, 80)
  t.after(() => clearTimeout(release))
  const result = JSON.parse(await route.execute({ subject: 'ici', rules: [], candidates: [], format: 'json' }))
  assert.equal(result.recorded, true)
  const state = JSON.parse(readFileSync(path, 'utf8'))
  assert.deepEqual(state.unrouted.map(row => row.subject).sort(), ['autre', 'ici'])
  assert.equal(state.watchers.exemple.enabled, false)
})

test('concurrence inbox : 4 processus écrivant chacun 10 entrées en même temps, aucune des 40 ne doit disparaître', async () => {
  const dir = tempDir('zhuli-inbox-conc-')
  mkdirSync(dir, { recursive: true })
  const procs = 4
  const per = 10
  const env = { ...process.env, DSH_SUPERAGENT_STATE: dir, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_NO_POLL: '1' }
  const stamp = String(Date.now())

  // lancés **en même temps**, pas en attendant un par un
  const results = await Promise.all(
    Array.from({ length: procs }, (_, p) => runWorker(env, [String(p), stamp + p, String(per)])),
  )
  for (const r of results) {
    assert.equal(r.code, 0, 'échec du worker : ' + r.stderr.slice(0, 300))
  }

  const state = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  const subjects = (state.unrouted || []).map((x) => x.subject)
  const missing = []
  for (let p = 0; p < procs; p += 1) {
    for (let i = 0; i < per; i += 1) {
      if (!subjects.includes('p' + p + '-' + i)) missing.push('p' + p + '-' + i)
    }
  }
  // sonde temporaire : en cas d’échec, écrit la scène complète pour vérifier s’il y a une rupture d’« at » entre les deux entrées précédant et suivant la manquante
  if (missing.length > 0) {
    try {
      const dump = {
        missing,
        total: subjects.length,
        workers: results.map((r) => ({ code: r.code, stderr: r.stderr.slice(0, 800) })),
        entries: (state.unrouted || []).map((x) => ({ subject: x.subject, at: x.at, seenCount: x.seenCount, reason: x.reason })),
      }
      writeFileSync(join(tmpdir(), 'inbox-flake-dump.json'), JSON.stringify(dump, null, 2))
    } catch { /* l’échec de la sonde n’affecte pas l’assertion */ }
  }
  assert.deepEqual(missing, [],
    // en cas d’échec, rapporter aussi la scène : la seule liste missing ne permet pas de trancher entre « écriture perdue » et « avalé par la déduplication ».
    // seenCount distingue les deux : seenCount>1 sur une entrée manquante indique une collision de clé de déduplication ; =1 signifie une vraie perte.
    'ces événements ont été recouverts par des écritures concurrentes (abandon silencieux) : ' + missing.slice(0, 8).join(',')
      + ', soit ' + missing.length + ' au total. Scène : total=' + subjects.length
      + ', workers en échec=' + results.filter((r) => r.code !== 0).length
      + ', dupSubjects=' + (subjects.length - new Set(subjects).size)
      + ', seenCount>1=' + (state.unrouted || []).filter((x) => (Number(x.seenCount) || 0) > 1).length)
  assert.equal(subjects.length, procs * per, 'le nombre total est incorrect : ' + subjects.length)
})

// ── un échec d’écriture sur le disque doit être signalé, pas de faux succès (groupe A en double aveugle, 2026-12-04, High) ──────────
// le contrat de writeState est « avaler en silence l’échec d’écriture, consigner seulement writeError et revenir normalement » ; un appelant qui ne regarde pas obtient un faux succès.
// mesuré : après chmod 444, watch_start répond ok:true / watching alors que watchers sur le disque est toujours [] ;
// watch_stop / watch_pr_stop répondent stopped / deleted alors que enabled reste true et l’id est encore là sur le disque.
// l’utilisateur croit que c’est arrêté ; en réalité la veille tourne encore et consomme encore du quota.
//
// hub_inbox vérifie writeError depuis longtemps — le même défaut de classe n’était simplement pas couvert sur ces outils.
test('quand l’écriture sur le disque échoue, watch_start / watch_stop / watch_pr_stop doivent tous signaler l’erreur en toute honnêteté', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, chmodSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('write-fail-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const sp = join(dir, 'watchers.json')
  writeFileSync(sp, JSON.stringify({
    schemaVersion: 1,
    watchers: {
      'acme/x#S1': { id: 'acme/x#S1', repo: 'acme/x', sessionId: 'S1', intervalSec: 60, enabled: true, provider: 'github' },
      'pr:acme/y#S1': { id: 'pr:acme/y#S1', repo: 'acme/y', sessionId: 'S1', intervalSec: 60, enabled: true, provider: 'github', kind: 'pr' },
    },
  }), 'utf8')
  const mod = await import('../lib/index.js?write-fail=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  // provoquer un échec d’écriture inévitable — chmod 444 ne convient pas : quand la CI tourne en root, 444 reste accessible en écriture ; cette voie n’a jamais échoué sur Linux.
  // on remplace le chemin du fichier d’état par un **répertoire** : open/rename donne EISDIR à coup sûr, fiable inter-plateforme.
  const { rmSync, mkdirSync } = await import("node:fs")
  rmSync(sp, { force: true })
  mkdirSync(sp, { recursive: true })
  const call = async (name, args) => String(await bag.find((t) => t.name === name).execute(args))
  const cases = [
    ['watch_start', { repo: 'acme/new' }, 'création de la veille'],
    ['watch_stop', { repo: 'acme/x' }, 'pause'],
    ['watch_stop', { repo: 'acme/x', delete: true }, 'suppression'],
    ['watch_pr_stop', { repo: 'acme/y' }, 'pause PR'],
    ['watch_pr_stop', { repo: 'acme/y', delete: true }, 'suppression PR'],
  ]
  for (const [name, args, label] of cases) {
    const out = await call(name, args)
    assert.ok(out.includes('[error:'), label + ' doit signaler l’erreur quand l’écriture sur le disque échoue, réponse réelle : ' + out.slice(0, 60))
    assert.equal(/^(watching|stopped|deleted)/.test(out), false, label + ' ne doit pas répondre avec un verbe de « succès »')
  }
})
