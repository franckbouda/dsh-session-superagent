import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import { pollHealth } from '../lib/watch.js'
import { loadClient, walk, deskQueue, watcher } from './fixtures/panel-harness.mjs'

const envBaseline = { ...process.env }
test.afterEach(() => {
  for (const key of Object.keys(process.env)) { if (!(key in envBaseline)) delete process.env[key] }
  Object.assign(process.env, envBaseline)
})
let sequence = 0
const nextImport = () => '../lib/index.js?headless=' + Date.now() + '-' + ++sequence
const headlessCtx = (tools) => ({
  tools: { register: (tool) => tools.push(tool) },
  agents: { currentInitiator: () => ({ id: 'session-boot' }), get: () => null },
  get: () => null, effect: (fn) => fn(), inject: () => {},
})
const enabledEntry = (id, repo, extra = {}) => ({ id, repo, provider: 'github', sessionId: 'session-boot', enabled: true, intervalSec: 60, ...extra })

test('pollHealth : après un redémarrage, jamais sondé → boot-miss', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  assert.equal(pollHealth({ lastPoll: '2026-11-21T15:09:34.424Z', intervalSec: 300, enabled: true }, { now, bootAt }).state, 'boot-miss')
})

test('pollHealth : sondage récent = ok, période de grâce au démarrage = grace', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 60 * 1000
  assert.equal(pollHealth({ lastPoll: new Date(now - 60 * 1000).toISOString(), intervalSec: 300, enabled: true }, { now, bootAt }).state, 'ok')
  assert.equal(pollHealth({ lastPoll: new Date(now - 3600 * 1000).toISOString(), intervalSec: 300, enabled: true }, { now, bootAt }).state, 'grace')
})

test('pollHealth : le processus tourne depuis longtemps mais le sondage s’est arrêté en route → stalled', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  assert.equal(pollHealth({ lastPoll: new Date(now - 2 * 3600 * 1000).toISOString(), intervalSec: 300, enabled: true }, { now, bootAt }).state, 'stalled')
})

test('pollHealth : pause, jamais sondé et heure invalide ne simulent pas une panne', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  assert.equal(pollHealth({ lastPoll: null, intervalSec: 300, enabled: true }, { now, bootAt }).state, 'never')
  assert.equal(pollHealth({ lastPoll: '2026-11-21T15:09:34.424Z', intervalSec: 300, enabled: false }, { now, bootAt }).state, 'paused')
  assert.equal(pollHealth({ lastPoll: 'not-a-date', intervalSec: 300, enabled: true }, { now, bootAt }).state, 'never')
})

test('pollHealth : backoff futur, hors plages actives et defer métier sont des attentes normales', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  const base = { lastPoll: new Date(now - 2 * 3600 * 1000).toISOString(), intervalSec: 300, enabled: true }
  assert.equal(pollHealth({ ...base, nextAt: new Date(now + 30 * 60 * 1000).toISOString() }, { now, bootAt }).state, 'deferred')
  assert.equal(pollHealth({ ...base, activeHours: '02:00-03:00' }, { now, bootAt }).state, 'deferred')
  assert.equal(pollHealth({ ...base, deferReason: 'session-busy' }, { now, bootAt }).state, 'deferred')
})

test('pollHealth : false/0/no/off comptent comme une pause, comme le scheduleur', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  for (const enabled of [false, 0, '0', 'false', 'no', 'off']) {
    assert.equal(pollHealth({ lastPoll: '2026-11-21T15:09:34.424Z', intervalSec: 300, enabled }, { now, bootAt }).state, 'paused', String(enabled))
  }
})

test('pollHealth : nouvelle veille dispensée au premier cycle ; créée depuis longtemps sans premier cycle, elle signale boot-miss', () => {
  const now = Date.parse('2026-11-22T16:00:00Z')
  const bootAt = now - 24 * 3600 * 1000
  assert.equal(pollHealth({ lastPoll: null, createdAt: new Date(now - 60 * 1000).toISOString(), enabled: true }, { now, bootAt }).state, 'never')
  assert.equal(pollHealth({ lastPoll: null, createdAt: new Date(now - 2 * 24 * 3600 * 1000).toISOString(), enabled: true }, { now, bootAt }).state, 'boot-miss')
})

test('le redémarrage headless doit monter les veilles enabled, pas les paused', async () => {
  const dir = tempDir('zhuli-headless-boot-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_POLL
  const state = { schemaVersion: 1, watchers: {
    'o/live#session-boot': enabledEntry('o/live#session-boot', 'o/live'),
    'o/paused#session-boot': { ...enabledEntry('o/paused#session-boot', 'o/paused'), enabled: false },
    'pr:o/live-pr#session-boot': enabledEntry('pr:o/live-pr#session-boot', 'o/live-pr', { kind: 'pr' }),
  } }
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify(state, null, 1))
  const tools = []
  const mod = await import(nextImport())
  mod.apply(headlessCtx(tools))
  assert.equal(mod.__test.watchTimerPending('o/live#session-boot'), true)
  assert.equal(mod.__test.watchTimerPending('pr:o/live-pr#session-boot'), true)
  assert.equal(mod.__test.watchTimerPending('o/paused#session-boot'), false)
  await tools.find((tool) => tool.name === 'watch_stop').execute({ repo: 'o/live' })
  await tools.find((tool) => tool.name === 'watch_pr_stop').execute({ repo: 'o/live-pr' })
})

test('watch_doctor : après un redémarrage sans sondage, il doit signaler que le montage au démarrage a pu échouer', async () => {
  const dir = tempDir('zhuli-headless-doctor-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const tools = []
  const mod = await import(nextImport())
  mod.apply(headlessCtx(tools))
  await tools.find((tool) => tool.name === 'watch_start').execute({ repo: 'acme/bootfail' })
  const restoreBoot = mod.__test.setBootAt(Date.now() - 10 * 60 * 1000)
  try {
    const state = mod.__test.readState()
    const key = Object.keys(state.watchers)[0]
    state.watchers[key].lastPoll = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    state.server = { ...(state.server || {}), startedAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString() }
    mod.__test.writeState(state)
    const text = String(await tools.find((tool) => tool.name === 'watch_doctor').execute({}))
    assert.ok(text.includes('n’a pas été interrogé depuis le redémarrage'), text.slice(0, 400))
    assert.ok(!text.includes('vient de redémarrer'), text.slice(0, 400))
    assert.ok(!text.includes('Vérifiez le minuteur'), text.slice(0, 400))
  } finally {
    restoreBoot()
  }
})

test('un échec de montage d’une veille seule ne contamine pas les autres, et lastError est réellement écrit sur le disque', async () => {
  const dir = tempDir('zhuli-headless-isolation-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_POLL
  const state = { schemaVersion: 1, watchers: {
    'o/bad#session-boot': enabledEntry('o/bad#session-boot', 'o/bad'),
    'o/good#session-boot': enabledEntry('o/good#session-boot', 'o/good'),
  } }
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify(state, null, 1))
  const originalSetInterval = globalThis.setInterval
  let injected = false
  globalThis.setInterval = (fn, ms, ...args) => {
    if (!injected && Number(ms) === 60000) {
      injected = true
      throw new Error('mount boom')
    }
    return originalSetInterval(fn, ms, ...args)
  }
  const tools = []
  try {
    const mod = await import(nextImport())
    mod.apply(headlessCtx(tools))
    assert.equal(injected, true)
    assert.equal(mod.__test.watchTimerPending('o/good#session-boot'), true)
    assert.equal(mod.__test.watchTimerPending('o/bad#session-boot'), false)
    assert.match(String(mod.__test.readState().watchers['o/bad#session-boot'].lastError || ''), /mount boom/)
    assert.match(readFileSync(join(dir, 'watchers.json'), 'utf8'), /mount boom/)
    await tools.find((tool) => tool.name === 'watch_stop').execute({ repo: 'o/good' })
  } finally {
    globalThis.setInterval = originalSetInterval
  }
})

function nodeText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join(' ')
  return nodeText(node.props && node.props.children)
}

test('une veille à l’arrêt doit entrer dans les filtres « En erreur » / « Problèmes » au lieu de continuer à n’afficher que « Suivi actif »', () => {
  const client = loadClient()
  const desk = client.registrations.find((registration) => registration.opts.name === 'main' && registration.opts.key === 'session-superagent')
  const snap = { loading: false, error: null, body: { credentials: {}, watchers: [watcher('acme/stall', {
    id: 'acme/stall#s1', title: 'Veille sans interface', enabled: true, poll: 'stalled', lastPoll: '2026-11-21T00:00:00Z',
  })] } }
  const queue = deskQueue(snap)
  const hasOpen = (nodes) => nodes.some((node) => String(node.props && node.props.className || '').includes('dt-open') && nodeText(node).includes('acme/stall'))
  queue[18] = 'error'
  const errorNodes = walk(client.render(desk, queue, { sessionId: 's1' }))
  assert.equal(hasOpen(errorNodes), true, 'le filtre « En erreur » doit conserver la veille à l’arrêt')
  const states = errorNodes.filter(node => node.props?.className === 'dt-stage')
  assert.deepEqual(states.map(node => [node.props['data-state'], nodeText(node)]), [['error', 'En erreur']],
    'la ligne porte une seule indication d’erreur, visible et conforme à son état')
  assert.ok(errorNodes.some((node) => String(node.props && node.props.className || '').includes('dt-state-dot') && node.props && node.props['data-state'] === 'error'), 'l’agrégation par dépôt doit aussi être un point d’erreur : ' + JSON.stringify(errorNodes.filter((node) => node.props && node.props['data-state']).map((node) => ({ type: node.type, className: node.props.className, state: node.props['data-state'] }))))
  queue[18] = null
  queue[17] = true
  const problemNodes = walk(client.render(desk, queue, { sessionId: 's1' }))
  assert.equal(hasOpen(problemNodes), true, 'le filtre « Problèmes » doit aussi conserver la veille à l’arrêt')
})

test('Le rechargement annule le premier sondage et les rappels, même sans interface Web', async () => {
  const dir = tempDir('arret-minuteurs-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_POLL
  const id = 'o/live#session-boot'
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers: { [id]: enabledEntry(id, 'o/live') } }))
  const open = async () => {
    const mod = await import(nextImport())
    let dispose
    mod.apply({ ...headlessCtx([]), on(name, cb) { if (name === 'dispose') dispose = cb } })
    assert.equal(mod.__test.bootTimerPending(id), true)
    return { mod, release: () => dispose() }
  }
  const old = await open()
  const current = await open()
  assert.equal(old.mod.__test.bootTimerPending(id), false)
  old.release()
  assert.equal(current.mod.__test.bootTimerPending(id), true)
  assert.equal(current.mod.__test.watchTimerPending(id), true)
  current.release()
  assert.equal(current.mod.__test.bootTimerPending(id), false)
  assert.equal(current.mod.__test.watchTimerPending(id), false)
})
