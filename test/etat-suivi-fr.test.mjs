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
  assert.match(selected, /Retirer le filtre/)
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
  assert.match(filtered, /Aucun suivi ne correspond à « Limite de requêtes atteinte »/)
  assert.match(filtered, /Retirer le filtre/)
  assert.doesNotMatch(filtered, /autre signal|Ajouter le premier suivi/)
  assert.match(panel([entry]), /autre signal/)
})

// Reproduit la perte du focus après le démontage d’une commande de filtre.
function filterView(filter, watchers, tab = 'judge') {
  const ui = loadClient()
  const page = ui.registrations.find(p => p.opts.name === 'main')
  const queue = deskQueue({ loading: false, error: null, body: { watchers, defaults: {}, locale: 'fr' } }, null, {}, tab)
  queue[15] = filter
  const nodes = walk(ui.render(page, queue))
  return { ui, nodes, button: name => nodes.find(n => n.type === 'button' && n.props.children.includes(name)) }
}

for (const filter of ['defer:unchanged', 'exclu']) {
  test(filter + ' · retour au filtre de la même rangée sans voler le focus', () => {
    const { ui, button } = filterView(filter, [
      watcher('a/b', { deferReason: 'unchanged', filterCounts: { exclu: 1 } }),
    ])
    const clear = button('Retirer le filtre')
    let focused = 0
    clear.parentElement = { querySelector: selector => {
      assert.equal(selector, '[aria-pressed="true"]')
      return { focus() { focused++ } }
    } }
    ui.document.activeElement = clear
    clear.props.onClick({ currentTarget: clear })
    assert.equal(focused, 1)
    assert.ok(ui.stateCalls().some(c => c.index === 15 && c.next === null))
    ui.document.activeElement = {}
    clear.props.onClick({ currentTarget: clear })
    assert.equal(focused, 1)
  })
}

test('Sans filtre disponible, le titre du journal prend le relais au clavier', () => {
  for (const filter of ['defer:unchanged', 'exclu']) {
    const { ui, nodes, button } = filterView(filter, [watcher('a/b')])
    const clear = button('Retirer le filtre')
    assert.ok(clear)
    const title = nodes.find(n => n.type === 'h2' && walk(n).some(t => t.text?.startsWith('Journal des décisions')))
    assert.equal(title.props.tabIndex, -1)
    let focused = 0
    title.props.ref({ focus() { focused++ } })
    clear.parentElement = { querySelector: () => null }
    ui.document.activeElement = clear
    clear.props.onClick({ currentTarget: clear })
    assert.equal(focused, 1)
    assert.ok(ui.stateCalls().some(c => c.index === 15 && c.next === null))
  }
})

test('Actions groupées · annoncer uniquement le nombre de suivis réellement concernés', async () => {
  for (const [action, message] of [
    ['Tout suspendre', 'Un suivi a été suspendu.'],
    ['Tout reprendre', 'Un suivi a repris.'],
    ['Reprendre 1 suivi', 'Un suivi a repris. Les suivis en attente de migration restent suspendus.'],
    ['Tout suspendre', '2 suivis ont été suspendus.'],
    ['Tout reprendre', '2 suivis ont repris.'],
  ]) {
    const list = [watcher('a/b', { enabled: true }), watcher('a/c', { enabled: false })]
    if (action.startsWith('Reprendre')) list.push(watcher('a/d', { enabled: false, migrationPending: true }))
    if (message.startsWith('2')) list.push(watcher('a/e', { enabled: action === 'Tout suspendre' }))
    const { ui, button } = filterView(null, list, 'overview')
    await button(action).props.onClick()
    const notice = ui.stateCalls().find(c => c.next?.tone)
    assert.equal(notice?.next.text, message)
  }
})

test('Dans la liste, la suppression d’un filtre replace le focus sur le titre des suivis', () => {
  const { ui, nodes } = filterView('defer:unchanged', [watcher('a/b')], 'overview')
  const title = nodes.find(n => n.props?.id === 'sa-followup-list')
  let focused = 0
  title.props.ref({ focus() { focused++ } })
  const commands = nodes.filter(n => n.type === 'button' && n.props.children.some(t =>
    typeof t === 'string' && (t.endsWith(' ✕') || t === 'Effacer tous les filtres')))
  assert.equal(commands.length, 2)
  for (const command of commands) {
    ui.document.activeElement = command
    command.props.onClick({ currentTarget: command })
  }
  assert.equal(focused, 2)
})

test('Une liste filtrée annonce les cibles de chaque action avant le clic', () => {
  const sources = [
    watcher('a/b', { id: 'b', enabled: true, deferReason: 'unchanged' }),
    watcher('a/c', { id: 'c', enabled: false, deferReason: 'unchanged' }),
    watcher('a/d', { id: 'd', enabled: true, deferReason: 'unchanged' }),
    watcher('a/e', { id: 'e', enabled: true, deferReason: 'ratelimit' }),
    watcher('a/f', { id: 'f', enabled: false, migrationPending: true, deferReason: 'unchanged' }),
  ]
  const { button } = filterView('defer:unchanged', sources, 'overview')
  for (const label of ['Suspendre 2 suivis', 'Reprendre 1 suivi']) {
    assert.equal(button(label)?.props['aria-label'], label)
  }
  assert.equal(button('Tout suspendre'), undefined)
  const only = filterView('defer:ratelimit', sources, 'overview')
  assert.equal(only.button('Suspendre 1 suivi')?.props['aria-label'], 'Suspendre 1 suivi')
  assert.equal(only.button('Tout reprendre'), undefined)
})

for (const mode of ['déplacé', 'visible', 'autre cible', 'démonté']) {
  test('Après retrait du filtre, défilement conditionnel du titre · ' + mode, () => {
    const { ui, nodes } = filterView('defer:unchanged', [watcher('a/b')], 'overview')
    const title = nodes.find(n => n.props?.id === 'sa-followup-list')
    const clear = nodes.find(n => n.type === 'button' && n.props.children.some(t => typeof t === 'string' && t.endsWith(' ✕')))
    const frames = []
    const moves = []
    let top = 320
    ui.document.defaultView = { innerHeight: 560, requestAnimationFrame: fn => frames.push(fn) }
    const node = {
      ownerDocument: ui.document, isConnected: true,
      focus() { ui.document.activeElement = node },
      getBoundingClientRect: () => ({ top, bottom: top + 32 }),
      scrollIntoView: options => moves.push([options.block, options.inline]),
    }
    title.props.ref(node)
    ui.document.activeElement = clear
    clear.props.onClick({ currentTarget: clear })
    assert.equal(ui.document.activeElement, node)
    assert.equal(moves.length, 0)
    // Quand le filtre disparaît, le tableau des actions revient au-dessus du titre.
    if (mode !== 'visible') top = 762
    if (mode === 'autre cible') ui.document.activeElement = {}
    if (mode === 'démonté') node.isConnected = false
    for (const frame of frames) frame()
    assert.deepEqual(moves, mode === 'déplacé' ? [['nearest', 'nearest']] : [])
    if (mode === 'autre cible') assert.notEqual(ui.document.activeElement, node)
  })
}
