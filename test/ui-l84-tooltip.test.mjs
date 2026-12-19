import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import { deskQueue, watcher } from './fixtures/panel-harness.mjs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
// N’expose le même InfoTip que dans la mémoire du test uniquement, pour couvrir les paramètres warn/icon
// que les points d’appel existants du panneau principal n’utilisent pas.
// Les cas du chemin principal exécutent toujours ZhuliPanel sans changer son comportement ; aucun point de
// sortie de test n’est ajouté à client.js sur le disque.
const INSTRUMENTED_SOURCE = SOURCE.replace(
  "      inject: ['slots'],",
  "      __testInfoTip: InfoTip,\n      inject: ['slots'],",
)
assert.notEqual(INSTRUMENTED_SOURCE, SOURCE, 'le test doit pouvoir exposer le même InfoTip interne à client.js')

const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
const HOST = Object.freeze({
  Modal: 'dsh-host-modal',
  Toast: 'dsh-host-toast',
  Tooltip: 'dsh-host-tooltip',
  IconWarningOutlineMedium: 'dsh-host-warning-icon',
})
const { Tooltip: _tooltip, ...HOST_WITHOUT_TOOLTIP } = HOST
const JUDGE_HINT = 'Chaque vérification indique sa décision : réveil, observation seule ou passage ignoré avec son motif. Seules les décisions récentes sont conservées.'

function response(body, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

/** Exécute la vraie factory UMD ; les effects sont enregistrés mais non exécutés automatiquement, les cas scroll les exécutent et nettoient explicitement. */
function loadClient(options = {}) {
  let mod = null
  const windowRegistrations = []
  const removals = []
  const effects = []
  const stateCalls = []
  const hooks = { queue: [], index: 0 }
  let currentComponent = ''

  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { mod = value } },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener(...args) { windowRegistrations.push(args) },
      removeEventListener(...args) { removals.push(args) },
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: options.fetch || (async () => response({ watchers: [] })),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask: (fn) => fn(),
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(INSTRUMENTED_SOURCE, sandbox)
  assert.ok(mod, 'client.js doit appeler __ModuleLoader__.load')

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const { key, ...rest } = props || {}
      const node = {
        type,
        props: { ...rest, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) },
      }
      if (key !== undefined) node.key = key
      return node
    },
    isValidElement: (value) => Boolean(value && typeof value === 'object' && 'type' in value),
    forwardRef(render) {
      return function ForwardRef(props = {}) {
        return render(props, props.ref || null)
      }
    },
    memo: (fn) => fn,
    useState(initial) {
      const index = hooks.index
      if (index >= hooks.queue.length) {
        hooks.queue[index] = typeof initial === 'function' ? initial() : initial
      }
      hooks.index += 1
      const setter = (next) => {
        const current = hooks.queue[index]
        const resolved = typeof next === 'function' ? next(current) : next
        hooks.queue[index] = resolved
        stateCalls.push({ index, next: resolved })
      }
      return [hooks.queue[index], setter]
    },
    useEffect(create, deps) {
      effects.push({ create, deps, component: currentComponent })
    },
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  }

  function walk(node, out = []) {
    if (node === null || node === undefined || node === false) return out
    if (Array.isArray(node)) {
      for (const child of node) walk(child, out)
      return out
    }
    if (typeof node === 'string' || typeof node === 'number') {
      out.push({ type: '#text', text: String(node), props: { children: [] } })
      return out
    }
    if (typeof node !== 'object') return out
    if (typeof node.type === 'function') {
      const previous = currentComponent
      currentComponent = node.type.name || 'Anonymous'
      try {
        return walk(node.type(node.props || {}), out)
      } finally {
        currentComponent = previous
      }
    }
    out.push(node)
    for (const child of node.props?.children || []) walk(child, out)
    return out
  }

  const slotRegistrations = []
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
        slotRegistrations.push({ opts, Component })
        return () => {}
      },
    },
  }
  const api = mod.factory((name) => {
    if (name === 'react') return React
    if (name === PRIMITIVES_MODULE) {
      if (options.primitives === undefined) throw new Error('MODULE_NOT_FOUND: ' + name)
      return options.primitives
    }
    throw new Error('unexpected require: ' + name)
  })
  api.apply(ctx)

  const render = (Component, props, queue) => {
    hooks.queue = queue || []
    hooks.index = 0
    effects.length = 0
    currentComponent = Component.name || 'Anonymous'
    let tree
    try {
      tree = Component(props || {})
    } finally {
      currentComponent = ''
    }
    return { tree, nodes: walk(tree), queue: hooks.queue }
  }

  return {
    registrations: slotRegistrations,
    windowRegistrations,
    removals,
    effects,
    stateCalls,
    desk: slotRegistrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent'),
    renderDesk(queue, props = {}) {
      const registration = slotRegistrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent')
      return render(registration.Component, props, queue)
    },
    renderInfoTip(props, queue = []) {
      return render(api.__testInfoTip, props, queue)
    },
  }
}

function snapshot() {
  return {
    loading: false,
    error: null,
    body: {
      sessionGoal: null,
      sessionTitle: 'L84 Tooltip',
      credentials: {},
      gh: { ok: true },
      defaults: {},
      watchers: [watcher('a/b')],
    },
  }
}

function judgeQueue() {
  const queue = deskQueue(snapshot(), null, {}, 'judge')
  queue[7] = null
  return queue
}

function one(items, message) {
  assert.equal(items.length, 1, message + ' ; obtenu ' + items.length)
  return items[0]
}

function hostTooltip(nodes) {
  return one(nodes.filter((node) => node.type === HOST.Tooltip), 'une DSH Tooltip unique est requise')
}

function infoButtons(nodes, text) {
  return nodes.filter((node) => node.type === 'button'
    && String(node.props?.className || '').split(/\s+/).includes('dt-info')
    && (text === undefined || node.props['aria-label'] === text))
}

function localBubbles(nodes) {
  return nodes.filter((node) => String(node.props?.className || '').split(/\s+/).includes('dt-tooltip'))
}

function nodeText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (node.type === '#text') return node.text
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.props?.children || []).map(nodeText).join('')
}

test('chemin réel du panneau principal : InfoTip utilise les paramètres DSH et le button.dt-info d’origine, sans bubble local', () => {
  const client = loadClient({ primitives: HOST })
  const { nodes } = client.renderDesk(judgeQueue())
  const tooltip = hostTooltip(nodes)
  assert.equal(tooltip.key, 0)
  assert.equal(tooltip.props.label, JUDGE_HINT)
  assert.equal(tooltip.props.side, 'bottom', 'L’aide du journal doit laisser les onglets visibles')
  assert.equal(tooltip.props.portal, true)
  assert.equal(tooltip.props.openOnClick, true)
  assert.equal(tooltip.props.gap, 8)
  assert.equal(Object.hasOwn(tooltip.props, 'open'), false, 'ne pas inventer d’API open contrôlée')
  assert.equal(Object.hasOwn(tooltip.props, 'onOpenChange'), false, 'ne pas inventer l’API onOpenChange')

  const trigger = one(infoButtons(nodes, JUDGE_HINT), 'trigger InfoTip d’origine manquant dans le panneau principal')
  assert.equal(trigger.props.type, 'button')
  assert.equal(trigger.props.className, 'dt-info')
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(localBubbles(nodes).length, 0)
  assert.ok(nodes.some((node) => node.type === 'svg'), 'le trigger utilise toujours l’Icon existant')
})

test('InfoTip({text,icon,warn}) : le texte warn/trigger est conservé, aria-expanded est mappé vers le describedby DSH, les événements et la ref sont repris par l’hôte', () => {
  const client = loadClient({ primitives: HOST })
  const text = 'Risques initiaux'
  const { nodes } = client.renderInfoTip({ text, icon: 'alert', warn: true })
  const tooltip = hostTooltip(nodes)
  const trigger = one(infoButtons(nodes, text), 'trigger InfoTip warn manquant')
  assert.equal(trigger.props.className, 'dt-info dt-info-warn')
  assert.equal(trigger.props['aria-label'], text)
  assert.equal(trigger.props['aria-expanded'], false)

  // Simulation du vrai contrat de clone de la Tooltip installée : describedby + handlers + ref atterrissent sur le trigger.
  const rawTrigger = tooltip.props.children[0]
  const hostHandlers = { onMouseEnter() {}, onFocus() {}, onClick() {}, onBlur() {} }
  const hostRefCalls = []
  const hostRef = (node) => { hostRefCalls.push(node) }
  const mapped = rawTrigger.type({
    ...rawTrigger.props,
    ...hostHandlers,
    ref: hostRef,
    'aria-describedby': 'dsh-tooltip-42',
  })
  assert.equal(mapped.type, 'button')
  assert.equal(mapped.props['aria-describedby'], 'dsh-tooltip-42')
  assert.equal(mapped.props['aria-expanded'], true)
  assert.notEqual(mapped.props.ref, hostRef, 'la couche d’adaptation doit fusionner son propre triggerRef, elle ne peut pas simplement le perdre')
  const triggerNode = { id: 'trigger-node' }
  mapped.props.ref(triggerNode)
  assert.equal(rawTrigger.props.triggerRef.current, triggerNode, 'la ref d’adaptation doit recevoir le nœud réel')
  assert.deepEqual(hostRefCalls, [triggerNode], 'le hostRef d’origine doit aussi recevoir le même nœud')
  for (const [name, handler] of Object.entries(hostHandlers)) assert.strictEqual(mapped.props[name], handler)
})

test('panneau principal scroll-close : le capture scroll incrémente la key en fonction, le nettoyage de l’effect se désabonne avec le même listener/capture', () => {
  const client = loadClient({ primitives: HOST })
  const queue = judgeQueue()
  const first = client.renderDesk(queue)
  assert.equal(hostTooltip(first.nodes).key, 0)
  const hostEffects = client.effects.filter((item) => item.component === 'HostTooltip')
  const effect = one(hostEffects.filter((item) => Array.isArray(item.deps) && item.deps.length === 0), 'scroll effect manquant dans le panneau principal')
  assert.ok(hostEffects.some((item) => Array.isArray(item.deps) && item.deps.length === 1 && item.deps[0] === 0), 'effect de restauration du focus remountKey manquant')
  assert.ok(Array.isArray(effect.deps), 'l’effect HostTooltip doit déclarer un tableau de dépendances')
  assert.equal(effect.deps.length, 0, 'le listener scroll ne peut être enregistré et nettoyé qu’au mount/unmount')

  // La seule exception autorisée est 'storage', utilisé pour synchroniser le nom des onglets entre pages
  // (posé dans apply, retiré au nettoyage de l’effect).
  // Aucun autre window listener ne doit apparaître avant l’exécution de l’effect — on asserte ici que
  // «l’ensemble hors storage est vide», ce qui est plus strict que de ne compter que scroll : un second
  // listener posé par erreur future rougira immédiatement.
  assert.deepEqual(client.windowRegistrations.filter((item) => item[0] !== 'storage'), [],
    'hors le listener storage de cette fonction, aucun window listener ne doit être enregistré avant l’exécution de l’effect')
  const cleanup = effect.create()
  const registration = one(client.windowRegistrations.filter((item) => item[0] === 'scroll'), 'listener scroll window manquant')
  assert.equal(registration[0], 'scroll')
  assert.equal(registration[2], true)
  const listener = registration[1]
  assert.equal(typeof listener, 'function')
  assert.equal(listener({ type: 'scroll', target: { id: 'nested-panel-scroller' } }), undefined)

  const second = client.renderDesk(queue)
  assert.equal(hostTooltip(second.nodes).key, 1, 'après le scroll, il faut remonter la DSH Tooltip pour effacer le pinned interne')
  assert.equal(hostTooltip(second.nodes).props.label, JUDGE_HINT)
  assert.equal(typeof cleanup, 'function')
  cleanup()
  const removal = one(client.removals.filter((item) => item[0] === 'scroll'), 'le nettoyage de l’effect doit se désabonner du scroll')
  assert.equal(removal[0], 'scroll')
  assert.strictEqual(removal[1], listener)
  assert.equal(removal[2], true)
})

test('fallback : quand le require est absent ou quand seule la Tooltip manque, le texte du trigger d’origine, warn, click/blur et le bubble local sont entièrement conservés', () => {
  for (const primitives of [undefined, HOST_WITHOUT_TOOLTIP]) {
    const client = loadClient({ primitives })
    assert.ok(client.desk, 'main#session-superagent doit être enregistré')
    assert.ok(client.registrations.some((item) => item.opts.id === 'session-superagent-orbit'), 'le composer dock doit être conservé')
    assert.equal(client.registrations.some((item) => item.opts.name === 'conversation.view'), false, 'l’ancienne colonne centrale doit être absente')
    const text = 'Explication sans modification'
    const first = client.renderInfoTip({ text, icon: 'alert', warn: true })
    assert.equal(first.nodes.filter((node) => node.type === HOST.Tooltip).length, 0)
    const closed = one(infoButtons(first.nodes, text), 'button d’origine manquant en fallback')
    assert.equal(closed.props.className, 'dt-info dt-info-warn')
    assert.equal(closed.props['aria-expanded'], false)
    assert.equal(localBubbles(first.nodes).length, 0)

    closed.props.onClick()
    const opened = client.renderInfoTip({ text, icon: 'alert', warn: true }, first.queue)
    const expanded = one(infoButtons(opened.nodes, text), 'trigger manquant après le clic en fallback')
    assert.equal(expanded.props['aria-expanded'], true)
    const bubble = one(localBubbles(opened.nodes), 'dt-tooltip d’origine manquant après le clic en fallback')
    assert.equal(bubble.props.role, 'tooltip')
    assert.equal(nodeText(bubble), text)
    assert.equal(bubble.props.style.position, 'absolute')
    assert.equal(bubble.props.style.bottom, '130%')

    expanded.props.onBlur()
    const blurred = client.renderInfoTip({ text, icon: 'alert', warn: true }, opened.queue)
    assert.equal(one(infoButtons(blurred.nodes, text), 'trigger manquant après le blur en fallback').props['aria-expanded'], false)
    assert.equal(localBubbles(blurred.nodes).length, 0)
  }
})

test('quand seul la Tooltip manque, le panneau principal passe par l’InfoTip local, mais la DSH Modal déjà branchée n’est pas dégradée avec elle', () => {
  const client = loadClient({ primitives: HOST_WITHOUT_TOOLTIP })
  const queue = judgeQueue()
  queue[11] = true
  const { nodes } = client.renderDesk(queue)
  assert.equal(nodes.filter((node) => node.type === HOST.Tooltip).length, 0)
  assert.equal(one(infoButtons(nodes, JUDGE_HINT), 'InfoTip local manquant dans le panneau principal').props['aria-expanded'], false)
  assert.equal(localBubbles(nodes).length, 0, 'le bubble local doit rester fermé initialement')
  assert.equal(one(nodes.filter((node) => node.type === HOST.Modal), 'la DSH Modal doit rester utilisable').props.open, true)
})

test('Le journal explique que les deux préfixes ne filtrent pas les résultats, même sans primitives DSH', () => {
  const client = loadClient({ primitives: HOST_WITHOUT_TOOLTIP })
  const { nodes } = client.renderDesk(judgeQueue())
  assert.ok(nodes.some(node => nodeText(node).includes('# et ! ne changent pas le résultat.')))
  const props = { text: JUDGE_HINT, below: true }
  const first = client.renderInfoTip(props)
  one(infoButtons(first.nodes, JUDGE_HINT), 'Bouton d’aide absent').props.onClick()
  const opened = client.renderInfoTip(props, first.queue)
  const bubble = one(localBubbles(opened.nodes), 'Aide invisible')
  assert.equal(bubble.props.style.top, '130%')
  assert.equal(bubble.props.style.right, 0)
  assert.equal(bubble.props.style.bottom, undefined)
})
