import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deskForm, deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'
import { repositoryRule, decideRepositoryEvent } from '../lib/repository-rules.js'

const label = node => walk(node).map(n => n.text || '').join('')

function panel({ draft, entry } = {}) {
  const posts = []
  const snap = { loading: false, error: null, body: {
    locale: 'fr', credentials: {}, defaults: {}, watchers: entry ? [entry] : [],
  } }
  const client = loadClient({
    navigator: { language: 'fr-FR' }, persistentRefs: true,
    fetch: async (url, options) => {
      let payload = snap.body
      if (options?.method === 'POST') {
        assert.match(String(url), /\/watch$/)
        const body = JSON.parse(options.body)
        posts.push(body)
        payload = body.action === 'simulate'
          ? { ok: true, decision: decideRepositoryEvent(repositoryRule(body.repositoryRule), body.event) }
          : { ok: true }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
    },
  })
  const desk = client.registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const queue = deskQueue(snap, entry?.id, entry ? {
    watchKind: 'repository', repositoryRule: entry.repositoryRule, intervalSec: String(entry.intervalSec),
  } : {}, entry ? 'overview' : 'trigger')
  if (!entry) queue[3] = { ...deskForm, repo: 'organisation/demo', ...draft }
  const render = () => walk(client.render(desk, queue))
  const item = name => {
    const node = render().find(n => n.props?.id?.endsWith('-' + name))
    assert.ok(node, 'Champ absent · ' + name)
    return node
  }
  const button = name => {
    const node = render().find(n => n.type === 'button' && label(n) === name)
    assert.ok(node, 'Bouton absent · ' + name)
    return node
  }
  const update = action => {
    client.resetStateCalls()
    action()
    const call = client.stateCalls().find(n => n.index === (entry ? 9 : 3))
    assert.ok(call, 'Le brouillon doit enregistrer le changement')
    queue[call.index] = call.next
  }
  const change = (key, value) => update(() => item(key).props.onChange({ target: { value } }))
  const click = name => update(() => button(name).props.onClick())
  const save = () => render().find(n => n.type === 'form' && n.props['data-mode'] === (entry ? 'edit' : 'create')).props.onSubmit()
  const interact = async action => {
    client.resetStateCalls()
    await action()
    for (const { index, next } of client.stateCalls()) queue[index] = next
  }
  return { render, item, button, click, change, update, save, posts, client, interact }
}

test('Surveillance complète du dépôt · le modèle par défaut journalise et ignore les réglages classiques masqués', async () => {
  const ui = panel({ draft: { labels: 'ancien', isolated: true, goal: 'ancienne consigne', activeHours: '08:00-17:00' } })
  ui.click('Activité du dépôt')
  const nodes = ui.render()
  assert.deepEqual(nodes.filter(n => n.type === 'h2').map(label).filter(t => /^\d\./.test(t)), [
    '1. Choisir les événements', '2. Affiner la sélection', '3. Choisir la réaction et la fréquence', '4. Tester la règle',
  ])
  for (const id of ['labels', 'goal', 'isolated', 'audit']) assert.ok(!nodes.some(n => n.props?.id === 'watcher-new-' + id))
  assert.equal(ui.item('delivery').props.value, 'observe')
  await ui.save()
  assert.equal(ui.posts.length, 1)
  const { repositoryRule: rule, ...body } = ui.posts[0]
  assert.deepEqual(body, { repo: 'organisation/demo', sessionId: 's1', watchKind: 'repository', createOnly: true, intervalSec: 60, activeHours: '08:00-17:00' })
  assert.deepEqual(repositoryRule(rule), repositoryRule({ preset: 'all' }))
})

test('Surveillance CI · la simulation ne transmet ni identifiant ni session et applique le même filtre que la création', async () => {
  const ui = panel({ draft: { repo: 'gitlab:groupe/sous-groupe/projet', watchKind: 'repository' } })
  ui.change('preset', 'ci-incidents')
  ui.change('delivery', 'notify')
  assert.equal(ui.item('rule-branches').props.value, 'main')
  await ui.button('Simuler cet événement').props.onClick()
  assert.equal(ui.posts.length, 1)
  assert.deepEqual(Object.keys(ui.posts[0]).sort(), ['action', 'event', 'repositoryRule'])
  assert.equal(ui.posts[0].action, 'simulate')
  assert.equal(ui.client.stateCalls().find(n => n.next?.decision)?.next.decision.delivery, 'notify')
  await ui.save()
  assert.deepEqual(ui.posts[0].repositoryRule, ui.posts[1].repositoryRule)
  assert.equal(ui.posts[1].repo, 'gitlab:groupe/sous-groupe/projet')
  assert.deepEqual(repositoryRule(ui.posts[1].repositoryRule), repositoryRule({ preset: 'ci-incidents', delivery: 'notify' }))
})

test('Modèle personnalisé · une règle vide ne déclenche ni création ni simulation', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  ui.change('preset', 'ci-incidents')
  ui.change('preset', 'custom')
  ui.update(() => ui.item('family-ci').props.onClick())
  assert.equal(ui.button('Simuler cet événement').props.disabled, true)
  assert.equal(await ui.save(), false)
  assert.deepEqual(ui.posts, [])
  ui.update(() => ui.item('family-comments').props.onClick())
  ui.change('rule-branches', ' stable/* , main, ')
  await ui.save()
  assert.deepEqual(ui.posts[0].repositoryRule.families, ['comments'])
  assert.deepEqual(ui.posts[0].repositoryRule.branches, ['stable/*', 'main'])
})

test('Simulation · décrire la condition, le motif de rejet et l’effet sans conserver un résultat obsolète', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  const result = () => ui.render().filter(n => n.type === 'p' && n.props.role === 'status').map(label).join('')
  const simulate = () => ui.interact(() => ui.button('Simuler cet événement').props.onClick())
  const event = (name, value) => ui.interact(() => ui.item('event-' + name).props.onChange({ target: { value } }))
  ui.change('preset', 'ci-incidents')
  await event('family', 'ci')
  await simulate()
  assert.match(result(), /Pipeline · échec sur la branche « main ».*consigné.*sans réveiller/)
  assert.doesNotMatch(result(), /retenu/)
  ui.change('delivery', 'notify')
  assert.equal(result(), '')
  await event('action', 'recovered')
  await simulate()
  assert.equal(ui.posts.at(-1).event.status, 'success')
  assert.match(result(), /retour au vert.*session serait prévenue/)
  await event('branch', 'stable')
  await simulate()
  assert.match(result(), /« stable ».*Branche hors de la sélection.*ne serait pas prévenue/)
  await event('family', 'comments')
  await simulate()
  assert.equal(ui.posts.at(-1).event.type, 'comment')
  assert.match(result(), /Commentaires · création.*Famille non sélectionnée/)
  assert.ok(ui.posts.every(p => p.action === 'simulate' && !p.sessionId))
})

test('Édition GitLab · préserver la cible, la date de création, les exclusions et les étiquettes contenant une virgule', async () => {
  const repo = 'groupe/projet'
  const rule = repositoryRule({ preset: 'custom', families: ['reviews'], labels: ['à voir, urgent'], excludeActors: ['robot'] })
  const entry = watcher(repo, {
    id: 'repo:gitlab:' + repo + '#s1', sessionId: 's1', provider: 'gitlab', kind: 'repository',
    createdAt: '2026-01-02T00:00:00Z', repositoryRule: rule, enabled: false,
  })
  const ui = panel({ entry })
  assert.ok(!ui.render().some(n => n.props?.id?.endsWith('-watchKind')))
  ui.change('delivery', 'notify')
  await ui.save()
  assert.deepEqual(ui.posts, [{
    id: entry.id, createdAt: entry.createdAt, watchKind: 'repository', sessionId: 's1',
    repo: 'gitlab:' + repo, repositoryRule: { ...rule, delivery: 'notify' },
  }])
})

test('La duplication ouvre une création sans dépôt, session ni écriture. La reprise discrète vise une seule génération', async () => {
  const entry = watcher('groupe/projet', { id: 'repo:groupe/projet#s1', kind: 'repository',
    sessionId: 's1', repositoryRule: repositoryRule({ preset: 'ci-incidents', delivery: 'notify' }),
    enabled: false, createdAt: '2026-01-02T00:00:00Z' })
  const ui = panel({ entry })
  await ui.interact(() => ui.button('Dupliquer la règle').props.onClick())
  const copy = ui.client.stateCalls().find(c => c.index === 3)?.next
  assert.equal(copy.repo, '')
  assert.ok(!copy.createSessionId && !copy.id)
  assert.deepEqual(JSON.parse(JSON.stringify(copy.repositoryRule)), entry.repositoryRule)
  assert.equal(ui.posts.length, 0)
  const second = panel({ entry })
  await second.interact(() => second.button('Reprise discrète').props.onClick())
  assert.deepEqual(second.posts, [{ action: 'resume', id: entry.id, createdAt: entry.createdAt, catchUp: 'journal', sessionId: 's1' }])
})

test('Le résumé quotidien conserve son heure et son fuseau lors de la simulation et de la sauvegarde', async () => {
  const ui = panel({ draft: { repo: 'organisation/demo', watchKind: 'repository' } })
  ui.change('preset', 'conversations')
  ui.change('delivery', 'digest')
  ui.change('digest-at', '17:45')
  ui.change('zone', 'Europe/Paris')
  await ui.interact(() => ui.item('event-family').props.onChange({ target: { value: 'issues' } }))
  await ui.button('Simuler cet événement').props.onClick()
  assert.equal(ui.client.stateCalls().find(n => n.next?.decision)?.next.decision.delivery, 'digest')
  await ui.save()
  const rule = repositoryRule(ui.posts[0].repositoryRule)
  assert.deepEqual(rule.families, ['issues', 'comments'])
  assert.deepEqual(rule, repositoryRule(ui.posts[1].repositoryRule))
  assert.equal(rule.digestAt, '17:45')
  assert.equal(rule.timeZone, 'Europe/Paris')
})
