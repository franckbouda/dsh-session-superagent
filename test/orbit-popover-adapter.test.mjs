import test from 'node:test'
import assert from 'node:assert/strict'

import { createOrbitPopover } from '../ui-orbit-popover.js'

const ELEMENT = Symbol.for('react.element')
const PORTAL = Symbol.for('react.portal')

function sameDeps(left, right) {
  return Boolean(left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index])))
}

function fakeDocument() {
  const registrations = []
  const removals = []
  const document = {
    addEventListener(...args) { registrations.push(args) },
    removeEventListener(...args) { removals.push(args) },
  }
  document.body = { nodeName: 'BODY', ownerDocument: document }
  return { document, body: document.body, registrations, removals }
}

function harness({ position = { left: 32, top: 48 }, skipCreate = false } = {}) {
  const slots = []
  const anchorCalls = []
  const dismissCalls = []
  let cursor = 0
  let hookLog = []
  let effects = []
  let currentPosition = position

  function slot(kind, create) {
    const index = cursor
    cursor += 1
    if (!slots[index]) slots[index] = { kind, value: create() }
    assert.equal(slots[index].kind, kind, `l’ordre et le type du hook #${index} doivent rester stables`)
    hookLog.push(kind)
    return slots[index]
  }

  function recordEffect(kind, create, deps) {
    const current = slot(kind, () => ({}))
    effects.push({ create, deps, hookIndex: cursor - 1, slot: current })
  }

  const React = {
    createElement(type, props, ...children) {
      const { key, ref, ...rest } = props || {}
      if (children.length === 1) rest.children = children[0]
      else if (children.length > 1) rest.children = children
      const node = { $$typeof: ELEMENT, type, props: rest, ref: ref ?? null }
      if (key !== undefined) node.key = key
      return node
    },
    createPortal(children, containerInfo) {
      return { $$typeof: PORTAL, children, containerInfo, implementation: null, key: null }
    },
    useRef(initial) {
      return slot('ref', () => ({ current: initial })).value
    },
    useCallback(callback, deps) {
      const current = slot('callback', () => ({ callback, deps }))
      if (!sameDeps(current.value.deps, deps)) current.value = { callback, deps }
      return current.value.callback
    },
    useEffect(create, deps) { recordEffect('effect', create, deps) },
    useLayoutEffect(create, deps) { recordEffect('layout-effect', create, deps) },
  }

  function HostMenuSurface() {}
  function HostTooltip() {}
  const primitives = {
    MenuSurface: HostMenuSurface,
    Tooltip: HostTooltip,
    useAnchoredPosition(options) {
      anchorCalls.push(options)
      hookLog.push('primitive-anchor')
      React.useLayoutEffect(() => undefined, [options.open])
      return options.open && currentPosition !== null ? currentPosition : null
    },
    useDismissOnOutsidePointer(...args) {
      dismissCalls.push(args)
      hookLog.push('primitive-dismiss')
      React.useEffect(() => undefined, args)
    },
  }

  function render(callback) {
    cursor = 0
    hookLog = []
    effects = []
    const value = callback()
    return { value, hookLog: [...hookLog], effects: [...effects] }
  }

  const result = {
    React,
    primitives,
    anchorCalls,
    dismissCalls,
    render,
    slots,
    setPosition(value) { currentPosition = value },
  }
  if (!skipCreate) result.ui = createOrbitPopover({ React, primitives })
  return result
}

function focusable(name) {
  const calls = []
  return {
    name,
    isConnected: true,
    calls,
    focus(...args) { calls.push(args) },
  }
}

function surfaceOf(portal) {
  assert.equal(portal.$$typeof, PORTAL)
  return portal.children
}

function flatten(node, output = []) {
  if (node === null || node === undefined || typeof node !== 'object') return output
  output.push(node)
  const children = node.$$typeof === PORTAL ? node.children : node.props?.children
  for (const child of Array.isArray(children) ? children : [children]) flatten(child, output)
  return output
}

test('en l’absence du portal hôte, d’un hook ou d’une primitive DSH, signaler explicitement l’indisponibilité sans créer une troisième couche surgissante', () => {
  const { React, primitives } = harness({ skipCreate: true })
  const { createPortal, ...reactWithoutPortal } = React
  assert.throws(
    () => createOrbitPopover({ React: reactWithoutPortal, primitives }),
    /React\.createPortal.*react-dom/,
  )
  for (const hook of ['useRef', 'useCallback', 'useEffect']) {
    assert.throws(
      () => createOrbitPopover({ React: { ...React, [hook]: undefined }, primitives }),
      new RegExp(`React\\.${hook}`),
    )
  }
  for (const name of ['useAnchoredPosition', 'useDismissOnOutsidePointer', 'MenuSurface']) {
    assert.throws(
      () => createOrbitPopover({ React, primitives: { ...primitives, [name]: undefined } }),
      new RegExp(`Le composant DSH ${name} requis par le menu Orbit est indisponible`),
    )
  }
  assert.ok(createPortal, 'le fake portal hôte lui-même devrait exister')
})

test('positionnement figé top/end/8/8, la MenuSurface principale part en portal vers la target spécifiée et écrit fixed left/top/width/zIndex', () => {
  const fakeDom = fakeDocument()
  const { ui, primitives, anchorCalls } = harness()
  const anchorRef = { current: focusable('orbit') }
  const child = { $$typeof: ELEMENT, type: 'rows', props: {}, ref: null }
  const portal = ui.OrbitPopover({
    open: true,
    anchorRef,
    orbitRef: anchorRef,
    onClose() {},
    width: 368,
    zIndex: 1234,
    portalTarget: fakeDom.body,
    className: 'dt-card sa-dock-panel',
    ariaLabel: 'SuperAgent',
    style: { padding: 12, position: 'absolute', left: 999, top: 999, width: 1, zIndex: 1 },
    children: child,
  })
  const surface = surfaceOf(portal)
  assert.strictEqual(portal.containerInfo, fakeDom.body)
  assert.strictEqual(surface.type, primitives.MenuSurface)
  assert.equal(surface.props.role, 'dialog')
  assert.equal(surface.props['aria-label'], 'SuperAgent')
  assert.equal(surface.props['aria-modal'], undefined)
  assert.equal(surface.props.tabIndex, -1)
  assert.equal(surface.props.className, 'dt-card sa-dock-panel')
  assert.deepEqual(surface.props.style, {
    padding: 12,
    position: 'fixed',
    left: 32,
    top: 48,
    width: 368,
    zIndex: 1234,
    visibility: 'visible',
  })
  assert.strictEqual(surface.props.children, child)
  assert.equal(anchorCalls.length, 1)
  assert.deepEqual(anchorCalls[0], {
    open: true,
    anchorRef,
    panelRef: surface.ref,
    side: 'top',
    align: 'end',
    gap: 8,
    margin: 8,
  })
  assert.equal('center' in anchorCalls[0], false)
  assert.equal('flip' in anchorCalls[0], false)
})

test('l’ordre des hooks est exactement identique pour open false/true/false ; fermé, rien n’est rendu mais les deux hooks hôte sont quand même appelés', () => {
  const fakeDom = fakeDocument()
  const { ui, render, anchorCalls, dismissCalls } = harness()
  const anchorRef = { current: focusable('orbit') }
  const base = {
    anchorRef,
    onClose() {},
    width: 252,
    portalTarget: fakeDom.body,
  }
  const closed = render(() => ui.OrbitPopover({ ...base, open: false }))
  const opened = render(() => ui.OrbitPopover({ ...base, open: true }))
  const closedAgain = render(() => ui.OrbitPopover({ ...base, open: false }))
  assert.equal(closed.value, null)
  assert.equal(closedAgain.value, null)
  assert.deepEqual(closed.hookLog, opened.hookLog)
  assert.deepEqual(closed.hookLog, closedAgain.hookLog)
  assert.deepEqual(anchorCalls.map((call) => call.open), [false, true, false])
  assert.deepEqual(dismissCalls.map((call) => call[1]), [false, true, false])
  assert.equal(closed.effects.length, opened.effects.length)
  assert.equal(closed.effects.at(-1).create(), undefined, 'fermé, l’effect local n’enregistre aucune interaction')
  assert.equal(fakeDom.registrations.length, 0)
})

test('le stable close garde son identity à travers un re-rendu de onClose ; le close(false) du point extérieur mappe la reason et utilise le callback le plus récent', () => {
  const fakeDom = fakeDocument()
  const { ui, render, dismissCalls } = harness()
  const anchorRef = { current: focusable('orbit') }
  const first = []
  const second = []
  const props = {
    open: true,
    anchorRef,
    width: 368,
    portalTarget: fakeDom.body,
    onClose: (detail) => first.push(detail),
  }
  render(() => ui.OrbitPopover(props))
  const stableClose = dismissCalls[0][2]
  render(() => ui.OrbitPopover({ ...props, onClose: (detail) => second.push(detail) }))
  assert.strictEqual(dismissCalls[1][2], stableClose)
  assert.strictEqual(dismissCalls[1][0], dismissCalls[0][0], 'panelRef doit rester stable')
  assert.strictEqual(dismissCalls[1][3], anchorRef)
  assert.equal(dismissCalls[1][1], true)
  stableClose(false)
  assert.deepEqual(first, [])
  assert.deepEqual(second, [{ reason: 'outside-pointer' }])
})

test('l’effect local focalise initialement la surface, Escape prevent/stop puis ferme, le cleanup se désabonne symétriquement et le focus revient à l’anneau', () => {
  const fakeDom = fakeDocument()
  const { ui, render } = harness()
  const ring = focusable('orbit-ring')
  const panel = focusable('dialog')
  const anchorRef = { current: ring }
  const closed = []
  const rendered = render(() => ui.OrbitPopover({
    open: true,
    anchorRef,
    orbitRef: anchorRef,
    onClose: (detail) => closed.push(detail),
    width: 368,
    portalTarget: fakeDom.body,
  }))
  const surface = surfaceOf(rendered.value)
  surface.ref.current = panel
  rendered.effects.at(-2).create()
  const cleanup = rendered.effects.at(-1).create()
  assert.equal(panel.calls.length, 1, 'après le mount de l’effect, le dialog devrait être focalisé initialement')
  assert.equal(fakeDom.registrations.length, 1)
  const [eventName, listener, capture] = fakeDom.registrations[0]
  assert.equal(eventName, 'keydown')
  assert.equal(capture, true)

  listener({ key: 'Escape', repeat: true })
  assert.deepEqual(closed, [], 'un Escape répété ne redemande pas la fermeture')
  let prevented = 0
  let stopped = 0
  listener({
    key: 'Escape',
    repeat: false,
    preventDefault() { prevented += 1 },
    stopPropagation() { stopped += 1 },
  })
  assert.equal(prevented, 1)
  assert.equal(stopped, 1)
  assert.deepEqual(closed, [{ reason: 'escape' }])

  cleanup()
  assert.deepEqual(fakeDom.removals, [[eventName, listener, true]])
  assert.equal(ring.calls.length, 1, 'le nettoyage de fermeture doit rendre le focus à l’anneau')
  assert.equal(panel.calls.length, 1, 'le cleanup ne doit pas rendre le focus à l’ancienne surface')
})

test('la focalisation n’a lieu qu’une fois, de position null à visible ; les mises à jour de position suivantes ne volent pas le focus, seul un re-open réinitialise', () => {
  const fakeDom = fakeDocument()
  const { ui, render, setPosition } = harness({ position: null })
  const ring = focusable('orbit-ring')
  const panel = focusable('dialog')
  const anchorRef = { current: ring }
  const panelRef = { current: panel }
  const props = {
    anchorRef,
    orbitRef: anchorRef,
    panelRef,
    onClose() {},
    width: 368,
    portalTarget: fakeDom.body,
  }

  const hidden = render(() => ui.OrbitPopover({ ...props, open: true }))
  assert.equal(surfaceOf(hidden.value).props.style.visibility, 'hidden')
  hidden.effects.at(-2).create()
  const hiddenCleanup = hidden.effects.at(-1).create()
  assert.equal(panel.calls.length, 0, 'la première frame cachée avec position=null ne doit pas focaliser')

  setPosition({ left: 32, top: 48 })
  const visible = render(() => ui.OrbitPopover({ ...props, open: true }))
  hiddenCleanup()
  visible.effects.at(-2).create()
  const visibleCleanup = visible.effects.at(-1).create()
  assert.equal(surfaceOf(visible.value).props.style.visibility, 'visible')
  assert.equal(panel.calls.length, 1, 'une fois la position arrivée, une focalisation initiale doit être rejouée')

  setPosition({ left: 64, top: 80 })
  const moved = render(() => ui.OrbitPopover({ ...props, open: true }))
  visibleCleanup()
  moved.effects.at(-2).create()
  const movedCleanup = moved.effects.at(-1).create()
  assert.equal(panel.calls.length, 1, 'une mise à jour de position due à scroll/resize ne doit pas focaliser à nouveau')
  assert.equal(ring.calls.length, 0, 'la réexécution de l’effect de positionnement ne doit pas rendre le focus à l’anneau')

  movedCleanup()
  const closed = render(() => ui.OrbitPopover({ ...props, open: false }))
  closed.effects.at(-1).create()
  const reopened = render(() => ui.OrbitPopover({ ...props, open: true }))
  reopened.effects.at(-2).create()
  const reopenedCleanup = reopened.effects.at(-1).create()
  assert.equal(panel.calls.length, 2, 'chaque re-open devrait obtenir à nouveau une focalisation automatique')
  reopenedCleanup()
})

test('le cleanup outside-pointer ne rend pas le focus à l’anneau et n’écrase pas le focus du bouton extérieur', () => {
  const fakeDom = fakeDocument()
  const { ui, render, dismissCalls } = harness()
  const ring = focusable('orbit-ring')
  const panel = focusable('dialog')
  const outside = focusable('outside-button')
  const anchorRef = { current: ring }
  const panelRef = { current: panel }
  const closed = []
  const rendered = render(() => ui.OrbitPopover({
    open: true,
    anchorRef,
    orbitRef: anchorRef,
    panelRef,
    onClose: (detail) => closed.push(detail),
    width: 368,
    portalTarget: fakeDom.body,
  }))
  rendered.effects.at(-2).create()
  const cleanup = rendered.effects.at(-1).create()
  assert.equal(panel.calls.length, 1)

  dismissCalls.at(-1)[2](false)
  outside.focus()
  cleanup()
  assert.deepEqual(closed, [{ reason: 'outside-pointer' }])
  assert.equal(outside.calls.length, 1)
  assert.equal(ring.calls.length, 0, 'la fermeture par point extérieur doit laisser le focus à la cible extérieure')
})

test('le cleanup de confirm n’écrase pas le focus initial de la Modal ; onConfirmClose rend explicitement le focus à l’anneau', () => {
  const fakeDom = fakeDocument()
  const { ui, render } = harness()
  const ring = focusable('orbit-ring')
  const panel = focusable('dialog')
  const modalCancel = focusable('modal-cancel')
  const orbitRef = { current: ring }
  const panelRef = { current: panel }
  const closed = []
  const renderPair = (open) => render(() => {
    const confirm = ui.useOrbitConfirm({
      orbitRef,
      onCloseOrbit: (detail) => closed.push(detail),
      onRequestConfirm() {},
    })
    const popover = ui.OrbitPopover({
      open,
      anchorRef: orbitRef,
      orbitRef,
      panelRef,
      onClose() {},
      width: 368,
      portalTarget: fakeDom.body,
    })
    return { confirm, popover }
  })

  const opened = renderPair(true)
  opened.effects.at(-2).create()
  const cleanup = opened.effects.at(-1).create()
  assert.equal(panel.calls.length, 1)
  opened.value.confirm.onRequestConfirm()
  assert.deepEqual(closed, [{ reason: 'confirm' }])

  // Ordre de commit du vrai Chromium : le focus initial de la Modal arrive d’abord sur #modal-cancel, le cleanup d’Orbit s’exécute ensuite.
  modalCancel.focus()
  const confirming = renderPair(false)
  cleanup()
  assert.equal(modalCancel.calls.length, 1)
  assert.equal(ring.calls.length, 0, 'le cleanup de confirm ne doit pas reprendre l’anneau à la Modal')
  confirming.effects.at(-1).create()

  assert.equal(confirming.value.confirm.onConfirmClose(), true)
  assert.equal(ring.calls.length, 1, 'ce n’est qu’après la fermeture de la couche de confirmation que onConfirmClose rend explicitement le focus à l’anneau')
  assert.equal(modalCancel.calls.length, 1)
})

test('la première frame avec position=null ne fait que cacher la surface, sans flip, center ni coordonnées de secours inventées', () => {
  const fakeDom = fakeDocument()
  const { ui, anchorCalls } = harness({ position: null })
  const anchorRef = { current: focusable('orbit') }
  const portal = ui.OrbitPopover({
    open: true,
    anchorRef,
    onClose() {},
    width: 252,
    portalTarget: fakeDom.body,
  })
  const style = surfaceOf(portal).props.style
  assert.equal(style.left, 0)
  assert.equal(style.top, 0)
  assert.equal(style.visibility, 'hidden')
  assert.equal(style.width, 252)
  assert.equal(anchorCalls[0].side, 'top')
  assert.equal(anchorCalls[0].align, 'end')
  assert.deepEqual(Object.keys(anchorCalls[0]).sort(), ['align', 'anchorRef', 'gap', 'margin', 'open', 'panelRef', 'side'].sort())
})

test('la target de portal par défaut est document.body ; l’arbre adapté ne contient ni Tooltip, ni backdrop de Modal, ni second portal', () => {
  const fakeDom = fakeDocument()
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: fakeDom.document })
    const { ui, primitives } = harness()
    const anchorRef = { current: focusable('orbit') }
    const portal = ui.OrbitPopover({
      open: true,
      anchorRef,
      onClose() {},
      width: 368,
      children: { $$typeof: ELEMENT, type: 'div', props: { className: 'sa-dock-rows' }, ref: null },
    })
    assert.strictEqual(portal.containerInfo, fakeDom.body)
    const nodes = flatten(portal)
    assert.equal(nodes.filter((node) => node.$$typeof === PORTAL).length, 1)
    assert.equal(nodes.some((node) => node.type === primitives.Tooltip), false)
    assert.equal(nodes.some((node) => String(node.props?.className || '').includes('dt-modal-mask')), false)
    assert.equal(nodes.some((node) => node.props?.role === 'presentation'), false)
    assert.equal(surfaceOf(portal).props.zIndex, undefined)
    assert.equal(surfaceOf(portal).props.style.zIndex, 1100)
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  }
})

test('la width métier doit venir de l’appelant ; sans target de portal, pas de dégradation en surface ordinaire', () => {
  const fakeDom = fakeDocument()
  const { ui } = harness()
  const anchorRef = { current: focusable('orbit') }
  for (const width of [undefined, 0, -1, Number.NaN, '368']) {
    assert.throws(
      () => ui.OrbitPopover({ open: true, anchorRef, onClose() {}, width, portalTarget: fakeDom.body }),
      /OrbitPopover requiert une largeur positive/,
    )
  }
  assert.throws(
    () => ui.OrbitPopover({ open: true, anchorRef, onClose() {}, width: 368, portalTarget: null }),
    /Le portail du menu Orbit est indisponible/,
  )
})

test('la confirmation de suppression appelle d’abord onCloseOrbit({reason:confirm}), enregistre orbit, puis après la fermeture de la confirmation ne rend le focus qu’à l’anneau', () => {
  const { ui, render } = harness()
  const ring = focusable('orbit-ring')
  const deletedButton = focusable('deleted-button')
  const orbitRef = { current: ring }
  const closes = []
  const props = { orbitRef, onCloseOrbit: (detail) => closes.push(detail) }
  const first = render(() => ui.useOrbitConfirm(props))
  const requestConfirm = first.value.onRequestConfirm
  const onConfirmClose = first.value.onConfirmClose
  assert.equal(first.value.restoreFocus, null)

  requestConfirm({ watcherId: 'a/b#s1', opener: deletedButton })
  assert.deepEqual(closes, [{ reason: 'confirm' }])
  const during = render(() => ui.useOrbitConfirm(props))
  assert.equal(during.value.restoreFocus, 'orbit')
  assert.strictEqual(during.value.onRequestConfirm, requestConfirm)
  assert.strictEqual(during.value.onConfirmClose, onConfirmClose)

  assert.equal(during.value.onConfirmClose(), true)
  assert.equal(ring.calls.length, 1)
  assert.equal(deletedButton.calls.length, 0, 'ne doit pas rendre le focus au bouton de suppression/opener démonté')
  const after = render(() => ui.useOrbitConfirm(props))
  assert.equal(after.value.restoreFocus, null)
  assert.equal(after.value.onConfirmClose(), false)
  assert.equal(ring.calls.length, 1)
})

test('onRequestConfirm personnalisé reçoit restoreFocus=orbit, orbit se ferme quand même d’abord ; le re-rendu du polling utilise le callback le plus récent avec un identity stable', () => {
  const { ui, render } = harness()
  const ring = focusable('orbit-ring')
  const orbitRef = { current: ring }
  const calls = []
  const oldProps = {
    orbitRef,
    onCloseOrbit: () => calls.push('old-close'),
    onRequestConfirm: () => calls.push('old-request'),
  }
  const initial = render(() => ui.useOrbitConfirm(oldProps))
  const latestProps = {
    orbitRef,
    onCloseOrbit: (detail) => calls.push(['close', detail]),
    onRequestConfirm: (detail) => { calls.push(['request', detail]); return 'opened' },
  }
  const latest = render(() => ui.useOrbitConfirm(latestProps))
  assert.strictEqual(latest.value.onRequestConfirm, initial.value.onRequestConfirm)
  assert.strictEqual(latest.value.onConfirmClose, initial.value.onConfirmClose)
  assert.equal(latest.value.onRequestConfirm({ watcherId: 'x/y#s2' }), 'opened')
  assert.deepEqual(calls, [
    ['close', { reason: 'confirm' }],
    ['request', { watcherId: 'x/y#s2', reason: 'confirm', restoreFocus: 'orbit' }],
  ])
  latest.value.onConfirmClose()
  assert.equal(ring.calls.length, 1)
})

test('sur un viewport étroit, la width est d’abord limitée à la viewport moins 16, puis les coordonnées sont confiées au clamp DSH', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { innerWidth: 320 } })
    const fakeDom = fakeDocument()
    const { ui } = harness()
    const portal = ui.OrbitPopover({
      open: true,
      anchorRef: { current: focusable('orbit') },
      onClose() {},
      width: 368,
      portalTarget: fakeDom.body,
    })
    assert.equal(surfaceOf(portal).props.style.width, 304)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  }
})
