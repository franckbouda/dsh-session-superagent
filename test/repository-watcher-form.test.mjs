import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deskForm, deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'
import { repositoryRule, simulateRepositoryEvent } from '../lib/repository-rules.js'

const label = node => walk(node).map(n => n.text || '').join('')

const anchor = { expectedProjectId: '51', expectedAccountId: '24', expectedTarget: 'identite-opaque' }
function panel({ draft, entry, persisted, others = [], preview, beforePost } = {}) {
  const posts = []
  const checks = []
  const snap = { loading: false, error: null, body: {
    locale: 'fr', credentials: {}, defaults: {}, watchers: entry ? [entry, ...others] : others,
  } }
  const client = loadClient({
    navigator: { language: 'fr-FR' }, persistentRefs: true,
    fetch: async (url, options) => {
      let payload = persisted ? { ...snap.body, watchers: [persisted] } : snap.body
      if (options?.method === 'POST') {
        assert.match(String(url), /\/watch$/)
        const body = JSON.parse(options.body)
        beforePost?.(body)
        if (body.action === 'previewAccess') {
          checks.push(body)
          const gitlab = body.repo.startsWith('gitlab:')
          const value = preview || {
            ...anchor, ok: true, host: gitlab ? 'gitlab.com' : 'github.com', provider: gitlab ? 'gitlab' : 'github',
            repo: body.repo.replace(/^gitlab:/, ''), projectId: '51',
            forgeAccount: { status: 'verified', id: '24', login: 'alice' },
            forgeRights: { read: 'verified', comment: 'possible', label: 'unknown', ci: 'denied' },
            limits: ['Consultation des tâches à confirmer.'],
          }
          return { ok: value.ok, status: value.ok ? 200 : 403, text: async () => JSON.stringify(value) }
        }
        posts.push(body)
        payload = body.action === 'simulate'
          ? { ok: true, decision: simulateRepositoryEvent(repositoryRule(body.repositoryRule), body.event, body.previousFailure) }
          : body.action === 'mark-read' ? { ok: true, read: body.notificationIds.length, unread: 0 }
          : { ok: true, id: persisted?.id }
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
  const submit = () => render().find(n => n.type === 'form' && n.props['data-mode'] === (entry ? 'edit' : 'create')).props.onSubmit()
  const interact = async action => {
    client.resetStateCalls()
    await action()
    for (const { index, next } of client.stateCalls()) queue[index] = next
  }
  const save = async () => {
    if (!entry && render().some(n => n.type === 'button' && label(n) === 'Vérifier avant d’ajouter')) {
      await interact(submit)
    }
    return submit()
  }
  return { render, item, button, click, change, update, save, submit, posts, checks, client, interact }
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
  assert.ok(nodes.some(n => n.type === 'p' && label(n) === 'Réaction choisie · Consigner dans le journal uniquement'))
  await ui.save()
  assert.equal(ui.posts.length, 1)
  const { repositoryRule: rule, ...body } = ui.posts[0]
  assert.deepEqual(body, { ...anchor, repo: 'organisation/demo', sessionId: 's1', watchKind: 'repository', createOnly: true, intervalSec: 60, activeHours: '08:00-17:00' })
  assert.deepEqual(repositoryRule(rule), repositoryRule({ preset: 'all' }))
})

test('Surveillance CI · la simulation ne transmet ni identifiant ni session et applique le même filtre que la création', async () => {
  const ui = panel({ draft: { repo: 'gitlab:groupe/sous-groupe/projet', watchKind: 'repository' } })
  ui.change('preset', 'ci-incidents')
  ui.change('delivery', 'notify')
  assert.ok(ui.render().some(n => n.type === 'p' && label(n) === 'Réaction choisie · Réveiller la session'))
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

// Utiliser les champs et le résultat affiché pour tester aussi l’identification de la forge par le panneau.
async function simulateApproval(ui, type, action) {
  await ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Détails de l’événement').props.onClick())
  for (const [field, value] of [['type', type], ['action', action], ['actor', 'alice']]) {
    await ui.interact(() => ui.item('event-' + field).props.onChange({ target: { value } }))
  }
  await ui.interact(() => ui.button('Simuler cet événement').props.onClick())
  assert.equal(ui.checks.length, 0)
  assert.equal(ui.posts.length, 1)
  const request = ui.posts[0]
  assert.equal(request.action, 'simulate')
  assert.deepEqual([request.event.type, request.event.action, request.event.actor], [type, action, 'alice'])
  for (const field of ['repo', 'host', 'projectId', 'sessionId', 'id']) {
    assert.ok(!(field in request) && !(field in request.event), field)
  }
  return ui.render().filter(n => n.type === 'p' && n.props.role === 'status').map(label).join('')
}

for (const [action, alias] of [['approval', 'approved'], ['unapproval', 'withdrawn']]) {
  test('Simulation GitLab · ' + action + ' correspond à ' + alias + ' sur une demande de fusion', async () => {
    const rule = repositoryRule({ families: ['reviews'], delivery: 'notify', types: ['approvals'], actions: [alias] })
    const ui = panel({ draft: { repo: 'gitlab:groupe/sous-groupe/projet', watchKind: 'repository', repositoryRule: rule } })
    assert.match(await simulateApproval(ui, 'mr', action), /La session serait prévenue/)
  })
}

test('Simulation sur GitLab auto-hébergé · reconnaître aussi le retrait du sondage en édition', async () => {
  const entry = watcher('equipe/demo', {
    id: 'repo:gitlab:forge.example.org/equipe/demo#s1', sessionId: 's1', provider: 'gitlab', host: 'forge.example.org',
    kind: 'repository', createdAt: '2026-03-01T10:00:00Z',
    repositoryRule: repositoryRule({ families: ['reviews'], delivery: 'notify', types: ['mr'], actions: ['unapproval'] }),
  })
  assert.match(await simulateApproval(panel({ entry }), 'approvals', 'withdrawn'), /La session serait prévenue/)
})

test('Première simulation par URL · reconnaître la forge avant sa première sonde', async () => {
  const repositoryRule = { families: ['reviews'], delivery: 'notify', types: ['approvals'], actions: ['approved'] }
  for (const host of ['forge.example.org:8443', 'gitlab.com', 'github.com']) {
    const ui = panel({ draft: { repo: 'https://' + host + '/groupe/projet', watchKind: 'repository', repositoryRule } })
    const answer = await simulateApproval(ui, 'mr', 'approval')
    assert.match(answer, /approbation/)
    assert.match(answer, host === 'github.com' ? /ne serait pas prévenue/ : /La session serait prévenue/)
    assert.equal(JSON.stringify(ui.posts[0]).includes(host), false)
  }
})

test('Simulation GitHub · un exemple de MR ne bénéficie pas des alias de GitLab', async () => {
  const rule = repositoryRule({ families: ['reviews'], delivery: 'notify', types: ['approvals'], actions: ['approved'] })
  const ui = panel({ draft: { repo: 'github:equipe/demo', watchKind: 'repository', repositoryRule: rule } })
  assert.match(await simulateApproval(ui, 'mr', 'approval'), /Type de ressource hors de la sélection.*ne serait pas prévenue/)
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

test('Le choix des tâches adapte la simulation et conserve les critères du modèle de pipeline', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  ui.change('preset', 'ci-incidents')
  assert.equal(ui.item('ci-type').props.value, 'pipeline')
  await ui.interact(() => ui.item('ci-type').props.onChange({ target: { value: 'job' } }))
  assert.equal(ui.item('preset').props.value, 'custom')
  assert.match(label(ui.item('rule-summary')), /Tâches individuelles.*main/)
  assert.doesNotMatch(label(ui.item('event-action')), /Retour au vert/)
  await ui.interact(() => ui.button('Simuler cet événement').props.onClick())
  assert.equal(ui.posts[0].event.type, 'job')
  assert.equal(ui.posts[0].event.action, 'failed')
  assert.equal(ui.client.stateCalls().find(n => n.next?.decision).next.decision.matched, true)
  await ui.save()
  assert.deepEqual(ui.posts[1].repositoryRule.types, ['job'])
  assert.deepEqual(ui.posts[1].repositoryRule.actions, ['failed', 'recovered'])
  assert.deepEqual(ui.posts[1].repositoryRule.branches, ['main'])
})

test('Le rappel du dépôt distingue les instances, les autres suivis et les tickets désactivés', () => {
  const repo = 'equipe/demo'
  const other = (host, sessionId, hasIssues) => watcher(repo, {
    id: 'gitlab:' + host + '/' + repo + '#' + sessionId, provider: 'gitlab', host, sessionId, repoAccess: { hasIssues },
  })
  const others = [other('un.example.org', 's2', false), other('un.example.org', 's3', true), other('deux.example.org', 's4', true)]
  const at = host => panel({ draft: { watchKind: 'repository', repo: 'gitlab:' + host + '/' + repo }, others })
  const ui = at('un.example.org')
  const notice = panel => panel.render().filter(n => n.type === 'p').map(label).join(' ')
  assert.match(label(ui.item('rule-summary')), /un\.example\.org\/equipe\/demo.*2 autres suivis/)
  assert.match(notice(ui), /Les autres suivis de ce dépôt gardent leurs propres règles/)
  assert.match(notice(ui), /tickets sont désactivés/)
  ui.change('preset', 'ci-incidents')
  assert.doesNotMatch(notice(ui), /tickets sont désactivés/)
  const second = at('deux.example.org')
  assert.match(label(second.item('rule-summary')), /deux\.example\.org\/equipe\/demo.*1 autre suivi/)
  assert.doesNotMatch(notice(second), /tickets sont désactivés/)
  const hidden = panel({ draft: { watchKind: 'repository', repo: 'https://secret@un.example.org/equipe/demo' } })
  assert.doesNotMatch(label(hidden.item('rule-summary')), /secret/)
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
  assert.equal(ui.posts.at(-1).previousFailure, true)
  assert.match(result(), /retour au vert.*session serait prévenue/)
  await event('action', 'success')
  await simulate()
  assert.equal(ui.posts.at(-1).previousFailure, undefined)
  assert.match(result(), /réussite.*Aucun échec précédent.*ne serait pas prévenue/)
  await event('action', 'recovered')
  await event('branch', 'stable')
  await simulate()
  assert.match(result(), /« stable ».*Branche hors de la sélection.*ne serait pas prévenue/)
  await event('family', 'comments')
  await simulate()
  assert.equal(ui.posts.at(-1).event.type, 'comment')
  assert.match(result(), /Commentaires · création.*Famille non sélectionnée/)
  assert.ok(ui.posts.every(p => p.action === 'simulate' && !p.sessionId))
  assert.equal(ui.checks.length, 0)
})

test('La première validation montre les droits, la seconde enregistre uniquement la destination vérifiée', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  assert.equal(ui.checks.length, 0)
  await ui.interact(ui.submit)
  assert.deepEqual(ui.posts, [])
  assert.equal(ui.checks.length, 1)
  assert.equal(ui.checks[0].sessionId, 's1')
  assert.equal(ui.checks[0].repo, 'organisation/demo')
  assert.equal(ui.item('access').props['aria-labelledby'], 'watcher-new-access-title')
  assert.equal(label(ui.item('access-title')), 'github.com/organisation/demo')
  assert.match(label(ui.item('access')), /github.com\/organisation\/demo.*alice.*Probablement autorisé.*Non vérifié.*Hors du suivi.*à confirmer/)
  ui.change('repo', 'gitlab:sous/groupe/autre')
  assert.ok(!ui.render().some(n => n.props?.id === 'watcher-new-access'))
  await ui.interact(ui.submit)
  assert.equal(ui.posts.length, 0)
  assert.equal(ui.checks.length, 2)
  assert.match(label(ui.item('access')), /gitlab.com\/sous\/groupe\/autre/)
  assert.equal(ui.item('access').props['aria-labelledby'], 'watcher-new-access-title')
  assert.equal(label(ui.item('access-title')), 'gitlab.com/sous/groupe/autre')
  await ui.submit()
  assert.equal(ui.posts.length, 1)
  for (const [k, v] of Object.entries(anchor)) assert.equal(ui.posts[0][k], v)
  assert.equal(ui.posts[0].repo, 'gitlab:sous/groupe/autre')
})

test('Un échec de vérification ou un compte non identifié ne permettent pas la création', async () => {
  for (const preview of [{ ok: false, error: 'Lecture refusée.' }, { ok: true, provider: 'gitlab', host: 'gitlab.com',
    repo: 'groupe/projet', projectId: '51', forgeRights: { read: 'verified' }, limits: [], forgeAccount: { status: 'unknown' } }]) {
    const ui = panel({ draft: { watchKind: 'repository', repo: 'gitlab:groupe/projet' }, preview })
    await ui.interact(() => ui.button('Vérifier mes accès').props.onClick())
    await ui.interact(ui.submit)
    assert.equal(ui.posts.length, 0)
    assert.equal(ui.checks.length, 2)
    assert.ok(ui.render().some(node => node.props?.role === (preview.ok ? 'status' : 'alert')))
    if (!preview.ok) {
      const alert = ui.render().find(node => node.props?.role === 'alert' && label(node).includes('Lecture refusée'))
      assert.match(label(alert), /groupe\/projet.*Session s1/)
    }
  }
})

test('Les modèles de conversations, revues et versions montrent un cas accepté et une famille exclue', async () => {
  for (const [preset, name] of [['conversations', 'ticket'], ['reviews', 'revue'], ['deliveries', 'version']]) {
    const ui = panel({ draft: { watchKind: 'repository' } })
    ui.change('preset', preset)
    for (const [button, accepted] of [['Exemple de ' + name, true], ['Exemple exclu de pipeline', false]]) {
      await ui.interact(() => ui.button(button).props.onClick())
      await ui.interact(() => ui.button('Simuler cet événement').props.onClick())
      assert.equal(ui.client.stateCalls().find(n => n.next?.decision).next.decision.matched, accepted)
    }
    assert.equal(ui.checks.length, 0)
  }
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
    repo: 'gitlab:' + repo, expectedRepositoryRule: rule, repositoryRule: { ...rule, delivery: 'notify' },
  }])
})

async function editRuleLists() {
  const values = {
    excludeLabels: ['confidentiel, projet', 'attente'],
    labels: ['projet, "priorité"'],
    branches: ['release/lot,1', 'stable'],
  }
  const rule = repositoryRule({ families: ['reviews'], delivery: 'notify', ...values })
  const entry = watcher('equipe/demo', {
    id: 'repo:equipe/demo#s1', sessionId: 's1', provider: 'github', kind: 'repository',
    createdAt: '2026-03-01T10:00:00Z', repositoryRule: rule,
  })
  const ui = panel({ entry })
  await ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Autres filtres').props.onClick())
  return { ui, values, rule }
}

test('Édition des listes · ajouter une valeur garde les virgules et guillemets en simulation et à la sauvegarde', async () => {
  const { ui, values, rule } = await editRuleLists()
  const expected = { ...rule }
  const displayed = {}
  for (const [key, list] of Object.entries(values)) {
    const field = 'rule-' + key
    displayed[key] = ui.item(field).props.value
    ui.change(field, displayed[key] + ', doublon')
    expected[key] = [...list, 'doublon']
  }
  await ui.button('Simuler cet événement').props.onClick()
  await ui.save()
  assert.equal(ui.posts.length, 2)
  assert.equal(ui.posts[0].action, 'simulate')
  assert.deepEqual(ui.posts[0].repositoryRule, expected)
  assert.deepEqual(ui.posts[1].repositoryRule, expected)
  assert.deepEqual(ui.posts[1].expectedRepositoryRule, rule)
  assert.ok(displayed.labels.includes('"projet, ""priorité"""'))
})

test('Édition des listes · des guillemets non fermés empêchent de simuler et d’enregistrer', async () => {
  const { ui } = await editRuleLists()
  ui.change('rule-excludeLabels', 'attente, "confidentiel, projet')
  const simulate = ui.button('Simuler cet événement')
  if (!simulate.props.disabled) await simulate.props.onClick()
  assert.equal(simulate.props.disabled, true)
  assert.equal(ui.button('Enregistrer').props.disabled, true)
  assert.equal(ui.button('Abandonner').props.disabled, false)
  assert.equal(await ui.submit(), false)
  assert.deepEqual(ui.posts.map(post => post.action || 'enregistrement'), [])
})

test('Les réglages avancés sont identiques dans la simulation et dans la règle transmise', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  await ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Autres filtres').props.onClick())
  for (const [k, value] of Object.entries({ trustedBots: 'robot-ci', priorities: 'P1', jobNames: 'test*', stages: 'test', pushKinds: 'forced' })) {
    ui.change('rule-' + k, value)
  }
  await ui.button('Simuler cet événement').props.onClick()
  await ui.save()
  const rule = ui.posts[1].repositoryRule
  assert.deepEqual(rule, ui.posts[0].repositoryRule)
  assert.deepEqual(rule.trustedBots, ['robot-ci'])
  assert.deepEqual(rule.priorities, ['P1'])
  assert.deepEqual(rule.jobNames, ['test*'])
  assert.deepEqual(rule.stages, ['test'])
  assert.deepEqual(rule.pushKinds, ['forced'])
})

test('Un sous-groupe de GitLab.com homonyme de l’instance privée reste éditable séparément', async () => {
  const host = 'un.example.org'
  const common = { provider: 'gitlab', kind: 'repository', sessionId: 's1', createdAt: '2026-03-01T10:00:00Z' }
  const a = watcher(host + '/equipe/demo', { ...common, id: 'repo:gitlab://gitlab.com/' + host + '/equipe/demo#s1',
    repositoryRule: repositoryRule({ preset: 'reviews' }) })
  const b = watcher('equipe/demo', { ...common, host, id: 'repo:gitlab:' + host + '/equipe/demo#s1',
    repositoryRule: repositoryRule({ preset: 'conversations' }) })
  for (const [entry, other, repo] of [[a, b, 'gitlab://gitlab.com/' + a.repo], [b, a, 'gitlab:' + host + '/' + b.repo]]) {
    const ui = panel({ entry, others: [other] })
    assert.equal(ui.render().filter(n => n.type === 'form' && n.props['data-mode'] === 'edit').length, 1)
    assert.equal(ui.item('preset').props.value, entry.repositoryRule.preset)
    ui.change('delivery', 'notify')
    await ui.save()
    assert.equal(ui.posts.length, 1)
    assert.equal(ui.posts[0].repo, repo)
    assert.equal(ui.posts[0].id, entry.id)
  }
})

test('La règle est relue après création et la simulation du préréglage CI accepte main et écarte develop', async () => {
  const saved = repositoryRule({ preset: 'ci-incidents', delivery: 'notify' })
  const ui = panel({ draft: { watchKind: 'repository' }, persisted: { id: 'repo:organisation/demo#s1', repositoryRule: saved } })
  ui.change('preset', 'ci-incidents')
  ui.change('delivery', 'notify')
  ui.change('sessionMaxWakes', '9')
  const summary = label(ui.item('rule-summary'))
  assert.match(summary, /organisation\/demo.*Session du projet courant.*Session s1.*échecs.*main.*Réveiller la session/)
  for (const [button, accepted] of [['Exemple exclu sur develop', false], ['Exemple sur main', true]]) {
    await ui.interact(() => ui.button(button).props.onClick())
    await ui.interact(() => ui.button('Simuler cet événement').props.onClick())
    assert.equal(ui.client.stateCalls().find(n => n.next?.decision).next.decision.matched, accepted)
  }
  assert.notEqual(await ui.save(), false)
  assert.equal(ui.posts.at(-1).sessionMaxWakes, 9)
  assert.ok(!Object.hasOwn(ui.posts.at(-1), 'expectedRepositoryRule'))
})

test('Une relecture discordante empêche d’annoncer un enregistrement confirmé', async () => {
  const ui = panel({ draft: { watchKind: 'repository' }, persisted: {
    id: 'repo:organisation/demo#s1', repositoryRule: repositoryRule({ preset: 'reviews' }),
  } })
  ui.change('preset', 'ci-incidents')
  assert.equal(await ui.save(), false)
  assert.ok(ui.client.stateCalls().some(n => String(n.next).includes('règle relue')))
})

test('Les réglages sans modification de la règle n’envoient aucun filtre et les horaires ne sont proposés que pour une livraison', async () => {
  const entry = watcher('equipe/demo', { id: 'repo:equipe/demo#s1', sessionId: 's1', kind: 'repository',
    repositoryRule: repositoryRule({ preset: 'all' }), intervalSec: 60 })
  const ui = panel({ entry })
  assert.ok(!ui.render().some(n => n.props?.id?.endsWith('-sessionMaxWakes')))
  ui.change('intervalSec', '240')
  await ui.save()
  assert.equal(ui.posts[0].intervalSec, 240)
  assert.ok(!Object.hasOwn(ui.posts[0], 'repositoryRule'))
  assert.ok(!Object.hasOwn(ui.posts[0], 'expectedRepositoryRule'))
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
  ui.change('sessionMaxWakes', '7')
  ui.change('digest-at', '17:45')
  ui.change('zone', 'Europe/Paris')
  await ui.interact(() => ui.item('event-family').props.onChange({ target: { value: 'issues' } }))
  await ui.button('Simuler cet événement').props.onClick()
  assert.equal(ui.client.stateCalls().find(n => n.next?.decision)?.next.decision.delivery, 'digest')
  await ui.save()
  const rule = repositoryRule(ui.posts[0].repositoryRule)
  assert.deepEqual(rule.families, ['issues', 'comments'])
  assert.deepEqual(rule, repositoryRule(ui.posts[1].repositoryRule))
  assert.ok(!Object.hasOwn(ui.posts[0], 'sessionMaxWakes'))
  assert.equal(ui.posts[1].sessionMaxWakes, 7)
  assert.equal(rule.digestAt, '17:45')
  assert.equal(rule.timeZone, 'Europe/Paris')
})

test('La réaction du panneau conserve le délai et les horaires sans demander de plafond de réveil', async () => {
  const ui = panel({ draft: { watchKind: 'repository', sessionMaxWakes: '6', batchLimit: '8', maxWakesPerHour: '4' } })
  ui.change('preset', 'ci-incidents')
  ui.change('delivery', 'inbox')
  assert.match(label(ui.item('delivery')), /Afficher dans le panneau/)
  ui.change('delay', '30')
  ui.change('zone', 'Europe/Paris')
  ui.change('activeHours', '09:00')
  ui.change('activeHours-end', '17:00')
  for (const id of ['sessionMaxWakes', 'maxWakesPerHour', 'batchLimit']) {
    assert.ok(!ui.render().some(n => n.props?.id === 'watcher-new-' + id))
  }
  assert.match(label(ui.item('rule-summary')), /panneau.*sans réveil.*30.*09:00-17:00.*Europe\/Paris/i)
  await ui.interact(() => ui.button('Exemple sur main').props.onClick())
  await ui.interact(() => ui.button('Simuler cet événement').props.onClick())
  assert.ok(ui.render().some(n => n.props?.role === 'status' && /panneau.*sans réveiller/.test(label(n))))
  await ui.save()
  const posted = ui.posts.at(-1)
  assert.equal(posted.activeHours, '09:00-17:00')
  for (const key of ['sessionMaxWakes', 'maxWakesPerHour', 'batchLimit']) assert.ok(!(key in posted))
  assert.deepEqual(repositoryRule(posted.repositoryRule),
    repositoryRule({ preset: 'ci-incidents', delivery: 'inbox', delaySec: 30, timeZone: 'Europe/Paris' }))
})

test('La commande de lecture cible les lignes affichées et garde la génération et la session', async () => {
  const notifications = ['a', 'b'].map((key, i) => ({
    notificationId: key.repeat(64), id: key, action: i ? 'recovered' : 'failed', family: 'ci',
    at: '2026-12-17T10:00:00Z', title: 'Pipeline ' + key, branch: 'main', url: 'https://ailleurs.invalid/liens',
  }))
  const entry = watcher('equipe/demo', { id: 'repo:equipe/demo#s1', sessionId: 's1', kind: 'repository',
    createdAt: '2026-12-01T10:00:00Z', repositoryRule: repositoryRule({ preset: 'ci-incidents', delivery: 'observe' }),
    repositoryStatus: { notifications, unread: 14 } })
  const ui = panel({ entry })
  assert.ok(ui.render().some(n => n.type === 'h2' && label(n).includes('Notifications à lire')))
  assert.ok(ui.render().some(n => n.type === 'li' && /Retour au vert.*Pipeline b/.test(label(n))))
  assert.ok(!ui.render().some(n => n.props?.href?.includes('ailleurs.invalid')))
  await ui.interact(async () => assert.equal(await ui.button('Marquer comme lue').props.onClick(), true))
  const expected = { action: 'mark-read', id: entry.id, createdAt: entry.createdAt, sessionId: entry.sessionId }
  assert.deepEqual(ui.posts[0], { ...expected, notificationIds: [notifications[0].notificationId] })
  await ui.interact(() => ui.button('Marquer les 2 affichées comme lues').props.onClick())
  assert.deepEqual(ui.posts[1], { ...expected, notificationIds: notifications.map(n => n.notificationId) })
})

function checkListError(ui, name, example) {
  const { props } = ui.item(name)
  assert.equal(props['aria-invalid'], true)
  const ids = props['aria-describedby'].split(' ')
  assert.deepEqual(ids, [props.id + '-error', ...(name.startsWith('rule-') ? [props.id + '-help'] : [])])
  const nodes = ui.render()
  for (const id of ids) assert.equal(nodes.filter(n => n.props?.id === id).length, 1)
  const field = nodes.find(n => n.props?.className === 'dt-field' && walk(n).some(c => c.props?.id === props.id))
  const alert = walk(field).find(c => c.props?.id === ids[0])
  assert.equal(alert.props.role, 'alert')
  assert.match(label(alert), /guillemets/)
  assert.ok(label(alert).includes(example))
}

test('Filtres · chaque liste incorrecte porte son erreur et conserve son aide', async () => {
  const { ui } = await editRuleLists()
  ui.change('rule-excludeLabels', '"confidentiel, projet')
  ui.change('rule-branches', '"release/lot,1')
  checkListError(ui, 'rule-branches', '"release/lot,1"')
  checkListError(ui, 'rule-excludeLabels', '"urgent, projet"')
  assert.equal(ui.item('rule-labels').props['aria-invalid'], undefined)
  assert.equal(ui.render().filter(n => n.props?.role === 'alert' && label(n).includes('guillemets')).length, 2)
})

test('Filtres · la correction vise la première erreur restante et disparaît après réparation', async () => {
  const { ui } = await editRuleLists()
  ui.change('rule-labels', '"important, projet')
  ui.change('rule-excludeLabels', '"confidentiel, projet')
  assert.equal(ui.button('Corriger « Étiquettes »').props.type, 'button')
  ui.change('rule-labels', '"important, projet"')
  const labels = ui.item('rule-labels').props
  assert.equal(labels['aria-invalid'], undefined)
  assert.equal(labels['aria-describedby'], labels.id + '-help')
  assert.equal(ui.button('Corriger « Étiquettes exclues »').props.type, 'button')
  await ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Autres filtres').props.onClick())
  assert.equal(ui.button('Corriger « Étiquettes exclues »').props.disabled, false)
  assert.equal(await ui.submit(), false)
  await ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Autres filtres').props.onClick())
  ui.change('rule-excludeLabels', '"confidentiel, projet", test')
  assert.equal(ui.render().some(n => n.type === 'button' && label(n).startsWith('Corriger «')), false)
  assert.equal(ui.button('Enregistrer').props.disabled, false)
  assert.equal(ui.posts.length, 0)
})

test('Simulation · un exemple invalide bloque seulement le test, même dans les détails repliés', async () => {
  const { ui } = await editRuleLists()
  ui.change('rule-labels', 'projet')
  const toggle = () => ui.interact(() => ui.render().find(n => n.props?.role === 'button' && label(n) === 'Détails de l’événement').props.onClick())
  await toggle()
  await ui.interact(() => ui.item('event-labels').props.onChange({ target: { value: '"urgent, projet' } }))
  checkListError(ui, 'event-labels', '"urgent, projet"')
  await toggle()
  assert.equal(ui.button('Corriger l’exemple « Étiquettes »').props.type, 'button')
  assert.equal(ui.button('Simuler cet événement').props.disabled, true)
  assert.equal(ui.button('Enregistrer').props.disabled, false)
  await ui.button('Simuler cet événement').props.onClick()
  assert.equal(ui.posts.length, 0)
  await toggle()
  await ui.interact(() => ui.item('event-labels').props.onChange({ target: { value: '"urgent, projet"' } }))
  assert.equal(ui.item('event-labels').props['aria-describedby'], undefined)
  assert.equal(ui.button('Simuler cet événement').props.disabled, false)
  await ui.button('Simuler cet événement').props.onClick()
  assert.deepEqual(ui.posts[0].event.labels, ['urgent, projet'])
})

test('Création · une valeur isolée comportant des guillemets reste distincte d’une liste', async () => {
  const ui = panel({ draft: { watchKind: 'repository' } })
  await ui.interact(() => ui.item('event-branch').props.onChange({ target: { value: '"essai' } }))
  assert.equal(ui.item('event-branch').props['aria-invalid'], undefined)
  assert.equal(ui.button('Simuler cet événement').props.disabled, false)
  ui.change('rule-branches', '"essai')
  checkListError(ui, 'rule-branches', '"release/lot,1"')
  assert.equal(ui.button('Simuler cet événement').props.disabled, true)
  assert.equal(await ui.submit(), false)
  assert.equal(ui.posts.length, 0)
})

test('La vérification et la simulation guident en français après une coupure, sans créer de suivi', async () => {
  for (const [action, command] of [['previewAccess', 'Vérifier mes accès'], ['simulate', 'Simuler cet événement']]) {
    const calls = []
    const ui = panel({ draft: { watchKind: 'repository' }, beforePost: body => {
      calls.push(body.action)
      if (calls.length === 1) throw new TypeError('Failed to fetch')
    } })
    // Le banc conserve les états par position. Initialiser l’exemple
    // avant tout changement des états de simulation qui le suivent.
    if (action === 'simulate') {
      await ui.interact(() => ui.item('event-family').props.onChange({ target: { value: 'ci' } }))
    }
    const messages = () => ui.render().filter(n => n.props?.role === 'alert').map(label).join(' ')
    await ui.interact(() => ui.button(command).props.onClick())
    assert.deepEqual(calls, [action])
    assert.match(messages(), /connexion.*DSH.*saisie est conservée/i)
    const retry = action === 'previewAccess' ? 'Vérifier avant d’ajouter' : command
    assert.ok(messages().includes('« ' + retry + ' »'))
    assert.doesNotMatch(messages(), /actualisez/i)
    assert.doesNotMatch(messages(), /Failed to fetch|NetworkError|Load failed/)
    assert.equal(ui.button(retry).props.disabled, false)
    await ui.interact(() => ui.button(retry).props.onClick())
    assert.deepEqual(calls, [action, action])
    assert.doesNotMatch(messages(), /connexion.*DSH/i)
  }
})
