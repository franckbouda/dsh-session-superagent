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
    note: '原始目标', goal: { objective: '原始目标' },
    filters: { labels: ['bug'], ignoreLabels: ['old'], onlyAssigned: false, assignee: null, allowAuthors: ['alice'] },
    activeHours: '', ackLabel: '主理鱼:已处理', observe: false, isolated: true, workdir: '',
    batchLimit: null, maxWakesPerHour: null, sessionMaxWakes: null, isolateKeepDays: null, maxIsolated: null,
    priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
  })
}

function makeDraft() {
  return {
    // Les quatre éléments de surveillance de la réponse PR : à aligner sur les clés retournées par watcherValuesFrom, sinon « abandonner et restaurer le snapshot » rougit à tort.
    watchKind: 'issue', audit: false, adversarialAudit: false, auditMode: 'subagent',
    intervalSec: '30', labels: 'bug', ignoreLabels: 'old', assignee: '', activeHours: '',
    goal: '原始目标', ackLabel: '主理鱼:已处理', onlyAssigned: false, onlyNewComments: false, allowAuthors: 'alice',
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
  return one(tree, (node) => hasClass(node, 'dt-form') && all(node, (child) => child.type === 'label' && text(child) === '间隔（秒）').length === 1, 'watcher form manquant')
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
    for (const label of ['间隔（秒）', '只处理这些标签', '只理这些人提的', '目标/规则']) {
      const container = field(tree, label)
      const labelNode = one(container, (node) => node.type === 'label', 'label non unique')
      assertAssociated(labelNode)
      fieldInput(tree, label)
    }
    const ids = all(formRoot(tree), (node) => node.type === 'input' && node.props.id).map((node) => node.props.id)
    assert.equal(new Set(ids).size, ids.length, 'input id doit être unique')
    const opened = openAdvanced({ ...current, tree })
    assert.ok(all(opened.body, (node) => node.type === 'label' && text(node) === '单次最多唤醒条数').length === 1)
  })
}

function assertAssociated(labelNode) {
  assert.equal(all(labelNode, (node) => ['button', 'input', 'select', 'textarea'].includes(node.type)).length, 0, 'aucun contrôle interactif ne doit être imbriqué dans le label')
}

test('L84c l’ordre label/hint/note/control des champs homonymes en création/édition est identique', () => {
  const add = scenario('add').render()
  const edit = scenario('edit').render()
  for (const label of ['间隔（秒）', '只处理这些标签', '只理这些人提的', '目标/规则']) {
    assert.deepEqual(shape(field(add, label)), shape(field(edit, label)), label)
  }
})

for (const kind of ['add', 'edit']) {
  test('L84c ' + kind + ' : min/max numériques et valeurs vides optionnelles non remplacées par 0', () => {
    const current = scenario(kind)
    const opened = openAdvanced({ ...current, tree: current.render() })
    const expected = {
      '间隔（秒）': [30, 3600],
      '单次最多唤醒条数': [1, 20],
      '每小时最多唤醒次数': [1, 60],
      '这条会话每小时最多被唤醒': [1, 60],
      '隔离区保留天数': [1, 30],
      '最多保留几个隔离区': [1, 50],
    }
    for (const [label, [min, max]] of Object.entries(expected)) {
      const input = fieldInput(opened.tree, label)
      assert.equal(input.props.type, 'number', label)
      assert.equal(input.props.min, min, label)
      assert.equal(input.props.max, max, label)
      if (label !== '间隔（秒）') assert.equal(input.props.value, '', label)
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
    fieldInput(clean, '目标/规则').props.onChange({ target: { value: '临时目标' } })
    const dirtyQueue = applyCalls(current.queue, current.client.stateCalls())
    const dirty = current.render(dirtyQueue)
    assert.ok(saveBar(dirty))
    one(saveBar(dirty), (node) => node.type === 'button' && text(node) === '放弃', 'bouton abandonner manquant').props.onClick()
    const restored = current.render(applyCalls(dirtyQueue, current.client.stateCalls()))
    assert.equal(fieldInput(restored, '目标/规则').props.value, kind === 'add' ? '' : '原始目标')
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
  const save = one(saveBar(tree), (node) => node.type === 'button' && text(node) === '保存', 'bouton sauvegarder manquant')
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
    if (String(url).endsWith('/watch')) return response({ error: '服务端拒绝了这次保存' }, false, 500)
    return response(current.snap.body)
  })
  const dirtyQueue = [...current.queue]
  dirtyQueue[9] = { ...makeDraft(), intervalSec: '90', goal: '未触碰目标' }
  const tree = current.render(dirtyQueue)
  current.client.resetStateCalls()
  const result = await one(saveBar(tree), (node) => node.type === 'button' && text(node) === '保存', 'bouton sauvegarder manquant').props.onClick()
  assert.equal(result, false)
  const failed = current.render(applyCalls(dirtyQueue, current.client.stateCalls()))
  assert.equal(fieldInput(failed, '间隔（秒）').props.value, '90')
  assert.ok(!current.client.stateCalls().some((call) => call.index === 8 && call.next === null), 'un échec ne doit pas fermer l’éditeur')
  assert.ok(all(saveBar(failed), (node) => node.props.role === 'alert' && text(node).includes('服务端拒绝了这次保存')).length === 1)
})

test('L84c l’édition ne soumet que les champs touched, conserve les clés de localisation sans falsifier revision/merge3', async () => {
  const requests = []
  const current = scenario('edit', async (url, init = {}) => {
    requests.push({ url: String(url), init })
    return response(String(url).includes('/state') ? current.snap.body : { ok: true })
  })
  const queue = [...current.queue]
  queue[9] = { ...makeDraft(), intervalSec: '90', goal: '未触碰目标' }
  const tree = current.render(queue)
  current.client.resetStateCalls()
  fieldInput(tree, '间隔（秒）').props.onChange({ target: { value: '120' } })
  // le useRef du harness est reconstruit à chaque render ; on rejoue le draft dans le même render, pour simuler la sauvegarde après une vraie saisie contrôlée.
  for (const call of current.client.stateCalls()) {
    if (call.index === 9 && call.next && typeof call.next === 'object') Object.assign(queue[9], call.next)
  }
  await one(saveBar(tree), (node) => node.type === 'button' && text(node) === '保存', 'bouton sauvegarder manquant').props.onClick()
  const writes = requests.filter((request) => request.url.endsWith('/watch') && request.init.method === 'POST')
  assert.equal(writes.length, 1)
  // watchKind fait partie des clés de localisation (il décide du préfixe `pr:` de l’id côté serveur) ; le contrôle en édition n’est pas rendu, donc il doit être transmis inconditionnellement.
  assert.deepEqual(JSON.parse(writes[0].init.body), { repo: 'a/b', sessionId: SESSION_ID, watchKind: 'issue', intervalSec: 120 })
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
  await one(formRoot(tree), (node) => node.type === 'button' && text(node) === '添加到当前会话', 'bouton ajouter manquant').props.onClick()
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
