// Rendu HTML statique du panneau SuperAgent pour le contrôle visuel hors ligne.
//
// Le chargeur de modules simule les services DSH nécessaires à client.js.
// Un substitut minimal de React construit une arborescence virtuelle.
// La page assemble le rendu HTML et les styles de DSH utilisés par le plugin.
//
// Commande  node scripts/render-preview.mjs [fichier de sortie]
//   node scripts/render-preview.mjs preview-panel.html
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const previewLocale = (process.argv.find((arg) => arg.startsWith('--locale=')) || '--locale=fr').slice('--locale='.length)
const OUT = join(ROOT, 'preview-panel.html')

// Interface React minimale utilisée pour la génération de l’aperçu.
let hookQueue = []
let hookIndex = 0
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) } }
  },
  memo: (fn) => fn,
  useState(init) {
    const value = hookIndex < hookQueue.length ? hookQueue[hookIndex] : (typeof init === 'function' ? init() : init)
    hookIndex += 1
    return [value, () => {}]
  },
  useEffect() {},
  useCallback: (fn) => fn,
  useRef: (value) => ({ current: value }),
}

// Enregistrer les composants proposés par le plugin sans les monter.
const registrations = []
const sandbox = {
  navigator: { language: previewLocale },
  window: {
    __ModuleLoader__: { load: (mod) => registrations.push(mod) },
    innerWidth: 1280, innerHeight: 900,
    addEventListener() {}, removeEventListener() {},
  },
  document: {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
    addEventListener() {}, removeEventListener() {},
  },
  fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') }),
  // Lire le nom personnalisé enregistré, comme lors d’une réouverture des réglages.
  localStorage: {
    getItem: (key) => (key === 'dsh-session-superagent.tab-name' ? 'Chouette' : null),
    setItem: () => {},
    removeItem: () => {},
  },
  setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
  console,
}
vm.createContext(sandbox)
vm.runInContext(readFileSync(join(ROOT, 'client.js'), 'utf8'), sandbox)

const mod = registrations[0]
if (!mod) throw new Error('Aucun module enregistré par client.js')
const slots = new Map()
const tabDefinitions = []
const navigationCalls = { selectPanel: [], openTab: [] }
const hostServices = {
  layout: { selectPanel: (id) => { navigationCalls.selectPanel.push(id) } },
  sidebarRight: { openTab: (...args) => { navigationCalls.openTab.push(args) } },
  sidebarRightTabs: { register: (definition) => { tabDefinitions.push(definition); return () => {} } },
  sessions: {
    list: { getSnapshot: () => ({ phase: 'ready', byId: { s1: { title: 'Session du projet' }, s2: { title: 'Autre session du projet' } } }) },
    refresh: async () => {},
  },
}
const ctx = {
  get: (name) => hostServices[name],
  slots: {
    inject: (_name, fn) => fn(),
    register: (opts, Component) => { slots.set(opts.name + '#' + (opts.id || opts.key), Component); return () => {} },
  },
  effect: (fn) => fn(),
}
mod.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
}).apply(ctx)

const Desk = slots.get('main#session-superagent')
const SessionDesk = slots.get('sidebar.right.pane.tab#dsh-session-superagent/session')
const HeaderUtility = slots.get('conversation.session.header.utilities#session-superagent-current')
const Orbit = slots.get('conversation.composer.dock#session-superagent-orbit')
if (!Desk || !SessionDesk || !HeaderUtility || !Orbit) {
  throw new Error('Entrées manquantes pour la vue globale, le panneau de session, l’en-tête ou le Dock. Entrées enregistrées : ' + [...slots.keys()].join(','))
}
if ([...slots.keys()].some((key) => key.startsWith('conversation.view#'))) {
  throw new Error('La vue centrale conversation.view doit rester désactivée')
}
if (tabDefinitions.length !== 1 || tabDefinitions[0].kind !== 'sessionSuperagent') {
  throw new Error('L’onglet sessionSuperagent est absent de sidebarRightTabs')
}

// Exemples de suivis actifs, en pause, en erreur, en observation et en isolation.
const now = Date.now()
const iso = (ms) => new Date(now - ms).toISOString()
const snapshot = {
  loading: false, error: null,
  body: {
    locale: previewLocale,
    sessionTitle: 'Finalisation du README et publication',
    sharing: null,
    shared: [],
    sessionGoal: null,
    // Les éléments sans destination sont fournis depuis la version 2.0.12 et visibles depuis la 2.0.19.
    // Deux entrées permettent de vérifier à la fois le signalement et la liste des éléments récents.
    unrouted: {
      count: 2,
      recent: [
        { at: '2026-12-02T09:30:00.000Z', subject: 'channel:github repo:acme/unknown cause:issue', reason: 'unrouted', candidates: ['session-demo'] },
        { at: '2026-12-02T09:40:00.000Z', subject: 'channel:gitee repo:acme/widgets cause:pr', reason: 'unrouted', candidates: [] },
      ],
    },
    modular: {
      actions: true, locale: previewLocale,
      records: {
        total: 2, counts: { open: 1, assigned: 1, waiting: 0, ended: 0 },
        records: [
          // Issue 147 : le titre de la forge est le libellé principal ; le second ticket
          // est « ancien » (pas de titre) — le panneau lui garde un repère lisible.
          // Issue #52 : createdAt/updatedAt/endedAt alimentent les dates du détail — le
          // français les localise (Intl.DateTimeFormat), les autres locales gardent l'ISO brut.
          { id: 'ticket:github:MYCF711/dsh-session-superagent#67', title: 'Finaliser la reprise des correctifs UI', threadKey: 'github:MYCF711/dsh-session-superagent#67', status: 'assigned', ownerSessionId: 's1', workdir: 'E:/temp/iso', assignmentId: 'assign:ticket:67:1', resumeCount: 0, historyCount: 2, createdAt: iso(26 * 3600000), updatedAt: iso(3600000), endedAt: null },
          // Issue 147 : ticket « ancien » — pas de titre ; repère lisible dépôt#numéro.
          { id: 'ticket:github:acme/widgets#41', threadKey: 'github:acme/widgets#41', status: 'open', ownerSessionId: null, workdir: null, assignmentId: null, resumeCount: 0, historyCount: 0, createdAt: iso(5 * 3600000), updatedAt: iso(5 * 3600000), endedAt: null }],
        subscriptions: { active: 1, inactive: 0 },
        assignments: { total: 1, counts: { assigned: 1, waiting: 0, ended: 0 } },
        outbox: { total: 1, records: [{ id: 'ack:67', ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', channel: { type: 'ack' }, body: 'Traitement terminé. La réponse est prête à être envoyée.', status: 'failed', attempts: 1, nextAt: iso(-5000), createdAt: iso(60000), updatedAt: iso(5000), lastError: 'Délai réseau dépassé. La réponse reste en attente et pourra être renvoyée.' }], counts: { pending: 0, sending: 0, sent: 0, failed: 1, gone: 0 } },
      },
      execution: { total: 1, activeCount: 1, running: 1, queued: 0, maxWorkers: null, paused: false, current: { id: 'ticket:github:MYCF711/dsh-session-superagent#67', status: 'assigned' }, assignment: { id: 'assign:ticket:67:1', ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', sessionId: 'worker-ticket:67', workdir: 'E:/temp/iso', status: 'assigned', attempts: 1 } },
      deployment: { status: 'ready', stateDir: 'E:/temp/state', problem: null, health: [{ name: 'executor', state: 'ready', detail: null }], counts: { total: 1, ready: 1, error: 0, starting: 0, paused: 0, unknown: 0 } },
      draft: { base: { ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', body: '' }, value: { ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', body: 'Traitement terminé. La réponse est prête à être envoyée.' }, revision: 0, phase: 'editing', dirty: true },
    },
    // Signaux de diagnostic, avec leur importance et leur activation par défaut.
    triageSignals: [
      { key: 'reopened', label: 'Élément rouvert', kind: 'fact', weight: 100, default: true, why: 'state_reason=reopened' },
      { key: 'comments', label: 'Commentaire reçu', kind: 'fact', weight: 10, default: true, why: 'Une réponse est attendue' },
      { key: 'labels', label: 'Étiquette présente', kind: 'fact', weight: 5, default: true, why: 'Une catégorie correspond' },
      { key: 'unassigned', label: 'Sans responsable', kind: 'judgment', weight: 3, default: false, why: 'Appréciation de l’équipe, sans critère officiel' },
      { key: 'stale', label: 'Inactivité prolongée', kind: 'fact', weight: 2, default: false, why: 'Élément ouvert sans mise à jour depuis plus de 30 jours' },
    ],
    serverVersion: '0.9.140',
    runningVersion: '0.9.140',
    installedVersion: '0.9.140',
    routeBase: '/session-superagent',
    defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3 },
    // Ticket #11. La marque et les étiquettes par défaut viennent de la racine de /state.
    brandName: 'SuperAgent',
    defaultAckLabels: { github: 'traité', gitee: 'traité' },
    retryPolicy: { budgetAttempts: 6, slowCapMinutes: 120 },
    sessionUsage: { used: 3, cap: 12, capped: 0 },
    tokenScopes: { ok: true, scopes: ['repo', 'read:org'] },
    isolation: { roots: [{ root: 'E:/temp/iso', count: 2, bytes: 262144 }], totalBytes: 262144 },
    error: null,
    gh: { ok: true, version: 'gh version 2.101.0' },
    gitlab: { ok: true, login: 'franck' },
    gitlabHosts: {},
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [
      // Les trois colonnes présentent plusieurs sessions, plusieurs forges et une délégation.
      // s1 traite GitHub et délègue Gitee à s2. s3 ne reçoit aucune délégation.
      {
        id: 'acme/widgets#s2', repo: 'acme/widgets', provider: 'gitee', sessionId: 's2', ownerSessionId: 's1',
        intervalSec: 120, enabled: true, observe: false, title: 'Composants', note: '',
        lastPoll: iso(60000), lastWake: null, lastWakeCount: 0, lastAbsorbed: 0,
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: null, isolated: false, workdir: null, lastWorktree: null,
        deferReason: null, lastDeferred: null, cursor: null, seen: {},
      },
      {
        id: 'MYCF711/dsh-go#s2', repo: 'MYCF711/dsh-go', sessionId: 's2',
        intervalSec: 60, enabled: true, observe: false, title: 'dsh-go', note: '',
        lastPoll: iso(30000), lastWake: null, lastWakeCount: 0, lastAbsorbed: 0,
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: null, isolated: false, workdir: null, lastWorktree: null,
        deferReason: null, lastDeferred: null, cursor: null, seen: {},
      },
      {
        id: 'MYCF711/dsh-session-superagent#s1', repo: 'MYCF711/dsh-session-superagent', sessionId: 's1',
        intervalSec: 60, enabled: true, observe: false, title: 'Finalisation du README et publication', note: 'Compléter la documentation de la version 0.8.x',
        lastPoll: iso(15000), lastWake: iso(300000), lastWakeCount: 3, lastAbsorbed: 1, receipt: { state: 'delivered-waiting', since: iso(300000), ageMs: 300000 },
        // Issue #52 : un réveil suivi d'un acquittement — le bandeau « Réveils utiles »
        // montre le singulier français à 1 (« 1 réveil a été suivi… »).
        quality: { itemsWoken: 1, itemsAcked: 1 },
        filters: { labels: ['ai-fix'], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: '09:00-23:00', isolated: true, workdir: 'E:/temp/iso', lastWorktree: 'E:/temp/iso/.dsh-zhuli/a-b',
        history: [
          { at: iso(300000), numbers: [12], ok: true, reason: null },
          { at: iso(600000), numbers: [11], ok: false, reason: 'observe' },
          // Vérifier le regroupement par date au-delà de la veille.
          { at: iso(26 * 3600000), numbers: [10], ok: true, reason: null },
          { at: iso(50 * 3600000), numbers: [9], ok: false, reason: 'cap-session' },
        ],
        filteredLog: [{ number: 7, title: 'Mise à jour des dépendances proposée par un robot', reason: 'Robot', at: iso(120000) }],
      },
      {
        id: 'MYCF711/dsh-GOkifu-compact#s2', repo: 'MYCF711/dsh-GOkifu-compact', sessionId: 's2',
        intervalSec: 120, enabled: false, observe: true, title: 'Session d’intégration',
        lastPoll: iso(900000), lastDeferred: 'Observation seule : deux éléments auraient déclenché un réveil (#4 et #3).',
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        history: [], filteredLog: [],
      },
      {
        id: 'a/b#s3', repo: 'someone/broken-repo', sessionId: 's3', intervalSec: 30, enabled: true,
        title: 'Exemple d’erreur', lastPoll: iso(5000), lastError: 'gh: Not Found (HTTP 404). Vérifiez le nom du dépôt et vos droits d’accès.',
        consecutiveFailures: 2, nextAt: new Date(now + 180000).toISOString(),
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        history: [], filteredLog: [],
      },
    ],
  },
}

// Conversion de l’arborescence React en HTML.
function escapeHtml(text) {
  return String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
}
function styleToCss(style) {
  if (!style) return ''
  return Object.entries(style).map(([k, v]) => {
    const prop = k.startsWith('--') ? k : k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    return prop + ':' + v
  }).join(';')
}
function attr(name, value) {
  // Les sélecteurs CSS testent les valeurs de aria-* et de data- sous forme de chaînes.
  // Pour rendre l’état sélectionné dans les deux thèmes, conserver aria-selected="true".
  if (value === true && /^(aria-|data-)/.test(name)) return ` ${name}="true"`
  if (value === undefined || value === null || value === false || value === true) {
    return value === true ? ' ' + name : ''
  }
  return ' ' + name + '="' + escapeHtml(value) + '"'
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node !== 'object') return ''
  const { type, props = {} } = node
  if (typeof type === 'function') return render(type(props))
  if (type === React.Fragment) return (props.children || []).map(render).join('')
  const voidTags = new Set(['input', 'img', 'br', 'hr', 'meta', 'link'])
  const tag = String(type)
  const parts = []
  if (props.className) parts.push(attr('class', props.className))
  if (props.style) parts.push(attr('style', styleToCss(props.style)))
  // #129 : association id ↔ label/champ — htmlFor s’écrit « for » en HTML ; c’est l’id du contrôle qui fait qu’elle existe.
  if (props.id !== undefined && props.id !== false) parts.push(attr('id', props.id))
  if (props.htmlFor !== undefined && props.htmlFor !== false) parts.push(attr('for', props.htmlFor))
  if (props.name !== undefined && props.name !== false) parts.push(attr('name', props.name))
  // #129 : data-* / aria-* sont des attributs énumérés, tous sérialisés — data-scope marque le contexte de session,
  // aria-labelledby / aria-controls / aria-describedby / aria-live conservent l’état.
  // auparavant, la liste blanche était fixe : les attributs non listés (surtout data-scope)
  // étaient silencieusement perdus, si bien que le « CSS réservé au volet de session » ne prenait jamais dans l’aperçu.
  for (const key of Object.keys(props)) {
    if (/^(data-|aria-)/.test(key) && props[key] !== undefined && props[key] !== false) parts.push(attr(key, props[key]))
  }
  // width/height/viewBox du svg doivent être dans la liste blanche : sinon les icônes restent sans dimension et le bouton mesuré fait 28px de haut,
  // 89px de contenu (défaut de l’outillage découvert lors des captures T2 — le panneau va bien, c’est l’outil d’aperçu qui le dessinait mal)
  for (const key of ['role', 'title', 'type', 'placeholder', 'value', 'disabled', 'width', 'height', 'viewBox', 'fill', 'stroke', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'd', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'transform', 'xmlns']) {
    if (props[key] !== undefined && props[key] !== false) parts.push(attr(key, props[key]))
  }
  if (keyIsVoid(tag)) return '<' + tag + parts.join('') + '>'
  if (tag === 'textarea') {
    const attrs = parts.filter((part) => !part.startsWith(' value=')).join('')
    return '<textarea' + attrs + '>' + render(props.value === undefined ? (props.children || []) : props.value) + '</textarea>'
  }
  return '<' + tag + parts.join('') + '>' + (props.children || []).map(render).join('') + '</' + tag + '>'
}
function keyIsVoid(tag) {
  return ['input', 'img', 'br', 'hr', 'meta', 'link'].includes(tag)
}

// Extraire la feuille de style du panneau.
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
const marker = 'const PORTED_CSS = "'
const head = clientSrc.indexOf(marker) + marker.length
let i = head
while (i < clientSrc.length && clientSrc[i] !== '"') i += clientSrc[i] === '\\' ? 2 : 1
const PORTED_CSS = JSON.parse('"' + clientSrc.slice(head, i) + '"')

// Inclure aussi DOCK_CSS pour le menu Orbit.
const dockMarker = 'const DOCK_CSS = `'
const dockHead = clientSrc.indexOf(dockMarker) + dockMarker.length
const dockTail = clientSrc.indexOf('`', dockHead)
const DOCK_CSS = clientSrc.slice(dockHead, dockTail)

// États particuliers du panneau.
// Les exemples partagent la structure de /state avec le cas courant.
// Seules les propriétés nécessaires à chaque scénario diffèrent.
const baseBody = (over = {}) => ({
  locale: previewLocale,
  defaultAckLabels: snapshot.body.defaultAckLabels,
  sessionTitle: 'Nouvelle session',
  sessionGoal: null,
  serverVersion: '0.9.183',
  runningVersion: '0.9.183',
  installedVersion: '0.9.183',
  routeBase: '/session-superagent',
  defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3 },
  retryPolicy: { budgetAttempts: 6, slowCapMinutes: 120 },
  sessionUsage: { used: 0, cap: 12, capped: 0 },
  tokenScopes: { ok: true, scopes: ['repo', 'read:org'] },
  isolation: { roots: [], totalBytes: 0 },
  gh: { ok: true, version: 'gh version 2.101.0' },
  gitlab: { ok: null, skipped: 'Aucune veille GitLab suivie.' },
  credentials: { token: 'none', sshKeyPath: 'none' },
  watchers: [],
  ...over,
})
const baseWatcher = (over = {}) => ({
  id: 'MYCF711/dsh-session-superagent#s1',
  repo: 'MYCF711/dsh-session-superagent',
  sessionId: 'session-1e82afca-8be2-42f9-8186-2bd274e30342',
  intervalSec: 60,
  enabled: true,
  observe: false,
  title: 'Finalisation du README et publication',
  lastPoll: iso(5000),
  lastWake: iso(1800000),
  filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
  history: [],
  filteredLog: [],
  ...over,
})

/** Aucune veille. Le panneau doit indiquer comment en créer une. */
const emptySnapshot = { loading: false, error: null, body: baseBody() }

/** Sept échecs consécutifs après expiration des identifiants. Vérifier la consigne de reconnexion. */
const errorSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: 'Publier la version 0.9.184',
    watchers: [baseWatcher({
      title: 'Publier la version 0.9.184',
      lastPoll: iso(28 * 60000),
      lastWake: iso(3 * 3600000),
      lastError: 'API GitHub : 401 Unauthorized. Reconnectez-vous avec gh auth login ou saisissez un jeton dans le panneau.',
      lastErrorKind: 'auth',
      lastErrorAt: iso(28 * 60000),
      consecutiveFailures: 7,
      nextAt: new Date(now + 2 * 3600000).toISOString(),
      needsReauth: true,
      history: [{ at: iso(3 * 3600000), numbers: [42], ok: true, reason: null }],
    })],
  }),
}

/** Distinguer une veille désactivée d’une suspension hors plage horaire. */
const pausedSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: 'Session d’intégration',
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      repo: 'MYCF711/dsh-GOkifu-compact',
      title: 'Session d’intégration',
      enabled: false,
      lastPoll: iso(10 * 60000),
      lastWake: iso(2 * 3600000),
      activeHours: '09:00-23:00',
      lastDeferred: 'Hors plage active (09:00–23:00). Les éléments sont conservés pour le prochain réveil.',
      deferReason: 'active-hours',
    })],
  }),
}

const stalledSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: 'Session d’intégration sans interface',
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      title: 'Session d’intégration sans interface', enabled: true, lastPoll: iso(2 * 3600000), poll: 'boot-miss',
    })],
  }),
}

/**
 * Issue 148 : première vérification dans un profil sans compte gh — l'invitation standard de gh
 * (reproduite avec gh 2.106.1, GH_CONFIG_DIR vide) est classée auth ; le panneau guide
 * vers gh auth login / Réglages → Identifiants, puis « Vérifier maintenant ».
 */
const ghMissingSnapshot = {
  loading: false, error: null,
  body: baseBody({
    credentials: { token: 'none', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      lastPoll: iso(28 * 60000),
      lastError: 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.',
      lastErrorKind: 'auth',
      lastErrorAt: iso(28 * 60000),
      consecutiveFailures: 1,
      history: [],
    })],
  }),
}

// L’ordre des slots de hooks doit correspondre exactement à l’ordre des useState de SuperagentPage dans client.js :
// snap, tab, notice, form, token, goalDraft, goalTouched, [], editing, draft, search,
// glossary, update, checking, settingsSection
const blankForm = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, activeHours: '', isolated: false, workdir: '', createSessionId: 's1' }
const editKey = 'MYCF711/dsh-session-superagent#s1'
const editDraft = {
  intervalSec: '60', labels: 'ai-fix', ignoreLabels: '', assignee: '', activeHours: '09:00-12:00,14:00-23:00',
  goal: 'Compléter la documentation de la version 0.8.x', ackLabel: 'traité', onlyAssigned: false, onlyNewComments: false, allowAuthors: '',
  observe: false, isolated: true, workdir: 'E:/temp/iso', batchLimit: '', maxWakesPerHour: '',
  sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '', priorityReopened: true,
  priorityComments: true, priorityLabels: true, priorityUnassigned: false, priorityStale: false,
}
const editingHooks = (dirty = false, snap = snapshot) => {
  const hooks = deskHooks({ snap })
  hooks[8] = editKey
  hooks[9] = { ...editDraft, goal: dirty ? 'Objectif modifié' : editDraft.goal }
  return hooks
}
const deskHooks = ({ snap = snapshot, tab = 'overview', notice = null, glossary = false, update = null, settingsSection = 'source', tabName = 'SuperAgent', search = '' } = {}) => [
  snap, tab, notice, blankForm, '', '', false, null, null, {}, search, glossary, update, false, settingsSection, null, null, false, null, '', '', null, null,  // en fin : ghDir / giteeToken / traceResult / updateResult / tabName / gitlabToken
  tabName,
  '',
]

const ONLY_NAME = (process.argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length)
// --only=Nom sous-chaîne ; --only==Nom exact. Le mode exact sert aux captures ciblées :
// un sous-ensemble de scénarios sans le dialog de confirmation, dont le voile fixed
// assombrirait toute la page dans une capture pleine hauteur.
const matchesOnly = (name) => (ONLY_NAME.startsWith('=') ? name === ONLY_NAME.slice(1) : name.includes(ONLY_NAME))
// Issue 145 : largeur de cadre imposée pour les captures statiques (390 / 700 / 1366 px).
const FRAME_WIDTH_ARG = process.argv.find((a) => a.startsWith('--width=')) || ''
const FRAME_WIDTH = /^\d+$/.test(FRAME_WIDTH_ARG.slice('--width='.length)) ? FRAME_WIDTH_ARG.slice('--width='.length) : ''

// Issue #97 : slots de ModularView corrigés — la racine occupe deskHooks().length
// entrées (25) ; ModularView consomme ensuite ticketFilter (25), selectedTicketId
// (26) puis returnFocusTicketId (27) ; le premier ConfirmButton (« Confirmation
// de l'arrêt ») consomme le slot 28. La recherche (issue 146) passe par
// deskHooks({ search }) côté SuperagentPage.
const modularHooks = ({ detail = false, confirm = false, snap = snapshot, tab = 'modular', search = '' } = {}) => {
  const hooks = deskHooks({ tab, snap, search })
  hooks[25] = 'all'
  hooks[26] = detail ? 'ticket:github:MYCF711/dsh-session-superagent#67' : null
  if (confirm) hooks[28] = true
  return hooks
}
const scenarios = [
  { name: 'Périodes à vérifier', hooks: deskHooks({ snap: { loading: false, error: null, body: baseBody({
    sessionTitle: 'Suivi du projet', watchers: [baseWatcher({
      id: 'repo:equipe/projet#s1', repo: 'equipe/projet', kind: 'repository', provider: 'gitlab', title: 'Suivi du projet',
      repositoryRule: { preset: 'custom', delivery: 'inbox', families: ['issues'], branches: [] },
      repositoryStatus: { requests: 2, coverage: { issues: { status: 'active' } }, hookStatus: 'À jour',
        lastCompleteAt: iso(12000),
        sources: [{ key: 'issue', label: 'Tickets', families: ['issues'], status: 'active', reason: 'Lecture réussie.' }],
        coverageGaps: [
          { code: 'visibility', source: 'relay', from: '2026-12-17T15:10:00Z', to: '2026-12-17T15:18:00Z',
            reason: 'La visibilité de certains tickets GitLab est inconnue.' },
          { code: 'retention', source: 'relay', from: '2026-12-16T18:09:00Z', to: '2026-12-17T08:03:00Z',
            reason: 'La rétention du relais ne couvre pas toute la période.' },
        ] },
    })],
  }) } }) },
  { name: 'Couverture par source', hooks: deskHooks({ snap: { loading: false, error: null, body: baseBody({
    sessionTitle: 'Suivi du projet', watchers: [baseWatcher({
      id: 'repo:equipe/projet#s1', repo: 'equipe/projet', kind: 'repository', provider: 'github', title: 'Suivi du projet',
      repositoryRule: { preset: 'custom', delivery: 'inbox', families: ['issues', 'activity'], branches: [],
        types: ['issue', 'dependencyAlert', 'secretAlert'] },
      repositoryStatus: { requests: 5, coverage: { issues: { status: 'active' },
        activity: { status: 'partial', reason: 'Certaines alertes ne sont pas accessibles à ce compte.' } },
        sources: [
          { key: 'issue', label: 'Tickets', families: ['issues'], status: 'active', reason: 'Lecture réussie.' },
          { key: 'dependencyAlert', label: 'Sécurité des dépendances', families: ['activity'], status: 'forbidden',
            reason: 'Accès refusé. Vérifiez les droits.', httpStatus: 403 },
          { key: 'secretAlert', label: 'Détection de secret', families: ['activity'], status: 'unavailable',
            reason: 'Source introuvable ou inaccessible.', httpStatus: 404 },
        ] },
    })],
  }) } }) },
  { name: 'Vue d’ensemble', hooks: deskHooks({}) },
  { name: 'Édition sur place', hooks: editingHooks(false) },
  { name: 'Édition sur place avec modifications', hooks: editingHooks(true) },
  { name: 'Décisions', hooks: deskHooks({ tab: 'judge' }) },
  { name: 'Salles', hooks: modularHooks() },
  { name: 'Salles · Détail du ticket', hooks: modularHooks({ detail: true }) },
  { name: 'Salles · Confirmation de l’arrêt', hooks: modularHooks({ confirm: true }) },
  // Issue 146 : la recherche du panneau s'applique aux tickets de Salles — ici sans
  // résultat : état vide explicite + « Effacer la recherche ».
  { name: 'Salles · Recherche sans résultat', hooks: modularHooks({ search: 'introuvable' }) },
  { name: 'Déclencheurs', hooks: deskHooks({ tab: 'trigger' }) },
  // Nom de l’onglet : cette capture montre l’état « enregistré » (le champ contient le nom en vigueur ; le bouton d’enregistrement,
  // désactivé faute de modification, et « rétablir » actif). Pas de toast injecté : la réussite passe par le slot toastView de useToast ; la notice aux couleurs d’erreur ne fait pas l’affaire.
  { name: 'Réglages · Sources', hooks: deskHooks({ tab: 'settings', settingsSection: 'source', tabName: 'Chouette' }) },
  // issue 159 : profil sans aucune veille GitHub — la sonde gh et les autorisations du jeton
  // sont ignorées. Le panneau doit afficher l'état « sans objet » explicite, pas « vérification
  // en cours » (qui signifierait une sonde réellement en cours).
  { name: 'Réglages · Sources — diagnostic par instance', hooks: deskHooks({
    tab: 'settings', snap: { ...snapshot, body: { ...baseBody(),
      watchers: [
        { id: 'suivi-1', repo: 'equipe/doc', provider: 'gitlab' },
        { id: 'suivi-2', repo: 'equipe/code', provider: 'gitlab', host: 'git.exemple.fr' },
        { id: 'suivi-3', repo: 'equipe/site', provider: 'gitlab', host: 'git.interne.fr' },
      ],
      gh: { ok: null }, tokenScopes: { ok: null },
      gitlab: { ok: false, status: 401, code: 'auth-rejected' },
      gitlabHosts: {
        'git.exemple.fr': { ok: false, status: 503, code: 'http' },
        'git.interne.fr': { ok: false, status: 403, code: 'ratelimit' },
      },
    } },
  }) },
  { name: 'Réglages · Sources — sans dépôt GitHub suivi', hooks: deskHooks({ snap: { ...snapshot, body: { ...snapshot.body, watchers: [], gh: { ok: null, skipped: 'Aucune veille GitHub suivie' }, gitlab: { ok: null, skipped: 'Aucune veille GitLab suivie' }, tokenScopes: { ok: null, skipped: 'Aucune veille GitHub suivie' } } }, tab: 'settings', settingsSection: 'source' }) },
  // Vérifier l’affichage du nom personnalisé enregistré dans les deux thèmes.
  { name: 'Réglages · Identifiants', hooks: deskHooks({ tab: 'settings', settingsSection: 'creds' }) },
  { name: 'Réglages · Diagnostic', hooks: deskHooks({ tab: 'settings', settingsSection: 'diagnose' }) },
  { name: 'Réglages · Version et mises à jour', hooks: deskHooks({ tab: 'settings', settingsSection: 'update', update: { current: '0.8.45', latest: '0.9.0', hasUpdate: true, command: 'dsh plugin add dabou-dsh-superagent@0.9.0' } }) },
  { name: 'Bannière de mise à jour', hooks: deskHooks({ update: { current: '0.8.45', latest: '0.9.0', hasUpdate: true } }) },
  { name: 'Notification · Enregistrement réussi', hooks: deskHooks({ notice: { id: 't1', text: 'Enregistré : MYCF711/dsh-session-superagent', tone: 'info' } }) },
  { name: 'Notification · Erreur', hooks: deskHooks({ notice: { id: 't2', text: 'Échec de l’enregistrement : gh: Not Found (HTTP 404)', tone: 'error' } }) },
  { name: 'Glossaire', hooks: deskHooks({ glossary: true }) },
  { name: 'Vue d’ensemble filtrée sur les erreurs', hooks: [{ loading: false, error: null, body: snapshot.body }, 'overview', null, blankForm, '', '', false, null, null, {}, '', false, null, false, 'source', null, null, false, 'error'] },
  { name: 'Vue d’ensemble sans suivi', hooks: [{ loading: false, error: null, body: { sessionGoal: null, sessionTitle: 'Nouvelle session', credentials: { token: 'none', sshKeyPath: 'none' }, watchers: [] } }, 'overview', null, blankForm, '', '', false, null, null, {}, '', false, null, false, 'source', null, null] },
  { name: 'Décisions sans suivi', hooks: [{ loading: false, error: null, body: { sessionGoal: null, sessionTitle: 'Nouvelle session', credentials: {}, watchers: [] } }, 'judge', null, blankForm, '', '', false, null, null, {}, '', false, null, false, 'source', null, null] },
  // États vide / erreur / suspendu : ces trois états n’avaient jamais été capturés ; chacun produit shot-empty / shot-error / shot-paused
  { name: 'Aucun suivi', hooks: deskHooks({ snap: emptySnapshot }) },
  { name: 'Suivi en erreur', hooks: deskHooks({ snap: errorSnapshot }) },
  // Issue 148 : gh non connecté à la première vérification, proposer les réglages des identifiants.
  { name: 'gh non connecté (première vérification)', hooks: deskHooks({ snap: ghMissingSnapshot }) },
  { name: 'Suivi suspendu', hooks: deskHooks({ snap: pausedSnapshot }) },
  { name: 'Vérifications interrompues en mode sans interface', hooks: deskHooks({ snap: stalledSnapshot }) },
  { name: 'Échec du chargement', hooks: [{ loading: false, error: 'Failed to fetch', body: null }, 'overview', null, blankForm, '', '', false, null, null, {}, '', false, null, false, 'source', null, null] },
]

const orbitWatchers = [
  // Inclure le numéro, le titre et la date du dernier réveil dans le premier élément.
  { repo: 'MYCF711/dsh-go', sessionId: 'session-c0a5847a-d34c-4281-8521-54384849d956', title: 'Développer une extension DSH en Go', enabled: true, intervalSec: 120, lastPoll: new Date(Date.now() - 83000).toISOString(), lastWake: new Date(Date.now() - 3600000).toISOString(), lastWakeCount: 2, lastWakeItem: { number: '128', title: 'La version 0.2.3 signale « tool already registered »', kind: 'issue' }, activeHours: '09:00-23:00', isolated: true, workdir: 'E:/temp/iso', receipt: { state: 'delivered-waiting', since: new Date(Date.now() - 3600000).toISOString(), ageMs: 3600000 } },
  { repo: 'MYCF711/dsh-go', sessionId: 'session-685dfadb-f641-4a4f-95d7-6b659ee238d6', title: 'Faire le point', enabled: false, intervalSec: 120, lastPoll: new Date(Date.now() - 3 * 3600000).toISOString(), activeHours: '09:00-23:00' },
  { repo: 'acme/web', sessionId: 'session-7f7155cf-20f0-4d9a', title: 'Corriger un défaut de l’interface', enabled: true, intervalSec: 60, lastPoll: new Date(Date.now() - 5000).toISOString(), consecutiveFailures: 2, nextAt: new Date(Date.now() + 45000).toISOString(), lastError: 'API GitHub : 401. Reconnectez-vous avec gh auth login ou saisissez un jeton dans le panneau.' },
]

const shown = ONLY_NAME ? scenarios.filter((s) => matchesOnly(s.name)) : scenarios
const sessionSnapshot = {
  ...snapshot,
  body: {
    ...snapshot.body,
    sessionTitle: 'Session du projet',
    watchers: snapshot.body.watchers.filter((watcher) => watcher.sessionId === 's1'),
  },
}
const sessionScenarios = [
  // Issue #97 : le volet de session a désormais un point d'entrée compact vers le
  // tableau de bord des tickets — une rubrique affichée, les autres montées mais
  // masquées (saisie conservée entre rubriques, sans sessionStorage).
  { name: 'Panneau de session · Salles', hooks: modularHooks({ snap: sessionSnapshot }) },
  { name: 'Panneau de session · Tickets (sélecteur compact)', hooks: modularHooks({ snap: sessionSnapshot, tab: 'modular:records' }) },
  { name: 'Panneau de session · Brouillon (sélecteur compact)', hooks: modularHooks({ snap: sessionSnapshot, tab: 'modular:draft' }) },
  { name: 'Panneau de session · Édition sur place', hooks: editingHooks(false, sessionSnapshot) },
  { name: 'Panneau de session sans suivi', hooks: deskHooks({ snap: emptySnapshot }) },
]
const sessionShown = ONLY_NAME ? sessionScenarios.filter((s) => matchesOnly(s.name)) : sessionScenarios

// Jetons de repli : **ils doivent porter les vrais noms** (l’ancienne version écrivait ici --dsw-alias-border-default / success-500 / accent-primary,
// des noms inexistants sur l’hôte, si bien que l’aperçu donnait l’illusion d’un rendu « sans couleur »). Deux jeux, clair et sombre, pour voir la mise en page hors ligne.
const LIGHT = `--dsw-alias-label-primary:#1f2328;-webkit-...`
const lightTokens = `
  --dsw-alias-label-primary:#1f2328; --dsw-alias-label-primary-foreground:#ffffff;
  --dsw-alias-label-secondary:#59636e; --dsw-alias-label-tertiary:#6e7781;
  --dsw-alias-label-caption:#818b98; --dsw-alias-label-dimmed:#a8b1bb;
  --dsw-alias-bg-base:#ffffff; --dsw-alias-bg-layer-1:#ffffff; --dsw-alias-bg-layer-2:#f6f8fa;
  --dsw-alias-bg-layer-3:#eef1f4; --dsw-alias-bg-module-platform:#f6f8fa; --dsw-alias-bg-mask-1:rgba(31,35,40,.35);
  --dsw-alias-border-l2:#e6eaef; --dsw-alias-border-l3:#d8dee4; --dsw-alias-border-l4:#c6cdd5;
  --dsw-alias-brand-primary:#0969da; --dsw-alias-link:#0969da;
  --dsw-alias-state-success-primary:#1a7f37; --dsw-alias-state-warn-primary:#9a6700;
  --dsw-alias-state-error-primary:#cf222e; --dsw-alias-state-business-primary:#0969da;
  --dsw-alias-state-idle-primary:#8c959f;
  --dsw-alias-button-primary-fill:#1f883d; --dsw-alias-button-primary-hover:#1a7f37;
  --dsw-alias-button-ghost-active-fill:#eef1f4; --dsw-alias-button-ghost-active-border:#d8dee4;
  --dsw-alias-interactive-bg-hover:#f3f4f6; --dsw-alias-interactive-bg-active:#eceff2;
  --dsw-alias-toast-bg:#24292f; --dsw-alias-tooltip-bg:#24292f;
  --dsw-elevation-soft:0 1px 3px rgba(31,35,40,.08); --dsw-elevation-prominent:0 8px 24px rgba(31,35,40,.14);
  --dsw-shadow-lv3:0 8px 24px rgba(31,35,40,.14); --dsw-static-neutral-bluish-00:#ffffff;
`
const darkTokens = `
  --dsw-alias-label-primary:#e6edf3; --dsw-alias-label-primary-foreground:#0d1117;
  --dsw-alias-label-secondary:#a9b4bf; --dsw-alias-label-tertiary:#8b949e;
  --dsw-alias-label-caption:#7d8590; --dsw-alias-label-dimmed:#6e7681;
  --dsw-alias-bg-base:#0d1117; --dsw-alias-bg-layer-1:#141a21; --dsw-alias-bg-layer-2:#161b22;
  --dsw-alias-bg-layer-3:#1c232c; --dsw-alias-bg-module-platform:#161b22; --dsw-alias-bg-mask-1:rgba(1,4,9,.6);
  --dsw-alias-border-l2:#21262d; --dsw-alias-border-l3:#30363d; --dsw-alias-border-l4:#3d444d;
  --dsw-alias-brand-primary:#4493f8; --dsw-alias-link:#4493f8;
  --dsw-alias-state-success-primary:#3fb950; --dsw-alias-state-warn-primary:#d29922;
  --dsw-alias-state-error-primary:#f85149; --dsw-alias-state-business-primary:#4493f8;
  --dsw-alias-state-idle-primary:#6e7681;
  --dsw-alias-button-primary-fill:#238636; --dsw-alias-button-primary-hover:#2ea043;
  --dsw-alias-button-ghost-active-fill:#21262d; --dsw-alias-button-ghost-active-border:#30363d;
  --dsw-alias-interactive-bg-hover:#1c2128; --dsw-alias-interactive-bg-active:#22272e;
  --dsw-alias-toast-bg:#30363d; --dsw-alias-tooltip-bg:#30363d;
  --dsw-elevation-soft:0 1px 3px rgba(1,4,9,.4); --dsw-elevation-prominent:0 8px 24px rgba(1,4,9,.6);
  --dsw-shadow-lv3:0 8px 24px rgba(1,4,9,.6); --dsw-static-neutral-bluish-00:#ffffff;
`

// Afficher les deux thèmes côte à côte pour repérer les écarts de présentation.
const sectionsForTheme = shown.map((scenario) => {
  hookQueue = scenario.hooks
  hookIndex = 0
  const tree = Desk({})
  return '<h2 class="preview-title">' + scenario.name + '</h2>' + '<div class="preview-frame">' + render(tree) + '</div>'
}).join('')

const sessionSectionsForTheme = sessionShown.map((scenario) => {
  hookQueue = scenario.hooks
  hookIndex = 0
  const tree = SessionDesk({ sessionId: 's1' })
  // #129 : le volet de session est un cadre à part — il reprend sa largeur réelle
  // (520 px en bureau, 350 px en mode étroit, d'après le banc de session du dépôt)
  // pour que ses sélecteurs CSS dédiés s'appliquent enfin dans l'aperçu.
  return '<h2 class="preview-title">' + scenario.name + '</h2>' + '<div class="preview-frame preview-frame--session">' + render(tree) + '</div>'
}).join('')

const headerSection = (() => {
  hookQueue = [null, false]
  hookIndex = 0
  const tree = HeaderUtility({ sessionId: 's1' })
  return '<h2 class="preview-title">En-tête de session</h2><div class="preview-frame">' + render(tree) + '</div>'
})()

const orbitSection = (() => {
  hookQueue = [orbitWatchers, true, { x: 200, y: 400 }]
  hookIndex = 0
  const tree = Orbit()
  return '<h2 class="preview-title">Fenêtre Orbit ouverte depuis la barre d’état</h2>'
    + '<div class="preview-popover">' + render(tree) + '<div class="preview-mask">Dans DSH, la fenêtre flotte au-dessus de ce contenu.</div></div>'
})()

const ONLY_POPOVER = process.argv.includes('--popover')
const outArg = process.argv.slice(2).find((a) => !a.startsWith('--') && a.endsWith('.html')) || OUT

const themePopover = (label, tokens) => '<section>'
  + '<h1 class="theme-name">' + label + '</h1>'
  + '<div class="themed" style="' + tokens.split(String.fromCharCode(10)).join(' ') + '">'
  + orbitSection
  + '</div></section>'

const themeBlock = (label, tokens) => '<section>'
  + '<h1 class="theme-name">' + label + '</h1>'
  + '<div class="themed" style="' + tokens.split(String.fromCharCode(10)).join(' ') + '">'
  + (ONLY_NAME ? '' : orbitSection)
  + headerSection
  + '<h2 class="preview-title">Vue globale</h2>' + sectionsForTheme
  + sessionSectionsForTheme
  + '</div></section>'



const html = '<!doctype html><html lang="fr"><meta charset="utf-8"><title>Aperçu du panneau SuperAgent en thèmes clair et sombre</title>'
  + '<style>'
  + 'body{font:14px/1.45 -apple-system,"Segoe UI",system-ui,sans-serif;background:#eef1f4;margin:0;padding:24px;color:#1f2328}'
  + '.theme-name{font-size:18px;margin:28px 0 4px}'
  + '.preview-title{margin:20px 0 8px;font-size:15px;opacity:.7;color:inherit}'
  + (process.argv.includes('--mobile') ? '.preview-frame{width:600px !important}' : '')
  + '.preview-frame{width:900px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l3);'
  + 'border-radius:12px;min-height:120px;max-height:820px;overflow:auto;color:var(--dsw-alias-label-primary)}'
  // #129 : largeur réelle du volet de session — 520 px en bureau (banc de session : minmax(0,520px)) ;
  // en mode étroit le banc passe à 50vw, soit 350 px à 700 px de viewport. La règle sans !important
  // suit .preview-frame ; la règle mobile suit la règle 600px !important et gagne à l'ordre source.
  + '.preview-frame--session{width:520px}'
  + (process.argv.includes('--mobile') ? '.preview-frame--session{width:350px !important}' : '')
  // Issue 145 : --width=N impose la largeur de tous les cadres (captures statiques).
  + (FRAME_WIDTH ? '.preview-frame{width:' + FRAME_WIDTH + 'px !important}' : '')
  // Captures de formulaires longs : le cadre a max-height:820px + overflow:auto (comme le
  // volet réel) — --frame-tall lève cette limite pour qu'une capture statique montre
  // l'intégralité du formulaire (sinon le contrôle concerné reste sous le repli).
  + (process.argv.includes('--frame-tall') ? '.preview-frame{max-height:none!important}' : '')
  + '.dt-page{height:auto!important;max-height:none!important}'
  + '.preview-popover svg{width:20px;height:20px;display:block}'
  + '.preview-popover button{height:20px}'
  + (process.argv.includes('--mobile') ? '.preview-popover{width:360px !important;padding:12px !important}' : '')
  + '.preview-popover .sa-dock-row{background:var(--dsw-alias-bg-layer-2)}'
  + '.preview-popover .sa-dock-row + .sa-dock-row{border-top:0.5px solid var(--dsw-alias-border-l2)}'
  + '.preview-mask{position:absolute;inset:0;background:rgba(128,128,128,.35);border-radius:12px;display:flex;align-items:center;justify-content:center;color:#fff;font:12px system-ui}'
  + '.preview-popover{position:relative;width:400px;margin:8px 0 4px;padding:24px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l3);border-radius:12px}'
  + '.preview-popover .sa-dock-panel{position:static!important;left:auto!important;bottom:auto!important;width:368px!important}'
  + DOCK_CSS
  + PORTED_CSS
  + '* { outline: 0; }'
  + (process.argv.includes('--outline') ? '.dt-page > * { outline: 1px dashed #f0f !important; }' : '')
  + '</style>'
  + (process.argv.includes('--measure') ? '<script>window.addEventListener("load", function () { var body = document.querySelectorAll(".dt-ticket-body")[0]; var rows = []; rows.push("body h" + Math.round(body.getBoundingClientRect().height)); Array.prototype.forEach.call(body.children, function (el) { var r = el.getBoundingClientRect(); rows.push((el.className.split(" ")[0] || el.tagName) + " h" + Math.round(r.height) + " " + (el.textContent || "").slice(0, 14)); }); var pre = document.createElement("pre"); pre.id = "measure"; pre.textContent = rows.join(" | "); document.body.insertBefore(pre, document.body.firstChild); });</script>' : '')
  + '<div style="font:13px/1.5 system-ui;opacity:.75">Aperçu de la navigation du plugin, généré avec le DOM de client.js et les styles de DSH. '
  + 'La vue globale, le panneau de session, l’en-tête et le Dock/Orbit utilisent ici des couleurs de démonstration. DSH fournit les couleurs exactes dans --dsw-alias-*.</div>'
  + (ONLY_POPOVER
    ? (process.argv.includes('--dark') ? themePopover('Thème sombre', darkTokens) : themePopover('Thème clair', lightTokens) + themePopover('Thème sombre', darkTokens))
    : (process.argv.includes('--dark') ? themeBlock('Thème sombre', darkTokens) : themeBlock('Thème clair', lightTokens) + themeBlock('Thème sombre', darkTokens)))

// #129 : chaque cadre reçoit un identifiant distinct (preview-frame-N), attribué dans l'ordre
// du document — les deux thèmes partagent le même fichier, les identifiants restent donc uniques.
// Les outils de mesure ciblent ainsi un cadre précis sans deviner sa position.
// Les exemples clair et sombre partagent le document. Qualifier également
// les champs et leurs références pour qu’un clic reste dans le même exemple.
const identifiedHtml = html.split(/(?=<div class="preview-frame)/).map((part, index) => {
  if (!index) return part
  const prefix = 'preview-frame-' + index
  const scoped = part.replace(/ (id|for|aria-labelledby|aria-describedby|aria-controls)="([^"]+)"/g,
    (_, key, ids) => ' ' + key + '="' + ids.split(/\s+/).map(id => prefix + '-' + id).join(' ') + '"')
  return scoped.replace(/^<div /, '<div id="' + prefix + '" ')
}).join('')

writeFileSync(outArg, identifiedHtml)
console.log('Fichier généré : ' + outArg)
console.log('Taille en octets : ' + Buffer.byteLength(identifiedHtml))
