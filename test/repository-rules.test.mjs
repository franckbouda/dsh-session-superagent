import test from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule, decideRepositoryEvent, repositoryBatch } from '../lib/repository-rules.js'
import { collectRepositoryEvents, normalizeRepositoryHook, repositoryCorrelationKey } from '../lib/repository-events.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('surveillance-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
globalThis.fetch = async () => { throw new Error('Réseau interdit') }
const mod = await import('../lib/index.js')
const { readState, pollRepository, writeState } = mod.__test
const messages = [], tools = {}
const agent = { id: 'suivi', status: 'idle', followup: m => messages.push(m.content[0].text) }
const ctx = { tools: { register: t => { tools[t.name] = t } }, webServer: { register: () => () => {} },
  agents: { currentInitiator: () => agent, get: () => agent }, get: () => null, on() {}, effect: f => f(), inject() {} }
const brand = { locale: 'fr', gitlabHosts: [] }
mod.apply(ctx, brand)
const invoke = async (name, args) => JSON.parse(await tools[name].execute({ ...args, format: 'json' }))
const rule = repositoryRule({ preset: 'ci-incidents', delivery: 'notify' })
const event = { id: '1', family: 'ci', type: 'pipeline', action: 'failed', branch: 'main' }

test('Le suivi du dépôt affiche les familles en français et conserve les identifiants en JSON', async () => {
  const repo = 'github:demo/affichage'
  const created = await invoke('watch_start', { repo, repositoryRule: { preset: 'all' } })
  assert.equal(created.ok, true)
  try {
    const text = await tools.watch_status.execute({})
    assert.match(text, /Tickets · Commentaires · Demandes de fusion et revues/)
    assert.match(text, /Pipelines et tâches · Versions et déploiements · Autres activités du dépôt/)
    const status = await invoke('watch_status', {})
    assert.deepEqual(status.watchers.find(w => w.id === created.id).repositoryRule.families,
      ['issues', 'comments', 'reviews', 'git', 'ci', 'releases', 'activity'])
  } finally {
    assert.equal((await invoke('watch_stop', { repo: created.id, delete: true })).ok, true)
  }
})

const instant = n => new Date(Date.parse('2026-03-01T10:00:00Z') + n * 1000).toISOString()
for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const target = { provider, host: provider + '.com', repo: 'demo/app', projectId: '23' }
  const run = (id, status, branch = 'main', workflow = '7') => ({
    id, updated_at: instant(id), sha: 'abc', head_sha: 'abc',
    ...(gl ? { ref: branch, source: workflow, status } : { head_branch: branch, workflow_id: workflow, conclusion: status }),
  })
  const hook = row => normalizeRepositoryHook({ row, key: 'pipeline', target, receivedAt: instant(row.id),
    incidents: {}, delivery: 'exécution-' + row.id })
  const poll = async (journal, runs, hooks, config = rule) => {
    const request = async path => ({ status: 200, data: path.includes('/jobs?') ? gl ? [] : { jobs: [] }
      : path.includes('/pipelines?') ? runs : path.includes('/actions/runs?') ? { workflow_runs: runs } : { id: 23 } })
    const result = await collectRepositoryEvents({ ...target, request, families: ['ci'], state: journal.state, now: Date.parse(instant(20)) })
    result.events.unshift(...hooks)
    return JSON.parse(JSON.stringify(repositoryBatch(journal, result, config, instant(20))))
  }
  test(provider + ' · l’incident et son retour au vert partagent une chronologie entre les deux sources', async () => {
    const red = run(2, 'failed'), green = run(5, 'success')
    const alternative = [run(3, 'success', 'dev'), run(4, 'success', 'main', '8')]
    const baseline = await poll({}, [run(1, 'success')], [])
    for (const [failure, recovery] of [
      [[[], [hook(red)]], [[green], []]],
      [[[red], []], [[], [hook(green)]]],
      [[[red], []], [[green], [hook(green)]]],
      [[[], []], [[red], [hook(green)]]],
    ]) {
      const failed = await poll(baseline, ...failure)
      const unrelated = await poll(failed, alternative, [])
      assert.equal(unrelated.pending.some(e => e.action === 'recovered'), false)
      const repaired = await poll(unrelated, ...recovery)
      const replay = await poll(repaired, [red, green], [hook(red), hook(green), hook(run(6, 'success'))])
      assert.deepEqual(replay.pending.map(e => e.action), ['failed', 'recovered'])
      assert.equal(replay.pending[0].incidentKey, replay.pending[1].incidentKey)
    }
    const stale = await poll(baseline, [green], [])
    const older = await poll(stale, [], [hook(red)])
    const final = await poll(older, [run(6, 'success')], [])
    assert.equal(final.pending.some(e => e.action === 'recovered'), false)
  })

  test(provider + ' · un historique antérieur à la veille ne doit ni réveiller ni ouvrir un incident', async () => {
    const red = run(2, 'failed')
    const past = await poll({}, [red], [hook(red)])
    assert.deepEqual(past.pending, [])
    const current = await poll(past, [], [{ ...hook(run(3, 'success')), action: 'recovered' }])
    assert.deepEqual(current.pending, [])
    assert.deepEqual((await poll(current, [], [hook(run(4, 'failed'))])).pending.map(e => e.action), ['failed'])
  })

  test(provider + ' · un échec exclu ne crée pas d’alerte et ne ferme pas un incident en cours', async () => {
    const config = repositoryRule({ preset: 'ci-incidents', delivery: 'notify', excludeActors: ['robot'] })
    const baseline = await poll({}, [run(1, 'success')], [], config)
    const allowed = (id, status) => ({ ...run(id, status), user: gl ? { username: 'alice' } : { login: 'alice' } })
    const ignored = { ...hook(run(3, 'failed')), actor: 'robot' }
    const replay = async journal => {
      const failed = await poll(journal, [], [ignored], config)
      assert.equal(failed.decisions[0].reason, 'Auteur exclu.')
      return poll(failed, [allowed(4, 'success')], [], config)
    }
    const isolated = await replay(baseline)
    assert.deepEqual(isolated.pending, [])
    assert.equal(isolated.decisions[0].action, 'success')
    const open = await poll(baseline, [allowed(2, 'failed')], [], config)
    assert.deepEqual((await replay(open)).pending.map(e => e.action), ['failed', 'recovered'])
  })

  test(provider + ' · un pipeline sans auteur attend le second canal avant de notifier une panne ou son rétablissement', async () => {
    const config = repositoryRule({ preset: 'ci-incidents', delivery: 'notify', excludeActors: ['automate'] })
    const baseline = await poll({}, [run(1, 'success')], [], config)
    const red = run(2, 'failed'), green = run(3, 'success')
    const partial = await poll(baseline, [red], [], config)
    assert.deepEqual(partial.pending, [])
    assert.match(partial.decisions[0].reason, /exclusions en attente/)
    const alice = { ...hook(red), actor: 'alice' }
    const alerted = await poll(partial, [red], [alice, alice], config)
    assert.deepEqual(alerted.pending.map(e => e.action), ['failed'])
    const waiting = await poll(alerted, [green], [], config)
    assert.deepEqual(waiting.pending.map(e => e.action), ['failed'])
    for (const actor of ['alice', 'automate']) {
      const confirmed = { ...hook(green), actor }
      const end = await poll(waiting, [green], [confirmed, confirmed], config)
      assert.deepEqual(end.pending.map(e => e.action), actor === 'alice' ? ['failed', 'recovered'] : ['failed'])
      if (actor === 'alice') assert.equal(end.pending[0].incidentKey, end.pending[1].incidentKey)
    }
  })

  test(provider + ' · une tâche anonyme ne contourne ni les exclusions ni la liste des robots autorisés', () => {
    const targetJob = { id: 33, status: 'failed', name: 'Qualité', head_sha: 'abc', run_id: 7 }
    const anonymous = normalizeRepositoryHook({ row: targetJob, key: 'job', target, parent: { id: '7' },
      receivedAt: instant(2), incidents: {}, delivery: 'tâche-33' })
    const rest = { ...anonymous, source: 'job', id: 'sondage-33' }
    const apply = (rule, journal, events) => JSON.parse(JSON.stringify(repositoryBatch(journal, { events, coverage: {} }, rule, instant(3))))
    for (const [filters, actor, bot, expected] of [
      [{ excludeActors: ['automate'] }, 'automate', false, 0],
      [{ bots: false }, 'automate', true, 0],
      [{ bots: false, trustedBots: ['automate'] }, 'automate', true, 1],
      [{ excludeActors: ['automate'] }, 'alice', false, 1],
    ]) {
      const rule = repositoryRule({ families: ['ci'], delivery: 'inbox', ...filters })
      for (const [first, second] of [[anonymous, rest], [rest, anonymous]]) {
        const verified = { ...second, actor, bot }
        const partial = apply(rule, {}, [first])
        assert.deepEqual(partial.pending, [])
        const end = apply(rule, partial, [verified, first, verified])
        assert.equal(end.pending.length, expected)
        assert.equal(apply(rule, {}, [verified, first]).pending.length, expected)
      }
    }
    const unfiltered = repositoryRule({ families: ['ci'], delivery: 'inbox' })
    assert.equal(apply(unfiltered, {}, [rest, anonymous]).pending.length, 1)
  })

  test(provider + ' · un échec journalisé sans notification ne provoque pas de réveil au retour au vert', async () => {
    const baseline = await poll({}, [run(1, 'success')], [])
    const quiet = await poll({ ...baseline, quietBefore: instant(4) }, [run(2, 'failed')], [])
    assert.equal(quiet.decisions[0].delivery, 'observe')
    assert.deepEqual((await poll(quiet, [], [hook(run(5, 'success'))])).pending, [])
    const active = await poll(quiet, [], [hook(run(4, 'failed'))])
    assert.deepEqual((await poll(active, [run(5, 'success')], [])).pending.map(e => e.action), ['failed', 'recovered'])
    const observe = repositoryRule({ preset: 'ci-incidents', delivery: 'observe' })
    const observed = await poll(baseline, [run(2, 'failed')], [], observe)
    assert.equal((await poll(observed, [run(5, 'success')], [], observe)).decisions[0].action, 'recovered')
    assert.deepEqual((await poll(observed, [run(5, 'success')], [])).pending, [])
  })

  test(provider + ' · un échec retenu grâce à la seconde source ouvre un seul incident', async () => {
    const config = repositoryRule({ preset: 'ci-incidents', delivery: 'notify', actors: ['alice'] })
    const baseline = await poll({}, [run(1, 'success')], [], config)
    const red = run(2, 'failed')
    const partial = await poll(baseline, [red], [], config)
    assert.deepEqual(partial.pending, [])
    const enriched = { ...hook(red), actor: 'alice' }
    const green = { ...hook(run(3, 'success')), actor: 'alice' }
    assert.deepEqual((await poll(partial, [], [green], config)).pending, [])
    const replay = await poll(partial, [red], [enriched, enriched, green], config)
    assert.deepEqual(replay.pending.map(e => e.action), ['failed', 'recovered'])
    assert.ok(replay.pending[0].incidentKey)
    assert.equal(replay.pending[0].incidentKey, replay.pending[1].incidentKey)
  })

  function pushChannels(type = 'branch') {
    const head = 'b'.repeat(40)
    const payload = { ref: 'refs/' + (type === 'tag' ? 'tags/v1' : 'heads/main'), head, ref_type: type }
    const row = { id: '123', type: 'PushEvent', payload, actor: { login: 'alice' }, created_at: instant(1) }
    // Un premier commit modifie src/a, le suivant le rétablit et modifie docs/b.
    const webhook = normalizeRepositoryHook({ target, row, key: 'event', delivery: 'deux-commits',
      receivedAt: instant(2), paths: ['src/a', 'src/a', 'docs/b'] })
    assert.equal(webhook.type, type)
    const snapshot = { ...webhook, id: 'liste', source: 'snapshot', actor: '', before: 'a'.repeat(40), paths: ['docs/b'] }
    const activity = { ...webhook, id: 'journal', source: 'event', paths: undefined }
    return { snapshot, activity, webhook }
  }
  const pathRule = fields => repositoryRule({ families: ['git'], paths: ['src/*'], delivery: 'inbox', ...fields })
  const record = (journal, e, r = pathRule()) => JSON.parse(JSON.stringify(
    repositoryBatch(journal, { events: [e], coverage: {} }, r, instant(3))))

  test(provider + ' · le relais révèle un fichier rétabli avant la comparaison finale du même envoi', () => {
    for (const type of ['branch', 'tag']) {
      const { snapshot, activity, webhook } = pushChannels(type)
      assert.equal(decideRepositoryEvent(pathRule(), webhook).matched, true)
      assert.equal(decideRepositoryEvent(pathRule(), snapshot).matched, false)
      for (const order of [[snapshot, webhook], [webhook, snapshot], [snapshot, activity, webhook],
        [activity, snapshot, webhook], [webhook, activity, snapshot], [snapshot, webhook, activity],
        [activity, webhook, snapshot], [webhook, snapshot, activity]]) {
        for (const config of [pathRule(), pathRule({ excludeActors: ['admin'], bots: false })]) {
          let journal = {}
          for (const e of order) journal = record(journal, e, config)
          assert.deepEqual(journal.pending.map(row => row.id), [webhook.id])
          assert.deepEqual(journal.decisions.map(row => row.matched), [true])
          for (const e of order) journal = record(journal, e, config)
          assert.equal(journal.pending.length, 1)
          journal.pending = []
          assert.deepEqual(record(journal, { ...webhook, id: 'relivraison' }, config).pending, [])
        }
      }
    }
  })

  test(provider + ' · les chemins détaillés ne lèvent ni une exclusion ni un changement de règle', () => {
    const { snapshot, activity, webhook } = pushChannels()
    for (const [filters, delivery] of [
      [{}, { paths: ['docs/b'] }], [{}, { paths: [] }], [{ branches: ['dev'] }, {}],
      [{ actions: ['created'] }, {}], [{ excludeActors: ['alice'] }, {}], [{ bots: false }, { bot: true }],
    ]) {
      const config = pathRule(filters)
      const first = record({}, snapshot, config)
      const last = record(first, { ...webhook, ...delivery }, config)
      assert.deepEqual(last.pending, [])
      assert.deepEqual(last.decisions.map(row => row.matched), [false])
    }
    // Trois sources partielles. Le chemin du relais attend l’auteur du journal.
    const restricted = pathRule({ excludeActors: ['admin'], bots: false, pushKinds: ['forced'] })
    const unknown = record(record({}, snapshot, restricted),
      { ...webhook, actor: '', pushKind: 'forced' }, restricted)
    assert.deepEqual(unknown.pending, [])
    for (const actor of ['alice', 'admin', 'robot[bot]']) {
      const confirmed = record(unknown, { ...activity, actor }, restricted)
      assert.deepEqual(confirmed.pending.map(row => row.actor), actor === 'alice' ? ['alice'] : [])
    }
    const start = record({}, snapshot)
    assert.deepEqual(record(start, webhook, pathRule({ paths: ['docs/*'] })).pending, [])
    const excluded = record({}, { ...activity, paths: ['docs/b'] })
    assert.deepEqual(record(excluded, webhook).pending, [])
    const elsewhere = { ...webhook, sha: 'c'.repeat(40), paths: [] }
    elsewhere.correlationKey = repositoryCorrelationKey(elsewhere)
    const other = record(start, elsewhere)
    assert.deepEqual(other.pending, [])
    assert.equal(other.decisions.length, 2)
  })

  test(provider + ' · un envoi enrichi par le relais complète les chemins sans double notification', () => {
    const config = repositoryRule({ families: ['git'], paths: ['src/*'], excludeActors: ['robot'], delivery: 'notify' })
    const payload = { ref: 'refs/heads/main', head: 'abc' }
    const row = { id: '123', type: 'PushEvent', payload, actor: { login: 'alice' }, created_at: instant(1) }
    const enriched = normalizeRepositoryHook({ target, row, key: 'event', delivery: 'a', receivedAt: instant(2), paths: ['src/test.js'] })
    const partial = { ...enriched, source: 'event', id: 'api', paths: undefined }
    const add = (journal, events, r = config) => JSON.parse(JSON.stringify(repositoryBatch(journal, { events, coverage: {} }, r, instant(2))))
    // Les chemins et le compte peuvent venir de deux sources différentes.
    const anonymous = { ...enriched, actor: '' }
    assert.deepEqual(add({}, [anonymous, { ...partial, actor: '' }]).pending, [])
    assert.equal(add(add({}, [anonymous]), [partial]).pending.length, 1)
    assert.equal(add(add({}, [partial]), [anonymous]).pending.length, 1)
    for (const [first, second] of [[partial, enriched], [enriched, partial]]) {
      const before = add({}, [first])
      assert.equal(before.pending.length, first === partial ? 0 : 1)
      const saved = add(before, [second, first, { ...enriched, id: 'copie' }])
      assert.equal(saved.pending.length, 1)
      assert.equal(saved.decisions.length, 1)
      assert.equal(saved.decisions[0].matched, true)
      assert.equal(add(saved, [first, second]).pending.length, 1)
    }
    for (const change of [{ actor: 'robot' }, { paths: ['docs/a'] }]) {
      assert.deepEqual(add(add({}, [partial]), [{ ...enriched, ...change }]).pending, [])
      assert.deepEqual(add(add({}, [{ ...partial, ...change }]), [enriched]).pending, [])
    }
    assert.deepEqual(add(add({}, [partial]), [enriched], repositoryRule({ families: ['git'], delivery: 'notify' })).pending, [])
  })
}

test('Simulation, cumul et exclusions prioritaires, aucun élargissement silencieux', () => {
  const r = repositoryRule({ families: ['ci'], branches: ['ma*'], paths: ['src/*'], labels: ['correctif'], excludeActors: ['robot'] })
  const hit = { ...event, actor: 'alice', paths: ['src/test.js'], labels: ['correctif'] }
  assert.equal(decideRepositoryEvent(r, hit).delivery, 'observe')
  assert.equal(decideRepositoryEvent(r, { ...hit, branch: 'dev' }).reason, 'Branche hors de la sélection.')
  assert.equal(decideRepositoryEvent(r, { ...hit, branch: '' }).reason, 'Information manquante pour le filtre « Branche ».')
  assert.equal(decideRepositoryEvent(r, { ...hit, actor: 'robot', branch: 'autre' }).reason, 'Auteur exclu.')
  for (const patch of [{ paths: [] }, { labels: [] }, { branch: 'dev' }, { family: 'issues' }]) {
    assert.equal(decideRepositoryEvent(r, { ...hit, ...patch }).matched, false)
  }
  for (const input of [{ families: [] }, { families: ['absent'] }, { delivery: 'write' }, { extraneous: true }]) assert.throws(() => repositoryRule(input))
})

test('Exceptions pour les robots, priorités et tâches sont des filtres explicites', () => {
  const robots = repositoryRule({ bots: false, trustedBots: ['build[bot]', 'robot'], excludeActors: ['robot'] })
  for (const [actor, bot, matched] of [['build[bot]', false, true], ['robot', true, false], ['inconnu', true, false], ['alice', false, true]]) {
    assert.equal(decideRepositoryEvent(robots, { ...event, actor, bot }).matched, matched)
  }
  for (const [key, good, bad] of [
    ['priorities', { labels: ['priorité::P1'] }, { labels: ['priorité::P2'] }],
    ['priorities', { priority: 'P1' }, { labels: ['P11'] }],
    ['jobNames', { type: 'job', title: 'P1 Linux' }, { type: 'pipeline', title: 'P1 Linux' }],
    ['stages', { type: 'job', stage: 'P1' }, { type: 'job', stage: 'P2' }],
    ['pushKinds', { type: 'branch', pushKind: 'forced' }, { type: 'branch', pushKind: 'normal' }],
  ]) {
    const rule = repositoryRule({ [key]: [key === 'jobNames' ? 'P1 *' : key === 'pushKinds' ? 'forced' : 'P1'] })
    assert.equal(decideRepositoryEvent(rule, { ...event, ...good }).matched, true, key)
    assert.equal(decideRepositoryEvent(rule, { ...event, ...bad }).matched, false, key)
    assert.equal(decideRepositoryEvent(rule, { family: 'ci' }).matched, false)
  }
  assert.throws(() => repositoryRule({ trustedBots: ['*'] }))
})

test('Corrélation entre livraisons, préservation des tentatives et saturation explicite', () => {
  const result = { events: [{...event, correlationKey: 'essai1'}, { ...event, id: '2', correlationKey: 'essai1' },
    { ...event, id: '3', correlationKey: 'essai2' }], state: {}, coverage: {} }
  const next = repositoryBatch({}, result, rule, 'maintenant')
  assert.deepEqual(next.pending.map(e => e.id), ['1', '3'])
  assert.equal(next.lastCompleteAt, null)
  assert.throws(() => repositoryBatch({ pending: Array(2000).fill({ id: 'p' }) }, result, rule, 'maintenant'), /pleine/)
})

for (const provider of ['github', 'gitlab']) test(provider + ' · échec, session occupée, redémarrage, doublon et rétablissement', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('ci-')
  messages.length = 0
  const gl = provider === 'gitlab'
  const repo = provider + ':demo/app'
  const created = await invoke('watch_start', { repo, repositoryRule: rule, intervalSec: 3600 })
  assert.equal(created.ok, true, JSON.stringify(created))
  const id = created.id
  assert.match(id, /^repo:/)
  assert.deepEqual(created.repositoryRule, rule)
  const live = () => readState().watchers[id]
  const pipeline = (id, status, branch) => gl
    ? { id, status, ref: branch, source: 'push', web_url: 'https://gitlab.com/demo/app/-/pipelines/' + id }
    : { id, status: 'completed', workflow_id: 7, head_branch: branch, conclusion: status === 'failed' ? 'failure' : status, html_url: 'https://github.com/demo/app/actions/runs/' + id }
  const poll = async (n, status, branch = 'main') => {
    const row = pipeline(n, status, branch)
    const request = async path => {
      const key = path.split('?')[0]
      let data = []
      if (key === (gl ? 'projects/demo%2Fapp' : 'repos/demo/app')) data = { id: 12, path_with_namespace: 'demo/app', full_name: 'demo/app' }
      else if (key.endsWith(gl ? '/pipelines' : '/actions/runs')) data = gl ? [row] : { workflow_runs: [row] }
      else if (key.endsWith('/jobs')) data = gl ? [] : { jobs: [] }
      return { status: 200, ok: true, data, headers: {} }
    }
    await pollRepository(ctx, live(), 60000, brand, { request })
  }
  await poll(1, 'success')
  assert.equal(messages.length, 0)
  agent.status = 'running'
  await poll(2, 'failed')
  assert.equal(live().repositoryJournal.pending.length, 1)
  assert.equal(messages.length, 0)
  agent.status = 'idle'
  await poll(2, 'failed')
  assert.equal(messages.length, 1)
  assert.match(messages[0], /Échec/)
  assert.equal(live().repositoryJournal.pending.length, 0)
  await poll(3, 'success', 'dev')
  assert.equal(messages.length, 1)
  await poll(4, 'success')
  await poll(4, 'success')
  assert.equal(messages.length, 2)
  assert.match(messages[1], /Retour au vert/)
  assert.equal(live().repositoryJournal.receipts.length, 2)
  const row = (await invoke('watch_status', {})).watchers.find(w => w.id === id)
  assert.deepEqual(row.repositoryRule, rule)
  assert.equal(row.repositoryStatus.pending, 0)
  assert.equal((await invoke('watch_ack', { repo, number: 1 })).ok, false)
  assert.equal((await invoke('watch_stop', { repo: id })).ok, true)
})

test('Une modification de règle pendant le sondage interdit la remise et la progression', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('regle-')
  messages.length = 0
  const entry = { id: 'repo:demo/app#suivi', repo: 'demo/app', provider: 'github', sessionId: 'suivi', enabled: true, kind: 'repository', repositoryRule: rule }
  writeState({ watchers: { [entry.id]: entry } })
  await pollRepository(ctx, entry, 60000, brand, { collect: async () => {
    writeState({ watchers: { [entry.id]: { ...entry, repositoryRule: repositoryRule({ delivery: 'observe' }) } } })
    return { identityVerified: true, state: {}, coverage: {}, events: [event] }
  } })
  assert.equal(messages.length, 0)
  assert.equal(readState().watchers[entry.id].repositoryJournal, undefined)
})

test('Une modification tardive ne peut pas écraser une veille remplacée pendant la vérification d’accès', () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('revision-')
  const id = 'repo:demo/app#suivi'
  const first = { id, repo: 'demo/app', provider: 'github', sessionId: 'suivi', enabled: true, kind: 'repository',
    repositoryRule: rule, createdAt: '2026-04-04T10:00:00Z' }
  const replacement = { ...first, enabled: false, createdAt: '2026-04-04T10:01:00Z' }
  writeState({ watchers: { [id]: first } })
  writeState({ watchers: { [id]: replacement } })
  for (const before of [first, undefined]) {
    const saved = writeState({ watchers: { [id]: first } }, { revive: [id], expectedWatcher: { id, before } })
    assert.equal(saved.writeError?.code, 'watcher_changed')
    assert.equal(readState().watchers[id].createdAt, replacement.createdAt)
    assert.equal(readState().watchers[id].enabled, false)
  }
})

test('Un filtre modifié conserve la trace des alertes précédentes sans réveiller la session pour un ancien événement', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('revision-file-')
  messages.length = 0
  const created = await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: rule })
  const live = () => readState().watchers[created.id]
  agent.status = 'running'
  try {
    await pollRepository(ctx, live(), 60000, brand, { collect: async () => ({ identityVerified: true, coverage: {}, events: [event], state: {} }) })
  } finally { agent.status = 'idle' }
  assert.equal(live().repositoryJournal.pending.length, 1)
  await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: { ...rule, branches: ['dev'] } })
  const journal = live().repositoryJournal
  assert.equal(journal.pending.length, 0)
  assert.equal(journal.decisions[0].delivery, 'observe')
  assert.match(journal.decisions[0].reason, /règle/)
  await pollRepository(ctx, live(), 60000, brand, { collect: async () => ({ identityVerified: true, coverage: {}, events: [event], state: {} }) })
  assert.equal(messages.length, 0)
})

test('Le relais attend la confirmation de la cible à chaque sondage et reprend à la dernière position acceptée', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('revision-relais-')
  const created = await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: { preset: 'ci-incidents' } })
  const live = () => readState().watchers[created.id]
  const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
  const positions = []
  const check = async projectId => pollRepository(ctx, live(), 60000, brand, {
    request: async path => path === 'repos/demo/app'
      ? { status: 200, data: { id: projectId, full_name: 'demo/app' } }
      : { status: 200, data: { workflow_runs: [] } },
    relay: { endpoint: 'https://relais.example.test', token: 'lecture-fictive' },
    fetchImpl: async url => {
      const after = Number(new URL(url).searchParams.get('after'))
      positions.push(after)
      const events = after ? [] : [{ ...event, ...target, correlationKey: 'essai1' }]
      return Response.json({ schemaVersion: 1, target, events, after: after + events.length, hasMore: false })
    },
  })
  await check(23)
  assert.equal(live().repositoryJournal.hookAfter, 1)
  await check(12)
  assert.deepEqual(positions, [0])
  assert.match(live().repositoryJournal.coverage.ci.reason, /remplacé/)
  await check(23)
  const status = (await invoke('watch_status', {})).watchers.find(w => w.id === created.id).repositoryStatus
  assert.deepEqual(positions, [0, 1])
  assert.equal(status.hookStatus, 'À jour')
  assert.equal(status.decisions.length, 1)
  assert.equal(status.decisions[0].matched, true)
})

test('Reprise discrète, choix conservé pendant les pages suivantes sans perdre la file déjà constituée', () => {
  const quietBefore = '2026-12-17T10:00:00Z'
  const first = { ...event, id: 'a', at: '2026-12-17T09:59:58Z' }
  const queued = { ...first, id: 'envoyable' }
  const batch = (last, events) => repositoryBatch(last, { events, state: {}, coverage: {} }, rule, '2026-12-17T10:02:12Z')
  const saved = batch({ quietBefore, pending: [queued] }, [first])
  assert.equal(saved.quietBefore, quietBefore)
  assert.deepEqual(saved.pending, [queued])
  assert.equal(saved.decisions[0].delivery, 'observe')
  assert.match(saved.decisions[0].reason, /reprise/)
  const later = batch(saved, [{ ...first, id: 'b' }, { ...event, id: 'c', at: quietBefore }, { ...event, id: 'd' }])
  assert.deepEqual(later.pending.map(row => row.id), ['envoyable', 'c', 'd'])
  assert.equal(batch({}, [first]).pending[0].id, 'a')
})

test('Un relais ancien qui renvoie toutes ses pages ne peut alerter sur une livraison antérieure à la veille', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('depart-relais-')
  messages.length = 0
  const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '23' }
  const created = await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: rule })
  const live = () => readState().watchers[created.id]
  const start = live().createdAt
  const dates = [-100, -1, 0, 100].map(offset => new Date(Date.parse(start) + offset).toISOString())
  const read = async () => pollRepository(ctx, live(), 60000, brand, {
    request: async path => ({ status: 200, data: path === 'repos/demo/app' ? { id: 23 } : { workflow_runs: [] } }),
    relay: { endpoint: 'https://relais.example.test', token: 'lecture-fictive' },
    fetchImpl: async url => {
      const { searchParams } = new URL(url)
      const after = Number(searchParams.get('after'))
      assert.equal(searchParams.get('since'), after === 0 ? start : null)
      const events = dates.slice(after, after + 1).map(receivedAt => ({ ...target, ...event, source: 'webhook',
        receivedAt, at: receivedAt, id: 'livraison-' + after, correlationKey: 'essai-' + after }))
      return Response.json({ schemaVersion: 1, target, events, after: after + events.length, hasMore: after + events.length < dates.length })
    },
  })
  for (const [i, expected] of [0, 0, 1, 2, 2].entries()) {
    await read()
    assert.equal(live().repositoryJournal.hookAfter, Math.min(i + 1, dates.length))
    assert.equal(messages.length, expected)
  }
})

test('Une réédition qui rétablit le texte antérieur reste visible une seule fois par version sur les deux forges', () => {
  const conversations = repositoryRule({ preset: 'conversations', delivery: 'notify' })
  for (const provider of ['github', 'gitlab']) {
    for (const precision of ['seconde', 'précise', 'absente']) {
      const events = (source, mirror) => ['premier', 'autre', 'premier'].map((body, index) => {
        const at = '2026-12-17T10:00:00.' + (100 + 10 * index) + 'Z'
        const date = !mirror || precision === 'précise' ? at : precision === 'seconde' ? at.slice(0, 19) + '.000Z' : ''
        return { id: [provider, source, index].join('-'), provider, family: 'comments', type: 'comment',
          source, channel: 'issueNote', resourceId: '51', correlationKey: provider + body, at: date || '2026-12-17T10:00:01.000Z', commentAt: date }
      })
      const rest = events('issueNote', false)
      const relay = events('webhook', true)
      const add = (journal, content) => repositoryBatch(journal, { events: content, coverage: {}, state: {} }, conversations, '2026-12-17T10:02:12Z')
      for (const [first, second] of [[rest, relay], [relay, rest]]) {
        const firstRead = add({}, first)
        assert.equal(firstRead.pending.length, 3)
        const both = add(JSON.parse(JSON.stringify(firstRead)), second)
        assert.equal(both.pending.length, 3)
        assert.equal(both.duplicates, 3)
        assert.equal(add(both, [...rest, ...relay]).duplicates, 9)
        assert.equal(add(both, [{ ...rest.at(-1), id: 'autre-livraison' }]).pending.length, 3)
        assert.equal(both.commentPairs.length, 0)
      }
    }
  }
})

test('Chaque envoi Git porte un identifiant propre, même lorsque la forge omet le SHA ou que la branche revient au même commit', async () => {
  for (const provider of ['github', 'gitlab']) {
    const data = []
    let journal = {}
    const request = async path => ({ status: 200, data: path.includes('/events?') ? data : { id: 8 } })
    const config = repositoryRule({ families: ['git'], delivery: 'notify' })
    const poll = async () => {
      const result = await collectRepositoryEvents({ provider, repo: 'demo/app', request, families: ['git'], state: journal.state })
      journal = repositoryBatch(journal, result, config, '2026-03-01T10:00:00Z')
    }
    await poll()
    for (const [i, head] of ['abc', 'def', 'abc', '', ''].entries()) {
      const ref = 'main'
      data.unshift({ id: 100 + i, ...(provider === 'gitlab' ? { push_data: { ref, commit_to: head } }
        : { type: 'PushEvent', payload: { ref, head } }) })
      await poll()
      await poll()
      assert.equal(journal.pending.length, i + 1)
    }
  }
})

test('Sur une même ressource, chaque retour à un état antérieur compte une seule fois entre API et relais', () => {
  const config = repositoryRule({ preset: 'all', delivery: 'notify' })
  for (const type of ['branch', 'tag', 'pipeline', 'pr', 'mr']) {
    const make = (source, index) => {
      const git = type === 'branch' || type === 'tag'
      const item = { id: source + index, provider: 'gitlab', host: 'local.test', projectId: '4', type, source,
        resourceId: git ? source + index : '74', sha: 'abc', branch: 'main', tag: 'release',
        family: git ? 'git' : type === 'pipeline' ? 'ci' : 'reviews',
        status: index === 1 ? 'running' : 'failed', draft: index === 1,
        action: git ? index === 1 ? 'deleted' : 'created' : index === 1 ? 'running' : 'failed' }
      if (type === 'pr' || type === 'mr') item.status = 'open'
      item.correlationKey = repositoryCorrelationKey(item)
      return item
    }
    const api = [0, 1, 2].map(n => make('event', n))
    const relay = [0, 1, 2].map(n => make('webhook', n))
    const add = (previous, events) => repositoryBatch(previous, { events, coverage: {} }, config, '2026-03-01T10:00:00Z')
    for (const [first, second] of [[api, relay], [relay, api]]) {
      const a = add({}, first)
      assert.equal(a.pending.length, 3, type)
      const b = add(JSON.parse(JSON.stringify(a)), second)
      assert.equal(b.pending.length, 3, type)
      assert.equal(b.duplicates, 3)
      assert.equal(add(b, [...first, ...second, { ...second.at(-1), id: 'bis' }]).pending.length, 3)
    }
  }
})

test('Un filtre CI GitLab reconnaît la référence native et la branche vérifiée, même si le webhook arrive en tête', () => {
  const nativeBranch = 'refs/merge-requests/7/head'
  const api = { ...event, provider: 'gitlab', source: 'pipeline', resourceId: '37', host: 'gitlab.example.org',
    projectId: '55', sha: 'a'.repeat(40), branch: 'essais/recette', nativeBranch, correlationKey: 'pipeline-37' }
  const hook = { ...api, id: 'relais', source: 'webhook', branch: nativeBranch, nativeBranch: undefined }
  for (const branch of [nativeBranch, 'essais/*', 'main']) {
    const config = repositoryRule({ preset: 'ci-incidents', branches: [branch], delivery: 'notify' })
    const result = repositoryBatch({}, { events: [hook, api], coverage: {} }, config, '2026-03-01T10:00:00Z')
    assert.equal(result.duplicates, 1)
    assert.equal(result.decisions[0].branch, 'essais/recette')
    assert.equal(result.pending.length, branch === 'main' ? 0 : 1)
    assert.equal(hook.branch, nativeBranch)
  }
})

test('Un plafond de session inclut les autres dépôts et les horodatages de la 1.0.1', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('quota-session-')
  messages.length = 0
  const start = name => invoke('watch_start', { repo: 'github:demo/' + name, repositoryRule: rule, sessionMaxWakes: 1 })
  const a = (await start('un')).id
  const b = (await start('deux')).id
  const state = () => readState().watchers
  const poll = id => pollRepository(ctx, state()[id], 60000, brand, {
    collect: async () => ({ identityVerified: true, coverage: {}, events: [event], state: {} }),
  })
  writeState({ watchers: { [a]: { ...state()[a], wakeTimes: [new Date().toISOString()] } } })
  await poll(b)
  assert.equal(messages.length, 0)
  assert.equal(state()[b].repositoryJournal.pending.length, 1)
  await invoke('watch_stop', { repo: a })
  await poll(b)
  assert.equal(messages.length, 0, 'Suspendre une veille n’efface pas ses notifications récentes')
  writeState({ watchers: { [a]: { ...state()[a], wakeTimes: [new Date(Date.now() - 3700000).toISOString()] } } })
  await poll(b)
  assert.equal(messages.length, 1)
  assert.equal(state()[b].repositoryJournal.pending.length, 0)
  assert.ok(Number.isFinite(state()[b].wakeTimes[0]))
  assert.equal((await invoke('watch_status', {})).session.used, 1)
  const c = (await start('trois')).id
  await poll(c)
  assert.equal(state()[c].repositoryJournal.pending.length, 1)
  assert.equal(messages.length, 1)
})

test('Un échec de vérification du projet interrompt la confirmation des absences de commentaires', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('cible-commentaire-')
  const created = await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: { families: ['comments'] } })
  const live = () => readState().watchers[created.id]
  const read = async (status, notes = []) => {
    await pollRepository(ctx, live(), 60000, brand, {
      request: async path => path === 'repos/demo/app'
        ? { status, data: { id: 23, full_name: 'demo/app' } }
        : { status: 200, data: path.includes('/issues/comments?') ? notes : [] },
    })
    return live().repositoryJournal.decisions.map(row => row.action)
  }
  assert.deepEqual(await read(200, [{ id: 22, body: 'Note' }]), [])
  assert.deepEqual(await read(200), [])
  assert.deepEqual(await read(403), [])
  assert.deepEqual(await read(200), [])
  assert.deepEqual(await read(200), ['unavailable'])
})
