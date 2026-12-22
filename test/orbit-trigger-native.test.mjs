import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
const FRAGMENT = Symbol('react.fragment')

function response(body) {
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function row() {
  return {
    id: 'a/b#s1', repo: 'a/b', sessionId: 'session-abcdefgh', title: 'Session test',
    intervalSec: 30, enabled: true, lastError: null,
  }
}

function loadOrbit({ host = false } = {}) {
  let mod = null
  const registrations = []
  const document = {
    hidden: false,
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
  }
  document.body = { nodeName: 'BODY', ownerDocument: document }
  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { mod = value } },
      innerWidth: 1440,
      innerHeight: 900,
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
    },
    document,
    fetch: async () => response({ watchers: [] }),
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask: (fn) => fn(),
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox)
  assert.ok(mod, 'client.js doit enregistrer le module UMD')

  const hooks = []
  let cursor = 0
  function slot(kind, create) {
    const index = cursor
    cursor += 1
    if (!hooks[index]) hooks[index] = { kind, ...create() }
    assert.equal(hooks[index].kind, kind, `le type du hook #${index} doit rester stable`)
    return { index, value: hooks[index] }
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
      return { type: 'dsh-portal', props: { children: [children] }, containerInfo, ref: null }
    },
    useState(initial) {
      const { value } = slot('state', () => ({ value: typeof initial === 'function' ? initial() : initial }))
      if (!value.setter) {
        value.setter = (next) => {
          value.value = typeof next === 'function' ? next(value.value) : next
        }
      }
      return [value.value, value.setter]
    },
    useRef(initial) {
      return slot('ref', () => ({ value: { current: initial } })).value.value
    },
    useCallback(callback) {
      slot('callback', () => ({}))
      return callback
    },
    useEffect() {
      slot('effect', () => ({}))
    },
  }

  const primitives = host ? {
    MenuSurface: 'dsh-menu-surface',
    useAnchoredPosition: ({ open }) => (open ? { left: 32, top: 48 } : null),
    useDismissOnOutsidePointer() {},
  } : undefined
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
      if (!host) throw new Error('MODULE_NOT_FOUND: ' + name)
      return primitives
    }
    if (name === 'react-dom') {
      if (!host) throw new Error('MODULE_NOT_FOUND: ' + name)
      return { createPortal: React.createPortal }
    }
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)

  const orbit = registrations.find((item) => item.opts.id === 'session-superagent-orbit')
  assert.ok(orbit, 'enregistrement StatusOrbit manquant')
  return {
    orbit,
    render() {
      cursor = 0
      return orbit.Component({})
    },
    setState(index, value) {
      if (!hooks[index]) hooks[index] = { kind: 'state', value }
      assert.equal(hooks[index].kind, 'state')
      hooks[index].value = value
    },
    state(index) {
      return hooks[index]?.value
    },
  }
}

function one(items, message) {
  assert.equal(items.length, 1, `${message} ; obtenu ${items.length}`)
  return items[0]
}

function triggerOf(tree) {
  const matches = []
  function visit(node) {
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    if (!node || typeof node !== 'object') return
    if (node.type === 'button' && String(node.props?.className || '').split(/\s+/).includes('sa-orbit-trigger')) {
      matches.push(node)
    }
    visit(node.props?.children)
  }
  visit(tree)
  return one(matches, 'bouton de déclenchement StatusOrbit unique manquant')
}

function classes(node) {
  return String(node.props?.className || '').split(/\s+/).filter(Boolean)
}

function markOf(trigger) {
  return one(trigger.props.children.filter((child) => child?.type?.name === 'OrbitMark'), 'le bouton de déclenchement doit conserver OrbitMark directement')
}

function declarations(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}'))
  assert.ok(match, 'règle CSS manquante : ' + selector)
  return Object.fromEntries(match[1].split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const colon = part.indexOf(':')
    return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()]
  }))
}

for (const host of [false, true]) {
  const path = host ? 'DSH' : 'fallback'

  test(`${path} : pas de style inline, conserve le slot le plus à gauche, les classes officielles/dérivées, aria/title et OrbitMark`, () => {
    const client = loadOrbit({ host })
    assert.equal(client.orbit.opts.slot || client.orbit.opts.name, 'conversation.composer.dock')
    assert.equal(client.orbit.opts.order, -10, 'doit rester à gauche de activity/usage')
    client.setState(0, [row()])
    const trigger = triggerOf(client.render())
    assert.equal(trigger.type, 'button')
    assert.equal(trigger.props.type, 'button')
    assert.equal(Object.hasOwn(trigger.props, 'style'), false, 'le bouton de déclenchement ne doit plus avoir de prop style')
    assert.deepEqual(classes(trigger), ['dt-btn', 'dt-btn-ghost', 'sa-orbit-trigger'])
    assert.equal(trigger.props['aria-label'], 'Suivis de session SuperAgent : 1 en cours (total : 1)')
    assert.equal(trigger.props['aria-expanded'], 'false')
    assert.equal(trigger.props.title, 'github.com/a/b · Tickets · Session test · session-abcdefgh · Suivi actif')
    assert.equal(typeof trigger.props.onClick, 'function')
    assert.ok(trigger.ref, 'la ref d’ancrage doit être conservée')
    const mark = markOf(trigger)
    assert.strictEqual(mark.props.watchers, client.state(0))
    const svg = mark.type(mark.props)
    assert.equal(svg.type, 'svg')
    assert.equal(svg.props.viewBox, '0 0 16 16')
    assert.equal(svg.props['aria-hidden'], 'true')
  })

  test(`${path} : onClick bascule réellement open, aria-expanded synchronisé avec l’état class/token`, () => {
    const client = loadOrbit({ host })
    client.setState(0, [row()])
    const closed = triggerOf(client.render())
    const label = closed.props['aria-label']
    const title = closed.props.title
    closed.props.onClick()
    assert.equal(client.state(2), true)
    const opened = triggerOf(client.render())
    assert.equal(opened.props['aria-expanded'], 'true')
    assert.equal(opened.props['aria-label'], label)
    assert.equal(opened.props.title, title)
    assert.equal(Object.hasOwn(opened.props, 'style'), false)
    assert.deepEqual(classes(opened), ['dt-btn', 'dt-btn-ghost', 'sa-orbit-trigger'])
    markOf(opened)
    opened.props.onClick()
    assert.equal(client.state(2), false)
    assert.equal(triggerOf(client.render()).props['aria-expanded'], 'false')
  })

  test(`${path} : l’atténuation de la lecture initiale passe par la classe is-loading, effacée après chargement sans interdire le clic`, () => {
    const client = loadOrbit({ host })
    const loading = triggerOf(client.render())
    assert.ok(classes(loading).includes('is-loading'))
    assert.equal(loading.props.disabled, undefined, 'conserve le comportement d’ouverture possible dès la lecture initiale')
    assert.equal(loading.props['aria-label'], 'Aucun suivi pour SuperAgent')
    assert.equal(loading.props.title, 'Aucun suivi pour SuperAgent. Ajoutez-en un dans l’onglet « SuperAgent ».')
    assert.equal(Object.hasOwn(loading.props, 'style'), false)
    loading.props.onClick()
    assert.equal(client.state(2), true)
    client.setState(0, [])
    const loaded = triggerOf(client.render())
    assert.equal(classes(loaded).includes('is-loading'), false)
    assert.equal(loaded.props['aria-expanded'], 'true')
    assert.equal(loaded.props['aria-label'], 'Aucun suivi pour SuperAgent')
    markOf(loaded)
  })
}

test('le CSS du trigger conserve la géométrie d’origine, le fond n’utilise que des tokens officiels, l’opacité de chargement alignée sur le disabled officiel', () => {
  const portedMatch = SOURCE.match(/const PORTED_CSS = "([\s\S]*?)";/)
  assert.ok(portedMatch, 'PORTED_CSS manquant')
  const ported = JSON.parse('"' + portedMatch[1] + '"')
  const dock = SOURCE.match(/const DOCK_CSS = `([\s\S]*?)`/)[1]
  const base = declarations(dock, ".dt-btn.sa-orbit-trigger")
  assert.deepEqual(base, {
    display: 'inline-flex',
    'align-items': 'center',
    'justify-content': 'center',
    height: '20px',
    'min-width': '20px',
    padding: '0 2px',
    margin: '0 2px',
    border: '0',
    'border-radius': '6px',
    background: 'transparent',
    cursor: 'pointer',
    color: 'inherit',
    font: 'inherit',
    opacity: '1',
  })
  const hover = declarations(dock, '.dt-btn.sa-orbit-trigger:hover')
  assert.equal(hover.background, 'var(--dsw-alias-interactive-bg-hover)')
  const active = declarations(dock, ".dt-btn.sa-orbit-trigger:active, .dt-btn.sa-orbit-trigger[aria-expanded='true']")
  assert.equal(active.background, 'var(--dsw-alias-interactive-bg-active)')
  assert.equal(declarations(dock, '.dt-btn.sa-orbit-trigger.is-loading').opacity, '0.4')
  assert.equal(declarations(ported, '.dt-btn:disabled').opacity, '0.4', 'l’atténuation de chargement doit s’appuyer sur le niveau disabled officiel')
  assert.match(declarations(ported, '.dt-btn:focus-visible').outline, /var\(--dsw-alias-brand-primary\)/)
  for (const token of ['--dsw-alias-interactive-bg-hover', '--dsw-alias-interactive-bg-active', '--dsw-alias-brand-primary']) {
    assert.ok(ported.includes(token), 'token non enregistré dans le CSS officiel : ' + token)
  }
  const triggerCss = dock.slice(0, dock.indexOf('.sa-dock-panel {'))
  assert.doesNotMatch(triggerCss, /rgba?\(|#[0-9a-fA-F]{3,8}\b/, 'le trigger ne doit pas coden dur un fond ou une couleur rgba/hex')
})
