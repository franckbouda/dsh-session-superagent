import test from 'node:test'
import assert from 'node:assert/strict'
import { deskForm, deskQueue, loadClient, watcher } from './fixtures/panel-harness.mjs'

const EDIT_ID = 'a/b#session-a/b'
const SESSION_ID = 'session-a/b'

// panel-harness ne fournit qu’un tableau aplati après dépliage des composants de fonction ; ici on préserve les relations parent/enfant pour pouvoir valider le DOM réel.
function materialize(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node), props: {}, children: [] }
  if (Array.isArray(node)) return { type: 'fragment', props: {}, children: node.map(materialize).filter(Boolean) }
  if (typeof node !== 'object') return null
  if (typeof node.type === 'function') return materialize(node.type(node.props || {}))
  return {
    type: node.type,
    props: node.props || {},
    children: (node.props?.children || []).map(materialize).filter(Boolean),
  }
}

function rendered(client, registration, queue, props = { sessionId: SESSION_ID }) {
  const raw = client.render(registration, queue, props)
  const tree = materialize(raw)
  if (typeof raw.__panelVerify === 'function') raw.__panelVerify()
  return tree
}

function all(node, predicate, out = []) {
  if (!node) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) all(child, predicate, out)
  return out
}

function one(node, predicate, message) {
  const matches = all(node, predicate)
  assert.equal(matches.length, 1, message + ' ; obtenu ' + matches.length)
  return matches[0]
}

function text(node) {
  if (!node) return ''
  if (node.type === '#text') return node.text
  return (node.children || []).map(text).join('')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function deskOf(client) {
  const desk = client.registrations.find((item) => item.opts.name === 'sidebar.right.pane.tab' && item.opts.key === 'dsh-session-superagent/session')
  assert.ok(desk, 'registration du panneau principal introuvable')
  return desk
}

function response(body = { ok: true }, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function makeWatcher({ isolated = false } = {}) {
  return watcher('a/b', {
    id: EDIT_ID,
    sessionId: SESSION_ID,
    intervalSec: 30,
    note: 'Objectif initial',
    goal: { objective: 'Objectif initial' },
    filters: {
      labels: ['bug'], ignoreLabels: ['old'], onlyAssigned: false,
      assignee: null, allowAuthors: ['alice'],
    },
    activeHours: '', ackLabel: 'SuperAgent:traité', observe: false,
    isolated, workdir: '', batchLimit: null, maxWakesPerHour: null,
    sessionMaxWakes: null, isolateKeepDays: null, maxIsolated: null,
    priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
  })
}

function makeForm({ isolated = false } = {}) {
  return {
    ...deskForm,
    // Les quatre éléments de surveillance de la réponse PR : watcherValuesFrom les retourne ; s’ils manquent au fixture, deepEqual rougit à tort.
    watchKind: 'issue', audit: false, adversarialAudit: false, auditMode: 'subagent',
    repositoryRule: {
      preset: 'all', delivery: 'observe', bots: true, drafts: true,
      families: ['issues', 'comments', 'reviews', 'git', 'ci', 'releases', 'activity'],
    },
    repo: '', intervalSec: '60', goal: '', labels: '', ignoreLabels: '',
    assignee: '', allowAuthors: '', onlyAssigned: false, onlyNewComments: false, activeHours: '',
    isolated, workdir: '', observe: false, batchLimit: '', maxWakesPerHour: '',
    sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '', ackLabel: '',
    priorityReopened: true, priorityComments: true, priorityLabels: true,
    priorityUnassigned: false, priorityStale: false,
  }
}

function scenario(kind, options = {}) {
  const item = makeWatcher(options)
  const snap = {
    loading: false,
    error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [item],
    },
  }
  const client = loadClient({ fetch: options.fetch })
  const desk = deskOf(client)
  let queue = deskQueue(snap, null, {}, kind === 'add' ? 'trigger' : 'overview')
  if (kind === 'add') queue[3] = makeForm(options)
  if (kind === 'edit') {
    // pas de snapshot d’édition écrit à la main : on clique réellement le titre du dépôt et on rejoue le résultat de setEditing/setDraft en production.
    const closed = rendered(client, desk, queue)
    const trigger = one(closed, (node) => node.type === 'button' && hasClass(node, 'dt-open') && text(node) === 'a/b',
      'bouton de déclenchement de l’édition en ligne introuvable')
    client.resetStateCalls()
    trigger.props.onClick()
    const opened = client.stateCalls()
    assert.ok(opened.some((call) => call.next === EDIT_ID), 'cliquer le titre du dépôt doit ouvrir l’éditeur en ligne correspondant')
    assert.ok(opened.some((call) => call.next && call.next.intervalSec === '30'), 'l’ouverture de l’éditeur doit écrire le draft du snapshot de production')
    queue = applyCalls(queue, opened)
  }
  return {
    client,
    desk,
    queue,
    snap,
    render: (nextQueue = queue) => rendered(client, desk, nextQueue),
  }
}

function labelOf(fieldNode) {
  return one(fieldNode, (node) => node.type === 'label', 'un label unique est requis dans le Field')
}

function fieldNode(tree, label) {
  return one(tree, (node) => node.type === 'div' && hasClass(node, 'dt-field')
    && all(node, (child) => child.type === 'label' && text(child) === label).length === 1,
  'div.dt-field unique « ' + label + ' » introuvable')
}

function fieldInput(tree, label) {
  const field = fieldNode(tree, label)
  const labelNode = labelOf(field)
  const id = labelNode.props.htmlFor
  assert.ok(typeof id === 'string' && id.length > 0, 'le label « ' + label + ' » n’a pas de htmlFor')
  return one(field, (node) => node.type === 'input' && node.props.id === id,
    'le label.htmlFor « ' + label + ' » doit correspondre à un input.id descendant')
}

function formRoot(tree) {
  return one(tree, (node) => hasClass(node, 'dt-form')
    && all(node, (child) => child.type === 'label' && text(child) === 'Intervalle (secondes)').length === 1,
  'dt-form unique contenant les champs watcher introuvable')
}

function saveBars(tree) {
  return all(formRoot(tree), (node) => hasClass(node, 'dt-savebar'))
}

function applyCalls(queue, calls) {
  const next = [...queue]
  for (const call of calls) next[call.index] = call.next
  return next
}

function clickAdvanced(tree) {
  const disclosure = one(formRoot(tree), (node) => node.type === 'div' && hasClass(node, 'dt-disclosure'),
    'le formulaire watcher doit avoir un Disclosure d’éléments avancés unique')
  const row = one(disclosure, (node) => hasClass(node, 'dt-disclosure-row'), 'ligne de déclenchement du Disclosure manquante')
  assert.equal(row.props['aria-expanded'], false, 'les éléments avancés doivent être repliés par défaut')
  assert.notEqual(disclosure.props['data-open'], 'true')
  assert.equal(all(disclosure, (node) => hasClass(node, 'dt-disclosure-body')).length, 0,
    'replié, dt-disclosure-body ne doit pas être monté en avance')
  assert.equal(typeof row.props.onClick, 'function', 'la ligne de déclenchement des éléments avancés doit être cliquable')
  return row
}

function expandAdvanced(current) {
  const row = clickAdvanced(current.tree)
  current.client.resetStateCalls()
  row.props.onClick()
  const calls = current.client.stateCalls()
  assert.ok(calls.length > 0, 'cliquer les éléments avancés doit réellement appeler le setter d’état')
  const queue = applyCalls(current.queue, calls)
  const tree = current.render(queue)
  const disclosure = one(formRoot(tree), (node) => node.type === 'div' && hasClass(node, 'dt-disclosure'),
    'ouvert, il doit rester un Disclosure d’éléments avancés unique')
  assert.equal(one(disclosure, (node) => hasClass(node, 'dt-disclosure-row'), 'ligne de déclenchement manquante').props['aria-expanded'], true)
  const body = one(disclosure, (node) => hasClass(node, 'dt-disclosure-body'),
    'ouvert, dt-disclosure-body est requis')
  return { tree, body, queue }
}

// Les valeurs dynamiques et les id uniques normalisent seulement le contenu ; les gestionnaires d’événements gardent un marqueur « présent ou absent » ;
// l’ordre label/hint/note/control reste comparé strictement à chaque niveau.
// Création/édition vivent chacune dans un realm VM ; les prototypes des objets imbriqués (style etc.) diffèrent ; on normalise d’abord
// vers des objets ordinaires de l’hôte, pour ne pas confondre la différence de realm avec une dérive DOM.
function plain(value) {
  if (Array.isArray(value)) return Array.from(value, plain)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = plain(item)
    return out
  }
  return value
}

function domShape(node) {
  if (node.type === '#text') return ['#text', node.text]
  const ignored = new Set(['children', 'key', 'ref'])
  const dynamic = new Set(['value', 'defaultValue', 'checked'])
  const props = {}
  for (const key of Object.keys(node.props || {}).sort()) {
    if (ignored.has(key)) continue
    let value = node.props[key]
    if (/^on[A-Z]/.test(key)) value = typeof value === 'function' ? '<handler>' : value
    if (dynamic.has(key)) value = '<dynamic-value>'
    if (['id', 'htmlFor', 'aria-controls', 'aria-describedby', 'aria-labelledby'].includes(key)) value = '<unique-id>'
    props[key] = plain(value)
  }
  return [typeof node.type === 'symbol' ? String(node.type) : node.type, props,
    ...(node.children || []).map(domShape)]
}

function assertAssociatedField(tree, label) {
  const field = fieldNode(tree, label)
  const labelNode = labelOf(field)
  fieldInput(tree, label)
  assert.equal(all(labelNode, (node) => ['button', 'input', 'select', 'textarea'].includes(node.type)).length, 0,
    'aucun contrôle interactif ne doit être imbriqué dans le label « ' + label + ' »')
}

for (const kind of ['add', 'edit']) {
  const title = kind === 'add' ? 'création' : 'édition en ligne'
  test('L84c ' + title + ' : éléments avancés repliés par défaut, dt-disclosure-body monté après un vrai clic', () => {
    const current = scenario(kind)
    const opened = expandAdvanced({ ...current, tree: current.render() })
    assert.ok(all(opened.body, (node) => node.type === 'label' && text(node) === 'Nombre maximal d’éléments par réveil').length === 1,
      'les éléments avancés ouverts doivent contenir les champs de limite')
  })
}

test('L84c création et édition en ligne : DOM identique pour tous les champs homonymes, le label/htmlFor du Field est associé à un input.id réel', () => {
  const addCurrent = scenario('add', { isolated: true })
  const editCurrent = scenario('edit', { isolated: true })
  const add = expandAdvanced({ ...addCurrent, tree: addCurrent.render() }).tree
  const edit = expandAdvanced({ ...editCurrent, tree: editCurrent.render() }).tree
  const common = [
    'Intervalle (secondes)', 'Étiquettes à inclure', 'Étiquettes à exclure', 'Limiter le suivi à ces auteurs', 'Plages horaires', 'Objectif ou règles', 'Étiquette des éléments traités',
    'Nombre maximal d’éléments par réveil', 'Réveils par heure pour ce suivi (maximum)', 'Réveils par heure pour cette session (maximum)',
    'Répertoire de travail isolé', 'Conservation des espaces isolés (jours)', 'Nombre maximal d’espaces isolés à conserver',
  ]
  assertAssociatedField(add, 'Dépôt')
  for (const label of common) {
    assertAssociatedField(add, label)
    assertAssociatedField(edit, label)
    assert.deepEqual(domShape(fieldNode(add, label)), domShape(fieldNode(edit, label)),
      'dérive de structure des champs homonymes création/édition : ' + label)
  }
  for (const label of ['Éléments attribués uniquement', 'Nouveaux commentaires uniquement', 'Observation seule', 'Exécution isolée']) {
    const switchOf = (tree) => one(formRoot(tree), (node) => hasClass(node, 'dt-switch-row')
      && all(node, (child) => child.type === 'button' && child.props.role === 'switch'
        && child.props['aria-label'] === label).length === 1, 'champ switch unique « ' + label + ' » introuvable')
    assert.deepEqual(domShape(switchOf(add)), domShape(switchOf(edit)), 'dérive de structure des champs switch création/édition : ' + label)
  }
  const priorityOf = (tree) => one(formRoot(tree), (node) => node.type === 'div' && hasClass(node, 'dt-actions')
    && (node.children || []).some((child) => hasClass(child, 'dt-field-head'))
    && (node.children || []).some((child) => hasClass(child, 'dt-actions'))
    && all(node, (child) => child.type === 'button' && child.props.role === 'switch'
      && child.props['aria-label'] === 'Priorité aux éléments rouverts').length === 1, 'champ de priorité manquant')
  assert.deepEqual(domShape(priorityOf(add)), domShape(priorityOf(edit)), 'la structure des champs de priorité création/édition doit être identique')
  for (const tree of [add, edit]) {
    const ids = all(formRoot(tree), (node) => node.type === 'input' && node.props.id).map((node) => node.props.id)
    assert.equal(new Set(ids).size, ids.length, 'input.id doit être unique dans le même formulaire watcher')
  }
})

for (const kind of ['add', 'edit']) {
  const title = kind === 'add' ? 'création' : 'édition en ligne'
  test('L84c ' + title + ' : type/min/max des champs numériques alignés sur les bornes serveur, une valeur optionnelle vide ne devient pas 0', () => {
    const current = scenario(kind, { isolated: true })
    const opened = expandAdvanced({ ...current, tree: current.render() })
    const form = formRoot(opened.tree)
    const expected = {
      'Intervalle (secondes)': [30, 3600, false],
      'Nombre maximal d’éléments par réveil': [1, 20, true],
      'Réveils par heure pour ce suivi (maximum)': [1, 60, true],
      'Réveils par heure pour cette session (maximum)': [1, 60, true],
      'Conservation des espaces isolés (jours)': [1, 30, true],
      'Nombre maximal d’espaces isolés à conserver': [1, 50, true],
    }
    for (const [label, [min, max, optional]] of Object.entries(expected)) {
      const input = fieldInput(form, label)
      assert.equal(input.props.type, 'number', label + ' : type=number manquant')
      assert.equal(Number(input.props.min), min, label + ' : min erroné')
      assert.equal(Number(input.props.max), max, label + ' : max erroné')
      assert.ok(input.props.min !== undefined && input.props.min !== null, label + ' : min doit être fourni explicitement')
      assert.ok(input.props.max !== undefined && input.props.max !== null, label + ' : max doit être fourni explicitement')
      if (optional) assert.equal(input.props.value, '', label + ' : un optional vide ne doit pas être remplacé en secret par 0')
    }
  })
}

async function checkDirtyDiscard(kind) {
  const current = scenario(kind)
  const stateIndex = kind === 'add' ? 3 : 9
  // l’opening du WatcherForm en édition vient de watcherValuesFrom (avec repo) ; après abandon, le draft doit aussi restaurer tout ce snapshot.
  const opening = kind === 'edit' ? { ...current.queue[stateIndex], repo: 'a/b' } : { ...current.queue[stateIndex] }
  if (kind === 'add') delete opening.createSessionId // la création du volet droit est liée à la session courante, sans le champ de session cible de la page globale
  const clean = current.render()
  assert.equal(saveBars(clean).length, 0, 'un formulaire watcher propre ne doit pas afficher la SaveBar')
  const beforeGoal = fieldInput(clean, 'Objectif ou règles').props.value
  const beforeLabels = fieldInput(clean, 'Étiquettes à inclure').props.value
  const changedGoal = kind === 'add' ? 'Objectif du brouillon' : 'Objectif modifié'

  current.client.resetStateCalls()
  fieldInput(clean, 'Objectif ou règles').props.onChange({ target: { value: changedGoal } })
  const goalChanges = current.client.stateCalls()
  const goalCall = goalChanges.find((call) => call.index === stateIndex)
  assert.ok(goalCall && goalCall.next && goalCall.next.goal === changedGoal, 'la saisie de l’objectif doit mettre à jour le bon slot form/draft')
  const goalQueue = applyCalls(current.queue, goalChanges)
  const goalTree = current.render(goalQueue)
  assert.equal(fieldInput(goalTree, 'Objectif ou règles').props.value, changedGoal)

  current.client.resetStateCalls()
  fieldInput(goalTree, 'Étiquettes à inclure').props.onChange({ target: { value: 'bug,urgent' } })
  const labelChanges = current.client.stateCalls()
  const labelCall = labelChanges.find((call) => call.index === stateIndex)
  assert.ok(labelCall && labelCall.next && labelCall.next.labels === 'bug,urgent', 'la saisie des labels doit mettre à jour le bon slot form/draft')
  const dirtyQueue = applyCalls(goalQueue, labelChanges)
  const dirty = current.render(dirtyQueue)
  assert.equal(fieldInput(dirty, 'Objectif ou règles').props.value, changedGoal, 'la deuxième saisie ne doit pas perdre la première modification d’objectif')
  assert.equal(fieldInput(dirty, 'Étiquettes à inclure').props.value, 'bug,urgent')
  const bar = one(dirty, (node) => hasClass(node, 'dt-savebar'), 'après modification, la SaveBar doit apparaître')
  const discard = one(bar, (node) => node.type === 'button' && text(node).includes('Abandonner'), 'la SaveBar n’a pas de bouton abandonner')

  current.client.resetStateCalls()
  discard.props.onClick()
  const discarded = current.client.stateCalls()
  const discardCall = discarded.find((call) => call.index === stateIndex)
  assert.ok(discardCall && discardCall.next, 'abandonner doit restaurer le bon slot form/draft')
  const restoredQueue = applyCalls(dirtyQueue, discarded)
  assert.deepEqual(plain(restoredQueue[stateIndex]), plain(opening), 'abandonner doit restaurer tout le snapshot d’ouverture, pas seulement vider un champ')
  const restored = current.render(restoredQueue)
  assert.equal(fieldInput(restored, 'Objectif ou règles').props.value, beforeGoal)
  assert.equal(fieldInput(restored, 'Étiquettes à inclure').props.value, beforeLabels)
  assert.equal(saveBars(restored).length, 0, 'après restauration du snapshot, la SaveBar doit disparaître')
}

test('L84c création : la saisie déclenche réellement la SaveBar, abandonner restaure le snapshot', async () => {
  await checkDirtyDiscard('add')
})

test('L84c édition en ligne : la saisie déclenche réellement la SaveBar, abandonner restaure le snapshot', async () => {
  await checkDirtyDiscard('edit')
})

test('L84c édition en ligne : vraie saisie et clic sur sauvegarder (même render), /watch ne soumet que les champs touched', async () => {
  const requests = []
  const current = scenario('edit', {
    fetch: async (url, init = {}) => {
      requests.push({ url: String(url), init })
      return response({ ok: true })
    },
  })
  // d’abord une vraie saisie depuis le snapshot propre, puis un re-rendu de la dirty SaveBar via les stateCalls à la T38.
  const clean = current.render()
  assert.equal(saveBars(clean).length, 0)
  fieldInput(clean, 'Intervalle (secondes)').props.onChange({ target: { value: '90' } })
  const firstChanges = current.client.stateCalls()
  assert.ok(firstChanges.some((call) => call.next && call.next.intervalSec === '90'))
  current.queue = applyCalls(current.queue, firstChanges)
  const tree = current.render(current.queue)
  assert.equal(saveBars(tree).length, 1, 'après la première vraie saisie, la SaveBar doit d’abord apparaître')
  assert.equal(fieldInput(tree, 'Intervalle (secondes)').props.value, '90')

  // le useRef du harness se réinitialise entre les renders (confirmé par T38) ; on ne peut pas prétendre que le premier touched est persisté.
  // On saisit de nouveau réellement sur le même formulaire dirty et on rejoue l’état sur place ; ce qui s’exécute est alors le vrai
  // touchedRef → saveEdit → fetch, ce qui couvre la logique de filtrage elle-même, tout en laissant explicitement
  // « la persistance de la ref à travers les renders » comme point non couvert.
  const input = fieldInput(tree, 'Intervalle (secondes)')
  current.client.resetStateCalls()
  input.props.onChange({ target: { value: '120' } })
  const changes = current.client.stateCalls()
  assert.ok(changes.some((call) => call.next && call.next.intervalSec === '120'), 'la saisie numérique doit mettre à jour draft.intervalSec')
  const draft = current.queue[9]
  for (const call of changes) {
    const state = current.queue[call.index]
    if (state && call.next && typeof state === 'object' && typeof call.next === 'object') {
      for (const key of Object.keys(state)) delete state[key]
      Object.assign(state, call.next)
    }
  }
  assert.equal(draft.intervalSec, '120', 'dans le même render, le vrai draft après saisie doit être rejoué')
  assert.equal(draft.goal, 'Objectif initial', 'les champs non touchés doivent conserver le snapshot d’origine')

  const bar = one(tree, (node) => hasClass(node, 'dt-savebar'), 'avant la sauvegarde, la SaveBar est requise')
  const save = one(bar, (node) => node.type === 'button' && text(node) === 'Enregistrer', 'la SaveBar n’a pas de bouton sauvegarder')
  await save.props.onClick()
  const writes = requests.filter((request) => request.url.endsWith('/watch') && request.init.method === 'POST')
  assert.equal(writes.length, 1, 'cliquer sur sauvegarder ne doit émettre qu’un seul /watch')
  assert.deepEqual(JSON.parse(writes[0].init.body), {
    // watchKind compte aussi parmi les clés de localisation : il décide du préfixe de l’id côté serveur (`pr:`) ; le contrôle en édition n’est pas rendu, donc il doit être transmis inconditionnellement.
    repo: 'a/b', id: 'a/b#' + SESSION_ID, sessionId: SESSION_ID, watchKind: 'issue', intervalSec: 120,
  }, 'à l’exception de repo/sessionId/watchKind nécessaires pour localiser le watcher, seul l’intervalle touched réellement doit être soumis')
})
