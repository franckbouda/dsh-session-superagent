import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
const MENU_SURFACE = 'dsh-menu-surface'
const DISCLOSURE_ROW = 'dsh-disclosure-row'
const PORTAL = Symbol('react.portal')
const FRAGMENT = Symbol('react.fragment')

function response(body, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function watcher(repo = 'a/b', extra = {}) {
  return {
    id: repo + '#s1', repo, sessionId: 'session-s1', title: 'Session test', intervalSec: 30,
    enabled: true, lastError: null, goal: null, ...extra,
  }
}

function sameDeps(left, right) {
  return Boolean(left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index])))
}

function eventTarget() {
  const listeners = []
  const registrations = []
  const removals = []
  return {
    listeners,
    registrations,
    removals,
    addEventListener(type, callback, capture) {
      registrations.push([type, callback, capture])
      listeners.push({ type, callback, capture })
    },
    removeEventListener(type, callback, capture) {
      removals.push([type, callback, capture])
      const index = listeners.findIndex((item) => item.type === type && item.callback === callback && item.capture === capture)
      if (index >= 0) listeners.splice(index, 1)
    },
    dispatch(type, event) {
      for (const item of [...listeners]) if (item.type === type) item.callback(event)
    },
  }
}

function focusable(name) {
  const calls = []
  return {
    name,
    isConnected: true,
    calls,
    focus() { calls.push([]) },
    contains() { return false },
    getBoundingClientRect() { return { left: 704, top: 860, width: 32, height: 20 } },
  }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

function one(items, message) {
  assert.equal(items.length, 1, message + ' ; obtenu ' + items.length)
  return items[0]
}

function button(nodes, label) {
  return one(nodes.filter((node) => node.type === 'button' && textOf(node) === label), 'bouton unique « ' + label + ' » introuvable')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function localModals(nodes) {
  return nodes.filter((node) => node.type === 'div' && hasClass(node, 'dt-modal'))
}

function loadClient(options = {}) {
  let mod = null
  const slots = []
  const stateCalls = []
  const anchorCalls = []
  const dismissCalls = []
  const portals = []
  const timers = []
  const intervals = []
  const fetchCalls = []
  const document = Object.assign(eventTarget(), {
    hidden: false,
    activeElement: null,
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
  })
  document.body = { nodeName: 'BODY', ownerDocument: document }
  const window = Object.assign(eventTarget(), {
    __ModuleLoader__: { load(value) { mod = value } },
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia: () => ({ matches: false }),
  })
  const sandbox = {
    window,
    document,
    fetch: options.fetch || (async (...args) => {
      fetchCalls.push(args)
      return response({ watchers: [] })
    }),
    setInterval(callback, ms) {
      const timer = { id: intervals.length + 1, callback, ms }
      intervals.push(timer)
      return timer.id
    },
    clearInterval() {},
    setTimeout(fn, ms) {
      const timer = { id: timers.length + 1, fn, ms }
      timers.push(timer)
      return timer.id
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id)
      if (index >= 0) timers.splice(index, 1)
    },
    queueMicrotask: (fn) => fn(),
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox)
  assert.ok(mod, 'client.js doit enregistrer le module UMD')

  let cursor = 0
  let hookLog = []
  let pendingEffects = []
  const activeEffects = new Map()
  function slot(kind, create) {
    const index = cursor
    cursor += 1
    if (!slots[index]) slots[index] = { kind, ...create() }
    assert.equal(slots[index].kind, kind, `le type du hook #${index} doit rester stable`)
    hookLog.push(kind)
    return { index, value: slots[index] }
  }

  const React = {
    Fragment: FRAGMENT,
    createElement(type, props, ...children) {
      const { key, ref, ...rest } = props || {}
      const node = {
        type,
        props: { ...rest, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) },
        ref: ref ?? null,
      }
      if (key !== undefined) node.key = key
      return node
    },
    isValidElement: (value) => Boolean(value && typeof value === 'object' && 'type' in value),
    createPortal(children, containerInfo) {
      const portal = { type: PORTAL, props: { children: [children] }, children, containerInfo, ref: null }
      portals.push(portal)
      return portal
    },
    useState(initial) {
      const { index, value } = slot('state', () => ({ value: typeof initial === 'function' ? initial() : initial }))
      const setter = (next) => {
        const resolved = typeof next === 'function' ? next(value.value) : next
        value.value = resolved
        stateCalls.push({ index, next: resolved })
      }
      return [value.value, setter]
    },
    useRef(initial) {
      return slot('ref', () => ({ value: { current: initial } })).value.value
    },
    useCallback(callback, deps) {
      const { value } = slot('callback', () => ({ callback, deps }))
      if (!sameDeps(value.deps, deps)) {
        value.callback = callback
        value.deps = deps
      }
      return value.callback
    },
    useEffect(create, deps) {
      const { index } = slot('effect', () => ({}))
      pendingEffects.push({ index, create, deps })
    },
  }

  function useAnchoredPosition(anchorOptions) {
    anchorCalls.push(anchorOptions)
    React.useEffect(() => {
      if (!anchorOptions.open) return undefined
      const onResize = () => {}
      const onScroll = () => {}
      window.addEventListener('resize', onResize)
      window.addEventListener('scroll', onScroll, true)
      return () => {
        window.removeEventListener('resize', onResize)
        window.removeEventListener('scroll', onScroll, true)
      }
    }, [anchorOptions.open])
    if (!anchorOptions.open) return null
    return Object.hasOwn(options, 'position') ? options.position : { left: 32, top: 48 }
  }

  function useDismissOnOutsidePointer(panelRef, active, close, anchorRef) {
    dismissCalls.push([panelRef, active, close, anchorRef])
    React.useEffect(() => {
      if (!active) return undefined
      const onPointer = () => close(false)
      document.addEventListener('pointerdown', onPointer)
      return () => document.removeEventListener('pointerdown', onPointer)
    }, [active, close, panelRef, anchorRef])
  }

  React.useLayoutEffect = React.useEffect
  const defaultPrimitives = {
    MenuSurface: MENU_SURFACE,
    DisclosureRow: DISCLOSURE_ROW,
    useAnchoredPosition,
    useDismissOnOutsidePointer,
  }
  const primitives = Object.hasOwn(options, 'primitives') ? options.primitives : defaultPrimitives
  const reactDom = Object.hasOwn(options, 'reactDom') ? options.reactDom : { createPortal: React.createPortal }
  const registrations = []
  const ctx = {
    effect: (fn) => fn(),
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
      if (primitives === undefined) throw new Error('MODULE_NOT_FOUND: ' + name)
      return primitives
    }
    if (name === 'react-dom') {
      if (reactDom === undefined) throw new Error('MODULE_NOT_FOUND: ' + name)
      return reactDom
    }
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)

  function expand(node, out = []) {
    if (node === null || node === undefined || typeof node === 'boolean') return out
    if (typeof node === 'string' || typeof node === 'number') {
      out.push({ type: '#text', text: String(node) })
      return out
    }
    if (Array.isArray(node)) {
      for (const child of node) expand(child, out)
      return out
    }
    if (typeof node !== 'object') return out
    if (typeof node.type === 'function') return expand(node.type(node.props || {}), out)
    out.push(node)
    if (node.type === DISCLOSURE_ROW) {
      // les composants hôte ne s’exécutent pas dans le stub Node ; on déplie leurs slots de props réels, pour ne pas manquer une action ou un état écrit uniquement dans headerAccessory.
      expand(node.props?.icon, out)
      expand(node.props?.title, out)
      expand(node.props?.collapsedContent, out)
      expand(node.props?.headerAccessory, out)
    }
    expand(node.props?.children, out)
    return out
  }

  const orbit = registrations.find((item) => item.opts.id === 'session-superagent-orbit')
  function render() {
    cursor = 0
    hookLog = []
    pendingEffects = []
    const tree = orbit.Component({})
    return { tree, nodes: expand(tree), hookLog: [...hookLog], effects: [...pendingEffects] }
  }

  function commitEffects() {
    const next = new Map()
    for (const effect of pendingEffects) {
      const previous = activeEffects.get(effect.index)
      if (previous && sameDeps(previous.deps, effect.deps)) {
        next.set(effect.index, previous)
        continue
      }
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = effect.create()
      next.set(effect.index, { ...effect, cleanup })
    }
    for (const [index, previous] of activeEffects) {
      if (!next.has(index) && typeof previous.cleanup === 'function') previous.cleanup()
    }
    activeEffects.clear()
    for (const [index, effect] of next) activeEffects.set(index, effect)
  }

  const stateIndexes = { watchers: 0, orbitError: 1, open: 2, anchor: 3 }
  function setState(index, value) {
    if (!slots[index]) slots[index] = { kind: 'state', value }
    assert.equal(slots[index].kind, 'state')
    slots[index].value = value
  }
  function renderOrbit(state = {}) {
    for (const [key, value] of Object.entries(state)) {
      if (key in stateIndexes) setState(stateIndexes[key], value)
    }
    return render()
  }

  return {
    document,
    window,
    timers,
    intervals,
    anchorCalls,
    dismissCalls,
    portals,
    stateCalls,
    slots,
    renderOrbit,
    commitEffects,
    setState,
    setPosition(value) { options.position = value },
    resetStateCalls: () => { stateCalls.length = 0 },
    fetchCalls,
  }
}

function attach(node, name) {
  const dom = focusable(name)
  assert.ok(node.ref, name + ' : une ref est requise')
  node.ref.current = dom
  return dom
}

function ringOf(nodes) {
  return one(nodes.filter((node) => node.type === 'button' && node.props['aria-expanded'] !== undefined), 'bouton d’anneau manquant')
}

test('Orbit sur DSH 0.3 · placement au-dessus du bouton dans un portail avec useAnchoredMaxHeight', () => {
  const client = loadClient({ primitives: {
    MenuSurface: MENU_SURFACE, DisclosureRow: DISCLOSURE_ROW, useDismissOnOutsidePointer() {},
    useAnchoredMaxHeight(_ref, cap, _signal, margin) {
      assert.equal(margin, 8)
      return Math.min(300, cap)
    },
  } })
  const first = client.renderOrbit({ watchers: [watcher()], open: true })
  const portal = one(first.nodes.filter(n => n.type === PORTAL), 'portail DSH absent')
  assert.equal(portal.containerInfo, client.document.body)
  const ring = attach(ringOf(first.nodes), 'anneau')
  ring.getBoundingClientRect = () => ({ top: 820, right: 960 })
  const panel = attach(portal.children, 'panneau')
  panel.getBoundingClientRect = () => ({ width: 368, height: 142 })
  client.commitEffects()
  const visible = client.renderOrbit()
  const surface = one(visible.nodes.filter(n => n.type === MENU_SURFACE), 'panneau DSH absent')
  assert.deepEqual({ ...surface.props.style }, {
    position: 'fixed', left: 592, top: undefined, bottom: 88, maxHeight: 300, width: 368, zIndex: 1100, visibility: 'visible',
  })
  client.commitEffects()
  assert.equal(panel.calls.length, 1)
  client.window.innerWidth = 390
  client.window.dispatch('resize')
  const resized = client.renderOrbit()
  assert.equal(resized.nodes.find(n => n.type === MENU_SURFACE).props.style.left, 14)
  client.commitEffects()
  assert.equal(panel.calls.length, 1)
  ring.getBoundingClientRect = () => ({ top: 0, right: 390 })
  client.window.dispatch('scroll')
  const top = client.renderOrbit().nodes.find(n => n.type === MENU_SURFACE)
  assert.equal(top.props.style.bottom, client.window.innerHeight - 142 - 8)
  client.commitEffects()
  client.renderOrbit({ open: false })
  client.commitEffects()
  assert.equal(client.window.listeners.filter(item => ['scroll', 'resize'].includes(item.type)).length, 0)
})

test('le sondage optionnel : l’absence de l’une ou l’autre capacité conserve entièrement l’ancien positionnement StatusOrbit, le z-index arbitrairement élevé et la confirmation locale', () => {
  const full = {
    MenuSurface: MENU_SURFACE,
    DisclosureRow: DISCLOSURE_ROW,
    useAnchoredPosition() {},
    useDismissOnOutsidePointer() {},
  }
  const cases = [
    { primitives: undefined },
    { primitives: full, reactDom: undefined },
    { primitives: full, reactDom: {} },
    { primitives: { ...full, MenuSurface: undefined } },
    { primitives: { ...full, DisclosureRow: undefined } },
    { primitives: { ...full, useAnchoredPosition: undefined } },
    { primitives: { ...full, useDismissOnOutsidePointer: undefined } },
  ]
  for (const options of cases) {
    const client = loadClient(options)
    const { nodes } = client.renderOrbit({ watchers: [watcher()], open: true, anchor: { x: 720, y: 860 } })
    const panel = one(nodes.filter((node) => node.props?.role === 'dialog'), 'ancien dialog manquant en fallback')
    assert.equal(panel.type, 'div')
    assert.equal(panel.props.style.left, 536)
    assert.equal(panel.props.style.bottom, 48)
    assert.equal(panel.props.style.width, 368)
    assert.equal(panel.props.style.zIndex, 2147483000)
    assert.equal(nodes.some((node) => node.type === PORTAL), false)
    assert.equal(client.anchorCalls.length, 0)
    assert.equal(button(nodes, 'Supprimer').type, 'button')
  }
})

test('Orbit natif et local · identifier les homonymes et interdire la vérification d’un suivi suspendu', async () => {
  for (const options of [{}, { primitives: undefined }]) {
    const client = loadClient(options)
    const watchers = [
      watcher('a/b', { provider: 'github' }),
      watcher('a/b', { provider: 'gitlab', host: 'git.exemple.fr', kind: 'repository', id: 'repo:gitlab:git.exemple.fr/a/b#s1', enabled: false }),
    ]
    const { nodes } = client.renderOrbit({ watchers, open: true })
    const rows = nodes.filter(n => hasClass(n, 'sa-dock-row'))
    assert.equal(rows.length, 2)
    const trigger = nodes.find(n => hasClass(n, 'sa-orbit-trigger'))
    const targets = nodes.filter(n => hasClass(n, 'sa-dock-target')).map(textOf)
    for (const [index, name] of ['github.com/a/b · Tickets', 'git.exemple.fr/a/b · Dépôt entier'].entries()) {
      assert.ok(trigger.props.title.includes(name))
      assert.ok(rows[index].props.title.includes(name))
      assert.equal(targets[index], name.replace('/a/b', ''))
      const actions = nodes.filter(n => n.type === 'button' && n.props['aria-description']?.includes(name))
      assert.equal(actions.length, 3)
      const poll = button(actions, 'Vérifier maintenant')
      assert.equal(poll.props.disabled, index === 1)
      if (index) {
        assert.match(poll.props.title, /Reprenez ce suivi/)
        assert.equal(await poll.props.onClick(), false)
      }
    }
    assert.deepEqual(client.fetchCalls.filter(([, opts]) => opts?.method === 'POST'), [])
  }
})

test('Orbit · les composants de DSH masquent le texte externe sans changer l’identifiant envoyé', async () => {
  const external = String.fromCodePoint(0x4e01, 0xff01)
  const entry = watcher('equipe/' + external, { title: 'Session ' + external })
  const client = loadClient()
  const { nodes } = client.renderOrbit({ watchers: [entry], open: true })
  const row = nodes.find(n => n.type === DISCLOSURE_ROW)
  assert.match(row.props.title, /Texte externe masqué/)
  const poll = button(nodes, 'Vérifier maintenant')
  for (const text of [row.props.title, poll.props.title, poll.props['aria-description']]) {
    assert.ok(!text.includes(external))
    assert.ok(!text.includes(String.fromCodePoint(0xff01)))
    assert.match(text, /Texte externe masqué/)
  }
  await poll.props.onClick()
  const post = client.fetchCalls.find(([, opt]) => opt?.method === 'POST')
  assert.equal(JSON.parse(post[1].body).id, entry.id)
})

test('la surface principale DSH part en portal vers body, top/end/8/8, conserve rows/erreurs/actions sans passer center/flip/backdrop/ancien z-index', () => {
  const client = loadClient()
  const row = watcher('a/b', { lastError: 'poll failed' })
  const { nodes } = client.renderOrbit({ watchers: [row], orbitError: 'Écriture refusée', open: true })
  const portal = one(nodes.filter((node) => node.type === PORTAL), 'portal DSH unique manquant')
  const surface = one(nodes.filter((node) => node.type === MENU_SURFACE), 'MenuSurface DSH manquante')
  assert.strictEqual(portal.containerInfo, client.document.body)
  assert.strictEqual(portal.children, surface)
  assert.equal(surface.props.role, 'dialog')
  assert.equal(surface.props.tabIndex, -1)
  assert.equal(surface.props['aria-modal'], undefined)
  assert.equal(surface.props.className, 'dt-card sa-dock-panel')
  const listNode = one(nodes.filter((node) => hasClass(node, 'sa-dock-rows')), 'liste watcher DSH manquante')
  assert.equal(listNode.type, 'ul', 'la liste DSH doit adopter la sémantique ul de conversation QueueDock')
  const rowNode = one(nodes.filter((node) => hasClass(node, 'sa-dock-row')), 'ligne watcher DSH manquante')
  assert.equal(rowNode.type, 'li', 'la ligne watcher DSH doit utiliser li')
  assert.equal(rowNode.props.title.includes('poll failed'), true, 'le title métier ne doit pas être perdu à cause du composant de ligne officiel')
  const officialRow = one(nodes.filter((node) => node.type === DISCLOSURE_ROW), 'DisclosureRow réel DSH manquant')
  assert.equal(officialRow.props.expandable, false)
  assert.equal(officialRow.props.open, false)
  assert.equal(officialRow.props.previewChevron, false)
  assert.equal(officialRow.props.title, 'a/b')
  assert.equal(officialRow.props.titleClassName, 'sa-dock-name')
  assert.ok(officialRow.props.headerAccessory, 'les trois actions watcher doivent rester dans le headerAccessory officiel')
  assert.deepEqual({ ...surface.props.style }, {
    position: 'fixed', left: 32, top: 48, width: 368, zIndex: 1100, visibility: 'visible',
  })
  assert.equal(surface.props.style.bottom, undefined)
  assert.notEqual(surface.props.style.zIndex, 2147483000)
  const anchored = one(client.anchorCalls, 'appel de positionnement manquant')
  assert.deepEqual({ ...anchored }, {
    open: true,
    anchorRef: ringOf(nodes).ref,
    panelRef: surface.ref,
    side: 'top',
    align: 'end',
    gap: 8,
    margin: 8,
  })
  assert.equal('center' in anchored, false)
  assert.equal('flip' in anchored, false)
  const text = nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' ')
  for (const expected of ['a/b', 'Session test', 'Intervalle : 30s', 'poll failed', 'Échec de l’action : Écriture refusée', 'état détaillé et les identifiants']) {
    assert.ok(text.includes(expected), 'il manque à la couche surgissante DSH : ' + expected)
  }
  for (const label of ['Vérifier maintenant', 'Suspendre', 'Supprimer']) assert.ok(button(nodes, label))
  assert.ok(nodes.some((node) => node.type === 'svg' && node.props.viewBox === '0 0 16 16'), 'OrbitMark manquant')
  assert.equal(nodes.some((node) => hasClass(node, 'dt-modal-mask')), false, 'orbit ne doit pas ajouter de backdrop')
})

test('DSH : width métier 252 en état vide, 368 en régime normal ; fermé, les hooks de positionnement et de point extérieur sont quand même appelés', () => {
  const client = loadClient()
  const empty = client.renderOrbit({ watchers: [], open: true })
  assert.equal(one(empty.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante en état vide').props.style.width, 252)
  const closed = client.renderOrbit({ open: false })
  assert.equal(closed.nodes.some((node) => node.type === PORTAL), false)
  assert.deepEqual(client.anchorCalls.map((call) => call.open), [true, false])
  assert.deepEqual(client.dismissCalls.map((call) => call[1]), [true, false])
  assert.deepEqual(closed.hookLog, empty.hookLog, 'open/close ne doit pas changer l’ordre des hooks')

  client.setState(0, [watcher()])
  client.setState(2, true)
  const normal = client.renderOrbit()
  assert.equal(one(normal.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante en régime normal').props.style.width, 368)
  assert.deepEqual(normal.hookLog, empty.hookLog)
})

test('DSH : la focalisation n’a lieu qu’une fois, de position null à visible ; les mises à jour de position suivantes ne volent pas le focus à nouveau', () => {
  const client = loadClient({ position: null })
  const hidden = client.renderOrbit({ watchers: [], open: true })
  const ring = attach(ringOf(hidden.nodes), 'orbit-ring')
  const panel = attach(one(hidden.nodes.filter((node) => node.type === MENU_SURFACE), 'surface cachée manquante'), 'dialog')
  assert.equal(one(hidden.nodes.filter((node) => node.type === MENU_SURFACE), 'surface cachée manquante').props.style.visibility, 'hidden')
  client.commitEffects()
  assert.equal(panel.calls.length, 0, 'la première frame cachée ne doit pas focaliser')

  client.setPosition({ left: 32, top: 48 })
  const visible = client.renderOrbit()
  assert.equal(one(visible.nodes.filter((node) => node.type === MENU_SURFACE), 'surface visible manquante').props.style.visibility, 'visible')
  client.commitEffects()
  assert.equal(panel.calls.length, 1, 'une fois le positionnement visible, la focalisation initiale doit être rejouée')

  client.setPosition({ left: 96, top: 112 })
  client.renderOrbit()
  client.commitEffects()
  assert.equal(panel.calls.length, 1, 'les mises à jour de position suivantes ne doivent pas focaliser à nouveau')
  assert.equal(ring.calls.length, 0, 'le nettoyage des mises à jour de positionnement ne doit pas reprendre l’anneau')
})

test('DSH : la fermeture par point extérieur nettoie symétriquement les listeners sans rendre le focus à l’anneau, le bouton extérieur garde le focus', () => {
  const client = loadClient()
  const opened = client.renderOrbit({ watchers: [watcher()], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  const panel = attach(one(opened.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante'), 'dialog')
  client.commitEffects()
  assert.equal(panel.calls.length, 1, 'après l’ouverture, le focus initial doit être dans le dialog')
  for (const type of ['resize', 'scroll', 'pointerdown', 'keydown']) {
    const target = type === 'resize' || type === 'scroll' ? client.window : client.document
    assert.equal(target.listeners.some((item) => item.type === type), true, 'listener manquant à l’ouverture : ' + type)
  }
  assert.equal(client.document.registrations.some(([type, , capture]) => type === 'mousedown' && capture === true), false)

  const outside = focusable('outside-button')
  client.dismissCalls.at(-1)[2](false)
  outside.focus()
  assert.equal(client.stateCalls.at(-1).next, false)
  const closed = client.renderOrbit()
  assert.deepEqual(closed.hookLog, opened.hookLog)
  client.commitEffects()
  for (const type of ['resize', 'scroll', 'pointerdown', 'keydown']) {
    const target = type === 'resize' || type === 'scroll' ? client.window : client.document
    assert.equal(target.listeners.some((item) => item.type === type), false, 'toujours présent après la fermeture : ' + type)
    assert.equal(target.removals.some(([name]) => name === type), true, 'enregistrement de retrait manquant : ' + type)
  }
  assert.equal(outside.calls.length, 1)
  assert.equal(ring.calls.length, 0, 'le nettoyage de la fermeture par point extérieur ne doit pas reprendre l’anneau au bouton extérieur')
})

test('DSH : Escape prevent/stop puis fermeture, le focus initial va au dialog, le nettoyage rend l’anneau', () => {
  const client = loadClient()
  const opened = client.renderOrbit({ watchers: [], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  const panel = attach(one(opened.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante'), 'dialog')
  client.commitEffects()
  assert.equal(panel.calls.length, 1)
  let prevented = 0
  let stopped = 0
  client.document.dispatch('keydown', {
    key: 'Escape', repeat: false,
    preventDefault() { prevented += 1 },
    stopPropagation() { stopped += 1 },
  })
  assert.equal(prevented, 1)
  assert.equal(stopped, 1)
  assert.equal(client.stateCalls.at(-1).next, false)
  const closed = client.renderOrbit()
  assert.deepEqual(closed.hookLog, opened.hookLog)
  client.commitEffects()
  assert.equal(ring.calls.length, 1)
  assert.equal(client.document.listeners.some((item) => item.type === 'keydown'), false)
})

test('DSH : la suppression ferme d’abord orbit puis ouvre la Modal ; le cleanup de confirm ne vole pas le focus de la Modal, seul annuler rend explicitement le focus à l’anneau', () => {
  const client = loadClient()
  const row = watcher()
  const opened = client.renderOrbit({ watchers: [row], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  attach(one(opened.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante'), 'dialog')
  client.commitEffects()
  const deletedButton = focusable('unmounted-delete-button')
  client.document.activeElement = deletedButton
  client.resetStateCalls()

  button(opened.nodes, 'Supprimer').props.onClick()
  assert.deepEqual(client.stateCalls.slice(0, 2).map((call) => call.index), [2, 3])
  assert.equal(client.stateCalls[0].next, false, 'orbit doit d’abord se fermer')
  assert.strictEqual(client.stateCalls[1].next, row, 'puis sélectionner le watcher à supprimer pour ouvrir la confirmation')

  const confirming = client.renderOrbit()
  const modalCancel = focusable('modal-cancel')
  modalCancel.focus()
  client.document.activeElement = modalCancel
  // Aligné sur la preuve du vrai Chromium : le focus initial de la Modal est déjà arrivé, le cleanup d’Orbit s’exécute ensuite.
  client.commitEffects()
  assert.equal(modalCancel.calls.length, 1)
  assert.equal(ring.calls.length, 0, 'le cleanup de confirm d’Orbit ne doit pas écraser le focus initial de la Modal')
  assert.equal(confirming.nodes.some((node) => node.type === PORTAL || node.type === MENU_SURFACE), false, 'pendant la confirmation, orbit ne doit pas couvrir la Modal')
  const modal = one(localModals(confirming.nodes), 'Modal de confirmation locale avec modalContext=orbit manquante')
  assert.equal(modal.props['aria-modal'], 'true')
  assert.ok(confirming.nodes.some((node) => hasClass(node, 'dt-modal-mask')))
  button(confirming.nodes, 'Annuler').props.onClick()
  assert.equal(ring.calls.at(-1).length, 0)
  assert.equal(deletedButton.calls.length, 0, 'ne doit pas rendre le focus au bouton de suppression démonté')

  const cancelled = client.renderOrbit()
  client.commitEffects()
  assert.equal(localModals(cancelled.nodes).length, 0)
  assert.equal(ring.calls.length, 1, 'seul onConfirmClose peut explicitement rendre le focus à l’anneau, une seule fois, à l’annulation')
})

test('DSH : la suppression terminée n’émet qu’un seul delete, après la fermeture de la confirmation le focus revient à l’anneau et non au bouton démonté', async () => {
  const calls = []
  const client = loadClient({
    fetch: async (...args) => {
      calls.push(args)
      return response({ watchers: [] })
    },
  })
  const row = watcher()
  const opened = client.renderOrbit({ watchers: [row], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  attach(one(opened.nodes.filter((node) => node.type === MENU_SURFACE), 'surface manquante'), 'dialog')
  client.commitEffects()
  const deletedButton = focusable('unmounted-delete-button')
  client.document.activeElement = deletedButton
  button(opened.nodes, 'Supprimer').props.onClick()
  const confirming = client.renderOrbit()
  const modalCancel = focusable('modal-cancel')
  modalCancel.focus()
  client.document.activeElement = modalCancel
  client.commitEffects()
  assert.equal(localModals(confirming.nodes).length, 1)
  assert.equal(ring.calls.length, 0, 'le cleanup de confirm ne doit pas voler le focus initial de la Modal')

  assert.equal(await button(confirming.nodes, 'Confirmer la suppression').props.onClick(), true)
  const writes = calls.filter(([, init]) => init?.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0][1].body), { action: 'delete', id: 'a/b#s1' })
  assert.equal(deletedButton.calls.length, 0)
  assert.equal(ring.calls.length, 1, 'après l’achèvement, seul onConfirmClose peut explicitement rendre le focus à l’anneau, une seule fois')
  const done = client.renderOrbit()
  client.commitEffects()
  assert.equal(localModals(done.nodes).length, 0)
  assert.equal(done.nodes.some((node) => node.type === PORTAL), false)
})

test('DSH : sur un viewport étroit, width=368 est réduit à la viewport moins 16, sans débordement à gauche', () => {
  const client = loadClient()
  client.window.innerWidth = 320
  const opened = client.renderOrbit({ watchers: [watcher()], open: true })
  const surface = one(opened.nodes.filter((node) => node.type === MENU_SURFACE), 'surface d’écran étroit manquante')
  assert.equal(surface.props.style.width, 304)
})

test('Orbit immédiat/pause/reprise : le verrou busy synchrone bloque le double-clic, le texte pending est visible et le déverrouillage suit le succès', async () => {
  for (const scenario of [
    { label: 'Vérifier maintenant', pendingLabel: 'Vérification…', action: 'poll', enabled: true },
    { label: 'Suspendre', pendingLabel: 'Suspension…', action: 'pause', enabled: true },
    { label: 'Reprendre', pendingLabel: 'Reprise…', action: 'resume', enabled: false },
  ]) {
    const post = deferred()
    const calls = []
    const client = loadClient({
      fetch: (url, init) => {
        calls.push([url, init])
        if (init?.method === 'POST' && calls.filter(([, options]) => options?.method === 'POST').length === 1) {
          return post.promise
        }
        return Promise.resolve(response(init?.method === 'POST' ? { ok: true } : { watchers: [watcher('a/b', { enabled: scenario.enabled })] }))
      },
    })
    const row = watcher('a/b', { enabled: scenario.enabled })
    const opened = client.renderOrbit({ watchers: [row], open: true })
    const first = button(opened.nodes, scenario.label).props.onClick()
    const duplicate = button(opened.nodes, scenario.label).props.onClick()
    assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 1,
      scenario.action + ' : le double-clic sur la même pending ne doit produire qu’un seul POST')
    assert.equal(await duplicate, false, scenario.action + ' : l’action répétée doit être refusée par le verrou synchrone')

    const pending = client.renderOrbit()
    const pendingButton = button(pending.nodes, scenario.pendingLabel)
    assert.equal(pendingButton.props.disabled, true, scenario.action + ' : pending doit désactiver l’action d’origine')
    assert.equal(pendingButton.props['aria-busy'], 'true', scenario.action + ' : pending doit avoir un état occupé accessible')
    assert.ok(hasClass(pendingButton, 'dt-btn-busy'), scenario.action + ' : pending doit reprendre le style busy officiel')

    post.resolve(response({ ok: true }))
    assert.equal(await first, true, scenario.action + ' : l’action réussie renvoie toujours true selon le contrat d’origine')
    const settled = client.renderOrbit()
    assert.equal(button(settled.nodes, scenario.label).props.disabled, false, scenario.action + ' : le déverrouillage doit suivre le succès')
    await button(settled.nodes, scenario.label).props.onClick()
    const writes = calls.filter(([, init]) => init?.method === 'POST')
    assert.equal(writes.length, 2, scenario.action + ' : un nouveau clic explicite après déverrouillage doit pouvoir s’exécuter à nouveau')
    assert.ok(writes.every(([, init]) => JSON.parse(init.body).action === scenario.action))
  }
})

test('Orbit : après un échec d’écriture, busy est libéré, l’erreur reste visible et une reprise explicite peut réussir', async () => {
  const calls = []
  const client = loadClient({
    fetch: async (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST' && calls.filter(([, options]) => options?.method === 'POST').length === 1) {
        return response({ error: 'poll denied' }, false, 500)
      }
      return response(init?.method === 'POST' ? { ok: true } : { watchers: [watcher()] })
    },
  })
  const opened = client.renderOrbit({ watchers: [watcher()], open: true })
  assert.equal(await button(opened.nodes, 'Vérifier maintenant').props.onClick(), false)
  const failed = client.renderOrbit()
  assert.equal(button(failed.nodes, 'Vérifier maintenant').props.disabled, false, 'après un échec, l’action ne doit pas rester définitivement désactivée')
  assert.ok(failed.nodes.some((node) => node.props?.role === 'alert' && textOf(node).includes('poll denied')))
  assert.equal(await button(failed.nodes, 'Vérifier maintenant').props.onClick(), true, 'la reprise explicite après échec doit pouvoir s’exécuter')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 2)
})

test('Anneau · une commande ancienne et sa confirmation attendent une lecture réussie', async () => {
  const row = watcher('a/b', { actionRevision: 'b'.repeat(64) })
  const posts = []
  const client = loadClient({
    fetch: async (url, init) => {
      if (init?.method === 'POST') posts.push(JSON.parse(init.body))
      return String(url).endsWith('/state') && offline ? response({}, false, 500) : response({ watchers: [row] })
    },
  })
  let offline = true
  const opened = client.renderOrbit({ watchers: [row], open: true, anchor: row })
  client.commitEffects()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await button(opened.nodes, 'Confirmer la suppression').props.onClick(), false)
  const stale = client.renderOrbit()
  assert.equal(button(stale.nodes, 'Confirmer la suppression').props.disabled, true)
  assert.ok(!button(stale.nodes, 'Annuler').props.disabled)
  assert.deepEqual(posts, [])
  offline = false
  await client.intervals[0].callback()
  const fresh = client.renderOrbit()
  assert.equal(await button(fresh.nodes, 'Confirmer la suppression').props.onClick(), true)
  assert.deepEqual(posts.map(p => [p.action, p.expectedActionRevision]), [['delete', row.actionRevision]])
})

test('Anneau · la confirmation ouverte avant un changement de règle reste liée à la révision initiale', async () => {
  const before = watcher('a/b', { createdAt: '2026-12-01T10:00:00Z', actionRevision: 'b'.repeat(64) })
  const after = { ...before, actionRevision: 'c'.repeat(64) }
  const posts = []
  const client = loadClient({
    fetch: async (url, init) => {
      if (init?.method === 'POST') posts.push(JSON.parse(init.body))
      return response({ watchers: [after] })
    },
  })
  client.renderOrbit({ watchers: [before], open: true, anchor: before })
  client.commitEffects()
  await new Promise(resolve => setImmediate(resolve))
  const { nodes } = client.renderOrbit()
  const confirm = button(nodes, 'Confirmer la suppression')
  assert.equal(confirm.props.disabled, true)
  assert.match(textOf(nodes), /Ce suivi a changé/)
  assert.equal(await confirm.props.onClick(), false)
  assert.deepEqual(posts, [])
  assert.ok(!button(nodes, 'Annuler').props.disabled)
})

test('Anneau · une panne conserve la dernière liste, un refus retire aussi la confirmation ouverte', async () => {
  const values = [response({}, false, 500), response({}, false, 403), response({ watchers: [watcher('nouveau/depot')] })]
  const client = loadClient({
    fetch: async url => String(url).endsWith('/state') ? values.shift() : response({ ok: true }),
  })
  const before = watcher('ancien/depot')
  client.renderOrbit({ watchers: [before], open: true, anchor: before })
  client.commitEffects()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(client.slots[0].value[0].repo, 'ancien/depot')
  await client.intervals[0].callback()
  assert.equal(client.slots[0].value, null)
  assert.equal(client.slots[3].value, null)
  const hidden = textOf(client.renderOrbit().nodes)
  assert.ok(!hidden.includes('ancien/depot'))
  assert.match(hidden, /DSH/)
  await client.intervals[0].callback()
  assert.equal(client.slots[0].value[0].repo, 'nouveau/depot')
  assert.equal(client.slots[1].value, null)
})

test('Orbit /state concurrent : une ancienne réponse ne doit pas écraser le nouveau watcher, le dernier succès efface l’erreur de lecture', async () => {
  const older = deferred()
  const newer = deferred()
  const pendingReads = [older, newer]
  const reads = []
  const client = loadClient({
    fetch: (url) => {
      if (String(url).endsWith('/state')) {
        reads.push(url)
        return pendingReads.shift().promise
      }
      return Promise.resolve(response({ ok: true }))
    },
  })
  client.renderOrbit({ watchers: null, orbitError: 'Échec de la lecture : offline', open: true })
  client.commitEffects()
  assert.equal(reads.length, 1, 'le montage doit lancer le premier /state')
  assert.equal(client.intervals.length, 1, 'le montage doit enregistrer le polling')
  const latest = client.intervals[0].callback()
  assert.equal(reads.length, 2, 'même tant que le précédent n’est pas terminé, le numéro de série doit permettre de départager les réponses concurrentes')

  newer.resolve(response({ watchers: [watcher('new/state', { title: 'Nouvel état' })] }))
  await latest
  const fresh = client.renderOrbit()
  assert.equal(client.slots[0].value[0].repo, 'new/state', 'la réponse plus récente doit primer')
  assert.ok(textOf(fresh.nodes).includes('Nouvel état'))
  assert.ok(!textOf(fresh.nodes).includes('Échec de la lecture : offline'), 'le dernier succès doit effacer l’erreur de lecture')

  older.resolve(response({ watchers: [watcher('old/state', { title: 'Ancien état' })] }))
  await new Promise((resolve) => setImmediate(resolve))
  const settled = client.renderOrbit()
  assert.equal(client.slots[0].value[0].repo, 'new/state', 'le nouveau watcher doit être conservé même après le retour de l’ancienne réponse')
  assert.ok(textOf(settled.nodes).includes('Nouvel état'))
  assert.ok(!textOf(settled.nodes).includes('Ancien état'), 'l’ancienne réponse ne doit pas recouvrir le nouveau watcher')
})

test('Orbit /state concurrent : un ancien échec de lecture ne doit pas écraser un succès plus récent ni son résultat d’effacement d’erreur', async () => {
  const older = deferred()
  const newer = deferred()
  const pendingReads = [older, newer]
  const client = loadClient({
    fetch: (url) => String(url).endsWith('/state')
      ? pendingReads.shift().promise
      : Promise.resolve(response({ ok: true })),
  })
  client.renderOrbit({ watchers: null, orbitError: 'Échec de la lecture : previous', open: true })
  client.commitEffects()
  const latest = client.intervals[0].callback()
  newer.resolve(response({ watchers: [watcher('new/state')] }))
  await latest
  older.resolve(response({ error: 'stale-offline' }, false, 500))
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(client.slots[0].value[0].repo, 'new/state')
  assert.equal(client.slots[1].value, null, 'après l’effacement d’erreur par le dernier succès, l’ancien échec ne doit plus écrire d’erreur')
  assert.equal(client.stateCalls.some((call) => call.index === 1 && String(call.next).includes('stale-offline')), false)
})

test('Orbit : un échec de suppression reste dans la Modal courante, busy interdit le dismiss, la fermeture n’arrive qu’après une reprise réussie', async () => {
  const post = deferred()
  const calls = []
  const client = loadClient({
    fetch: (url, init) => {
      calls.push([url, init])
      const writeCount = calls.filter(([, options]) => options?.method === 'POST').length
      if (init?.method === 'POST' && writeCount === 1) return post.promise
      return Promise.resolve(response(init?.method === 'POST' ? { ok: true } : { watchers: [] }))
    },
  })
  const row = watcher()
  const opened = client.renderOrbit({ watchers: [row], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  button(opened.nodes, 'Supprimer').props.onClick()
  const confirming = client.renderOrbit()
  const modal = one(localModals(confirming.nodes), 'la Modal de confirmation doit s’afficher avant la suppression')
  const first = button(confirming.nodes, 'Confirmer la suppression').props.onClick()
  assert.equal(await button(confirming.nodes, 'Confirmer la suppression').props.onClick(), false, 'le clic répété sur confirmer doit être bloqué par busyRef')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 1)
  const close = one(confirming.nodes.filter((node) => node.type === 'button' && node.props['aria-label'] === 'Fermer'), 'bouton de fermeture de la Modal manquant')
  assert.equal(close.props.onClick(), false, 'pendant la pending de suppression, Escape/masque/fermeture ne doivent pas faire perdre à l’erreur sa position visible courante')

  post.resolve(response({ error: 'delete denied' }, false, 500))
  assert.equal(await first, false, 'un échec de suppression ne doit pas se fermer comme un succès')
  const failed = client.renderOrbit()
  const failedModal = one(localModals(failed.nodes), 'après un échec de suppression, la Modal de confirmation doit être conservée pour la reprise')
  const alerts = failed.nodes.filter((node) => node.props?.role === 'alert' && textOf(node).includes('delete denied'))
  assert.equal(alerts.length, 1, 'l’erreur de suppression doit s’afficher dans la Modal de confirmation courante, pas seulement dans l’Orbit déjà fermé')
  assert.ok(textOf(failedModal).includes('Échec de la suppression : delete denied'), 'role=alert doit se trouver dans le sous-arbre de la Modal courante')
  assert.equal(button(failed.nodes, 'Confirmer la suppression').props.disabled, false, 'après un échec, le busy du bouton de confirmation doit être levé')

  assert.equal(await button(failed.nodes, 'Confirmer la suppression').props.onClick(), true, 'la fermeture n’est autorisée qu’après une reprise explicite réussie')
  const done = client.renderOrbit()
  assert.equal(localModals(done.nodes).length, 0, 'la Modal de confirmation ne se ferme qu’après une reprise réussie')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 2)
  assert.equal(ring.calls.length, 1, 'après la fermeture réussie, le focus doit quand même revenir à l’anneau')
})

test('Orbit : après un échec de suppression, Escape peut toujours annuler de lui-même, rend le focus à l’anneau et ne renvoie pas la requête', async () => {
  const calls = []
  const client = loadClient({
    fetch: async (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') return response({ error: 'delete denied' }, false, 500)
      return response({ watchers: [watcher()] })
    },
  })
  const opened = client.renderOrbit({ watchers: [watcher()], open: true })
  const ring = attach(ringOf(opened.nodes), 'orbit-ring')
  button(opened.nodes, 'Supprimer').props.onClick()
  const confirming = client.renderOrbit()
  client.commitEffects()
  assert.equal(await button(confirming.nodes, 'Confirmer la suppression').props.onClick(), false)
  const failed = client.renderOrbit()
  client.commitEffects()
  assert.equal(localModals(failed.nodes).length, 1)
  client.resetStateCalls()

  let prevented = 0
  client.document.dispatch('keydown', { key: 'Escape', preventDefault() { prevented += 1 } })
  assert.equal(prevented, 1)
  assert.ok(client.stateCalls.some((call) => call.index === 3 && call.next === null), 'Escape ne ferme que la confirmation, n’exécute pas la suppression')
  const done = client.renderOrbit()
  client.commitEffects()
  assert.equal(localModals(done.nodes).length, 0)
  assert.equal(done.nodes.some((node) => node.type === PORTAL || node.type === MENU_SURFACE), false)
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 1, 'Escape ne doit pas renvoyer delete')
  assert.equal(ring.calls.length, 1, 'après l’échec, l’Escape volontaire doit quand même rendre le focus à l’anneau')
})
