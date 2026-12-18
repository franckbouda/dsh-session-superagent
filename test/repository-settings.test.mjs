import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule } from '../lib/repository-rules.js'

const repo = 'demo/app'
const instant = '2026-03-01T10:00:00.000Z'
const selection = (overrides = {}) => repositoryRule({
  families: ['activity'], types: ['settings'], delivery: 'inbox', ...overrides,
})
const clone = object => JSON.parse(JSON.stringify(object))
const privateValues = /texte-interne|branche-discrete|sujet-prive|compte-interne|ailleurs\.invalid/i
const common = {
  description: ['texte-interne A', 'texte-interne B', /description|présentation/i],
  default_branch: ['branche-discrete-a', 'branche-discrete-b', /branche/i],
  archived: [false, true, /archiv/i],
  visibility: ['private', 'public', /visibilité|confidentialité/i],
  topics: [['sujet-prive-a', 'sujet-prive-b'], ['sujet-prive-c'], /sujets?|thèmes?|thématiques?|mots[- ]clés/i],
}

// Chaque tour repart du dernier journal sérialisé. L’horloge ne bouge pas,
// même si la forge ne date pas la modification ou renvoie la même seconde.
function survey(provider, rule = selection()) {
  const gl = provider === 'gitlab'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const identity = { id: 23, [gl ? 'path_with_namespace' : 'full_name']: repo }
  let previous = {}
  return async (settings, { status = 200, headers = {} } = {}) => {
    const calls = []
    const result = await collectRepositoryEvents({
      provider, repo, expectedProjectId: '23', families: rule.families, comparisonRule: rule,
      state: previous.state, now: Date.parse(instant),
      request: async path => {
        calls.push(path)
        if (path !== root) return { status: 200, data: [] }
        return { status, headers, data: { ...identity, ...settings } }
      },
    })
    assert.equal(result.requests, calls.length)
    assert.equal(calls[0], root)
    const journal = repositoryBatch(previous, result, rule, instant)
    assert.doesNotMatch(JSON.stringify({ result, journal }), privateValues)
    assert.doesNotMatch(repositoryNotice({ provider, repo, repositoryRule: rule }, journal.pending), privateValues)
    previous = clone(journal)
    return { result, journal, calls, root }
  }
}

function silent({ result, journal }) {
  assert.deepEqual(result.events, [])
  assert.deepEqual(journal.decisions, [])
  assert.deepEqual(journal.pending, [])
}

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const fields = { ...common, ...(gl
    ? { merge_method: ['merge', 'ff', /fusion/i] }
    : { has_issues: [true, false, /tickets?/i] }) }
  const values = index => Object.fromEntries(Object.entries(fields).map(([field, pair]) => [field, pair[index]]))
  const check = (name, fn) => test(provider + ' · paramètres · ' + name, fn)

  check('référence silencieuse et une seule lecture du projet par tour', async () => {
    const poll = survey(provider)
    for (const settings of [values(0), values(0), values(1)]) {
      const step = await poll(settings)
      assert.deepEqual(step.calls, [step.root])
      assert.equal(step.result.identityVerified, true)
      if (!settings.archived) silent(step)
      else assert.equal(step.result.events.length, Object.keys(fields).length)
    }
  })

  check('une décision française par champ modifié, sans les valeurs ni un auteur supposé', async () => {
    const poll = survey(provider)
    silent(await poll(values(0)))
    const { result, journal } = await poll({ ...values(1), owner: { login: 'compte-interne' },
      creator_id: 35, web_url: 'https://ailleurs.invalid/demo/app', html_url: 'https://ailleurs.invalid/demo/app' })
    assert.deepEqual(result.events.map(event => event.resourceId).sort(), Object.keys(fields).sort())
    const ids = result.events.map(event => event.id).sort()
    assert.equal(new Set(ids).size, ids.length)
    assert.deepEqual(journal.decisions.map(row => row.id).sort(), ids)
    assert.deepEqual(journal.pending.map(row => row.id).sort(), ids)
    for (const event of result.events) {
      assert.equal(event.family, 'activity')
      assert.equal(event.type, 'settings')
      assert.equal(event.action, 'updated')
      assert.equal(event.source, 'snapshot')
      assert.ok(!event.actor)
      assert.match(event.title, fields[event.resourceId][2])
      assert.doesNotMatch(event.title, /default_branch|has_issues|merge_method|\b(?:true|false|public|private|ff|merge|topics|settings|archived|visibility)\b/i)
      const row = journal.decisions.find(item => item.id === event.id)
      assert.equal(row.title, event.title)
      assert.equal(row.delivery, 'inbox')
      assert.equal(row.matched, true)
    }
    const replay = await poll(values(1))
    assert.deepEqual(replay.result.events, [])
    assert.deepEqual(replay.journal.pending, journal.pending)
  })

  check('les droits, compteurs, dates et permutations de sujets ne déclenchent rien', async () => {
    const poll = survey(provider)
    const noise = n => gl
      ? { star_count: n, forks_count: n, open_issues_count: n, last_activity_at: instant,
        permissions: { project_access: { access_level: n === 1 ? 40 : 10 } } }
      : { stargazers_count: n, forks_count: n, open_issues_count: n, pushed_at: instant,
        permissions: { pull: true, push: n === 1 } }
    silent(await poll({ ...values(0), ...noise(1), updated_at: '2026-01-01T00:00:00Z' }))
    silent(await poll({ ...values(0), ...noise(2), topics: [...common.topics[0]].reverse(), updated_at: instant }))
  })

  check('un champ absent ne vaut pas un effacement et sa première valeur sert de référence', async () => {
    const poll = survey(provider)
    silent(await poll({ archived: false }))
    silent(await poll({ archived: false, description: common.description[0] }))
    silent(await poll({ archived: false }))
    silent(await poll({ archived: false, description: common.description[0] }))
    silent(await poll({ archived: false }))
    const changed = await poll({ archived: false, description: common.description[1] })
    assert.deepEqual(changed.result.events.map(event => event.resourceId), ['description'])
    assert.equal(changed.journal.pending.length, 1)
  })

  check('une description explicitement effacée est une modification', async () => {
    const poll = survey(provider)
    silent(await poll({ description: common.description[0] }))
    const cleared = await poll({ description: null })
    assert.deepEqual(cleared.result.events.map(event => event.resourceId), ['description'])
    assert.equal(cleared.journal.pending.length, 1)
    assert.deepEqual((await poll({ description: null })).result.events, [])
  })

  check('un refus puis un projet remplacé ne consomment pas la modification', async () => {
    const poll = survey(provider)
    silent(await poll({ archived: false }))
    for (const interrupted of [await poll({ archived: true }, { status: 403 }), await poll({ id: 76, archived: true })]) {
      silent(interrupted)
      assert.ok(!interrupted.result.identityVerified)
      assert.notEqual(interrupted.result.coverage.activity.status, 'active')
    }
    const restored = await poll({ archived: true })
    assert.deepEqual(restored.result.events.map(event => event.resourceId), ['archived'])
    assert.equal(restored.journal.pending.length, 1)
    assert.deepEqual((await poll({ archived: true })).journal.pending, restored.journal.pending)
  })

  check('A → B → A → B au même instant conserve trois notifications distinctes', async () => {
    const poll = survey(provider)
    silent(await poll({ description: common.description[0] }))
    const ids = []
    for (const index of [1, 0, 1]) {
      const settings = { description: common.description[index], updated_at: instant }
      const { result, journal } = await poll(settings)
      assert.equal(result.events.length, 1)
      ids.push(result.events[0].id)
      assert.equal(new Set(ids).size, ids.length)
      assert.deepEqual(journal.pending.map(row => row.id), ids)
      const replay = await poll(settings)
      assert.deepEqual(replay.result.events, [])
      assert.deepEqual(replay.journal.pending, journal.pending)
    }
  })

  for (const filters of [{ actors: ['membre'] }, { excludeActors: ['membre'] }, { bots: false }]) {
    check('auteur inconnu avec filtre ' + Object.keys(filters)[0], async () => {
      const poll = survey(provider, selection(filters))
      silent(await poll({ archived: false }))
      const { result, journal } = await poll({ archived: true, owner: { login: 'membre', username: 'membre' } })
      assert.equal(result.events.length, 1)
      assert.ok(!result.events[0].actor)
      assert.deepEqual(journal.pending, [])
      assert.equal(journal.decisions.length, 1)
      assert.equal(journal.decisions[0].matched, false)
      assert.match(journal.decisions[0].reason, /auteur/i)
    })
  }

  check('une règle réservée aux membres ignore les modifications des paramètres', async () => {
    const poll = survey(provider, selection({ types: ['member'] }))
    silent(await poll(values(0)))
    const { journal } = await poll(values(1))
    assert.deepEqual(journal.pending, [])
    assert.ok(journal.decisions.every(row => !row.matched))
  })

  check('le dernier GET autorisé initialise la référence même si le quota est épuisé', async () => {
    const poll = survey(provider)
    const first = await poll({ archived: false }, { headers: { 'x-ratelimit-remaining': '0', 'retry-after': '90' } })
    silent(first)
    assert.equal(first.result.retryAfterSec, 90)
    assert.deepEqual(first.calls, [first.root])
    const next = await poll({ archived: true })
    assert.deepEqual(next.result.events.map(event => event.resourceId), ['archived'])
    assert.equal(next.journal.pending.length, 1)
  })

  check('un premier refus pour quota ne fournit pas de référence', async () => {
    const poll = survey(provider)
    const limited = await poll({ archived: false }, { status: 429, headers: { 'retry-after': '90' } })
    silent(limited)
    assert.equal(limited.result.retryAfterSec, 90)
    assert.ok(!limited.result.identityVerified)
    silent(await poll({ archived: true }))
    assert.equal((await poll({ archived: false })).journal.pending.length, 1)
  })
}
