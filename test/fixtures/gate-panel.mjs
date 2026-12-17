// Montage asynchrone de GateSettings dans le véritable client.
// Les emplacements de React persistent entre rendus, les effets suivent les dépendances
// et les nettoyages permettent de détecter les mises à jour après démontage.
// Les assertions lisent les propriétés des composants enfants sans les exécuter.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const defaults = JSON.parse(readFileSync(new URL('../../packages/dsh-gate/gates/default.json', import.meta.url), 'utf8'))
const visibleRules = ['secret', 'abs-path'].map(id => defaults.rules.find(rule => rule.id === id))
const SOURCE = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')

// Une consigne différente par dépôt rend visibles les réponses arrivées dans le désordre.
export function gatePayload(repo, options = {}) {
  const rules = options.rules || structuredClone(visibleRules)
  const prompt = options.prompt === undefined ? 'Consigne du dépôt ' + repo : options.prompt
  return {
    ok: true,
    repo,
    sources: [{ name: 'default', path: 'packages/dsh-gate/gates/default.json' }],
    config: {
      version: 1,
      name: 'default',
      rules,
      semantic: { enabled: false, model: 'group/deepseek-v4.1-flash-1017', prompt },
    },
    scopes: {
      default: { path: 'packages/dsh-gate/gates/default.json', exists: true, config: { rules } },
      user: { path: '/home/u/.dsh/state/session-superagent/gates.json', exists: false, config: null },
      project: { path: repo + '/.superagent/gates.json', exists: false, config: null },
      local: { path: repo + '/.superagent/gates.local.json', exists: false, config: null },
    },
  }
}

// Simuler une réponse JSON des routes de contrôle.
export function gateResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (status === 304 ? '' : JSON.stringify(body)),
  }
}

export function gateDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// Décoder le dépôt dans les requêtes émises par le client.
export function gateUrlRepo(url) {
  const text = String(url)
  const at = text.indexOf('?')
  if (at < 0) return ''
  const query = text.slice(at + 1).split('&')
  for (const pair of query) {
    const [key, value] = pair.split('=')
    if (key === 'repo') return decodeURIComponent(value || '')
  }
  return ''
}

const sameDeps = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b)) return false
  if (a.length !== b.length) return false
  return a.every((value, index) => Object.is(value, b[index]))
}

// L’appelant contrôle l’ordre des réponses en injectant fetch.
export function loadGatePanel(options = {}) {
  const needle = "    return {\n      inject: ['slots'],"
  assert.ok(SOURCE.includes(needle), 'Impossible d’exposer GateSettings dans client.js.')
  const instrumented = SOURCE.replace(needle,
    '    window.__gatePanelInternals = { GateSettings }\n' + needle)

  let mod = null
  const fetchImpl = options.fetch || (() => Promise.resolve(gateResponse(gatePayload(options.repo || 'E:/work/demo'))))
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
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: fetchImpl,
    setInterval: () => 0,
    clearInterval() {},
    // Les notifications du client attendent ces minuteurs.
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask: (fn) => fn(),
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(instrumented, sandbox)
  assert.ok(mod, 'La simulation doit exécuter le fichier client.js.')

  // Conserver les états et les effets jusqu’au démontage.
  const stateSlots = []
  const refSlots = []
  const effectSlots = []
  const violations = []
  let stateCursor = 0
  let refCursor = 0
  let effectCursor = 0
  let collected = []
  let pending = false
  let mounted = true
  let tree = null

  const setStateAt = (index, next) => {
    const value = typeof next === 'function' ? next(stateSlots[index]) : next
    if (Object.is(value, stateSlots[index])) return
    if (!mounted) {
      // Le composant doit écarter lui-même les réponses après démontage.
      violations.push('Mise à jour de l’état ' + index + ' après démontage.')
      return
    }
    stateSlots[index] = value
    pending = true
  }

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
    memo: (fn) => fn,
    useCallback: (fn) => fn,
    useState(initial) {
      const index = stateCursor++
      if (index >= stateSlots.length) stateSlots[index] = typeof initial === 'function' ? initial() : initial
      return [stateSlots[index], (next) => setStateAt(index, next)]
    },
    useRef(initial) {
      const index = refCursor++
      if (!refSlots[index]) refSlots[index] = { current: initial }
      return refSlots[index]
    },
    useEffect(fn, deps) {
      const index = effectCursor++
      collected.push({ index, fn, deps })
    },
  }

  const registrations = []
  const ctx = {
    effect: (fn) => fn(),
    slots: {
      inject: (_name, fn) => fn(),
      register(opts, Component) { registrations.push({ opts, Component }); return () => {} },
    },
  }
  mod.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)
  const internals = sandbox.window.__gatePanelInternals
  assert.ok(internals && typeof internals.GateSettings === 'function', 'Le composant GateSettings reste inaccessible.')

  let props = { repo: options.repo || 'E:/work/demo', notify: options.notify || (() => {}) }
  // En mode strict, exécuter le cycle initial montage, nettoyage, remontage.
  let strictEffects = Boolean(options.strictEffects)

  const runEffects = () => {
    for (const item of collected) {
      const prev = effectSlots[item.index]
      if (prev && sameDeps(prev.deps, item.deps)) continue
      if (prev && typeof prev.cleanup === 'function') prev.cleanup()
      const cleanup = item.fn()
      effectSlots[item.index] = { deps: item.deps, cleanup }
    }
  }

  // Effectuer les rendus et leurs effets jusqu’à stabilisation.
  const flush = () => {
    if (!mounted) return
    let guard = 0
    do {
      pending = false
      stateCursor = 0
      refCursor = 0
      effectCursor = 0
      collected = []
      tree = internals.GateSettings(props)
      runEffects()
      if (strictEffects) {
        strictEffects = false
        // Le second montage doit restaurer les références nettoyées par le premier.
        for (const slot of effectSlots) {
          if (slot && typeof slot.cleanup === 'function') slot.cleanup()
        }
        effectSlots.length = 0
        runEffects()
      }
      if (++guard > 50) throw new Error('Le rendu du panneau des contrôles ne converge pas.')
    } while (pending)
  }

  const nodes = () => walkRaw(tree)
  const text = () => nodes().filter((node) => typeof node.text === 'string').map((node) => node.text).join(' | ')
  const control = (id) => {
    const found = nodes().find((node) => node.props && node.props.id === id)
    assert.ok(found, 'Contrôle introuvable : ' + id)
    return found
  }
  const button = (label) => {
    // Repérer les boutons par leur texte et leur gestionnaire de clic.
    const found = nodes().find((node) => node.props && typeof node.props.onClick === 'function'
      && (node.props.children || []).includes(label))
    assert.ok(found, 'Bouton introuvable : ' + label)
    return found
  }

  flush()
  return {
    internals,
    nodes,
    text,
    control,
    button,
    // Les emplacements servent uniquement au diagnostic.
    values: () => stateSlots.slice(0, 12),
    // Changer la propriété indiquant le dépôt, comme après une nouvelle lecture de l’état.
    setRepo(next) {
      props = { ...props, repo: next }
      flush()
    },
    flush,
    // Laisser finir les microtâches et les minuteurs avant le dernier rendu.
    async settle(rounds = 6) {
      for (let i = 0; i < rounds; i += 1) {
        flush()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      flush()
    },
    unmount() {
      mounted = false
      for (const slot of effectSlots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup()
      }
    },
    violations: () => violations.slice(),
    isMounted: () => mounted,
  }
}

// Parcourir les enfants sans exécuter leurs propres hooks.
function walkRaw(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ type: '#text', text: String(node) })
    return out
  }
  if (typeof node !== 'object') return out
  out.push(node)
  for (const child of node.props?.children || []) walkRaw(child, out)
  return out
}
