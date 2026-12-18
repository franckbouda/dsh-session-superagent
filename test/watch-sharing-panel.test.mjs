import test from 'node:test'
import assert from 'node:assert/strict'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

const label = node => walk(node).map(n => n.text || '').join('')
const sharing = { ownerProfile: 'web', readerProfile: 'desktop' }
const guest = { ownerProfile: 'desktop', readOnly: true, host: 'gitlab.exemple.fr', repo: 'equipe/application',
  provider: 'gitlab', status: 'partial', kind: 'repository', lastPoll: '2026-12-17T22:00:00Z' }
const owned = watcher('equipe/demo', { id: 'equipe/demo#local', createdAt: '2026-12-17T18:00:00Z',
  sessionId: 'local', kind: 'issue', provider: 'github' })

function panel({ global, error, watchers = [], shared = [], profiles = sharing, response = {} } = {}) {
  const calls = []
  const snap = { body: { locale: 'fr', sharing: profiles, shared, watchers, credentials: {}, defaults: {} }, error, loading: false }
  const client = loadClient({ persistentRefs: true, fetch: async (url, opts) => {
    assert.match(url, /\/watch$/)
    const req = JSON.parse(opts.body)
    calls.push(req)
    const payload = { ok: true, ...sharing, applied: req.action === 'share-apply',
      operation: 'grant', ...(req.action === 'share-preview' ? { confirmation: 'f'.repeat(64) } : {}), ...response }
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
  } })
  const slot = client.registrations.find(r => r.opts.name === (global ? 'main' : 'sidebar.right.pane.tab'))
  const queue = deskQueue(snap)
  // Objectif de session fermé, puis sélection, saisie, aperçu, résultat et attente du partage.
  if (!global && !error && profiles === sharing) queue.push(false, '', '', null, null, false)
  const render = () => walk(client.render(slot, queue, { sessionId: 'local' }))
  const find = id => render().find(node => node.props?.id === 'sa-share-' + id)
  const button = name => render().find(node => node.type === 'button' && label(node) === name)
  const act = async fn => {
    client.resetStateCalls()
    await fn()
    for (const { index, next } of client.stateCalls()) if (index < queue.length) queue[index] = next
  }
  const edit = (name, value) => act(() => find(name).props.onChange({ target: { value } }))
  const preview = async () => {
    await edit('watch', owned.id + '|' + owned.createdAt)
    await edit('viewer', 'lecteur-1')
    await act(() => button('Vérifier le partage').props.onClick())
  }
  return { render, find, button, calls, snap, act, edit, preview }
}

test('La session lectrice consulte la santé sans afficher les commandes du propriétaire', () => {
  const ui = panel({ shared: [{ ...guest, note: 'détail confidentiel' }] })
  const nodes = ui.render()
  const text = nodes.map(n => n.text).join('')
  assert.match(text, /Suivis en lecture seule.*gitlab\.exemple\.fr\/equipe\/application.*Collecte partielle/)
  assert.doesNotMatch(text, /détail confidentiel|Ajouter mon premier suivi/)
  assert.ok(!nodes.some(n => ['dt-open', 'dt-ticket-actions'].includes(n.props?.className)))
  assert.equal(ui.find('watch'), undefined)
  assert.ok(ui.find('session'))
  assert.deepEqual(ui.calls, [])
})

test('Un échec de lecture ou un profil inconnu masque les données du partage, y compris les résultats en cache', () => {
  for (const options of [{ global: true }, { error: 'Lecture impossible' }, { profiles: null },
    { profiles: { ownerProfile: 'web', readerProfile: 'web' } }]) {
    const ui = panel({ ...options, watchers: [owned], shared: [guest] })
    assert.equal(ui.find('viewer'), undefined)
    assert.doesNotMatch(ui.render().map(n => n.text).join(''), /Partage entre profils|gitlab\.exemple\.fr/)
  }
  const ui = panel({ shared: [{ ...guest, ownerProfile: 'web' }, { ...guest, readOnly: false }] })
  assert.doesNotMatch(ui.render().map(n => n.text).join(''), /gitlab\.exemple\.fr/)
})

test('Un suivi routé, une génération absente et un suivi Gitee ne figurent pas dans le choix', async () => {
  const ui = panel({ watchers: [owned, { ...owned, id: 'ancien', createdAt: null },
    { ...owned, id: 'autre', sessionId: 'autre', ownerSessionId: 'local' }, { ...owned, id: 'gitee', provider: 'gitee' }] })
  const values = walk(ui.find('watch')).filter(n => n.type === 'option').map(n => n.props.value)
  assert.deepEqual(values, ['', owned.id + '|' + owned.createdAt])
  await ui.edit('watch', values[1])
  for (const viewer of ['  ', 'worker-exemple', 'id/étranger', '..']) {
    await ui.edit('viewer', viewer)
    assert.ok(ui.button('Vérifier le partage').props.disabled)
  }
  assert.equal(ui.calls.length, 0)
})

for (const [operation, command] of [['grant', 'Autoriser la lecture'], ['revoke', 'Retirer l’accès']]) {
  test('Partage entre profils · ' + command + ' requiert une confirmation liée à la session et à la génération', async () => {
    const ui = panel({ watchers: [owned], response: { operation } })
    await ui.preview()
    const base = { sessionId: 'local', id: owned.id, createdAt: owned.createdAt, viewer: 'lecteur-1' }
    assert.deepEqual(ui.calls, [{ action: 'share-preview', ...base }])
    const text = ui.render().map(n => n.text).join('')
    assert.match(text, /github\.com\/equipe\/demo/)
    assert.match(text, /lecteur-1/)
    await ui.act(() => ui.button(command).props.onClick())
    assert.deepEqual(ui.calls[1], { action: 'share-apply', ...base, operation, confirm: true, confirmation: 'f'.repeat(64) })
    assert.equal(ui.button(command), undefined)
    assert.ok(ui.render().some(n => n.props?.role === 'status' && label(n).includes('lecteur-1')))
  })
}

test('Annuler, modifier la session ou remplacer la veille invalide le dialogue sans écriture', async () => {
  for (const cancel of ['close', 'edit', 'replace']) {
    const ui = panel({ watchers: [owned] })
    await ui.preview()
    assert.ok(ui.button('Autoriser la lecture'))
    if (cancel === 'close') await ui.act(() => ui.button('Annuler').props.onClick())
    if (cancel === 'edit') await ui.edit('viewer', 'lecteur-2')
    if (cancel === 'replace') ui.snap.body.watchers = [{ ...owned, createdAt: '2026-12-18T18:00:00Z' }]
    assert.equal(ui.button('Autoriser la lecture'), undefined)
    assert.equal(ui.calls.length, 1)
  }
})

test('Une réponse de vérification incohérente ne propose jamais une écriture', async () => {
  for (const response of [{ applied: true }, { confirmation: null }, { operation: 'delete' }, { readerProfile: 'web' }]) {
    const ui = panel({ watchers: [owned], response })
    await ui.preview()
    assert.equal(ui.button('Autoriser la lecture'), undefined)
    assert.ok(ui.render().some(n => n.props?.role === 'alert'))
    assert.equal(ui.calls.length, 1)
  }
})
