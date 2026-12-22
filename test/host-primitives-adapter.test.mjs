import test from 'node:test'
import assert from 'node:assert/strict'

import { createHostUi, dismissToast } from '../ui-host-primitives.js'

const ELEMENT = Symbol.for('react.element')

function harness(overrides = {}) {
  const stateUpdates = []
  const effects = []
  const React = {
    createElement(type, props, ...children) {
      const { key, ref, ...rest } = props || {}
      const node = {
        $$typeof: ELEMENT,
        type,
        props: { ...rest, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) },
      }
      if (key !== undefined) node.key = key
      if (ref !== undefined) node.ref = ref
      return node
    },
    cloneElement(element, config, ...children) {
      const { key = element.key, ref = element.ref, ...rest } = config || {}
      const props = { ...element.props, ...rest }
      if (children.length > 0) {
        props.children = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)
      }
      const node = { $$typeof: ELEMENT, type: element.type, props }
      if (key !== undefined) node.key = key
      if (ref !== undefined) node.ref = ref
      return node
    },
    isValidElement(value) {
      return Boolean(value && value.$$typeof === ELEMENT)
    },
    useState(initial) {
      return [initial, (next) => stateUpdates.push(next)]
    },
    useRef(initial) {
      return { current: initial }
    },
    useCallback(callback) {
      return callback
    },
    useEffect(create, deps) {
      effects.push({ create, deps })
    },
  }
  const primitives = {
    Modal: function HostModal() {},
    Toast: function HostToast() {},
    Tooltip: function HostTooltip() {},
    IconWarningOutlineMedium: function WarningIcon() {},
    IconQuestionOutlineMedium: function QuestionIcon() {},
    IconInfoOutlineMedium: function InfoIcon() {},
    ...overrides,
  }
  return { React, primitives, stateUpdates, effects, ui: createHostUi({ React, primitives }) }
}

function persistentTooltipHarness() {
  const context = harness()
  const refs = []
  const states = []
  let refCursor = 0
  let stateCursor = 0
  context.React.useState = (initial) => {
    const index = stateCursor++
    if (!states[index]) states[index] = { value: initial }
    return [states[index].value, (next) => {
      context.stateUpdates.push(next)
      states[index].value = typeof next === 'function' ? next(states[index].value) : next
    }]
  }
  context.React.useRef = (initial) => {
    const index = refCursor++
    if (!refs[index]) refs[index] = { current: initial }
    return refs[index]
  }
  context.renderTooltip = (props) => {
    refCursor = 0
    stateCursor = 0
    return context.ui.Tooltip(props)
  }
  return context
}

function fakeFocusable(document) {
  const descendants = new Set()
  return {
    isConnected: true,
    focusCalls: [],
    contains(candidate) {
      return candidate === this || descendants.has(candidate)
    },
    addDescendant(node) {
      descendants.add(node)
    },
    focus(options) {
      this.focusCalls.push(options)
      document.activeElement = this
    },
  }
}

function withFakeDom(run) {
  const registrations = []
  const removals = []
  const fakeWindow = {
    addEventListener(...args) { registrations.push(args) },
    removeEventListener(...args) { removals.push(args) },
  }
  const fakeDocument = { activeElement: null }
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow })
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: fakeDocument })
    return run({ fakeWindow, fakeDocument, registrations, removals })
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  }
}

test('Modal : open=false renvoie null ; à l’ouverture, il se contente de transmettre à la Modal DSH et ajoute le libellé de fermeture en français', () => {
  const { React, primitives, ui } = harness()
  const onClose = () => {}
  const footer = React.createElement('button', null, 'Confirmer')
  const child = React.createElement('p', null, 'Contenu')
  const props = { open: false, title: 'Titre', description: 'Description', footer, onClose, className: 'dt-wide', children: child }
  assert.equal(ui.Modal(props), null)

  const node = ui.Modal({ ...props, open: true })
  assert.equal(node.type, primitives.Modal)
  assert.equal(node.props.open, true)
  assert.equal(node.props.title, 'Titre')
  assert.equal(node.props.description, 'Description')
  assert.equal(node.props.footer, footer)
  assert.equal(node.props.onClose, onClose)
  assert.equal(node.props.className, 'dt-wide')
  assert.equal(node.props.closeLabel, 'Fermer')
  assert.deepEqual(node.props.children, [child])
})

test('Toast : key=item.id, holdMs=3000, success n’écrase pas la coche intégrée de l’hôte, onDone ne renvoie que l’id', () => {
  const { ui } = harness()
  const notice = { item: { id: 'repère', text: 'Suivi suspendu', tone: 'info' }, onDone() {} }
  assert.equal(ui.Toast(notice).props.icon, undefined)
  const host = harness({ IconInfoOutlineRegular: function Info() {} })
  const info = host.ui.Toast(notice)
  assert.equal(info.props.icon.type, host.primitives.IconInfoOutlineRegular)
  assert.equal(info.props.icon.props.className, 'sa-toast-symbol')
  const done = []
  const node = ui.Toast({ item: { id: 'notice-1', text: 'Enregistré', tone: 'success' }, onDone: (...args) => done.push(args) })
  assert.equal(node.key, 'notice-1')
  assert.equal(node.props.key, undefined, 'la key du vrai React ne doit pas rester dans les props')
  assert.equal(node.props.text, 'Enregistré')
  assert.equal(node.props.tone, 'success')
  assert.equal(node.props.holdMs, 3000)
  assert.equal(node.props.icon, undefined)
  node.props.onDone('Argument à ne pas transmettre')
  assert.deepEqual(done, [['notice-1']])
})

test('Toast : error utilise explicitement l’icône warning de l’hôte ; un item vide ne rend rien', () => {
  const { primitives, ui } = harness()
  const node = ui.Toast({ item: { id: 7, text: 'Échec', tone: 'error' }, onDone() {} })
  assert.equal(node.key, 7)
  assert.equal(node.props.icon.type, primitives.IconWarningOutlineMedium)
  assert.equal(ui.Toast({ item: null, onDone() {} }), null)
})

test('Tooltip : label et paramètres de positionnement transmis, un children personnalisé ne fait qu’ajouter une ref fusionnée, sans régression des props et de la ref d’origine', () => {
  const { React, primitives, ui } = harness()
  const originalRef = { current: null }
  const onMouseEnter = () => {}
  const onFocus = () => {}
  const onClick = () => {}
  const trigger = React.createElement('button', {
    ref: originalRef, type: 'button', className: 'custom', onMouseEnter, onFocus, onClick,
  }, 'Aide')
  const originalTriggerProps = { ...trigger.props }
  const node = ui.Tooltip({ text: 'Description', icon: React.createElement(primitives.IconInfoOutlineMedium), warn: true, children: trigger })
  assert.equal(node.type, primitives.Tooltip)
  assert.equal(node.props.label, 'Description')
  assert.equal(node.props.side, 'top')
  assert.equal(node.props.portal, true)
  assert.equal(node.props.openOnClick, true)
  assert.equal(node.props.gap, 8)

  const adapted = node.props.children[0]
  assert.notStrictEqual(adapted, trigger, 'la couche d’adaptation a besoin de cloneElement pour injecter la ref')
  assert.equal(adapted.type, 'button')
  assert.deepEqual(trigger.props, originalTriggerProps, 'cloneElement ne doit pas modifier l’element d’origine')
  assert.equal(adapted.props.type, 'button')
  assert.equal(adapted.props.className, 'custom')
  assert.strictEqual(adapted.props.onMouseEnter, onMouseEnter)
  assert.strictEqual(adapted.props.onFocus, onFocus)
  assert.strictEqual(adapted.props.onClick, onClick)
  assert.deepEqual(adapted.props.children, ['Aide'])
  assert.equal(typeof adapted.ref, 'function')
  const domNode = {}
  adapted.ref(domNode)
  assert.strictEqual(originalRef.current, domNode)
  adapted.ref(null)
  assert.strictEqual(originalRef.current, null)
})

test('Tooltip : le trigger par défaut conserve le button et le style warn de InfoTip, l’icône vient de l’hôte', () => {
  const { primitives, ui } = harness()
  const node = ui.Tooltip({ text: 'Description du risque', warn: true })
  const trigger = node.props.children[0]
  assert.equal(trigger.type, 'button')
  assert.equal(trigger.props.type, 'button')
  assert.equal(trigger.props.className, 'dt-info dt-info-warn')
  assert.equal(trigger.props['aria-label'], 'Description du risque')
  assert.equal(trigger.props.children[0].type, primitives.IconQuestionOutlineMedium)
})

test('Tooltip scroll-close : quand le focus est sur le trigger, la key s’incrémente et le focus est restauré, ref/cleanup symétriques et pas de régression des props d’origine', () => {
  const { React, primitives, stateUpdates, effects, renderTooltip } = persistentTooltipHarness()
  const onMouseEnter = () => {}
  const onFocus = () => {}
  const onClick = () => {}
  const originalRef = { current: null }
  const trigger = React.createElement('button', {
    ref: originalRef, type: 'button', className: 'custom', onMouseEnter, onFocus, onClick,
  }, 'Aide')
  const originalTriggerProps = { ...trigger.props }
  const originalProps = { text: 'Description', warn: true, children: trigger }
  const first = renderTooltip(originalProps)
  const firstTrigger = first.props.children[0]
  assert.equal(first.key, 0)
  assert.equal(first.props.disabled, false, 'un hover/focus/click ordinaire doit laisser la Tooltip officielle utilisable')
  assert.equal(effects.length, 2)
  assert.deepEqual(effects[0].deps, [])
  assert.deepEqual(effects[1].deps, [0])

  withFakeDom(({ fakeDocument, registrations, removals }) => {
    const oldTrigger = fakeFocusable(fakeDocument)
    const newTrigger = fakeFocusable(fakeDocument)
    assert.equal(typeof firstTrigger.ref, 'function')
    firstTrigger.ref(oldTrigger)
    assert.strictEqual(originalRef.current, oldTrigger)

    const cleanup = effects[0].create()
    assert.equal(effects[1].create(), undefined, 'aucun focus à restaurer au premier montage')
    assert.deepEqual(oldTrigger.focusCalls, [])
    assert.equal(registrations.length, 1)
    assert.equal(registrations[0].length, 3)
    const [eventName, listener, capture] = registrations[0]
    assert.equal(eventName, 'scroll')
    assert.equal(typeof listener, 'function')
    assert.equal(capture, true)

    fakeDocument.activeElement = oldTrigger
    const scrollEvent = { type: 'scroll', target: { id: 'nested-scroller' } }
    assert.equal(listener(scrollEvent), undefined)
    assert.equal(typeof stateUpdates[0], 'function')
    assert.equal(stateUpdates[0](4), 5, 'l’incrémentation doit se faire en fonction, sans traiter le scroll event comme une nouvelle key')
    assert.equal(stateUpdates[1], true, 'la frame de remount de restauration du focus doit désactiver temporairement l’ouverture par focus officiel')

    const remounted = renderTooltip(originalProps)
    const remountedTrigger = remounted.props.children[0]
    assert.equal(first.key, 0)
    assert.equal(remounted.key, 1)
    assert.equal(remounted.props.disabled, true, 'disabled doit couvrir la dispatchation synchrone du focus programmatique')
    assert.equal(remounted.type, primitives.Tooltip)
    assert.equal(remounted.props.label, 'Description')
    assert.equal(remounted.props.side, 'top')
    assert.equal(remounted.props.portal, true)
    assert.equal(remounted.props.openOnClick, true)
    assert.equal(remounted.props.gap, 8)
    assert.deepEqual(effects[3].deps, [1])
    assert.deepEqual(trigger.props, originalTriggerProps)
    assert.strictEqual(remountedTrigger.props.onMouseEnter, onMouseEnter)
    assert.strictEqual(remountedTrigger.props.onFocus, onFocus)
    assert.strictEqual(remountedTrigger.props.onClick, onClick)
    assert.equal(registrations.length, 1, 'le faux effect n’exécute que le premier tour ; deps=[] est enregistré à part')

    // Simulation du commit d’un HostTooltip keyé : l’ancienne ref se vide symétriquement, la nouvelle ref s’attache avant l’effect passif.
    firstTrigger.ref(null)
    assert.strictEqual(originalRef.current, null)
    remountedTrigger.ref(newTrigger)
    assert.strictEqual(originalRef.current, newTrigger)
    assert.equal(effects[3].create(), undefined)
    assert.deepEqual(newTrigger.focusCalls, [{ preventScroll: true }])
    assert.strictEqual(fakeDocument.activeElement, newTrigger)
    assert.equal(stateUpdates.at(-1), false, 'dès le retour du focus, il faut rétablir immédiatement le hover/focus/click officiel')

    const settled = renderTooltip(originalProps)
    assert.equal(settled.key, 1, 'le rétablissement de disabled=false ne doit pas remonter de remount ni effacer le focus')
    assert.equal(settled.props.disabled, false)
    assert.strictEqual(fakeDocument.activeElement, newTrigger)

    assert.equal(typeof cleanup, 'function')
    cleanup()
    assert.equal(removals.length, 1)
    assert.equal(removals[0].length, 3)
    assert.equal(removals[0][0], 'scroll')
    assert.strictEqual(removals[0][1], listener)
    assert.equal(removals[0][2], true)
    remountedTrigger.ref(null)
    assert.strictEqual(originalRef.current, null)
  })
})

test('Tooltip scroll-close : si le focus est ailleurs avant le défilement, ne pas voler le focus au nouveau trigger', () => {
  const { React, effects, renderTooltip } = persistentTooltipHarness()
  const trigger = React.createElement('button', { type: 'button' }, 'Aide')
  const first = renderTooltip({ text: 'Description', children: trigger })
  const firstTrigger = first.props.children[0]

  withFakeDom(({ fakeDocument, registrations }) => {
    const oldTrigger = fakeFocusable(fakeDocument)
    const newTrigger = fakeFocusable(fakeDocument)
    const outside = fakeFocusable(fakeDocument)
    firstTrigger.ref(oldTrigger)
    const cleanup = effects[0].create()
    effects[1].create()
    const listener = registrations[0][1]
    fakeDocument.activeElement = outside
    listener({ type: 'scroll' })

    const remounted = renderTooltip({ text: 'Description', children: trigger })
    const remountedTrigger = remounted.props.children[0]
    assert.equal(remounted.key, 1)
    firstTrigger.ref(null)
    remountedTrigger.ref(newTrigger)
    effects[3].create()
    assert.deepEqual(newTrigger.focusCalls, [])
    assert.strictEqual(fakeDocument.activeElement, outside)
    cleanup()
  })
})

test('Tooltip scroll-close : même quand le focus est à l’intérieur du trigger, il est rendu au nouveau trigger', () => {
  const { React, effects, renderTooltip } = persistentTooltipHarness()
  const trigger = React.createElement('button', { type: 'button' }, React.createElement('span', null, 'Aide'))
  const first = renderTooltip({ text: 'Description', children: trigger })
  const firstTrigger = first.props.children[0]

  withFakeDom(({ fakeDocument, registrations }) => {
    const oldTrigger = fakeFocusable(fakeDocument)
    const newTrigger = fakeFocusable(fakeDocument)
    const descendant = { id: 'inside-trigger' }
    oldTrigger.addDescendant(descendant)
    firstTrigger.ref(oldTrigger)
    const cleanup = effects[0].create()
    effects[1].create()
    const listener = registrations[0][1]
    fakeDocument.activeElement = descendant
    listener({ type: 'scroll' })

    const remounted = renderTooltip({ text: 'Description', children: trigger })
    const remountedTrigger = remounted.props.children[0]
    firstTrigger.ref(null)
    remountedTrigger.ref(newTrigger)
    effects[3].create()
    assert.deepEqual(newTrigger.focusCalls, [{ preventScroll: true }])
    assert.strictEqual(fakeDocument.activeElement, newTrigger)
    cleanup()
  })
})

test('Tooltip : children refuse les chaînes, les tableaux et null ; sans primitive, erreur explicite au lieu de dessiner une Tooltip de remplacement', () => {
  const { React, ui } = harness()
  const trigger = React.createElement('button', null, 'Aide')
  for (const children of ['Texte', [trigger], null]) {
    assert.throws(() => ui.Tooltip({ text: 'Description', children }), /un seul élément React/)
  }

  const missing = harness({ Tooltip: undefined })
  assert.throws(
    () => missing.ui.Tooltip({ text: 'Description', children: trigger }),
    /Le composant DSH Tooltip requis par la fenêtre est indisponible/,
  )
})

test('Tooltip : sans React.cloneElement, erreur lisible au lieu d’un plantage en profondeur du rendu', () => {
  const { React, ui } = harness()
  delete React.cloneElement
  const trigger = React.createElement('button', null, 'Aide')
  assert.throws(() => ui.Tooltip({ text: 'Description', children: trigger }), /React\.cloneElement/)
})

test('dismissToast : fonction pure qui ne vide que lorsque l’id est exactement identique, un ancien callback conserve le nouvel item', () => {
  const current = { id: 'new', text: 'Nouvelle notification', tone: 'success' }
  assert.strictEqual(dismissToast(current, 'old'), current)
  assert.strictEqual(dismissToast(current, 'old'), current)
  assert.equal(dismissToast(current, 'new'), null)
  assert.equal(dismissToast(null, 'old'), null)
})

test('createToastState : notify ne remplace que l’item courant, dismiss exécute le id guard par mise à jour fonctionnelle, sans timer propre', () => {
  const { ui, stateUpdates } = harness()
  const state = ui.createToastState()
  assert.equal(state.item, null)
  assert.equal(state.notify('Première', 'info'), 1)
  assert.equal(state.notify('Seconde', 'error'), 2)
  assert.deepEqual(stateUpdates[0], { id: 1, text: 'Première', tone: 'info' })
  assert.deepEqual(stateUpdates[1], { id: 2, text: 'Seconde', tone: 'error' })

  state.dismiss(1)
  assert.equal(typeof stateUpdates[2], 'function')
  const newest = { id: 2, text: 'Seconde', tone: 'error' }
  assert.strictEqual(stateUpdates[2](newest), newest)
  assert.equal(stateUpdates[2]({ id: 1, text: 'Première', tone: 'info' }), null)
})

test('L’aide du journal demande le bas à DSH sans modifier le placement des autres aides', () => {
  const { ui } = harness()
  assert.equal(ui.Tooltip({ text: 'Journal', below: true }).props.side, 'bottom')
  assert.equal(ui.Tooltip({ text: 'Filtre' }).props.side, 'top')
})
