import assert from 'node:assert/strict'
import test from 'node:test'

import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'
import { createDraft } from '../lib/rooms/draft.js'

const AT = '2026-11-21T12:00:00.000Z'
const GLOBAL_PANEL_ID = 'session-superagent'
const RIGHT_TAB_ID = 'dsh-session-superagent/session'
const RIGHT_TAB_KIND = 'sessionSuperagent'

// Version minimaliste fidèle du SidebarRightTabRegistry de l’hôte : id unique, conflit même kind même band → throw,
// même kind band différent → shadow par rank (extension > builtin > fallback),
// get(kind) renvoie la definition inForce — c’est cette table que client.js consulte pour la disponibilité.
function rightTabRegistry(calls) {
  const RANKS = { extension: 3, builtin: 2, fallback: 1 }
  const slots = new Map()
  const ids = new Set()
  return {
    register(definition) {
      if (ids.has(definition.id)) throw new Error('sidebarRight: tab type id "' + definition.id + '" is already registered')
      const band = definition.priority || 'extension'
      const held = slots.get(definition.kind)
      if (held && held.inForce.band === band) throw new Error('sidebarRight: tab kind "' + definition.kind + '" is already registered (' + band + ')')
      const entry = { definition, band }
      ids.add(definition.id)
      calls.definitions.push(definition)
      if (!held) slots.set(definition.kind, { inForce: entry, shadowed: null })
      else if (RANKS[band] > RANKS[held.inForce.band]) {
        held.shadowed = held.inForce
        held.inForce = entry
      } else held.shadowed = entry
      return () => {
        ids.delete(definition.id)
        const slot = slots.get(definition.kind)
        if (!slot) return
        if (slot.inForce !== entry) {
          if (slot.shadowed === entry) slot.shadowed = null
          return
        }
        if (!slot.shadowed) slots.delete(definition.kind)
        else {
          slot.inForce = slot.shadowed
          slot.shadowed = null
        }
      }
    },
    get: (kind) => slots.get(kind)?.inForce.definition,
    entries: () => [...slots.values()].map((slot) => slot.inForce.definition),
    // Simuler un autre plugin qui occupe d’abord le même kind
    seed(definition) {
      const band = definition.priority || 'extension'
      ids.add(definition.id)
      slots.set(definition.kind, { inForce: { definition, band }, shadowed: null })
    },
  }
}

function navigationFixture() {
  const calls = { selectPanel: [], openTab: [], hide: [], definitions: [] }
  const tabs = []
  const listeners = new Set()
  const emit = () => { for (const listener of [...listeners]) listener() }
  // Sémantique du registry de l’hôte : register place la definition dans une table indexée par kind, dispose la retire ;
  // openTab lève quand le kind n’est pas enregistré (origine du « no tab type is registered » dans client.js).
  const registry = rightTabRegistry(calls)
  const sessionCatalog = { phase: 'ready', byId: { 'session-a': { title: 'Session A' }, 'session-b': { title: 'Session B' } } }
  const services = {
    layout: { selectPanel: (id) => { calls.selectPanel.push(id) } },
    sidebarRight: {
      openTab: (kind, options) => {
        if (!registry.get(kind)) {
          throw new Error('sidebarRight: no tab type is registered as "' + kind + '"')
        }
        calls.openTab.push(options === undefined ? [kind] : [kind, options])
        const existing = tabs.find((tab) => tab.sessionId === 'session-a' && tab.kind === RIGHT_TAB_KIND)
        if (existing) existing.visible = true
        else tabs.push({ id: 'session-tab', sessionId: 'session-a', kind: RIGHT_TAB_KIND, visible: true })
        emit()
      },
      view: { subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } } },
      tabsIn: (sessionId) => tabs.filter((tab) => tab.sessionId === sessionId),
      hide: (id) => {
        calls.hide.push(id)
        const tab = tabs.find((item) => item.id === id)
        if (tab) tab.visible = false
        emit()
      },
    },
    sidebarRightTabs: registry,
    sessions: { list: { getSnapshot: () => sessionCatalog }, refresh: async () => {} },
  }
  return { calls, services, tabs, emit, registry }
}

function registered(client, name, key) {
  const found = client.registrations.find((item) => item.opts.name === name
    && (item.opts.id === key || item.opts.key === key))
  assert.ok(found, 'missing registration: ' + name + '#' + key)
  return found
}

function jsonResponse(body = {}) {
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function ticket(id, status, extra = {}) {
  return {
    id,
    threadKey: 'thread:' + id,
    status,
    ownerSessionId: status === 'assigned' ? 'session-a' : null,
    workdir: status === 'assigned' ? '/work/' + id : null,
    assignmentId: status === 'assigned' ? 'assignment-' + id : null,
    resumeCount: 0,
    createdAt: AT,
    updatedAt: AT,
    endedAt: status === 'ended' ? AT : null,
    endReason: null,
    history: [],
    historyCount: 0,
    ...extra,
  }
}

function fullModular(locale = 'zh') {
  const current = ticket('ticket-1', 'assigned')
  const ended = ticket('ticket-2', 'ended', { resumeCount: 2 })
  return {
    locale,
    records: {
      records: [current, ended],
      total: 2,
      counts: { open: 0, assigned: 1, waiting: 0, ended: 1 },
      outbox: {
        records: [
          { id: 'message-1', ticketId: 'ticket-1', channel: {}, body: 'working', status: 'pending', lastError: 'worker assignment has changed', attempts: 0, nextAt: AT, createdAt: AT, updatedAt: AT },
          { id: 'message-2', ticketId: 'ticket-2', channel: {}, body: 'done', status: 'sent', attempts: 1, nextAt: AT, createdAt: AT, updatedAt: AT },
        ],
        total: 2,
        counts: { pending: 1, sending: 0, sent: 1, failed: 0, gone: 0 },
      },
    },
    execution: {
      current,
      assignment: { id: 'assignment-ticket-1', ticketId: 'ticket-1', sessionId: 'session-a', workdir: '/work/ticket-1', status: 'assigned', attempts: 1 },
      total: 2,
      activeCount: 1,
      counts: { open: 0, assigned: 1, waiting: 0, ended: 1 },
      running: 1,
      queued: 0,
      maxWorkers: 2,
      paused: false,
    },
    deployment: {
      status: 'error',
      stateDir: '/state',
      problem: { code: 'sendFailed', detail: 'delivery failed' },
      health: [
        { name: 'github', state: 'ready', code: null, detail: 'ok', values: {}, at: AT },
        { name: 'outbox', state: 'error', code: 'sendFailed', detail: 'delivery failed', values: {}, at: AT },
      ],
      counts: { total: 2, ready: 1, error: 1, starting: 0, paused: 0, unknown: 0 },
    },
    draft: {
      base: { goal: 'old goal' },
      value: { goal: 'draft goal' },
      revision: 3,
      phase: 'editing',
      dirty: true,
    },
  }
}

function unknownModular(locale = 'zh') {
  return {
    locale,
    records: {
      records: null,
      total: null,
      counts: { open: null, assigned: null, waiting: null, ended: null },
      outbox: {
        records: null,
        total: null,
        counts: { pending: null, sending: null, sent: null, failed: null, gone: null },
      },
    },
    execution: {
      current: null,
      assignment: null,
      total: null,
      activeCount: null,
      counts: { open: null, assigned: null, waiting: null, ended: null },
      running: null,
      queued: null,
      maxWorkers: null,
      paused: null,
    },
    deployment: {
      status: 'unknown',
      stateDir: null,
      problem: null,
      health: null,
      counts: { total: null, ready: null, error: null, starting: null, paused: null, unknown: null },
    },
    draft: null,
  }
}

function emptyModular(locale = 'zh') {
  return {
    locale,
    records: {
      records: [],
      total: 0,
      counts: { open: 0, assigned: 0, waiting: 0, ended: 0 },
      outbox: {
        records: [],
        total: 0,
        counts: { pending: 0, sending: 0, sent: 0, failed: 0, gone: 0 },
      },
    },
    execution: {
      current: null,
      assignment: null,
      total: 0,
      activeCount: 0,
      counts: { open: 0, assigned: 0, waiting: 0, ended: 0 },
      running: 0,
      queued: 0,
      maxWorkers: 0,
      paused: false,
    },
    deployment: {
      status: 'ready',
      stateDir: '/state',
      problem: null,
      health: [],
      counts: { total: 0, ready: 0, error: 0, starting: 0, paused: 0, unknown: 0 },
    },
    draft: { base: '', value: '', revision: 0, phase: 'clean', dirty: false },
  }
}

function renderModular(modular, { actions, onAction, sessionStorage, watchers, fetch, document, navigator, error, persistentRefs = false, body = undefined } = {}) {
  // Issue #149 : le banc doit pouvoir rejouer « rendu successif » (profil neuf puis
  // suivi créé puis premier ticket), intercepter les écritures et poser un activeElement.
  const client = loadClient({ sessionStorage, fetch, document, navigator, persistentRefs })
  const desk = client.registrations.find((registration) => registration.opts.name === 'main' && registration.opts.key === 'session-superagent')
  const snap = body === null
    ? { loading: false, error: error || 'HTTP 500', body: null }
    : {
      loading: false,
      error: error || null,
      body: body || { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: watchers || [], modular },
    }
  const queue = deskQueue(snap, null, {}, 'modular')
  const nodes = walk(client.render(desk, queue, {
    sessionId: 'session-a',
    modularActions: actions,
    onModularAction: onAction,
  }))
  return { client, desk, snap, queue, nodes }
}

function flatText(nodes) {
  return nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' | ')
}

function nodeText(node) {
  return walk(node).filter((child) => child.type === '#text').map((child) => child.text).join('')
}

function button(nodes, label) {
  const found = nodes.find((node) => node.type === 'button' && nodeText(node) === label)
  assert.ok(found, 'Bouton « ' + label + ' » introuvable parmi ' + nodes.filter((node) => node.type === 'button').map(nodeText).join(', '))
  return found
}

function enabledButton(nodes, label) {
  const found = nodes.find((node) => node.type === 'button' && nodeText(node) === label && !node.props.disabled)
  assert.ok(found, 'Aucun bouton actif intitulé « ' + label + ' ».')
  return found
}

function prepareModularQueue(queue, lastIndex) {
  // #29 : les slots racine du panneau principal occupent deskQueue().length
  // entrées (gitlabToken ajouté en fin de file) ; les slots du sous-composant
  // modular commencent juste après. Dérivé de la fixture, plus d'indices codés
  // en dur qui écraseraient le dernier slot racine.
  const root = deskQueue().length
  if (lastIndex > root && queue[root] === undefined) queue[root] = 'all'
  if (lastIndex > root + 1 && queue[root + 1] === undefined) queue[root + 1] = null
  for (let index = root + 2; index < lastIndex; index += 1) {
    if (queue[index] === undefined) queue[index] = false
  }
}

test('La vue modulaire ne s’accroche au panneau principal que lorsque body.modular existe et rend en français une projection héritée', () => {
  const plain = loadClient()
  const plainDesk = plain.registrations.find((registration) => registration.opts.name === 'main' && registration.opts.key === 'session-superagent')
  const plainSnap = { loading: false, error: null, body: { credentials: {}, watchers: [] } }
  const plainTabs = walk(plain.render(plainDesk, deskQueue(plainSnap)))
    .filter((node) => node.type === 'button' && node.props.role === 'tab')
  assert.equal(plainTabs.length, 4, 'Un ancien body ne doit pas ajouter d’onglet modulaire')

  const { nodes } = renderModular(fullModular('zh-CN'))
  const tabs = nodes.filter((node) => node.type === 'button' && node.props.role === 'tab')
  assert.equal(tabs.length, 5)
  assert.equal(nodeText(tabs[4]), 'Salles')
  assert.equal(tabs[4].props.id, 'sa-main-tab-modular')
  assert.equal(tabs[4].props['aria-controls'], 'sa-main-panel-modular')

  const panel = nodes.find((node) => node.props && node.props.role === 'tabpanel')
  assert.equal(panel.props.id, 'sa-main-panel-modular')
  assert.equal(panel.props['aria-labelledby'], 'sa-main-tab-modular')
  const text = flatText(nodes)
  for (const expected of [
    'Liste des tickets', 'Exécution en cours', 'Déploiement et état des services', 'Boîte d’envoi', 'Brouillon',
    'ticket-1', 'ticket-2', 'assignment-ticket-1', 'session-a',
    'GitHub', 'Boîte d’envoi', 'Échec de l’envoi', 'La remise du message a échoué.', 'message-1', 'message-2',
    'Reprendre', 'Arrêter', 'Envoyer les messages en attente', 'Enregistrer le brouillon', 'Vider le brouillon',
  ]) assert.ok(text.includes(expected), 'Élément absent de Salles : ' + expected)
  assert.ok(text.includes('L’affectation à la session dédiée a changé.'))
  assert.doesNotMatch(text, /worker assignment has changed|delivery failed|sendFailed/)
  const draftInput = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.ok(draftInput && draftInput.props.value.includes('draft goal'), 'Le textarea du draft doit conserver la valeur structurée')
  assert.ok(!text.includes('[object Object]'), 'Un problem/draft structuré ne doit pas devenir directement [object Object]')
  assert.ok(nodes.filter((node) => node.props && node.props.className === 'dt-section-title').every((node) => node.type === 'h2'))
})

test('null inconnu affiche inconnu ; une collection explicitement vide affiche 0 et l’état vide — les deux ne se confondent pas', () => {
  const unknown = renderModular(unknownModular())
  const unknownCounts = unknown.nodes
    .filter((node) => node.props && node.props.className === 'dt-count')
    .map(nodeText)
  assert.deepEqual(unknownCounts, ['Inconnu', 'Inconnu', 'Inconnu', 'Inconnu'])
  const unknownText = flatText(unknown.nodes)
  assert.ok(unknownText.includes('Liste des tickets indisponible'))
  assert.equal(unknownText.match(/État de l’exécution indisponible/g)?.length, 1)
  assert.doesNotMatch(unknownText, /Aucune exécution en cours/)
  assert.ok(unknownText.includes('État des services indisponible'))
  assert.ok(unknownText.includes('Boîte d’envoi indisponible'))
  assert.ok(unknownText.includes('Brouillon indisponible'))
  assert.ok(!unknownText.includes('Aucun ticket.'))

  const empty = renderModular(emptyModular())
  const emptyCounts = empty.nodes
    .filter((node) => node.props && node.props.className === 'dt-count')
    .map(nodeText)
  assert.deepEqual(emptyCounts, ['0', '0', '0', '0'])
  const emptyText = flatText(empty.nodes)
  assert.ok(emptyText.includes('Aucun ticket.'))
  assert.equal(emptyText.match(/Aucune exécution en cours/g)?.length, 1, 'Une seule annonce suffit quand aucune tâche ne tourne.')
  assert.doesNotMatch(emptyText, /État de l’exécution indisponible/)
  const emptyFields = empty.nodes.filter((node) => node.type === 'dt').map(nodeText)
  for (const label of ['Ticket actuel', 'Attribution', 'Session']) {
    assert.ok(!emptyFields.includes(label), 'Champ inutile sans exécution : ' + label)
  }
  assert.ok(emptyText.includes('Aucun service à afficher'))
  assert.ok(emptyText.includes('Boîte d’envoi vide'))
  const loadLabels = empty.nodes.filter((node) => node.props && node.props.className === 'dt-lv').map(nodeText)
  assert.deepEqual(loadLabels, ['En cours 0 / 0', 'En attente 0'])
})

// Issue #149 : première utilisation vs panne. Le serveur ne pose firstRun que pour un
// profil neuf lu avec succès dont les routes sont montées ; le panneau distingue alors
// « première utilisation » (vide sain + explication + « Ouvrir les déclencheurs » sans
// requête d'écriture), « réponse incomplète » (collections null) et erreur de lecture.
function firstRunModular(locale = 'fr') {
  return { ...emptyModular(locale), firstRun: true, draft: null }
}

test('#149 : première utilisation (fr) — explication + « Ouvrir les déclencheurs », aucune écriture', async () => {
  const writes = []
  const focusTargets = []
  const fakeTab = { id: 'sa-main-tab-trigger', focus: () => focusTargets.push('sa-main-tab-trigger') }
  const { nodes, client } = renderModular(firstRunModular('fr'), {
    fetch: async (url, options = {}) => {
      writes.push({ url, options })
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }
    },
    document: { getElementById: (id) => (id === 'sa-main-tab-trigger' ? fakeTab : null) },
  })
  const text = flatText(nodes)
  assert.ok(text.includes('Aucun ticket pour l’instant'), 'explication de première utilisation attendue : ' + text.slice(0, 300))
  assert.ok(text.includes('Les tickets arrivent'), 'le panneau explique quand arrivent les tickets')
  assert.ok(!text.includes('Liste des tickets indisponible'), 'la première utilisation n’est pas une panne')
  assert.ok(!text.includes('Boîte d’envoi indisponible'), 'boîte d’envoi vide connue, pas indisponible')
  assert.ok(!text.includes('Brouillon indisponible'), 'brouillon : pas de panne supposée')
  const open = button(nodes, 'Ouvrir les déclencheurs')
  // Les notes client (télémétrie de rendu) ne sont pas des écritures de l'action :
  // on repart de zéro pour ne compter que ce que le clic émet.
  writes.length = 0
  client.resetStateCalls()
  await open.props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === 1 && call.next === 'trigger'),
    'le bouton bascule sur l’onglet Déclencheurs')
  assert.deepEqual(focusTargets, ['sa-main-tab-trigger'], 'le focus va à l’onglet Déclencheurs')
  assert.equal(writes.length, 0, '« Ouvrir les déclencheurs » n’émet aucune requête d’écriture')
})

test('#149 : réponse incomplète — l’indisponibilité est conservée, jamais confondue avec la première utilisation', () => {
  const { nodes } = renderModular(unknownModular('fr'))
  const text = flatText(nodes)
  assert.ok(text.includes('Liste des tickets indisponible'), 'collections inconnues : indisponibilité conservée')
  assert.ok(text.includes('Boîte d’envoi indisponible'), 'boîte d’envoi inconnue')
  assert.ok(!text.includes('Ouvrir les déclencheurs'), 'pas de première utilisation quand la réponse est incomplète')
  assert.ok(!text.includes('Aucun ticket pour l’instant'), 'pas d’explication de première utilisation')
})

test('#149 : erreur de lecture — indication distincte, pas de première utilisation', () => {
  const { nodes } = renderModular(firstRunModular('fr'), { navigator: { language: 'fr' }, body: null, error: 'HTTP 500' })
  const text = flatText(nodes)
  assert.ok(text.includes('Impossible de lire les données du panneau'), 'carte d’erreur de lecture attendue : ' + text.slice(0, 200))
  assert.ok(!text.includes('Aucun ticket pour l’instant'), 'une panne n’est pas présentée comme première utilisation')
  assert.ok(!text.includes('Ouvrir les déclencheurs'), 'pas de première utilisation sur erreur de lecture')
})

test('#149 : rendu successif — vide sain après le premier suivi, puis arrivée du premier ticket', () => {
  // 1) Profil neuf : première utilisation.
  const fresh = renderModular(firstRunModular('fr'))
  assert.ok(flatText(fresh.nodes).includes('Aucun ticket pour l’instant'), 'profil neuf : première utilisation')
  // 2) Après la création effective du premier suivi, avant le premier ticket : l'état sain
  //    reste vide et n'est plus présenté comme incomplet (firstRun tient à l'histoire
  //    modulaire, pas à l'existence du fichier d'état).
  const afterWatch = renderModular(firstRunModular('fr'), { watchers: [watcher('a/b', { id: 'a/b#s1' })] })
  const afterText = flatText(afterWatch.nodes)
  assert.ok(afterText.includes('Aucun ticket pour l’instant'), 'après le premier suivi : vide sain, pas incomplet')
  assert.ok(!afterText.includes('indisponible'), 'aucune indisponibilité après le premier suivi')
  // 3) Arrivée du premier ticket : la liste le montre, la première utilisation s'efface.
  const withTicket = {
    ...firstRunModular('fr'),
    firstRun: false,
    records: {
      records: [ticket('ticket-9', 'open')],
      total: 1,
      counts: { open: 1, assigned: 0, waiting: 0, ended: 0 },
      outbox: emptyModular('fr').records.outbox,
    },
  }
  const arrived = renderModular(withTicket)
  const arrivedText = flatText(arrived.nodes)
  assert.ok(arrivedText.includes('ticket-9'), 'arrivée du premier ticket : la liste l’affiche')
  assert.ok(!arrivedText.includes('Aucun ticket pour l’instant'), 'la première utilisation s’efface devant la liste')
})

test('Les anciennes préférences en et en-US affichent Salles en français et préservent les zéros et le brouillon structuré', () => {
  for (const locale of ['en', 'en-US']) {
    const modular = fullModular(locale)
    modular.execution.queued = 0
    modular.records.outbox.counts.failed = 0
    const { nodes } = renderModular(modular, { navigator: { language: locale } })
    const text = flatText(nodes)
    for (const expected of [
      'Salles', 'Liste des tickets', 'Exécution en cours', 'Déploiement et état des services',
      'Reprendre', 'Arrêter', 'Envoyer les messages en attente', 'Enregistrer le brouillon', 'Vider le brouillon',
    ]) assert.ok(text.includes(expected), 'Élément absent de Salles avec ' + locale + ' : ' + expected)
    assert.doesNotMatch(text, /Rooms|Ticket records|Current execution|Deployment & health|Flush outbox|Save draft|Clear draft/)
    assert.ok(nodes.some((node) => node.props?.className === 'dt-lv' && nodeText(node) === 'En attente 0'), 'Le compteur des tâches en attente reste visible à zéro.')
    assert.ok(nodes.some((node) => node.props?.className === 'dt-tag' && nodeText(node) === 'Échec 0'), 'Le compteur des échecs d’envoi reste visible à zéro.')
    const draftInput = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
    assert.deepEqual(JSON.parse(draftInput.props.value), { goal: 'draft goal' }, 'Le contenu du brouillon reste intact.')
    assert.ok(!text.includes('[object Object]'))
  }
})

test('Les actions resume/stop/flush/save/clear reçoivent le bon ticket et la valeur du brouillon', async () => {
  const calls = []
  const actions = {
    resume: (ticketId) => calls.push(['resume', ticketId]),
    stop: (ticketId) => calls.push(['stop', ticketId]),
    flush: () => calls.push(['flush']),
    save: (value, context) => calls.push(['save', value, context]),
    clear: (context) => calls.push(['clear', context]),
  }
  const rendered = renderModular(fullModular('en'), { actions })
  const { client, desk, snap, queue } = rendered
  let nodes = rendered.nodes

  enabledButton(nodes, 'Reprendre').props.onClick()
  enabledButton(nodes, 'Arrêter').props.onClick()
  assert.deepEqual(calls, [['resume', 'ticket-2']], 'Le premier clic sur Arrêter ouvre seulement la confirmation.')
  const opened = client.stateCalls().at(-1)
  prepareModularQueue(queue, opened.index)
  queue[opened.index] = true
  nodes = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  const confirmations = nodes.filter((node) => node.type === 'button' && nodeText(node) === 'Arrêter' && node.props['aria-haspopup'] !== 'dialog')
  assert.ok(confirmations.length > 0, 'La fenêtre de confirmation propose le bouton Arrêter.')
  await confirmations.at(-1).props.onClick()
  button(nodes, 'Envoyer les messages en attente').props.onClick()
  assert.deepEqual(calls, [['resume', 'ticket-2'], ['stop', 'ticket-1'], ['flush']])

  const textarea = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.ok(textarea, 'Le brouillon doit être modifiable.')
  client.resetStateCalls()
  textarea.props.onChange({ target: { value: '{"goal":"new goal"}' } })
  const edit = client.stateCalls().at(-1)
  assert.equal(edit.next, '{"goal":"new goal"}')
  prepareModularQueue(queue, edit.index)
  queue[edit.index] = edit.next
  queue[edit.index + 1] = null
  nodes = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  await button(nodes, 'Enregistrer le brouillon').props.onClick()
  button(nodes, 'Vider le brouillon').props.onClick()
  assert.equal(JSON.stringify(calls.at(-2)), JSON.stringify(['save', { goal: 'new goal' }, { ticketId: 'ticket-1', body: { goal: 'new goal' }, revision: 3 }]))
  assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(['clear', { ticketId: 'ticket-1', revision: 3, clear: true }]))

  client.resetStateCalls()
  const invalidInput = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  invalidInput.props.onChange({ target: { value: '{invalid' } })
  const invalidEdit = client.stateCalls().at(-1)
  prepareModularQueue(queue, invalidEdit.index)
  queue[invalidEdit.index] = '{invalid'
  queue[invalidEdit.index + 1] = null
  nodes = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  await button(nodes, 'Enregistrer le brouillon').props.onClick()
  assert.equal(calls.filter(([name]) => name === 'save').length, 1, 'Un texte JSON invalide ne doit pas déclencher l’enregistrement.')
  const validation = client.stateCalls().filter((call) => call.next === 'Le brouillon doit contenir du JSON valide.').at(-1)
  assert.equal(validation.next, 'Le brouillon doit contenir du JSON valide.')
  queue[validation.index] = validation.next
  nodes = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  assert.ok(flatText(nodes).includes('Le brouillon doit contenir du JSON valide'))
  assert.ok(nodes.some((node) => node.props && node.props.role === 'alert'))
})

test('Le brouillon {ticketId,body} permet de modifier uniquement body et conserve la révision zéro', async () => {
  const modular = emptyModular('en')
  modular.draft = createDraft({ ticketId: 'ticket-1', body: 'old text' }, { revision: 0 })
  const calls = []
  const actions = {
    save: (body, context) => calls.push({ body, context }),
    clear: (context) => calls.push({ clear: context }),
  }
  const { client, desk, queue, nodes } = renderModular(modular, { actions })
  const input = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.equal(input.props.value, 'old text')
  input.props.onChange({ target: { value: 'new text' } })
  const edit = client.stateCalls().at(-1)
  prepareModularQueue(queue, edit.index)
  queue[edit.index] = 'new text'
  queue[edit.index + 1] = null
  const edited = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  await enabledButton(edited, 'Enregistrer le brouillon').props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body, 'new text')
  assert.equal(calls[0].context.revision, 0)
  assert.equal(calls[0].context.body, 'new text')
  assert.equal(calls[0].context.ticketId, 'ticket-1')
  button(edited, 'Vider le brouillon').props.onClick()
  assert.equal(JSON.stringify(calls[1].clear), JSON.stringify({ ticketId: 'ticket-1', revision: 0, clear: true }))
})

test('onModularAction centralise les actions et les boutons sont désactivés sans gestionnaire', () => {
  const calls = []
  const unified = renderModular(fullModular('en'), {
    onAction: (name, payload) => calls.push([name, payload]),
  })
  enabledButton(unified.nodes, 'Reprendre').props.onClick()
  button(unified.nodes, 'Envoyer les messages en attente').props.onClick()
  button(unified.nodes, 'Vider le brouillon').props.onClick()
  assert.equal(calls[0][0], 'resume')
  assert.equal(calls[0][1].ticketId, 'ticket-2')
  assert.deepEqual(calls[1], ['flush', undefined])
  assert.equal(calls[2][0], 'clear')
  assert.equal(JSON.stringify(calls[2][1]), JSON.stringify({ ticketId: 'ticket-1', revision: 3, clear: true }))

  const disabled = renderModular(fullModular('en'))
  assert.equal(button(disabled.nodes, 'Reprendre').props.disabled, true)
  assert.equal(button(disabled.nodes, 'Arrêter').props.disabled, true)
  assert.equal(button(disabled.nodes, 'Envoyer les messages en attente').props.disabled, true)
  assert.equal(button(disabled.nodes, 'Enregistrer le brouillon').props.disabled, true)
  assert.equal(button(disabled.nodes, 'Vider le brouillon').props.disabled, true)
})

test('Quand un autre onglet fait avancer la révision, le brouillon local non enregistré est conservé', () => {
  const modular = fullModular('en')
  modular.draft = {
    base: { ticketId: 'ticket-1', body: 'server-A' },
    value: { ticketId: 'ticket-1', body: 'server-A' },
    revision: 0, phase: 'clean', dirty: false,
  }
  const { client, desk, queue, snap, nodes } = renderModular(modular)
  const input = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  input.props.onChange({ target: { value: 'client-B-unsaved' } })
  const edit = client.stateCalls().at(-1)
  prepareModularQueue(queue, edit.index)
  queue[edit.index] = 'client-B-unsaved'
  queue[edit.index + 1] = null
  const nextModular = {
    ...modular,
    draft: {
      ...modular.draft,
      value: { ticketId: 'ticket-1', body: 'server-A-new' },
      revision: 1,
    },
  }
  queue[0] = { ...snap, body: { ...snap.body, modular: nextModular } }
  const updated = walk(client.render(desk, queue, { sessionId: 'session-a' }))
  const preserved = updated.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.equal(preserved.props.value, 'client-B-unsaved')
})

test('Après démontage de l’onglet principal, le brouillon non enregistré est restauré depuis sessionStorage', () => {
  const values = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
  }
  try {
    const modular = fullModular('en')
    modular.draft = {
      base: { ticketId: 'ticket-1', body: 'saved' }, value: { ticketId: 'ticket-1', body: 'saved' },
      revision: 0, phase: 'clean', dirty: false,
    }
    const { client, desk, snap, queue, nodes } = renderModular(modular, { sessionStorage: globalThis.sessionStorage })
    const input = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
    input.props.onChange({ target: { value: 'keep-across-tabs' } })
    const edit = client.stateCalls().at(-1)
    prepareModularQueue(queue, edit.index)
    queue[edit.index] = 'keep-across-tabs'
    walk(client.render(desk, queue, { sessionId: 'session-a' }))
    client.runEffects()
    const remountQueue = deskQueue(snap, null, {}, 'modular')
    const remounted = walk(client.render(desk, remountQueue, { sessionId: 'session-a' }))
    const restored = remounted.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
    assert.equal(restored.props.value, 'keep-across-tabs')
  } finally {
    delete globalThis.sessionStorage
  }
})

const DRAFT_CACHE_KEY = 'dsh-session-superagent:draft:ticket-1'

function draftServerB(revision = 5) {
  return {
    base: { ticketId: 'ticket-1', body: 'serveur B' },
    value: { ticketId: 'ticket-1', body: 'serveur B' },
    revision, phase: 'clean', dirty: false,
  }
}

test('#88 : à la réouverture, une copie propre du cache suit la version serveur', () => {
  // Issue #88 : le cache gardait le texte A enregistré à la révision 4 ; le serveur
  // renvoyait B à la révision 5. Une copie propre (non modifiée localement) ne doit
  // jamais retenir l’ancien texte : le serveur fait foi.
  const values = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  }
  try {
    values.set(DRAFT_CACHE_KEY, JSON.stringify({
      ticketId: 'ticket-1', body: 'ancien texte propre', baseRevision: 4, revision: 4, clean: true,
    }))
    const modular = fullModular('en')
    modular.draft = draftServerB(5)
    const { nodes } = renderModular(modular, { sessionStorage: globalThis.sessionStorage })
    const input = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
    assert.equal(input.props.value, 'serveur B', 'une copie propre du cache suit la version serveur')
  } finally {
    delete globalThis.sessionStorage
  }
})

test('#88 : brouillon local modifié sur une révision antérieure — conflit, choix explicite, révision de base conservée', async () => {
  // Issue #88 : le cache contenait le texte A enregistré à la révision 4 ; le serveur
  // renvoyait B à la révision 5. L’ancien panneau affichait A puis préparait son
  // enregistrement avec la révision 5 — le serveur ne pouvait plus détecter l’écrasement.
  const values = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  }
  try {
    values.set(DRAFT_CACHE_KEY, JSON.stringify({
      ticketId: 'ticket-1', body: 'texte local A', baseRevision: 4, revision: 4, clean: false,
    }))
    const modular = fullModular('en')
    modular.draft = draftServerB(5)
    const calls = []
    const actions = {
      save: (body, context) => calls.push({ body, context }),
      clear: (context) => calls.push({ clear: context }),
    }
    const { client, desk, queue, nodes } = renderModular(modular, { actions, sessionStorage: globalThis.sessionStorage })
    let current = nodes
    const draftInput = (tree) => tree.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')

    // Le texte local A est affiché (pas le serveur B), les deux versions sont visibles,
    // et tout enregistrement ou effacement est bloqué jusqu’à un choix explicite.
    assert.equal(draftInput(current).props.value, 'texte local A', 'le brouillon modifié conserve son texte')
    const bannerText = flatText(current)
    // (la valeur de la zone de saisie est une prop, pas un nœud texte : elle est assertée à part)
    assert.ok(bannerText.includes('Conflit de brouillon') && bannerText.includes('serveur B'),
      'le conflit doit afficher les deux versions : ' + bannerText.slice(0, 500))
    assert.equal(button(current, 'Enregistrer le brouillon').props.disabled, true, 'enregistrer doit être bloqué tant que le conflit n’est pas résolu')
    assert.equal(button(current, 'Vider le brouillon').props.disabled, true, 'vider doit être bloqué tant que le conflit n’est pas résolu')

    // La file positionnelle du harnais : remplir les slots de ModularView (ticketFilter,
    // selectedTicketId) avant tout re-rendu — un trou y viderait ticketFilter et ferait
    // disparaître les lignes de tickets, décalant tous les slots suivants.
    const rootSlots = deskQueue().length
    queue[rootSlots] = 'all'
    queue[rootSlots + 1] = null

    // Ressaisir temporairement le texte serveur ne lève pas le conflit : seul un choix explicite le lève.
    draftInput(current).props.onChange({ target: { value: 'serveur B' } })
    const typed = client.stateCalls().at(-1)
    queue[typed.index] = 'serveur B'
    current = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
    assert.ok(flatText(current).includes('Conflit de brouillon'), 'ressaisir le texte serveur ne lève pas le conflit')
    assert.ok(button(current, 'Garder le texte local') && button(current, 'Adopter la version serveur'),
      'les deux choix explicites restent disponibles après la ressaisie')
    // On rétablit le texte local A pour la suite du parcours.
    draftInput(current).props.onChange({ target: { value: 'texte local A' } })
    const retyped = client.stateCalls().at(-1)
    queue[retyped.index] = 'texte local A'
    current = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
    assert.equal(button(current, 'Enregistrer le brouillon').props.disabled, true, 'le conflit bloque l’enregistrement tant qu’il n’est pas résolu')

    // « Garder le texte local » : conflit levé sans écriture à lui seul.
    client.resetStateCalls()
    button(current, 'Garder le texte local').props.onClick()
    assert.equal(calls.length, 0, 'garder le texte local ne déclenche aucune écriture')
    const kept = client.stateCalls().at(-1)
    assert.ok(kept, 'le choix « garder le texte local » doit lever le conflit')
    queue[kept.index] = kept.next
    current = walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
    assert.ok(!flatText(current).includes('Conflit de brouillon'), 'le conflit est levé après le choix')
    assert.equal(draftInput(current).props.value, 'texte local A', 'le texte local est conservé')
    assert.equal(button(current, 'Enregistrer le brouillon').props.disabled, false, 'l’enregistrement redevient possible après le choix')

    // L’enregistrement conserve la révision de base (4) : le serveur peut détecter l’écrasement de B.
    await enabledButton(current, 'Enregistrer le brouillon').props.onClick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body, 'texte local A')
    assert.equal(calls[0].context.revision, 4, 'l’enregistrement doit partir de la révision de base du texte local')
  } finally {
    delete globalThis.sessionStorage
  }
})

test('#88 : adoption du serveur — confirmation requise, annulation sans effet, puis révision serveur', async () => {
  const values = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  }
  try {
    values.set(DRAFT_CACHE_KEY, JSON.stringify({
      ticketId: 'ticket-1', body: 'texte local A', baseRevision: 4, revision: 4, clean: false,
    }))
    const modular = fullModular('en')
    modular.draft = draftServerB(5)
    const calls = []
    const actions = {
      save: (body, context) => calls.push({ body, context }),
      clear: (context) => calls.push({ clear: context }),
    }
    const { client, desk, queue, nodes } = renderModular(modular, { actions, sessionStorage: globalThis.sessionStorage })
    let current = nodes
    const draftInput = (tree) => tree.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
    const rerender = () => walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))

    // La file du harnais est positionnelle : l'étendre au-delà de sa longueur crée des
    // trous qui ne rejouent plus les initializers. On découvre le slot du conflit via
    // « Garder le texte local », puis on remplit explicitement le bloc brouillon avec les
    // valeurs du premier rendu (ordre des hooks : value, error, busy, conflict, baseRevision).
    client.resetStateCalls()
    button(current, 'Garder le texte local').props.onClick()
    const conflictSlot = client.stateCalls().at(-1).index
    const conflictValue = { localText: 'texte local A', localRevision: 4, serverText: 'serveur B', serverRevision: 5 }
    const rootSlots = deskQueue().length
    queue[rootSlots] = 'all'
    queue[rootSlots + 1] = null
    queue[conflictSlot - 3] = 'texte local A'
    queue[conflictSlot - 2] = null
    queue[conflictSlot - 1] = false
    queue[conflictSlot] = conflictValue
    queue[conflictSlot + 1] = 4
    current = rerender()
    assert.equal(draftInput(current).props.value, 'texte local A', 'le bloc brouillon est bien reconstruit dans la file')
    assert.ok(flatText(current).includes('Conflit de brouillon'), 'le conflit est reconstruit dans la file')

    // 1) Annulation : ouvrir la confirmation puis annuler — le conflit reste intact.
    client.resetStateCalls()
    button(current, 'Adopter la version serveur').props.onClick()
    const opened = client.stateCalls().at(-1)
    queue[opened.index] = true
    current = rerender()
    client.resetStateCalls()
    button(current, 'Annuler').props.onClick()
    const cancelled = client.stateCalls().at(-1)
    queue[cancelled.index] = cancelled.next
    current = rerender()
    assert.ok(flatText(current).includes('Conflit de brouillon'), 'l’annulation de la confirmation ne lève pas le conflit')
    assert.equal(button(current, 'Enregistrer le brouillon').props.disabled, true, 'l’annulation ne débloque pas l’enregistrement')

    // 2) Confirmation explicite : la version serveur s’affiche, le conflit tombe.
    client.resetStateCalls()
    button(current, 'Adopter la version serveur').props.onClick()
    const opened2 = client.stateCalls().at(-1)
    queue[opened2.index] = true
    current = rerender()
    client.resetStateCalls()
    await button(current, 'Adopter').props.onClick()
    for (const call of client.stateCalls()) queue[call.index] = call.next
    // Le conflit résolu : le bandeau (et ses 2 slots) disparaît de l'arbre — on raccourcit
    // la file au dernier slot encore monté, sinon la vérification de position du harnais
    // signale des slots en trop.
    queue.length = conflictSlot + 2
    current = rerender()
    assert.equal(draftInput(current).props.value, 'serveur B', 'adopter le serveur affiche la version serveur')
    assert.ok(!flatText(current).includes('Conflit de brouillon'), 'le conflit est levé après adoption')

    // 3) Une modification post-adoption s’enregistre sur la révision serveur (5).
    draftInput(current).props.onChange({ target: { value: 'texte corrigé' } })
    const edited = client.stateCalls().at(-1)
    queue[edited.index] = 'texte corrigé'
    current = rerender()
    await enabledButton(current, 'Enregistrer le brouillon').props.onClick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].context.revision, 5, 'après adoption, la révision de base est celle du serveur')
  } finally {
    delete globalThis.sessionStorage
  }
})

test('SuperagentPage partagé : branche la page globale à gauche, le corps/titre de la colonne droite et la definition de la page d’accueil', () => {
  const { calls, services } = navigationFixture()
  const client = loadClient({ services })
  const main = registered(client, 'main', GLOBAL_PANEL_ID)
  const sidebar = registered(client, 'sidebar.panellist', GLOBAL_PANEL_ID)
  const body = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const title = registered(client, 'sidebar.right.pane.tab.title', RIGHT_TAB_ID)
  registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  assert.equal(sidebar.opts.label(), 'SuperAgent')

  const globalTree = main.Component({})
  const sessionTree = body.Component({ sessionId: 'session-a' })
  assert.equal(globalTree.type, sessionTree.type, 'Les deux conteneurs doivent réutiliser le même SuperagentPage')
  assert.equal(globalTree.type.name, 'SuperagentPage')
  assert.equal(globalTree.props.scope, 'global')
  assert.equal(sessionTree.props.scope, 'session')
  assert.equal(sessionTree.props.sessionId, 'session-a')
  assert.ok(title.Component, 'Le titre de la colonne droite doit être enregistré avec la même clé que le corps')

  assert.equal(calls.definitions.length, 1)
  const definition = calls.definitions[0]
  assert.equal(definition.id, RIGHT_TAB_ID)
  assert.equal(definition.kind, RIGHT_TAB_KIND)
  assert.equal(definition.priority, 'builtin')
  assert.equal(definition.guide.length, 1)
  assert.equal(definition.guide[0].id, 'session-superagent')
  assert.equal(definition.guide[0].title(), 'SuperAgent')
  assert.equal(typeof definition.guide[0].icon, 'function')
  assert.match(definition.guide[0].description(), /tickets.*envois.*brouillons/)
})

test('L’en-tête de session et le Dock/Orbit n’ouvrent la colonne droite du sessionId courant que par kind', async () => {
  const { calls, services } = navigationFixture()
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const headerNodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const headerButton = headerNodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.ok(headerButton)
  assert.equal(flatText(headerNodes).includes('SuperAgent'), false, 'L’utilitaire d’en-tête ne rend qu’une icône ; le texte reste dans aria-label/title')
  await headerButton.props.onClick()

  const orbit = registered(client, 'conversation.composer.dock', 'session-superagent-orbit')
  const orbitNodes = walk(client.render(orbit, [[watcher('a/b', { sessionId: 'session-a' })], null, false, null, 'SuperAgent'], { sessionId: 'session-a' }))
  const trigger = orbitNodes.find((node) => node.type === 'button' && String(node.props.className).includes('sa-orbit-trigger'))
  assert.ok(trigger)
  await trigger.props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND], [RIGHT_TAB_KIND]])
  assert.equal(calls.openTab.flat().some((value) => String(value).includes('sidebar://')), false)
})

test('L’en-tête de session s’abonne à sidebarRight.view ; après pressed, un second clic fait hide/toggle sur l’onglet de même kind de la Session courante', async () => {
  const { calls, services, tabs } = navigationFixture()
  tabs.push({ id: 'other-kind', sessionId: 'session-a', kind: 'other', visible: true })
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const renderHeader = (visible) => walk(client.render(header, [null, visible], { sessionId: 'session-a' }))
  const headerButton = (nodes) => nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')

  let nodes = renderHeader(false)
  assert.equal(headerButton(nodes).props['aria-pressed'], false)
  const cleanups = client.runEffects()
  assert.equal(cleanups.length, 1, 'Quand les capacités sont complètes, il faut vraiment s’abonner à sidebarRight.view')
  await headerButton(nodes).props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND]])
  assert.ok(client.stateCalls().some((call) => call.index === 1 && call.next === true), 'Après publication de view, pressed doit se synchroniser')

  nodes = renderHeader(true)
  assert.equal(headerButton(nodes).props['aria-pressed'], true)
  await headerButton(nodes).props.onClick()
  assert.deepEqual(calls.hide, ['session-tab'], 'Ne pas cacher un autre kind ou une autre Session')
  assert.equal(calls.openTab.length, 1, 'Le second clic est un hide, pas un open de plus')

  nodes = renderHeader(false)
  await headerButton(nodes).props.onClick()
  assert.equal(calls.openTab.length, 2, 'Après hide, un nouveau clic rétablit open/reveal')
  for (const cleanup of cleanups) cleanup()
})

// Issue #153 : l’état annoncé (aria-pressed) de l’entrée d’en-tête suit le signal natif
// de visibilité de l'onglet (useTabInfo().tab.visible), par session — ni la dernière
// action, ni l'inventaire des onglets. Le banc ne re-rend pas sur changement d'état :
// on publie le signal via le corps de l'onglet, puis on monte l'entrée d'en-tête (son
// état initial dérive du signal).
test('#153 : ouverture depuis l’hôte — le signal natif l’emporte sur l’inventaire', () => {
  const { services, tabs } = navigationFixture()
  // L'inventaire sidebarRight ne liste PAS encore l'onglet (commande hôte qui ouvre le
  // volet) — le signal natif, lui, dit « visible ». L'annoncé doit suivre le signal.
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const rightTab = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const pressedOf = (sessionId) => {
    const nodes = walk(client.render(header, [null], { sessionId }))
    const button = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
    assert.ok(button, 'entrée d\'en-tête présente')
    return button.props['aria-pressed']
  }
  assert.equal(pressedOf('session-a'), false, 'avant ouverture : pas d\'annoncé')
  const snap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] } }
  const renderBody = (visible) => {
    walk(client.render(rightTab, deskQueue(snap), { sessionId: 'session-a', useTabInfo: () => ({ tab: { visible } }) }))
    client.runEffects()
  }
  renderBody(true)
  assert.equal(pressedOf('session-a'), true, 'ouverture depuis l\'hôte : le signal natif est annoncé')
  assert.equal(tabs.some((tab) => tab.sessionId === 'session-a' && tab.kind === RIGHT_TAB_KIND), false,
    'l\'inventaire sidebarRight ne liste toujours pas l\'onglet')
})

test('#153 : repli et réouverture — le signal natif suit chaque changement, l’inventaire périmé ne compte plus', () => {
  const { services, tabs } = navigationFixture()
  // Inventaire « visible » figé : c'est exactement le cas de la commande hôte qui replie
  // le volet sans changer l'inventaire des onglets.
  tabs.push({ id: 'session-tab', sessionId: 'session-a', kind: RIGHT_TAB_KIND, visible: true })
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const rightTab = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const pressedOf = (sessionId) => walk(client.render(header, [null], { sessionId }))
    .find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session').props['aria-pressed']
  const snap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] } }
  const renderBody = (visible) => {
    walk(client.render(rightTab, deskQueue(snap), { sessionId: 'session-a', useTabInfo: () => ({ tab: { visible } }) }))
    client.runEffects()
  }
  renderBody(true)
  assert.equal(pressedOf('session-a'), true, 'onglet visible : annoncé ouvert')
  renderBody(false)
  assert.equal(pressedOf('session-a'), false, 'volet replié (inventaire périmé à visible:true) : annoncé fermé')
  renderBody(true)
  assert.equal(pressedOf('session-a'), true, 'réouverture : annoncé ouvert')
})

test('#153 : autre onglet et isolation des sessions — un signal ne fuite jamais dans une autre session', () => {
  const { services } = navigationFixture()
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const rightTab = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const pressedOf = (sessionId) => walk(client.render(header, [null], { sessionId }))
    .find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session').props['aria-pressed']
  const snap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] } }
  // Session A : l'utilisateur change d'onglet — celui de SuperAgent n'est plus visible.
  walk(client.render(rightTab, deskQueue(snap), { sessionId: 'session-a', useTabInfo: () => ({ tab: { visible: false } }) }))
  client.runEffects()
  assert.equal(pressedOf('session-a'), false, 'autre onglet actif : SuperAgent annoncé fermé')
  // Session B : jamais montée — aucun signal, aucun inventaire : fermé, sans fuite de A.
  assert.equal(pressedOf('session-b'), false, 'isolation des sessions : pas de fuite du signal de A')
  // La session A redevient visible : son propre signal revient, B reste fermé.
  walk(client.render(rightTab, deskQueue(snap), { sessionId: 'session-a', useTabInfo: () => ({ tab: { visible: true } }) }))
  client.runEffects()
  assert.equal(pressedOf('session-a'), true, 'session A redevient visible')
  assert.equal(pressedOf('session-b'), false, 'session B toujours fermée')
})

test('Quand les capacités sidebarRight.view/tabsIn/hide manquent, l’en-tête reste explicitement en open-only', async () => {
  const { calls, services } = navigationFixture()
  services.sidebarRight = { openTab: (...args) => { calls.openTab.push(args) } }
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props['aria-pressed'], false)
  assert.equal(trigger.props.disabled, false)
  assert.equal(client.runEffects().length, 0, 'Sans view.subscribe, ne pas simuler d’abonnement de visibilité')
  await trigger.props.onClick()
  await trigger.props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND], [RIGHT_TAB_KIND]])
  assert.deepEqual(calls.hide, [])
})

test('Quand sidebarRightTabs.register manque, l’en-tête est désactivé et explique que la definition n’est pas enregistrée', () => {
  const { services } = navigationFixture()
  delete services.sidebarRightTabs
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, true)
  assert.match(trigger.props.title, /DSH ne permet pas d’ajouter un onglet au volet droit/)
})

test('Quand les services de l’hôte sont prêts après le plugin, l’en-tête peut quand même s’accrocher (cause racine du « service inexistant » de sidebarRight sur machine réelle)', () => {
  const { services } = navigationFixture()
  // Au moment de apply, l’hôte n’a encore aucun service — c’est cet ordre au premier chargement sur machine réelle.
  const live = {}
  const client = loadClient({ services: live, deferInject: true })
  assert.equal(client.registrations.some((r) => r.opts.id === 'session-superagent-current'), false,
    'Quand tous les services manquent, l’en-tête ne doit pas être enregistré')
  // L’hôte devient ensuite prêt ; Cordis déclenche les rappels ctx.inject
  Object.assign(live, services)
  assert.equal(client.flushInjects(), 3, 'Les trois groupes de dépendances (sidebarRightTabs / sidebarRight / layout) doivent chacun déclencher leur inject')
  const header = client.registrations.find((r) => r.opts.id === 'session-superagent-current')
  assert.ok(header, 'Après que les services sont prêts, l’entrée d’en-tête doit être rebranchée')
  const tree = client.render(header, [null, false], { sessionId: 'session-a' })
  const trigger = walk(tree).find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.ok(trigger, 'Le bouton d’en-tête doit être rendu')
  assert.equal(trigger.props.disabled, false, 'Une fois sidebarRight obtenu, ne plus afficher désactivé')
})

test('Quand sidebarRightTabs de l’hôte est prêt après apply, la definition de la colonne droite doit être ré-enregistrée ; cliquer sur l’en-tête ne donne plus « no tab type registered »', async () => {
  const { calls, services } = navigationFixture()
  // Au moment de apply, l’hôte n’a encore aucun service — c’est cet ordre au premier chargement sur machine réelle.
  const live = {}
  const client = loadClient({ services: live, deferInject: true })
  Object.assign(live, services)
  assert.equal(client.flushInjects(), 3, 'Les inject des trois groupes de dépendances doivent tous se déclencher')

  assert.equal(calls.definitions.length, 1, 'Après que les services sont prêts, la definition de la colonne droite doit être ré-enregistrée')
  assert.equal(calls.definitions[0].id, RIGHT_TAB_ID)
  assert.equal(calls.definitions[0].kind, RIGHT_TAB_KIND)
  assert.ok(client.liveRegistrations().some((item) => item.opts.name === 'sidebar.right.pane.tab'
    && item.opts.key === RIGHT_TAB_ID), 'Après que les services sont prêts, le corps de la colonne droite doit être rebranché')
  assert.ok(client.liveRegistrations().some((item) => item.opts.name === 'sidebar.right.pane.tab.title'
    && item.opts.key === RIGHT_TAB_ID), 'Après que les services sont prêts, le titre de la colonne droite doit être rebranché')

  const header = client.registrations.find((item) => item.opts.id === 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, false)
  await trigger.props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND]], 'Après ré-enregistrement, le clic doit vraiment ouvrir la colonne droite')
  assert.equal(client.stateCalls().some((call) => call.index === 0 && typeof call.next === 'string'), false,
    'Ne pas rendre « Échec du changement de volet »')
})

test('Quand l’enregistrement de la definition échoue, l’en-tête reste désactivé et donne la vraie raison, sans simuler un clic possible', () => {
  const { services } = navigationFixture()
  services.sidebarRightTabs = {
    register() { throw new Error('sidebarRight: tab type id "test/duplicate" is already registered') },
    get: () => undefined,
    entries: () => [],
  }
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, true)
  assert.equal(trigger.props.title,
    'Impossible d’ajouter SuperAgent au panneau droit : sidebarRight: tab type id "test/duplicate" is already registered',
    'Un échec d’enregistrement doit afficher la vraie raison, pas seulement « pas encore enregistré »')
  assert.equal(typeof trigger.props.onClick, 'function')
})

test('Même si le service sessions n’arrive jamais, la definition de la colonne droite doit être enregistrée (l’enregistrement ne doit pas être lié à sessions)', async () => {
  const { calls, services } = navigationFixture()
  const live = {}
  const client = loadClient({ services: live, deferInject: true })
  Object.assign(live, services)
  delete live.sessions
  assert.ok(client.flushInjects() > 0, 'sidebarRight/sidebarRightTabs sont prêts : les inject correspondants doivent se déclencher')
  assert.equal(calls.definitions.length, 1, 'L’absence de sessions ne doit pas pénaliser l’enregistrement de la definition de la colonne droite')
  const header = client.registrations.find((item) => item.opts.id === 'session-superagent-current')
  assert.ok(header, 'Même sans sessions, l’en-tête doit s’accrocher (il n’a besoin que de sidebarRight)')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, false)
  await trigger.props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND]])
})

test('Quand sidebarRight arrive après sidebarRightTabs, l’en-tête doit devenir utilisable ; l’ordre des dépendances ne doit pas le désactiver pour toujours', async () => {
  const { calls, services } = navigationFixture()
  const live = { sidebarRightTabs: services.sidebarRightTabs }
  const client = loadClient({ services: live, deferInject: true })
  assert.equal(client.flushInjects(), 1, 'Quand seul sidebarRightTabs est prêt, seul son groupe se déclenche')
  // À ce stade la definition est enregistrée, mais sidebarRight n’est pas encore arrivé : l’en-tête peut s’accrocher et doit dire clairement ce qui manque (pas simuler la disponibilité).
  const early = client.registrations.find((item) => item.opts.id === 'session-superagent-current')
  if (early) {
    const earlyTrigger = walk(client.render(early, [null, false], { sessionId: 'session-a' }))
      .find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
    assert.equal(earlyTrigger.props.disabled, true, 'Tant que sidebarRight n’est pas prêt, ne pas afficher disponible')
    assert.match(earlyTrigger.props.title, /le volet droit de DSH est indisponible/)
  }
  // L’hôte complète ensuite sidebarRight — la definition est déjà enregistrée, l’en-tête doit devenir disponible.
  live.sidebarRight = services.sidebarRight
  live.layout = services.layout
  live.sessions = services.sessions
  assert.ok(client.flushInjects() > 0)
  const header = client.registrations.find((item) => item.opts.id === 'session-superagent-current')
  assert.ok(header, 'Après que sidebarRight est prêt, l’en-tête doit être rebranché')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, false, 'L’arrivée tardive de sidebarRight ne doit pas désactiver pour toujours')
  assert.equal(trigger.props.title, 'SuperAgent de cette session')
  await trigger.props.onClick()
  assert.deepEqual(calls.openTab, [[RIGHT_TAB_KIND]])
})

test('Quand l’instance registry de l’hôte est reconstruite, il faut ré-enregistrer ; un cleanup local ne doit pas faire perdre la colonne droite pour toujours', async () => {
  const { calls, services } = navigationFixture()
  const live = {}
  const client = loadClient({ services: live, deferInject: true })
  Object.assign(live, services)
  client.flushInjects()
  assert.equal(calls.definitions.length, 1)

  // HMR de l’hôte : le service est remplacé par un nouveau registry vide ; les anciens enregistrements disparaissent avec l’ancien ctx.
  const rebuilt = rightTabRegistry(calls)
  live.sidebarRightTabs = rebuilt
  assert.ok(client.replayInjects() > 0, 'Quand les dépendances sont reconstruites, Cordis rejoue les rappels inject')
  assert.equal(rebuilt.get(RIGHT_TAB_KIND)?.id, RIGHT_TAB_ID, 'La definition doit être enregistrée dans le nouveau registry')

  const header = client.registrations.find((item) => item.opts.id === 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, false)
})

test('Quand un autre plugin occupe le même kind, l’en-tête doit être désactivé ; on ne doit pas pouvoir ouvrir l’onglet d’un autre', async () => {
  const { services, registry } = navigationFixture()
  registry.seed({ id: 'other/plugin', kind: RIGHT_TAB_KIND, priority: 'extension', title: () => 'Autre onglet' })
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const nodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(trigger.props.disabled, true, 'Quand le kind n’est pas notre definition dans le registry, il ne faut pas le compter comme disponible')
  assert.match(trigger.props.title, /other\/plugin l’utilise déjà/, 'Il faut dire qui occupe, au lieu de vaguely dire « non enregistré »')
  assert.equal(registry.get(RIGHT_TAB_KIND)?.id, 'other/plugin', 'Prémisse de la fixture : c’est nous qui sommes shadowés')
})

test('Quand la definition n’est pas enregistrée, l’entrée Dock ne doit pas déclencher d’erreur hôte ; la raison de dégradation doit être visible', async () => {
  const { services } = navigationFixture()
  services.sidebarRightTabs = {
    register() { throw new Error('sidebarRight: tab type id "test/duplicate" is already registered') },
    get: () => undefined,
    entries: () => [],
  }
  const client = loadClient({ services })
  const orbit = registered(client, 'conversation.composer.dock', 'session-superagent-orbit')
  const nodes = walk(client.render(orbit, [[], null, true, { x: 320, y: 640 }, 'SuperAgent'], { sessionId: 'session-a' }))
  const trigger = nodes.find((node) => node.type === 'button' && String(node.props.className).includes('sa-orbit-trigger'))
  assert.ok(trigger)
  await trigger.props.onClick()
  const errors = client.stateCalls().filter((call) => call.index === 1 && typeof call.next === 'string')
  assert.equal(errors.some((call) => /no tab type is registered/.test(call.next)), false,
    'Le Dock ne doit pas prendre une erreur interne de l’hôte pour un message utilisateur (et de toute façon elle est invisible tant que la couche n’est pas ouverte)')
  assert.match(flatText(nodes), /Le menu reste disponible/)
})

test('Quand layout est prêt après apply, la page globale de gauche et l’entrée de marque doivent être rebranchées', () => {
  const { services } = navigationFixture()
  const live = { sidebarRight: services.sidebarRight, sidebarRightTabs: services.sidebarRightTabs }
  const client = loadClient({ services: live, deferInject: true })
  assert.equal(client.registrations.some((item) => item.opts.name === 'main'), false)
  live.layout = services.layout
  live.sessions = services.sessions
  assert.ok(client.flushInjects() > 0)
  assert.ok(registered(client, 'main', GLOBAL_PANEL_ID), 'Après que layout est prêt, la page globale de gauche doit être rebranchée')
  assert.ok(registered(client, 'sidebar.panellist', GLOBAL_PANEL_ID), 'Après que layout est prêt, l’entrée de marque doit être rebranchée')
})

test('L’icône d’en-tête est le croquis de baleine officiel et n’emprunte plus la variante toolbar avec fond', () => {
  const { services } = navigationFixture()
  const Tooltip = function HostTooltip() {}
  const Button = function HostButton() {}
  const client = loadClient({ services, primitives: { Tooltip, Button } })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const tree = client.render(header, [null, false], { sessionId: 'session-a' })
  const trigger = tree.props.children[0].props.children[0]
  // L’entrée d’en-tête du Forge officiel ne passe pas de variant : seul ghost par défaut n’a pas de fond ; toolbar ajoute un bloc de remplissage.
  assert.equal(trigger.props.variant, 'ghost', 'Plus de toolbar (sur machine réelle, c’est ce fond foncé)')
  assert.equal(trigger.props.className, 'dt-header-entry dt-header-entry-host')
  const icon = trigger.props.icon
  // L’icône d’entrée est SuperagentNavIcon avec une couche ; à l’intérieur, il faut la baleine de marque, pas l’ancien anneau orbital.
  assert.equal(icon.type.name, 'SuperagentNavIcon')
  const nodes = walk(icon)
  const svg = nodes.find((node) => node.type === 'svg')
  assert.equal(svg.props.viewBox, '0 0 50 50', 'Viewport whale officiel')
  const path = nodes.find((node) => node.type === 'path')
  assert.equal(path.props.fill, 'none', 'Le croquis n’est pas rempli')
  assert.equal(path.props.stroke, 'currentColor', 'La couleur suit la couleur du texte du thème')
  assert.ok(String(path.props.d).length > 2000, 'C’est bien le path whale officiel lui-même')
  // On ne garde que le contour principal et la nageoire caudale : les segments œil(301) et texture abdominale(673) sont retirés pour rester nets à 16px.
  assert.equal(String(path.props.d).match(/[Mm]/g).length, 2, 'Après simplification, il ne reste que deux sous-chemins')
  // L’anneau de statut reste à l’intérieur du panneau : la baleine de l’entrée n’a pas elle-même de point satellite.
  assert.equal(nodes.filter((node) => node.type === 'circle').length, 0)
})

test('L’en-tête réutilise d’abord le Tooltip officiel ; il ne retombe sur le title natif que si la primitive manque', () => {
  const { services } = navigationFixture()
  const Tooltip = function HostTooltip() {}
  const Button = function HostButton() {}
  const client = loadClient({ services, primitives: { Tooltip, Button } })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const tree = client.render(header, [null, false], { sessionId: 'session-a' })
  const tooltip = tree.props.children[0]
  assert.equal(tooltip.type, Tooltip)
  assert.equal(tooltip.props.label, 'SuperAgent de cette session')
  assert.equal(tooltip.props.side, 'bottom')
  assert.equal(tooltip.props.openOnClick, true)
  const trigger = tooltip.props.children[0]
  assert.equal(trigger.props['aria-pressed'], false)
  assert.equal(trigger.props.title, undefined, 'Le chemin Tooltip officiel ne répète plus le title natif')

  const fallback = loadClient({ services })
  const fallbackHeader = registered(fallback, 'conversation.session.header.utilities', 'session-superagent-current')
  const fallbackNodes = walk(fallback.render(fallbackHeader, [null, false], { sessionId: 'session-a' }))
  const fallbackTrigger = fallbackNodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(fallbackTrigger.props.title, 'SuperAgent de cette session')

  const withoutButton = loadClient({ services, primitives: { Tooltip } })
  const withoutButtonHeader = registered(withoutButton, 'conversation.session.header.utilities', 'session-superagent-current')
  const withoutButtonNodes = walk(withoutButton.render(withoutButtonHeader, [null, false], { sessionId: 'session-a' }))
  const withoutButtonTrigger = withoutButtonNodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(withoutButtonTrigger.props.title, 'SuperAgent de cette session', 'Avec seulement Tooltip et sans Button forwardRef, le repli doit être explicite')
})

test('Quand les services de l’hôte manquent, le menu explique le repli sans annoncer un défaut de lecture', () => {
  const { services } = navigationFixture()
  delete services.sidebarRight
  delete services.sidebarRightTabs
  const client = loadClient({ services })
  const header = registered(client, 'conversation.session.header.utilities', 'session-superagent-current')
  const headerNodes = walk(client.render(header, [null, false], { sessionId: 'session-a' }))
  const headerButton = headerNodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'SuperAgent de cette session')
  assert.equal(headerButton.props.disabled, true)
  assert.match(headerButton.props.title, /le volet droit de DSH est indisponible/)

  const orbit = registered(client, 'conversation.composer.dock', 'session-superagent-orbit')
  const nodes = walk(client.render(orbit, [[], null, true, { x: 200, y: 400 }, 'SuperAgent']))
  assert.ok(flatText(nodes).includes('Le volet droit de DSH est indisponible. Le menu reste disponible.'))
  assert.doesNotMatch(flatText(nodes), /peut être périmée/)
  assert.ok(registered(client, 'main', GLOBAL_PANEL_ID), 'L’absence du service de colonne droite ne doit pas pénaliser la page globale de gauche')
})

test('Le menu signale une liste potentiellement périmée avant les actions si la lecture a échoué', () => {
  const { services } = navigationFixture()
  const client = loadClient({ services })
  const orbit = registered(client, 'conversation.composer.dock', 'session-superagent-orbit')
  const rows = [watcher('atelier/projet', { sessionId: 'session-a' })]
  for (const error of ['Échec de la lecture : indisponible', 'Enregistrement effectué. L’actualisation de la liste a échoué : indisponible']) {
    const nodes = walk(client.render(orbit, [rows, error, true, { x: 200, y: 400 }, 'SuperAgent'], { sessionId: 'session-a' }))
    const text = flatText(nodes)
    assert.ok(text.includes('La liste peut être périmée.'))
    assert.ok(text.indexOf('La liste peut être périmée.') < text.indexOf('atelier/projet'))
  }
})

test('L’ancien enregistrement de la colonne centrale a été supprimé ; le renommage de la marque ré-enregistre quand même la definition et le titre de la colonne droite', () => {
  const { calls, services } = navigationFixture()
  const values = new Map()
  const localStorage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  }
  const client = loadClient({ services, localStorage })
  assert.equal(client.registrations.some((item) => item.opts.name === 'conversation.view'), false)
  assert.equal(calls.definitions.length, 1)

  localStorage.setItem('dsh-session-superagent.tab-name', 'Hibou')
  assert.equal(client.dispatchWindowEvent('storage', { key: 'dsh-session-superagent.tab-name', newValue: 'Hibou' }), 1)
  assert.equal(calls.definitions.length, 2, 'La definition doit d’abord être libérée puis ré-enregistrée')
  assert.equal(calls.definitions.at(-1).title(), 'Hibou')
  assert.equal(calls.definitions.at(-1).guide[0].title(), 'Hibou')
  const title = client.liveRegistrations().find((item) => item.opts.name === 'sidebar.right.pane.tab.title'
    && item.opts.key === RIGHT_TAB_ID)
  assert.ok(flatText(walk(client.render(title, []))).includes('Hibou'))
  assert.ok(registered(client, 'main', GLOBAL_PANEL_ID))
  assert.ok(registered(client, 'conversation.composer.dock', 'session-superagent-orbit'))
})

test('Les lectures globale/session sont explicitement séparées ; quand la colonne droite n’a pas de sessionId, elle ne retombe pas sur la lecture globale', async () => {
  const reads = []
  const { services } = navigationFixture()
  const client = loadClient({
    services,
    fetch: async (url) => {
      reads.push(String(url))
      return jsonResponse({ watchers: [], credentials: {}, modular: null })
    },
  })
  const main = registered(client, 'main', GLOBAL_PANEL_ID)
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const loading = () => deskQueue({ loading: true, error: null, body: null })

  let nodes = walk(client.render(main, loading()))
  await button(nodes, 'Actualiser').props.onClick()
  assert.deepEqual(reads.splice(0).filter((url) => url.includes('/state')), ['/session-superagent/state?scope=global'])

  nodes = walk(client.render(right, loading(), { sessionId: 'session-a' }))
  await button(nodes, 'Actualiser').props.onClick()
  assert.deepEqual(reads.splice(0).filter((url) => url.includes('/state')), ['/session-superagent/state?sessionId=session-a'])

  nodes = walk(client.render(right, loading()))
  assert.ok(flatText(nodes).includes('DSH n’a pas fourni l’identifiant de la session. Aucune donnée globale n’a été lue et aucune modification n’a été envoyée.'))
  client.runEffects()
  assert.equal(reads.some((url) => url.includes('/state')), false, 'Sans sessionId, ne pas lire l’état global via discoverBase ou load')
})

test('Les écritures Ticket/Outbox/draft intégrées à la colonne droite de session portent toutes le sessionId courant', async () => {
  const writes = []
  const modular = { ...fullModular(), actions: true }
  const { services } = navigationFixture()
  const client = loadClient({
    services,
    fetch: async (url, init = {}) => {
      if (String(init.method || '').toUpperCase() === 'POST') writes.push({ url: String(url), body: JSON.parse(init.body || '{}') })
      return jsonResponse({ watchers: [], credentials: {}, modular })
    },
  })
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const queue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular')
  const nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  await enabledButton(nodes, 'Reprendre').props.onClick()
  await button(nodes, 'Envoyer les messages en attente').props.onClick()
  await button(nodes, 'Enregistrer le brouillon').props.onClick()
  await button(nodes, 'Vider le brouillon').props.onClick()

  assert.deepEqual(writes.map((write) => write.url), [
    '/session-superagent/tickets', '/session-superagent/outbox',
    '/session-superagent/draft', '/session-superagent/draft',
  ])
  for (const write of writes) assert.equal(write.body.sessionId, 'session-a', write.url + ' sessionId manquant')
  assert.equal(writes.some((write) => write.body.action === 'pause-processing'), false, 'La page de session ne doit pas émettre de pause-processing global')
})

test('La page globale réutilise le catalog sessions pour choisir la cible de création ; le sessionId n’entre que dans la requête de création', async () => {
  const writes = []
  const reads = []
  const { services } = navigationFixture()
  const client = loadClient({
    services,
    fetch: async (url, init = {}) => {
      if (String(init.method || '').toUpperCase() === 'POST') writes.push({ url: String(url), body: JSON.parse(init.body || '{}') })
      else reads.push(String(url))
      return jsonResponse({ watchers: [], credentials: {}, modular: null })
    },
  })
  const main = registered(client, 'main', GLOBAL_PANEL_ID)
  const snap = { loading: false, error: null, body: { credentials: {}, watchers: [], modular: null } }
  const queue = deskQueue(snap, null, {}, 'trigger')
  queue[3] = { ...queue[3], repo: 'acme/new' }
  let nodes = walk(client.render(main, queue))
  const target = nodes.find((node) => node.type === 'select' && node.props['aria-label'] === 'Session cible')
  assert.ok(target)
  target.props.onChange({ target: { value: 'session-a' } })
  const changed = client.stateCalls().at(-1)
  assert.equal(changed.index, 3, 'La sélection de cible réutilise le form hook existant, sans insérer de nouveau hook positionnel')
  queue[3] = changed.next

  nodes = walk(client.render(main, queue))
  const submit = button(nodes, 'Ajouter à la session sélectionnée')
  assert.equal(queue[3].createSessionId, 'session-a')
  assert.equal(submit.props.disabled, false)
  await submit.props.onClick({ preventDefault() {} })
  const created = writes.find((write) => write.url === '/session-superagent/watch')
  assert.ok(created, JSON.stringify(writes))
  assert.equal(created.body.sessionId, 'session-a')
  assert.equal(created.body.repo, 'acme/new')
  assert.ok(reads.includes('/session-superagent/state?scope=global'))
  assert.equal(reads.some((url) => url.includes('sessionId=session-a')), false, 'Une lecture globale ne doit pas être transformée en scope session par la cible de création')
})

test('Quand la création globale n’a pas de catalog sessions, elle affiche la vraie erreur et ne simule pas un état créable', async () => {
  const writes = []
  const { services } = navigationFixture()
  delete services.sessions
  const client = loadClient({
    services,
    fetch: async (url, init = {}) => {
      if (String(init.method || '').toUpperCase() === 'POST') writes.push(String(url))
      return jsonResponse({ watchers: [], credentials: {}, modular: null })
    },
  })
  const main = registered(client, 'main', GLOBAL_PANEL_ID)
  const snap = { loading: false, error: null, body: { credentials: {}, watchers: [], modular: null } }
  const queue = deskQueue(snap, null, {}, 'trigger')
  queue[3] = { ...queue[3], repo: 'acme/new' }
  const nodes = walk(client.render(main, queue))
  assert.ok(flatText(nodes).includes('Le catalogue des sessions de DSH est indisponible. Impossible de choisir une session cible.'))
  const target = nodes.find((node) => node.type === 'select' && node.props['aria-label'] === 'Session cible')
  assert.equal(target.props.disabled, true)
  const submit = button(nodes, 'Choisir la session cible')
  assert.equal(submit.props.disabled, true)
  await submit.props.onClick({ preventDefault() {} })
  assert.equal(writes.includes('/session-superagent/watch'), false)
})

// ── Issue 146 : la recherche du panneau s'applique aux tickets de Salles ─────────
//
// Avant correctif, la boîte « Rechercher par dépôt, numéro ou titre » ne filtrait que
// les suivis de Vue d'ensemble : sur l'onglet Salles, une recherche sans correspondance
// laissait tous les tickets affichés. La recherche porte désormais sur le titre, le
// dépôt et le numéro, combinée avec le statut ; le résultat vide est explicite et
// « Effacer la recherche » ou Échap efface la saisie sans changer le statut.
const SEARCH_SLOT = 10 // emplacement de la recherche dans deskQueue (voir panel-harness)
const FILTER_SLOT = () => deskQueue().length // premier hook de ModularView : ticketFilter

function sallesTickets() {
  return [
    ticket('ticket:github:acme/widgets#42', 'open', { title: 'Corriger le panneau étroit' }),
    ticket('ticket:github:acme/widgets#7', 'assigned', { title: 'Beta' }),
    ticket('ticket:gitlab:groupe/projet#12', 'assigned', { title: 'Revue de code du projet' }),
  ]
}

// Texte de la première liste (celle des tickets) — les autres sections du panneau
// (exécution, santé, outbox) affichent aussi des identifiants de tickets et ne
// doivent pas polluer les assertions de filtrage.
function ticketListText(nodes) {
  const list = nodes.find((node) => String(node.props?.className || '').split(' ').includes('dt-list'))
  assert.ok(list, 'la liste des tickets doit être rendue')
  return flatText(walk(list))
}

function renderSalles(locale, search, { tickets, ticketFilter = 'all', pane = false, primitives } = {}) {
  const client = loadClient({ primitives })
  const modular = fullModular(locale)
  if (tickets) {
    modular.records.records = tickets
    modular.records.total = tickets.length
    modular.records.counts = { open: 0, assigned: 0, waiting: 0, ended: 0 }
    for (const row of tickets) if (modular.records.counts[row.status] !== undefined) modular.records.counts[row.status] += 1
    modular.execution.current = tickets.find((row) => row.status === 'assigned') || null
    modular.execution.activeCount = tickets.filter((row) => row.status !== 'ended').length
  }
  const registration = pane
    ? registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
    : registered(client, 'main', GLOBAL_PANEL_ID)
  const snap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], modular } }
  const queue = deskQueue(snap, null, {}, 'modular')
  queue[SEARCH_SLOT] = search
  queue[FILTER_SLOT()] = ticketFilter
  const nodes = walk(client.render(registration, queue, { sessionId: 'session-a' }))
  return { client, nodes, queue }
}

test('Issue 146 : la recherche filtre les tickets de Salles par titre, dépôt et numéro', () => {
  const tickets = sallesTickets()

  // Par titre (insensible à la casse) : « panneau » ne figure dans aucun identifiant —
  // seul le titre du premier ticket porte ce mot, sa ligne doit donc rester.
  const byTitle = renderSalles('fr', 'PANNEAU', { tickets })
  const titleText = ticketListText(byTitle.nodes)
  assert.ok(titleText.includes('ticket:github:acme/widgets#42'), 'le ticket dont le titre correspond doit rester')
  assert.ok(!titleText.includes('ticket:gitlab:groupe/projet#12'), 'les autres tickets doivent disparaître')
  assert.ok(!titleText.includes('ticket:github:acme/widgets#7'), 'les autres tickets doivent disparaître')

  // Par dépôt (extrait de l'identifiant interne ticket:forge:owner/repo#NN).
  const byRepo = renderSalles('fr', 'groupe/projet', { tickets })
  const repoText = ticketListText(byRepo.nodes)
  assert.ok(repoText.includes('ticket:gitlab:groupe/projet#12'), 'le dépôt doit être cherché')
  assert.ok(!repoText.includes('ticket:github:acme/widgets#42'), 'les autres tickets doivent disparaître')

  // Par numéro, avec ou sans #.
  const byNumber = renderSalles('fr', '#42', { tickets })
  const numberText = ticketListText(byNumber.nodes)
  assert.ok(numberText.includes('ticket:github:acme/widgets#42'), 'le numéro doit être cherché')
  assert.ok(!numberText.includes('ticket:gitlab:groupe/projet#12'), 'les autres tickets doivent disparaître')
  const byNumberAlone = renderSalles('fr', '7', { tickets })
  assert.ok(ticketListText(byNumberAlone.nodes).includes('ticket:github:acme/widgets#7'), 'le numéro seul doit marcher aussi')
})

test('Issue 146 : la recherche se combine avec le statut des tickets', () => {
  const tickets = sallesTickets()
  // « widgets » + statut « En cours » : seul le ticket assigned de acme/widgets reste.
  const combined = renderSalles('fr', 'widgets', { tickets, ticketFilter: 'assigned' })
  const text = flatText(combined.nodes)
  assert.ok(text.includes('ticket:github:acme/widgets#7'), 'le ticket assigné correspondant doit rester')
  assert.ok(!text.includes('ticket:github:acme/widgets#42'), 'un ticket open ne doit pas passer le filtre statut')
  assert.ok(!text.includes('ticket:gitlab:groupe/projet#12'), 'un autre dépôt ne doit pas passer la recherche')
  // Recherche sans résultat + statut : l'état vide reste explicite.
  const none = renderSalles('fr', 'impossible-zzz', { tickets, ticketFilter: 'ended' })
  assert.ok(flatText(none.nodes).includes('Aucun ticket ne correspond'), "l'état vide doit être explicite")
})

test('Issue 146 : résultat vide explicite et « Effacer la recherche » sans changer le statut', () => {
  const { client, nodes } = renderSalles('fr', 'zzz-impossible', { tickets: sallesTickets() })
  const text = flatText(nodes)
  assert.ok(text.includes('Aucun ticket ne correspond'), "l'état vide doit être explicite : " + text.slice(0, 300))
  const clear = button(nodes, 'Effacer la recherche')
  client.resetStateCalls()
  clear.props.onClick()
  const calls = client.stateCalls()
  assert.ok(calls.some((call) => call.index === SEARCH_SLOT && call.next === ''), 'la saisie doit être effacée')
  assert.ok(!calls.some((call) => call.index === FILTER_SLOT()), 'le filtre de statut ne doit pas changer')
})

test('Issue 146 : le volet de session a sa recherche visible, Échap efface la saisie', () => {
  const { client, nodes } = renderSalles('fr', '', { tickets: sallesTickets(), pane: true })
  // La barre d'outils globale est masquée dans le volet de session : la recherche de
  // Salles doit exister dans la vue elle-même (avec le filtre d'état, déjà visible).
  const input = nodes.find((node) => node.type === 'input'
    && node.props['aria-label'] === 'Rechercher par dépôt, numéro ou titre' && typeof node.props.onKeyDown === 'function')
  assert.ok(input, 'la recherche de Salles doit être visible dans le volet de session')
  client.resetStateCalls()
  input.props.onChange({ target: { value: 'widgets' } })
  assert.ok(client.stateCalls().some((call) => call.index === SEARCH_SLOT && call.next === 'widgets'), 'la saisie doit alimenter la recherche')
  client.resetStateCalls()
  input.props.onKeyDown({ key: 'Escape' })
  const calls = client.stateCalls()
  assert.ok(calls.some((call) => call.index === SEARCH_SLOT && call.next === ''), 'Échap doit effacer la saisie')
  assert.ok(!calls.some((call) => call.index === FILTER_SLOT()), 'Échap ne doit pas changer le statut')
  // Le filtre d'état de Salles reste visible dans le volet de session.
  const pills = nodes.filter((node) => String(node.props?.className || '').split(' ').includes('dt-pill'))
  assert.ok(pills.length >= 5, "les filtres d'état de Salles doivent rester visibles")
})

test('Issue 146 : recherche de Salles avec primitive DSH simulée puis en repli', () => {
  const tickets = sallesTickets()
  // Primitive Input simulée : la recherche de Salles doit déléguer au composant hôte.
  // Le stub rend un nœud repérable — walk() expanded les composants en les appelant.
  const HostInput = function HostInput(props) { return { type: 'host-input-stub', props } }
  const delegated = renderSalles('fr', 'widgets', { tickets, pane: true, primitives: { Input: HostInput } })
  const hostInputs = delegated.nodes.filter((node) => node.type === 'host-input-stub')
  assert.ok(hostInputs.some((node) => node.props?.['aria-label'] === 'Rechercher par dépôt, numéro ou titre'), 'la recherche doit déléguer à la primitive Input hôte')
  // Repli (pas de primitive) : même filtrage, même contrôle.
  const fallback = renderSalles('fr', 'widgets', { tickets, pane: true })
  assert.ok(flatText(fallback.nodes).includes('ticket:github:acme/widgets#7'), 'le repli doit filtrer pareillement')
  assert.ok(!flatText(fallback.nodes).includes('ticket:gitlab:groupe/projet#12'))
})

test('Issue 146 : un rafraîchissement des données ne ferme pas la fiche ouverte', () => {
  const tickets = sallesTickets()
  const { client, nodes } = renderSalles('fr', '', { tickets })
  // Ouvrir la fiche du ticket #42 (clic sur son bouton). Issue 147 : le texte du bouton
  // est le titre — l'identifiant interne reste disponible via l'attribut title (diagnostic).
  const open = nodes.find((node) => node.type === 'button' && String(node.props?.className || '').split(' ').includes('dt-open')
    && String(node.props?.title || '').includes('acme/widgets#42'))
  assert.ok(open, "le bouton d'ouverture du ticket doit exister")
  open.props.onClick()
  // La sélection est suivie par id interne — pas par le titre ni par la position.
  const selection = client.stateCalls().find((call) => call.index === FILTER_SLOT() + 1)
  assert.ok(selection && selection.next === tickets[0].id, 'la fiche ouverte doit être suivie par id')
  // Rejeu avec des données rafraîchies (titre changé) et la même sélection : la fiche reste ouverte.
  const renamed = tickets.map((row) => (row.id === tickets[0].id ? { ...row, title: 'Nouveau titre' } : row))
  const refreshed = renderSalles('fr', '', { tickets: renamed })
  refreshed.queue[FILTER_SLOT() + 1] = tickets[0].id
  const refreshNodes = walk(refreshed.client.render(registered(refreshed.client, 'main', GLOBAL_PANEL_ID), refreshed.queue, { sessionId: 'session-a' }))
  const refreshText = flatText(refreshNodes)
  assert.ok(refreshText.includes('Retour à la liste des tickets'), 'la fiche ouverte doit rester affichée après rafraîchissement')
  assert.ok(refreshText.includes('ticket:github:acme/widgets#42'), "l'identifiant interne reste disponible dans la fiche (diagnostic)")
})

// ── Issue 147 : le titre de la forge est le libellé principal d'un ticket ─────────
//
// Les boutons exposaient l'identifiant technique ticket:github:…#NN comme texte et
// comme nom accessible. Le titre de la forge (masqué côté serveur) s'affiche d'abord,
// accompagné du dépôt et du numéro ; l'identifiant interne reste disponible pour le
// diagnostic ; les anciens tickets sans titre gardent un repère lisible.
test('Issue 147 : le titre de la forge est le libellé principal dans la liste', () => {
  const tickets = [
    ticket('ticket:github:acme/widgets#42', 'open', { title: 'Corriger le panneau étroit' }),
    ticket('ticket:gitlab:groupe/projet#12', 'assigned', { title: 'Revue de code' }),
  ]
  const { nodes } = renderSalles('fr', '', { tickets })
  const list = ticketListText(nodes)
  assert.ok(list.includes('Corriger le panneau étroit'), 'le titre doit être affiché')
  assert.ok(list.includes('Revue de code'), 'le titre doit être affiché')
  assert.ok(list.includes('acme/widgets#42'), 'le dépôt + numéro doivent accompagner le titre')
  assert.ok(list.includes('groupe/projet#12'), 'le dépôt + numéro doivent accompagner le titre')
  // Le texte du bouton n'est plus l'identifiant technique ; celui-ci reste en title.
  const openButtons = nodes.filter((n) => n.type === 'button' && String(n.props?.className || '').split(' ').includes('dt-open'))
  assert.equal(openButtons.length, 2)
  assert.ok(!openButtons.some((n) => nodeText(n).startsWith('ticket:')), 'le texte du bouton doit être le titre, pas l’identifiant technique')
  assert.ok(openButtons.every((n) => String(n.props.title || '').startsWith('ticket:')), 'l’identifiant interne reste disponible pour le diagnostic')
  // Nom accessible : titre + référence — les homonymes restent distinguables.
  const names = openButtons.map((n) => n.props['aria-label'])
  assert.ok(names.some((name) => name.includes('Corriger le panneau étroit') && name.includes('acme/widgets#42')), 'le nom accessible associe titre et référence')
})

test('Issue 147 : les anciens tickets sans titre gardent un repère lisible', () => {
  // Référence exploitable dans l'identifiant → repère dépôt#numéro.
  const parseable = [ticket('ticket:github:acme/widgets#7', 'open')]
  const listA = ticketListText(renderSalles('fr', '', { tickets: parseable }).nodes)
  assert.ok(listA.includes('acme/widgets#7'), 'repère dépôt#numéro pour les anciens tickets')
  // Ni titre ni référence exploitable → repère ordinal dans la liste.
  const opaque = [ticket('legacy-ticket-x', 'open'), ticket('legacy-ticket-y', 'open')]
  const listB = ticketListText(renderSalles('fr', '', { tickets: opaque }).nodes)
  assert.ok(listB.includes('Ticket 1'), 'repère ordinal 1')
  assert.ok(listB.includes('Ticket 2'), 'repère ordinal 2')
})

test('Issue 147 : le détail affiche le titre, le dépôt, le numéro et l’identifiant interne', () => {
  const tickets = [ticket('ticket:github:acme/widgets#42', 'open', { title: 'Corriger le panneau étroit' })]
  const { client, nodes } = renderSalles('fr', '', { tickets })
  const open = nodes.find((n) => n.type === 'button' && String(n.props?.className || '').split(' ').includes('dt-open'))
  assert.ok(open, 'le bouton d’ouverture doit exister')
  open.props.onClick()
  const selection = client.stateCalls().find((call) => call.index === FILTER_SLOT() + 1)
  assert.ok(selection, 'la sélection doit être enregistrée')
  const refreshed = renderSalles('fr', '', { tickets })
  refreshed.queue[FILTER_SLOT() + 1] = selection.next
  const detailNodes = walk(refreshed.client.render(registered(refreshed.client, 'main', GLOBAL_PANEL_ID), refreshed.queue, { sessionId: 'session-a' }))
  const text = flatText(detailNodes)
  assert.ok(text.includes('Corriger le panneau étroit'), 'le titre d’abord dans le détail')
  assert.ok(text.includes('Fil de discussion'))
  assert.ok(text.includes('Dépôt') && text.includes('acme/widgets'), 'le dépôt dans le détail')
  assert.ok(text.includes('Numéro'), 'le numéro dans le détail')
  assert.ok(text.includes('Identifiant interne') && text.includes('ticket:github:acme/widgets#42'), 'l’identifiant interne reste disponible (diagnostic)')
})

// ── Ce que le serveur calcule, le front doit vraiment l’utiliser ─────────────────────────
// 2.0.79 a ajouté scanStaleTickets et émet staleTickets dans la projection, mais client.js ne l’a jamais lu :
// calculer sans utiliser = ne pas faire. L’utilisateur ne voit rien ; sur le panneau, un Ticket bloqué ressemble à un Ticket en cours.
// Cette assertion fixe « les champs de projection doivent être consommés par le front », pour éviter d’oublier le branchement au prochain champ ajouté.
test('Le panneau doit consommer staleTickets de la projection (le calculer sans l’utiliser revient à ne pas le faire)', async () => {
  const { readFileSync } = await import('node:fs')
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(client.includes('staleTickets'), 'client.js doit lire le champ staleTickets de la projection')
  assert.ok(client.includes('staleById'), 'Il faut construire une table de lookup, sinon chaque ligne fait un scan linéaire')
    assert.ok(client.includes('const stageProps = (status, ticketId)'), 'stageProps doit accepter ticketId pour retrouver les éléments périmés')
  assert.ok(client.includes('staleReason'), 'La raison de périmaturité doit être transmise à l’UI, pas seulement une couleur')
  // Le périmé doit primer sur l’état d’origine : sinon ended masquerait « en réalité bloqué »
  assert.ok(client.includes("stale: true"), 'Le marqueur de périmaturité doit être identifiable en aval')
})

// ── #97 : le tableau de bord des tickets accessible depuis le volet de session ─────────
// Le sélecteur d'onglets est masqué dans le volet de session (314 px) et la vue
// modulaire n'avait aucun point d'entrée : seule la vue d'ensemble était montée.
// Un sélecteur compact donne accès aux cinq rubriques annoncées, sans changer de
// session ; la saisie locale survit entre rubriques et le retour depuis un ticket
// reprend le focus sur sa ligne si elle est encore là.

test('#97 : le volet de session donne accès au tableau de bord des tickets par un sélecteur compact', () => {
  const modular = fullModular()
  const client = loadClient()
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const queue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular:records')
  const nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const group = nodes.find((node) => node.props && node.props.role === 'group' && node.props['aria-label'] === 'Vues de la session')
  assert.ok(group, 'sélecteur compact introuvable dans le volet de session')
  const pills = walk(group).filter((node) => node.type === 'button')
  assert.deepEqual(pills.map(nodeText), ['Vue d’ensemble', 'Tickets', 'Exécution', 'Santé', 'Boîte d’envoi', 'Brouillon'],
    'le sélecteur compact doit annoncer la vue d\'ensemble puis les cinq rubriques')
  const active = pills.filter((node) => node.props['aria-pressed'] === true)
  assert.equal(active.length, 1, 'une seule rubrique active')
  assert.equal(nodeText(active[0]), 'Tickets')
  // La vue modulaire est montée ; les rubriques inactives restent montées mais masquées.
  const sections = nodes.filter((node) => node.type === 'section' && node.props.className === 'dt-section')
  assert.equal(sections.length, 5, 'les cinq rubriques doivent rester montées')
  const visible = sections.filter((node) => !(node.props.style && node.props.style.display === 'none'))
  assert.equal(visible.length, 1, 'seule la rubrique choisie est affichée')
  assert.ok(flatText(visible.flatMap((node) => walk(node))).includes('ticket-1'), 'c\'est la rubrique tickets qui est affichée')
})

test('#97 : la page globale ne porte pas le sélecteur compact et empile les cinq rubriques', () => {
  const { nodes } = renderModular(fullModular())
  const groups = walk(nodes).filter((node) => node.props && node.props['aria-label'] === 'Vues de la session')
  assert.equal(groups.length, 0, 'pas de sélecteur compact dans la page globale')
  const sections = nodes.filter((node) => node.type === 'section' && node.props.className === 'dt-section')
  assert.equal(sections.length, 5)
  assert.ok(sections.every((node) => !(node.props.style && node.props.style.display === 'none')),
    'aucune rubrique masquée dans la page globale')
})

test('#97 : la saisie locale survit entre rubriques — les rubriques restent montées, sans sessionStorage', () => {
  const modular = fullModular()
  const client = loadClient()
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const queue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular:draft')
  let nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const textarea = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.ok(textarea, 'la rubrique brouillon doit afficher sa zone de saisie')
  client.resetStateCalls()
  textarea.props.onChange({ target: { value: 'brouillon conservé' } })
  const valueCall = client.stateCalls().find((call) => call.next === 'brouillon conservé')
  assert.ok(valueCall, 'la saisie du brouillon doit passer par son état')
  // Remplir chaque slot jusqu'à la valeur saisie : un trou dans la file rendrait
  // silencieusement undefined (ticketFilter, puis plus de lignes, puis décalage).
  prepareModularQueue(queue, valueCall.index + 1)
  queue[valueCall.index] = valueCall.next
  // Passage à la rubrique « tickets » : la saisie doit rester dans l'arbre (masquée, pas démontée).
  queue[1] = 'modular:records'
  nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const kept = nodes.find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Contenu du brouillon')
  assert.ok(kept, 'le brouillon doit rester monté quand on change de rubrique')
  assert.equal(kept.props.value, 'brouillon conservé', 'la saisie locale doit être conservée')
  const sections = nodes.filter((node) => node.type === 'section' && node.props.className === 'dt-section')
  assert.equal(sections.length, 5)
  const visible = sections.filter((node) => !(node.props.style && node.props.style.display === 'none'))
  assert.equal(visible.length, 1)
  assert.ok(flatText(visible.flatMap((node) => walk(node))).includes('ticket-1'), 'c\'est la rubrique tickets qui est affichée')
})

test('#97 : le retour depuis un ticket redonne le focus à sa ligne si elle est encore là', () => {
  const modular = fullModular()
  const queried = []
  const focused = []
  const client = loadClient({
    querySelector: (selector) => {
      queried.push(selector)
      return { focus: () => focused.push(selector) }
    },
  })
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const queue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular:records')
  let nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const row = nodes.find((node) => node.type === 'button' && node.props['data-ticket-row'] === 'ticket-1')
  assert.ok(row, 'la ligne du ticket-1 doit porter data-ticket-row')
  row.props.onClick()
  const selectCall = client.stateCalls().find((call) => call.next === 'ticket-1')
  assert.ok(selectCall, 'l\'ouverture d\'un ticket doit enregistrer son identifiant')
  prepareModularQueue(queue, selectCall.index + 1)
  queue[selectCall.index] = selectCall.next
  nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const back = button(nodes, 'Retour à la liste des tickets')
  assert.ok(back, 'le détail du ticket doit proposer son retour')
  client.resetStateCalls()
  back.props.onClick()
  const backCalls = client.stateCalls()
  const remember = backCalls.find((call) => call.next === 'ticket-1')
  const clear = backCalls.find((call) => call.index === selectCall.index && call.next === null)
  assert.ok(remember && clear, 'le retour doit mémoriser la ligne puis fermer le détail')
  queue[remember.index] = remember.next
  queue[clear.index] = clear.next
  nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  client.runEffects()
  assert.ok(queried.includes('[data-ticket-row="ticket-1"]'), 'le focus de retour doit cibler la ligne du ticket')
  assert.deepEqual(focused, ['[data-ticket-row="ticket-1"]'], 'le focus doit revenir sur la ligne')

  // Si la ligne a disparu : aucun focus, et l'état de retour est nettoyé sans erreur.
  const goneClient = loadClient({ querySelector: () => null })
  const goneRight = registered(goneClient, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const goneQueue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular:records')
  let goneNodes = walk(goneClient.render(goneRight, goneQueue, { sessionId: 'session-a' }))
  const goneRow = goneNodes.find((node) => node.type === 'button' && node.props['data-ticket-row'] === 'ticket-2')
  assert.ok(goneRow, 'fixture : une seconde ligne de ticket')
  goneRow.props.onClick()
  const goneSelect = goneClient.stateCalls().find((call) => call.next === 'ticket-2')
  prepareModularQueue(goneQueue, goneSelect.index + 1)
  goneQueue[goneSelect.index] = goneSelect.next
  goneNodes = walk(goneClient.render(goneRight, goneQueue, { sessionId: 'session-a' }))
  button(goneNodes, 'Retour à la liste des tickets').props.onClick()
  const goneRemember = goneClient.stateCalls().find((call) => call.next === 'ticket-2')
  goneQueue[goneRemember.index] = goneRemember.next
  goneQueue[goneSelect.index] = null
  goneNodes = walk(goneClient.render(goneRight, goneQueue, { sessionId: 'session-a' }))
  goneClient.runEffects()
  assert.ok(goneClient.stateCalls().some((call) => call.index === goneRemember.index && call.next === null),
    'si la ligne a disparu, l\'état de retour doit être nettoyé')
})

// Revue à l'aveugle sur #97 (C1/C2) : PORTED_CSS masque toute une liste de classes
// dans le périmètre session (.dt-page[data-scope='session'] … { display:none !important }).
// Un point d'entrée porté par une de ces classes serait invisible dans l'hôte — le
// preview ne le voyait pas parce qu'il omettait data-scope de ses attributs sérialisés.
test('#97 revue : le point d\'entrée du volet de session n\'est pas couvert par la politique masquée', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const rule = src.match(/\.dt-page\[data-scope='session'\][^{]*\{[^}]*display:\s*none\s*!important[^}]*\}/)
  assert.ok(rule, 'règle masquée du périmètre session introuvable dans PORTED_CSS')
  const hiddenClasses = new Set()
  for (const selector of rule[0].split('{')[0].split(',')) {
    for (const match of selector.matchAll(/\.([A-Za-z][A-Za-z0-9-]*)/g)) hiddenClasses.add(match[1])
  }
  assert.ok(hiddenClasses.has('dt-filters'), 'fixture : la liste masquée documentée contient dt-filters')

  const modular = fullModular()
  const client = loadClient()
  const right = registered(client, 'sidebar.right.pane.tab', RIGHT_TAB_ID)
  const queue = deskQueue({ loading: false, error: null, body: { credentials: {}, watchers: [], modular } }, null, {}, 'modular:records')
  const nodes = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const group = nodes.find((node) => node.props && node.props.role === 'group' && node.props['aria-label'] === 'Vues de la session')
  assert.ok(group, 'sélecteur compact introuvable')
  const classes = String(group.props.className || '').split(/\s+/).filter(Boolean)
  assert.ok(classes.length > 0, 'le sélecteur doit porter une classe racine')
  for (const cls of classes) {
    assert.ok(!hiddenClasses.has(cls), 'le point d\'entrée porte une classe masquée en périmètre session : ' + cls)
  }
  assert.ok(src.includes('.dt-session-nav'), 'le point d\'entrée doit porter SA propre classe, avec SA propre règle')

  // C2 : en périmètre session, SegTabs renvoie null — aria-labelledby ne doit pas
  // pointer un id suspendu ; il doit exister un élément portant cet id.
  const panel = nodes.find((node) => node.props && node.props.id === 'sa-main-panel-modular')
  assert.ok(panel, 'panneau modulaire introuvable')
  const labelledby = panel.props['aria-labelledby']
  assert.notEqual(labelledby, 'sa-main-tab-modular', 'en périmètre session, la référence sa-main-tab-modular est suspendue')
  const active = nodes.find(node => node.props?.id === labelledby)
  assert.equal(active.type, 'button')
  assert.equal(active.props['aria-pressed'], true)
  assert.equal(active.props['aria-label'], 'Tickets')
  queue[1] = 'overview'
  const overview = walk(client.render(right, queue, { sessionId: 'session-a' }))
  const label = overview.find(node => node.props?.id === 'sa-main-panel-overview').props['aria-labelledby']
  assert.notEqual(label, labelledby)
  assert.ok(overview.some(node => node.type === 'button' && node.props.id === label
    && node.props['aria-pressed'] && node.props['aria-label'] === 'Vue d’ensemble'))
})

// Rester dans la même instance React. Un remontage seul ne vérifie pas la
// comparaison quand une actualisation survient pendant la saisie.
function openDraftForChanges() {
  const calls = []
  const actions = {
    save: (body, context) => calls.push({ body, context }),
    clear: context => calls.push({ clear: context }),
    replaceDraft: (body, context) => calls.push({ body, context, confirmed: true }),
  }
  const modular = fullModular('fr')
  modular.draft = draftServerB(0)
  const { client, desk, snap, queue, nodes } = renderModular(modular, { actions, persistentRefs: true })
  const input = list => list.find(x => x.type === 'textarea' && x.props['aria-label'] === 'Contenu du brouillon')
  client.resetStateCalls()
  input(nodes).props.onChange({ target: { value: 'identification' } })
  const slot = client.stateCalls().at(-1).index
  prepareModularQueue(queue, slot)
  queue.splice(slot, 0, 'serveur B', null, false, null, 0)
  const render = () => walk(client.render(desk, queue, { sessionId: 'session-a', modularActions: actions }))
  const apply = () => {
    for (const { index, next } of client.stateCalls()) if (index >= slot) queue[index] = next
    client.resetStateCalls()
  }
  const receive = (revision, text) => {
    const draft = draftServerB(revision)
    draft.value.body = text
    queue[0] = { ...snap, body: { ...snap.body, modular: { ...modular, draft } } }
    render()
    client.resetStateCalls()
    const cleanup = client.runEffects()
    apply()
    for (const release of cleanup) release()
    return render()
  }
  const write = text => {
    client.resetStateCalls()
    input(render()).props.onChange({ target: { value: text } })
    apply()
  }
  const click = async label => {
    client.resetStateCalls()
    await enabledButton(render(), label).props.onClick()
    apply()
  }
  const effects = () => {
    for (const release of client.runEffects()) release()
  }
  return { receive, write, input, render, click, calls, queue, slot, client, effects }
}

for (const incoming of ['Version suivante', 'serveur B', '']) {
  test('Brouillon ouvert · une nouvelle révision protège la saisie devant « ' + incoming + ' »', async () => {
    const d = openDraftForChanges()
    d.write('Mon texte')
    const tree = d.receive(1, incoming)
    assert.equal(d.input(tree).props.value, 'Mon texte')
    assert.match(flatText(tree), /Conflit de brouillon/)
    assert.ok(flatText(tree).includes(incoming || 'Brouillon vide'))
    assert.match(flatText(tree), /Votre texte local · révision de départ 0/)
    assert.equal(d.input(tree).props.readOnly, true)
    assert.equal(button(tree, 'Enregistrer le brouillon').props.disabled, true)
    assert.equal(button(tree, 'Vider le brouillon').props.disabled, true)
    await button(tree, 'Enregistrer le brouillon').props.onClick()
    await button(tree, 'Vider le brouillon').props.onClick()
    assert.deepEqual(d.calls, [])
  })
}

test('Brouillon ouvert · garder, modifier et remplacer exige une confirmation de la révision comparée', async () => {
  const d = openDraftForChanges()
  d.write('Texte local')
  d.receive(2, 'Autre onglet')
  await d.click('Garder le texte local')
  d.write('Version fusionnée')
  await d.click('Enregistrer ma version')
  await d.click('Annuler')
  assert.deepEqual(d.calls, [])
  assert.equal(d.input(d.render()).props.value, 'Version fusionnée')
  await d.click('Enregistrer ma version')
  await d.click('Remplacer')
  assert.equal(d.calls.length, 1)
  assert.equal(d.calls[0].body, 'Version fusionnée')
  assert.equal(d.calls[0].context.revision, 2)
  assert.equal(d.calls[0].confirmed, true)
})

test('Brouillon ouvert · une autre version invalide le choix local et conserve le texte', async () => {
  const d = openDraftForChanges()
  d.write('Version locale')
  d.receive(1, 'Réponse intermédiaire')
  await d.click('Garder le texte local')
  const tree = d.receive(3, 'Dernière réponse')
  assert.match(flatText(tree), /Dernière réponse/)
  assert.equal(d.input(tree).props.value, 'Version locale')
  assert.equal(button(tree, 'Vider le brouillon').props.disabled, true)
  assert.deepEqual(d.calls, [])
})

test('Brouillon ouvert · un texte inchangé suit le serveur et une sauvegarde acceptée ne crée pas de conflit', async () => {
  const d = openDraftForChanges()
  const fresh = d.receive(2, 'Serveur modifié')
  assert.equal(d.input(fresh).props.value, 'Serveur modifié')
  d.write('Ma réponse')
  await d.click('Enregistrer le brouillon')
  assert.equal(d.calls[0].context.revision, 2)
  const saved = d.receive(3, 'Ma réponse')
  assert.doesNotMatch(flatText(saved), /Conflit de brouillon/)
  d.write('Suite')
  await d.click('Enregistrer le brouillon')
  assert.equal(d.calls[1].context.revision, 3)
})

for (const moved of [false, true]) {
  test('Brouillon ouvert · après remplacement, ' + (moved ? 'préserver un autre choix de focus' : 'attendre la réactivation du champ pour y revenir'), async () => {
    const d = openDraftForChanges()
    d.write('Version locale')
    d.receive(1, 'Réponse intermédiaire')
    await d.click('Garder le texte local')
    const doc = d.client.document
    doc.body = {}
    doc.activeElement = doc.body
    let calls = 0
    d.input(d.render()).props.ref.current = { focus() { calls++ } }
    await d.click('Enregistrer ma version')
    await d.click('Remplacer')
    // Le retour de la révision peut retirer le dialogue avant la fin de la requête.
    d.queue.length = d.slot + 5 // Les boutons de confirmation vont disparaître.
    d.queue[d.slot + 2] = true
    d.receive(2, 'Version locale')
    d.effects()
    assert.equal(calls, 0)
    if (moved) doc.activeElement = { isConnected: true }
    d.queue[d.slot + 2] = false
    d.render()
    d.effects()
    assert.equal(calls, moved ? 0 : 1)
    doc.activeElement = doc.body
    d.render()
    d.effects()
    assert.equal(calls, moved ? 0 : 1)
  })
}
