import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deskForm, deskQueue, loadClient, watcher } from './fixtures/panel-harness.mjs'

const EDIT_ID = 'a/b#session-a/b'
const SESSION_ID = 'session-a/b'
const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function response(body = { ok: true }, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function makeWatcher() {
  return watcher('a/b', {
    id: EDIT_ID, sessionId: SESSION_ID, intervalSec: 30,
    note: 'Objectif initial', goal: { objective: 'Objectif initial' },
    filters: { labels: ['bug'], ignoreLabels: ['old'], onlyAssigned: false, assignee: null, allowAuthors: ['alice'] },
    activeHours: '', ackLabel: 'SuperAgent:traité', observe: false, isolated: true, workdir: '',
    batchLimit: null, maxWakesPerHour: null, sessionMaxWakes: null, isolateKeepDays: null, maxIsolated: null,
    priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
  })
}

function makeDraft() {
  return {
    // Les quatre éléments de surveillance de la réponse PR : à aligner sur les clés retournées par watcherValuesFrom, sinon « abandonner et restaurer le snapshot » rougit à tort.
    watchKind: 'issue', audit: false, adversarialAudit: false, auditMode: 'subagent',
    intervalSec: '30', labels: 'bug', ignoreLabels: 'old', assignee: '', activeHours: '',
    goal: 'Objectif initial', ackLabel: 'SuperAgent:traité', onlyAssigned: false, onlyNewComments: false, allowAuthors: 'alice',
    observe: false, isolated: true, workdir: '', batchLimit: '', maxWakesPerHour: '',
    sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '',
    priorityReopened: true, priorityComments: true, priorityLabels: true,
    priorityUnassigned: false, priorityStale: false,
  }
}

function makeForm() {
  return {
    ...deskForm, watchKind: 'issue', audit: false, adversarialAudit: false, auditMode: 'subagent',
    repo: '', intervalSec: '60', goal: '', labels: '', ignoreLabels: '', assignee: '',
    allowAuthors: '', onlyAssigned: false, onlyNewComments: false, activeHours: '', isolated: true, workdir: '', observe: false,
    batchLimit: '', maxWakesPerHour: '', sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '',
  }
}

function scenario(kind, fetch) {
  const item = makeWatcher()
  const snap = {
    loading: false, error: null,
    body: {
      credentials: {}, gh: { ok: true }, defaults: { batchLimit: 5, maxWakesPerHour: 6, sessionMaxWakes: 12, isolateKeepDays: 3 },
      watchers: [item],
    },
  }
  const client = loadClient({ fetch: fetch || (async (url) => response(String(url).includes('/state') ? snap.body : { ok: true })) })
  const desk = client.registrations.find((entry) => entry.opts.name === 'sidebar.right.pane.tab' && entry.opts.key === 'dsh-session-superagent/session')
  const queue = deskQueue(snap, kind === 'edit' ? EDIT_ID : null, kind === 'edit' ? makeDraft() : {}, kind === 'add' ? 'trigger' : 'overview')
  if (kind === 'add') queue[3] = makeForm()
  return {
    client, snap, queue,
    render(next = queue) {
      const raw = client.render(desk, next, { sessionId: SESSION_ID })
      const tree = materialize(raw)
      if (typeof raw.__panelVerify === 'function') raw.__panelVerify()
      return tree
    },
  }
}

function materialize(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node), props: {}, children: [] }
  if (Array.isArray(node)) return { type: 'fragment', props: {}, children: node.map(materialize).filter(Boolean) }
  if (typeof node.type === 'function') return materialize(node.type(node.props || {}))
  return { type: node.type, props: node.props || {}, children: (node.props?.children || []).map(materialize).filter(Boolean) }
}

function all(node, predicate, out = []) {
  if (!node) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) all(child, predicate, out)
  return out
}

function one(node, predicate, message) {
  const found = all(node, predicate)
  assert.equal(found.length, 1, message + ' ; obtenu ' + found.length)
  return found[0]
}

function text(node) {
  if (!node) return ''
  return node.type === '#text' ? node.text : (node.children || []).map(text).join('')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function formRoot(tree) {
  return one(tree, (node) => hasClass(node, 'dt-form') && all(node, (child) => child.type === 'label' && text(child) === 'Intervalle (secondes)').length === 1, 'watcher form manquant')
}

function field(tree, label) {
  return one(formRoot(tree), (node) => node.type === 'div' && hasClass(node, 'dt-field')
    && all(node, (child) => child.type === 'label' && text(child) === label).length === 1, 'champ manquant ' + label)
}

function fieldInput(tree, label) {
  const container = field(tree, label)
  const labelNode = one(container, (node) => node.type === 'label', 'le champ n’a pas de label ' + label)
  const id = labelNode.props.htmlFor
  assert.ok(id, 'le champ n’a pas de htmlFor ' + label)
  return one(container, (node) => node.type === 'input' && node.props.id === id, 'label non associé à un input ' + label)
}

function saveBar(tree) {
  return one(formRoot(tree), (node) => hasClass(node, 'dt-savebar'), 'SaveBar manquante')
}

function applyCalls(queue, calls) {
  const next = [...queue]
  for (const call of calls) next[call.index] = call.next
  return next
}

function plain(value) {
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  return value
}

function shape(node) {
  if (node.type === '#text') return ['#text', node.text]
  const ignored = new Set(['children', 'key', 'ref', 'value', 'defaultValue', 'checked'])
  const props = {}
  for (const key of Object.keys(node.props || {}).sort()) {
    if (ignored.has(key) || /^on[A-Z]/.test(key)) continue
    props[key] = ['id', 'htmlFor', 'aria-controls', 'aria-describedby', 'aria-labelledby'].includes(key) ? '<unique-id>' : plain(node.props[key])
  }
  return [typeof node.type === 'symbol' ? String(node.type) : node.type, props, ...(node.children || []).map(shape)]
}

function openAdvanced(current) {
  const disclosure = one(formRoot(current.tree), (node) => hasClass(node, 'dt-disclosure'), 'Disclosure avancé manquant')
  const row = one(disclosure, (node) => hasClass(node, 'dt-disclosure-row'), 'ligne de Disclosure manquante')
  assert.equal(row.props['aria-expanded'], false)
  assert.equal(all(disclosure, (node) => hasClass(node, 'dt-disclosure-body')).length, 0)
  current.client.resetStateCalls()
  row.props.onClick()
  const queue = applyCalls(current.queue, current.client.stateCalls())
  const tree = current.render(queue)
  const body = one(formRoot(tree), (node) => hasClass(node, 'dt-disclosure-body'), 'body manquant à l’ouverture')
  return { tree, body, queue }
}

for (const kind of ['add', 'edit']) {
  test('L84c ' + kind + ' : Field DOM partagé, id unique, Disclosure replié par défaut et extensible', () => {
    const current = scenario(kind)
    const tree = current.render()
    for (const label of ['Intervalle (secondes)', 'Étiquettes à inclure', 'Limiter le suivi à ces auteurs', 'Objectif ou règles']) {
      const container = field(tree, label)
      const labelNode = one(container, (node) => node.type === 'label', 'label non unique')
      assertAssociated(labelNode)
      fieldInput(tree, label)
    }
    const ids = all(formRoot(tree), (node) => node.type === 'input' && node.props.id).map((node) => node.props.id)
    assert.equal(new Set(ids).size, ids.length, 'input id doit être unique')
    const opened = openAdvanced({ ...current, tree })
    assert.ok(all(opened.body, (node) => node.type === 'label' && text(node) === 'Nombre maximal d’éléments par réveil').length === 1)
  })
}

function assertAssociated(labelNode) {
  assert.equal(all(labelNode, (node) => ['button', 'input', 'select', 'textarea'].includes(node.type)).length, 0, 'aucun contrôle interactif ne doit être imbriqué dans le label')
}

test('L84c l’ordre label/hint/note/control des champs homonymes en création/édition est identique', () => {
  const add = scenario('add').render()
  const edit = scenario('edit').render()
  for (const label of ['Intervalle (secondes)', 'Étiquettes à inclure', 'Limiter le suivi à ces auteurs', 'Objectif ou règles']) {
    assert.deepEqual(shape(field(add, label)), shape(field(edit, label)), label)
  }
})

for (const kind of ['add', 'edit']) {
  test('L84c ' + kind + ' : min/max numériques et valeurs vides optionnelles non remplacées par 0', () => {
    const current = scenario(kind)
    const opened = openAdvanced({ ...current, tree: current.render() })
    const expected = {
      'Intervalle (secondes)': [30, 3600],
      'Nombre maximal d’éléments par réveil': [1, 20],
      'Réveils par heure pour ce suivi (maximum)': [1, 60],
      'Réveils par heure pour cette session (maximum)': [1, 60],
      'Conservation des espaces isolés (jours)': [1, 30],
      'Nombre maximal d’espaces isolés à conserver': [1, 50],
    }
    for (const [label, [min, max]] of Object.entries(expected)) {
      const input = fieldInput(opened.tree, label)
      assert.equal(input.props.type, 'number', label)
      assert.equal(input.props.min, min, label)
      assert.equal(input.props.max, max, label)
      if (label !== 'Intervalle (secondes)') assert.equal(input.props.value, '', label)
      assert.notEqual(input.props.value, 0, label)
    }
  })
}

for (const kind of ['add', 'edit']) {
  test('L84c ' + kind + ' : la SaveBar apparaît après dirty, abandonner restaure le snapshot à l’ouverture', () => {
    const current = scenario(kind)
    if (kind === 'add') current.queue[3] = { ...current.queue[3], isolated: false }
    const clean = current.render()
    assert.equal(all(formRoot(clean), (node) => hasClass(node, 'dt-savebar')).length, 0)
    current.client.resetStateCalls()
    fieldInput(clean, 'Objectif ou règles').props.onChange({ target: { value: 'Objectif provisoire' } })
    const dirtyQueue = applyCalls(current.queue, current.client.stateCalls())
    const dirty = current.render(dirtyQueue)
    assert.ok(saveBar(dirty))
    one(saveBar(dirty), (node) => node.type === 'button' && text(node) === 'Abandonner', 'bouton abandonner manquant').props.onClick()
    const restored = current.render(applyCalls(dirtyQueue, current.client.stateCalls()))
    assert.equal(fieldInput(restored, 'Objectif ou règles').props.value, kind === 'add' ? '' : 'Objectif initial')
    assert.equal(all(formRoot(restored), (node) => hasClass(node, 'dt-savebar')).length, 0)
  })
}

test('L84c fieldset désactivé pendant la sauvegarde, pas de double soumission quand occupé', async () => {
  let release
  const requests = []
  const current = scenario('edit', async (url, init = {}) => {
    requests.push({ url: String(url), init })
    if (String(url).endsWith('/watch')) return new Promise((resolve) => { release = () => resolve(response({ ok: true })) })
    return response(current.snap.body)
  })
  const dirtyQueue = [...current.queue]
  dirtyQueue[9] = { ...makeDraft(), intervalSec: '90' }
  const tree = current.render(dirtyQueue)
  current.client.resetStateCalls()
  const save = one(saveBar(tree), (node) => node.type === 'button' && text(node) === 'Enregistrer', 'bouton sauvegarder manquant')
  const pending = save.props.onClick()
  assert.equal(await save.props.onClick(), false, 'le second clic pendant busy doit être bloqué par le verrou synchrone')
  const busyQueue = applyCalls(dirtyQueue, current.client.stateCalls())
  const busyTree = current.render(busyQueue)
  assert.equal(one(formRoot(busyTree), (node) => node.type === 'fieldset', 'fieldset manquant').props.disabled, true)
  assert.ok(all(formRoot(busyTree), (node) => node.type === 'input').every((node) => node.props.disabled === true))
  assert.equal(requests.filter((request) => request.url.endsWith('/watch')).length, 1)
  release()
  await pending
})

test('L84c un échec de sauvegarde conserve la saisie et l’erreur d’origine, sans fermer l’éditeur', async () => {
  const current = scenario('edit', async (url) => {
    if (String(url).endsWith('/watch')) return response({ error: 'Enregistrement refusé par le serveur' }, false, 500)
    return response(current.snap.body)
  })
  const dirtyQueue = [...current.queue]
  dirtyQueue[9] = { ...makeDraft(), intervalSec: '90', goal: 'Objectif inchangé' }
  const tree = current.render(dirtyQueue)
  current.client.resetStateCalls()
  const result = await one(saveBar(tree), (node) => node.type === 'button' && text(node) === 'Enregistrer', 'bouton sauvegarder manquant').props.onClick()
  assert.equal(result, false)
  const failed = current.render(applyCalls(dirtyQueue, current.client.stateCalls()))
  assert.equal(fieldInput(failed, 'Intervalle (secondes)').props.value, '90')
  assert.ok(!current.client.stateCalls().some((call) => call.index === 8 && call.next === null), 'un échec ne doit pas fermer l’éditeur')
  assert.ok(all(saveBar(failed), (node) => node.props.role === 'alert' && text(node).includes('Enregistrement refusé par le serveur')).length === 1)
})

test('L84c l’édition ne soumet que les champs touched, conserve les clés de localisation sans falsifier revision/merge3', async () => {
  const requests = []
  const current = scenario('edit', async (url, init = {}) => {
    requests.push({ url: String(url), init })
    return response(String(url).includes('/state') ? current.snap.body : { ok: true })
  })
  const queue = [...current.queue]
  queue[9] = { ...makeDraft(), intervalSec: '90', goal: 'Objectif inchangé' }
  const tree = current.render(queue)
  current.client.resetStateCalls()
  fieldInput(tree, 'Intervalle (secondes)').props.onChange({ target: { value: '120' } })
  // le useRef du harness est reconstruit à chaque render ; on rejoue le draft dans le même render, pour simuler la sauvegarde après une vraie saisie contrôlée.
  for (const call of current.client.stateCalls()) {
    if (call.index === 9 && call.next && typeof call.next === 'object') Object.assign(queue[9], call.next)
  }
  await one(saveBar(tree), (node) => node.type === 'button' && text(node) === 'Enregistrer', 'bouton sauvegarder manquant').props.onClick()
  const writes = requests.filter((request) => request.url.endsWith('/watch') && request.init.method === 'POST')
  assert.equal(writes.length, 1)
  // watchKind fait partie des clés de localisation (il décide du préfixe `pr:` de l’id côté serveur) ; le contrôle en édition n’est pas rendu, donc il doit être transmis inconditionnellement.
  assert.deepEqual(JSON.parse(writes[0].init.body), { repo: 'a/b', id: 'a/b#' + SESSION_ID, sessionId: SESSION_ID, watchKind: 'issue', intervalSec: 120 })
  assert.ok(!SOURCE.includes('h(InlineEditor'))
  assert.ok(!SOURCE.includes('merge3('))
})

test('L84c une création réussie ne réinitialise que les champs déterminés du dépôt, conserve les limites et la stratégie d’isolation', async () => {
  const calls = []
  const current = scenario('add', async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return response(String(url).includes('/state') ? current.snap.body : { ok: true, warnings: [] })
  })
  const queue = [...current.queue]
  queue[3] = { ...makeForm(), repo: 'acme/demo', goal: 'goal', labels: 'bug', allowAuthors: '@alice', onlyNewComments: true, isolated: true, batchLimit: '3', maxWakesPerHour: '4', sessionMaxWakes: '8', isolateKeepDays: '2', maxIsolated: '4' }
  const tree = current.render(queue)
  current.client.resetStateCalls()
  await one(formRoot(tree), (node) => node.type === 'button' && text(node) === 'Ajouter à la session actuelle', 'bouton ajouter manquant').props.onClick()
  const reset = current.client.stateCalls().find((call) => call.index === 3 && call.next && call.next.repo === '')
  assert.ok(reset, 'une création réussie doit réinitialiser les champs déterminés')
  assert.equal(reset.next.goal, '')
  assert.equal(reset.next.labels, '')
  assert.equal(reset.next.allowAuthors, '')
  assert.equal(reset.next.onlyAssigned, false)
  assert.equal(reset.next.onlyNewComments, false, 'un nouveau dépôt ne doit pas hériter par accident de « nouveaux commentaires uniquement »')
  assert.equal(reset.next.batchLimit, '3')
  assert.equal(reset.next.maxWakesPerHour, '4')
  assert.equal(reset.next.sessionMaxWakes, '8')
  assert.equal(reset.next.isolateKeepDays, '2')
  assert.equal(reset.next.maxIsolated, '4')
  const created = calls.find((call) => call.url.endsWith('/watch'))
  assert.ok(created)
  const body = JSON.parse(created.init.body)
  assert.equal(body.repo, 'acme/demo')
  assert.equal(body.filters.onlyNewComments, true)
  assert.equal(body.sessionMaxWakes, 8)
  assert.equal(body.isolateKeepDays, 2)
  assert.equal(body.maxIsolated, 4)
  assert.equal(body.activeHours, undefined, 'un activeHours non touché ne doit pas être soumis')
  assert.equal(body.observe, undefined, 'un observe non touché ne doit pas être soumis')
})

// ── issue 156 : les consignes de saisie (séparateurs, sens d'un champ laissé vide) sont
// portées par les placeholders, donc invisibles dès que le champ est rempli et illisibles
// dans le thème clair (contraste mesuré 1,26:1). Elles deviennent une aide permanente,
// reliée à chaque contrôle par aria-describedby. On vérifie la présence de l'aide AVANT
// puis APRÈS saisie, dans les deux modes du formulaire.

test('L84c issue 156 : consignes permanentes et aria-describedby avant puis après saisie', () => {
  for (const kind of ['add', 'edit']) {
    const current = scenario(kind)
    const before = current.render()
    // Consignes essentielles : séparateurs par virgules, sens d'un champ vide, format attendu.
    const guidance = [
      ['Étiquettes à inclure', 'virgules'],
      ['Étiquettes à exclure', 'virgules'],
      ['Limiter le suivi à ces auteurs', 'virgules'],
      ['Objectif ou règles', 'réveil'],
      ['Étiquette des éléments traités', ''],
      ...(kind === 'add' ? [['Dépôt', 'organisation/projet']] : []),
    ]
    for (const [label, expected] of guidance) {
      const container = field(before, label)
      const input = fieldInput(before, label)
      const helpId = input.props['aria-describedby']
      assert.ok(helpId, label + ' : le contrôle doit être relié à son aide (aria-describedby)')
      const help = one(container, (node) => node.props.id === helpId, label + ' : l’aide liée est absente du champ')
      assert.ok(hasClass(help, 'dt-field-help'), label + ' : l’aide doit porter sa classe propre (jeton de texte normal)')
      if (label === 'Dépôt') assert.match(text(help), /sous-groupes/)
      if (expected) assert.ok(text(help).includes(expected), label + ' : l’aide doit porter la consigne attendue')
      else assert.ok(text(help).length > 0, label + ' : l’aide ne doit pas être vide')
    }
    // Après saisie : la consigne reste (elle est permanente) et le lien aria suit.
    current.client.resetStateCalls()
    const labelsInput = fieldInput(before, 'Étiquettes à inclure')
    const helpIdBefore = labelsInput.props['aria-describedby']
    assert.equal(labelsInput.props.placeholder, 'anomalie, urgent')
    assert.ok(!text(field(before, 'Étiquettes à inclure')).includes('anomalie, urgent'))
    labelsInput.props.onChange({ target: { value: 'bug, urgent' } })
    const after = current.render(applyCalls(current.queue, current.client.stateCalls()))
    const afterInput = fieldInput(after, 'Étiquettes à inclure')
    assert.equal(afterInput.props.value, 'bug, urgent')
    assert.equal(afterInput.props['aria-describedby'], helpIdBefore, 'le lien vers l’aide doit survivre à la saisie')
    const afterHelp = one(formRoot(after), (node) => node.props.id === helpIdBefore, 'aide absente après saisie')
    assert.ok(text(afterHelp).includes('virgules'), 'la consigne doit rester visible après saisie')
    // Le placeholder seul ne suffit pas : après saisie il a disparu de la valeur, pas de l’aide.
    assert.notEqual(afterInput.props.value, text(afterHelp))
  }
})

// ── issue 157 : « Type de suivi » sélectionne une valeur du formulaire — c'est un choix
// unique, pas des onglets. Sur le banc (sans primitif hôte), le contrat est : groupe radio
// nommé, un seul arrêt Tab (roving tabindex), sélection au clic, focus qui suit les flèches,
// et surtout aucun aria-controls (la cible n'existe pas dans le document).

test('L84c issue 157 · le groupe radio du type de suivi accepte le clavier en création et reste fixe en édition', () => {
  for (const kind of ['add', 'edit']) {
    const current = scenario(kind)
    const tree = current.render()
    const root = formRoot(tree)
    const group = one(root, (node) => node.props.role === 'radiogroup' && node.props['aria-label'] === 'Type de suivi',
      'Type de suivi doit être exposé comme un groupe radio nommé')
    const radios = all(group, (node) => node.props.role === 'radio')
    assert.equal(radios.length, kind === 'add' ? 3 : 2, 'l’activité du dépôt est proposée dès la création')
    assert.deepEqual(radios.map((node) => node.props.tabIndex), kind === 'add' ? [0, -1, -1] : [0, -1],
      'issue 157 : un seul arrêt Tab — le tabindex roving ne reste que sur l’élément sélectionné')
    assert.deepEqual(radios.map((node) => node.props['aria-checked']), kind === 'add' ? [true, false, false] : [true, false],
      'watchKind=issue doit être sélectionné par défaut')
    assert.equal(all(group, (node) => 'aria-controls' in node.props).length, 0,
      'issue 157 : aucun aria-controls — le contrôle choisit une valeur, il ne pointe pas vers un panneau')
    // En édition, le type fait partie de l’identité du suivi.
    current.client.resetStateCalls()
    radios[1].props.onClick()
    if (kind === 'edit') {
      assert.ok(radios.every(radio => radio.props.disabled))
      group.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
      assert.ok(!current.client.stateCalls().some(call => call.next?.watchKind === 'pr'))
      const help = one(root, node => node.props.id === group.props['aria-describedby'], 'explication absente')
      assert.match(text(help), /créez un autre suivi/)
      continue
    }
    assert.ok(current.client.stateCalls().some((call) => call.next && call.next.watchKind === 'pr'),
      'cliquer le second choix doit écrire watchKind=pr')
    // Clavier : la flèche change la valeur et déplace le focus vers le nouvellement sélectionné
    // (sinon le focus tombe hors du groupe quand l’ancien sélectionné passe à tabindex=-1).
    const fresh = scenario(kind)
    const freshGroup = one(formRoot(fresh.render()), (node) => node.props.role === 'radiogroup'
      && node.props['aria-label'] === 'Type de suivi')
    const freshRadios = all(freshGroup, (node) => node.props.role === 'radio')
    const focused = []
    for (const radio of freshRadios) {
      radio.props.ref({ focus: () => focused.push(radio.props['aria-checked'] === true ? 'selected' : 'other') })
    }
    fresh.client.resetStateCalls()
    freshGroup.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
    assert.ok(fresh.client.stateCalls().some((call) => call.next && call.next.watchKind === 'pr'),
      'ArrowRight doit sélectionner l’élément suivant')
    assert.deepEqual(focused, ['other'], 'le focus doit suivre la sélection')
  }
})

// ── Revue boîte noire sur #157 (C1) + revue interface officielle (F1), 12 décembre 2026.
//    PORTED_CSS masque toute une liste de classes dans le périmètre session
//    (.dt-page[data-scope='session'] … { display:none !important }). Avant le lot, l'hôte
//    déléguait le contrôle à un primitif hôte qui ne porte PAS dt-segmented → visible ;
//    après suppression de la délégation, le contrôle local portait toujours dt-segmented →
//    INVISIBLE dans le volet de session sur un chemin reachable (onboarding « Ajouter mon
//    premier suivi » → onglet trigger). Le contrôle porte donc SA propre classe racine,
//    hors de la liste masquée, reprise dans tous les sélecteurs de mise en page ; et l'état
//    sélectionné est stylé par aria-checked (le contrôle n'émet pas aria-selected).

const CHOICE_ROOT_CLASS = 'dt-choice-segment'

const classesOf = (node) => String(node?.props?.className || '').split(/\s+/).filter(Boolean)

function sessionHiddenClasses(source) {
  const rule = source.match(/\.dt-page\[data-scope='session'\][^{]*\{[^}]*display:\s*none\s*!important[^}]*\}/)
  assert.ok(rule, 'règle masquée du périmètre session introuvable dans PORTED_CSS')
  const hidden = new Set()
  for (const selector of rule[0].split('{')[0].split(',')) {
    for (const match of selector.matchAll(/\.([A-Za-z][A-Za-z0-9-]*)/g)) hidden.add(match[1])
  }
  return hidden
}

function segmentedRootClass(source) {
  const start = source.indexOf('function SegmentedControl(')
  assert.ok(start > 0, 'SegmentedControl introuvable dans client.js')
  const match = source.slice(start, start + 4000).match(/className: '([^']+)'/)
  assert.ok(match, 'classe racine du SegmentedControl introuvable')
  return match[1]
}

test('L84c revue #157 C1 : la classe racine du contrôle de choix local n’est pas couverte par la liste masquée session', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const hidden = sessionHiddenClasses(source)
  assert.ok(hidden.has('dt-segmented'), 'fixture : la liste masquée documentée contient dt-segmented')
  const rootClass = segmentedRootClass(source)
  assert.equal(rootClass, CHOICE_ROOT_CLASS, 'le contrôle de choix local doit porter sa classe racine dédiée')
  assert.ok(!hidden.has(rootClass), 'la classe racine du contrôle de choix est masquée en périmètre session : ' + rootClass)
  // Mise en page identique dans les deux périmètres : la classe dédiée doit être reprise
  // dans les sélecteurs de mise en page (règle de base + query de conteneur étroite).
  const layoutUses = (source.match(new RegExp('\\.' + CHOICE_ROOT_CLASS + '(?![A-Za-z0-9-])', 'g')) || []).length
  assert.ok(layoutUses >= 2, 'la classe dédiée doit couvrir les règles de mise en page (base + étroite), trouvé ' + layoutUses)
})

test('L84c revue #157 C1 : le contrôle est rendu avec sa classe dédiée en périmètre session (chaîne onboarding)', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const hidden = sessionHiddenClasses(source)
  // Chaîne onboarding : volet de session → onglet trigger → formulaire de suivi.
  const current = scenario('add')
  const tree = current.render()
  const page = one(tree, (node) => classesOf(node).includes('dt-page'), 'racine dt-page introuvable')
  assert.equal(page.props['data-scope'], 'session', 'la chaîne onboarding doit être rendue en périmètre session')
  const group = one(formRoot(tree), (node) => node.props.role === 'radiogroup' && node.props['aria-label'] === 'Type de suivi',
    'groupe radio « Type de suivi » introuvable dans le formulaire session')
  const classes = classesOf(group)
  assert.ok(classes.includes(CHOICE_ROOT_CLASS), 'le contrôle doit porter sa classe racine dédiée')
  for (const cls of classes) {
    assert.ok(!hidden.has(cls), 'le contrôle de choix porte une classe masquée en périmètre session : ' + cls)
  }
})

test('L84c revue #157 F1 : l’état sélectionné du segment est stylé par aria-checked avec des jetons', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const rule = source.match(/\.dt-segment\[aria-checked='true'\][^{]*\{[^}]*var\(--dsw-[a-z0-9-]+/)
  assert.ok(rule, 'PORTED_CSS doit styler l’état sélectionné par aria-checked avec des jetons --dsw-alias-* (deux thèmes)')
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rule[0]), 'la règle de sélection ne doit pas écrire de couleur en dur')
})
