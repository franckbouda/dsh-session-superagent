import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import { deskQueue, walk, watcher } from './fixtures/panel-harness.mjs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
// On préserve les éléments hôte par frontière de chaîne ; le walk partagé déplie les composants de fonction, et les fausses primitives à fonction vide seraient dépliées en null.
const HOST = Object.freeze({
  Modal: 'dsh-host-modal',
  Toast: 'dsh-host-toast',
  IconInfoOutlineRegular: 'dsh-host-info-icon',
  IconWarningOutlineMedium: 'dsh-host-warning-icon',
})

function response(body, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

/**
 * Exécute la vraie factory UMD comme panel-harness, mais permet d’injecter les primitives hôte requises par la factory.
 * Le setter est évalué sur le dernier slot au moment de l’appel, pour couvrir précisément « l’ancien onDone de Toast n’efface pas le nouveau Toast ».
 */
function loadClient(options = {}) {
  let mod = null
  const timers = []
  const stateCalls = []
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
  vm.runInContext(SOURCE, sandbox)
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
    memo: (fn) => fn,
    useState(initial) {
      const index = hooks.index
      const value = index < hooks.queue.length
        ? hooks.queue[index]
        : (typeof initial === 'function' ? initial() : initial)
      hooks.queue[index] = value
      hooks.index += 1
      const setter = (next) => {
        const current = hooks.queue[index]
        const resolved = typeof next === 'function' ? next(current) : next
        hooks.queue[index] = resolved
        stateCalls.push({ index, next: resolved })
      }
      return [value, setter]
    },
    useEffect() {},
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
      value: () => {
        assert.equal(hooks.queue.length, hooks.index,
          registration.opts.id + ' : la file useState doit être entièrement alignée par position')
      },
    })
    return tree
  }
  return {
    registrations,
    render,
    timers,
    stateCalls: () => stateCalls,
    resetStateCalls: () => { stateCalls.length = 0 },
  }
}

function stateWith(list = [watcher('a/b', { id: 'a/b#s1' })]) {
  return {
    loading: false,
    error: null,
    body: {
      sessionGoal: null,
      sessionTitle: 'L84 host primitives',
      credentials: { token: 'configured', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: {},
      watchers: list,
    },
  }
}

function mainQueue(snapshot, { tab = 'overview', update = null, item = null } = {}) {
  const queue = deskQueue(snapshot, null, {}, tab, '', false, update)
  queue[7] = item
  return queue
}

function deskOf(client) {
  return client.registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
}

function orbitOf(client) {
  return client.registrations.find((item) => item.opts.id === 'session-superagent-orbit')
}

function nodeText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  return nodeText(node.props?.children || [])
}

function one(items, message) {
  assert.equal(items.length, 1, message + ' ; obtenu ' + items.length)
  return items[0]
}

function button(nodes, label) {
  return one(nodes.filter((node) => node.type === 'button' && nodeText(node) === label), 'bouton unique « ' + label + ' » introuvable')
}

function hostModal(nodes) {
  return one(nodes.filter((node) => node.type === HOST.Modal), 'une DSH Modal unique est requise dans le panneau principal')
}

function localModals(nodes) {
  return nodes.filter((node) => node.type === 'div'
    && String(node.props?.className || '').split(/\s+/).includes('dt-modal'))
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function writesOf(calls) {
  return calls.filter(([, init]) => init?.method === 'POST')
}

const anchor = { x: 720, y: 860 }

test('sondage optionnel : un require absent ou des exports incomplets ne bloquent pas le chargement, le panneau principal conserve sa Modal locale', () => {
  for (const primitives of [undefined, {}]) {
    const client = loadClient({ primitives })
    assert.ok(deskOf(client), 'main#session-superagent doit être enregistré')
    assert.ok(orbitOf(client), 'le composer dock doit être conservé')
    assert.equal(client.registrations.some((item) => item.opts.name === 'conversation.view'), false, 'l’ancienne colonne centrale doit être absente')
    const base = mainQueue(stateWith())
    const nodes = walk(client.render(deskOf(client), [...base, true, false]))
    assert.equal(localModals(nodes).length, 1)
    assert.equal(nodes.filter((node) => node.type === HOST.Modal).length, 0)
  }
})

test('ConfirmButton du panneau principal : props DSH Modal complètes, ouvrir/annuler/onClose n’émettent aucune requête d’écriture', () => {
  const calls = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (...args) => { calls.push(args); return response({ watchers: [] }) },
  })
  const base = mainQueue(stateWith())
  const openHook = base.length
  const closed = walk(client.render(deskOf(client), [...base, false, false]))
  const trigger = one(closed.filter((node) => node.type === 'button' && node.props['aria-label'] === 'Supprimer'), 'déclencheur de suppression manquant')
  trigger.props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === true))
  assert.equal(writesOf(calls).length, 0)

  const nodes = walk(client.render(deskOf(client), [...base, true, false]))
  const modal = hostModal(nodes)
  assert.equal(localModals(nodes).length, 0)
  assert.equal(modal.props.open, true)
  assert.equal(modal.props.title, 'Confirmer la suppression')
  assert.ok(modal.props.description.includes('Supprimer'))
  assert.equal(modal.props.closeLabel, 'Fermer')
  assert.equal(typeof modal.props.onClose, 'function')
  assert.ok(modal.props.footer)

  const footer = walk(modal.props.footer)
  client.resetStateCalls()
  button(footer, 'Annuler').props.onClick()
  modal.props.onClose()
  assert.equal(client.stateCalls().filter((call) => call.index === openHook && call.next === false).length, 2)
  assert.equal(writesOf(calls).length, 0)
})

test('le glossaire du panneau principal passe aussi par la DSH Modal, sans mélanger le shell dt-modal local', () => {
  const client = loadClient({ primitives: HOST })
  const base = mainQueue(stateWith())
  base[11] = true
  const nodes = walk(client.render(deskOf(client), base))
  const modal = hostModal(nodes)
  assert.equal(modal.props.title, 'SuperAgent · Glossaire')
  assert.equal(modal.props.closeLabel, 'Fermer')
  assert.equal(localModals(nodes).length, 0)
})

test('confirmation du panneau principal : busyRef empêche la réentrance, fermeture seulement en cas de succès, pas de régression des props busy', async () => {
  const calls = []
  let release
  const client = loadClient({
    primitives: HOST,
    fetch: (url, init) => {
      calls.push([url, init])
      if (init?.method === 'POST') {
        return new Promise((resolve) => { release = () => resolve(response({ ok: true })) })
      }
      return Promise.resolve(response({ watchers: [] }))
    },
  })
  const base = mainQueue(stateWith())
  const openHook = base.length
  const busyHook = openHook + 1
  const opened = walk(client.render(deskOf(client), [...base, true, false]))
  const confirm = button(walk(hostModal(opened).props.footer), 'Confirmer la suppression')

  client.resetStateCalls()
  const first = confirm.props.onClick()
  assert.equal(await confirm.props.onClick(), false, 'le second clic consécutif doit être bloqué par le busyRef synchrone')
  assert.equal(writesOf(calls).length, 1)
  release()
  assert.equal(await first, true)
  assert.ok(client.stateCalls().some((call) => call.index === busyHook && call.next === true))
  assert.ok(client.stateCalls().some((call) => call.index === busyHook && call.next === false))
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === false))

  const busyNodes = walk(client.render(deskOf(client), [...base, true, true]))
  const busy = button(walk(hostModal(busyNodes).props.footer), 'Confirmer la suppression')
  assert.equal(busy.props.disabled, true)
  assert.equal(busy.props['aria-busy'], 'true')
  assert.ok(hasClass(busy, 'dt-btn-busy'))
})

test('un échec de confirmation du panneau principal laisse la fenêtre ouverte, les erreurs importantes écrivent à la fois la Section notice et la Toast error', async () => {
  const client = loadClient({
    primitives: HOST,
    fetch: async (url, init) => init?.method === 'POST'
      ? response({ error: 'Conflit' }, false, 409)
      : response(stateWith().body),
  })
  const base = mainQueue(stateWith())
  const openHook = base.length
  const opened = walk(client.render(deskOf(client), [...base, true, false]))
  const confirm = button(walk(hostModal(opened).props.footer), 'Confirmer la suppression')
  client.resetStateCalls()
  assert.equal(await confirm.props.onClick(), false)
  assert.ok(!client.stateCalls().some((call) => call.index === openHook && call.next === false))
  assert.ok(client.stateCalls().some((call) => call.index === 2 && call.next?.text === 'Conflit'))
  assert.ok(client.stateCalls().some((call) => call.index === 7 && call.next?.tone === 'error'))

  const visibleBase = mainQueue(stateWith(), { item: { id: 2, text: 'Conflit', tone: 'error' } })
  visibleBase[2] = { ok: false, text: 'Conflit' }
  const visible = walk(client.render(deskOf(client), visibleBase))
  const sectionError = one(visible.filter((node) => node.type === 'div'
    && hasClass(node, 'dt-banner') && hasClass(node, 'dt-danger') && nodeText(node).includes('Conflit')), 'erreur de Section manquante')
  assert.ok(sectionError)
})

test('la confirmation de suppression de l’anneau satellite conserve la Modal locale même si DSH est disponible, la confirmation n’émet toujours qu’un seul delete', async () => {
  const calls = []
  const client = loadClient({
    primitives: HOST,
    fetch: async (...args) => { calls.push(args); return response({ watchers: [] }) },
  })
  const list = stateWith().body.watchers
  const nodes = walk(client.render(orbitOf(client), [list, null, true, anchor, 'SuperAgent', true, false]))
  assert.equal(nodes.filter((node) => node.type === HOST.Modal).length, 0)
  const modal = one(localModals(nodes), 'orbit doit conserver la Modal locale')
  assert.equal(modal.props.role, 'dialog')
  assert.ok(nodes.some((node) => node.props?.className === 'dt-modal-mask'))
  assert.equal(await button(nodes, 'Confirmer la suppression').props.onClick(), true)
  assert.equal(writesOf(calls).length, 1)
  assert.deepEqual(JSON.parse(writesOf(calls)[0][1].body), { action: 'delete', id: 'a/b#s1' })
})

test('DSH Toast : key/holdMs/tone corrects, error avec explicitement l’icône warning officielle, success avec la coche intégrée conservée', () => {
  const client = loadClient({ primitives: HOST })
  const successItem = { id: 'ok-1', text: 'Enregistré', tone: 'success' }
  const successNodes = walk(client.render(deskOf(client), mainQueue(stateWith(), { item: successItem })))
  const success = one(successNodes.filter((node) => node.type === HOST.Toast), 'Toast success manquante')
  assert.equal(success.key, 'ok-1')
  assert.equal(success.props.key, undefined, 'la key du vrai React ne doit pas rester dans les props')
  assert.equal(success.props.text, 'Enregistré')
  assert.equal(success.props.tone, 'success')
  assert.equal(success.props.holdMs, 3000)
  assert.equal(success.props.icon, undefined)
  assert.equal(successNodes.filter((node) => hasClass(node, 'dt-toast')).length, 0)

  const errorItem = { id: 'err-2', text: 'Enregistrement impossible', tone: 'error' }
  const errorNodes = walk(client.render(deskOf(client), mainQueue(stateWith(), { item: errorItem })))
  const error = one(errorNodes.filter((node) => node.type === HOST.Toast), 'Toast error manquante')
  assert.equal(error.key, 'err-2')
  assert.equal(error.props.holdMs, 3000)
  assert.equal(error.props.icon.type, HOST.IconWarningOutlineMedium)
})

test('La confirmation du panneau porte un repère de positionnement propre au plugin dans le portail DSH', () => {
  const client = loadClient({ primitives: HOST })
  const item = { id: 2, text: 'Suspendu · github.com/a/b · Tickets · Recette · session-support', tone: 'info' }
  const nodes = walk(client.render(deskOf(client), mainQueue(stateWith(), { item })))
  const toast = one(nodes.filter(node => node.type === HOST.Toast), 'confirmation native')
  assert.equal(toast.props.text, item.text)
  assert.equal(toast.props.icon.type, HOST.IconInfoOutlineRegular)
  assert.equal(toast.props.icon.props.className, 'sa-toast-symbol')
  const space = one(nodes.filter(node => hasClass(node, 'sa-toast-space')), 'réservation de la confirmation')
  assert.equal(space.props['aria-hidden'], 'true')
  assert.equal(client.timers.length, 0)
})

test('la surface d’appel notify(text,tone) est inchangée : des notifications consécutives ne remplacent qu’un seul item, le chemin DSH n’a pas de timer propre', async () => {
  const clipboard = []
  const client = loadClient({
    primitives: HOST,
    writeText: async (text) => { clipboard.push(text) },
  })
  const update = { current: '0.9.266', latest: '0.9.267', hasUpdate: true, command: 'dsh plugin add demo' }
  const base = mainQueue(stateWith(), { tab: 'settings', update })
  base[14] = 'update'
  const nodes = walk(client.render(deskOf(client), base))
  const copy = button(nodes, 'Copier la commande')
  await copy.props.onClick()
  await copy.props.onClick()
  assert.deepEqual(clipboard, [update.command, update.command])
  const notices = client.stateCalls().filter((call) => call.index === 7)
  assert.deepEqual(notices.map((call) => ({ ...call.next })), [
    { id: 1, text: 'Commande de mise à jour copiée', tone: 'info' },
    { id: 2, text: 'Commande de mise à jour copiée', tone: 'info' },
  ])
  assert.equal(client.timers.length, 0, 'le chemin onDone DSH ne doit pas créer de second jeu de timer Toast')

  const latest = walk(client.render(deskOf(client), mainQueue(stateWith(), { item: notices[1].next })))
  assert.equal(one(latest.filter((node) => node.type === HOST.Toast), 'seule la dernière notification doit être affichée').key, 2)
})

test('id guard du Toast onDone(id) : un ancien callback de fin conserve la nouvelle notification, seul le callback courant vide', () => {
  const client = loadClient({ primitives: HOST })
  const oldItem = { id: 'old', text: 'Notification précédente', tone: 'info' }
  const oldNodes = walk(client.render(deskOf(client), mainQueue(stateWith(), { item: oldItem })))
  const oldDone = one(oldNodes.filter((node) => node.type === HOST.Toast), 'ancienne Toast manquante').props.onDone

  const newItem = { id: 'new', text: 'Nouvelle notification', tone: 'info' }
  const newNodes = walk(client.render(deskOf(client), mainQueue(stateWith(), { item: newItem })))
  const newDone = one(newNodes.filter((node) => node.type === HOST.Toast), 'nouvelle Toast manquante').props.onDone
  client.resetStateCalls()
  oldDone('Argument ignoré par le contrôle d’identifiant')
  assert.strictEqual(client.stateCalls()[0].next, newItem, 'l’ancien onDone ne doit pas effacer le nouvel item')
  newDone()
  assert.equal(client.stateCalls()[1].next, null)
})

test('Toast fallback : conserve role=status/polite et son timer propre de 4000 ms, une nouvelle notification annule l’ancien timer', async () => {
  const client = loadClient({ writeText: async () => {} })
  const update = { current: '0.9.266', latest: '0.9.267', hasUpdate: true, command: 'demo' }
  const base = mainQueue(stateWith(), { tab: 'settings', update })
  base[14] = 'update'
  const nodes = walk(client.render(deskOf(client), base))
  const copy = button(nodes, 'Copier la commande')
  await copy.props.onClick()
  assert.equal(client.timers.length, 1)
  assert.equal(client.timers[0].ms, 4000)
  await copy.props.onClick()
  assert.equal(client.timers.length, 1, 'la deuxième notification doit annuler le timer de la première')
  client.timers[0].fn()
  assert.equal(client.stateCalls().filter((call) => call.index === 7).at(-1).next, null)

  const item = { id: 'local', text: 'Échec', tone: 'error' }
  const fallback = walk(client.render(deskOf(client), mainQueue(stateWith(), { item })))
  const toast = one(fallback.filter((node) => hasClass(node, 'dt-toast')), 'Toast locale manquante en fallback')
  assert.equal(toast.props.role, 'status')
  assert.equal(toast.props['aria-live'], 'polite')
  assert.ok(hasClass(toast, 'dt-danger'))
  assert.equal(fallback.filter((node) => node.type === HOST.Toast).length, 0)
})
