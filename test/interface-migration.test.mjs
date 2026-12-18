import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, watcher, deskQueue, walk } from './fixtures/panel-harness.mjs'

const reason = 'Migration suspendue. Vérifier la forge, le profil et la session avant toute reprise.'
const pending = (kind = 'issue') => watcher('demo/app', {
  kind, enabled: false, migrationPending: true, lastError: reason, id: 'suivi-' + kind, sessionId: 's1',
  ...(kind === 'repository' ? { repositoryRule: { delivery: 'inbox', families: ['ci'] } } : {}),
})
const text = nodes => nodes.map(n => n.text || '').join(' ')
const buttons = nodes => nodes.filter(n => n.type === 'button')
const label = node => node.props['aria-label'] || (node.props.children || []).filter(c => typeof c === 'string').join('')
const view = (watchers, scope = 'global', primitives) => {
  const posts = []
  const { registrations, render } = loadClient({ primitives, fetch: async (url, options = {}) => {
    if (options.method === 'POST') posts.push(JSON.parse(options.body))
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true }) }
  } })
  const component = registrations.find(r => scope === 'dock' ? r.opts.id === 'session-superagent-orbit'
    : scope === 'session' ? r.opts.name === 'sidebar.right.pane.tab'
      : r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const queue = scope === 'dock' ? [watchers, null, true, { x: 720, y: 860 }]
    : deskQueue({ loading: false, body: { sessionTitle: 'Session', credentials: {}, watchers } })
  const nodes = walk(render(component, queue, { sessionId: 's1', scope }))
  return { nodes, posts }
}

for (const scope of ['global', 'session', 'dock']) {
  for (const kind of ['issue', 'pr', 'repository']) {
    test('Migration · expliquer une suspension sans proposer la reprise · ' + scope + ' · ' + kind, async () => {
      const { nodes, posts } = view([pending(kind)], scope)
      assert.match(text(nodes), /Migration à vérifier/)
      assert.match(text(nodes), /Desktop et Web/)
      assert.doesNotMatch(text(nodes), /Cliquez sur « Reprendre|Reprenez ce suivi|Reprenez un suivi|Reprise discrète|échec de la vérification|Migration suspendue\./)
      const actions = buttons(nodes)
      assert.equal(actions.some(b => /^(Reprendre|Tout reprendre|Reprise discrète)/.test(label(b))), false)
      const check = actions.find(b => label(b) === 'Vérifier maintenant')
      assert.equal(check?.props.disabled, true)
      assert.match(check.props['aria-description'], /Migration à vérifier/)
      assert.equal(await check.props.onClick(), false)
      assert.ok(actions.some(b => label(b) === 'Supprimer'))
      assert.deepEqual(posts, [])
    })
  }
}
test('Migration · reprendre uniquement les pauses ordinaires affichées', async () => {
  for (const size of [1, 2]) {
    const list = Array.from({ length: size }, (_, i) =>
      watcher('demo/libre' + i, { id: 'libre' + i, enabled: false }))
    const { nodes, posts } = view([pending('pr'), ...list, pending('repository')])
    const name = size === 1 ? 'Reprendre 1 suivi' : 'Reprendre 2 suivis'
    const bulk = buttons(nodes).find(b => label(b) === name)
    assert.ok(bulk)
    assert.match(bulk.props.title, /migration/i)
    await bulk.props.onClick({ currentTarget: bulk })
    assert.deepEqual(posts.map(p => p.id), list.map(w => w.id))
    assert.ok(posts.every(p => p.action === 'resume'))
  }
})
test('Migration · le texte seul ne décide pas du blocage et une pause ordinaire reste accessible', () => {
  for (const migrationPending of [false, undefined, 'true']) {
    const w = { ...pending('repository'), migrationPending }
    const { nodes } = view([w])
    const labels = buttons(nodes).map(label)
    for (const name of ['Reprendre', 'Reprise discrète', 'Tout reprendre']) assert.ok(labels.includes(name), name)
    assert.doesNotMatch(text(nodes), /Migration à vérifier/)
  }
})

test('Le tableau des actions sépare les conflits de migration des échecs de lecture', () => {
  const { nodes } = view([pending(), pending('pr')])
  const entries = nodes.filter(n => n.props?.className === 'dt-hub3-row').map(n => text(walk(n)))
  assert.ok(entries.some(t => /Migrations à vérifier\s+2/.test(t)))
  assert.doesNotMatch(text(nodes), /Échec de l’interrogation|suivis en erreur/)
  assert.match(text(nodes), /Comment terminer la migration/)
  assert.match(text(nodes), /scripts\/migrer-etat\.mjs/)
  assert.match(text(nodes), /docs\/migration-etat\.fr\.md/)
})

test('Un échec de lecture reste distinct en présence d’une migration', () => {
  const { nodes } = view([pending(), watcher('demo/autre', { id: 'autre', lastError: 'Erreur réseau' })])
  const entries = nodes.filter(n => n.props?.className === 'dt-hub3-row').map(n => text(walk(n)))
  assert.ok(entries.some(t => /Migration à vérifier\s+1/.test(t)))
  assert.ok(entries.some(t => /Échec de l’interrogation\s+1/.test(t)))
})

test('Les lignes de la reprise groupée sont identifiables avant de cliquer', () => {
  const ordinary = watcher('demo/libre', { id: 'libre', enabled: false })
  const { nodes } = view([ordinary, pending(), watcher('demo/actif', { id: 'actif' })])
  const rows = nodes.filter(n => n.type === 'li' && n.props.className?.includes('dt-ticket'))
  const targets = rows.map(n => text(walk(n))).filter(t => t.includes('Inclus dans la reprise groupée'))
  assert.equal(targets.length, 1)
  assert.match(targets[0], /demo\/libre/)
  for (const scope of ['dock', 'session']) {
    assert.doesNotMatch(text(view([ordinary, pending()], scope).nodes), /Inclus dans la reprise groupée/)
  }
})

test('Les commandes de reprise et de pause utilisent les icônes de DSH quand elles sont fournies', () => {
  const calls = []
  const icon = name => props => { calls.push([name, props['aria-hidden']]); return null }
  view([pending(), watcher('demo/libre', { enabled: false }), watcher('demo/actif')], 'global', {
    IconPlayOutlineMedium: icon('reprise'), IconPauseOutlineMedium: icon('pause'),
  })
  assert.deepEqual(calls.sort(), [['pause', 'true'], ['reprise', 'true']])
})
