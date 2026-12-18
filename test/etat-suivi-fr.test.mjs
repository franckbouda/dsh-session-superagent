import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-fr-')
const { apply, __test } = await import('../lib/index.js')

function setup(locale) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-fr-')
  const tools = new Map()
  const ctx = {
    tools: { register: tool => tools.set(tool.name, tool) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => null },
    get: () => null, on() {}, effect: fn => fn(), inject() {},
  }
  apply(ctx, { locale })
  async function start(name) {
    const created = JSON.parse(await tools.get(name).execute({ repo: 'gitlab:acme/demo', format: 'json' }))
    assert.ok(created.ok)
    return __test.readState().watchers[created.id]
  }
  async function status(entry, name) {
    __test.writeState({ watchers: { [entry.id]: entry } })
    const tool = tools.get(name)
    return { text: await tool.execute({}), row: JSON.parse(await tool.execute({ format: 'json' })).watchers[0] }
  }
  return { ctx, start, status }
}

function panel(watchers, tab = 'judge', filter) {
  const ui = loadClient()
  const page = ui.registrations.find(p => p.opts.name === 'main')
  const body = { watchers, defaults: {}, locale: 'fr' }
  const queue = deskQueue({ loading: false, error: null, body }, null, {}, tab)
  if (filter) queue[15] = 'defer:' + filter
  return walk(ui.render(page, queue)).filter(n => n.type === '#text').map(n => n.text).join(' | ')
}

for (const locale of ['fr', 'fr-FR', 'fr-CA']) {
  test(locale + ' · distinguer un relevé vide, une limite GitLab et une pause volontaire', async () => {
    const { ctx, start, status } = setup(locale)
    const w = await start('watch_start')
    const poll = code => __test.pollOnce(ctx, w, 60000, { locale }, {
      fetchImpl: async () => ({ ok: code === 200, status: code, headers: {}, text: async () => code === 200 ? '[]' : '{}' }),
    })
    await poll(200)
    const empty = await status(w, 'watch_status')
    assert.equal(empty.row.enabled, true)
    assert.equal(empty.row.deferReason, 'unchanged')
    assert.match(empty.text, /Aucun changement/)
    assert.doesNotMatch(empty.text, /pause|unchanged/i)
    assert.doesNotMatch(panel([w]), /suspension|unchanged/i)
    await poll(429)
    const quota = await status(w, 'watch_status')
    assert.equal(quota.row.deferReason, 'ratelimit')
    assert.doesNotMatch(quota.text, /ratelimit|en pause/i)
    assert.match(quota.text, /Limite de requêtes|Quota GitLab/)
    assert.match(panel([w]), /Limite de requêtes GitLab atteinte × 1/)
    assert.match(panel([w], 'overview', 'ratelimit'), /Limite de requêtes GitLab atteinte/)
    const off = await status({ ...w, enabled: false }, 'watch_status')
    assert.match(off.text, /en pause/i)
    assert.doesNotMatch(off.text, /ratelimit|Limite de requêtes/)
  })

  test(locale + ' · les approbations indisponibles ne prouvent pas la livraison de commentaires', async () => {
    const { ctx, start, status } = setup(locale)
    const pr = await start('watch_pr_start')
    let wakes = 0
    const deps = {
      selfLogin: 'moi',
      listGitlabMrPs: async () => ({ ok: true, prs: [
        { number: 7, headOid: 'aaa1111', headAuthor: 'moi', headRepo: 'autre/demo', baseRepo: 'acme/demo' },
      ], truncated: false }),
      fetchGitlabMrComments: async () => ({ ok: true, comments: [] }),
      fetchGitlabMrApprovals: async () => ({ ok: false, status: 401 }),
      wake: () => { wakes++; return { ok: true } },
    }
    await __test.pollPrOnce(ctx, pr, 300000, { locale }, deps)
    const failure = await status(pr, 'watch_pr_status')
    assert.equal(wakes, 0)
    for (const text of [failure.text, failure.row.lastError, panel([pr], 'overview')]) {
      assert.match(text, /approbations.*nº 7.*HTTP 401/)
      assert.doesNotMatch(text, /pr poll|notes livrées|WARN|status 401/)
    }
    await __test.pollPrOnce(ctx, pr, 300000, { locale }, {
      ...deps, fetchGitlabMrApprovals: async () => ({ ok: true, approvals: [] }),
    })
    assert.equal((await status(pr, 'watch_pr_status')).row.lastError, null)
    assert.equal(wakes, 0)
  })
}

test('Le filtre commun à plusieurs forges ne désigne pas un fournisseur unique', () => {
  const make = provider => watcher('demo/' + provider, { provider, deferReason: 'ratelimit' })
  assert.match(panel([make('github')]), /Limite de requêtes GitHub atteinte × 1/)
  assert.match(panel([make('gitee')]), /Limite de requêtes Gitee atteinte × 1/)
  const group = [make('github'), make('gitlab')]
  assert.match(panel(group), /Limite de requêtes atteinte × 2/)
  assert.match(panel(group, 'overview', 'ratelimit'), /Limite de requêtes atteinte/)
})

test('Un ancien diagnostic GitLab est lisible après la reprise du profil', async () => {
  const { start, status } = setup('fr')
  const pr = await start('watch_pr_start')
  pr.lastError = 'pr poll: approbations MR #7 illisibles — curseur conservé, notes livrées : status 503'
  pr.events = [{ kind: 'error', at: new Date().toISOString(), text: pr.lastError }]
  const view = await status(pr, 'watch_pr_status')
  assert.match(view.row.lastError, /approbations.*nº 7.*HTTP 503/)
  const restored = __test.readState().watchers[pr.id]
  assert.equal(restored.events[0].text, view.row.lastError)
  assert.doesNotMatch(view.text, /pr poll|notes livrées/)
})

test('Le dernier résultat filtre les décisions et les événements des suivis, y compris les événements antérieurs', () => {
  const at = new Date().toISOString()
  const item = (name, code, number) => watcher('atelier/' + name, {
    provider: 'gitlab', sessionId: 's1', deferReason: code,
    events: [{ kind: 'wake', at, text: 'signal-' + name }],
    history: [{ ok: true, numbers: [number], at }],
    quality: { itemsWoken: 1, itemsAcked: 1 },
    filterCounts: { ['cause-' + name]: 2 },
  })
  const list = [item('quota', 'ratelimit', 79), item('normal', 'unchanged', 84)]
  const selected = panel(list, 'judge', 'ratelimit')
  assert.match(selected, /signal-quota/)
  assert.match(selected, /#79/)
  assert.match(selected, /Réveils utiles : 1 \/ 1/)
  assert.doesNotMatch(selected, /signal-normal|atelier\/normal|#84|cause-normal/)
  assert.match(selected, /Aucun changement × 1/)
  assert.match(selected, /1 suivi sur 2/)
  assert.match(selected, /Effacer/)
  const reset = panel(list)
  assert.match(reset, /signal-normal/)
  assert.match(reset, /#84/)
  assert.match(reset, /Réveils utiles : 2 \/ 2/)
})

test('Un filtre devenu vide reste effaçable après une actualisation', () => {
  const entry = watcher('atelier/actif', { deferReason: null, events: [
    { kind: 'wake', at: new Date().toISOString(), text: 'autre signal' },
  ] })
  const filtered = panel([entry], 'judge', 'ratelimit')
  assert.match(filtered, /Aucun suivi ne correspond/)
  assert.match(filtered, /Effacer/)
  assert.doesNotMatch(filtered, /autre signal|Ajouter le premier suivi/)
  assert.match(panel([entry]), /autre signal/)
})
