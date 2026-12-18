import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import { deskQueue, walk, watcher } from './fixtures/panel-harness.mjs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
const HOST = Object.freeze({
  Modal: 'dsh-host-modal',
  Toast: 'dsh-host-toast',
  Button: 'dsh-host-button',
  Input: 'dsh-host-input',
  Switch: 'dsh-host-switch',
  SegmentedTabs: 'dsh-host-segmented-tabs',
  Tag: 'dsh-host-tag',
  StateDot: 'dsh-host-state-dot',
  Pill: 'dsh-host-pill',
  DisclosureRow: 'dsh-host-disclosure-row',
  IconWarningOutlineMedium: 'dsh-host-warning-icon',
})
const MAIN_TABS = Object.freeze([
  ['overview', 'Vue d’ensemble'],
  ['judge', 'Décisions'],
  ['trigger', 'Déclencheurs'],
  ['settings', 'Réglages'],
])
const UPDATE = Object.freeze({
  current: '0.9.270',
  latest: '0.9.271',
  hasUpdate: true,
  command: 'dsh plugin --profile <profil> add dsh-session-superagent@0.9.271',
})
const RECEIPT = Object.freeze({
  installedVersion: '0.9.271',
  runningVersion: '0.9.270',
  needsReload: true,
})
const UNKNOWN_HINT = 'Résultat inconnu. Vérifiez à nouveau la version installée et celle en cours d’exécution (installed/running), puis confirmez manuellement'
const UNKNOWN_RECEIPT = Object.freeze({
  installedVersion: 'Inconnu',
  runningVersion: 'Inconnu',
  needsReload: null,
  resultUnknown: true,
})

function response(body, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
}

// Exécute le vrai UMD tout en injectant des primitives hôte identifiables ; le state setter enregistre et conserve la dernière valeur.
function loadClient(options = {}) {
  let mod = null
  const timers = []
  const stateCalls = []
  const effects = []
  const hooks = { queue: [], index: 0 }
  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { mod = value } },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { clipboard: { writeText: options.writeText || (async () => {}) } },
    fetch: options.fetch || (async () => response({ watchers: [] })),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn, ms) => {
      const id = timers.length + 1
      timers.push({ id, fn, ms })
      return id
    },
    clearTimeout: (id) => {
      const index = timers.findIndex((timer) => timer.id === id)
      if (index >= 0) timers.splice(index, 1)
    },
    queueMicrotask: (fn) => fn(),
    console,
  }
  vm.createContext(sandbox)
  // N’expose les véritables contrôles partagés que lorsque des tests ciblés le demandent explicitement ; le fichier de production et la logique de branches restent inchangés, seuls des points de capture de test sont ajoutés.
  let source = SOURCE
  if (options.captureBtn) {
    source = source.replace('    const UpdateButton = hostButton || Btn', '    window.__BtnForTest = Btn\n    const UpdateButton = hostButton || Btn')
    assert.notEqual(source, SOURCE, 'Doit capturer le vrai Btn, pas une copie manuscrite en test')
  }
  if (options.captureInput) {
    const before = source
    source = source.replace('    function Toggle({', '    window.__InputForTest = Input\n    function Toggle({')
    assert.notEqual(source, before, 'Doit capturer le vrai Input, pas une copie manuscrite en test')
  }
  if (options.captureToggle) {
    const before = source
    source = source.replace('    function StateDot({', '    window.__ToggleForTest = Toggle\n    function StateDot({')
    assert.notEqual(source, before, 'Doit capturer le vrai Toggle, pas une copie manuscrite en test')
  }
  if (options.captureTag) {
    const before = source
    source = source.replace('    function Tag({', '    window.__TagForTest = Tag\n    function Tag({')
    assert.notEqual(source, before, 'Doit capturer le vrai Tag, pas une copie manuscrite en test')
  }
  if (options.captureStateDot) {
    const before = source
    source = source.replace('    function StateDot({', '    window.__StateDotForTest = StateDot\n    function StateDot({')
    assert.notEqual(source, before, 'Doit capturer le vrai StateDot, pas une copie manuscrite en test')
  }
  if (options.capturePill) {
    const before = source
    // issue 157 : le commentaire d'en-tête de SegmentedControl a changé (plus de délégation
    // à l'hôte — choix unique de formulaire = groupe radio nommé). L'ancre suit le nouveau
    // en-tête ; elle doit rester une insertion AVANT le commentaire, pas une copie du composant.
    source = source.replace('    /** SegmentedControl : choix unique', '    window.__PillForTest = Pill\n    /** SegmentedControl : choix unique')
    assert.notEqual(source, before, 'Doit capturer le vrai Pill, pas une copie manuscrite en test')
  }
  if (options.captureCollapsibleList) {
    const before = source
    source = source.replace('    function CollapsibleList(', '    window.__CollapsibleListForTest = CollapsibleList\n    function CollapsibleList(')
    assert.notEqual(source, before, 'Doit capturer le vrai CollapsibleList, pas une copie manuscrite en test')
  }
  vm.runInContext(source, sandbox)
  assert.ok(mod, 'client.js doit appeler __ModuleLoader__.load')

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const { key, ref, ...rest } = props || {}
      const node = {
        type,
        props: { ...rest, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) },
      }
      if (key !== undefined) node.key = key
      if (ref !== undefined) node.ref = ref
      return node
    },
    isValidElement: (value) => Boolean(value && typeof value === 'object' && 'type' in value),
    memo: (fn) => fn,
    useState(initial) {
      const index = hooks.index
      const value = index < hooks.queue.length
        ? hooks.queue[index]
        : (typeof initial === 'function' ? initial() : initial)
      hooks.queue[index] = value
      hooks.index += 1
      const setter = (next) => {
        const resolved = typeof next === 'function' ? next(hooks.queue[index]) : next
        hooks.queue[index] = resolved
        stateCalls.push({ index, next: resolved })
      }
      return [value, setter]
    },
    useEffect(create, deps) { effects.push({ create, deps }) },
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  }

  const registrations = []
  const services = {
    layout: { selectPanel() {} },
    sidebarRight: { openTab() {} },
    sidebarRightTabs: { register() { return () => {} } },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: { s1: { title: 'Session du projet' } } }) }, refresh: async () => {} },
  }
  const ctx = {
    effect: (fn) => fn(),
    get: (name) => services[name],
    slots: {
      inject: (_name, fn) => fn(),
      register(opts, Component) {
        registrations.push({ opts, Component })
        return () => {}
      },
    },
  }
  mod.factory((name) => {
    if (name === 'react') return React
    if (name === PRIMITIVES_MODULE) {
      if (options.primitives === undefined) throw new Error('MODULE_NOT_FOUND: ' + name)
      return options.primitives
    }
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)

  const render = (registration, queue, props = {}) => {
    hooks.queue = [...(queue || [])]
    hooks.index = 0
    const tree = registration.Component(props)
    Object.defineProperty(tree, '__panelVerify', {
      enumerable: false,
      value: () => assert.equal(hooks.queue.length, hooks.index, 'La file useState doit être entièrement alignée par position'),
    })
    return tree
  }
  return {
    registrations,
    render,
    timers,
    effects,
    Btn: sandbox.window.__BtnForTest,
    Input: sandbox.window.__InputForTest,
    Toggle: sandbox.window.__ToggleForTest,
    Tag: sandbox.window.__TagForTest,
    StateDot: sandbox.window.__StateDotForTest,
    Pill: sandbox.window.__PillForTest,
    CollapsibleList: sandbox.window.__CollapsibleListForTest,
    stateCalls: () => stateCalls,
    resetStateCalls: () => { stateCalls.length = 0 },
  }
}

function snapshot() {
  return {
    loading: false,
    error: null,
    body: {
      sessionGoal: null,
      sessionTitle: 'update UI',
      credentials: { token: 'configured', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: {},
      watchers: [],
    },
  }
}

function updateQueue() {
  // Ce test ne dépend que des 22 premiers slots racine du panneau principal (jusqu’à settingsSection). La 0.10.13 a ajouté
  // à la fin le « brouillon de nom d’onglet », donc la position de ConfirmButton est passée d’« après updateResult »
  // à « après updateResult / tabNameDraft / gitlabToken » — voir [...base, X, null, '', open, busy] dans les cas ci-dessous (#29).
  // Ne pas découper le fixture commun : éviter que d’autres tâches, en ajoutant des positions à la file partagée, ne changent ici les positions de open/busy.
  const queue = deskQueue(snapshot(), null, {}, 'settings', '', false, UPDATE).slice(0, 22)
  queue[7] = null
  queue[14] = 'update'
  return queue
}

function deskOf(client, props = {}) {
  if (props.sessionId) {
    return client.registrations.find((item) => item.opts.name === 'sidebar.right.pane.tab' && item.opts.key === 'dsh-session-superagent/session')
  }
  return client.registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
}

function nodesOf(client, queue, props = {}) {
  return walk(client.render(deskOf(client, props), queue, props))
}

function nodeText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  return nodeText(node.props?.children || [])
}

function textOf(nodes) {
  return nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' | ')
}

function one(items, message) {
  assert.equal(items.length, 1, message + ' ; obtenu ' + items.length)
  return items[0]
}

function controls(nodes, label) {
  return nodes.filter((node) => (node.type === 'button' || node.type === HOST.Button) && nodeText(node) === label)
}

function control(nodes, label) {
  return one(controls(nodes, label), 'Bouton unique « ' + label + ' » introuvable')
}

function hostModal(nodes) {
  return one(nodes.filter((node) => node.type === HOST.Modal), 'DSH Modal unique manquant')
}

function localModal(nodes) {
  return one(nodes.filter((node) => node.type === 'div'
    && String(node.props?.className || '').split(/\s+/).includes('dt-modal')), 'Modal local unique manquant')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function postsOf(calls) {
  return calls.filter(([, init]) => init?.method === 'POST')
}

function pathnameOf(url) {
  return new URL(String(url), 'http://fixture.local').pathname
}

function isStateUrl(url) {
  return pathnameOf(url).endsWith('/state')
}

function hookIndexes(base) {
  // base = deskQueue tronqué à 22 slots ; les slots racine suivants sont
  // updateResult / tabNameDraft / gitlabToken (#29, ajouté en fin de file des
  // useState), puis ConfirmButton open / busy. D'où +3/+4 et non +2/+3.
  return { result: base.length, open: base.length + 3, busy: base.length + 4 }
}

test('Les variants officiels de Btn : primary/ghost/outline/toolbar tous délégués, props préservées telles quelles et link sans mapping inventé', () => {
  const client = loadClient({ primitives: HOST, captureBtn: true })
  assert.equal(typeof client.Btn, 'function')
  const onClick = () => {}
  const ref = { current: null }
  const icon = { type: 'svg', props: { children: [] } }
  for (const variant of ['primary', 'ghost', 'outline', 'toolbar']) {
    const node = client.Btn({
      variant, size: 'sm', icon, children: 'Enregistrer l’objectif',
      className: 'dt-btn-busy dt-danger business', type: 'submit', ref, key: variant + '-save',
      disabled: true, 'aria-label': 'Enregistrer l’objectif', 'aria-busy': 'true', onClick,
    })
    assert.equal(node.type, HOST.Button, variant + ' doit déléguer au DSH Button')
    assert.equal(node.props.variant, variant)
    assert.equal(node.props.size, 'sm')
    assert.equal(node.props.type, 'submit', variant + ' : le type=submit explicite doit primer sur le button par défaut')
    assert.strictEqual(node.ref, ref, variant + ' : la ref du DSH forwardRef doit rester dans element.ref')
    assert.equal(node.key, variant + '-save')
    assert.equal(node.props.key, undefined, variant + ' : la key ne doit pas être réécrite dans les props')
    assert.strictEqual(node.props.icon, icon)
    assert.strictEqual(node.props.onClick, onClick)
    assert.equal(node.props.disabled, true)
    assert.equal(node.props['aria-label'], 'Enregistrer l’objectif')
    assert.equal(node.props['aria-busy'], 'true')
    assert.equal(node.props.className, 'dt-btn-busy dt-danger business')
    assert.ok(!hasClass(node, 'dt-btn') && !hasClass(node, 'dt-btn-' + variant) && !hasClass(node, 'dt-btn-sm'),
      variant + ' : le chemin hôte ne doit pas réintroduire l’ancien CSS variant/size')
    assert.deepEqual(node.props.children, ['Enregistrer l’objectif'], variant + ' : l’icon est confiée à l’hôte, ne pas dupliquer l’ancienne structure de span')
  }

  const defaults = client.Btn({ children: 'Bouton par défaut' })
  assert.equal(defaults.type, HOST.Button)
  assert.equal(defaults.props.variant, 'ghost', 'Le variant par défaut doit s’aligner sur le ghost officiel')
  assert.equal(defaults.props.size, 'md', 'La taille par défaut doit s’aligner sur le md officiel')
  assert.equal(defaults.props.type, 'button')

  const link = client.Btn({ variant: 'link', size: 'sm', icon, children: 'Voir la règle suggérée', className: 'business' })
  assert.equal(link.type, 'button', 'L’officiel n’a pas de link : doit conserver l’ancien DOM au lieu d’être mappé en toolbar/ghost')
  assert.equal(link.props.type, 'button')
  assert.ok(hasClass(link, 'dt-btn') && hasClass(link, 'dt-btn-link') && hasClass(link, 'dt-btn-sm'))
  assert.ok(hasClass(link, 'business'))
  assert.equal(link.props.children[0].props.className, 'dt-btn-icon')
})

test('Seul le bouton DSH à contour reçoit le réglage de couleur du plugin, sans remplacer la classe native', () => {
  const client = loadClient({ primitives: HOST, captureBtn: true })
  for (const variant of ['primary', 'ghost', 'outline', 'toolbar', 'link']) {
    const { props } = client.Btn({ variant, className: 'commande', children: 'Contrôler' })
    assert.equal(props['data-sa-outline'], variant === 'outline' ? '' : undefined)
    if (variant !== 'link') assert.equal(props.className, 'commande')
    assert.equal(props.style, undefined)
  }
  const fallback = loadClient({ primitives: {}, captureBtn: true })
  const { props } = fallback.Btn({ variant: 'outline', children: 'Contrôler' })
  assert.equal(props['data-sa-outline'], undefined)
  assert.ok(props.className.split(' ').includes('dt-btn-outline'))
})

test('Btn tous variants : sur un ancien hôte sans Button ou sans primitives entiers, repli complet sur l’ancien DOM et les props', () => {
  for (const primitives of [undefined, {}]) {
    const client = loadClient({ primitives, captureBtn: true })
    const onClick = () => {}
    const ref = { current: null }
    const icon = { type: 'svg', props: { children: [] } }
    for (const variant of ['primary', 'ghost', 'outline', 'toolbar', 'link']) {
      const node = client.Btn({
        variant, size: 'sm', icon, children: 'Confirmer la suppression',
        className: 'dt-btn-busy dt-danger', type: 'submit', ref, key: variant + '-confirm',
        disabled: true, 'aria-label': 'Confirmer la suppression', 'aria-busy': 'true', onClick,
      })
      assert.equal(node.type, 'button', variant + ' : sans Button, doit revenir au button natif')
      assert.equal(node.props.type, 'submit')
      assert.strictEqual(node.ref, ref)
      assert.equal(node.key, variant + '-confirm')
      assert.equal(node.props.key, undefined)
      assert.strictEqual(node.props.onClick, onClick)
      assert.equal(node.props.disabled, true)
      assert.equal(node.props['aria-label'], 'Confirmer la suppression')
      assert.equal(node.props['aria-busy'], 'true')
      for (const name of ['dt-btn', 'dt-btn-' + variant, 'dt-btn-sm', 'dt-btn-busy', 'dt-danger']) {
        assert.ok(hasClass(node, name), variant + ' : class manquante en repli : ' + name)
      }
      assert.equal(node.props.children[0].props.className, 'dt-btn-icon')
      assert.strictEqual(node.props.children[0].props.children[0], icon)
      assert.equal(node.props.children[1], 'Confirmer la suppression')
    }
  }
})

test('Délégation officielle d’Input : password/search/number, édition contrôlée, icon et ref tous transmis sans double wrapper', () => {
  const client = loadClient({ primitives: HOST, captureInput: true })
  assert.equal(typeof client.Input, 'function')
  const icon = { type: 'svg', props: { children: [] } }
  for (const [type, value] of [['password', 'secret'], ['search', 'alice'], ['number', '60']]) {
    const changes = []
    const onChange = (event) => changes.push(event.target.value)
    const ref = { current: null }
    const numeric = type === 'number' ? { min: 30, max: 3600, step: 1 } : {}
    const node = client.Input({
      type, value, onChange, ...numeric, icon, ref, key: type + '-input', className: 'business',
      placeholder: type + ' exemple', 'aria-label': type + ' champ', 'aria-describedby': type + '-hint',
      disabled: type === 'password', required: true,
    })
    assert.equal(node.type, HOST.Input, type + ' doit déléguer directement au DSH Input')
    assert.equal(node.props.type, type)
    assert.equal(node.props.value, value, type + ' doit conserver une value contrôlée')
    assert.strictEqual(node.props.onChange, onChange)
    assert.equal(node.props.placeholder, type + ' exemple')
    assert.equal(node.props['aria-label'], type + ' champ')
    assert.equal(node.props['aria-describedby'], type + '-hint')
    assert.equal(node.props.disabled, type === 'password')
    assert.equal(node.props.required, true)
    assert.strictEqual(node.props.icon, icon, 'L’icon ne peut être confiée qu’à l’officiel, la couche d’adaptation ne doit pas la redessiner')
    assert.strictEqual(node.ref, ref, 'La ref doit être confiée au forwardRef officiel')
    assert.equal(node.key, type + '-input')
    assert.equal(node.props.className, 'dt-input business', 'Le wrapper officiel conserve à la fois la classe métier et les classes de mise en page existantes')
    assert.deepEqual(node.props.children, [], 'Le chemin officiel ne doit plus emballer de span local ni d’input natif')
    if (type === 'number') {
      assert.equal(node.props.min, 30)
      assert.equal(node.props.max, 3600)
      assert.equal(node.props.step, 1)
    }
    node.props.onChange({ target: { value: 'next-' + type } })
    assert.deepEqual(changes, ['next-' + type], type + ' : l’onChange contrôlé doit rester directement atteignable')
  }
})

test('Repli d’Input : sans export ou sans primitives entiers, conserve span.dt-input, l’icon unique, les attributs natifs et la ref', () => {
  const scenarios = [undefined, {}, { ...HOST, Input: undefined }]
  const icon = { type: 'svg', props: { children: [] } }
  for (const primitives of scenarios) {
    const client = loadClient({ primitives, captureInput: true })
    for (const [type, value] of [['password', 'secret'], ['search', 'alice'], ['number', '60']]) {
      const onChange = () => {}
      const ref = { current: null }
      const numeric = type === 'number' ? { min: 30, max: 3600, step: 1 } : {}
      const wrapper = client.Input({
        type, value, onChange, ...numeric, icon, ref, key: type + '-fallback', className: 'business',
        placeholder: type + ' exemple', 'aria-label': type + ' champ', disabled: true, required: true,
      })
      assert.equal(wrapper.type, 'span')
      assert.equal(wrapper.props.className, 'dt-input')
      assert.equal(wrapper.props.children.length, 2, 'Le repli doit avoir exactement deux enfants : l’icon et l’input')
      const [iconNode, input] = wrapper.props.children
      assert.equal(iconNode.type, 'span')
      assert.equal(iconNode.props.className, 'dt-input-icon')
      assert.strictEqual(iconNode.props.children[0], icon)
      assert.equal(input.type, 'input')
      assert.equal(input.props.type, type)
      assert.equal(input.props.value, value)
      assert.strictEqual(input.props.onChange, onChange)
      assert.equal(input.props.placeholder, type + ' exemple')
      assert.equal(input.props['aria-label'], type + ' champ')
      assert.equal(input.props.disabled, true)
      assert.equal(input.props.required, true)
      assert.equal(input.props.className, 'business', 'En repli, la className métier reste posée sur l’input selon le contrat d’origine')
      assert.strictEqual(input.ref, ref, 'La ref en repli doit se poser sur le vrai input natif')
      assert.equal(input.key, type + '-fallback')
      if (type === 'number') {
        assert.equal(input.props.min, 30)
        assert.equal(input.props.max, 3600)
        assert.equal(input.props.step, 1)
      }
    }
    const withoutIcon = client.Input({ value: '', onChange() {} })
    assert.equal(withoutIcon.props.children.length, 1)
    assert.equal(withoutIcon.props.children[0].type, 'input')
  }
})

test('Vraie surface d’appel d’Input : recherche, repo/goal/nombre, édition en ligne et identifiants tous délégués, textarea/time non migrés', () => {
  const client = loadClient({ primitives: HOST })
  const empty = snapshot()

  const searchQueue = deskQueue(empty, null, {}, 'overview', 'alice')
  const searchNodes = nodesOf(client, searchQueue)
  const search = one(searchNodes.filter((node) => node.type === HOST.Input), 'La vue d’ensemble n’a pas d’Input de recherche officiel unique')
  assert.equal(search.props.value, 'alice')
  assert.equal(search.props.placeholder, 'Rechercher')
  assert.equal(search.props['aria-label'], 'Rechercher par dépôt, numéro ou titre')
  assert.ok(hasClass(search, 'dt-input'), 'La mise en page de la recherche repose toujours sur le wrapper.dt-input')
  client.resetStateCalls()
  search.props.onChange({ target: { value: 'bob' } })
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 10).map((call) => call.next), ['bob'])

  const createQueue = deskQueue(empty, null, {}, 'trigger')
  createQueue[3] = { ...createQueue[3], repo: 'acme/widgets', goal: 'Corriger le ticket', intervalSec: '90' }
  const createNodes = nodesOf(client, createQueue, { sessionId: 's1' })
  const createInputs = createNodes.filter((node) => node.type === HOST.Input)
  const repo = one(createInputs.filter((node) => node.props.value === 'acme/widgets'), 'Le formulaire de suivi n’a pas d’Input repo')
  const goal = one(createInputs.filter((node) => node.props.value === 'Corriger le ticket'), 'Le formulaire de suivi n’a pas d’Input goal')
  const interval = one(createInputs.filter((node) => node.props.value === '90'), 'Le formulaire de suivi n’a pas d’Input interval')
  assert.equal(repo.props.required, true)
  assert.equal(repo.props.disabled, false)
  assert.equal(repo.props.placeholder, 'Adresse du dépôt')
  assert.equal(goal.props.type, 'text')
  assert.equal(interval.props.type, 'number')
  assert.equal(interval.props.min, 30)
  assert.equal(interval.props.max, 3600)
  assert.equal(interval.props.step, 1)
  assert.equal(interval.props.required, true)
  assert.equal(interval.props.disabled, false)
  assert.equal(createNodes.filter((node) => node.type === 'input' && node.props.type === 'time').length, 2,
    'Les deux time input de HoursField n’appartiennent pas à l’Input partagé et doivent garder l’implémentation d’origine')
  assert.equal(createNodes.filter((node) => node.type === 'input'
    && ['text', 'password', 'search', 'number'].includes(node.props.type)).length, 0,
  'Le chemin hôte officiel ne doit plus contenir d’input natif local de l’Input partagé')

  const editState = snapshot()
  editState.body.watchers = [watcher('a/b', { id: 'a/b#s1', sessionId: 's1' })]
  const editQueue = deskQueue(editState, 'a/b#s1', { intervalSec: '120' })
  const editNodes = nodesOf(client, editQueue)
  const editInterval = one(editNodes.filter((node) => node.type === HOST.Input
    && node.props.type === 'number' && node.props.value === '120'), 'L’édition en ligne n’a pas d’Input numérique contrôlé')
  assert.equal(editInterval.props.min, 30)
  assert.equal(editInterval.props.max, 3600)
  assert.equal(typeof editInterval.props.onChange, 'function')

  const credsQueue = deskQueue(empty, null, {}, 'settings')
  credsQueue[14] = 'creds'
  credsQueue[4] = 'github-secret'
  credsQueue[19] = 'D:/gh-config'
  credsQueue[20] = 'gitee-secret'
  const credsNodes = nodesOf(client, credsQueue)
  const credsInputs = credsNodes.filter((node) => node.type === HOST.Input && node.props['aria-label'] !== 'Rechercher par dépôt, numéro ou titre')
  assert.equal(credsInputs.length, 4, 'Hors la recherche en haut, les quatre champs Token/Gitee/GitLab/ghDir doivent tous être délégués (#29 ajoute GitLab)')
  for (const value of ['github-secret', 'gitee-secret']) {
    const password = one(credsInputs.filter((node) => node.props.value === value), 'Input mot de passe manquant ' + value)
    assert.equal(password.props.type, 'password')
    assert.equal(typeof password.props.onChange, 'function')
  }
  const ghDir = one(credsInputs.filter((node) => node.props.value === 'D:/gh-config'), 'Input ghDir manquant')
  assert.equal(ghDir.props.placeholder, 'Chemin absolu (laisser vide pour conserver le compte actuel ; par défaut, celui de l’hôte)')
  assert.equal(typeof ghDir.props.onChange, 'function')

  const goalQueue = deskQueue(empty, null, {}, 'settings')
  goalQueue[14] = 'goal'
  goalQueue[5] = 'Objectif initial'
  const goalNodes = nodesOf(client, goalQueue, { sessionId: 's1' })
  const textarea = one(goalNodes.filter((node) => node.type === 'textarea'), 'Le goal de session doit conserver sa textarea')
  assert.equal(textarea.props.value, 'Objectif initial')
  assert.equal(goalNodes.filter((node) => node.type === HOST.Input && node.props['aria-label'] !== 'Rechercher par dépôt, numéro ou titre').length, 0,
    'Hors la recherche en haut, la textarea du goal de session ne doit pas être remplacée par un Input')
})

test('Délégation officielle de Toggle : props contrôlées/title transmises directement, id conservé par un span sans style', () => {
  const client = loadClient({ primitives: HOST, captureToggle: true })
  assert.equal(typeof client.Toggle, 'function')
  const changes = []
  const onChange = (next) => changes.push(next)
  const wrapper = client.Toggle({
    id: 'watcher-new-observe', checked: true, onChange,
    label: 'Observation seule', disabled: true, title: 'Enregistrement',
  })
  assert.equal(wrapper.type, 'span', 'Quand l’officiel ne prend pas l’id, seul un wrapper minimal peut être ajouté')
  assert.equal(wrapper.props.id, 'watcher-new-observe')
  assert.equal(wrapper.props.className, undefined, 'Le wrapper d’id ne doit pas introduire d’ancienne classe de thème ni de nouveau visuel')
  assert.equal(wrapper.props.role, undefined, 'Le wrapper ne doit pas spolier la sémantique switch de l’officiel')
  assert.equal(wrapper.props.children.length, 1)
  const control = wrapper.props.children[0]
  assert.equal(control.type, HOST.Switch, 'Avec un export officiel, doit déléguer directement au DSH Switch')
  assert.equal(control.props.checked, true)
  assert.strictEqual(control.props.onChange, onChange, 'Le rappel onChange(next) ne doit pas être remplacé par la couche d’adaptation d’événements')
  assert.equal(control.props.label, 'Observation seule')
  assert.equal(control.props.disabled, true)
  assert.equal(control.props.title, 'Enregistrement')
  assert.equal(control.props.id, undefined, 'Le Switch officiel n’a pas d’API id : ne pas feindre une transmission')
  assert.equal(control.props.className, undefined, 'Ne doit pas recoller dt-switch au thème officiel')
  assert.equal(control.props.onClick, undefined, 'Le clic et le calcul de next appartiennent au composant officiel')
  control.props.onChange(false)
  assert.deepEqual(changes, [false])

  const direct = client.Toggle({ checked: false, onChange, label: 'Priorité aux éléments rouverts' })
  assert.equal(direct.type, HOST.Switch, 'Sans id, aucun wrapper n’est nécessaire')
  assert.equal(direct.props.checked, false)
  assert.equal(direct.props.disabled, undefined)
})

test('Repli de Toggle : sans export ou sans primitives entiers, conserve button+thumb, id/aria/title et next', () => {
  const scenarios = [undefined, {}, { ...HOST, Switch: undefined }]
  for (const primitives of scenarios) {
    const client = loadClient({ primitives, captureToggle: true })
    for (const checked of [false, true]) {
      const changes = []
      const node = client.Toggle({
        id: 'watcher-edit-isolated', checked, onChange: (next) => changes.push(next),
        label: 'Exécution isolée', disabled: checked, title: 'Détails sur l’isolation',
      })
      assert.equal(node.type, 'button')
      assert.equal(node.props.id, 'watcher-edit-isolated')
      assert.equal(node.props.type, 'button')
      assert.equal(node.props.role, 'switch')
      assert.equal(node.props['aria-checked'], checked)
      assert.equal(node.props['aria-label'], 'Exécution isolée')
      assert.equal(node.props.disabled, checked)
      assert.equal(node.props.title, 'Détails sur l’isolation')
      assert.ok(hasClass(node, 'dt-switch'))
      assert.equal(node.props.children.length, 1)
      assert.equal(node.props.children[0].type, 'span')
      assert.ok(hasClass(node.props.children[0], 'dt-switch-thumb'))
      node.props.onClick()
      assert.deepEqual(changes, [!checked], 'Le repli doit émettre next selon le checked actuel')
    }
  }
})

test('Vraie surface d’appel de Toggle : tous les interrupteurs ordinaires et de priorité des formulaires de suivi et d’édition en ligne sont délégués, sans changement d’écriture métier', () => {
  const client = loadClient({ primitives: HOST })
  const state = snapshot()
  state.body.watchers = [watcher('a/b', {
    id: 'a/b#s1', sessionId: 's1', observe: true,
    filters: { onlyAssigned: false },
    priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
  })]
  const createQueue = deskQueue(state, null, {}, 'trigger')
  createQueue[3] = { ...createQueue[3], repo: 'acme/widgets', observe: true }
  const scenarios = [
    ['Nouveau suivi', createQueue, 3, 'watcher-new'],
    ['Édition en ligne', deskQueue(state, 'a/b#s1'), 9, 'watcher-edit-' + encodeURIComponent('a/b#s1')],
  ]
  for (const [name, queue, stateIndex, idPrefix] of scenarios) {
    const nodes = nodesOf(client, queue, { sessionId: 's1' })
    const normals = [
      ['onlyAssigned', 'Éléments attribués uniquement', false],
      ['onlyNewComments', 'Nouveaux commentaires uniquement', false],
      ['observe', 'Observation seule', true],
      ['isolated', 'Exécution isolée', false],
    ]
    for (const [key, label, checked] of normals) {
      const control = one(nodes.filter((node) => node.type === HOST.Switch && node.props.label === label),
        name + ' : interrupteur officiel manquant ' + label)
      assert.equal(control.props.checked, checked, name + ' : checked erroné ' + label)
      assert.equal(control.props.disabled, false)
      assert.equal(control.props.className, undefined, name + ' : le chemin officiel ne doit pas porter l’ancien dt-switch')
      const wrapper = one(nodes.filter((node) => node.type === 'span' && node.props.id === idPrefix + '-' + key),
        name + ' : wrapper d’id manquant ' + key)
      assert.deepEqual(wrapper.props.children, [control], name + ' : le wrapper d’id doit envelopper uniquement le Switch officiel correspondant')
      assert.equal(wrapper.props.className, undefined)
    }
    assert.equal(nodes.filter((node) => node.type === 'button' && node.props.role === 'switch').length, 0,
      name + ' : le chemin officiel ne doit plus rendre de button.dt-switch local')

    client.resetStateCalls()
    one(nodes.filter((node) => node.type === HOST.Switch && node.props.label === 'Éléments attribués uniquement'),
      name + ' : le « Éléments attribués uniquement » unique est manquant').props.onChange(true)
    assert.ok(client.stateCalls().some((call) => call.index === stateIndex && call.next?.onlyAssigned === true),
      name + ' : le next d’un Switch ordinaire doit réécrire l’emplacement de formulaire existant')

    const advanced = one(nodes.filter((node) => hasClass(node, 'dt-disclosure-row') && nodeText(node).includes('Réglages avancés')),
      name + ' : déclencheur « Réglages avancés » manquant')
    client.resetStateCalls()
    advanced.props.onClick()
    const openedQueue = [...queue]
    for (const call of client.stateCalls()) openedQueue[call.index] = call.next
    const opened = nodesOf(client, openedQueue, { sessionId: 's1' })
    const priorities = [
      ['priorityReopened', 'Priorité aux éléments rouverts', true],
      ['priorityComments', 'Priorité aux commentaires', true],
      ['priorityLabels', 'Priorité aux éléments étiquetés', true],
      ['priorityUnassigned', 'Priorité aux éléments non attribués', false],
      ['priorityStale', 'Priorité aux éléments en attente', false],
    ]
    for (const [key, label, checked] of priorities) {
      const control = one(opened.filter((node) => node.type === HOST.Switch && node.props.label === label),
        name + ' : interrupteur officiel de priorité manquant ' + label)
      assert.equal(control.props.checked, checked, name + ' : checked de priorité erroné ' + label)
      assert.equal(control.props.disabled, false)
      const wrapper = one(opened.filter((node) => node.type === 'span' && node.props.id === idPrefix + '-' + key),
        name + ' : wrapper d’id de priorité manquant ' + key)
      assert.deepEqual(wrapper.props.children, [control])
    }
    assert.equal(opened.filter((node) => node.type === HOST.Switch).length, 9,
      name + ' : les deux surfaces d’appel Toggle doivent totaliser 4 ordinaires + 5 priorités')
    assert.equal(new Set(opened.filter((node) => node.type === 'span' && String(node.props.id || '').startsWith(idPrefix + '-'))
      .map((node) => node.props.id)).size, 9, name + ' : les 9 ids d’interrupteurs doivent être uniques')

    client.resetStateCalls()
    one(opened.filter((node) => node.type === HOST.Switch && node.props.label === 'Priorité aux éléments rouverts'),
      name + ' : le « Priorité aux éléments rouverts » unique est manquant').props.onChange(false)
    assert.ok(client.stateCalls().some((call) => call.index === stateIndex && call.next?.priorityReopened === false),
      name + ' : le Switch de priorité doit toujours réécrire l’état métier existant par key,next')
  }
})

test('Délégation officielle de Tag : tone/children/className transmis directement, title conservé par un wrapper sans style', () => {
  const client = loadClient({ primitives: HOST, captureTag: true })
  assert.equal(typeof client.Tag, 'function')
  for (const tone of ['outline', 'solid', 'neutral', 'quiet', 'success', 'info', 'warning', 'danger']) {
    const node = client.Tag({ tone, className: 'business', children: 'Étiquette ' + tone })
    assert.equal(node.type, HOST.Tag, tone + ' doit déléguer au DSH Tag')
    assert.equal(node.props.tone, tone)
    assert.equal(node.props.className, 'business')
    assert.equal(node.props.title, undefined, tone + ' : l’officiel ne prend pas title, ne pas feindre la transmission')
    assert.equal(node.props['data-tone'], undefined, tone + ' : data-tone appartient au composant officiel lui-même')
    assert.deepEqual(node.props.children, ['Étiquette ' + tone])
    assert.ok(!hasClass(node, 'dt-tag'), tone + ' : le chemin officiel ne doit pas réinjecter l’ancien thème dt-tag')
  }
  const defaults = client.Tag({ children: 'Étiquette par défaut' })
  assert.equal(defaults.type, HOST.Tag)
  assert.equal(defaults.props.tone, 'outline')

  const titled = client.Tag({ tone: 'outline', title: 'Hors plage active : les éléments sont conservés sans réveiller la session', children: 'hors plage active' })
  assert.equal(titled.type, 'span', 'Avec title, seul un wrapper minimal est ajouté')
  assert.equal(titled.props.title, 'Hors plage active : les éléments sont conservés sans réveiller la session')
  assert.equal(titled.props.className, undefined, 'Le wrapper de title ne doit pas introduire de nouveau visuel')
  assert.equal(titled.props.children.length, 1)
  const official = titled.props.children[0]
  assert.equal(official.type, HOST.Tag)
  assert.equal(official.props.tone, 'outline')
  assert.equal(official.props.title, undefined)
  assert.deepEqual(official.props.children, ['hors plage active'])
})

test('Repli de Tag : sans export ou sans primitives entiers, conserve dt-tag, title/tone/children et la className métier', () => {
  for (const primitives of [undefined, {}, { ...HOST, Tag: undefined }]) {
    const client = loadClient({ primitives, captureTag: true })
    for (const tone of ['outline', 'quiet', 'success', 'warning', 'danger']) {
      const node = client.Tag({ tone, title: 'Conseil ' + tone, className: 'business', children: 'Étiquette ' + tone })
      assert.equal(node.type, 'span')
      assert.ok(hasClass(node, 'dt-tag'))
      assert.ok(hasClass(node, 'business'))
      assert.equal(node.props['data-tone'], tone)
      assert.equal(node.props.title, 'Conseil ' + tone)
      assert.deepEqual(node.props.children, ['Étiquette ' + tone])
    }
  }
})

test('Délégation officielle de StateDot : done/warning/ongoing/error/idle, size et className dt-dot transmis tels quels', () => {
  const client = loadClient({ primitives: HOST, captureStateDot: true })
  assert.equal(typeof client.StateDot, 'function')
  for (const state of ['done', 'warning', 'ongoing', 'error', 'idle']) {
    const node = client.StateDot({ state, size: 12, className: 'dt-dot business' })
    assert.equal(node.type, HOST.StateDot, state + ' doit déléguer au DSH StateDot')
    assert.equal(node.props.state, state, state + ' : ne pas inventer ou réécrire l’état')
    assert.equal(node.props.size, 12)
    assert.equal(node.props.className, 'dt-dot business')
    assert.equal(node.props['data-state'], undefined, state + ' : data-state appartient au composant officiel lui-même')
    assert.deepEqual(node.props.children, [])
  }
  const defaults = client.StateDot({ state: 'done', className: 'dt-dot' })
  assert.equal(defaults.props.size, undefined, 'Sans size fournie, conserve la valeur par défaut officielle')
})

test('Repli de StateDot : sans export ou sans primitives entiers, conserve les quatre états, dt-dot et le spinner ongoing', () => {
  for (const primitives of [undefined, {}, { ...HOST, StateDot: undefined }]) {
    const client = loadClient({ primitives, captureStateDot: true })
    for (const state of ['done', 'warning', 'error', 'idle']) {
      const node = client.StateDot({ state, className: 'dt-dot business' })
      assert.equal(node.type, 'span')
      assert.ok(hasClass(node, 'dt-state-dot'))
      assert.ok(hasClass(node, 'dt-dot'))
      assert.ok(hasClass(node, 'business'))
      assert.equal(node.props['data-state'], state)
      assert.equal(node.props['aria-hidden'], 'true')
    }
    const ongoing = client.StateDot({ state: 'ongoing', size: 16, className: 'dt-dot' })
    assert.equal(ongoing.type, 'svg')
    assert.ok(hasClass(ongoing, 'dt-spinner'))
    assert.ok(hasClass(ongoing, 'dt-dot'), 'Le repli ongoing non plus ne doit pas perdre la className de l’appelant')
    assert.equal(ongoing.props['data-state'], 'ongoing')
    assert.equal(ongoing.props.width, 16)
    assert.equal(ongoing.props.height, 16)
    assert.equal(ongoing.props.viewBox, '0 0 24 24')
    assert.equal(ongoing.props['aria-hidden'], 'true')
  }
})

test('Tag et StateDot sans export ne se gênent pas mutuellement : chacun replie, l’autre délègue toujours à l’officiel', () => {
  const withoutTag = loadClient({ primitives: { ...HOST, Tag: undefined }, captureTag: true, captureStateDot: true })
  assert.equal(withoutTag.Tag({ children: 'Étiquette locale' }).type, 'span')
  assert.equal(withoutTag.StateDot({ state: 'done', className: 'dt-dot' }).type, HOST.StateDot)

  const withoutDot = loadClient({ primitives: { ...HOST, StateDot: undefined }, captureTag: true, captureStateDot: true })
  assert.equal(withoutDot.Tag({ tone: 'success', children: 'Étiquette DSH' }).type, HOST.Tag)
  const fallbackDot = withoutDot.StateDot({ state: 'idle', className: 'dt-dot' })
  assert.equal(fallbackDot.type, 'span')
  assert.equal(fallbackDot.props['data-state'], 'idle')
  assert.ok(hasClass(fallbackDot, 'dt-dot'))
})

const COLLAPSIBLE_ITEMS = Object.freeze([
  '#7 Mise à jour des dépendances — Robot : 0123456789abcdefghijklmnopqrstuvwxyz',
  '#8 Brouillon — Brouillon PR',
])

function renderCollapsible(client, open) {
  return client.render({
    Component: client.CollapsibleList,
    opts: { id: 'collapsible-list-test' },
  }, [open], { title: 'Voir les éléments filtrés', items: COLLAPSIBLE_ITEMS })
}

function collapsibleRow(nodes) {
  return one(nodes.filter((node) => hasClass(node, 'dt-disclosure-row')), 'Ligne locale de CollapsibleList unique manquante')
}

test('Délégation officielle de CollapsibleList : ligne entière dépliable, compteur dans le titre, résumé replié et liste ul tous conservés', () => {
  const client = loadClient({ primitives: HOST, captureCollapsibleList: true })
  assert.equal(typeof client.CollapsibleList, 'function')
  const closed = renderCollapsible(client, false)
  assert.equal(closed.type, HOST.DisclosureRow, 'Avec un export officiel, doit déléguer directement, sans rendre d’abord le DisclosureRow local')
  assert.equal(closed.props.title, 'Voir les éléments filtrés (2)')
  assert.equal(closed.props.open, false)
  assert.equal(closed.props.expandable, true)
  assert.equal(closed.props.expandOnRowClick, true)
  assert.equal(typeof closed.props.onToggle, 'function')
  assert.equal(closed.props.bodyId, undefined, 'L’officiel ne prend pas bodyId : ne pas feindre le paramètre de liaison de zone avancée')
  assert.equal(closed.props['aria-controls'], undefined)
  assert.equal(closed.props.keepContentWhenOpen, undefined, 'Après ouverture, le résumé est déchargé par défaut côté officiel')
  assert.equal(closed.props.onClick, undefined, 'Le clic et le clavier doivent être confiés à l’implémentation officielle sur toute la ligne')
  assert.equal(closed.props.onKeyDown, undefined)

  const summary = closed.props.collapsedContent
  assert.equal(summary.type, 'span')
  assert.ok(hasClass(summary, 'dt-hint'))
  assert.equal(nodeText(summary), ' · ' + COLLAPSIBLE_ITEMS[0].slice(0, 39) + '…')
  assert.equal(nodeText(summary).slice(3).length, 40, 'Le résumé, hors séparateur, conserve 40 caractères y compris les points de suspension')
  const list = one(closed.props.children.filter((node) => node.type === 'ul'), 'Pas d’ul unique dans les children officiels')
  assert.ok(hasClass(list, 'dt-plain-list'))
  assert.deepEqual(list.props.children.map((node) => node.type), ['li', 'li'])
  assert.deepEqual(list.props.children.map(nodeText), COLLAPSIBLE_ITEMS)

  client.resetStateCalls()
  closed.props.onToggle()
  assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[0, true]], 'L’onToggle officiel doit ouvrir l’emplacement d’état d’origine')
  const opened = renderCollapsible(client, true)
  assert.equal(opened.type, HOST.DisclosureRow)
  assert.equal(opened.props.open, true)
  assert.equal(opened.props.expandable, true)
  assert.equal(opened.props.expandOnRowClick, true)
  client.resetStateCalls()
  opened.props.onToggle()
  assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[0, false]], 'Un second onToggle doit refermer')
})

test('Repli de CollapsibleList : sans export ou sans primitives entiers, conserve la structure locale, le résumé et la liste sémantique', () => {
  for (const primitives of [undefined, {}, { ...HOST, DisclosureRow: undefined }]) {
    const client = loadClient({ primitives, captureCollapsibleList: true })
    const closed = walk(renderCollapsible(client, false))
    const closedRow = collapsibleRow(closed)
    assert.equal(closedRow.props.role, 'button')
    assert.equal(closedRow.props.tabIndex, 0, 'La ligne en repli doit rester dans l’ordre Tab du clavier')
    assert.equal(closedRow.props['aria-expanded'], false)
    assert.equal(closedRow.props['aria-controls'], undefined, 'La liste de filtre ordinaire ne fabrique pas de liaison body')
    assert.ok(nodeText(closedRow).includes('Voir les éléments filtrés (2)'))
    assert.ok(nodeText(closedRow).includes('(2) · ' + COLLAPSIBLE_ITEMS[0].slice(0, 39) + '…'))
    assert.equal(closed.filter((node) => node.type === 'ul' && hasClass(node, 'dt-plain-list')).length, 0,
      'Repliée, l’ul n’est pas monté')

    const opened = walk(renderCollapsible(client, true))
    const openedRow = collapsibleRow(opened)
    assert.equal(openedRow.props['aria-expanded'], true)
    assert.ok(!nodeText(openedRow).includes(COLLAPSIBLE_ITEMS[0].slice(0, 39)), 'Après ouverture, le résumé doit être déchargé')
    const list = one(opened.filter((node) => node.type === 'ul' && hasClass(node, 'dt-plain-list')), 'Ouverte, pas d’ul unique')
    assert.deepEqual(list.props.children.map((node) => node.type), ['li', 'li'])
    assert.deepEqual(list.props.children.map(nodeText), COLLAPSIBLE_ITEMS)
  }
})

test('Repli de CollapsibleList clavier et clic : click/Enter/Space ouvrent et ferment sans perdre le point de focus', () => {
  for (const primitives of [undefined, {}, { ...HOST, DisclosureRow: undefined }]) {
    const client = loadClient({ primitives, captureCollapsibleList: true })
    client.resetStateCalls()
    collapsibleRow(walk(renderCollapsible(client, false))).props.onClick()
    assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[0, true]], 'click doit ouvrir')

    client.resetStateCalls()
    const openedRow = collapsibleRow(walk(renderCollapsible(client, true)))
    assert.equal(openedRow.props.tabIndex, 0)
    let enterPrevented = 0
    openedRow.props.onKeyDown({ key: 'Enter', preventDefault: () => { enterPrevented += 1 } })
    assert.equal(enterPrevented, 1)
    assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[0, false]], 'Enter doit refermer')

    client.resetStateCalls()
    const closedRow = collapsibleRow(walk(renderCollapsible(client, false)))
    assert.equal(closedRow.props.tabIndex, 0)
    let spacePrevented = 0
    closedRow.props.onKeyDown({ key: ' ', preventDefault: () => { spacePrevented += 1 } })
    assert.equal(spacePrevented, 1)
    assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[0, true]], 'Space doit ouvrir')
  }
})

test('Le seul point d’appel métier de CollapsibleList délègue à l’officiel, les sections extensibles des formulaires utilisent DisclosureRow', () => {
  assert.equal([...SOURCE.matchAll(/h\(CollapsibleList,/g)].length, 1, 'Le point d’appel métier de la liste de filtre ne doit pas être ajouté ni retiré')
  // 0.10.5 G3 : l’« avancé » de la carte de règle « gate » de la page réglages a aussi besoin d’aria-controls (le CollapsibleRow officiel ne le prend pas),
  // Le formulaire de surveillance du dépôt ajoute les filtres détaillés et la simulation.
  assert.equal([...SOURCE.matchAll(/h\(DisclosureRow,/g)].length, 4,
    'Les deux formulaires de suivi, les règles de validation et l’objectif de session utilisent DisclosureRow avec aria-controls')

  const client = loadClient({ primitives: HOST })
  const state = snapshot()
  state.body.watchers = [watcher('a/b', {
    id: 'a/b#s1', sessionId: 's1', filteredLog: [
      { number: 7, title: 'Mise à jour des dépendances', reason: 'Robot' },
      { number: 8, title: 'Brouillon', reason: 'Brouillon PR' },
    ],
  })]
  const overview = nodesOf(client, deskQueue(state))
  const official = one(overview.filter((node) => node.type === HOST.DisclosureRow), 'La vue d’ensemble n’a pas de CollapsibleList officiel unique')
  assert.equal(official.props.title, 'Voir les éléments filtrés (2)')
  assert.equal(official.props.expandable, true)
  assert.equal(official.props.expandOnRowClick, true)

  const trigger = nodesOf(client, deskQueue(state, null, {}, 'trigger'), { sessionId: 's1' })
  assert.equal(trigger.filter((node) => node.type === HOST.DisclosureRow).length, 0,
    'La zone avancée de WatcherForm ne doit pas emprunter par erreur le composant officiel qui ne prend pas en charge aria-controls')
  const advanced = one(trigger.filter((node) => hasClass(node, 'dt-disclosure-row') && nodeText(node).includes('Réglages avancés')),
    'Le formulaire de suivi n’a pas de zone avancée locale')
  assert.equal(advanced.props['aria-controls'], 'watcher-new-advanced-body')
  assert.equal(advanced.props['aria-expanded'], false)
})

test('Zone avancée de WatcherForm : bodyId unique en création/édition, liaison aria-controls et ouverture/fermeture Enter/Space sans toucher au brouillon', () => {
  const client = loadClient({ primitives: HOST })
  const state = snapshot()
  state.body.watchers = [watcher('a/b', { id: 'a/b#s1', sessionId: 's1' })]
  const scenarios = [
    ['Nouveau suivi', deskQueue(state, null, {}, 'trigger'), 3, 'watcher-new'],
    ['Édition en ligne', deskQueue(state, 'a/b#s1'), 9, 'watcher-edit-' + encodeURIComponent('a/b#s1')],
  ]
  const expandedBodyIds = []
  for (const [name, queue, draftIndex, idPrefix] of scenarios) {
    const bodyId = idPrefix + '-advanced-body'
    const advancedOf = (nodes) => one(nodes.filter((node) => hasClass(node, 'dt-disclosure-row') && nodeText(node).includes('Réglages avancés')),
      name + ' : déclencheur « Réglages avancés » manquant')
    const applyStateCalls = (base) => {
      const next = [...base]
      const calls = client.stateCalls()
      assert.equal(calls.length, 1, name + ' : une operation clavier dans la zone avancée ne bascule qu’un seul état open')
      for (const call of calls) next[call.index] = call.next
      assert.strictEqual(next[draftIndex], base[draftIndex], name + ' : l’ouverture/fermeture ne doit pas réécrire le brouillon du formulaire')
      return next
    }

    const closed = nodesOf(client, queue, { sessionId: 's1' })
    const closedRow = advancedOf(closed)
    assert.equal(closedRow.props['aria-expanded'], false, name + ' : repliée par défaut')
    assert.equal(closedRow.props['aria-controls'], bodyId, name + ' : repliée, le trigger doit aussi déclarer l’id du body contrôlé')
    assert.equal(closed.filter((node) => node.props?.id === bodyId).length, 0, name + ' : repliée, le body n’est pas monté')
    assert.ok(nodeText(closedRow).includes('Limites, priorités et conservation des espaces isolés'), name + ' : le résumé replié doit être conservé')

    client.resetStateCalls()
    let prevented = 0
    closedRow.props.onKeyDown({ key: 'Enter', preventDefault: () => { prevented += 1 } })
    assert.equal(prevented, 1, name + ' : Enter doit empêcher le comportement par défaut')
    assert.equal(client.stateCalls()[0].next, true, name + ' : Enter doit ouvrir')
    const openedQueue = applyStateCalls(queue)
    const opened = nodesOf(client, openedQueue, { sessionId: 's1' })
    const openedRow = advancedOf(opened)
    assert.equal(openedRow.props['aria-expanded'], true)
    assert.equal(openedRow.props['aria-controls'], bodyId, name + ' : après ouverture, aria-controls doit rester stable')
    const body = one(opened.filter((node) => node.props?.id === bodyId), name + ' : le body ouvert doit porter l’id visé par aria-controls')
    assert.ok(hasClass(body, 'dt-disclosure-body'), name + ' : l’id doit se poser sur le vrai body de zone avancée, pas sur un conteneur supplémentaire')
    assert.ok(!nodeText(openedRow).includes('Limites, priorités et conservation des espaces isolés'), name + ' : après ouverture, le résumé replié doit être déchargé')
    expandedBodyIds.push(body.props.id)

    client.resetStateCalls()
    openedRow.props.onKeyDown({ key: ' ', preventDefault: () => { prevented += 1 } })
    assert.equal(prevented, 2, name + ' : Space doit empêcher le comportement par défaut')
    assert.equal(client.stateCalls()[0].next, false, name + ' : Space doit refermer')
    const restoredQueue = applyStateCalls(openedQueue)
    const restored = nodesOf(client, restoredQueue, { sessionId: 's1' })
    const restoredRow = advancedOf(restored)
    assert.equal(restoredRow.props['aria-expanded'], false, name + ' : après fermeture, aria-expanded revient à false')
    assert.equal(restoredRow.props['aria-controls'], bodyId, name + ' : après fermeture, la déclaration de liaison est conservée')
    assert.equal(restored.filter((node) => node.props?.id === bodyId).length, 0, name + ' : après fermeture, le body est déchargé')
    assert.ok(nodeText(restoredRow).includes('Limites, priorités et conservation des espaces isolés'), name + ' : après fermeture, le résumé revient')
  }
  assert.equal(new Set(expandedBodyIds).size, scenarios.length, 'Les bodyId de la création et de l’édition ouvertes sur la même page ne doivent pas entrer en collision')
})

test('Les 8 scénarios Btn primary directs existants sont tous délégués ; le ghost du SaveBar délègue aussi', () => {
  const client = loadClient({ primitives: HOST })
  const empty = snapshot()
  let delegated = 0
  const primary = (label, queue, props = {}) => {
    const nodes = nodesOf(client, queue, props)
    const node = control(nodes, label)
    assert.equal(node.type, HOST.Button, label + ' doit déléguer au DSH Button')
    assert.equal(node.props.variant, 'primary')
    assert.ok(!hasClass(node, 'dt-btn') && !hasClass(node, 'dt-btn-primary'), label + ' ne doit pas porter l’ancien CSS primary')
    delegated += 1
    return node
  }

  const onboarding = primary('Ajouter mon premier suivi', deskQueue(empty))
  assert.equal(onboarding.props.type, 'button')
  assert.equal(onboarding.props.size, 'md')
  assert.ok(onboarding.props.icon)
  assert.equal(typeof onboarding.props.onClick, 'function')

  const judgeEmpty = primary('Ajouter le premier suivi', deskQueue(empty, null, {}, 'judge'))
  assert.equal(judgeEmpty.props.size, 'sm')

  const blankCreate = primary('Ajouter à la session actuelle', deskQueue(empty, null, {}, 'trigger'), { sessionId: 's1' })
  assert.equal(blankCreate.props.type, 'submit')
  assert.equal(blankCreate.props.disabled, true)
  assert.equal(blankCreate.props['aria-label'], 'Ajouter à la session actuelle')
  assert.ok(blankCreate.props.icon)

  const dirty = deskQueue(empty, null, {}, 'trigger')
  dirty[3] = { ...dirty[3], repo: 'acme/widgets' }
  const save = primary('Ajouter à la session actuelle', dirty, { sessionId: 's1' })
  assert.equal(save.props.type, 'submit')
  assert.equal(save.props.size, 'sm')
  assert.equal(save.props.disabled, false)
  const discard = control(nodesOf(client, dirty, { sessionId: 's1' }), 'Abandonner')
  assert.equal(discard.type, HOST.Button, 'Le ghost du SaveBar doit déléguer au DSH Button')
  assert.equal(discard.props.variant, 'ghost')
  assert.equal(discard.props.size, 'sm')
  assert.equal(typeof discard.props.onClick, 'function')
  assert.ok(!hasClass(discard, 'dt-btn') && !hasClass(discard, 'dt-btn-ghost') && !hasClass(discard, 'dt-btn-sm'))

  const creds = deskQueue(empty, null, {}, 'settings')
  creds[14] = 'creds'
  const saveCredentials = primary('Enregistrer les identifiants', creds)
  assert.equal(saveCredentials.props.type, 'button')
  assert.equal(typeof saveCredentials.props.onClick, 'function')

  const goal = deskQueue(empty, null, {}, 'settings')
  goal[14] = 'goal'
  const saveGoal = primary('Enregistrer l’objectif', goal, { sessionId: 's1' })
  assert.equal(saveGoal.props.disabled, false)
  assert.equal(typeof saveGoal.props.onClick, 'function')

  const failed = deskQueue({ ...empty, error: 'Failed to fetch' })
  assert.equal(typeof primary('Réessayer', failed).props.onClick, 'function')

  const rules = snapshot()
  rules.body.watchers = [watcher('a/b', { silentWakes: 3 })]
  const rulesQueue = deskQueue(rules)
  rulesQueue[11] = 'rules:a/b'
  const copyRules = primary('Copier la règle', rulesQueue)
  assert.equal(copyRules.props.size, 'sm')
  assert.equal(typeof copyRules.props.onClick, 'function')
  assert.equal(delegated, 8, 'Doit réellement rendre et valider les 8 scénarios primary directs')
})

test('Les scénarios ghost/outline ordinaires sont tous délégués ; le link métier conserve l’ancien variant et toutes les props', () => {
  const client = loadClient({ primitives: HOST })
  const state = snapshot()
  state.body.watchers = [watcher('a/b', {
    id: 'a/b#s1',
    lastError: 'API GitHub, EOF (nouvel essai automatique après interruption)',
    lastErrorKind: 'network',
  })]
  const overview = nodesOf(client, deskQueue(state))
  for (const [label, variant] of [['Vérifier maintenant', 'outline'], ['Suspendre', 'ghost'], ['Supprimer', 'ghost'], ['Réessayer maintenant', 'outline']]) {
    const node = control(overview, label)
    assert.equal(node.type, HOST.Button, label + ' doit déléguer au DSH Button')
    assert.equal(node.props.variant, variant)
    assert.equal(node.props.size, 'sm')
    assert.equal(node.props.type, 'button')
    assert.equal(node.props.disabled, undefined)
    assert.equal(node.props['aria-label'], label === 'Réessayer maintenant' || label === 'Supprimer' ? label : undefined)
    assert.equal(typeof node.props.onClick, 'function')
    assert.ok(!hasClass(node, 'dt-btn') && !hasClass(node, 'dt-btn-' + variant) && !hasClass(node, 'dt-btn-sm'),
      label + ' ne doit pas porter l’ancien CSS variant/size')
  }
  assert.ok(control(overview, 'Vérifier maintenant').props.icon, 'L’interrogation en ligne outline doit conserver son icon')
  assert.ok(control(overview, 'Suspendre').props.icon, 'La pause ghost doit conserver son icon')
  assert.ok(control(overview, 'Supprimer').props.icon, 'Le déclencheur de suppression ghost doit conserver son icon')
  assert.equal(control(overview, 'Supprimer').props['aria-haspopup'], 'dialog')

  const update = nodesOf(client, updateQueue())
  for (const [label, variant] of [['Copier la commande', 'ghost'], ['Relancer la vérification', 'ghost'], ['Copier le diagnostic', 'outline']]) {
    const node = control(update, label)
    assert.equal(node.type, HOST.Button, label + ' doit déléguer au DSH Button')
    assert.equal(node.props.variant, variant)
    assert.equal(node.props.size, 'sm')
    assert.equal(node.props.disabled, label === 'Relancer la vérification' ? false : undefined)
    assert.equal(typeof node.props.onClick, 'function')
  }

  const rules = snapshot()
  rules.body.watchers = [watcher('a/b', { silentWakes: 3 })]
  const link = control(nodesOf(client, deskQueue(rules)), 'Voir la règle suggérée')
  assert.equal(link.type, 'button', 'Le Button officiel n’a pas de link : ne pas inventer de mapping de variant')
  assert.equal(link.props.type, 'button')
  assert.equal(link.props['aria-label'], 'Voir la règle suggérée')
  assert.equal(typeof link.props.onClick, 'function')
  for (const name of ['dt-btn', 'dt-btn-link', 'dt-btn-sm']) assert.ok(hasClass(link, name), 'Au link, il manque l’ancienne class : ' + name)
})

test('La confirmation de suppression partagée conserve danger/busy/disabled/aria, la confirmation primary et l’annulation ghost délèguent toutes les deux', () => {
  const client = loadClient({ primitives: HOST })
  const state = snapshot()
  state.body.watchers = [watcher('a/b', { id: 'a/b#s1' })]
  const base = deskQueue(state)
  const opened = nodesOf(client, [...base, true, false])
  const footer = walk(hostModal(opened).props.footer)
  const cancel = control(footer, 'Annuler')
  assert.equal(cancel.type, HOST.Button)
  assert.equal(cancel.props.variant, 'ghost')
  assert.equal(cancel.props.size, 'md')
  assert.equal(typeof cancel.props.onClick, 'function')
  assert.ok(!hasClass(cancel, 'dt-btn') && !hasClass(cancel, 'dt-btn-ghost'))
  const confirm = control(footer, 'Confirmer la suppression')
  assert.equal(confirm.type, HOST.Button)
  assert.equal(confirm.props.type, 'button')
  assert.equal(confirm.props.size, 'md')
  assert.equal(confirm.props.disabled, false)
  assert.equal(confirm.props['aria-label'], 'Confirmer la suppression')
  assert.equal(confirm.props['aria-busy'], undefined)
  assert.equal(typeof confirm.props.onClick, 'function')
  assert.ok(hasClass(confirm, 'dt-danger'))
  assert.ok(!hasClass(confirm, 'dt-btn-busy'))

  const busyFooter = walk(hostModal(nodesOf(client, [...base, true, true])).props.footer)
  const busy = control(busyFooter, 'Confirmer la suppression')
  assert.equal(busy.type, HOST.Button)
  assert.equal(busy.props.disabled, true)
  assert.equal(busy.props['aria-busy'], 'true')
  assert.ok(hasClass(busy, 'dt-danger') && hasClass(busy, 'dt-btn-busy'))
})

test('hasUpdate affiche le bouton d’installation primary officiel ; le clic ne fait que confirmer, la copie de commande reste le vrai repli', async () => {
  const calls = []
  const clipboard = []
  const client = loadClient({
    primitives: HOST,
    writeText: async (text) => { clipboard.push(text) },
    fetch: async (...args) => { calls.push(args); return response({}) },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const closed = nodesOf(client, base)
  const trigger = control(closed, 'Installer la mise à jour')
  assert.equal(trigger.type, HOST.Button)
  assert.equal(trigger.props.variant, 'primary')
  assert.equal(trigger.props.size, 'sm')
  assert.equal(trigger.props['aria-haspopup'], 'dialog')
  assert.ok(textOf(closed).includes(UPDATE.command), 'Le texte de la commande doit être conservé')
  assert.equal(closed.filter((node) => node.type === HOST.Modal).length, 0)

  client.resetStateCalls()
  trigger.props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === hooks.open && call.next === true))
  assert.equal(postsOf(calls).length, 0, 'L’ouverture de la boîte de confirmation ne doit pas émettre de POST')

  const opened = nodesOf(client, [...base, null, null, '', true, false])
  const modal = hostModal(opened)
  assert.equal(modal.props.open, true)
  assert.equal(modal.props.title, 'Installer la mise à jour')
  for (const expected of ['0.9.270', '0.9.271', 'modifie la copie installée', 'la recharger pour activer la mise à jour', 'ne redémarrera pas automatiquement']) {
    assert.ok(modal.props.description.includes(expected), 'Description de confirmation manquante : ' + expected)
  }
  const footer = walk(modal.props.footer)
  control(footer, 'Annuler').props.onClick()
  modal.props.onClose()
  assert.equal(postsOf(calls).length, 0, 'L’annulation et onClose ne doivent pas émettre de POST')

  await control(closed, 'Copier la commande').props.onClick()
  assert.deepEqual(clipboard, [UPDATE.command])
  assert.equal(postsOf(calls).length, 0, 'La copie de commande ne doit pas se faire passer pour une installation')
})

test('POST différé occupé : l’annulation/onClose/les clics rapprochés ne ferment ni ne renvoient ; après succès, ne ferme qu’une fois et affiche le reçu', async () => {
  const calls = []
  let release
  const client = loadClient({
    primitives: HOST,
    fetch: (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') {
        return new Promise((resolve) => { release = () => resolve(response({ ok: true, ...RECEIPT })) })
      }
      return Promise.resolve(response({ ...UPDATE, hasUpdate: false }))
    },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const opened = nodesOf(client, [...base, null, null, '', true, false])
  const openedModal = hostModal(opened)
  const openedFooter = walk(openedModal.props.footer)
  const confirm = control(openedFooter, 'Confirmer l’installation')
  const pendingCancel = control(openedFooter, 'Annuler')

  client.resetStateCalls()
  const first = confirm.props.onClick()
  assert.equal(await confirm.props.onClick(), false, 'Le second clic rapproché doit être bloqué par le busyRef synchrone')
  assert.equal(pendingCancel.props.onClick(), false, 'Le gestionnaire d’annulation doit être bloqué par le même busyRef synchrone')
  assert.equal(openedModal.props.onClose(), false, 'L’onClose partagé par le masque/Escape/fermeture doit être gardé')
  assert.equal(postsOf(calls).length, 1)
  assert.equal(postsOf(calls)[0][0], '/session-superagent/update')
  assert.deepEqual(JSON.parse(postsOf(calls)[0][1].body), { version: '0.9.271' })
  assert.ok(client.stateCalls().some((call) => call.index === hooks.busy && call.next === true))
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 0, 'Ne pas rafraîchir avant la fin du POST')

  const busyTree = nodesOf(client, [...base, null, null, '', true, true])
  const busyModal = hostModal(busyTree)
  const busyFooter = walk(busyModal.props.footer)
  const cancel = control(busyFooter, 'Annuler')
  const busy = control(busyFooter, 'Confirmer l’installation')
  assert.equal(cancel.props.disabled, true, 'Pendant l’installation occupée, le bouton d’annulation doit être disabled')
  assert.equal(busy.props.disabled, true)
  assert.equal(busy.props['aria-busy'], 'true')
  assert.ok(hasClass(busy, 'dt-btn-busy'))
  assert.ok(textOf(busyTree).includes('Installation en cours. Vous pourrez fermer cette fenêtre une fois l’installation terminée.'), 'La Modal doit afficher en permanence l’invite busy ; obtenu : ' + textOf(busyTree))
  assert.equal(cancel.props.onClick(), false, 'L’annulation pendant le rendu busy reste gardée')
  assert.equal(busyModal.props.onClose(), false, 'onClose pendant le rendu busy reste gardé')
  assert.equal(postsOf(calls).length, 1)
  assert.equal(client.stateCalls().some((call) => call.index === hooks.open && call.next === false), false,
    'Aucun chemin de fermeture ne doit fermer la Modal tant que le POST est pending')

  release()
  assert.equal(await first, true)
  assert.equal(postsOf(calls).length, 1)
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 1)
  assert.equal(client.stateCalls().filter((call) => call.index === hooks.open && call.next === false).length, 1,
    'Le succès doit contourner le busy guard et ne fermer qu’une seule fois')
  assert.ok(client.stateCalls().some((call) => call.index === hooks.busy && call.next === false))
  const receiptCall = one(client.stateCalls().filter((call) => call.index === hooks.result), 'State de reçu d’installation manquant')
  assert.deepEqual({ ...receiptCall.next }, RECEIPT)

  const finalQueue = updateQueue()
  finalQueue[12] = { ...UPDATE, hasUpdate: false }
  const finalText = textOf(nodesOf(client, [...finalQueue, RECEIPT]))
  for (const expected of ['Mise à jour installée, en attente du rechargement', 'installedVersion', '0.9.271', 'runningVersion', '0.9.270']) {
    assert.ok(finalText.includes(expected), 'Reçu de succès manquant : ' + expected)
  }
})

test('Le reçu de succès remplace le vrai GET hasUpdate:true : en attente de rechargement sans proposer une réinstallation, sans prétendre que la nouvelle version tourne', async () => {
  // Le vrai serveur compare toujours latest à runningVersion ; quand la copie installée est déjà à latest, le GET renvoie quand même hasUpdate:true.
  const refreshed = { ...UPDATE, hasUpdate: true }
  const calls = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      calls.push([url, init])
      return init?.method === 'POST' ? response({ ok: true, ...RECEIPT }) : response(refreshed)
    },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const opened = nodesOf(client, [...base, null, null, '', true, false])
  client.resetStateCalls()
  assert.equal(await control(walk(hostModal(opened).props.footer), 'Confirmer l’installation').props.onClick(), true)

  const receiptCall = one(client.stateCalls().filter((call) => call.index === hooks.result), 'State de reçu d’installation manquant')
  assert.deepEqual({ ...receiptCall.next }, RECEIPT)
  assert.equal(client.stateCalls().some((call) => call.index === hooks.result && call.next === null), false,
    'Le rafraîchissement forcé après installation doit conserver le reçu qui vient d’être écrit')
  const updateCall = client.stateCalls().filter((call) => call.index === 12).at(-1)
  assert.deepEqual({ ...updateCall.next }, refreshed)
  const toastCall = client.stateCalls().filter((call) => call.index === 7 && call.next?.tone === 'success').at(-1)
  assert.ok(toastCall, 'Le succès doit passer par le Toast')
  assert.ok(toastCall.next.text.includes('(installedVersion) : 0.9.271'))
  assert.ok(toastCall.next.text.includes('runningVersion 0.9.270'))
  assert.ok(toastCall.next.text.includes('Rechargez l’application hôte pour activer la mise à jour'))
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 1)
  const actionCalls = calls.filter(([url]) => !url.startsWith('/session-superagent/client-note'))
  assert.ok(actionCalls.every(([url]) => url.startsWith('/session-superagent/update')), 'Hors sonde de chargement, aucun appel de redémarrage ni d’autre interface d’exécution : ' + actionCalls.map(([url]) => url).join(', '))

  const finalQueue = updateQueue()
  finalQueue[12] = refreshed
  const finalNodes = nodesOf(client, [...finalQueue, RECEIPT])
  const finalText = textOf(finalNodes)
  for (const expected of ['Mise à jour installée, en attente du rechargement', 'installedVersion', '0.9.271', 'runningVersion', '0.9.270', 'needsReload', 'true · Rechargez l’application hôte pour activer la mise à jour']) {
    assert.ok(finalText.includes(expected), 'Section de succès manquante : ' + expected)
  }
  assert.equal(controls(finalNodes, 'Installer la mise à jour').length, 0, 'Quand la latest est installée et le rechargement attendu, le bouton de réinstallation doit être masqué')
  assert.ok(control(finalNodes, 'Copier la commande'), 'Le repli de commande manuelle ne doit pas être masqué avec le bouton d’installation')
  assert.ok(!finalText.includes('La nouvelle version est en cours d’exécution'), 'Tant que runningVersion n’a pas changé, ne pas prétendre que la nouvelle version tourne')

  const installedOverview = updateQueue()
  installedOverview[1] = 'overview'
  installedOverview[12] = refreshed
  const overviewNodes = nodesOf(client, [...installedOverview, RECEIPT])
  assert.equal(controls(overviewNodes, 'Voir la mise à jour').length, 0, 'En attente de rechargement, le haut ne donne plus d’entrée de réinstallation')
  assert.ok(!textOf(overviewNodes).includes('Nouvelle version :'), 'En attente de rechargement, le haut ne signale plus à tort une nouvelle version')

  const noReload = { ...RECEIPT, runningVersion: '0.9.271', needsReload: false }
  const noReloadQueue = updateQueue()
  noReloadQueue[12] = refreshed
  const noReloadText = textOf(nodesOf(client, [...noReloadQueue, noReload]))
  assert.ok(noReloadText.includes('false · Aucun rechargement nécessaire pour le moment'))
  assert.ok(noReloadText.includes('runningVersion') && noReloadText.includes('0.9.271'))
  assert.ok(!noReloadText.includes('La nouvelle version est en cours d’exécution'), 'L’interface n’infère pas d’état d’exécution supplémentaire sur la simple égalité des versions')
})

test('Non installé, autre version installée ou needsReload=false : le bouton d’installation et l’invite en haut restent affichés selon le GET', () => {
  const client = loadClient({ primitives: HOST })
  const scenarios = [
    ['Non installé', null],
    ['Autre version installée', { ...RECEIPT, installedVersion: '0.9.270' }],
    ['Rechargement non nécessaire', { ...RECEIPT, needsReload: false }],
  ]
  for (const [name, receipt] of scenarios) {
    const settings = nodesOf(client, [...updateQueue(), receipt])
    assert.ok(control(settings, 'Installer la mise à jour'), name + ' : ne doit pas masquer le bouton d’installation')
    assert.ok(!textOf(settings).includes('Mise à jour installée, en attente du rechargement'), name + ' : ne doit pas feindre l’attente de rechargement')

    const overviewQueue = updateQueue()
    overviewQueue[1] = 'overview'
    const overview = nodesOf(client, [...overviewQueue, receipt])
    assert.ok(control(overview, 'Voir la mise à jour'), name + ' : ne doit pas masquer l’entrée en haut')
    assert.ok(textOf(overview).includes('Nouvelle version : 0.9.271'), name + ' : le haut informe toujours selon le GET')
  }
})

test('La revérification manuelle efface l’ancien reçu d’installation ; l’entrée en haut s’appelle directement « Voir la mise à jour »', async () => {
  const client = loadClient({
    primitives: HOST,
    fetch: async () => response(UPDATE),
  })
  const base = updateQueue()
  const resultIndex = hookIndexes(base).result
  base[resultIndex] = RECEIPT
  const nodes = nodesOf(client, base)
  client.resetStateCalls()
  await control(nodes, 'Relancer la vérification').props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === resultIndex && call.next === null),
    'La vérification manuelle doit effacer l’ancien reçu, sans masquer le nouvel état hasUpdate')

  const overview = updateQueue()
  overview[1] = 'overview'
  const banner = control(nodesOf(client, overview), 'Voir la mise à jour')
  banner.props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === 14 && call.next === 'update'))
  assert.ok(client.stateCalls().some((call) => call.index === 1 && call.next === 'settings'))
})

test('Premier fetch reject du POST de mise à jour émis une seule fois : pas de discoverBase, update/commande conservés et résultat inconnu affiché', async () => {
  const calls = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') throw new Error('Réponse perdue')
      return response(UPDATE)
    },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const opened = nodesOf(client, [...base, null, null, '', true, false])
  client.resetStateCalls()
  assert.equal(await control(walk(hostModal(opened).props.footer), 'Confirmer l’installation').props.onClick(), false)
  assert.equal(postsOf(calls).length, 1, 'Un rejet de fetch ne doit pas rejouer le POST de mise à jour')
  assert.equal(calls.filter(([url]) => isStateUrl(url)).length, 0, 'Un échec du POST de mise à jour ne doit pas déclencher discoverBase')
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 0, 'Un résultat inconnu ne doit pas feindre un succès puis rafraîchir')
  assert.equal(client.stateCalls().filter((call) => call.index === 12).length, 0, 'L’échec doit conserver l’update courant')
  const resultCall = one(client.stateCalls().filter((call) => call.index === hooks.result), 'Reçu de résultat inconnu manquant')
  assert.deepEqual({ ...resultCall.next }, UNKNOWN_RECEIPT)

  const errorText = 'Installation de la mise à jour — ' + UNKNOWN_HINT + ' : Réponse perdue'
  assert.ok(client.stateCalls().some((call) => call.index === 2 && call.next?.text === errorText), 'Notice de Section « résultat inconnu » manquante')
  assert.ok(client.stateCalls().some((call) => call.index === 7 && call.next?.text === errorText && call.next?.tone === 'error'), 'Toast « résultat inconnu » manquant')
  assert.ok(!client.stateCalls().some((call) => call.index === hooks.open && call.next === false), 'Le résultat inconnu conserve la couche de confirmation')

  const visibleQueue = updateQueue()
  visibleQueue[2] = { ok: false, text: errorText }
  visibleQueue[7] = { id: 1, text: errorText, tone: 'error' }
  const visible = nodesOf(client, [...visibleQueue, UNKNOWN_RECEIPT, null, '', true, false])
  const text = textOf(visible)
  assert.ok(text.includes('0.9.270') && text.includes(UPDATE.command), 'Après un résultat inconnu, la version courante ou la commande de repli est perdue')
  assert.ok(text.includes(UNKNOWN_HINT), 'La Section doit afficher en permanence l’invite à revérifier installed/running')
  assert.ok(text.includes('Version installée (installedVersion)') && text.includes('Version en cours d’exécution (runningVersion)'))
  assert.ok(!text.includes('Installation terminée') && !text.includes('Non installée'), 'Un résultat inconnu ne doit pas s’écrire comme installation terminée ou non installée')
  assert.ok(control(visible, 'Copier la commande'))
  assert.equal(hostModal(visible).props.open, true)
})

test('POST de mise à jour en 404 émis une seule fois : même si discoverBase peut trouver un nouveau préfixe, pas de second update', async () => {
  const calls = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') {
        return calls.filter(([, options]) => options?.method === 'POST').length === 1
          ? response({ error: 'Ancien préfixe introuvable' }, false, 404)
          : response({ ok: true, ...RECEIPT })
      }
      if (isStateUrl(url)) {
        const base = pathnameOf(url).slice(0, -'/state'.length)
        return response({ routeBase: base, serverVersion: base.endsWith('/r2') ? '0.9.273' : '0.0.0' })
      }
      return response(UPDATE)
    },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const opened = nodesOf(client, [...base, null, null, '', true, false])
  client.resetStateCalls()
  assert.equal(await control(walk(hostModal(opened).props.footer), 'Confirmer l’installation').props.onClick(), false)
  assert.equal(postsOf(calls).length, 1, 'Un 404 ne doit pas rejouer le POST de mise à jour via discoverBase')
  assert.equal(calls.filter(([url]) => isStateUrl(url)).length, 0, 'Un 404 du POST de mise à jour ne doit pas déclencher discoverBase')
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 0)
  const resultCall = one(client.stateCalls().filter((call) => call.index === hooks.result), 'Reçu de résultat inconnu manquant sur 404')
  assert.deepEqual({ ...resultCall.next }, UNKNOWN_RECEIPT)
  const errorText = 'Installation de la mise à jour — ' + UNKNOWN_HINT + ' : Ancien préfixe introuvable'
  assert.ok(client.stateCalls().some((call) => call.index === 2 && call.next?.text === errorText))
  assert.ok(client.stateCalls().some((call) => call.index === 7 && call.next?.text === errorText && call.next?.tone === 'error'))
})

test('Le rejet de fetch et le 404 du GET réessaient quand même après discoverBase ; le cas spécial du POST de mise à jour ne change pas la régression en lecture seule', async () => {
  for (const failure of ['reject', '404']) {
    const calls = []
    const client = loadClient({
      primitives: HOST,
      fetch: async (url, init) => {
        calls.push([url, init])
        if (url.endsWith('/update?refresh=1')) {
          const attempts = calls.filter(([seen]) => seen.endsWith('/update?refresh=1')).length
          if (attempts === 1) {
            if (failure === 'reject') throw new Error('Coupure réseau initiale du GET')
            return response({ error: 'Ancien préfixe introuvable' }, false, 404)
          }
          return response(UPDATE)
        }
        if (isStateUrl(url)) {
          const base = pathnameOf(url).slice(0, -'/state'.length)
          return response({ routeBase: base, serverVersion: base.endsWith('/r2') ? '0.9.273' : '0.0.0' })
        }
        return response({})
      },
    })
    const nodes = nodesOf(client, updateQueue())
    assert.equal(await control(nodes, 'Relancer la vérification').props.onClick(), true, failure + ' : le GET doit réussir à réessayer')
    const updateCalls = calls.filter(([url]) => url.endsWith('/update?refresh=1'))
    assert.equal(updateCalls.length, 2, failure + ' : le GET doit réessayer une fois tel quel')
    assert.equal(updateCalls[0][0], '/session-superagent/update?refresh=1')
    assert.equal(updateCalls[1][0], '/session-superagent/r2/update?refresh=1', failure + ' : la réessai doit utiliser le nouveau préfixe découvert ; obtenu ' + updateCalls.map(([url]) => url).join(', '))
    assert.equal(calls.filter(([url]) => isStateUrl(url)).length, 8, failure + ' : le discoverBase complet doit être exécuté (préfixe par défaut + r2…r8)')
    assert.equal(postsOf(calls).length, 0)
    const updateCall = client.stateCalls().filter((call) => call.index === 12).at(-1)
    assert.deepEqual({ ...updateCall.next }, UPDATE)
  }
})

test('Un POST différé en échec conserve la version, la commande et l’erreur ; après la fin du busy, l’annulation et onClose redeviennent fermables', async () => {
  const calls = []
  let release
  const client = loadClient({
    primitives: HOST,
    fetch: (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') {
        return new Promise((resolve) => { release = () => resolve(response({ error: 'Disque en lecture seule' }, false, 500)) })
      }
      return Promise.resolve(response(UPDATE))
    },
  })
  const base = updateQueue()
  const hooks = hookIndexes(base)
  const opened = nodesOf(client, [...base, null, null, '', true, false])
  client.resetStateCalls()
  const pending = control(walk(hostModal(opened).props.footer), 'Confirmer l’installation').props.onClick()
  assert.equal(postsOf(calls).length, 1)
  assert.equal(client.stateCalls().some((call) => call.index === hooks.open && call.next === false), false,
    'Le différé ne doit pas se fermer avant la fin de l’échec')
  release()
  assert.equal(await pending, false)
  assert.equal(postsOf(calls).length, 1)
  assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 0, 'L’échec ne doit pas feindre un succès puis rafraîchir')
  assert.equal(client.stateCalls().filter((call) => call.index === 12).length, 0, 'L’échec ne doit pas écraser l’update courant')
  assert.equal(client.stateCalls().filter((call) => call.index === hooks.result).length, 0, 'L’échec ne doit pas écrire de reçu d’installation')
  assert.ok(!client.stateCalls().some((call) => call.index === hooks.open && call.next === false), 'L’échec conserve la couche de confirmation')
  assert.ok(client.stateCalls().some((call) => call.index === hooks.busy && call.next === false), 'Après l’échec, le busy doit être levé')

  const errorText = 'Échec de l’installation de la mise à jour : Disque en lecture seule'
  assert.ok(client.stateCalls().some((call) => call.index === 2 && call.next?.text === errorText), 'Notice de Section manquante')
  assert.ok(client.stateCalls().some((call) => call.index === 7 && call.next?.text === errorText && call.next?.tone === 'error'), 'Toast d’erreur manquant')

  const visibleQueue = updateQueue()
  visibleQueue[2] = { ok: false, text: errorText }
  visibleQueue[7] = { id: 1, text: errorText, tone: 'error' }
  const visible = nodesOf(client, [...visibleQueue, null, null, '', true, false])
  const text = textOf(visible)
  assert.ok(text.includes('0.9.270') && text.includes(UPDATE.command), 'Après l’échec, la version courante ou la commande de repli est perdue')
  assert.ok(text.includes(errorText), 'La Section doit conserver l’erreur')
  assert.ok(control(visible, 'Copier la commande'))
  const visibleModal = hostModal(visible)
  assert.equal(visibleModal.props.open, true)
  assert.equal(one(visible.filter((node) => node.type === HOST.Toast), 'Toast hôte visible manquant').props.text, errorText)
  assert.ok(!text.includes('La nouvelle version est en cours d’exécution'))

  client.resetStateCalls()
  const cancel = control(walk(visibleModal.props.footer), 'Annuler')
  assert.equal(cancel.props.disabled, false, 'Après l’échec, l’annulation doit redevenir disponible')
  assert.equal(cancel.props.onClick(), true)
  assert.equal(visibleModal.props.onClose(), true)
  assert.equal(client.stateCalls().filter((call) => call.index === hooks.open && call.next === false).length, 2,
    'Après l’échec, l’annulation et onClose doivent tous deux pouvoir fermer')
})

test('Sur un ancien hôte sans Button/Modal/Toast, le fallback local complet est conservé et la confirmation exécute toujours le même POST', async () => {
  for (const primitives of [undefined, {}]) {
    const calls = []
    const client = loadClient({
      primitives,
      fetch: async (url, init) => {
        calls.push([url, init])
        return init?.method === 'POST' ? response({ ok: true, ...RECEIPT }) : response({ ...UPDATE, hasUpdate: false })
      },
    })
    const base = updateQueue()
    const closed = nodesOf(client, base)
    const trigger = control(closed, 'Installer la mise à jour')
    assert.equal(trigger.type, 'button')
    assert.ok(hasClass(trigger, 'dt-btn-primary'))
    assert.ok(control(closed, 'Copier la commande'))
    assert.equal(closed.filter((node) => node.type === HOST.Button || node.type === HOST.Modal).length, 0)

    trigger.props.onClick()
    const opened = nodesOf(client, [...base, null, null, '', true, false])
    const modal = localModal(opened)
    assert.equal(modal.props.role, 'dialog')
    assert.ok(textOf(opened).includes('modifie la copie installée'))
    assert.equal(await control(opened, 'Confirmer l’installation').props.onClick(), true)
    assert.equal(postsOf(calls).length, 1)
    assert.deepEqual(JSON.parse(postsOf(calls)[0][1].body), { version: '0.9.271' })
    assert.equal(calls.filter(([url]) => url.endsWith('/update?refresh=1')).length, 1)
    assert.ok(client.stateCalls().some((call) => call.index === 7 && call.next?.tone === 'success'))
    assert.equal(opened.filter((node) => node.type === HOST.Button || node.type === HOST.Modal || node.type === HOST.Toast).length, 0)
  }
})

test('Le volet droit de session ne rend pas les onglets de section (à masquer même quand le SegmentedTabs hôte réel existe)', () => {
  // Régression : hidden ne s’appliquait qu’après la branche hôte. Quand hostSegmentedTabs existe sur la vraie machine, SegTabs
  // rend directement le composant officiel ; l’hôte ne connaît pas hidden, et le volet droit de 314 px remontait ses cinq onglets comme avant.
  const client = loadClient({ primitives: HOST })
  const session = nodesOf(client, deskQueue(snapshot()), { sessionId: 'session-a' })
  assert.equal(session.filter((node) => node.type === HOST.SegmentedTabs).length, 0,
    'Le volet droit de session ne doit pas rendre le SegmentedTabs officiel')
  assert.equal(session.filter((node) => node.props?.role === 'tablist').length, 0,
    'Le volet droit de session ne doit pas rendre de tablist local')
  // La page globale du volet gauche doit rester comme avant : ne pas faire disparaître le global pour masquer le volet droit.
  const global = nodesOf(client, deskQueue(snapshot()))
  assert.equal(global.filter((node) => node.type === HOST.SegmentedTabs).length, 1,
    'Le hub global doit conserver son SegmentedTabs officiel unique')
})

test('#155 : le panneau global garde la primitive native dans l\'arène étroite ; le volet de session n\'est pas modifié', () => {
  // Issue #155 : à 480 px de conteneur ou moins, les cinq onglets du panneau global
  // doivent pouvoir se répartir sur plusieurs lignes. La primitive native SegmentedTabs
  // est conservée (aucun prop de plus ne lui est passé) ; l'arène .dt-tabs-arena est le
  // conteneur de requête (container-type: inline-size) qui porte la règle étroite.
  const client = loadClient({ primitives: HOST })
  const global = nodesOf(client, deskQueue(snapshot()))
  const tabs = global.filter((node) => node.type === HOST.SegmentedTabs)
  assert.equal(tabs.length, 1, 'la primitive native SegmentedTabs est toujours utilisée')
  assert.equal(tabs[0].props.className, undefined, 'l\'arène n\'ajoute aucun className à la primitive native')
  const arenas = global.filter((node) => node.props && String(node.props.className || '').split(/\s+/).includes('dt-tabs-arena'))
  assert.equal(arenas.length, 1, 'la barre globale est enveloppée dans l\'arène étroite')
  assert.equal(arenas[0].props.children.length, 1, 'l\'arène ne contient que la barre d\'onglets')
  assert.equal(arenas[0].props.children[0].type, HOST.SegmentedTabs, 'l\'arène contient la primitive native')
  // Le volet de session ne passe jamais par l'arène (ses onglets sont masqués).
  const session = nodesOf(client, deskQueue(snapshot()), { sessionId: 'session-a' })
  assert.equal(session.filter((node) => node.type === HOST.SegmentedTabs).length, 0, 'volet de session : pas d\'onglets')
  assert.equal(session.filter((node) => node.props && String(node.props.className || '').includes('dt-tabs-arena')).length, 0,
    'volet de session : pas modifié par l\'arène étroite')
  // Le repli local (pas de primitive hôte) est aussi enveloppé — l'aperçu statique s'appuie dessus.
  const fallback = loadClient({ primitives: { ...HOST, SegmentedTabs: undefined } })
  const fallbackNodes = nodesOf(fallback, deskQueue(snapshot()))
  const fallbackArenas = fallbackNodes.filter((node) => node.props && String(node.props.className || '').split(/\s+/).includes('dt-tabs-arena'))
  assert.equal(fallbackArenas.length, 1, 'le repli local est aussi dans l\'arène')
  assert.ok(fallbackNodes.some((node) => node.props?.role === 'tablist'), 'le repli conserve son tablist')
})

test('Délégation officielle de SegTabs : quatre items avec id/panelId stables, panel courant unique et liaison inverse', () => {
  const client = loadClient({ primitives: HOST })
  for (const [value] of MAIN_TABS) {
    const nodes = nodesOf(client, deskQueue(snapshot(), null, {}, value))
    const tabs = one(nodes.filter((node) => node.type === HOST.SegmentedTabs), value + ' : SegmentedTabs officiel unique manquant')
    assert.equal(tabs.props.value, value)
    assert.equal(tabs.props.label, 'Rubriques de SuperAgent')
    assert.equal(tabs.props.items.length, 4)
    assert.equal(tabs.props.className, undefined, 'Le chemin officiel ne doit pas réinjecter l’ancien apparence dt-tabs')
    assert.equal(tabs.props.onKeyDown, undefined, 'Le chemin officiel ne doit pas accrocher de gestion clavier maison')
    assert.equal(nodes.filter((node) => node.props?.role === 'tablist').length, 0, 'Le chemin officiel ne doit plus rendre de tablist local')
    MAIN_TABS.forEach(([itemValue, itemLabel], index) => {
      const item = tabs.props.items[index]
      assert.equal(item.value, itemValue)
      assert.equal(item.label, itemLabel)
      assert.equal(item.id, 'sa-main-tab-' + itemValue)
      assert.equal(item.panelId, 'sa-main-panel-' + itemValue)
    })
    const panel = one(nodes.filter((node) => node.props?.role === 'tabpanel'), value + ' : seul le tabpanel courant peut être rendu')
    assert.equal(panel.props.id, 'sa-main-panel-' + value)
    assert.equal(panel.props['aria-labelledby'], 'sa-main-tab-' + value)
    assert.ok(hasClass(panel, 'dt-tabpanel'))
  }
})

test('Repli de SegTabs : sans export ou sans primitives, conserve l’ancien tablist, le tab stop unique et la liaison au panel', () => {
  const scenarios = [undefined, {}, { ...HOST, SegmentedTabs: undefined }]
  for (const primitives of scenarios) {
    const client = loadClient({ primitives })
    const nodes = nodesOf(client, deskQueue(snapshot(), null, {}, 'overview'))
    assert.equal(nodes.filter((node) => node.type === HOST.SegmentedTabs).length, 0)
    const tablist = one(nodes.filter((node) => node.props?.role === 'tablist'), 'Pas de tablist unique en repli')
    assert.ok(hasClass(tablist, 'dt-tabs'))
    assert.equal(tablist.props['aria-label'], 'Rubriques de SuperAgent')
    assert.equal(tablist.props.style.gridTemplateColumns, 'repeat(4, minmax(0, 1fr))')
    assert.equal(typeof tablist.props.onKeyDown, 'function')
    const tabs = nodes.filter((node) => node.type === 'button' && node.props?.role === 'tab')
    assert.equal(tabs.length, 4)
    MAIN_TABS.forEach(([value, label], index) => {
      const tab = tabs[index]
      assert.equal(nodeText(tab), label)
      assert.equal(tab.props.id, 'sa-main-tab-' + value)
      assert.equal(tab.props['aria-controls'], 'sa-main-panel-' + value)
      assert.equal(tab.props['aria-selected'], value === 'overview')
      assert.equal(tab.props.tabIndex, value === 'overview' ? 0 : -1)
      assert.ok(hasClass(tab, 'dt-tab'))
    })
    assert.equal(tabs.filter((tab) => tab.props.tabIndex === 0).length, 1, 'Le repli ne peut avoir qu’un seul tab stop')
    const panel = one(nodes.filter((node) => node.props?.role === 'tabpanel'), 'Pas de tabpanel courant en repli')
    assert.equal(panel.props.id, tabs[0].props['aria-controls'])
    assert.equal(panel.props['aria-labelledby'], tabs[0].props.id)
  }
})

test('Réinitialisation du tab courant de SegTabs : l’officiel reçoit le même onChange, le clic sur le tab courant en repli le renvoie quand même', () => {
  const scenarios = [
    ['official', HOST],
    ['missing-export', { ...HOST, SegmentedTabs: undefined }],
    ['missing-primitives', undefined],
  ]
  for (const [name, primitives] of scenarios) {
    const client = loadClient({ primitives })
    const nodes = nodesOf(client, deskQueue(snapshot(), null, {}, 'overview'))
    client.resetStateCalls()
    if (name === 'official') {
      const tabs = one(nodes.filter((node) => node.type === HOST.SegmentedTabs), 'SegmentedTabs officiel manquant')
      // L’onClick officiel appelle ce rappel inconditionnellement ; on vérifie ici que la couche d’adaptation n’a pas ajouté un filtre de dédoublonnage par value.
      tabs.props.onChange('overview')
    } else {
      const current = one(nodes.filter((node) => node.type === 'button'
        && node.props?.role === 'tab' && node.props['aria-selected'] === true), name + ' : tab courant en repli manquant')
      current.props.onClick()
    }
    const calls = client.stateCalls().filter((call) => call.index === 1)
    assert.equal(calls.length, 1, name + ' : le clic sur le tab courant ne doit pas avaler l’onChange')
    assert.equal(calls[0].next, 'overview')
  }
})

test('Clavier SegTabs : en repli, Arrow/Home/End cyclent et le focus suit ; le chemin officiel n’a pas de keydown maison', () => {
  const client = loadClient({ primitives: { ...HOST, SegmentedTabs: undefined } })
  const scenarios = [
    ['judge', 'ArrowRight', 'trigger'],
    ['judge', 'ArrowLeft', 'overview'],
    ['overview', 'ArrowLeft', 'settings'],
    ['settings', 'ArrowRight', 'overview'],
    ['judge', 'Home', 'overview'],
    ['judge', 'End', 'settings'],
  ]
  for (const [value, key, expected] of scenarios) {
    const nodes = nodesOf(client, deskQueue(snapshot(), null, {}, value))
    const tablist = one(nodes.filter((node) => node.props?.role === 'tablist'), value + ' ' + key + ' : tablist manquant')
    const tabs = nodes.filter((node) => node.type === 'button' && node.props?.role === 'tab')
    const focused = []
    for (const tab of tabs) {
      assert.equal(typeof tab.ref, 'function', 'Le tab en repli doit enregistrer la ref du bouton')
      tab.ref({ focus: () => focused.push(tab.props.id) })
    }
    let prevented = 0
    client.resetStateCalls()
    tablist.props.onKeyDown({ key, preventDefault: () => { prevented += 1 } })
    assert.equal(prevented, 1, value + ' ' + key + ' : doit preventDefault')
    assert.deepEqual(focused, ['sa-main-tab-' + expected], value + ' ' + key + ' : le focus doit suivre le tab cible')
    const calls = client.stateCalls().filter((call) => call.index === 1)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].next, expected)
  }

  const official = loadClient({ primitives: HOST })
  const nodes = nodesOf(official, deskQueue(snapshot()))
  const tabs = one(nodes.filter((node) => node.type === HOST.SegmentedTabs), 'SegmentedTabs officiel manquant')
  assert.equal(tabs.props.onKeyDown, undefined, 'Arrow/Home/End doivent tous être confiés à l’implémentation officielle')
  assert.equal(nodes.filter((node) => node.props?.role === 'tablist').length, 0)
})

function pillState() {
  const state = snapshot()
  state.body.watchers = [
    watcher('ok/one', {
      id: 'ok/one#s1', sessionId: 's1',
      repoAccess: { repo: 'ok/one', push: true, hasIssues: true },
    }),
    watcher('ro/two', {
      id: 'ro/two#s2', sessionId: 's2', lastError: 'boom',
      repoAccess: { repo: 'ro/two', push: false, hasIssues: true },
      deferReason: 'cap-session', lastDeferred: 'La session a été réveillée en une heure 12 fois',
      filterCounts: { Robot: 1 },
      filteredLog: [{ at: '2026-11-06T08:00:00.000Z', number: 40, title: 'Élément filtré', reason: 'Robot' }],
    }),
  ]
  return state
}

function officialPill(nodes, label) {
  return one(nodes.filter((node) => node.type === HOST.Pill && nodeText(node) === label), 'Pill officielle unique « ' + label + ' » manquante')
}

test('Délégation officielle de Pill : active/className/children/onClick/rest complets, aria-pressed ajouté en interactif, le statique reste traité par l’officiel', () => {
  const client = loadClient({ primitives: HOST, capturePill: true })
  assert.equal(typeof client.Pill, 'function')
  for (const active of [false, true]) {
    const clicks = []
    const onClick = () => clicks.push(active)
    const node = client.Pill({
      active, className: 'business', onClick, children: 'Échecs uniquement',
      id: 'filter-failed', title: 'Filtrer les échecs', 'data-reason': 'failed', key: 'failed-' + active,
    })
    assert.equal(node.type, HOST.Pill, 'Avec un export officiel, doit déléguer directement, sans rendre d’abord le button local')
    assert.equal(node.props.active, active)
    assert.equal(node.props.className, 'business')
    assert.ok(!hasClass(node, 'dt-pill') && !hasClass(node, 'dt-pill-active'), 'Le chemin officiel ne doit pas réinjecter les anciennes classes de thème')
    assert.strictEqual(node.props.onClick, onClick)
    assert.deepEqual(node.props.children, ['Échecs uniquement'])
    assert.equal(node.props['aria-pressed'], active, 'L’aria-pressed absent de l’officiel est complété au minimum par l’appelant selon active')
    assert.equal(node.props.id, 'filter-failed')
    assert.equal(node.props.title, 'Filtrer les échecs')
    assert.equal(node.props['data-reason'], 'failed', 'Le rest ButtonHTMLAttributes doit être transmis tel quel')
    assert.equal(node.key, 'failed-' + active)
    node.props.onClick()
    assert.deepEqual(clicks, [active])
  }

  const staticNode = client.Pill({
    active: true, className: 'business', children: 'Lecture seule', id: 'readonly-badge', title: 'État en lecture seule',
  })
  assert.equal(staticNode.type, HOST.Pill, 'Sans onClick, doit aussi déléguer directement à la branche statique officielle')
  assert.equal(staticNode.props.active, true)
  assert.equal(staticNode.props.className, 'business')
  assert.deepEqual(staticNode.props.children, ['Lecture seule'])
  assert.equal(staticNode.props.id, 'readonly-badge', 'Le rest reste transmis selon le contrat officiel ; l’officiel décide si la branche statique le consomme')
  assert.equal(staticNode.props.onClick, undefined)
  assert.equal(staticNode.props.type, undefined, 'La couche d’adaptation ne doit pas inventer de button type pour le badge statique')
  assert.equal(staticNode.props['aria-pressed'], undefined, 'Le badge statique ne doit pas se faire passer pour un bouton de bascule')

  const clearNode = client.Pill({ onClick: () => {}, children: 'Effacer le filtre' })
  assert.equal(clearNode.props.active, undefined, 'L’action d’effacement n’a pas d’état de bascule : ne pas compléter active=false')
  assert.equal(clearNode.props['aria-pressed'], undefined, 'L’action d’effacement n’est pas une bascule : ne pas émettre aria-pressed=false')
})

test('Repli de Pill : sans export ou sans primitives entiers, l’interactif conserve button.dt-pill, le statique rend un span selon la sémantique officielle', () => {
  const scenarios = [undefined, {}, { ...HOST, Pill: undefined }]
  for (const primitives of scenarios) {
    const client = loadClient({ primitives, capturePill: true })
    for (const active of [false, true]) {
      const onClick = () => {}
      const node = client.Pill({
        active, className: 'business', onClick, children: 'Effacer le filtre',
        id: 'clear-filter', title: 'Effacer', key: 'clear-' + active,
      })
      assert.equal(node.type, 'button', 'Le repli interactif doit conserver l’original button.dt-pill')
      assert.equal(node.props.type, 'button')
      assert.ok(hasClass(node, 'dt-pill') && hasClass(node, 'business'))
      assert.equal(hasClass(node, 'dt-pill-active'), active)
      assert.equal(node.props['aria-pressed'], active)
      assert.strictEqual(node.props.onClick, onClick)
      assert.deepEqual(node.props.children, ['Effacer le filtre'])
      assert.equal(node.props.id, 'clear-filter')
      assert.equal(node.props.title, 'Effacer')
      assert.equal(node.key, 'clear-' + active)
    }
    const clearNode = client.Pill({ onClick: () => {}, children: 'Effacer' })
    assert.equal(clearNode.props['aria-pressed'], undefined, 'Une action d’effacement sans active défini n’est pas une bascule non plus en chemin de repli')
    const staticNode = client.Pill({ active: true, className: 'business', children: 'Lecture seule' })
    assert.equal(staticNode.type, 'span', 'Sans onClick, même le repli ne doit pas transformer le badge lecture seule en bouton de force')
    assert.ok(hasClass(staticNode, 'dt-pill') && hasClass(staticNode, 'dt-pill-active') && hasClass(staticNode, 'business'))
    assert.equal(staticNode.props.type, undefined)
    assert.equal(staticNode.props.onClick, undefined)
    assert.equal(staticNode.props['aria-pressed'], undefined)
    assert.deepEqual(staticNode.props.children, ['Lecture seule'])
  }
})

test('Les 11 vrais points d’appel de Pill : badges/problèmes/pause/saut/filtres modularisés/sélecteur compact du volet de session délèguent à l’officiel, active et aria-pressed synchronisés et un second clic annule', () => {
  // Issue #97 : le sélecteur compact du volet de session est le 11e point d'appel —
  // même contrat (active + aria-pressed + onClick), délégué au Pill officiel.
  assert.equal([...SOURCE.matchAll(/h\(Pill,/g)].length, 11, 'L’adaptation partagée ne doit pas ajouter ni retirer les points d’appel métier (#97 : 11 attendus)')
  const client = loadClient({ primitives: HOST })
  const state = pillState()
  const base = deskQueue(state)
  const overview = nodesOf(client, base)
  const readOnly = officialPill(overview, 'Lecture seule')
  assert.equal(readOnly.props.active, false)
  assert.equal(readOnly.props['aria-pressed'], false)
  const problems = officialPill(overview, 'Avec incidents uniquement (1)')
  assert.equal(problems.props.active, false)
  assert.equal(overview.filter((node) => node.type === 'button' && hasClass(node, 'dt-pill')).length, 0,
    'Le chemin officiel ne doit plus contenir de button.dt-pill maison')

  client.resetStateCalls()
  readOnly.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 16).map((call) => call.next), ['Lecture seule'])
  const badgeQueue = [...base]
  badgeQueue[16] = 'Lecture seule'
  const badgeNodes = nodesOf(client, badgeQueue)
  const activeBadge = officialPill(badgeNodes, 'Lecture seule')
  assert.equal(activeBadge.props.active, true)
  assert.equal(activeBadge.props['aria-pressed'], true)
  assert.deepEqual(badgeNodes.filter((node) => hasClass(node, 'dt-open')).map(nodeText), ['ro/two'], 'Le filtre par badge doit toujours ne laisser que le dépôt en lecture seule')
  client.resetStateCalls()
  activeBadge.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 16).map((call) => call.next), [null], 'Un second clic sur le badge déjà choisi doit annuler')

  client.resetStateCalls()
  problems.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 17).map((call) => call.next), [true])
  const problemQueue = [...base]
  problemQueue[17] = true
  const problemNodes = nodesOf(client, problemQueue)
  const activeProblems = officialPill(problemNodes, 'Avec incidents uniquement (1)')
  assert.equal(activeProblems.props.active, true)
  assert.equal(activeProblems.props['aria-pressed'], true)
  assert.deepEqual(problemNodes.filter((node) => hasClass(node, 'dt-open')).map(nodeText), ['ro/two'])
  client.resetStateCalls()
  officialPill(problemNodes, 'Tous').props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 17).map((call) => call.next), [false], 'Le « Tous » doit effacer le filtre de problèmes')

  const judgeBase = deskQueue(state, null, {}, 'judge')
  const judge = nodesOf(client, judgeBase)
  const defer = officialPill(judge, 'Limite de la session atteinte × 1')
  const reason = officialPill(judge, 'Robot × 1')
  assert.equal(defer.props.active, false)
  assert.equal(reason.props.active, false)
  client.resetStateCalls()
  defer.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 15).map((call) => call.next), ['defer:cap-session'])
  const deferQueue = [...judgeBase]
  deferQueue[15] = 'defer:cap-session'
  const deferNodes = nodesOf(client, deferQueue)
  const activeDefer = officialPill(deferNodes, 'Limite de la session atteinte × 1')
  assert.equal(activeDefer.props.active, true)
  assert.equal(activeDefer.props['aria-pressed'], true)
  client.resetStateCalls()
  const removeResult = officialPill(deferNodes, 'Retirer le filtre')
  assert.equal(removeResult.props['aria-pressed'], undefined)
  removeResult.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 15).map((call) => call.next), [null])

  client.resetStateCalls()
  reason.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 15).map((call) => call.next), ['Robot'])
  const reasonQueue = [...judgeBase]
  reasonQueue[15] = 'Robot'
  const reasonNodes = nodesOf(client, reasonQueue)
  const activeReason = officialPill(reasonNodes, 'Robot × 1')
  assert.equal(activeReason.props.active, true)
  assert.equal(activeReason.props['aria-pressed'], true)
  assert.ok(textOf(reasonNodes).includes('#40'), 'Les vraies entrées doivent être conservées après le filtre par cause de saut')
  client.resetStateCalls()
  const removeReason = officialPill(reasonNodes, 'Retirer le filtre')
  assert.equal(removeReason.props['aria-pressed'], undefined)
  removeReason.props.onClick()
  assert.deepEqual(client.stateCalls().filter((call) => call.index === 15).map((call) => call.next), [null])
})

test('Résumé des filtres de Pill : l’effacement unitaire et l’effacement total réécrivent toujours les emplacements d’état d’origine, la capsule d’effacement sans active ne signale pas à tort « pressé »', () => {
  const client = loadClient({ primitives: HOST })
  const queue = deskQueue(pillState())
  queue[16] = 'Lecture seule'
  queue[18] = 'error'
  queue[10] = 'ro'
  queue[17] = true
  queue[15] = 'defer:cap-session'
  const nodes = nodesOf(client, queue)
  const clearBadge = officialPill(nodes, 'Lecture seule ✕')
  const clearAll = officialPill(nodes, 'Effacer tous les filtres')
  assert.equal(clearBadge.props.active, undefined)
  assert.equal(clearBadge.props['aria-pressed'], undefined)
  assert.equal(clearAll.props.active, undefined)
  assert.equal(clearAll.props['aria-pressed'], undefined)

  client.resetStateCalls()
  clearBadge.props.onClick()
  assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [[16, null]], 'L’effacement unitaire ne doit effacer que son propre filtre')

  client.resetStateCalls()
  clearAll.props.onClick()
  assert.deepEqual(client.stateCalls().map((call) => [call.index, call.next]), [
    [16, null], [18, null], [10, ''], [17, false], [15, null],
  ], 'L’effacement total doit conserver les cinq comportements existants : badges/état/recherche/problèmes/causes de pause')
})

test('Le premier /state en échec d’Orbit garde watchers=null et écrit l’erreur de lecture, sans feindre un tableau vide', async () => {
  const client = loadClient({
    fetch: async () => response({ error: 'offline' }, false, 500),
  })
  const orbit = client.registrations.find((item) => item.opts.id === 'session-superagent-orbit')
  client.render(orbit, [null, null, false, null])
  const loadEffect = client.effects.find((effect) => String(effect.create).includes("noteOnce('orbit-mount'"))
  assert.ok(loadEffect, 'L’effet de chargement de l’état initial d’Orbit est introuvable')
  const cleanup = loadEffect.create()
  await new Promise((resolve) => setImmediate(resolve))
  const calls = client.stateCalls()
  assert.equal(calls.some((call) => call.index === 0 && Array.isArray(call.next)), false,
    'Le premier échec ne doit pas écrire [] pour des watchers inconnus : ' + JSON.stringify(calls))
  assert.ok(calls.some((call) => call.index === 1 && String(call.next).includes('Échec de la lecture : offline')),
    'Le premier échec doit écrire une erreur de lecture visible : ' + JSON.stringify(calls))
  if (typeof cleanup === 'function') cleanup()
})

test('L’échec de validation de WatcherForm fait reportValidity et focus le contrôle invalide ; le chemin valide n’émet toujours que le POST d’origine', async () => {
  for (const scenario of [
    { name: 'Champ dépôt requis vide', repo: '', intervalSec: '90' },
    { name: 'Nombre inférieur au min', repo: 'acme/widgets', intervalSec: '1' },
  ]) {
    const requests = []
    const client = loadClient({
      fetch: async (url, init) => {
        requests.push([url, init])
        return response({ ok: true, watchers: [] })
      },
    })
    const queue = deskQueue(snapshot(), null, {}, 'trigger')
    queue[3] = { ...queue[3], repo: scenario.repo, intervalSec: scenario.intervalSec }
    const save = control(nodesOf(client, queue, { sessionId: 's1' }), 'Ajouter à la session actuelle')
    const events = { prevented: 0, checked: 0, reported: 0, queried: 0, focused: 0 }
    const invalid = { focus() { events.focused += 1 } }
    const form = {
      checkValidity() { events.checked += 1; return false },
      reportValidity() { events.reported += 1 },
      querySelector(selector) {
        events.queried += 1
        assert.equal(selector, ':invalid')
        return invalid
      },
    }
    const result = await save.props.onClick({
      preventDefault() { events.prevented += 1 },
      currentTarget: { form },
    })
    assert.equal(result, false, scenario.name + ' : un formulaire invalide ne doit pas se sauvegarder')
    assert.deepEqual(events, { prevented: 1, checked: 1, reported: 1, queried: 1, focused: 1 }, scenario.name)
    assert.equal(postsOf(requests).length, 0, scenario.name + ' : un formulaire invalide ne doit pas émettre de POST')
  }

  const requests = []
  const client = loadClient({
    fetch: async (url, init) => {
      requests.push([url, init])
      return response({ ok: true, watchers: [] })
    },
  })
  const queue = deskQueue(snapshot(), null, {}, 'trigger')
  queue[3] = { ...queue[3], repo: 'acme/widgets', intervalSec: '90' }
  const save = control(nodesOf(client, queue, { sessionId: 's1' }), 'Ajouter à la session actuelle')
  const events = { prevented: 0, checked: 0, reported: 0, queried: 0, focused: 0 }
  const form = {
    checkValidity() { events.checked += 1; return true },
    reportValidity() { events.reported += 1 },
    querySelector() { events.queried += 1; return { focus() { events.focused += 1 } } },
  }
  assert.equal(await save.props.onClick({ preventDefault() { events.prevented += 1 }, currentTarget: { form } }), true)
  assert.deepEqual(events, { prevented: 1, checked: 1, reported: 0, queried: 0, focused: 0 }, 'Le chemin valide ne doit pas afficher d’erreur de validation')
  const posts = postsOf(requests)
  assert.equal(posts.length, 1, 'Le chemin valide ne doit émettre le POST qu’une seule fois')
  assert.equal(posts[0][0], '/session-superagent/watch')
  const body = JSON.parse(posts[0][1].body)
  assert.equal(body.repo, 'acme/widgets')
  assert.equal(body.sessionId, 's1')
  assert.equal(body.intervalSec, 90)
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function applyCalls(queue, calls) {
  const next = [...queue]
  for (const call of calls) next[call.index] = call.next
  return next
}

function toastCalls(client) {
  return client.stateCalls().filter((call) => call.index === 7 && call.next && typeof call.next.text === 'string')
}

function goalSyncEffect(client) {
  const effect = client.effects.filter((item) => String(item.create).includes('setGoalDraft')
    && String(item.create).includes('goalTouched')).at(-1)
  assert.ok(effect, 'L’effet de synchronisation de la valeur serveur du goal est introuvable')
  return effect
}

function pendingSaveState(section) {
  const state = snapshot()
  state.body.sessionGoal = { objective: 'Objectif du serveur', phase: 'active', revision: 1 }
  const queue = deskQueue(state, null, {}, 'settings')
  queue[14] = section
  return queue
}

test('Un brouillon d’identifiants vide désactive la sauvegarde ; même appelée directement, aucune émission de POST {} ni de Toast de succès', async () => {
  const requests = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      requests.push([url, init])
      return response(init?.method === 'POST' ? { ok: true } : snapshot().body)
    },
  })
  const nodes = nodesOf(client, pendingSaveState('creds'))
  const save = control(nodes, 'Enregistrer les identifiants')
  const result = await save.props.onClick()
  assert.equal(postsOf(requests).length, 0, 'Sans changement de token/giteeToken/ghDir, aucun POST vide ne doit être émis : ' + JSON.stringify(requests))
  assert.equal(result, false, 'La sauvegarde d’identifiants vides ne doit pas renvoyer le succès')
  assert.equal(toastCalls(client).some((call) => call.next.text === 'Identifiants enregistrés'), false,
    'Des identifiants vides ne doivent pas Toast le succès : ' + JSON.stringify(toastCalls(client)))
  assert.equal(save.props.disabled, true, 'Le bouton de sauvegarde d’identifiants vides doit être désactivé')
})

test('Le volet de session permet de relire, de modifier et d’enregistrer son objectif depuis la vue d’ensemble', async () => {
  const requests = []
  const state = snapshot()
  state.body.sessionGoal = { objective: 'Vérifier les tickets' }
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      requests.push([url, init])
      return response(init?.method === 'POST' ? { ok: true } : state.body)
    },
  })
  const queue = deskQueue(state)
  const props = { sessionId: 'session-a' }
  const render = () => {
    for (const { index, next } of client.stateCalls()) queue[index] = next
    client.resetStateCalls()
    return nodesOf(client, queue, props)
  }
  const disclosure = nodes => one(nodes.filter(node => hasClass(node, 'dt-disclosure-row')
    && nodeText(node).includes('Objectif de la session')), 'Accès à l’objectif absent')
  const closed = disclosure(render())
  assert.equal(closed.props['aria-expanded'], false)
  goalSyncEffect(client).create()
  closed.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  const opened = render()
  const entry = disclosure(opened)
  assert.equal(entry.props['aria-expanded'], true)
  assert.ok(opened.some(node => node.props?.id === entry.props['aria-controls']))
  const field = one(opened.filter(node => node.props?.['aria-label'] === 'Objectif de la session'), 'Champ objectif absent')
  assert.equal(field.props.value, 'Vérifier les tickets')
  assert.equal(field.props.disabled, false)
  field.props.onChange({ target: { value: 'Vérifier les fusions' } })
  entry.props.onKeyDown({ key: ' ', preventDefault() {} })
  assert.equal(disclosure(render()).props['aria-expanded'], false)
  assert.equal(postsOf(requests).length, 0)
  disclosure(render()).props.onClick()
  const save = control(render(), 'Enregistrer l’objectif')
  assert.equal(save.props.disabled, false)
  await save.props.onClick()
  const [url, init] = one(postsOf(requests), 'Une seule écriture attendue')
  assert.match(url, /\/goal$/)
  assert.deepEqual(JSON.parse(init.body), { sessionId: 'session-a', objective: 'Vérifier les fusions' })
})

test('Sans session, le champ Objectif reste identifié et le panneau explique pourquoi l’enregistrement est désactivé', async () => {
  const requests = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => {
      requests.push([url, init])
      return response(init?.method === 'POST' ? { ok: true } : snapshot().body)
    },
  })
  const queue = pendingSaveState('goal')
  queue[5] = 'Objectif sans session'
  queue[6] = true
  const nodes = nodesOf(client, queue)
  const textarea = one(nodes.filter((node) => node.type === 'textarea'), 'Textarea goal unique manquante')
  assert.equal(textarea.props['aria-label'], 'Objectif de la session', 'L’AX name doit contenir le libellé visible « Session goal »')
  assert.equal(textarea.props.disabled, true, 'Sans sessionId, l’édition du goal doit être désactivée')
  assert.ok(textOf(nodes).includes('Aucune session associée : impossible de modifier ou d’enregistrer l’objectif'), 'La raison de la désactivation doit être expliquée dans la section goal : ' + textOf(nodes))

  const save = control(nodes, 'Enregistrer l’objectif')
  assert.equal(save.props.disabled, true, 'Sans sessionId, la sauvegarde doit être désactivée')
  const result = await save.props.onClick()
  assert.equal(postsOf(requests).length, 0, 'Sans sessionId, même un appel direct de la sauvegarde ne doit pas émettre de POST : ' + JSON.stringify(requests))
  assert.equal(result, false, 'Une sauvegarde sans sessionId ne doit pas renvoyer le succès')
  assert.equal(toastCalls(client).some((call) => call.next.text === 'Objectif de la session enregistré'), false,
    'Sans sessionId, ne doit pas Toast le succès : ' + JSON.stringify(toastCalls(client)))
})

test('Identifiants en attente avec nouvelle saisie et clics répétés : l’ancien succès en retard ne doit pas effacer le nouveau brouillon, un seul POST', async () => {
  const post = deferred()
  const requests = []
  const client = loadClient({
    fetch: (url, init) => {
      requests.push([url, init])
      if (init?.method === 'POST') return post.promise
      return Promise.resolve(response(snapshot().body))
    },
  })
  const queue = pendingSaveState('creds')
  queue[4] = 'old-github'
  queue[19] = 'D:/old-gh'
  queue[20] = 'old-gitee'
  const nodes = nodesOf(client, queue)
  const save = control(nodes, 'Enregistrer les identifiants')
  const pending = save.props.onClick()
  assert.equal(await save.props.onClick(), false, 'Un clic répété en attente doit être refusé par le busyRef')
  assert.equal(postsOf(requests).length, 1, 'Un clic répété ne doit pas produire de second POST')

  for (const [value, next] of [['old-github', 'new-github'], ['old-gitee', 'new-gitee'], ['D:/old-gh', 'D:/new-gh']]) {
    one(nodes.filter((node) => node.type === 'input' && node.props.value === value), 'Input d’identifiant manquant ' + value)
      .props.onChange({ target: { value: next } })
  }
  client.resetStateCalls()
  post.resolve(response({ ok: true }))
  assert.equal(await pending, true)
  const calls = client.stateCalls()
  for (const [index, next] of [[4, ''], [19, ''], [20, '']]) {
    assert.equal(calls.some((call) => call.index === index && call.next === next), false,
      'L’ancienne réponse de sauvegarde ne doit pas effacer la nouvelle saisie post-attente : ' + JSON.stringify(calls))
  }
  assert.deepEqual(JSON.parse(postsOf(requests)[0][1].body), {
    token: 'old-github', giteeToken: 'old-gitee', ghConfigDir: 'D:/old-gh',
  }, 'La requête doit conserver le snapshot au moment du clic, pas la valeur réécrite pendant l’attente')
})

test('Goal en attente avec nouvelle saisie et clics répétés : l’ancienne réponse ne doit pas marquer clean ni réécrire l’ancien goal, un seul POST', async () => {
  const post = deferred()
  const requests = []
  const state = snapshot()
  state.body.sessionGoal = { objective: 'Objectif au clic', phase: 'active', revision: 2 }
  const client = loadClient({
    fetch: (url, init) => {
      requests.push([url, init])
      if (init?.method === 'POST') return post.promise
      return Promise.resolve(response(state.body))
    },
  })
  const queue = pendingSaveState('goal')
  queue[5] = 'Objectif au clic'
  queue[6] = true
  const nodes = nodesOf(client, queue, { sessionId: 's1' })
  const save = control(nodes, 'Enregistrer l’objectif')
  const pending = save.props.onClick()
  assert.equal(await save.props.onClick(), false, 'Un clic répété en attente doit être refusé par le busyRef')
  assert.equal(postsOf(requests).length, 1, 'Un clic répété ne doit pas produire de second POST')
  one(nodes.filter((node) => node.type === 'textarea'), 'Textarea goal manquante')
    .props.onChange({ target: { value: 'Nouvel objectif en attente' } })
  client.resetStateCalls()
  post.resolve(response({ ok: true }))
  assert.equal(await pending, true)
  assert.equal(client.stateCalls().some((call) => call.index === 6 && call.next === false), false,
    'En présence d’une nouvelle saisie après l’attente, dirty ne doit pas être remis à false : ' + JSON.stringify(client.stateCalls()))
  assert.equal(client.stateCalls().some((call) => call.index === 5), false,
    'L’ancienne réponse de sauvegarde ne doit pas réécrire directement le nouveau brouillon de goal')
  assert.equal(JSON.parse(postsOf(requests)[0][1].body).objective, 'Objectif au clic')
})

test('Identifiants POST200+GET500 : ni Toast de succès ni effacement du brouillon, une erreur de relecture retentable s’affiche', async () => {
  const requests = []
  const client = loadClient({
    fetch: async (url, init) => {
      requests.push([url, init])
      if (init?.method === 'POST') return response({ ok: true })
      return response({ error: 'state offline' }, false, 500)
    },
  })
  const queue = pendingSaveState('creds')
  queue[4] = 'github-secret'
  queue[19] = 'D:/gh'
  queue[20] = 'gitee-secret'
  const save = control(nodesOf(client, queue), 'Enregistrer les identifiants')
  assert.equal(await save.props.onClick(), false, 'Un échec de relecture ne doit pas renvoyer le succès de sauvegarde')
  assert.equal(toastCalls(client).some((call) => call.next.text === 'Identifiants enregistrés'), false,
    'POST200+GET500 ne doit pas Toast le succès : ' + JSON.stringify(toastCalls(client)))
  assert.ok(toastCalls(client).some((call) => call.next.tone === 'error' && /relecture a échoué.*Réessayez/.test(call.next.text)),
    'Une erreur de relecture retentable doit s’afficher : ' + JSON.stringify(toastCalls(client)))
  for (const index of [4, 19, 20]) {
    assert.equal(client.stateCalls().some((call) => call.index === index && call.next === ''), false,
      'Un échec de relecture doit conserver le brouillon d’identifiants')
  }
})

test('Goal POST200+GET500 : ni Toast de succès, ni marquage clean, ni écrasement du brouillon dirty par l’ancienne valeur serveur', async () => {
  const state = snapshot()
  state.body.sessionGoal = { objective: 'Objectif du serveur', phase: 'active', revision: 1 }
  const client = loadClient({
    fetch: async (url, init) => init?.method === 'POST'
      ? response({ ok: true })
      : response({ error: 'state offline' }, false, 500),
  })
  const queue = pendingSaveState('goal')
  queue[5] = 'Nouvel objectif à enregistrer'
  queue[6] = true
  const save = control(nodesOf(client, queue, { sessionId: 's1' }), 'Enregistrer l’objectif')
  assert.equal(await save.props.onClick(), false, 'Un échec de relecture ne doit pas renvoyer le succès de sauvegarde')
  assert.equal(toastCalls(client).some((call) => call.next.text === 'Objectif de la session enregistré'), false,
    'POST200+GET500 ne doit pas Toast le succès : ' + JSON.stringify(toastCalls(client)))
  assert.ok(toastCalls(client).some((call) => call.next.tone === 'error' && /relecture a échoué.*Réessayez/.test(call.next.text)),
    'Une erreur de relecture retentable doit s’afficher : ' + JSON.stringify(toastCalls(client)))
  assert.equal(client.stateCalls().some((call) => call.index === 6 && call.next === false), false,
    'Un échec de relecture ne doit pas remettre dirty à false')

  // Simule le vrai React qui re-rend et exécute l’effet après un setter async : l’ancienne implémentation réécrivait ici l’ancien goal serveur.
  const rerendered = applyCalls(queue, client.stateCalls())
  client.resetStateCalls()
  nodesOf(client, rerendered, { sessionId: 's1' })
  goalSyncEffect(client).create()
  assert.equal(client.stateCalls().some((call) => call.index === 5 && call.next === 'Objectif du serveur'), false,
    'Après un échec de relecture, ne doit pas réécrire l’ancien goal : ' + JSON.stringify(client.stateCalls()))
})

test('sessionGoal:null vide le brouillon propre sans effacer par erreur le brouillon dirty', () => {
  const client = loadClient()
  const clean = pendingSaveState('goal')
  clean[0] = { ...clean[0], body: { ...clean[0].body, sessionGoal: null } }
  clean[5] = 'Objectif déjà enregistré'
  clean[6] = false
  nodesOf(client, clean)
  client.resetStateCalls()
  goalSyncEffect(client).create()
  assert.ok(client.stateCalls().some((call) => call.index === 5 && call.next === ''),
    'sessionGoal:null doit vider la valeur sauvegardée : ' + JSON.stringify(client.stateCalls()))

  const dirty = pendingSaveState('goal')
  dirty[0] = { ...dirty[0], body: { ...dirty[0].body, sessionGoal: null } }
  dirty[5] = 'Saisie non enregistrée'
  dirty[6] = true
  nodesOf(client, dirty)
  client.resetStateCalls()
  goalSyncEffect(client).create()
  assert.equal(client.stateCalls().some((call) => call.index === 5), false,
    'sessionGoal:null ne doit pas effacer par erreur le brouillon dirty')
})

test('Réponses /state en désordre : une ancienne réponse en retard ne doit pas écraser le nouveau snapshot ni le goal dirty', async () => {
  const older = deferred()
  const newer = deferred()
  const states = [older, newer]
  const requests = []
  const client = loadClient({
    fetch: (url) => {
      requests.push(url)
      if (!isStateUrl(url)) return Promise.resolve(response({}))
      assert.ok(states.length > 0, 'Il ne doit y avoir que deux /state : ' + JSON.stringify(requests))
      return states.shift().promise
    },
  })
  const queue = pendingSaveState('goal')
  queue[5] = 'Saisie modifiée'
  queue[6] = true
  const nodes = nodesOf(client, queue, { sessionId: 's1' })
  const refresh = control(nodes, 'Actualiser')
  const first = refresh.props.onClick()
  const second = refresh.props.onClick()
  assert.deepEqual(requests.filter(isStateUrl), ['/session-superagent/state?sessionId=s1', '/session-superagent/state?sessionId=s1'],
    'Le fixture doit voir et conserver la query sessionId complète, sans la masquer via endsWith')
  const newBody = { ...snapshot().body, sessionGoal: { objective: 'Nouvel objectif du serveur', phase: 'active', revision: 3 } }
  const oldBody = { ...snapshot().body, sessionGoal: { objective: 'Ancien objectif du serveur', phase: 'active', revision: 1 } }
  newer.resolve(response(newBody))
  await new Promise((resolve) => setImmediate(resolve))
  older.resolve(response(oldBody))
  await Promise.all([first, second])
  const snaps = client.stateCalls().filter((call) => call.index === 0 && call.next && call.next.body)
  assert.ok(snaps.some((call) => call.next.body.sessionGoal?.objective === 'Nouvel objectif du serveur'),
    'La réponse plus récente doit être reçue : ' + JSON.stringify(client.stateCalls()))
  assert.equal(snaps.some((call) => call.next.body.sessionGoal?.objective === 'Ancien objectif du serveur'), false,
    'L’ancienne réponse en retard doit être rejetée par loadSeqRef : ' + JSON.stringify(snaps))
  assert.equal(client.stateCalls().some((call) => call.index === 5), false, 'Une réponse en désordre ne doit pas réécrire directement le goal dirty')
})

test('Une sauvegarde réussie sans nouvelle saisie en attente vide toujours les identifiants après le GET et marque le goal clean', async () => {
  const requests = []
  const client = loadClient({
    fetch: async (url, init) => {
      requests.push([url, init])
      return response(init?.method === 'POST' ? { ok: true } : snapshot().body)
    },
  })
  const creds = pendingSaveState('creds')
  creds[4] = 'github-secret'
  creds[19] = 'D:/gh'
  creds[20] = 'gitee-secret'
  await control(nodesOf(client, creds), 'Enregistrer les identifiants').props.onClick()
  for (const index of [4, 19, 20]) {
    assert.ok(client.stateCalls().some((call) => call.index === index && call.next === ''), 'Après succès, les champs soumis doivent être nettoyés ' + index)
  }

  const goal = pendingSaveState('goal')
  goal[5] = 'Nouvel objectif'
  goal[6] = true
  await control(nodesOf(client, goal, { sessionId: 's1' }), 'Enregistrer l’objectif').props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === 6 && call.next === false), 'Après relecture réussie, le goal doit être marqué clean')
})

function draftGuardQueue() {
  const state = snapshot()
  state.body.watchers = [
    watcher('a/b', { id: 'a/b#s1', sessionId: 's1', intervalSec: 60, note: 'Règle enregistrée' }),
    watcher('c/d', { id: 'c/d#s2', sessionId: 's2', intervalSec: 120, note: 'Autre règle enregistrée' }),
  ]
  return deskQueue(state, 'a/b#s1', { intervalSec: '90', goal: 'Brouillon en attente' })
}

function watcherTitle(nodes, repo) {
  return one(nodes.filter((node) => node.type === 'button' && hasClass(node, 'dt-open') && nodeText(node) === repo),
    'Titre de watcher introuvable ' + repo)
}

function applyRootCalls(queue, client) {
  return applyCalls(queue, client.stateCalls().filter((call) => call.index < 23))
}

test('Repli dirty : l’annulation et Escape conservent le brouillon et le formulaire touched ; seule la confirmation de rejet replie, avec zéro POST', async () => {
  const requests = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => { requests.push([url, init]); return response({}) },
  })
  const queue = draftGuardQueue()
  client.resetStateCalls()
  watcherTitle(nodesOf(client, queue), 'a/b').props.onClick()
  assert.equal(client.stateCalls().some((call) => call.index === 8 && call.next !== null), false,
    'Le repli dirty ne peut suspends editing, pas basculer vers un autre watcher')
  assert.equal(client.stateCalls().some((call) => call.index === 9), false, 'Le repli dirty ne doit pas réinitialiser directement le draft')

  const confirming = applyRootCalls(queue, client)
  const opened = nodesOf(client, confirming)
  assert.equal(opened.filter((node) => node.type === 'form' && node.props['data-mode'] === 'edit').length, 1,
    'Pendant la confirmation, le formulaire dirty d’origine doit rester monté')
  const modal = hostModal(opened)
  assert.equal(modal.props.open, true)
  assert.equal(modal.props.title, 'Abandonner les modifications non enregistrées ?')
  assert.ok(modal.props.description.includes('Replier'), 'La confirmation de repli doit expliquer l’action réelle')
  const footer = walk(modal.props.footer)
  control(footer, 'Abandonner et replier')
  assert.equal(postsOf(requests).length, 0, 'L’ouverture de la confirmation dirty ne doit pas émettre de POST')

  client.resetStateCalls()
  modal.props.onClose() // Escape / masque / fermeture de la DSH Modal partagent cette entrée.
  const escaped = applyRootCalls(confirming, client)
  assert.equal(escaped[8], 'a/b#s1')
  assert.strictEqual(escaped[9], confirming[9], 'Escape doit conserver le dirty draft tel quel')
  assert.equal(escaped[11], false)
  assert.equal(one(nodesOf(client, escaped).filter((node) => node.type === HOST.Input
    && node.props.type === 'number' && node.props.value === '90'), 'Après Escape, le formulaire dirty doit toujours afficher la valeur non sauvegardée').props.value, '90')
  assert.ok(textOf(nodesOf(client, escaped)).includes('Modifications non enregistrées'), 'Après Escape, le SaveBar touched/dirty ne doit pas disparaître')

  client.resetStateCalls()
  watcherTitle(nodesOf(client, escaped), 'a/b').props.onClick()
  const reopened = applyRootCalls(escaped, client)
  const reopenedModal = hostModal(nodesOf(client, reopened))
  client.resetStateCalls()
  reopenedModal.props.onClose()
  const cancelled = applyRootCalls(reopened, client)
  assert.strictEqual(cancelled[9], reopened[9], 'L’annulation doit conserver le même brouillon')

  client.resetStateCalls()
  watcherTitle(nodesOf(client, cancelled), 'a/b').props.onClick()
  const discardQueue = applyRootCalls(cancelled, client)
  const discardModal = hostModal(nodesOf(client, discardQueue))
  const confirm = control(walk(discardModal.props.footer), 'Abandonner et replier')
  client.resetStateCalls()
  const first = confirm.props.onClick()
  assert.equal(await confirm.props.onClick(), false, 'Les clics rapprochés de confirmation doivent être bloqués par le même verrou busy')
  assert.equal(await first, true)
  const closed = applyRootCalls(discardQueue, client)
  assert.equal(closed[8], null, 'Seule la confirmation de rejet replie')
  assert.equal(closed[11], false)
  assert.equal(nodesOf(client, closed).filter((node) => node.type === 'form'
    && node.props['data-mode'] === 'edit').length, 0, 'Après le repli confirmé, le formulaire d’édition doit être déchargé')
  assert.equal(postsOf(requests).length, 0, 'La confirmation de repli, l’annulation et les clics rapprochés ne doivent produire aucun POST inattendu')
})

test('Switch dirty : l’annulation reste sur le formulaire dirty d’origine ; la confirmation charge le snapshot propre du watcher cible, avec zéro POST', async () => {
  const requests = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => { requests.push([url, init]); return response({}) },
  })
  const queue = draftGuardQueue()
  client.resetStateCalls()
  watcherTitle(nodesOf(client, queue), 'c/d').props.onClick()
  assert.equal(client.stateCalls().some((call) => call.index === 8), false, 'Le switch dirty ne doit pas changer directement editing')
  assert.equal(client.stateCalls().some((call) => call.index === 9), false, 'Le switch dirty ne doit pas écraser directement le draft')

  const confirming = applyRootCalls(queue, client)
  const modal = hostModal(nodesOf(client, confirming))
  assert.ok(modal.props.description.includes('c/d'), 'La confirmation de switch doit nommer le watcher cible')
  const cancel = control(walk(modal.props.footer), 'Annuler')
  client.resetStateCalls()
  cancel.props.onClick()
  const cancelled = applyRootCalls(confirming, client)
  assert.equal(cancelled[8], 'a/b#s1')
  assert.strictEqual(cancelled[9], confirming[9], 'L’annulation du switch doit conserver le dirty draft d’origine')
  const cancelledNodes = nodesOf(client, cancelled)
  assert.ok(one(cancelledNodes.filter((node) => node.type === HOST.Input
    && node.props.value === 'Brouillon en attente'), 'Après annulation, le brouillon de goal d’origine doit toujours être là'))
  assert.ok(textOf(cancelledNodes).includes('Modifications non enregistrées'), 'Après annulation, les états touched/dirty doivent être cohéremment conservés')

  client.resetStateCalls()
  watcherTitle(cancelledNodes, 'c/d').props.onClick()
  const retryQueue = applyRootCalls(cancelled, client)
  const retryModal = hostModal(nodesOf(client, retryQueue))
  client.resetStateCalls()
  assert.equal(await control(walk(retryModal.props.footer), 'Abandonner et changer').props.onClick(), true)
  const switched = applyRootCalls(retryQueue, client)
  assert.equal(switched[8], 'c/d#s2', 'Ce n’est qu’après confirmation que le switch vers le watcher cible a lieu')
  assert.equal(switched[9].intervalSec, '120', 'Après le switch vers la cible, ses valeurs d’origine doivent être chargées, sans ancien nombre dirty')
  assert.equal(switched[9].goal, 'Autre règle enregistrée', 'Le texte après switch retour/switch doit provenir du snapshot cible')
  assert.equal(switched[11], false)
  const switchedNodes = nodesOf(client, switched)
  assert.ok(one(switchedNodes.filter((node) => node.type === HOST.Input
    && node.props.value === 'Autre règle enregistrée'), 'Le texte sauvegardé du watcher cible doit s’afficher'))
  assert.equal(switchedNodes.filter((node) => node.type === HOST.Input && node.props.value === 'Brouillon en attente').length, 0,
    'Après la confirmation de rejet, l’ancien brouillon ne doit pas fuir vers le watcher cible')
  assert.equal(postsOf(requests).length, 0, 'La confirmation de switch et l’annulation ne doivent produire aucun POST inattendu')
})

test('Sans dirty, le repli et le switch gardent le comportement direct d’origine, sans boîte de confirmation ni POST', () => {
  const requests = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => { requests.push([url, init]); return response({}) },
  })
  const queue = draftGuardQueue()
  queue[9] = {}

  client.resetStateCalls()
  watcherTitle(nodesOf(client, queue), 'c/d').props.onClick()
  const switched = applyRootCalls(queue, client)
  assert.equal(switched[8], 'c/d#s2')
  assert.equal(switched[11], false, 'Un switch clean ne doit pas ouvrir de confirmation')
  assert.equal(nodesOf(client, switched).filter((node) => node.type === HOST.Modal).length, 0)

  client.resetStateCalls()
  watcherTitle(nodesOf(client, switched), 'c/d').props.onClick()
  const closed = applyRootCalls(switched, client)
  assert.equal(closed[8], null)
  assert.equal(closed[11], false, 'Un repli clean ne doit pas ouvrir de confirmation')
  assert.equal(postsOf(requests).length, 0)
})
