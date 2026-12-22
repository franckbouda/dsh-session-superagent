import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'

const dir = tempDir('suivi-confidentialite-statuts-')
process.env.DSH_SUPERAGENT_STATE = dir
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const local = 'session-personnelle'
const creator = 'session-creatrice'
const target = 'session-destinataire'
const visitor = 'session-tierce'
const foreign = 'session-etrangere'
const forged = { sessionId: foreign, targetSessionId: foreign, ownerSessionId: foreign }

const watchers = {}
for (const kind of ['issue', 'pr']) {
  for (const [label, sessionId, ownerSessionId] of [
    ['personnel', local], ['delegue', target, creator], ['etranger', foreign],
  ]) {
    const repo = 'prive/' + kind + '-' + label
    const id = (kind === 'pr' ? 'pr:' : '') + repo + '#' + sessionId
    watchers[id] = {
      id, kind, repo, sessionId, ownerSessionId, provider: 'github', intervalSec: 60, enabled: false,
      goal: 'objectif-' + label, lastError: 'diagnostic-' + label, seenComments: { 7: 42 },
    }
  }
}
writeFileSync(join(dir, 'watchers.json'), JSON.stringify({ watchers }))

const { apply } = await import('../lib/index.js')
const tools = new Map()
const failure = () => { throw new Error('détail confidentiel de DSH') }
const probes = []
let service, fallback
apply({
  tools: { register: tool => tools.set(tool.name, tool) },
  webServer: { register: () => () => {} },
  get: name => name === 'agents' ? service?.() : undefined,
  get agents() { return fallback?.() },
  effect: fn => fn(), inject() {}, on() {},
})

function agents(currentInitiator) {
  return () => ({
    currentInitiator,
    get(id) {
      probes.push(id)
      return { id, status: 'idle' }
    },
  })
}

async function invoke(name, viaGet, viaProperty, args, check) {
  const tool = tools.get(name)
  assert.ok(tool, name)
  for (const format of ['text', 'json']) {
    probes.length = 0
    service = viaGet
    fallback = viaProperty
    try {
      const raw = await tool.execute(format === 'json' ? { ...args, format } : { ...args })
      assert.equal(typeof raw, 'string')
      assert.doesNotMatch(raw, /détail confidentiel|diagnostic-etranger|objectif-etranger|session-etrangere|prive\/(?:issue|pr)-etranger/)
      const parsed = format === 'json' ? JSON.parse(raw) : null
      if (format === 'json') assert.equal(parsed?.schemaVersion, 1)
      check(raw, parsed)
    } finally {
      service = fallback = undefined
    }
  }
}

async function denied(name, viaGet, viaProperty, args = {}) {
  await invoke(name, viaGet, viaProperty, args, (raw, parsed) => {
    assert.deepEqual(probes, [], 'aucune consultation des agents sans initiateur fiable')
    assert.doesNotMatch(raw, /prive\/|diagnostic-|objectif-|session-personnelle|session-destinataire|session-creatrice/)
    if (parsed) {
      assert.deepEqual(parsed.watchers, [])
      assert.equal(parsed.session, null)
      assert.equal(parsed.shared?.length ?? 0, 0)
      assert.equal(parsed.prWatchersOnly ?? 0, 0)
      assert.equal(typeof parsed.error, 'string')
    }
    const message = parsed ? parsed.error : raw
    assert.match(message, /session|identité|initiateur|appelant|contexte/i)
    assert.match(message, /aucun|introuvable|requis|nécess|identifi|manqu|impossible|indisponible|absen|activez|exige|ouvrez|doit|inconn|invalide|vérifi/i)
  })
}

async function visible(name, caller, expected, useFallback = false) {
  const identify = agents(() => ({ id: caller }))
  const kind = name === 'watch_status' ? 'issue' : 'pr'
  await invoke(name, useFallback ? failure : identify, useFallback ? identify : failure, forged, (raw, parsed) => {
    const authorized = expected === 'personnel' ? local : target
    assert.ok(probes.every(id => expected && id === authorized), 'aucune sonde sur une session tierce')
    if (parsed) {
      assert.equal(parsed.error, undefined)
      assert.deepEqual(parsed.watchers.map(w => [w.repo, w.sessionId]),
        expected ? [['prive/' + kind + '-' + expected, authorized]] : [])
      if (expected) assert.equal(parsed.session.id, caller)
    } else if (expected) {
      assert.ok(raw.includes('prive/' + kind + '-' + expected))
      assert.ok(raw.includes(authorized))
    }
    if (expected !== 'personnel') assert.doesNotMatch(raw, /-personnel|session-personnelle/)
    if (expected !== 'delegue') assert.doesNotMatch(raw, /-delegue|session-destinataire|session-creatrice/)
    if (!expected) assert.doesNotMatch(raw, /prive\//)
  })
}

for (const name of ['watch_status', 'watch_pr_status']) {
  test(name + ' refuse une lecture globale sans session initiatrice', async () => {
    for (const value of [undefined, null, {}, { sessionId: local }]) await denied(name, agents(() => value))
  })

  test(name + ' refuse un identifiant vide ou mal formé fourni par DSH', async () => {
    for (const id of ['', ' \t ', 42, [local], { id: local }]) await denied(name, agents(() => ({ id })))
  })

  test(name + ' refuse la consultation si le service des agents est indisponible', async () => {
    await denied(name)
    await denied(name, () => ({}))
    await denied(name, failure, failure)
  })

  test(name + ' ne divulgue pas les exceptions de lecture de la session', async () => {
    await denied(name, agents(failure))
    await denied(name, () => ({ get currentInitiator() { return failure() } }))
    await denied(name, agents(() => ({ get id() { return failure() } })))
  })

  test(name + ' ne prend jamais une session passée en argument pour une identité DSH', async () => {
    await denied(name, agents(() => undefined), undefined, forged)
  })

  test(name + ' montre au propriétaire sa seule veille locale', () => visible(name, local, 'personnel'))
  test(name + ' montre à la session créatrice la veille déléguée', () => visible(name, creator, 'delegue'))
  test(name + ' montre à la session cible la veille reçue', () => visible(name, target, 'delegue'))
  test(name + ' garde les veilles privées face à une session tierce', () => visible(name, visitor))
  test(name + ' respecte la session authentifiée par le service de repli', () => visible(name, local, 'personnel', true))
}

test('Les statuts et le renvoi vers les MR différencient deux chemins GitLab sur des hôtes distincts', async () => {
  const previous = process.env.DSH_SUPERAGENT_STATE
  const path = tempDir('suivi-hotes-statuts-')
  process.env.DSH_SUPERAGENT_STATE = path
  try {
    const entries = ['', 'gitlab.example.org'].map(host => {
      const prefix = host ? host + '/' : ''
      const id = 'pr:gitlab:' + prefix + 'equipe/service#' + local
      return [id, { id, kind: 'pr', repo: 'equipe/service', host, provider: 'gitlab', sessionId: local,
        enabled: false, seenComments: {}, intervalSec: 60 }]
    })
    writeFileSync(join(path, 'watchers.json'), JSON.stringify({ watchers: Object.fromEntries(entries) }))
    service = agents(() => ({ id: local }))
    const pr = tools.get('watch_pr_status')
    const values = JSON.parse(await pr.execute({ format: 'json' }))
    assert.deepEqual(values.watchers.map(w => w.host), [undefined, 'gitlab.example.org'])
    for (const tool of [pr, tools.get('watch_status')]) {
      const text = await tool.execute({})
      assert.ok(text.includes('gitlab:equipe/service'))
      assert.ok(text.includes('gitlab:gitlab.example.org/equipe/service'))
    }
  } finally {
    process.env.DSH_SUPERAGENT_STATE = previous
    service = undefined
  }
})
