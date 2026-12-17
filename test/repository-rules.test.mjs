import test from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule, decideRepositoryEvent, repositoryBatch } from '../lib/repository-rules.js'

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

test('Simulation, cumul et exclusions prioritaires, aucun élargissement silencieux', () => {
  const r = repositoryRule({ families: ['ci'], branches: ['ma*'], paths: ['src/*'], labels: ['correctif'], excludeActors: ['robot'] })
  const hit = { ...event, paths: ['src/test.js'], labels: ['correctif'] }
  assert.equal(decideRepositoryEvent(r, hit).delivery, 'observe')
  assert.equal(decideRepositoryEvent(r, { ...hit, branch: 'dev' }).reason, 'Branche hors de la sélection.')
  assert.equal(decideRepositoryEvent(r, { ...hit, branch: '' }).reason, 'Information manquante pour le filtre « Branche ».')
  assert.equal(decideRepositoryEvent(r, { ...hit, actor: 'robot', branch: 'autre' }).reason, 'Auteur exclu.')
  for (const patch of [{ paths: [] }, { labels: [] }, { branch: 'dev' }, { family: 'issues' }]) {
    assert.equal(decideRepositoryEvent(r, { ...hit, ...patch }).matched, false)
  }
  for (const input of [{ families: [] }, { families: ['absent'] }, { delivery: 'write' }, { extraneous: true }]) assert.throws(() => repositoryRule(input))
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
    return { state: {}, coverage: {}, events: [event] }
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
    await pollRepository(ctx, live(), 60000, brand, { collect: async () => ({ coverage: {}, events: [event], state: {} }) })
  } finally { agent.status = 'idle' }
  assert.equal(live().repositoryJournal.pending.length, 1)
  await invoke('watch_start', { repo: 'github:demo/app', repositoryRule: { ...rule, branches: ['dev'] } })
  const journal = live().repositoryJournal
  assert.equal(journal.pending.length, 0)
  assert.equal(journal.decisions[0].delivery, 'observe')
  assert.match(journal.decisions[0].reason, /règle/)
  await pollRepository(ctx, live(), 60000, brand, { collect: async () => ({ coverage: {}, events: [event], state: {} }) })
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
