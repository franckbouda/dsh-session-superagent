// Liste de stabilité des champs de sortie JSON : tout champ ajouté doit être enregistré, sinon ce fichier rougit.
//
// Pourquoi : schemaVersion ne suffit pas — les consommateurs doivent savoir « quel champ dépendre ».
// cette liste est la **seule référence** : stable signifie que le champ ne sera ni renommé ni supprimé sans raison ; experimental signifie qu’il peut changer.
import { test } from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'contract-stability.json'), 'utf8'))

async function loadTools() {
  const tools = []
  const dir = tempDir('zhuli-stab-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => ({ id: 'session-stab' }) },
    get: () => null, effect: (fn) => fn(), inject: () => {},
  }
  const mod = await import('../lib/index.js?stab=' + Date.now())
  mod.apply(ctx)
  // audit T30 : repasser cette instance plus bas — auparavant, on utilisait là **un import nu**,
  // qui pouvait récupérer l’instance laissée par un autre test (pointant vers le vrai répertoire d’état) ; `writeState` écrivait vraiment dedans.
  return { tools, mod }
}

const sameSet = (actual, expected) => {
  const a = [...new Set(actual)].sort()
  const b = [...new Set(expected)].sort()
  return a.length === b.length && a.every((item, index) => item === b[index])
}

// optional n’apparaît que dans certains états ; stable/experimental doivent toujours être présents, les champs inconnus sont toujours refusés.
const sameSetWithOptional = (actual, expected, manifest = {}) => {
  const optional = new Set(Object.entries(manifest).filter(([, level]) => level === 'optional').map(([key]) => key))
  const required = Object.keys(manifest).filter((key) => !optional.has(key))
  return sameSet(actual, [...required, ...[...optional].filter((key) => actual.includes(key))])
}

test('chaque champ de la sortie structurée figure dans la liste de stabilité (tout champ ajouté doit être enregistré)', async () => {
  const { tools, mod: mod0 } = await loadTools()
  const byName = (name) => tools.find((tool) => tool.name === name)

  await byName('watch_start').execute({ repo: 'o/stab', format: 'json' })
  // créer une entrée « avec traces » pour que watch_trace renvoie vraiment results[] (sinon cette assertion est toujours sautée)
  // audit T30 : ici c’était auparavant un import nu, qui pouvait pointer vers le vrai répertoire d’état — on réutilise maintenant l’instance ci-dessus.
  // on ajoute une assertion : le répertoire d’état doit être temporaire, jamais `~/.dsh/...`.
  if (!String(process.env.DSH_SUPERAGENT_STATE || '').includes('zhuli-stab-')) {
    throw new Error('le répertoire d’état n’est pas temporaire, écriture refusée : ' + process.env.DSH_SUPERAGENT_STATE)
  }
  const st = mod0.__test.readState()
  const key = Object.keys(st.watchers)[0]
  st.watchers[key].seen = { 1: new Date().toISOString() }
  st.watchers[key].lastReported = { 1: new Date().toISOString() }
  st.watchers[key].filteredLog = [{ at: new Date().toISOString(), number: 2, title: 'x', reason: 'Fermé' }]
  st.watchers[key].history = [{ at: new Date().toISOString(), numbers: [1], ok: true, reason: null }]
  mod0.__test.writeState(st)
  for (const args of [{}, { watcherId: 'absente', action: 'detail', number: 1, kind: 'issue' }]) {
    const reply = JSON.parse(await byName('gitlab').execute({ ...args, format: 'json' }))
    assert.ok(sameSetWithOptional(Object.keys(reply), Object.keys(manifest.gitlab.root), manifest.gitlab.root))
    assert.equal(reply.ok, false)
    assert.ok(reply.error)
  }
  const status = JSON.parse(await byName('watch_status').execute({ format: 'json' }))
  const doctor = JSON.parse(await byName('watch_doctor').execute({ format: 'json' }))
  const trace = JSON.parse(await byName('watch_trace').execute({ number: 1, format: 'json' }))
  const start = JSON.parse(await byName('watch_start').execute({ repo: 'o/stab', format: 'json' }))
  const stop = JSON.parse(await byName('watch_stop').execute({ repo: 'o/stab', format: 'json' }))
  const ack = JSON.parse(await byName('watch_ack').execute({ repo: 'o/stab', number: 1, format: 'json' }))

  assert.ok(sameSetWithOptional(Object.keys(status), Object.keys(manifest.watch_status.root), manifest.watch_status.root), 'les champs racine de watch_status ont changé : ' + Object.keys(status).join(','))
  assert.ok(sameSetWithOptional(Object.keys(status.watchers[0]), Object.keys(manifest.watch_status.watcher), manifest.watch_status.watcher), 'les champs watcher ont changé : ' + Object.keys(status.watchers[0]).join(','))
  assert.ok(sameSet(Object.keys(status.session), Object.keys(manifest.watch_status.session)), 'les champs session ont changé : ' + Object.keys(status.session).join(','))
  assert.ok(sameSet(Object.keys(doctor), Object.keys(manifest.watch_doctor.root)), 'les champs racine de watch_doctor ont changé')
  assert.ok(sameSet(Object.keys(doctor.checks[0]), Object.keys(manifest.watch_doctor.check)), 'les champs check ont changé')
  assert.ok(sameSet(Object.keys(trace), Object.keys(manifest.watch_trace.root)), 'les champs racine de watch_trace ont changé')
  // les champs de chaque élément de results[] doivent aussi être enregistrés (c’est ce que les consommateurs analysent vraiment)
  assert.ok(Array.isArray(trace.results) && trace.results.length > 0,
    'cette assertion exige des results non vides — une trace a été créée plus haut ; s’ils sont vides, la logique de filtrage de trace a changé : ' + JSON.stringify(trace).slice(0, 160))
  assert.ok(sameSet(Object.keys(trace.results[0]), Object.keys(manifest.watch_trace.result)),
    'les champs de results[] ont changé : ' + Object.keys(trace.results[0]).join(','))
  assert.ok(sameSetWithOptional(Object.keys(start), Object.keys(manifest.watch_start.root), manifest.watch_start.root), 'les champs racine de watch_start ont changé : ' + Object.keys(start).join(','))
  assert.ok(sameSet(Object.keys(stop), Object.keys(manifest.watch_stop.root)), 'les champs racine de watch_stop ont changé')
  // ack appelle vraiment gh ; quand l’appel échoue, les champs sont {schemaVersion, ok, error} — les deux cas sont acceptés
  const ackKeys = Object.keys(ack)
  const ackOk = ack.ok === true
  assert.ok(
    ackOk
      ? sameSetWithOptional(ackKeys, Object.keys(manifest.watch_ack.root), manifest.watch_ack.root)
      : (sameSet(ackKeys, ['schemaVersion', 'ok', 'error']) || sameSet(ackKeys, ['schemaVersion', 'ok', 'repo', 'acked', 'failed'])),
    'champs watch_ack anormaux : ' + ackKeys.join(','),
  )
})

test('la liste ne doit pas contenir de champs qui n’existent plus (éviter que la liste ne pourrisse toute seule)', async () => {
  const { tools } = await loadTools()
  const byName = (name) => tools.find((tool) => tool.name === name)
  const status = JSON.parse(await byName('watch_status').execute({ format: 'json' }))
  // à l’état vide, watchers est vide : valider d’abord la racine et session avec la liste structurelle
  assert.ok(sameSetWithOptional(Object.keys(status), Object.keys(manifest.watch_status.root), manifest.watch_status.root))
  const declared = Object.entries(manifest.watch_status.watcher).filter(([, level]) => level === 'stable').length
  assert.ok(declared > 0, 'il faut au moins un champ stable')
  for (const [, level] of Object.entries(manifest.watch_status.watcher)) {
    assert.ok(level === 'stable' || level === 'experimental' || level === 'optional', 'le niveau doit être stable / experimental / optional')
  }
})

test('la validation optional refuse toujours les stable manquants et les champs inconnus, autorise l’absence ou la présence des optional', () => {
  const shape = { required: 'stable', future: 'experimental', poll: 'optional' }
  assert.equal(sameSetWithOptional(['future'], Object.keys(shape), shape), false, 'un stable manquant doit échouer')
  assert.equal(sameSetWithOptional(['required', 'future', 'unknown'], Object.keys(shape), shape), false, 'un champ inconnu doit échouer')
  assert.equal(sameSetWithOptional(['required', 'future'], Object.keys(shape), shape), true)
  assert.equal(sameSetWithOptional(['required', 'future', 'poll'], Object.keys(shape), shape), true)
})

// ── les nouveaux outils enregistrés doivent aussi être **vraiment vérifiés** (groupe B en double aveugle, 2026-12-04) ──────────
// à l’origine, cette section n’assertait les champs que sur 6 outils codés en dur. Ajouter des entrées à la liste sans que le test les parcours,
// revient à donner l’illusion d’un « enregistrement » — un renommage de champ passerait quand même sans être bloqué.
//
// hub_route est la seule entrée de données du preset Hub (la persona apprend directement au modèle à lire son JSON) ;
// s’il n’a pas de contrat = casser un nom de champ ne ferait rien rougir.
test('les champs des nouveaux outils enregistrés hub_route / hub_inbox / sat_presets / watch_pr_status doivent aussi être vérifiés', async () => {
  const { tools, mod: mod0 } = await loadTools()
  const byName = (name) => tools.find((tool) => tool.name === name)
  const parse = async (name, args) => JSON.parse(await byName(name).execute({ ...args, format: 'json' }))

  // hub_route : créer d’abord une veille pour que candidates soit non vide
  await byName('watch_start').execute({ repo: 'o/route', format: 'json' })
  const st = mod0.__test.readState()
  const sid = Object.values(st.watchers)[0].sessionId
  const route = await parse('hub_route', {
    subject: 'repo:o/route#1',
    rules: [{ kind: 'pattern', match: 'repo:o/', sessionId: sid }],
    candidates: [sid],
  })
  assert.ok(sameSetWithOptional(Object.keys(route), Object.keys(manifest.hub_route.root), manifest.hub_route.root),
    'les champs racine de hub_route ont changé : ' + Object.keys(route).join(','))

  // hub_inbox : même boîte vide, les champs racine doivent être vérifiables
  const inbox = await parse('hub_inbox', {})
  assert.ok(sameSet(Object.keys(inbox), Object.keys(manifest.hub_inbox.root)),
    'les champs racine de hub_inbox ont changé : ' + Object.keys(inbox).join(','))

  const presets = await parse('sat_presets', {})
  assert.ok(sameSetWithOptional(Object.keys(presets), Object.keys(manifest.sat_presets.root), manifest.sat_presets.root),
    'les champs racine de sat_presets ont changé : ' + Object.keys(presets).join(','))
  // les champs de chaque élément de presets[] (vérifiés seulement s’il y a des données)
  if (Array.isArray(presets.presets) && presets.presets.length) {
    assert.ok(sameSetWithOptional(Object.keys(presets.presets[0]),
      Object.keys(manifest.sat_presets.presets), manifest.sat_presets.presets),
      'les champs de sat_presets.presets[] ont changé : ' + Object.keys(presets.presets[0]).join(','))
  }

  const prStatus = await parse('watch_pr_status', {})
  assert.ok(sameSetWithOptional(Object.keys(prStatus), Object.keys(manifest.watch_pr_status.root), manifest.watch_pr_status.root),
    'les champs racine de watch_pr_status ont changé : ' + Object.keys(prStatus).join(','))

  // **le niveau watcher n’avait jamais été vérifié auparavant** (groupe B en double aveugle, 2026-12-04, H7) :
  // la liste enregistre 8 champs, la dérive en compte 24, et aucun test ne rougit.
  // vérifié seulement s’il y a des données — une liste vide n’a pas de watcher[0].
  if (Array.isArray(prStatus.watchers) && prStatus.watchers.length) {
    assert.ok(sameSetWithOptional(Object.keys(prStatus.watchers[0]),
      Object.keys(manifest.watch_pr_status.watcher), manifest.watch_pr_status.watcher),
      'les champs de watch_pr_status.watchers[] ont changé : ' + Object.keys(prStatus.watchers[0]).join(','))
  }
})

// ── les trois outils PR doivent aussi avoir un contrat (groupe B en double aveugle, 2026-12-04, M5) ──────────
//
// docs/contrat-json.fr.md promet en ouverture « tous les outils sauf repo_here et github supportent format:json »
// (soit 13), mais watch_pr_start / watch_pr_stop / watch_pr_ack n’ont **aucune section de contrat** ;
// la liste n’y a pas non plus d’entrées. Une couche d’adaptation à validation stricte écrite d’après la liste perd toute base sur la ligne de garde des PR.
test('les champs de watch_pr_start / watch_pr_stop / watch_pr_ack doivent être enregistrés et vérifiés', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('pr-contract-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?prcontract=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const byName = (name) => bag.find((t) => t.name === name)
  const parse = async (name, args) => JSON.parse(String(await byName(name).execute({ ...args, format: 'json' })))

  const started = await parse('watch_pr_start', { repo: 'acme/p' })
  assert.ok(sameSetWithOptional(Object.keys(started),
    Object.keys(manifest.watch_pr_start.root), manifest.watch_pr_start.root),
    'les champs de watch_pr_start ont changé : ' + Object.keys(started).join(','))

  const stopped = await parse('watch_pr_stop', { repo: 'acme/p' })
  assert.ok(sameSetWithOptional(Object.keys(stopped),
    Object.keys(manifest.watch_pr_stop.root), manifest.watch_pr_stop.root),
    'les champs de watch_pr_stop ont changé : ' + Object.keys(stopped).join(','))

  // watch_pr_ack a besoin de commentId pour ne pas interroger le réseau ; avec le stub hors ligne, il passe par la voie de l’échec ;
  // les deux formes doivent être vérifiables (forme de succès avec before/seenCommentId/moved, forme d’échec avec error).
  const acked = await parse('watch_pr_ack', { repo: 'acme/p', pr: 7, commentId: 1 })
  assert.ok(sameSetWithOptional(Object.keys(acked),
    Object.keys(manifest.watch_pr_ack.root), manifest.watch_pr_ack.root),
    'les champs de watch_pr_ack ont changé : ' + Object.keys(acked).join(','))
})

test('Les deux statuts paginés respectent le contrat, y compris les détails et les fragments', async () => {
  const { createStatusPager } = await import('../lib/status-pages.js')
  const page = createStatusPager({})
  for (const name of ['watch_status', 'watch_pr_status']) {
    const spec = manifest[name]
    const observed = new Set()
    const detail = name === 'watch_status'
      ? { repositoryStatus: { decisions: Array.from({ length: 12 }, () => ({ title: 'a'.repeat(800) })) } }
      : { seenComments: Object.fromEntries(Array.from({ length: 1300 }, (_, i) => [i, i])) }
    for (const watcher of [detail, { goal: 'a'.repeat(9000) }]) {
      const view = { schemaVersion: 1, session: { id: 'moi' }, watchers: [watcher] }
      const result = JSON.parse(page(name, { format: 'json' }, 'moi', [watcher], view))
      assert.ok(sameSetWithOptional(Object.keys(result), Object.keys(spec.root), spec.root))
      assert.ok(result.page.nextCursor)
      assert.ok(sameSetWithOptional(Object.keys(result.page), Object.keys(spec.page), spec.page))
      Object.keys(result.page).forEach(key => observed.add(key))
    }
    assert.ok(sameSet([...observed], Object.keys(spec.page)))
  }
})
