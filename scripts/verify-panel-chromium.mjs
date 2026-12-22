// Recette Chromium du panneau, des réglages, de l’anneau et de sa confirmation.
// Le client du dépôt utilise React et les composants fournis par DSH.
// Le serveur de recette utilise la boucle locale, hors de la WebView réelle de DSH.
//
// U1 couvre les réponses tardives, les brouillons, les changements de dépôt et les enregistrements.
// U5 vérifie l’origine de la liste des modèles dans les deux périmètres.
// Un serveur local injecte des délais et des pannes, sans consulter les forges ni les modèles.
//
// Résolution des chemins seuls avec node scripts/verify-panel-chromium.mjs --print-paths
// Le bac à sable ego-browser nodejs ne reprend ni le répertoire ni les variables du parent.
// Indiquer la racine dans le préambule. Exemple Git Bash
//     { echo "process.env.DSH_SUPERAGENT_REPO='$(pwd -W)'"; cat scripts/verify-panel-chromium.mjs; } | ego-browser nodejs
// Avec Node, le script déduit le dépôt à partir de son emplacement.
//
// Priorité du dépôt · DSH_SUPERAGENT_REPO, emplacement du script, puis répertoire courant.
// Priorité de DSH · DSH_ASAR et DSH_ELECTRON ensemble, DSH_INSTALL_ROOT, puis DSH_INSTALL_SCAN.
// La recherche retient l’installation complète la plus récente sous Windows et macOS.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

function fail(message) {
  console.error('verify-panel-chromium: ' + message)
  process.exit(2)
}

// Vérifier ensuite la présence de client.js et du manifeste.
function resolveRepo(env, importUrl, cwd) {
  if (env.DSH_SUPERAGENT_REPO) return resolve(env.DSH_SUPERAGENT_REPO)
  if (typeof importUrl === 'string' && importUrl.startsWith('file:') && !importUrl.includes('[eval')) {
    return resolve(dirname(fileURLToPath(importUrl)), '..')
  }
  return cwd
}

const REPO = resolveRepo(process.env, import.meta.url, process.cwd())
if (!REPO || !existsSync(join(REPO, 'client.js')) || !existsSync(join(REPO, 'package.json'))) {
  fail('Racine invalide (' + (REPO || 'introuvable') + '). Définissez DSH_SUPERAGENT_REPO sur le dossier contenant client.js.')
}
// Charger la liste unique des scénarios avec un chemin absolu, même lors de la lecture depuis stdin.
const { GATE_MODEL_SCENARIOS, GATE_MODEL_SCENARIO_IDS } = await import(
  pathToFileURL(join(REPO, 'scripts', 'gate-model-scenarios.mjs')).href)
const { repositoryRule, simulateRepositoryEvent, deliveryWindow } = await import(
  pathToFileURL(join(REPO, 'lib', 'repository-rules.js')).href)

// Le contrôle hors ligne compare les scénarios déclarés et les appels réels du banc.
if (process.argv.includes('--list-scenarios')) {
  const suiteSource = readFileSync(join(REPO, 'scripts', 'verify-panel-chromium.mjs'), 'utf8')
  const registered = [...suiteSource.matchAll(/gateScenarioCheck\(\s*'([A-Za-z0-9-]+)'/g)].map((match) => match[1])
  console.log(JSON.stringify({ declared: GATE_MODEL_SCENARIO_IDS, registered, total: registered.length }, null, 2))
  process.exit(0)
}
const { loadInstalledAssets, resolveUiModules } = await import(pathToFileURL(join(REPO, 'scripts', 'lib-chromium-modules.mjs')).href)
const { resolveChromiumInstall } = await import(pathToFileURL(join(REPO, 'scripts', 'lib-chromium-install.mjs')).href)
let install
try { install = resolveChromiumInstall() } catch (error) { fail(error.message) }
const ASAR = install.asar
const ELECTRON = install.electron
const FRONTEND = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-web-frontend`
const THEME_CLIENT = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js`
const SCREENSHOTS = process.env.DSH_PANEL_ARTIFACTS ? resolve(process.env.DSH_PANEL_ARTIFACTS) : null
// Les captures étroites du ticket 35 sont distinctes des références versionnées.
const ISSUE35_ARTIFACTS = process.env.DSH_ISSUE35_ARTIFACTS
  ? resolve(process.env.DSH_ISSUE35_ARTIFACTS)
  : join(REPO, 'tmp-artifacts', 'issue-35')
const ISSUE35_ARTIFACTS_SOURCE = process.env.DSH_ISSUE35_ARTIFACTS
  ? 'env:DSH_ISSUE35_ARTIFACTS'
  : 'default:tmp-artifacts/issue-35'
// Le ticket 58 utilise son propre répertoire pour les captures des plages horaires.
const ISSUE58_ARTIFACTS = process.env.DSH_ISSUE58_ARTIFACTS
  ? resolve(process.env.DSH_ISSUE58_ARTIFACTS)
  : join(REPO, 'tmp-artifacts', 'issue-58')

// Résolution des chemins sans démarrage du navigateur.
if (process.argv.includes('--print-paths')) {
  console.log(JSON.stringify({
    repo: REPO,
    installRoot: install.root,
    asar: ASAR,
    electron: ELECTRON,
    source: install.source,
    frontend: FRONTEND,
    themeClient: THEME_CLIENT,
    issue35Artifacts: ISSUE35_ARTIFACTS,
    issue35ArtifactsSource: ISSUE35_ARTIFACTS_SOURCE,
  }, null, 2))
  process.exit(0)
}
const SESSION_ID = 'session-panel-chromium-fixture'
const ISSUE58_REPO = 'fixture/active-hours'
const ISSUE60_REPO = 'fixture/only-new-comments'
// Un espace neuf évite de réutiliser des écouteurs ou une page lors de la reprise.
const SPACE_NAME = 'dsh-full-panel-chromium-deep-ui-' + String(Date.now())
const results = []
const observations = []
const artifacts = []
const deskCaptures = []
// Les vues de référence ne sont produites que sur demande explicite.
const DESK_VIEWS = new Set(['overview', 'judge', 'trigger', 'repository', 'orbit-open', 'orbit-modal', 'settings-source', 'settings-creds', 'settings-update', 'settings-diagnose', 'settings-goal'])
const apiLog = []
const isSimulation = row => {
  if (row.method !== 'POST' || row.path !== '/session-superagent/watch') return false
  try {
    const body = JSON.parse(row.body)
    return body.action === 'simulate' && Object.keys(body).sort().join(',') === (body.previousFailure === true
      ? 'action,event,previousFailure,repositoryRule' : 'action,event,repositoryRule')
  } catch { return false }
}
const isAccessCheck = row => {
  if (row.method !== 'POST' || row.path !== '/session-superagent/watch') return false
  try {
    const body = JSON.parse(row.body)
    return body.action === 'previewAccess' && body.sessionId === SESSION_ID && body.repo === 'gitlab:acme/widgets'
      && Object.keys(body).sort().join(',') === 'action,repo,repositoryRule,sessionId'
  } catch { return false }
}
const isIssue58WatchMutation = (row) => {
  if (row.method === 'GET' || row.path !== '/session-superagent/watch') return false
  try { return JSON.parse(row.body || '{}').repo === ISSUE58_REPO } catch { return false }
}
const isIssue60WatchMutation = (row) => {
  if (row.method === 'GET' || row.path !== '/session-superagent/watch') return false
  try { return JSON.parse(row.body || '{}').repo === ISSUE60_REPO } catch { return false }
}
const debugLines = []
const debug = (line) => debugLines.push(line)
const unverified = [
  'Le vrai client.js et les composants de DSH sont chargés dans Chromium avec des services locaux simulés.',
  'La session est transmise au panneau. L’anneau obtient ses données de /state.',
  'Les règles, modèles, aperçus et sauvegardes utilisent une API locale sans modèle ni serveur de production.',
  'Les seuls enregistrements autorisés concernent les scénarios locaux 58, 60 et les règles. Les deux essais de suppression doivent recevoir une réponse 403.',
  'Aucune écriture auprès des forges. La lecture d’écran, le tactile et les méthodes de saisie restent à vérifier.',
]

function check(name, pass, detail) {
  const row = { name, pass: Boolean(pass), detail }
  results.push(row)
  const line = `${row.pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`
  debug(line)
  console.log(line)
  return row.pass
}

// Les scénarios U1 et U5 sont déclarés dans gate-model-scenarios.mjs.
// Contrôler leur unicité et leur exécution intégrale à la fin de la recette.
const registeredGateScenarios = []
function gateScenarioCheck(id, pass, detail) {
  const name = GATE_MODEL_SCENARIOS[id]
  if (!name) throw new Error('Scénario de validation inconnu · ' + id)
  if (registeredGateScenarios.includes(id)) throw new Error('Scénario de validation déjà enregistré · ' + id)
  registeredGateScenarios.push(id)
  return check(name, pass, detail)
}

// Une exécution incomplète doit produire un code de sortie non nul.
function assertAllGateScenariosRan() {
  const missing = GATE_MODEL_SCENARIO_IDS.filter((id) => !registeredGateScenarios.includes(id))
  const extra = registeredGateScenarios.filter((id) => !GATE_MODEL_SCENARIO_IDS.includes(id))
  if (missing.length === 0 && extra.length === 0 && registeredGateScenarios.length === GATE_MODEL_SCENARIO_IDS.length) return
  throw new Error('Scénarios incomplets · ' + registeredGateScenarios.length
    + '/' + GATE_MODEL_SCENARIO_IDS.length
    + (missing.length ? ', absents · ' + missing.join(',') : '')
    + (extra.length ? ', inattendus · ' + extra.join(',') : ''))
}

function observe(name, detail) {
  observations.push({ name, detail })
  const line = `OBSERVE ${name} ${JSON.stringify(detail)}`
  debug(line)
  console.log(line)
}

function sha256(body) {
  return createHash('sha256').update(body).digest('hex')
}

const CAPTURE_FACADE = `
Object.defineProperty(navigator, 'language', { configurable: true, value: 'fr-FR' });
window.__captureErrors = [];
window.__networkViolations = [];
window.__slotEvents = [];
window.__registrations = {};
window.__requiredModules = [];
window.__ModuleLoader__ = {
  create(options) {
    window.__capturedModules = options.staticModules;
    window.__captured = true;
    throw new Error('intentional-capture-stop: staticModules captured; DSH application boot not started');
  },
  load(options) {
    window.__clientFactory = options.factory;
    window.__clientModuleId = options.id;
    window.__clientCaptured = true;
  },
};
window.addEventListener('error', (event) => {
  window.__captureErrors.push({ kind: 'error', message: String(event.message || event.error || '') });
});
window.addEventListener('unhandledrejection', (event) => {
  window.__captureErrors.push({ kind: 'unhandledrejection', message: String(event.reason || '') });
});
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const raw = typeof input === 'string' ? input : input && input.url;
  const url = new URL(raw, location.href);
  if (url.origin !== location.origin) {
    const detail = { url: url.href, method: init?.method || 'GET' };
    window.__networkViolations.push(detail);
    return Promise.reject(new Error('Requête externe interdite dans le banc · ' + url.href));
  }
  // Sans cache no-store, Chromium regroupe les GET simultanés sur une même URL.
  // Les scénarios U1-V3 et U5-V2b doivent pouvoir inverser les réponses de deux lectures.
  return nativeFetch(input, { ...(init || {}), cache: 'no-store' });
};
`

const HARNESS_CSS = `
html, body { margin: 0; min-height: 100%; background: var(--dsw-alias-bg-base, #101114); }
body { color: var(--dsw-alias-label-primary, #f4f4f5); font-family: var(--dsw-font-family, system-ui, sans-serif); }
#root { display: none !important; }
#app { height: 100vh; min-height: 640px; }
#orbit-app { position: fixed; right: 32px; bottom: 32px; z-index: 20; }
/* Ticket 35 · Conteneur étroit du compositeur.
   La confirmation serait coupée sans portail vers body. */
#dock-app { position: fixed; left: 16px; bottom: 16px; width: 340px; height: 96px; overflow: hidden; contain: layout paint; transform: translateZ(0); z-index: 20; visibility: hidden; }
button, input, textarea { font: inherit; }
`

const HARNESS_MODULE = `
try {
  const deadline = Date.now() + 15000;
  while (!window.__captured && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  if (!window.__captured) throw new Error('Modules statiques de DSH absents');
  const modules = await (${resolveUiModules.toString()})(window.__ModuleLoader__, window.__capturedModules, window.__uiPaths);
  const React = modules.react;
  const ReactDOM = modules['react-dom/client'];
  const primitives = modules['@deepseek-ai/dsh-client-ui-primitives'];
  await import('/client.js');
  if (!window.__clientCaptured) throw new Error('Le module client.js ne s’est pas enregistré');
  const localRequire = (name) => {
    window.__requiredModules.push(name);
    if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
    if (name === 'cordis' || name === 'zod') return {};
    throw new Error('Module absent de DSH · ' + name);
  };
  const plugin = window.__clientFactory(localRequire);
  const services = {
    layout: { selectPanel() {} },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: { '${SESSION_ID}': { title: 'Session de recette' } } }) }, refresh: async () => {} },
  };
  const ctx = {
    get: (name) => services[name],
    effect(fn) { return fn(); },
    slots: {
      inject(name, fn) {
        window.__slotEvents.push({ type: 'inject', name });
        return fn();
      },
      register(options, Component) {
        window.__registrations[options.name + '#' + (options.key || options.id)] = { options, Component };
        window.__slotEvents.push({ type: 'register', name: options.name, id: options.id });
        return () => { window.__slotEvents.push({ type: 'dispose', id: options.id }); };
      },
    },
  };
  plugin.apply(ctx);
  const desk = window.__registrations['main#session-superagent'];
  const orbit = window.__registrations['conversation.composer.dock#session-superagent-orbit'];
  if (!desk || typeof desk.Component !== 'function') throw new Error('Le panneau global est absent');
  if (!orbit || typeof orbit.Component !== 'function') throw new Error('L’anneau de SuperAgent ne s’est pas enregistré');
  window.__verifyMeta = {
    reactVersion: React.version,
    primitiveExportCount: Object.keys(primitives).length,
    orbitPrimitives: Object.keys(primitives).filter((key) => /MenuSurface|DisclosureRow|AnchoredPosition|DismissOnOutside/.test(key)),
    moduleNames: Object.keys(modules),
    primitivesIdentity: primitives === modules['@deepseek-ai/dsh-client-ui-primitives'],
    clientModuleId: window.__clientModuleId,
    desk: { ...desk.options, componentType: typeof desk.Component, arity: desk.Component.length },
    orbit: { ...orbit.options, componentType: typeof orbit.Component, arity: orbit.Component.length },
    fixture: { targetSession: ${JSON.stringify(SESSION_ID)}, orbitProps: null, stateApi: '/session-superagent/state' },
    slotEvents: window.__slotEvents,
  };
  ReactDOM.createRoot(document.getElementById('app')).render(React.createElement(desk.Component));
  // Les suivis de l’anneau proviennent de /state et ne sont pas transmis par propriétés.
  ReactDOM.createRoot(document.getElementById('orbit-app')).render(React.createElement(orbit.Component));
  // Le second anneau est monté dans un dock étroit qui crée un contexte d’empilement.
  ReactDOM.createRoot(document.getElementById('dock-app')).render(React.createElement(orbit.Component));
  window.__harnessReady = true;
} catch (error) {
  window.__harnessError = String(error && error.stack || error);
  throw error;
}
`

function htmlFor(installed) {
  const styles = Object.keys(installed.assets).filter((name) => name.endsWith('.css'))
  const entry = Object.keys(installed.assets).find((name) => name.endsWith('.js') && /index-/.test(name))
  if (!entry) throw new Error('Point d’entrée JavaScript de DSH introuvable')
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recette Chromium de SuperAgent</title>
${styles.map((name) => `<link rel="stylesheet" href="/${name}">`).join('\n')}
<style>${Object.values(installed.themeStyles).join('\n')}</style>
<style>${HARNESS_CSS}</style>
<script>${CAPTURE_FACADE}
window.__uiPaths = ${JSON.stringify(Object.keys(installed.assets).filter((name) => name.startsWith('ui/')))};</script>
</head><body data-ds-dark-theme="true"><div id="root"></div><div id="app"></div><div id="orbit-app"></div><div id="dock-app"></div>
<script type="module" src="/${entry}"></script>
<script type="module">${HARNESS_MODULE.replaceAll('</script', '<\\/script')}</script>
</body></html>`
}

function makeFixture(version) {
  const now = Date.now()
  const iso = (ms) => new Date(now - ms).toISOString()
  const sessionId = SESSION_ID
  return {
    state: {
      locale: 'fr', brandName: 'SuperAgent', defaultAckLabels: { github: 'traité', gitlab: 'traité' }, routeBase: '/session-superagent', serverVersion: version,
      runningVersion: version, installedVersion: version,
      gitlabHosts: { 'git.exemple.fr': { ok: null, skipped: 'Aucun jeton GitLab configuré.' } },
      sessionTitle: 'Session de recette Chromium',
      sessionGoal: { objective: 'Objectif de recette', phase: 'active', revision: 1 },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      retryPolicy: { budgetAttempts: 6, slowCapMinutes: 120 },
      sessionUsage: { used: 2, cap: 12, capped: 0 },
      tokenScopes: { ok: true, scopes: ['repo', 'read:org'] },
      isolation: { roots: [], totalBytes: 0 },
      gh: { ok: true, version: 'gh version 2.101.0-fixture' },
      credentials: { token: 'configured', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      triageSignals: [
        { key: 'reopened', label: 'Ticket rouvert', kind: 'fact', weight: 100, default: true, why: 'Fait de test' },
        { key: 'comments', label: 'Commentaire reçu', kind: 'fact', weight: 10, default: true, why: 'Commentaire de test' },
        { key: 'unassigned', label: 'Sans attribution', kind: 'judgment', weight: 3, default: false, why: 'Jugement de test' },
      ],
      watchers: [
        {
          id: `acme/widgets#${sessionId}`, repo: 'acme/widgets', provider: 'github', sessionId,
          // La première veille définit le répertoire du projet dans les règles.
          workdir: 'D:/fixture/work/apple',
          title: 'Maintenance', intervalSec: 60, enabled: true, observe: false,
          isolated: false, activeHours: '', note: 'Traiter le ticket de test', ackLabel: 'traité',
          lastPoll: iso(15000), lastWake: iso(300000), lastError: null,
          filters: { labels: ['ai-fix'], ignoreLabels: [], onlyAssigned: false, onlyNewComments: false, assignee: null, allowAuthors: [] },
          priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
          history: [
            { at: iso(300000), numbers: [42], ok: true, reason: null },
            { at: iso(600000), numbers: [41], ok: false, reason: 'observe' },
          ],
          filteredLog: [{ number: 40, title: 'Élément filtré', reason: 'Robot', at: iso(120000) }],
          filterCounts: { Robot: 1 },
          events: [{ kind: 'wake', at: iso(300000), since: iso(600000), count: 1, text: 'Événement de réveil #42' }],
          quality: { itemsWoken: 2, itemsAcked: 1, actionRate: 0.5 },
          repoAccess: { repo: 'acme/widgets', push: true, hasIssues: true },
          daily: { days: 2, total: 2 },
        },
        {
          id: 'pr:gitlab:git.exemple.fr/acme/paused#session-paused-fixture', repo: 'acme/paused',
          provider: 'gitlab', host: 'git.exemple.fr', kind: 'pr', sessionId: 'session-paused-fixture',
          title: 'Revue hebdomadaire', intervalSec: 120, enabled: false, observe: true,
          isolated: false, activeHours: '09:00-23:00', note: '', ackLabel: 'traité',
          lastPoll: iso(900000), lastWake: null, lastError: null,
          deferReason: 'active-hours', lastDeferred: 'En attente hors plage active, de 9 h à 23 h',
          filters: { labels: [], ignoreLabels: [], onlyAssigned: false, onlyNewComments: false, assignee: null, allowAuthors: [] },
          priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
          history: [], filteredLog: [], filterCounts: {}, events: [],
          repoAccess: { repo: 'acme/paused', push: true, hasIssues: true },
        },
      ],
    },
    update: { current: version, latest: version, hasUpdate: false, command: 'fixture-no-command' },
    trace: {
      traces: [{
        number: '42', repo: 'acme/widgets', verdict: 'Réveil simulé', seen: iso(500000), reported: iso(400000),
        filtered: [{ at: iso(450000), reason: 'Événement filtré' }], absorbed: [],
        wakes: [{ at: iso(300000), ok: true }],
      }],
    },
    diagnose: { text: `session-superagent ${version}\nrouteBase=/session-superagent\nfixture=true` },
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

// Les tests pilotent les délais et les échecs par requête avec une séquence par dépôt.
// Les effets React du client doivent appliquer uniquement la réponse la plus récente.
const gateRace = {
  delays: [],
  failNext: false,
  seq: new Map(),
  requests: [],
}
// Numéroter et journaliser les demandes de modèles séparément.
const modelRace = {
  delays: [],
  seq: new Map(),
  requests: [],
}
const modelTagOfRepo = (repo) => String(repo || '').split('/').filter(Boolean).pop() || 'none'
function modelPayloadFor(repo, seq) {
  const tag = modelTagOfRepo(repo)
  return {
    ok: true,
    models: [
      { id: 'group/model-' + tag + '-' + seq, label: tag + ' modèle #' + seq },
      { id: 'group/shared-' + tag, label: tag + ' modèle partagé' },
    ],
  }
}

function gatePayloadFor(repo, seq) {
  const rules = [
    {
      id: 'secret', label: 'Protéger les identifiants', description: 'Ne joignez aucun jeton ni clé privée.',
      severity: 'error', triggers: ['issue.reply', 'merge'], type: 'regex',
      pattern: 'ghp_[A-Za-z0-9]{20,}', message: 'Remplacez les identifiants par <redacted>.', enabled: true,
    },
    {
      id: 'abs-path', label: 'Chemins absolus interdits', description: 'Évitez les chemins de disque locaux.',
      severity: 'warn', triggers: ['issue.reply'], type: 'regex',
      pattern: '(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]', message: 'Utilisez un chemin relatif au dépôt.', enabled: true,
    },
  ]
  const prompt = 'Dépôt ' + repo + ' · consigne #' + seq
  return {
    ok: true,
    repo,
    sources: [{ name: 'default', path: 'packages/dsh-gate/gates/default.json' }],
    config: { version: 1, name: 'default', rules, semantic: { enabled: false, model: 'group/deepseek-v4.1-flash-1017', prompt } },
    scopes: {
      default: { path: 'packages/dsh-gate/gates/default.json', exists: true, config: { rules } },
      user: { path: 'D:/fixture/home/.dsh/state/session-superagent/gates.json', exists: false, config: null },
      project: { path: repo + '/.superagent/gates.json', exists: false, config: null },
      local: { path: repo + '/.superagent/gates.local.json', exists: false, config: null },
    },
  }
}

async function startServer(installed, clientSource, fixture) {
  const html = htmlFor(installed)
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1')
      const method = request.method || 'GET'
      let requestBody = ''
      for await (const chunk of request) requestBody += chunk
      if (url.pathname.startsWith('/session-superagent')) {
        apiLog.push({ method, path: url.pathname + url.search, body: requestBody })
      }
      // Consommer les délais et erreurs dans l’ordre des appels.
      if (url.pathname === '/session-superagent/gates' && method === 'GET') {
        const repo = url.searchParams.get('repo') || ''
        const seq = (gateRace.seq.get(repo) || 0) + 1
        gateRace.seq.set(repo, seq)
        const delay = gateRace.delays.length > 0 ? Math.max(0, Number(gateRace.delays.shift()) || 0) : 0
        const fail = gateRace.failNext
        gateRace.failNext = false
        gateRace.requests.push({ method, path: url.pathname + url.search, repo, seq, delay, fail, receivedAt: Date.now() })
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
        if (fail) return json(response, 500, { ok: false, error: 'Échec de la première lecture' })
        return json(response, 200, gatePayloadFor(repo, seq))
      }
      if (url.pathname === '/session-superagent/gates/models' && method === 'GET') {
        const repo = url.searchParams.get('repo') || ''
        const seq = (modelRace.seq.get(repo) || 0) + 1
        modelRace.seq.set(repo, seq)
        const delay = modelRace.delays.length > 0 ? Math.max(0, Number(modelRace.delays.shift()) || 0) : 0
        modelRace.requests.push({ repo, seq, delay, receivedAt: Date.now() })
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
        return json(response, 200, modelPayloadFor(repo, seq))
      }
      if ((url.pathname === '/session-superagent/gates/preview' || url.pathname === '/session-superagent/gates/optimize') && method === 'POST') {
        gateRace.requests.push({ method, path: url.pathname, body: requestBody })
        return json(response, 200, url.pathname.endsWith('/preview')
          ? { ok: true, hits: [], semantic: { skipped: true } }
          : { ok: true, text: 'Consigne optimisée pour la recette' })
      }
      if (url.pathname === '/session-superagent/gates' && method === 'POST') {
        gateRace.requests.push({ method, path: url.pathname, body: requestBody })
        return json(response, 200, { ok: true, path: 'D:/fixture/work/damson/.superagent/gates.json', config: JSON.parse(requestBody || '{}') })
      }
      if (url.pathname === '/__fixture/workdir' && method === 'POST') {
        const next = JSON.parse(requestBody || '{}')
        fixture.state.watchers[0].workdir = String(next.repo || '')
        return json(response, 200, { ok: true, workdir: fixture.state.watchers[0].workdir })
      }
      if (url.pathname === '/__fixture/gate-delays' && method === 'POST') {
        const next = JSON.parse(requestBody || '{}')
        gateRace.delays = Array.isArray(next.delays) ? next.delays.map(Number) : []
        gateRace.failNext = next.failNext === true
        return json(response, 200, { ok: true, delays: gateRace.delays, failNext: gateRace.failNext })
      }
      if (url.pathname === '/__fixture/model-delays' && method === 'POST') {
        const next = JSON.parse(requestBody || '{}')
        modelRace.delays = Array.isArray(next.delays) ? next.delays.map(Number) : []
        return json(response, 200, { ok: true, delays: modelRace.delays })
      }
      if (method === 'GET' && url.pathname === '/session-superagent/state') return json(response, 200, fixture.state)
      if (method === 'GET' && url.pathname === '/session-superagent/update') return json(response, 200, fixture.update)
      if (method === 'GET' && url.pathname === '/session-superagent/trace') return json(response, 200, fixture.trace)
      if (method === 'GET' && url.pathname === '/session-superagent/diagnose') return json(response, 200, fixture.diagnose)
      if (method === 'GET' && url.pathname === '/session-superagent/client-note') return json(response, 200, { ok: true, fixture: true })
      // Le cas 58 écrit uniquement sur son dépôt fictif.
      if (url.pathname === '/session-superagent/watch' && method === 'POST') {
        const next = JSON.parse(requestBody || '{}')
        if (isSimulation({ method, path: url.pathname, body: requestBody })) {
          return json(response, 200, { ok: true, decision: simulateRepositoryEvent(repositoryRule(next.repositoryRule), next.event, next.previousFailure) })
        }
        if (isAccessCheck({ method, path: url.pathname, body: requestBody })) {
          if (apiLog.filter(isAccessCheck).length > 1) await new Promise(resolve => setTimeout(resolve, 450))
          return json(response, 200, { ok: true, provider: 'gitlab', host: 'gitlab.com', repo: 'acme/widgets', projectId: '51',
            forgeAccount: { status: 'verified', id: '24', login: 'alice' },
            forgeRights: { read: 'verified', comment: 'possible', label: 'unknown', ci: 'denied' },
            expectedTarget: 'verification', expectedProjectId: '51', expectedAccountId: '24',
            limits: ['Consultation des tâches à confirmer.'] })
        }
        if (next.repo === ISSUE58_REPO && next.sessionId === SESSION_ID) {
          const id = `${ISSUE58_REPO}#${SESSION_ID}`
          let entry = fixture.state.watchers.find((item) => item.id === id)
          if (!entry) {
            entry = {
              id, repo: ISSUE58_REPO, provider: 'github', sessionId: SESSION_ID,
              title: 'Test des plages multiples', intervalSec: 60, enabled: true, observe: false,
              isolated: false, activeHours: '', note: '', ackLabel: 'traité',
              lastPoll: new Date().toISOString(), lastWake: null, lastError: null,
              filters: { labels: [], ignoreLabels: [], onlyAssigned: false, onlyNewComments: false, assignee: null, allowAuthors: [] },
              priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
              history: [], filteredLog: [], filterCounts: {}, events: [],
              quality: { itemsWoken: 0, itemsAcked: 0, actionRate: 0 },
              repoAccess: { repo: ISSUE58_REPO, push: true, hasIssues: true }, daily: { days: 0, total: 0 },
            }
            fixture.state.watchers.push(entry)
          }
          if (typeof next.activeHours === 'string') entry.activeHours = next.activeHours
          return json(response, 200, { ok: true, id, activeHours: entry.activeHours, warnings: [] })
        }
        // Le cas 60 doit relire les filtres depuis /state.
        if (next.repo === ISSUE60_REPO && next.sessionId === SESSION_ID) {
          const id = `${ISSUE60_REPO}#${SESSION_ID}`
          let entry = fixture.state.watchers.find((item) => item.id === id)
          if (!entry) {
            entry = {
              id, repo: ISSUE60_REPO, provider: 'github', sessionId: SESSION_ID,
              title: 'Issue #60 Nouveaux commentaires uniquement fixture', intervalSec: 60, enabled: true, observe: false,
              isolated: false, activeHours: '', note: '', ackLabel: 'traité',
              lastPoll: new Date().toISOString(), lastWake: null, lastError: null,
              filters: { labels: [], ignoreLabels: [], onlyAssigned: false, onlyNewComments: false, assignee: null, allowAuthors: [] },
              priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
              history: [], filteredLog: [], filterCounts: {}, events: [],
              quality: { itemsWoken: 0, itemsAcked: 0, actionRate: 0 },
              repoAccess: { repo: ISSUE60_REPO, push: true, hasIssues: true }, daily: { days: 0, total: 0 },
            }
            fixture.state.watchers.push(entry)
          }
          if (next.filters && typeof next.filters === 'object') {
            entry.filters = { ...entry.filters, ...next.filters }
          }
          return json(response, 200, { ok: true, id, filters: entry.filters, warnings: [] })
        }
      }
      if (url.pathname.startsWith('/session-superagent/') && method !== 'GET') {
        return json(response, 403, { error: 'fixture-read-only · écriture interdite' })
      }
      if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        return response.end(html)
      }
      if (url.pathname === '/client.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        return response.end(clientSource)
      }
      const name = url.pathname.slice(1)
      const asset = installed.assets[name]
      if (asset) {
        response.writeHead(200, {
          'content-type': name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
        })
        return response.end(asset.body)
      }
      return json(response, 404, { error: 'not found', path: url.pathname })
    } catch (error) {
      return json(response, 500, { error: String(error && error.message || error) })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

if (process.argv.includes('--print-harness')) {
  console.log(htmlFor({ assets: { 'assets/index-test.js': {} }, themeStyles: {} }))
  process.exit(0)
}

const installed = loadInstalledAssets(install)
const repoPackage = JSON.parse(readFileSync(`${REPO}/package.json`, 'utf8'))
const clientSource = readFileSync(`${REPO}/client.js`, 'utf8')
const fixture = makeFixture(repoPackage.version)
const clientSha256 = sha256(clientSource)
const scriptSha256 = sha256(readFileSync(`${REPO}/scripts/verify-panel-chromium.mjs`))
const task = await taskSpace(SPACE_NAME)
const { server, origin } = await startServer(installed, clientSource, fixture)
const page = task.page('p1')
let completed = false
let chromium = 'unknown'
try {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await page.cdp('Page.bringToFront')
  console.log(`ENV ${JSON.stringify({
    origin, repoVersion: repoPackage.version, clientSha256, scriptSha256,
    frontendVersion: installed.frontendVersion, primitivesRange: installed.primitivesRange,
    asarSha256: installed.asarSha256,
    assets: Object.fromEntries(Object.entries(installed.assets).map(([name, asset]) => [name, { bytes: asset.body.length, sha256: asset.sha256 }])),
  })}`)
  await page.goto(origin)
  await page.waitForFunction(() => window.__harnessReady === true || window.__harnessError, undefined, { timeout: 25000 })
  const harnessError = await page.evaluate(() => window.__harnessError || null)
  if (harnessError) throw new Error(harnessError)
  await page.waitForFunction(() => document.querySelector('.dt-page h1')?.textContent === 'SuperAgent'
    && document.querySelectorAll('.dt-list > li.dt-ticket').length === 2, undefined, { timeout: 15000 })
  await page.waitForFunction(() => {
    const trigger = document.querySelector('#orbit-app .sa-orbit-trigger')
    const dockTrigger = document.querySelector('#dock-app .sa-orbit-trigger')
    return trigger && !trigger.classList.contains('is-loading') && trigger.getAttribute('aria-label')?.includes('total : 2')
      && dockTrigger && !dockTrigger.classList.contains('is-loading')
      && dockTrigger.getAttribute('aria-label')?.includes('total : 2')
  }, undefined, { timeout: 15000 })
  const browser = await page.evaluate(async () => ({
    userAgent: navigator.userAgent,
    highEntropy: navigator.userAgentData ? await navigator.userAgentData.getHighEntropyValues(['fullVersionList']) : null,
  }))
  chromium = browser.highEntropy?.fullVersionList?.find((item) => item.brand === 'Chromium')?.version
    || browser.userAgent.match(/Chrome\/([^ ]+)/)?.[1] || 'unknown'
  check('La page Chromium est chargée', /^\d+\./.test(chromium), { chromium, url: await page.url() })
  const meta = await page.evaluate(() => window.__verifyMeta)
  check('Le client utilise les composants et React fournis par DSH', /^\d+\.\d+\./.test(meta.reactVersion)
    && meta.primitivesIdentity && meta.primitiveExportCount > 0, meta)
  check('Enregistrement du panneau global', meta.desk.name === 'main'
    && meta.desk.key === 'session-superagent' && meta.desk.componentType === 'function', meta.desk)
  check('L’anneau du compositeur est enregistré et monté', meta.orbit.name === 'conversation.composer.dock'
    && meta.orbit.id === 'session-superagent-orbit' && meta.orbit.order === -10
    && meta.orbit.componentType === 'function' && meta.orbit.arity === 0
    && meta.fixture.targetSession === SESSION_ID && meta.fixture.stateApi === '/session-superagent/state',
  { orbit: meta.orbit, fixture: meta.fixture })
  const overview = await page.evaluate(() => ({
    title: document.querySelector('.dt-page h1')?.textContent,
    tabs: [...document.querySelectorAll('[role=tab]')].map((node) => ({ text: node.textContent, selected: node.getAttribute('aria-selected') })),
    watchers: document.querySelectorAll('.dt-list > li.dt-ticket').length,
    stats: document.querySelectorAll('.dt-stats .dt-stat').length,
    text: document.querySelector('.dt-page')?.innerText,
  }))
  check('La vue d’ensemble est entièrement affichée', overview.title === 'SuperAgent'
    && JSON.stringify(overview.tabs.map((item) => item.text)) === JSON.stringify(['Vue d’ensemble', 'Décisions', 'Déclencheurs', 'Réglages'])
    && overview.tabs[0]?.selected === 'true' && overview.watchers === 2 && overview.stats >= 4,
  { title: overview.title, tabs: overview.tabs, watchers: overview.watchers, stats: overview.stats })
  const shot = async (name) => {
    const issue58 = name.startsWith('trigger-active-hours')
    if (!issue58 && (!SCREENSHOTS || !DESK_VIEWS.has(name))) return
    const directory = issue58 ? ISSUE58_ARTIFACTS : SCREENSHOTS
    mkdirSync(directory, { recursive: true })
    const capture = async (basename) => {
      const path = join(directory, basename + '.png')
      await page.screenshot({ path, fullPage: true })
      if (!statSync(path).size) throw new Error('Capture vide · ' + path)
      artifacts.push(path)
      observe(name + ' · Capture enregistrée', { path })
    }
    if (issue58) {
      const windowInfo = await page.cdp('Browser.getWindowForTarget', {})
      if (windowInfo.bounds?.windowState === 'minimized') {
        await page.cdp('Browser.setWindowBounds', { windowId: windowInfo.windowId, bounds: { windowState: 'normal' } })
      }
      await page.cdp('Page.bringToFront')
      return capture(name)
    }
    // Laisser disparaître les notifications précédentes avant de figer les réglages.
    await page.waitForSelector('body > [role="alert"]', { state: 'hidden', timeout: 6000 })
    const theme = dark => page.evaluate(async selected => {
      if (selected) document.body.setAttribute('data-ds-dark-theme', 'true')
      else document.body.removeAttribute('data-ds-dark-theme')
      document.documentElement.style.colorScheme = selected ? 'dark' : 'light'
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const finite = [...document.querySelectorAll('[role="tablist"]')].flatMap(list => list.getAnimations({ subtree: true }))
        .filter(animation => Number.isFinite(animation.effect?.getTiming().iterations))
      await Promise.all(finite.map(animation => animation.finished.catch(() => undefined)))
    }, dark)
    await theme(true)
    await capture('panel-chromium-' + name)
    try {
      await theme(false)
      await capture('panel-chromium-' + name + '-light')
    } finally {
      await theme(true)
    }
    deskCaptures.push(name)
  }
  const openTab = async (label) => {
    await page.evaluate((expected) => {
      [...document.querySelectorAll('[role=tab]')].find((node) => node.textContent === expected)
        ?.scrollIntoView({ block: 'center', inline: 'nearest' })
    }, label)
    await page.focus(`[role=tab]:text-is('${label}')`)
    await page.keyboard.press('Enter')
    await page.waitForFunction((expected) => document.querySelector('[role=tab][aria-selected=true]')?.textContent === expected, label, { timeout: 5000 })
  }
  const openSettings = async (label) => {
    await page.click(`css=.dt-settings-link:text-is("${label}")`)
    await page.waitForFunction((expected) => document.querySelector('.dt-settings-link[aria-current=page]')?.textContent === expected, label, { timeout: 5000 })
  }
  const targets = await page.evaluate(() => [...document.querySelectorAll('.dt-list > li.dt-ticket')].map(row => ({
    host: row.querySelector('.dt-watch-target')?.textContent,
    actions: [...row.querySelectorAll('.dt-open, .dt-ticket-actions button')].map(button => ({
      description: button.getAttribute('aria-description'), title: button.title, disabled: button.disabled,
    })),
  })))
  check('Chaque action précise le dépôt, son hôte et son type, la vérification d’un suivi suspendu est bloquée',
    targets[0]?.host === 'github.com · Tickets' && targets[1]?.host === 'git.exemple.fr · Demandes de fusion'
    && targets.every(({ actions }, index) => actions.length === 4 && actions.every(action =>
      action.description?.includes(index ? 'git.exemple.fr/acme/paused · Demandes de fusion' : 'github.com/acme/widgets · Tickets')
      && action.title.includes(action.description)))
    && !targets[0].actions[1].disabled && targets[1].actions[1].disabled
    && targets[1].actions[1].description.includes('Reprenez'), targets)

  // Le pseudo-élément du nom de dépôt étend l’édition à la ligne. Le clic
  // physique sur le résumé doit déplier la couverture sans ouvrir l’éditeur.
  const coverageWatch = {
    id: 'repo:gitlab:git.exemple.fr/acme/widgets#session-ci', repo: 'acme/widgets',
    provider: 'gitlab', host: 'git.exemple.fr', kind: 'repository', sessionId: 'session-ci',
    title: 'Incidents des pipelines', enabled: true, intervalSec: 300, lastPoll: null,
    repositoryRule: repositoryRule({ preset: 'ci-incidents', delivery: 'digest', timeZone: 'Europe/Paris', digestAt: '09:30' }),
    repositoryStatus: { coverage: {}, decisions: [], pending: 0 },
  }
  fixture.state.watchers.push(coverageWatch)
  await page.click('.dt-toolbar button:text-is("Actualiser")')
  const summarySelector = '.dt-ticket-note details > summary'
  await page.waitForSelector(summarySelector, { state: 'visible', timeout: 5000 })
  const point = await page.evaluate(selector => {
    const node = document.querySelector(selector)
    node.scrollIntoView({ block: 'nearest' })
    const rect = node.getBoundingClientRect()
    const x = rect.left + Math.min(rect.width / 2, 65)
    const y = rect.top + rect.height / 2
    return { x, y, hit: document.elementFromPoint(x, y)?.tagName, label: node.textContent }
  }, summarySelector)
  const coverageState = () => page.evaluate(selector => {
    const node = document.querySelector(selector)
    const details = node.closest('details')
    return {
      open: details.open, content: details.innerText, summarySize: getComputedStyle(node).fontSize,
      noteSize: getComputedStyle(node.closest('.dt-ticket-note')).fontSize,
      editing: Boolean(document.querySelector('form[data-mode="edit"]')),
    }
  }, summarySelector)
  await page.mouse.click(point.x, point.y, { label: 'Voir la couverture de la veille GitLab' })
  const clicked = await coverageState()
  check('Le clic sur la couverture déplie les familles sans modifier le suivi',
    point.label === 'Couverture à vérifier' && point.hit === 'SUMMARY'
    && clicked.open && !clicked.editing && clicked.content.includes('Pipelines et tâches · À vérifier'), { point, clicked })
  await page.focus(summarySelector)
  await page.keyboard.press('Space')
  const folded = await coverageState()
  await page.keyboard.press('Enter')
  const expanded = await coverageState()
  check('La touche espace replie la couverture et Entrée la rouvre sans lancer l’édition',
    !folded.open && !folded.editing && expanded.open && !expanded.editing, { folded, expanded })
  const presentation = await page.evaluate(() => [...document.querySelectorAll('.dt-list > li.dt-ticket')].map(row => {
    const stage = row.querySelector('.dt-stage')
    const detailSizes = [...row.querySelectorAll('.dt-ticket-note, .dt-watch-target')].map(n => getComputedStyle(n).fontSize)
    return { status: stage.textContent, duplicated: [...row.querySelectorAll('.dt-ticket-meta [data-tone]')]
      .some(tag => tag.textContent === stage.textContent), detailSizes }
  }))
  check('Un statut par suivi et des détails de taille homogène', presentation.length === 3
    && presentation.every(row => !row.duplicated && row.detailSizes.length && row.detailSizes.every(size => size === expanded.noteSize))
    && expanded.summarySize === expanded.noteSize && Number.parseFloat(expanded.noteSize) >= 13, presentation)
  // Mesurer aussi lorsque les captures sont désactivées. On vise les textes
  // de l’hôte et ceux du plugin, sans dépendre des classes générées par DSH.
  const checkReadableTexts = async view => {
    const readings = await page.evaluate(async tab => {
      const nodes = tab === 'overview'
        ? [...document.querySelectorAll('.dt-page *')].filter(el => el.childElementCount === 0 && el.textContent.startsWith('Voir les éléments filtrés'))
        : [...document.querySelectorAll('.dt-timeline .dt-event-foot time[datetime], .dt-list time.dt-event-time[datetime]')]
      const clock = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }
      const locale = /^fr(?:-|$)/i.test(navigator.language) ? navigator.language : 'fr'
      const shortTime = new Intl.DateTimeFormat(locale, clock)
      const fullTime = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', ...clock })
      const previous = document.body.getAttribute('data-ds-dark-theme')
      const result = []
      try {
        for (const dark of [false, true]) {
          if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
          else document.body.removeAttribute('data-ds-dark-theme')
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          await Promise.all(document.getAnimations()
            .filter(animation => animation.transitionProperty === 'color' && nodes.some(n => animation.effect?.target?.contains(n)))
            .map(animation => animation.finished.catch(() => undefined)))
          result.push(nodes.map(node => {
            const style = getComputedStyle(node)
            const color = style.color
            const readable = ['primary', 'secondary'].some(level =>
              style.getPropertyValue('--dsw-alias-label-' + level).trim() === color)
            const at = Date.parse(node.dateTime)
            const local = tab === 'overview' || (Number.isFinite(at) && node.title === fullTime.format(at) &&
              node.textContent === (node.matches('.dt-event-time') ? shortTime : fullTime).format(at))
            return { color, readable: readable && local && node.getBoundingClientRect().width > 0 }
          }))
        }
      } finally {
        if (previous === null) document.body.removeAttribute('data-ds-dark-theme')
        else document.body.setAttribute('data-ds-dark-theme', previous)
      }
      return result
    }, view)
    check(view === 'overview' ? 'Contraste du titre des éléments filtrés' : 'Contraste des heures de l’historique',
      readings.every(rows => (view === 'overview' ? rows.length === 1 : rows.length >= 5) && rows.every(row => row.readable)), readings)
  }
  await checkReadableTexts('overview')
  await shot('overview')
  for (const host of ['github.com', 'git.exemple.fr']) {
    const filter = `.dt-row-name:text-is("${host}/acme/widgets")`
    await page.click(filter)
    const visible = await page.evaluate(() => [...document.querySelectorAll('.dt-list .dt-watch-target')].map(n => n.textContent))
    check('Le filtre par dépôt ne sélectionne que la forge demandée · ' + host,
      visible.length === 1 && visible[0].startsWith(host + ' · '), visible)
    await page.click(filter)
    await page.waitForFunction(() => document.querySelectorAll('.dt-list > li.dt-ticket').length === 3, undefined, { timeout: 5000 })
  }
  fixture.state.watchers = fixture.state.watchers.filter(w => w !== coverageWatch)
  await page.click('.dt-toolbar button:text-is("Actualiser")')
  await page.waitForFunction(() => document.querySelectorAll('.dt-list > li.dt-ticket').length === 2, undefined, { timeout: 5000 })

  // Filtrer sur un seul dépôt, puis rétablir les résultats.
  await page.fill("input[aria-label='Rechercher par dépôt, numéro ou titre']", 'acme/widgets')
  await page.waitForFunction(() => document.querySelectorAll('.dt-list > li.dt-ticket').length === 1, undefined, { timeout: 5000 })
  const searched = await page.evaluate(() => ({
    value: document.querySelector("input[aria-label='Rechercher par dépôt, numéro ou titre']")?.value,
    repos: [...document.querySelectorAll('.dt-list .dt-open')].map((node) => node.textContent),
    summary: document.querySelector('.dt-row-meta')?.textContent,
  }))
  check('La recherche filtre les suivis et met le résumé à jour', searched.value === 'acme/widgets'
    && JSON.stringify(searched.repos) === JSON.stringify(['acme/widgets']), searched)
  await page.fill("input[aria-label='Rechercher par dépôt, numéro ou titre']", '')
  await page.waitForFunction(() => document.querySelectorAll('.dt-list > li.dt-ticket').length === 2, undefined, { timeout: 5000 })

  // Modifier le brouillon en ligne sans soumettre la demande.
  const editHint = await page.evaluate(() => {
    const hint = document.querySelector('.dt-list .sa-watch-edit')
    const box = hint?.getBoundingClientRect()
    const target = box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return { label: hint?.textContent, button: target?.closest('button')?.className }
  })
  check('L’indication Modifier partage la cible du dépôt', editHint.label === 'Modifier' && editHint.button === 'dt-open', editHint)
  await page.click('.dt-list .dt-open >> nth=0')
  await page.waitForSelector("form[data-mode='edit']", { state: 'visible', timeout: 5000 })
  const editEntry = await page.evaluate(() => ({
    expanded: document.querySelector('.dt-list .dt-open')?.getAttribute('aria-expanded'),
    forms: document.querySelectorAll("form[data-mode='edit']").length,
    activeIsOpener: document.activeElement === document.querySelector('.dt-list .dt-open'),
    activeConnected: document.activeElement?.isConnected === true,
  }))
  check('Le bouton du dépôt ouvre l’éditeur sans perdre le focus', editEntry.expanded === 'true'
    && editEntry.forms === 1 && editEntry.activeIsOpener && editEntry.activeConnected, editEntry)
  const fixedType = await page.evaluate(() => {
    const group = document.querySelector("form[data-mode='edit'] [role='radiogroup'][aria-label='Type de suivi']")
    const controls = [...(group?.querySelectorAll('[role="radio"]') || [])]
    return {
      locked: controls.length === 2 && controls.every(button => button.disabled),
      explanation: document.getElementById(group?.getAttribute('aria-describedby'))?.textContent,
    }
  })
  check('Le type de suivi reste fixe en édition et indique comment en changer',
    fixedType.locked && fixedType.explanation?.includes('créez un autre suivi'), fixedType)
  await page.fill("form[data-mode='edit'] input[type='number'] >> nth=0", '90')
  const edited = await page.evaluate(() => ({
    value: document.querySelector("form[data-mode='edit'] input[type='number']")?.value,
    savebar: document.querySelector("form[data-mode='edit'] .dt-savebar")?.textContent,
  }))
  check('La saisie dans l’éditeur affiche les modifications en attente', edited.value === '90' && edited.savebar?.includes('non enregistrées'), edited)
  await page.click("form[data-mode='edit'] .dt-savebar button >> nth=0")
  await page.waitForFunction(() => document.querySelector("form[data-mode='edit'] input[type='number']")?.value === '60', undefined, { timeout: 5000 })
  check('Abandonner rétablit les valeurs initiales sans enregistrement', await page.evaluate(() => (
    document.querySelector("form[data-mode='edit'] input[type='number']")?.value === '60'
    && !document.querySelector("form[data-mode='edit'] .dt-savebar")
  )))
  await page.click('.dt-list .dt-open >> nth=0')

  // Consulter les décisions et la trace d’un numéro.
  await openTab('Décisions')
  const fullJournal = () => page.evaluate(() => ({
    numbers: [...document.querySelectorAll('.dt-list .dt-event-nums')].map(node => node.textContent),
    repos: [...document.querySelectorAll('.dt-list .dt-event-actor')].map(node => node.textContent),
    events: [...document.querySelectorAll('.dt-event-text')].map(node => node.textContent),
  }))
  const initialJournal = await fullJournal()
  check('Avant la recherche, les deux décisions et le réveil sont visibles',
    JSON.stringify(initialJournal.numbers) === JSON.stringify(['#42', '#41'])
    && JSON.stringify(initialJournal.repos) === JSON.stringify(['github.com/acme/widgets', 'github.com/acme/widgets'])
    && initialJournal.events.includes('acme/widgets · Événement de réveil #42'), initialJournal)
  await page.fill("input[aria-label='Rechercher par dépôt, numéro ou titre']", '42')
  await page.click("text='Suivre le parcours du nº 42'")
  await page.waitForFunction(() => [...document.querySelectorAll('.dt-event-text')].some((node) => node.textContent === "Réveil réussi"), undefined, { timeout: 5000 })
  const judge = await page.evaluate(() => ({
    selected: document.querySelector('[role=tab][aria-selected=true]')?.textContent,
    sections: [...document.querySelectorAll('.dt-section-name')].map((node) => node.textContent.trim()),
    decisionRepos: [...document.querySelectorAll('.dt-list .dt-event-actor')].map((node) => node.textContent),
    explainsLimit: document.body.innerText.includes('5 dernières décisions de chaque suivi'),
    decisionNumbers: [...document.querySelectorAll('.dt-list .dt-event-nums')].map((node) => node.textContent),
    traceEvents: [...document.querySelectorAll('.dt-event-text')].map((node) => node.textContent),
  }))
  check('Les décisions et les événements s’affichent dans le DOM', judge.selected === 'Décisions'
    && judge.sections.includes('Journal des décisions')
    && judge.explainsLimit
    && judge.sections.includes('Événements récents (20 derniers)')
    && JSON.stringify(judge.decisionRepos) === JSON.stringify(['github.com/acme/widgets'])
    && JSON.stringify(judge.decisionNumbers) === JSON.stringify(['#42'])
    && judge.traceEvents.includes('acme/widgets · Événement de réveil #42'), judge)
  check('La trace contient la détection, le filtrage, le signalement et le réveil', JSON.stringify(judge.traceEvents.slice(0, 4))
    === JSON.stringify(["Première détection", 'Écarté par le filtre : Événement filtré', "Dernier signalement", "Réveil réussi"]), judge.traceEvents)
  await checkReadableTexts('judge')
  await shot('judge')
  await page.fill("input[aria-label='Rechercher par dépôt, numéro ou titre']", '')
  const restoredJournal = await fullJournal()
  check('Effacer la recherche retire le parcours et rétablit les décisions et les événements',
    JSON.stringify(restoredJournal) === JSON.stringify(initialJournal), restoredJournal)

  // Saisir les champs requis sans cliquer sur Ajouter.
  await openTab('Déclencheurs')
  await page.waitForSelector('#watcher-new-repo', { state: 'visible', timeout: 5000 })
  const triggerStructure = await page.evaluate(() => ({
    selected: document.querySelector('[role=tab][aria-selected=true]')?.textContent,
    mode: document.getElementById('watcher-new')?.getAttribute('data-mode'),
    repoRequired: document.getElementById('watcher-new-repo')?.required,
    intervalType: document.getElementById('watcher-new-intervalSec')?.type,
  }))
  check('Le formulaire de création est complet', triggerStructure.selected === 'Déclencheurs'
    && triggerStructure.mode === 'create' && triggerStructure.repoRequired === true
    && triggerStructure.intervalType === 'number', triggerStructure)
  await page.selectOption('#watcher-new-session', SESSION_ID)
  await page.fill('#watcher-new-repo', 'fixture/editable')
  await page.fill('#watcher-new-goal', 'Essai de saisie sans enregistrement')
  const triggerEdited = await page.evaluate(() => ({
    repo: document.getElementById('watcher-new-repo')?.value,
    goal: document.getElementById('watcher-new-goal')?.value,
    savebar: document.querySelector('#watcher-new .dt-savebar')?.textContent,
  }))
  check('Les champs du formulaire sont modifiables', triggerEdited.repo === 'fixture/editable'
    && triggerEdited.goal === 'Essai de saisie sans enregistrement'
    && triggerEdited.savebar?.includes('non enregistrées'), triggerEdited)
  check('La confirmation des tickets rappelle le dépôt et la session',
    triggerEdited.savebar?.includes('github.com/fixture/editable · Session de recette'), triggerEdited)
  const switchBefore = await page.evaluate(() => ({
    count: document.querySelectorAll('#watcher-new [role=switch]').length,
    checked: document.querySelector('#watcher-new [role=switch]')?.getAttribute('aria-checked'),
  }))
  await page.click('#watcher-new [role=switch] >> nth=0')
  const switchAfter = await page.evaluate(() => ({
    checked: document.querySelector('#watcher-new [role=switch]')?.getAttribute('aria-checked'),
    dirty: document.querySelector('#watcher-new .dt-savebar')?.textContent.includes('non enregistrées'),
  }))
  check('Le commutateur officiel modifie uniquement le brouillon', switchBefore.count === 4
    && switchAfter.checked !== switchBefore.checked && switchAfter.dirty === true,
  { before: switchBefore, after: switchAfter })
  await shot('trigger')

  // Tester les priorités, la navigation au clavier et la restauration des valeurs.
  const advancedTrigger = '#watcher-new .dt-disclosure-row'
  const advancedBody = '#watcher-new .dt-disclosure-body'
  const priorityIds = ['priorityReopened', 'priorityComments', 'priorityLabels', 'priorityUnassigned', 'priorityStale']
  const priorityLabels = ["Priorité aux éléments rouverts", "Priorité aux commentaires", "Priorité aux éléments étiquetés", "Priorité aux éléments non attribués", "Priorité aux éléments en attente"]
  const priorityDefaults = [true, true, true, false, false]
  const prioritySelector = (id) => `#watcher-new-${id}[role=switch], #watcher-new-${id} [role=switch]`
  const readPriority = () => page.evaluate((ids) => ids.map((id) => {
    const wrapper = document.getElementById(`watcher-new-${id}`)
    const control = wrapper?.getAttribute('role') === 'switch' ? wrapper : wrapper?.querySelector('[role=switch]')
    return {
      id,
      role: control?.getAttribute('role') || null,
      checked: control?.getAttribute('aria-checked') || null,
      label: control?.getAttribute('aria-label') || null,
      tabIndex: control?.tabIndex,
      disabled: Boolean(control?.disabled),
      connected: control?.isConnected === true,
    }
  }), priorityIds)
  const advancedCollapsed = await page.evaluate(() => ({
    expanded: document.querySelector('#watcher-new .dt-disclosure-row')?.getAttribute('aria-expanded'),
    controls: document.querySelector('#watcher-new .dt-disclosure-row')?.getAttribute('aria-controls'),
    bodyMounted: Boolean(document.querySelector('#watcher-new .dt-disclosure-body')),
    advancedSwitches: document.querySelectorAll('#watcher-new .dt-disclosure-body [role=switch]').length,
  }))
  check('Les réglages avancés sont initialement repliés et leurs champs absents', advancedCollapsed.expanded === 'false'
    && !advancedCollapsed.bodyMounted && advancedCollapsed.advancedSwitches === 0, advancedCollapsed)

  await page.focus(advancedTrigger)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => {
    const trigger = document.querySelector('#watcher-new .dt-disclosure-row')
    return trigger?.getAttribute('aria-expanded') === 'true'
      && document.querySelectorAll('#watcher-new .dt-disclosure-body [role=switch]').length === 5
  }, undefined, { timeout: 5000 })
  const advancedOpened = await page.evaluate(() => {
    const trigger = document.querySelector('#watcher-new .dt-disclosure-row')
    const body = document.querySelector('#watcher-new .dt-disclosure-body')
    const controls = trigger?.getAttribute('aria-controls')
    return {
      expanded: trigger?.getAttribute('aria-expanded'),
      controls,
      bodyId: body?.id || null,
      controlsTargetsBody: Boolean(controls && body && document.getElementById(controls) === body),
      bodyVisible: Boolean(body && getComputedStyle(body).display !== 'none' && getComputedStyle(body).visibility === 'visible'),
      switches: body?.querySelectorAll('[role=switch]').length,
      activeIsTrigger: document.activeElement === trigger,
      activeConnected: document.activeElement?.isConnected === true,
    }
  })
  check('Entrée ouvre les réglages avancés en conservant le focus', advancedOpened.expanded === 'true'
    && advancedOpened.bodyVisible && advancedOpened.switches === 5
    && advancedOpened.activeIsTrigger && advancedOpened.activeConnected, advancedOpened)
  check('Les attributs ARIA de la commande correspondent à la section', advancedOpened.expanded === 'true'
    && Boolean(advancedOpened.controls) && Boolean(advancedOpened.bodyId)
    && advancedOpened.controls === advancedOpened.bodyId && advancedOpened.controlsTargetsBody, advancedOpened)

  const priorityInitial = await readPriority()
  check('Les cinq priorités exposent le rôle, la sélection et les valeurs initiales attendus', priorityInitial.every((row, index) => (
    row.id === priorityIds[index] && row.role === 'switch' && row.label === priorityLabels[index]
    && row.checked === String(priorityDefaults[index]) && row.tabIndex === 0 && !row.disabled && row.connected
  )), priorityInitial)

  // Tester le survol, le portail, le clavier et la molette avec la même infobulle.
  const priorityTipText = "Si toutes les priorités sont désactivées, les éléments les plus récemment mis à jour passent en premier."
  const priorityTip = '#watcher-new button.dt-info[aria-label="' + priorityTipText + '"]'
  const tooltipState = () => page.evaluate(({ selector, text }) => {
    const trigger = document.querySelector(selector)
    const describedBy = trigger?.getAttribute('aria-describedby') || null
    const described = describedBy ? document.getElementById(describedBy) : null
    const candidates = [...document.querySelectorAll('[role="tooltip"], [data-pinned]')]
    const bubble = described || candidates.find((node) => node.textContent?.trim() === text) || null
    const style = bubble ? getComputedStyle(bubble) : null
    const visible = Boolean(bubble && style.display !== 'none' && style.visibility === 'visible')
    return {
      selector,
      describedBy,
      triggerExpanded: trigger?.getAttribute('aria-expanded') || null,
      visible,
      bubbleId: bubble?.id || null,
      bubbleRole: bubble?.getAttribute('role') || null,
      bubbleText: bubble?.textContent?.trim() || null,
      bubbleParent: bubble?.parentElement?.tagName || null,
      bubblePinned: bubble?.getAttribute('data-pinned'),
      activeIsTrigger: document.activeElement === trigger,
      activeConnected: document.activeElement?.isConnected === true,
    }
  }, { selector: priorityTip, text: priorityTipText })
  const waitTooltip = async (open) => {
    try {
      await page.waitForFunction(({ selector, text, expected }) => {
        const trigger = document.querySelector(selector)
        const id = trigger?.getAttribute('aria-describedby')
        const described = id ? document.getElementById(id) : null
        const candidates = [...document.querySelectorAll('[role="tooltip"], [data-pinned]')]
        const bubble = described || candidates.find((node) => node.textContent?.trim() === text)
        const style = bubble ? getComputedStyle(bubble) : null
        const visible = Boolean(bubble && style.display !== 'none' && style.visibility === 'visible')
        return expected ? visible : !visible
      }, { selector: priorityTip, text: priorityTipText, expected: open }, { timeout: 5000 })
      return true
    } catch {
      return false
    }
  }
  const tipTarget = await page.evaluate((selector) => {
    const node = document.querySelector(selector)
    const rect = node?.getBoundingClientRect()
    return {
      selector,
      present: Boolean(node),
      visible: Boolean(node && rect && rect.width > 0 && rect.height > 0
        && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility === 'visible'),
      ariaLabel: node?.getAttribute('aria-label') || null,
    }
  }, priorityTip)
  observe('Cible de l’infobulle', { tab: 'Déclencheurs / Réglages avancés / Priorités', ...tipTarget })
  if (!tipTarget.visible) {
    const reason = 'Aucune infobulle visible avec ce sélecteur'
    observe('Motif de l’absence de contrôle de l’infobulle', { selector: priorityTip, reason })
    check('Visibilité initiale de l’infobulle', false, { selector: priorityTip, reason, target: tipTarget })
  } else {
    await page.evaluate((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center', inline: 'center' }), priorityTip)
    await page.mouse.move(1320, 80, { label: 'Éloigner le pointeur' })
    await page.hover(priorityTip, { label: 'Survoler l’aide des priorités' })
    const hoverSettled = await waitTooltip(true)
    const hoverTip = await tooltipState()
    check('Le survol affiche l’infobulle dans un portail', hoverSettled && hoverTip.visible
      && hoverTip.bubbleRole === 'tooltip' && hoverTip.bubbleText === priorityTipText
      && hoverTip.bubbleParent === 'BODY' && hoverTip.triggerExpanded === 'true'
      && Boolean(hoverTip.describedBy) && hoverTip.describedBy === hoverTip.bubbleId, hoverTip)

    // Après épinglage, vérifier que l’infobulle reste visible jusqu’à Échap.
    await page.click(priorityTip, { label: 'Épingler l’infobulle des priorités' })
    const pinnedSettled = await waitTooltip(true)
    await page.mouse.move(1320, 80, { label: 'Éloigner le pointeur après épinglage' })
    await page.waitForTimeout(150)
    const beforeEscape = await tooltipState()
    await shot('trigger-tooltip')
    await page.keyboard.press('Escape')
    const escapeSettled = await waitTooltip(false)
    const afterEscape = await tooltipState()
    check('Échap ferme l’infobulle après le survol et conserve le focus', pinnedSettled && beforeEscape.visible
      && beforeEscape.bubblePinned === 'true' && beforeEscape.triggerExpanded === 'true'
      && escapeSettled && !afterEscape.visible && afterEscape.triggerExpanded === 'false'
      && afterEscape.activeIsTrigger && afterEscape.activeConnected, { beforeEscape, afterEscape })

    await page.focus(advancedTrigger)
    await page.focus(priorityTip)
    const focusSettled = await waitTooltip(true)
    const focusTip = await tooltipState()
    check('La navigation au clavier ouvre l’infobulle sans perdre le focus', focusSettled && focusTip.visible
      && focusTip.bubbleRole === 'tooltip' && focusTip.bubbleText === priorityTipText
      && focusTip.bubbleParent === 'BODY' && focusTip.triggerExpanded === 'true'
      && Boolean(focusTip.describedBy) && focusTip.describedBy === focusTip.bubbleId
      && focusTip.activeIsTrigger && focusTip.activeConnected, focusTip)

    // Épingler après le focus afin de contrôler la fermeture au défilement.
    await page.click(priorityTip, { label: 'Épingler l’infobulle ouverte au clavier' })
    const scrollPinSettled = await waitTooltip(true)
    const scrollPlan = await page.evaluate(() => {
      const scroller = document.querySelector('.dt-page')
      const scrollTop = scroller?.scrollTop || 0
      const max = scroller ? scroller.scrollHeight - scroller.clientHeight : 0
      const downRoom = Math.max(0, max - scrollTop)
      const delta = downRoom > 0 ? Math.min(240, downRoom) : scrollTop > 0 ? -Math.min(240, scrollTop) : 0
      return {
        selector: '.dt-page', scrollTop, max, delta,
        x: Math.round(innerWidth / 2), y: Math.round(innerHeight * 0.65),
      }
    })
    let scrollSettled = false
    let beforeScroll = await tooltipState()
    if (scrollPlan.delta !== 0) {
      await page.mouse.move(scrollPlan.x, scrollPlan.y, { label: 'Atteindre la zone de défilement' })
      await page.waitForTimeout(150)
      beforeScroll = await tooltipState()
      await page.mouse.wheel(0, scrollPlan.delta, { label: 'Faire défiler pour fermer l’infobulle' })
      scrollSettled = await waitTooltip(false)
      await page.waitForTimeout(250)
    }
    const afterScroll = await tooltipState()
    const scrollTopAfter = await page.evaluate(() => document.querySelector('.dt-page')?.scrollTop || 0)
    check('Le défilement ferme l’infobulle et rend le focus à la commande', scrollPinSettled && beforeScroll.visible
      && beforeScroll.bubblePinned === 'true' && scrollPlan.delta !== 0
      && scrollTopAfter !== scrollPlan.scrollTop && scrollSettled && !afterScroll.visible
      && afterScroll.triggerExpanded === 'false' && afterScroll.activeIsTrigger && afterScroll.activeConnected,
    { scrollPlan, beforeScroll, scrollTopAfter, afterScroll })
    if (afterScroll.visible) {
      await page.keyboard.press('Escape')
      await waitTooltip(false)
    }

  }

  // Tab doit passer directement aux cinq priorités depuis l’infobulle.
  await page.focus(priorityTip)
  const priorityTabOrder = []
  for (let index = 0; index < priorityIds.length; index += 1) {
    await page.keyboard.press('Tab')
    priorityTabOrder.push(await page.evaluate(() => {
      const active = document.activeElement
      return {
        id: active?.closest('[id]')?.id || null,
        role: active?.getAttribute('role') || null,
        label: active?.getAttribute('aria-label') || null,
        connected: active?.isConnected === true,
      }
    }))
  }
  check('Tab traverse les cinq priorités sans perdre le focus', priorityTabOrder.every((row, index) => (
    row.id === `watcher-new-${priorityIds[index]}` && row.role === 'switch'
    && row.label === priorityLabels[index] && row.connected
  )), priorityTabOrder)
  // Fermer l’infobulle avant les interactions à la souris.
  await page.waitForTimeout(150)
  await page.keyboard.press('Escape')
  await waitTooltip(false)
  await page.mouse.move(1320, 80, { label: 'Libérer la zone des commutateurs' })

  // Les première et quatrième commandes utilisent la souris. Les autres utilisent Espace.
  const prioritySteps = []
  for (let index = 0; index < priorityIds.length; index += 1) {
    const id = priorityIds[index]
    const method = index === 0 || index === 3 ? 'click' : 'Space'
    await page.evaluate((wanted) => document.getElementById(`watcher-new-${wanted}`)?.scrollIntoView({ block: 'center', inline: 'center' }), id)
    if (method === 'click') await page.click(prioritySelector(id))
    else {
      await page.focus(prioritySelector(id))
      await page.keyboard.press('Space')
    }
    const expected = priorityDefaults.map((value, position) => position <= index ? !value : value)
    let settled = false
    try {
      await page.waitForFunction(({ ids, wanted }) => ids.every((key, position) => (
        document.querySelector(`#watcher-new-${key}[role=switch], #watcher-new-${key} [role=switch]`)?.getAttribute('aria-checked') === String(wanted[position])
      )), { ids: priorityIds, wanted: expected }, { timeout: 3000 })
      settled = true
    } catch {}
    const step = await page.evaluate(({ ids, action }) => ({
      method: action,
      checked: ids.map((key) => document.querySelector(`#watcher-new-${key}[role=switch], #watcher-new-${key} [role=switch]`)?.getAttribute('aria-checked') || null),
      activeId: document.activeElement?.closest('[id]')?.id || null,
      activeConnected: document.activeElement?.isConnected === true,
      savebar: document.querySelector('#watcher-new .dt-savebar')?.textContent || null,
    }), { ids: priorityIds, action: method })
    prioritySteps.push({ ...step, settled })
  }
  const expectedAfterAll = priorityDefaults.map((value) => !value)
  check('La souris et le clavier modifient les cinq priorités et le brouillon', prioritySteps.every((step, index) => {
    const expected = priorityDefaults.map((value, position) => position <= index ? !value : value)
    return step.settled && JSON.stringify(step.checked) === JSON.stringify(expected.map(String))
      && step.activeId === `watcher-new-${priorityIds[index]}` && step.activeConnected
      && step.savebar?.includes('non enregistrées')
  }) && JSON.stringify(prioritySteps.at(-1)?.checked) === JSON.stringify(expectedAfterAll.map(String)), prioritySteps)
  await shot('trigger-advanced')

  // Abandonner la saisie et replier les réglages avancés.
  await page.click('#watcher-new .dt-savebar button:text-is("Abandonner")')
  await page.waitForFunction(() => !document.querySelector('#watcher-new .dt-savebar'), undefined, { timeout: 5000 })
  const priorityRestored = await readPriority()
  const restoredDraft = await page.evaluate(() => ({
    repo: document.getElementById('watcher-new-repo')?.value,
    goal: document.getElementById('watcher-new-goal')?.value,
    onlyAssigned: document.querySelector('#watcher-new-onlyAssigned[role=switch], #watcher-new-onlyAssigned [role=switch]')?.getAttribute('aria-checked'),
    savebarMounted: Boolean(document.querySelector('#watcher-new .dt-savebar')),
  }))
  check('Abandonner réinitialise les cinq priorités et le brouillon', priorityRestored.every((row, index) => (
    row.checked === String(priorityDefaults[index])
  )) && restoredDraft.repo === '' && restoredDraft.goal === ''
    && restoredDraft.onlyAssigned === 'false' && !restoredDraft.savebarMounted,
  { priorityRestored, restoredDraft })
  await page.selectOption('#watcher-new-session', SESSION_ID)
  await page.focus(advancedTrigger)
  await page.keyboard.press('Space')
  await page.waitForFunction(() => (
    document.querySelector('#watcher-new .dt-disclosure-row')?.getAttribute('aria-expanded') === 'false'
    && !document.querySelector('#watcher-new .dt-disclosure-body')
  ), undefined, { timeout: 5000 })
  const advancedClosed = await page.evaluate(() => ({
    expanded: document.querySelector('#watcher-new .dt-disclosure-row')?.getAttribute('aria-expanded'),
    bodyMounted: Boolean(document.querySelector('#watcher-new .dt-disclosure-body')),
    activeIsTrigger: document.activeElement === document.querySelector('#watcher-new .dt-disclosure-row'),
    activeConnected: document.activeElement?.isConnected === true,
  }))
  check('Espace replie les réglages avancés sans perdre le focus', advancedClosed.expanded === 'false'
    && !advancedClosed.bodyMounted && advancedClosed.activeIsTrigger && advancedClosed.activeConnected, advancedClosed)

  // Ticket 58 · ajout, modification, suppression et enregistrement des plages.
  const issue58Scroll = async (selector) => page.evaluate((wanted) => {
    document.querySelector(wanted)?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, selector)
  const issue58Click = async (selector) => {
    await issue58Scroll(selector)
    await page.click(selector)
  }
  const issue58TypeTime = async (selector, value) => {
    await issue58Scroll(selector)
    await page.focus(selector)
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type(value)
    await page.waitForFunction(({ selector: wanted, value: expected }) => (
      document.querySelector(wanted)?.value === expected
    ), { selector, value }, { timeout: 5000 })
  }
  await issue58Click("#watcher-new button[aria-label='Ajouter une plage horaire']")
  await page.waitForFunction(() => document.querySelectorAll("#watcher-new input[type='time']").length === 2, undefined, { timeout: 5000 })
  await issue58TypeTime('#watcher-new-activeHours-end', '12:00')
  await issue58Click("#watcher-new button[aria-label='Ajouter une plage horaire']")
  await page.waitForFunction(() => document.querySelectorAll("#watcher-new input[type='time']").length === 4
    && document.getElementById('watcher-new-activeHours-end')?.value === '12:00', undefined, { timeout: 5000 })
  await issue58TypeTime('#watcher-new-activeHours-2-start', '14:00')
  await issue58TypeTime('#watcher-new-activeHours-2-end', '23:00')
  // La saisie horaire passe au clavier pour déclencher onChange. Saisir le dépôt en dernier.
  await issue58Scroll('#watcher-new-repo')
  await page.fill('#watcher-new-repo', ISSUE58_REPO)
  const issue58Multi = await page.evaluate(() => ({
    values: [...document.querySelectorAll("#watcher-new input[type='time']")].map((node) => node.value),
    ids: [...document.querySelectorAll("#watcher-new input[type='time']")].map((node) => node.id),
    labels: [...document.querySelectorAll("#watcher-new input[type='time']")].map((node) => node.getAttribute('aria-label')),
  }))
  check('#58 · Les quatre champs horaires natifs acceptent la saisie', JSON.stringify(issue58Multi.values)
    === JSON.stringify(['09:00', '12:00', '14:00', '23:00'])
    && new Set(issue58Multi.ids).size === 4 && issue58Multi.labels.slice(2).every((label) => label?.includes('Plage horaire 2')), issue58Multi)
  await shot('trigger-active-hours-multi')
  await issue58Click('#watcher-new .dt-savebar button[type=submit]')
  await page.waitForFunction(() => document.getElementById('watcher-new-repo')?.value === ''
    && document.getElementById('watcher-new-session')?.value === 'session-panel-chromium-fixture'
    && !document.getElementById('watcher-new-repo')?.disabled, undefined, { timeout: 10000 })
  const issue58CreateRequest = [...apiLog].reverse().find(isIssue58WatchMutation)
  const issue58CreateBody = JSON.parse(issue58CreateRequest?.body || '{}')
  const issue58Created = fixture.state.watchers.find((item) => item.repo === ISSUE58_REPO)
  check('#58 · La création transmet les deux plages normalisées', issue58CreateBody.activeHours === '09:00-12:00,14:00-23:00'
    && issue58Created?.activeHours === '09:00-12:00,14:00-23:00', { request: issue58CreateBody, stored: issue58Created?.activeHours })

  await openTab('Vue d’ensemble')
  await page.waitForFunction(() => [...document.querySelectorAll('.dt-list .dt-open')]
    .some((node) => node.textContent === 'fixture/active-hours'), undefined, { timeout: 10000 })
  await page.evaluate(() => {
    [...document.querySelectorAll('.dt-list .dt-open')].find((node) => node.textContent === 'fixture/active-hours')
      ?.scrollIntoView({ block: 'center', inline: 'nearest' })
  })
  await page.click('.dt-list .dt-open >> nth=2')
  await page.waitForSelector("form[data-mode='edit']", { state: 'visible', timeout: 5000 })
  const issue58Persisted = await page.evaluate(() => [...document.querySelectorAll("form[data-mode='edit'] input[type='time']")].map((node) => node.value))
  check('#58 · La réouverture restitue les deux plages', JSON.stringify(issue58Persisted)
    === JSON.stringify(['09:00', '12:00', '14:00', '23:00']), issue58Persisted)
  await issue58Click("form[data-mode='edit'] button[aria-label='Supprimer la plage horaire 2 de la liste']")
  await page.waitForFunction(() => document.querySelectorAll("form[data-mode='edit'] input[type='time']").length === 2, undefined, { timeout: 5000 })
  await shot('trigger-active-hours-single')
  await issue58Click("form[data-mode='edit'] .dt-savebar button[type=submit]")
  await page.waitForFunction(() => !document.querySelector("form[data-mode='edit']"), undefined, { timeout: 10000 })
  const issue58EditRequest = [...apiLog].reverse().find(isIssue58WatchMutation)
  const issue58EditBody = JSON.parse(issue58EditRequest?.body || '{}')
  check('#58 · L’édition supprime la seconde plage et enregistre la première', issue58EditBody.activeHours === '09:00-12:00'
    && issue58Created?.activeHours === '09:00-12:00', { request: issue58EditBody, stored: issue58Created?.activeHours })
  // Restaurer les deux suivis nécessaires aux contrôles de l’anneau.
  fixture.state.watchers = fixture.state.watchers.filter((item) => item.repo !== ISSUE58_REPO)

  // Ticket 60 · création, désactivation et relecture du filtre de nouveaux commentaires.
  await openTab('Déclencheurs')
  await page.waitForSelector('#watcher-new-repo', { state: 'visible', timeout: 5000 })
  await page.fill('#watcher-new-repo', ISSUE60_REPO)
  const issue60CreateSwitch = "#watcher-new-onlyNewComments [role=switch], #watcher-new-onlyNewComments[role=switch]"
  await page.click(issue60CreateSwitch)
  await page.waitForFunction(() => document.querySelector("#watcher-new-onlyNewComments [role=switch], #watcher-new-onlyNewComments[role=switch]")
    ?.getAttribute('aria-checked') === 'true', undefined, { timeout: 5000 })
  await page.click('#watcher-new .dt-savebar button[type=submit]')
  await page.waitForFunction(() => document.getElementById('watcher-new-repo')?.value === ''
    && document.getElementById('watcher-new-session')?.value === 'session-panel-chromium-fixture'
    && !document.getElementById('watcher-new-repo')?.disabled, undefined, { timeout: 10000 })
  const issue60CreateBody = JSON.parse([...apiLog].reverse().find(isIssue60WatchMutation)?.body || '{}')
  const issue60Created = fixture.state.watchers.find((item) => item.repo === ISSUE60_REPO)
  check('#60 · La création active le filtre de commentaires', issue60CreateBody.filters?.onlyNewComments === true
    && issue60Created?.filters?.onlyNewComments === true,
  { request: issue60CreateBody, stored: issue60Created?.filters })

  const openIssue60 = async () => {
    await openTab('Vue d’ensemble')
    await page.waitForFunction((repo) => [...document.querySelectorAll('.dt-list .dt-open')]
      .some((node) => node.textContent === repo), ISSUE60_REPO, { timeout: 10000 })
    await page.evaluate((repo) => {
      const opener = [...document.querySelectorAll('.dt-list .dt-open')].find((node) => node.textContent === repo)
      opener?.setAttribute('data-issue60-open', '1')
      opener?.scrollIntoView({ block: 'center', inline: 'nearest' })
    }, ISSUE60_REPO)
    await page.click('[data-issue60-open]')
    await page.waitForSelector("form[data-mode='edit'] [role=switch][aria-label='Nouveaux commentaires uniquement']", { state: 'visible', timeout: 5000 })
  }
  await openIssue60()
  const issue60ReadTrue = await page.evaluate(() => document.querySelector("form[data-mode='edit'] [role=switch][aria-label='Nouveaux commentaires uniquement']")
    ?.getAttribute('aria-checked'))
  check('#60 · Le filtre actif est relu à l’ouverture', issue60ReadTrue === 'true', { ariaChecked: issue60ReadTrue })

  await page.click("form[data-mode='edit'] [role=switch][aria-label='Nouveaux commentaires uniquement']")
  await page.waitForFunction(() => document.querySelector("form[data-mode='edit'] [role=switch][aria-label='Nouveaux commentaires uniquement']")
    ?.getAttribute('aria-checked') === 'false', undefined, { timeout: 5000 })
  await page.click("form[data-mode='edit'] .dt-savebar button[type=submit]")
  await page.waitForFunction(() => !document.querySelector("form[data-mode='edit']"), undefined, { timeout: 10000 })
  const issue60EditBody = JSON.parse([...apiLog].reverse().find(isIssue60WatchMutation)?.body || '{}')
  check('#60 · La désactivation conserve les autres filtres', issue60EditBody.filters?.onlyNewComments === false
    && issue60Created?.filters?.onlyNewComments === false
    && Object.keys(issue60EditBody.filters).length === 1
    && Array.isArray(issue60Created.filters.labels) && Array.isArray(issue60Created.filters.ignoreLabels)
    && Array.isArray(issue60Created.filters.allowAuthors),
  { request: issue60EditBody, stored: issue60Created?.filters })
  await openIssue60()
  const issue60ReadFalse = await page.evaluate(() => document.querySelector("form[data-mode='edit'] [role=switch][aria-label='Nouveaux commentaires uniquement']")
    ?.getAttribute('aria-checked'))
  check('#60 · Le filtre reste désactivé après réouverture', issue60ReadFalse === 'false', { ariaChecked: issue60ReadFalse })
  fixture.state.watchers = fixture.state.watchers.filter((item) => item.repo !== ISSUE60_REPO)

  await openTab('Déclencheurs')
  await page.fill('#watcher-new-repo', 'gitlab:acme/widgets')
  await page.click('#watcher-new button:text-is("Activité du dépôt")')
  await page.selectOption('#watcher-new-preset', 'ci-incidents')
  const ciChoice = () => page.evaluate(() => ({
    type: document.querySelector('#watcher-new-ci-type')?.value,
    preset: document.querySelector('#watcher-new-preset')?.value,
    summary: document.querySelector('#watcher-new-rule-summary')?.textContent,
    limit: document.querySelector('#watcher-new-sessionMaxWakes')?.value,
  }))
  const pipeline = await ciChoice()
  await page.selectOption('#watcher-new-ci-type', 'job')
  const jobs = await ciChoice()
  check('Le modèle des pipelines peut cibler les tâches sans modifier la règle initiale', pipeline.type === 'pipeline'
    && pipeline.summary?.includes('échecs et retours au vert des pipelines') && pipeline.limit === undefined
    && jobs.type === 'job' && jobs.preset === 'custom' && jobs.summary?.includes('Tâches individuelles'), { pipeline, jobs })
  await page.selectOption('#watcher-new-preset', 'ci-incidents')
  for (const title of ['Autres filtres', 'Détails de l’événement']) {
    const row = `#watcher-new .dt-disclosure-row:has-text("${title}")`
    const inspect = () => page.evaluate(name => {
      const current = [...document.querySelectorAll('#watcher-new .dt-disclosure-row')].find(el => el.textContent.includes(name))
      const id = current.getAttribute('aria-controls')
      return { id, open: current.getAttribute('aria-expanded'), mounted: Boolean(id && document.getElementById(id)) }
    }, title)
    const closed = await inspect()
    await page.click(row)
    const open = await inspect()
    await page.keyboard.press('Space')
    const folded = await inspect()
    check('La section « ' + title + ' » désigne uniquement son contenu monté',
      closed.open === 'false' && closed.id === null && open.open === 'true' && open.mounted
      && folded.open === 'false' && folded.id === null, { closed, open, folded })
  }
  const outcomes = { observe: 'consigné dans le journal', inbox: 'panneau sans réveiller', notify: 'session serait prévenue', digest: 'prochain résumé quotidien' }
  for (const [delivery, effect] of Object.entries(outcomes)) {
    await page.selectOption('#watcher-new-delivery', delivery)
    if (delivery === 'inbox') {
      await page.fill('#watcher-new-delay', '30')
      const mode = await page.evaluate(() => ({
        summary: document.querySelector('#watcher-new-rule-summary')?.textContent,
        wakeLimits: document.querySelectorAll('#watcher-new-sessionMaxWakes, #watcher-new-batchLimit, #watcher-new-maxWakesPerHour').length,
      }))
      check('Une alerte dans le panneau conserve son délai sans réglage de réveil',
        mode.wakeLimits === 0 && mode.summary.includes('panneau sans réveil') && mode.summary.includes('30 s'), mode)
    }
    if (delivery === 'notify') {
      await page.fill('#watcher-new-delay', '90')
      await page.fill('#watcher-new-zone', 'Europe/Paris')
      await page.fill('#watcher-new-sessionMaxWakes', '9')
    }
    if (delivery === 'digest') {
      await page.fill('#watcher-new-digest-at', '09:30')
      const time = await page.evaluate(() => ({
        zone: document.querySelector('#watcher-new-zone')?.value,
        delayVisible: Boolean(document.querySelector('#watcher-new-delay')),
      }))
      check('Le résumé reprend le fuseau et retire le délai de regroupement', time.zone === 'Europe/Paris' && !time.delayVisible, time)
      check('Le plafond partagé par la session est conservé dans le résumé', (await ciChoice()).limit === '9')
    }
    await page.click('#watcher-new button:text-is("Simuler cet événement")')
    await page.waitForFunction(text => document.querySelector('#watcher-new p[role="status"]')?.textContent.includes(text), effect, { timeout: 5000 })
    const result = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const output = document.querySelector('#watcher-new p[role="status"]')
      const rect = output.getBoundingClientRect()
      const savebar = document.querySelector('#watcher-new .dt-savebar').getBoundingClientRect()
      return { text: output.textContent, visible: rect.top >= 0 && rect.bottom <= Math.min(innerHeight, savebar.top)
        && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === output }
    })
    check('La simulation décrit le filtre et sa conséquence · ' + delivery,
      result.visible && result.text.includes('Pipeline · échec sur la branche « main »')
      && result.text.includes(effect) && !result.text.includes('retenu'), result)
  }
  const simulations = apiLog.filter(isSimulation).map(row => JSON.parse(row.body).repositoryRule)
  check('Quatre simulations locales, sans identifiant de session ni écriture de suivi', simulations.length === 4
    && simulations[1].delivery === 'inbox' && simulations[1].delaySec === 30
    && simulations[2].delivery === 'notify' && simulations[2].delaySec === 90 && !Object.hasOwn(simulations[3], 'delaySec'))
  const digest = repositoryRule(simulations[3])
  const before = deliveryWindow(digest, {}, '2026-07-12T07:29:59Z')
  const at = deliveryWindow(digest, {}, '2026-07-12T07:30:00Z')
  const delivered = deliveryWindow(digest, { digestDay: at.day }, '2026-07-12T08:30:00Z')
  check('À Paris, le résumé configuré devient disponible à 9 h 30 et une seule fois par jour',
    digest.delivery === 'digest' && digest.timeZone === 'Europe/Paris' && digest.digestAt === '09:30'
    && !before.ready && at.ready && !delivered.ready, { before: before.ready, at: at.ready, delivered: delivered.ready })
  for (const [action, phrase] of [['success', 'Aucun échec précédent'], ['recovered', 'Cette réussite clôt l’incident précédent']]) {
    await page.selectOption('#watcher-new-event-action', action)
    await page.click('#watcher-new button:text-is("Simuler cet événement")')
    await page.waitForFunction(text => document.querySelector('#watcher-new p[role="status"]')?.textContent.includes(text),
      phrase, { timeout: 5000 })
    const decision = await page.evaluate(() => document.querySelector('#watcher-new p[role="status"]').textContent)
    check('La simulation distingue la réussite isolée du retour au vert · ' + action,
      decision.includes(action === 'success' ? 'ne serait pas prévenue' : 'prochain résumé quotidien')
        && apiLog.filter(isAccessCheck).length === 0, { decision })
  }
  await page.click('#watcher-new button:text-is("Vérifier mes accès")')
  await page.waitForFunction(() => document.activeElement?.id === 'watcher-new-access', null, { timeout: 5000 })
  const access = await page.evaluate(() => {
    const node = document.getElementById('watcher-new-access')
    const box = node.getBoundingClientRect()
    return { text: node.textContent, name: document.getElementById(node.getAttribute('aria-labelledby'))?.textContent,
      width: box.width, overflow: node.scrollWidth - node.clientWidth,
      footer: document.querySelector('#watcher-new .dt-savebar')?.innerText,
      button: document.querySelector('#watcher-new .dt-savebar button[type=submit]')?.textContent }
  })
  check('Le diagnostic montre la cible et les droits avant toute création', apiLog.filter(isAccessCheck).length === 1
    && access.name === 'gitlab.com/acme/widgets' && access.text.includes('gitlab.com/acme/widgets') && access.text.includes('alice') && access.text.includes('Non vérifié')
    && access.footer.includes('Session de recette') && access.footer.includes('Lecture vérifiée')
    && access.button === 'Ajouter à la session sélectionnée' && access.overflow <= 1, access)
  const originalViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio, mobile: false }))
  try {
    for (const width of [157, 314, 320, 390, 480, 700]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { ...originalViewport, width })
      await page.waitForTimeout(100)
      const bounds = await page.evaluate(() => {
        const nodes = [document.getElementById('watcher-new-access'), document.querySelector('#watcher-new .dt-savebar')]
        return nodes.map(node => {
          const box = node.getBoundingClientRect()
          return { width: box.width, left: box.left, right: box.right, overflow: node.scrollWidth - node.clientWidth }
        })
      })
      check('Le diagnostic et la confirmation restent lisibles à ' + width + ' px CSS',
        bounds.every(box => box.width > 0 && box.left >= -1 && box.right <= width + 1 && box.overflow <= 1), bounds)
    }
    if (SCREENSHOTS) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { ...originalViewport, height: 2570 })
      await page.evaluate(() => document.querySelector('.dt-page').scrollTo(0, 0))
      await shot('repository')
    }
  } finally {
    await page.cdp('Emulation.setDeviceMetricsOverride', originalViewport)
  }
  await page.fill('#watcher-new-repo', 'gitlab:autre/projet')
  check('Modifier la cible efface le diagnostic et oblige à vérifier le nouveau dépôt',
    await page.evaluate(() => !document.getElementById('watcher-new-access')
      && document.querySelector('#watcher-new .dt-savebar button[type=submit]')?.textContent === 'Vérifier avant d’ajouter'))
  await page.fill('#watcher-new-repo', 'gitlab:acme/widgets')
  await page.click('#watcher-new button:text-is("Vérifier mes accès")')
  await page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]').focus())
  await page.waitForFunction(() => !!document.getElementById('watcher-new-access'), null, { timeout: 5000 })
  check('Une réponse tardive respecte le déplacement du focus hors du formulaire',
    await page.evaluate(() => document.activeElement === document.querySelector('[role=tab][aria-selected=true]')))

  // Ouvrir chaque rubrique des réglages.
  await openTab('Réglages')
  const settingsEntry = await page.evaluate(() => ({
    selected: document.querySelector('[role=tab][aria-selected=true]')?.textContent,
    activeIsSelected: document.activeElement === document.querySelector('[role=tab][aria-selected=true]'),
    activeConnected: document.activeElement?.isConnected === true,
  }))
  check('Le bouton des réglages conserve le focus', settingsEntry.selected === 'Réglages'
    && settingsEntry.activeIsSelected && settingsEntry.activeConnected, settingsEntry)
  const settingsNav = await page.evaluate(() => [...document.querySelectorAll('.dt-settings-link')].map((node) => node.textContent))
  check('Les réglages présentent six rubriques et le glossaire', JSON.stringify(settingsNav)
    === JSON.stringify(["Sources", "Identifiants", "Règles de validation", "Version et mises à jour", "Critères de tri", "Objectif de la session", " · Glossaire"]), settingsNav)

  const source = await page.evaluate(() => ({
    current: document.querySelector('.dt-settings-link[aria-current=page]')?.textContent,
    title: document.querySelector('.dt-settings-body .dt-section-name')?.textContent,
    keys: [...document.querySelectorAll('.dt-settings-body dt')].map((node) => node.textContent),
    values: [...document.querySelectorAll('.dt-settings-body dd')].map((node) => node.textContent),
  }))
  check('Les sources affichent tous les renseignements attendus', source.current === "Sources" && source.title === "Sources"
    && JSON.stringify(source.keys) === JSON.stringify(["Dépôts", 'Commande GitHub (gh)', 'GitLab', "Identifiants GitHub", "Autorisations du jeton", "Dossiers d’isolation"])
    && source.values[0]?.includes('github.com/acme/widgets') && source.values[0]?.includes('git.exemple.fr/acme/paused')
    && source.values[2]?.includes('git.exemple.fr · Aucun jeton GitLab configuré.')
    && source.values[1]?.includes('gh version 2.101.0-fixture'), source)
  await shot('settings-source')

  await openSettings("Identifiants")
  const creds = await page.evaluate(() => ({
    current: document.querySelector('.dt-settings-link[aria-current=page]')?.textContent,
    title: document.querySelector('.dt-settings-body .dt-section-name')?.textContent,
    passwords: document.querySelectorAll(".dt-settings-body input[type='password']").length,
    githubLabels: document.querySelector('.dt-settings-body')?.textContent.match(/Jeton GitHub/g)?.length,
    saveButtons: [...document.querySelectorAll('.dt-settings-body button')].filter((node) => node.textContent === "Enregistrer les identifiants").length,
  }))
  check('Les identifiants présentent les champs de saisie et le bouton de sauvegarde', creds.current === "Identifiants"
    && creds.title === "Identifiants" && creds.passwords === 3 && creds.githubLabels === 2 && creds.saveButtons === 1, creds)
  await page.fill(".dt-settings-body input[type='password'] >> nth=0", 'fixture-token-not-a-secret')
  await page.fill(".dt-settings-body input[type='password'] >> nth=1", 'fixture-gitee-not-a-secret')
  await page.fill(".dt-settings-body input[type='password'] >> nth=2", 'fixture-gitlab-not-a-secret')
  await page.fill(".dt-settings-body input:not([type])", 'D:/fixture/gh-config')
  const credsEdited = await page.evaluate(() => ({
    secrets: [...document.querySelectorAll(".dt-settings-body input[type='password']")].map((node) => node.value),
    ghDir: document.querySelector(".dt-settings-body input:not([type])")?.value,
  }))
  check('Les trois identifiants restent modifiables sans enregistrement', JSON.stringify(credsEdited.secrets)
    === JSON.stringify(['fixture-token-not-a-secret', 'fixture-gitee-not-a-secret', 'fixture-gitlab-not-a-secret'])
    && credsEdited.ghDir === 'D:/fixture/gh-config', { ...credsEdited, secrets: ['fixture-only', 'fixture-only'] })
  await shot('settings-creds')

  await openSettings("Version et mises à jour")
  const update = await page.evaluate(() => ({
    current: document.querySelector('.dt-settings-link[aria-current=page]')?.textContent,
    title: document.querySelector('.dt-settings-body .dt-section-name')?.textContent,
    keys: [...document.querySelectorAll('.dt-settings-body dt')].map((node) => node.textContent),
    values: [...document.querySelectorAll('.dt-settings-body dd')].map((node) => node.textContent),
    installButtons: [...document.querySelectorAll('.dt-settings-body button')].filter((node) => node.textContent === 'Installer la mise à jour').length,
    diagnoseButtons: [...document.querySelectorAll('.dt-settings-body button')].filter((node) => node.textContent === "Copier le diagnostic").length,
  }))
  check('La réponse locale indique une version à jour', update.current === "Version et mises à jour"
    && update.title === "Version et mises à jour"
    && JSON.stringify(update.keys) === JSON.stringify(["Version actuelle", "Dernière version sur npm", "État"])
    && update.values[0] === repoPackage.version && update.values[1] === repoPackage.version
    && update.values[2] === "Déjà à jour" && update.installButtons === 0 && update.diagnoseButtons === 1, update)
  await shot('settings-update')

  await openSettings("Critères de tri")
  const diagnose = await page.evaluate(() => ({
    current: document.querySelector('.dt-settings-link[aria-current=page]')?.textContent,
    title: document.querySelector('.dt-settings-body .dt-section-name')?.textContent,
    signals: [...document.querySelectorAll('.dt-settings-body .dt-signal-lead .dt-row-name')].map((node) => node.textContent),
    weights: [...document.querySelectorAll('.dt-settings-body .dt-signal-meta')].map((node) => node.textContent),
  }))
  check('Les trois rubriques des critères de tri sont présentes', diagnose.current === "Critères de tri"
    && diagnose.title === "Critères de tri"
    && JSON.stringify(diagnose.signals) === JSON.stringify(['Ticket rouvert', 'Commentaire reçu', 'Sans attribution'])
    && JSON.stringify(diagnose.weights) === JSON.stringify(['+100 au score', '+10 au score', '+3 au score']), diagnose)
  const tagColors = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.dt-signal-lead span')].filter(el => ['Fait', 'Appréciation'].includes(el.textContent))
    return labels.map(el => {
      const style = getComputedStyle(el)
      return { label: el.textContent, color: style.color, expected: style.getPropertyValue('--dsw-alias-label-primary').trim() }
    })
  })
  check('Les étiquettes du diagnostic utilisent le texte principal du thème DSH',
    new Set(tagColors.map(item => item.label)).size === 2 && tagColors.every(item => item.color === item.expected), tagColors)
  await shot('settings-diagnose')

  await openSettings("Objectif de la session")
  const goal = await page.evaluate(() => ({
    current: document.querySelector('.dt-settings-link[aria-current=page]')?.textContent,
    title: document.querySelector('.dt-settings-body .dt-section-name')?.textContent,
    value: document.querySelector('.dt-settings-body textarea')?.value,
    saveDisabled: [...document.querySelectorAll('.dt-settings-body button')].find((node) => node.textContent === "Enregistrer l’objectif")?.disabled,
  }))
  check('Objectif de session en lecture seule sur le panneau global', goal.current === "Objectif de la session"
    && goal.title === "Objectif de la session" && goal.value === 'Objectif de recette' && goal.saveDisabled === true, goal)
  check('Objectif non modifiable dans le panneau global sans session', await page.evaluate(() => (
    document.querySelector('.dt-settings-body textarea')?.disabled === true
    && document.querySelector('.dt-settings-body')?.textContent.includes('Aucune session associée')
  )))
  await shot('settings-goal')

  // Règles et modèles · simuler les inversions de réponses avec le client réel.
  // Seuls le résultat et les requêtes observées déterminent la réussite.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const fixturePost = (path, body) => page.fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), timeout: 5000,
  })
  const gateValue = () => page.evaluate(() => document.querySelector('#gate-semantic-prompt')?.value ?? null)
  const gateBodyText = () => page.evaluate(() => document.querySelector('.dt-settings-body')?.innerText || '')
  const waitGateValue = (expected) => page.waitForFunction(
    (value) => document.querySelector('#gate-semantic-prompt')?.value === value, expected, { timeout: 25000 })
  const clickButton = async (root, text) => {
    const clicked = await page.evaluate(({ root, text }) => {
      const target = [...document.querySelectorAll(root + ' button')].find((node) => (node.textContent || '').trim() === text)
      if (!target) return false
      target.scrollIntoView({ block: 'center' })
      target.click()
      return true
    }, { root, text })
    if (!clicked) throw new Error('Bouton introuvable · ' + root + ' ' + text)
  }
  // Faire défiler avant un clic, ego-browser exige que la cible soit visible.
  const clickRefresh = async () => {
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.dt-toolbar button')]
        .find((node) => (node.textContent || '').trim() === "Actualiser")
      if (button) button.scrollIntoView({ block: 'center', inline: 'nearest' })
    })
    await page.click('.dt-toolbar button:text-is("Actualiser")')
    await sleep(250)
  }
  // La consigne se trouve en bas du panneau.
  const fillPrompt = async (value) => {
    await page.evaluate(() => {
      const node = document.querySelector('#gate-semantic-prompt')
      if (!node) throw new Error('Champ de consigne introuvable')
      node.scrollIntoView({ block: 'center', inline: 'nearest' })
    })
    await page.fill('#gate-semantic-prompt', value)
  }
  // Contrôler la visibilité de la confirmation indépendamment du défilement.
  const BANNER = ".dt-settings-body [aria-label='Confirmer le changement de dépôt']"
  const waitBanner = (timeout = 25000) => page.waitForFunction((selector) => {
    const node = document.querySelector(selector)
    return Boolean(node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden')
  }, BANNER, { timeout })
  const gateGets = (repo) => gateRace.requests.filter((row) => row.method === 'GET'
    && row.path.startsWith('/session-superagent/gates?') && (!repo || row.repo === repo))

  // Retarder la première lecture avant de changer de dépôt.
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/apple' })
  await clickRefresh()
  await fixturePost('/__fixture/gate-delays', { delays: [2000] })
  await openSettings("Règles de validation")
  await page.waitForFunction(() => [...document.querySelectorAll('.dt-settings-body .dt-section-name')]
    .some((node) => node.textContent === "Règles de validation"), undefined, { timeout: 20000 })
  // Exiger au moins une lecture du dépôt apple, sans imposer de nombre exact.
  gateScenarioCheck('U1-V0',
    gateGets('D:/fixture/work/apple').length >= 1
      && gateGets().every((row) => row.repo === 'D:/fixture/work/apple'),
    { requests: gateRace.requests })

  // V1 · Une réponse tardive de apple ne doit pas remplacer banana.
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/banana' })
  await clickRefresh()
  await waitGateValue('Dépôt D:/fixture/work/banana · consigne #1')
  await sleep(2300)
  const lateApple = { value: await gateValue(), body: await gateBodyText() }
  gateScenarioCheck('U1-V1',
    lateApple.value === 'Dépôt D:/fixture/work/banana · consigne #1' && !lateApple.body.includes('apple · consigne'),
    { value: lateApple.value, requests: gateRace.requests })

  // V2 · Préserver le brouillon saisi pendant le changement de dépôt.
  await fixturePost('/__fixture/gate-delays', { delays: [2000] })
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/cherry' })
  await clickRefresh()
  await sleep(200)
  await fillPrompt('Brouillon manuel en attente')
  const dirtyAfterFill = await page.evaluate(() => document.querySelector('.dt-settings-body .dt-savebar')?.textContent || '')
  await sleep(2400)
  const inFlightDirty = { value: await gateValue(), savebar: await page.evaluate(() => document.querySelector('.dt-settings-body .dt-savebar')?.textContent || '') }
  gateScenarioCheck('U1-V2',
    inFlightDirty.value === 'Brouillon manuel en attente' && inFlightDirty.savebar.includes('non enregistrées') && dirtyAfterFill.includes('non enregistrées'),
    { ...inFlightDirty, dirtyAfterFill })

  // V3 · Déclencher deux nouvelles lectures après une panne initiale.
  await clickButton('.dt-settings-body .dt-savebar', 'Abandonner les modifications')
  await sleep(300)
  await fixturePost('/__fixture/gate-delays', { delays: [0], failNext: true })
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/damson' })
  await clickRefresh()
  await page.waitForFunction(() => [...document.querySelectorAll('.dt-settings-body button')]
    .some((node) => (node.textContent || '').trim() === "Recharger"), undefined, { timeout: 20000 })
  await fixturePost('/__fixture/gate-delays', { delays: [2000, 0] })
  await page.evaluate(() => {
    window.__clickLog = []
    const start = Date.now()
    document.addEventListener('click', (event) => {
      window.__clickLog.push({ t: Date.now() - start, text: (event.target && event.target.textContent || '').slice(0, 30), connected: event.target?.isConnected })
    }, true)
    const button = [...document.querySelectorAll('.dt-settings-body button')]
      .find((node) => (node.textContent || '').trim() === "Recharger")
    button.click()
    window.__afterFirst = { t: Date.now() - start, connected: button.isConnected, inDom: document.contains(button) }
    button.click()
    window.__afterSecond = { t: Date.now() - start, connected: button.isConnected, inDom: document.contains(button) }
  })
  await page.waitForFunction(() => /Dépôt D:\/fixture\/work\/damson · consigne #\d+/.test(
    document.querySelector('#gate-semantic-prompt')?.value || ''), undefined, { timeout: 25000 })
  await sleep(2400)
  const sameRepo = { value: await gateValue(), body: await gateBodyText(), clicks: await page.evaluate(() => ({ log: window.__clickLog, afterFirst: window.__afterFirst, afterSecond: window.__afterSecond })) }
  console.log('V3_CLICKS ' + JSON.stringify(sameRepo.clicks))
  // Seule la dernière lecture damson compte, y compris si plusieurs appels sont regroupés.
  const lastDamson = gateGets('D:/fixture/work/damson').at(-1)
  gateScenarioCheck('U1-V3',
    Boolean(lastDamson) && sameRepo.value === 'Dépôt D:/fixture/work/damson · consigne #' + lastDamson.seq
      && !sameRepo.body.includes('damson · consigne #2'),
    { value: sameRepo.value, last: lastDamson, requests: gateRace.requests })

  // V4 · Annuler le changement conserve le brouillon et invalide la lecture déjà lancée.
  await fillPrompt('Brouillon à conserver')
  await sleep(150)
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/elder' })
  await clickRefresh()
  await waitBanner(20000)
  const confirmText = await page.evaluate(() => document.querySelector(".dt-settings-body [aria-label='Confirmer le changement de dépôt']")?.innerText || '')
  const elderBefore = gateGets('D:/fixture/work/elder').length
  await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Annuler")
  await page.waitForFunction(() => (document.querySelector('.dt-settings-body')?.innerText || '').includes('Brouillon conservé'), undefined, { timeout: 20000 })
  const elderAfterCancel = gateGets('D:/fixture/work/elder').length
  gateScenarioCheck('U1-V4',
    confirmText.includes('Le dépôt actif est maintenant « D:/fixture/work/elder') && elderBefore === 0 && elderAfterCancel === 0
      && (await gateValue()) === 'Brouillon à conserver',
    { confirmText, elderBefore, elderAfterCancel, value: await gateValue() })

  // V5 · Utiliser le dépôt retourné par la lecture pour prévisualiser et enregistrer.
  await clickButton('.dt-settings-body', "Lancer l’aperçu")
  await sleep(400)
  const previewRequest = gateRace.requests.find((row) => row.method === 'POST' && row.path.endsWith('/gates/preview'))
  await clickButton('.dt-settings-body .dt-savebar', "Enregistrer")
  await sleep(500)
  const saveRequest = gateRace.requests.find((row) => row.method === 'POST' && row.path === '/session-superagent/gates')
  gateScenarioCheck('U1-V5',
    Boolean(previewRequest && saveRequest)
      && JSON.parse(previewRequest.body).repo === 'D:/fixture/work/damson'
      && JSON.parse(saveRequest.body).repo === 'D:/fixture/work/damson',
    {
      previewRepo: previewRequest && JSON.parse(previewRequest.body).repo,
      saveRepo: saveRequest && JSON.parse(saveRequest.body).repo,
      previewBody: previewRequest && previewRequest.body,
      saveBody: saveRequest && saveRequest.body,
    })

  // V6 · Relire le dépôt courant après la sauvegarde.
  await page.waitForFunction(() => /Dépôt D:\/fixture\/work\/elder · consigne #\d+/.test(
    document.querySelector('#gate-semantic-prompt')?.value || ''), undefined, { timeout: 25000 })
  await sleep(400)
  const afterSave = { value: await gateValue(), body: await gateBodyText() }
  gateScenarioCheck('U1-V6',
    /^Dépôt D:\/fixture\/work\/elder · consigne #\d+$/.test(afterSave.value || '') && !afterSave.body.includes('Brouillon conservé'),
    afterSave)

  // U5 · Les modèles doivent appartenir au dépôt affiché dans le panneau.
  const modelValues = () => page.evaluate(() => [...document.querySelectorAll('#gate-semantic-model option')]
    .map((node) => node.value).filter(Boolean))
  const modelDropdownSize = () => page.evaluate(() => document.querySelectorAll('#gate-semantic-model option').length)
  const modelStaleVisible = () => page.evaluate(() => (document.querySelector('.dt-settings-body')?.innerText || '')
    .includes('La liste a été ignorée. Rechargez-la.'))
  const modelSelectDisabled = () => page.evaluate(() => document.querySelector('#gate-semantic-model')?.disabled === true)
  const waitModelsIdle = () => page.waitForFunction(() => [...document.querySelectorAll('.dt-settings-body button')]
    .some((node) => (node.textContent || '').trim() === "Charger la liste des modèles"), undefined, { timeout: 30000 })
  const clickModels = async () => {
    await waitModelsIdle()
    await clickButton('.dt-settings-body', "Charger la liste des modèles")
  }
  const modelTagOf = (repo) => String(repo || '').split('/').filter(Boolean).pop() || 'none'
  const modelIdFor = (repo, seq) => 'group/model-' + modelTagOf(repo) + '-' + seq
  const modelGets = (repo) => modelRace.requests.filter((row) => !repo || row.repo === repo)
  const waitModelRepo = (repo) => page.waitForFunction((prefix) => [...document.querySelectorAll('#gate-semantic-model option')]
    .some((node) => node.value.startsWith(prefix)), 'group/model-' + modelTagOf(repo) + '-', { timeout: 30000 })
  const waitGateRepo = (repo) => page.waitForFunction((prefix) => (document.querySelector('#gate-semantic-prompt')?.value || '')
    .startsWith(prefix), 'Dépôt ' + repo + ' · consigne #', { timeout: 30000 })
  const switchRepoOnly = async (repo, gateDelay = 0) => {
    await fixturePost('/__fixture/gate-delays', { delays: gateDelay > 0 ? [gateDelay] : [] })
    await fixturePost('/__fixture/workdir', { repo })
    await clickRefresh()
  }
  const bannerText = () => page.evaluate(() => document.querySelector(".dt-settings-body [aria-label='Confirmer le changement de dépôt']")?.innerText
    || document.querySelector('.dt-settings-body .dt-banner')?.innerText || '')
  const waitFor = async (predicate, timeoutMs = 10000, label = '') => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const value = predicate()
      if (value) return value
      await sleep(50)
    }
    throw new Error('Délai dépassé · ' + label)
  }
  const activateSwitch = (id) => page.evaluate((id) => {
    const holder = document.getElementById(id)
    if (!holder) return null
    const control = holder.matches('button,[role="switch"],input')
      ? holder : holder.querySelector('button,[role="switch"],input')
    if (!control) return 'no-control:' + holder.outerHTML.slice(0, 200)
    control.click()
    return 'clicked:' + control.tagName + ':' + (control.getAttribute('role') || '')
  }, id)
  const setScope = async (label) => {
    const result = await page.evaluate((label) => {
      const groups = [...document.querySelectorAll('[role="radiogroup"]')]
      const group = groups.find((node) => (node.getAttribute('aria-label') || '').includes("Portée des règles de validation"))
        || document.getElementById('gate-scope')?.closest('[role="radiogroup"]')
        || document.getElementById('gate-scope')
      const scope = group || document.querySelector('.dt-settings-body')
      const nodes = [...scope.querySelectorAll('button,[role="radio"],[role="tab"],label')]
      const target = nodes.find((node) => (node.textContent || '').trim() === label)
      if (!target) return { ok: false, html: scope ? scope.outerHTML.slice(0, 600) : null }
      target.click()
      return { ok: true, tag: target.tagName, role: target.getAttribute('role') }
    }, label)
    if (result.ok) await sleep(400)
    return result
  }

  // V0 · Contrôler la première liste après changement de dépôt.
  await fixturePost('/__fixture/model-delays', { delays: [] })
  await switchRepoOnly('D:/fixture/work/alpha')
  await waitGateRepo('D:/fixture/work/alpha')
  await waitModelRepo('D:/fixture/work/alpha')
  const alphaRequests = modelGets('D:/fixture/work/alpha')
  gateScenarioCheck('U5-V0',
    alphaRequests.length >= 1 && (await modelValues()).some((value) => value.startsWith('group/model-alpha-')),
    { requests: alphaRequests, values: await modelValues() })

  // V1 · Un brouillon conservé reste attaché à son dépôt d’origine.
  await fillPrompt('U5 Lire les modèles du dépôt courant')
  await sleep(150)
  await switchRepoOnly('D:/fixture/work/bravo')
  await waitBanner()
  await fixturePost('/__fixture/model-delays', { delays: [300] })
  const beforeM1 = modelGets().length
  await clickModels()
  await sleep(800)
  const m1Fresh = modelGets().slice(beforeM1)
  const m1Values = await modelValues()
  const m1Banner = await bannerText()
  // Tolérer les tentatives multiples mais rejeter tout modèle étranger.
  gateScenarioCheck('U5-V1',
    m1Fresh.length >= 1 && m1Fresh.every((row) => row.repo === 'D:/fixture/work/alpha')
      && modelGets('D:/fixture/work/bravo').length === 0
      && m1Values.some((value) => value.startsWith('group/model-alpha-'))
      && !m1Values.some((value) => value.startsWith('group/model-bravo-'))
      && m1Banner.includes('Le dépôt actif est maintenant « D:/fixture/work/bravo'),
    { fresh: m1Fresh, values: m1Values, banner: m1Banner })

  // Abandonner le brouillon pour passer à bravo.
  await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Abandonner le brouillon et changer de dépôt")
  await waitGateRepo('D:/fixture/work/bravo')
  await waitModelRepo('D:/fixture/work/bravo')

  // V2 · Le blocage du changement doit invalider les lectures de modèles en cours.
  await fixturePost('/__fixture/model-delays', { delays: [3000] })
  const beforeClickBravo = modelGets().length
  await clickModels()
  await waitFor(() => modelGets().length > beforeClickBravo, 5000, 'bravo models request')
  const r1 = modelGets('D:/fixture/work/bravo').at(-1)
  const beforeGateSwitch = modelGets().length
  await fixturePost('/__fixture/gate-delays', { delays: [1500] })
  await fixturePost('/__fixture/workdir', { repo: 'D:/fixture/work/charlie' })
  await clickRefresh()
  await sleep(250)
  await fillPrompt('U5 Brouillon de règle à conserver')
  await waitBanner()
  await waitFor(() => modelGets().length > beforeGateSwitch, 5000, 'gate-path bravo models request')
  const m2RestoredRows = modelGets().slice(beforeGateSwitch)
  const m2Restored = m2RestoredRows.at(-1)
  // Au moins une lecture de bravo, aucune lecture de charlie.
  gateScenarioCheck('U5-V2',
    m2RestoredRows.length >= 1 && m2RestoredRows.every((row) => row.repo === 'D:/fixture/work/bravo')
      && m2Restored !== r1 && modelGets('D:/fixture/work/charlie').length === 0,
    { restoredRows: m2RestoredRows, r1, charlie: modelGets('D:/fixture/work/charlie') })
  await sleep(3400)
  const m2Late = await modelValues()
  gateScenarioCheck('U5-V2b',
    Boolean(r1) && !m2Late.includes(modelIdFor('D:/fixture/work/bravo', r1.seq))
      && Boolean(m2Restored) && m2Late.includes(modelIdFor('D:/fixture/work/bravo', m2Restored.seq)),
    { lateValues: m2Late, r1, restored: m2Restored })

  // Abandonner le brouillon pour passer à charlie.
  await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Abandonner le brouillon et changer de dépôt")
  await waitGateRepo('D:/fixture/work/charlie')
  await waitModelRepo('D:/fixture/work/charlie')

  // V3 · Les modèles tardifs de charlie restent invisibles sur delta.
  await fixturePost('/__fixture/model-delays', { delays: [2500] })
  const beforeCharlie = modelGets('D:/fixture/work/charlie').length
  await clickModels()
  await waitFor(() => modelGets('D:/fixture/work/charlie').length > beforeCharlie, 5000, 'charlie models request')
  const rCharlie = modelGets('D:/fixture/work/charlie').at(-1)
  await fixturePost('/__fixture/model-delays', { delays: [3000] })
  await switchRepoOnly('D:/fixture/work/delta')
  await waitGateRepo('D:/fixture/work/delta')
  await waitFor(() => modelGets('D:/fixture/work/delta').length > 0, 5000, 'delta models request')
  let guardAppeared = false
  try {
    await page.waitForFunction(() => (document.querySelector('.dt-settings-body')?.innerText || '')
      .includes('La liste a été ignorée. Rechargez-la.'), undefined, { timeout: 12000 })
    guardAppeared = true
  } catch {}
  const rDelta = modelGets('D:/fixture/work/delta').at(-1)
  const guard = {
    visible: await modelStaleVisible(),
    appeared: guardAppeared,
    options: await modelDropdownSize(),
    values: await modelValues(),
    disabled: await modelSelectDisabled(),
  }
  gateScenarioCheck('U5-V3a',
    guard.visible && guard.options === 1 && guard.values.length === 1
      && Boolean(rDelta) && rDelta.repo === 'D:/fixture/work/delta',
    { guard, rDelta, charlie: rCharlie })
  await waitModelRepo('D:/fixture/work/delta')
  await sleep(2600)
  const late = { values: await modelValues(), stale: await modelStaleVisible() }
  gateScenarioCheck('U5-V3b',
    Boolean(rCharlie) && !late.values.includes(modelIdFor('D:/fixture/work/charlie', rCharlie.seq))
      && late.values.some((value) => value.startsWith('group/model-delta-'))
      && Boolean(rDelta) && late.values.includes(modelIdFor('D:/fixture/work/delta', rDelta.seq))
      && late.stale === false,
    { late, rCharlie, rDelta })

  // V4 · Le changement confirmé transfère la liste vers echo.
  await fixturePost('/__fixture/model-delays', { delays: [] })
  await fillPrompt('U5 Confirmer le changement de dépôt')
  await sleep(150)
  await switchRepoOnly('D:/fixture/work/echo')
  await waitBanner()
  const echoBefore = modelGets('D:/fixture/work/echo').length
  await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Abandonner le brouillon et changer de dépôt")
  await waitGateRepo('D:/fixture/work/echo')
  await waitModelRepo('D:/fixture/work/echo')
  const m4 = { values: await modelValues(), requests: modelGets('D:/fixture/work/echo') }
  // Vérifier la présence de la lecture sans fixer le nombre de relances.
  gateScenarioCheck('U5-V4',
    echoBefore === 0 && m4.requests.length >= 1
      && m4.requests.every((row) => row.repo === 'D:/fixture/work/echo')
      && m4.values.some((value) => value.startsWith('group/model-echo-'))
      && !m4.values.some((value) => value.startsWith('group/model-delta-')),
    { echoBefore, ...m4 })

  // V5 · Après annulation, garder echo et ne pas lire foxtrot.
  await fillPrompt('U5 Annuler le changement de dépôt')
  await sleep(150)
  await switchRepoOnly('D:/fixture/work/foxtrot')
  await waitBanner()
  await fixturePost('/__fixture/model-delays', { delays: [200] })
  const beforeCancel = modelGets().length
  await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Annuler")
  await page.waitForFunction(() => (document.querySelector('.dt-settings-body')?.innerText || '').includes('Brouillon conservé'),
    undefined, { timeout: 25000 })
  await sleep(700)
  const cancelFresh = modelGets().slice(beforeCancel)
  const m5 = { values: await modelValues(), fresh: cancelFresh, foxtrot: modelGets('D:/fixture/work/foxtrot') }
  gateScenarioCheck('U5-V5',
    cancelFresh.length >= 1 && cancelFresh.every((row) => row.repo === 'D:/fixture/work/echo')
      && m5.foxtrot.length === 0
      && (await gateValue()) === 'U5 Annuler le changement de dépôt'
      && m5.values.some((value) => value.startsWith('group/model-echo-'))
      && !m5.values.some((value) => value.startsWith('group/model-foxtrot-')),
    m5)

  // V6 · Vérifier la liste de modèles dans la portée projet lorsque le brouillon est conservé.
  await clickButton('.dt-settings-body', "Abandonner le brouillon et changer de dépôt")
  await waitGateRepo('D:/fixture/work/foxtrot')
  await waitModelRepo('D:/fixture/work/foxtrot')
  const scopeSwitch = await setScope("Projet")
  await sleep(500)
  const projectDisabled = await modelSelectDisabled()
  const dirtied = (await activateSwitch('gate-semantic-off')) || (await activateSwitch('gate-rule-abs-path-switch'))
  // Le délai dépassé est compté comme un échec par le contrôle suivant.
  let dirty = false
  try {
    await page.waitForFunction(() => (document.querySelector('.dt-settings-body')?.innerText || '').includes('non enregistrées'),
      undefined, { timeout: 4000 })
    dirty = true
  } catch {}
  gateScenarioCheck('U5-V6a',
    scopeSwitch.ok === true && projectDisabled === true && dirty === true,
    { scopeSwitch, projectDisabled, dirtied, dirty })
  await switchRepoOnly('D:/fixture/work/golf')
  const bannerShown = await waitBanner(20000).then(() => true).catch(() => false)
  await fixturePost('/__fixture/model-delays', { delays: [200] })
  const beforeProject = modelGets().length
  await clickModels()
  await sleep(700)
  const freshProject = modelGets().slice(beforeProject)
  const m6 = {
    values: await modelValues(), fresh: freshProject, golf: modelGets('D:/fixture/work/golf'),
    projectDisabled, dirty, dirtied, bannerShown, seq: modelRace.seq.get('D:/fixture/work/foxtrot'),
  }
  // Exclure les lectures de golf tant que le brouillon reste actif.
  gateScenarioCheck('U5-V6b',
    bannerShown && projectDisabled === true && freshProject.length >= 1
      && freshProject.every((row) => row.repo === 'D:/fixture/work/foxtrot') && m6.golf.length === 0
      && m6.values.includes(modelIdFor('D:/fixture/work/foxtrot', m6.seq)),
    m6)
  // Refuser une exécution incomplète des scénarios de validation.
  assertAllGateScenariosRan()
  // Abandonner le brouillon avant de tester l’anneau.
  if (bannerShown) {
    await clickButton(".dt-settings-body [aria-label='Confirmer le changement de dépôt']", "Abandonner le brouillon et changer de dépôt")
    await waitGateRepo('D:/fixture/work/golf')
  }

  // Ouvrir le vrai composant de l’anneau sans déclencher d’action.
  const orbitTrigger = '#orbit-app .sa-orbit-trigger'
  const orbitPanel = '.sa-dock-panel[role="dialog"]'
  const openOrbit = async () => {
    await page.click(orbitTrigger)
    await page.waitForSelector(orbitPanel, { state: 'visible', timeout: 5000 })
    await page.waitForFunction((selector) => {
      const panel = document.querySelector(selector)
      return panel && getComputedStyle(panel).visibility === 'visible' && document.activeElement === panel
    }, orbitPanel, { timeout: 5000 })
  }
  const waitOrbitClosed = async () => {
    await page.waitForFunction((selector) => !document.querySelector(selector), orbitPanel, { timeout: 5000 })
  }

  await openOrbit()
  const orbitOpened = await page.evaluate((selector) => {
    const panel = document.querySelector(selector)
    const trigger = document.querySelector('#orbit-app .sa-orbit-trigger')
    const rect = panel?.getBoundingClientRect()
    return {
      expanded: trigger?.getAttribute('aria-expanded'),
      label: panel?.getAttribute('aria-label'),
      ariaModal: panel?.getAttribute('aria-modal'),
      parent: panel?.parentElement?.tagName,
      rows: panel?.querySelectorAll('.sa-dock-row').length,
      repos: [...(panel?.querySelectorAll('.sa-dock-name') || [])].map((node) => node.textContent),
      targets: [...(panel?.querySelectorAll('.sa-dock-row') || [])].map(row => ({
        title: row.title, text: row.querySelector('.sa-dock-target')?.textContent,
        disabled: row.querySelector('.sa-dock-actions button')?.disabled, overflow: row.scrollWidth > row.clientWidth + 1,
      })),
      activeIsPanel: document.activeElement === panel,
      activeConnected: document.activeElement?.isConnected === true,
      style: panel ? { position: getComputedStyle(panel).position, visibility: getComputedStyle(panel).visibility, zIndex: getComputedStyle(panel).zIndex } : null,
      rect: rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : null,
      viewport: { width: innerWidth, height: innerHeight },
    }
  }, orbitPanel)
  check('L’anneau ouvre le panneau avec les deux suivis attendus', orbitOpened.expanded === 'true'
    && orbitOpened.label?.includes('total : 2') && orbitOpened.ariaModal === null && orbitOpened.parent === 'BODY'
    && orbitOpened.rows === 2 && JSON.stringify(orbitOpened.repos) === JSON.stringify(['acme/widgets', 'acme/paused'])
    && orbitOpened.style?.position === 'fixed' && orbitOpened.style?.visibility === 'visible'
    && orbitOpened.rect?.left >= 0 && orbitOpened.rect?.top >= 0
    && orbitOpened.rect?.right <= orbitOpened.viewport.width && orbitOpened.rect?.bottom <= orbitOpened.viewport.height, orbitOpened)
  check('Le focus initial atteint le panneau non modal visible', orbitOpened.activeIsPanel && orbitOpened.activeConnected, {
    activeIsPanel: orbitOpened.activeIsPanel, activeConnected: orbitOpened.activeConnected,
  })
  check('Orbit distingue l’hôte et le type de chaque suivi et bloque la vérification suspendue',
    orbitOpened.targets[0]?.text === 'github.com · Tickets' && orbitOpened.targets[1]?.text === 'git.exemple.fr · Demandes de fusion'
    && orbitOpened.targets[0].title.includes('github.com/acme/widgets · Tickets')
    && orbitOpened.targets[1].title.includes('git.exemple.fr/acme/paused · Demandes de fusion')
    && !orbitOpened.targets[0].disabled && orbitOpened.targets[1].disabled
    && orbitOpened.targets.every(t => !t.overflow), orbitOpened.targets)
  await shot('orbit-open')
  const lastRow = await page.evaluate(() => {
    const list = document.querySelector('.sa-dock-rows')
    const end = list.lastElementChild
    list.scrollTop = list.scrollHeight
    const delta = end.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom
    list.scrollTop = 0
    return { delta, height: list.clientHeight, total: list.scrollHeight }
  })
  check('Le bas de la dernière ligne est accessible dans le menu des suivis', lastRow.height > 0 && lastRow.delta <= 1, lastRow)

  // Un second clic ferme la fenêtre sans perdre le focus.
  await page.click(orbitTrigger)
  await waitOrbitClosed()
  const orbitToggledClosed = await page.evaluate(() => ({
    expanded: document.querySelector('#orbit-app .sa-orbit-trigger')?.getAttribute('aria-expanded'),
    activeIsTrigger: document.activeElement === document.querySelector('#orbit-app .sa-orbit-trigger'),
    activeConnected: document.activeElement?.isConnected === true,
  }))
  check('Un deuxième clic ferme le panneau et maintient le focus', orbitToggledClosed.expanded === 'false'
    && orbitToggledClosed.activeIsTrigger && orbitToggledClosed.activeConnected, orbitToggledClosed)

  await openOrbit()
  await page.keyboard.press('Escape')
  await waitOrbitClosed()
  await page.waitForFunction(() => document.activeElement === document.querySelector('#orbit-app .sa-orbit-trigger'), undefined, { timeout: 3000 })
  const orbitEscaped = await page.evaluate(() => ({
    expanded: document.querySelector('#orbit-app .sa-orbit-trigger')?.getAttribute('aria-expanded'),
    activeIsTrigger: document.activeElement === document.querySelector('#orbit-app .sa-orbit-trigger'),
    activeConnected: document.activeElement?.isConnected === true,
  }))
  check('Échap ferme le panneau et rend le focus à l’anneau', orbitEscaped.expanded === 'false'
    && orbitEscaped.activeIsTrigger && orbitEscaped.activeConnected, orbitEscaped)

  // Annuler la demande de suppression avant toute écriture.
  await openOrbit()
  await page.click('.sa-dock-panel .sa-dock-row:first-child .sa-dock-actions button[aria-label="Supprimer"]')
  await page.waitForSelector('.dt-modal-root .dt-modal[role="dialog"][aria-modal="true"]', { state: 'visible', timeout: 5000 })
  await page.waitForFunction(() => {
    const modal = document.querySelector('.dt-modal-root .dt-modal[role="dialog"][aria-modal="true"]')
    return modal && modal.contains(document.activeElement) && document.activeElement !== document.body
  }, undefined, { timeout: 3000 })
  const modalOpened = await page.evaluate(() => {
    const modal = document.querySelector('.dt-modal-root .dt-modal[role="dialog"][aria-modal="true"]')
    const root = document.querySelector('.dt-modal-root')
    return {
      title: modal?.getAttribute('aria-label'),
      description: modal?.querySelector('.dt-modal-description')?.textContent,
      footer: [...(modal?.querySelectorAll('.dt-modal-footer button') || [])].map((node) => node.textContent),
      orbitPresent: Boolean(document.querySelector('.sa-dock-panel[role="dialog"]')),
      activeInside: Boolean(modal?.contains(document.activeElement)),
      activeLabel: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent,
      activeConnected: document.activeElement?.isConnected === true,
      rootZIndex: root ? getComputedStyle(root).zIndex : null,
    }
  })
  check('La demande de suppression ferme le panneau avant d’ouvrir la confirmation', !modalOpened.orbitPresent
    && modalOpened.title === "Confirmer la suppression" && modalOpened.description?.includes("Supprimer")
    && JSON.stringify(modalOpened.footer) === JSON.stringify(["Annuler", "Confirmer la suppression"]), modalOpened)
  check('La fenêtre de confirmation reçoit et conserve le focus', modalOpened.activeInside
    && modalOpened.activeConnected && modalOpened.activeLabel === "Fermer", modalOpened)

  const modalTabCycle = []
  let modalFocusHeld = true
  for (let index = 0; index < 3; index += 1) {
    await page.keyboard.press('Tab')
    const focus = await page.evaluate(() => {
      const modal = document.querySelector('.dt-modal-root .dt-modal[role="dialog"][aria-modal="true"]')
      return {
        inside: Boolean(modal?.contains(document.activeElement)),
        label: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent,
        connected: document.activeElement?.isConnected === true,
      }
    })
    modalTabCycle.push(focus)
    modalFocusHeld = modalFocusHeld && focus.inside && focus.connected
  }
  check('La touche Tab parcourt les commandes de confirmation en boucle', modalFocusHeld
    && JSON.stringify(modalTabCycle.map((row) => row.label)) === JSON.stringify(["Annuler", "Confirmer la suppression", "Fermer"]), modalTabCycle)
  await shot('orbit-modal')
  await page.click('.dt-modal-root .dt-modal-footer button:text-is("Annuler")')
  await page.waitForFunction(() => !document.querySelector('.dt-modal-root .dt-modal[role="dialog"]'), undefined, { timeout: 5000 })
  await page.waitForFunction(() => document.activeElement === document.querySelector('#orbit-app .sa-orbit-trigger'), undefined, { timeout: 3000 }).catch(() => {})
  const modalCancelled = await page.evaluate(() => ({
    orbitPresent: Boolean(document.querySelector('.sa-dock-panel[role="dialog"]')),
    activeIsTrigger: document.activeElement === document.querySelector('#orbit-app .sa-orbit-trigger'),
    activeConnected: document.activeElement?.isConnected === true,
    expanded: document.querySelector('#orbit-app .sa-orbit-trigger')?.getAttribute('aria-expanded'),
  }))
  check('Annuler rend le focus à l’anneau sans rouvrir le panneau', !modalCancelled.orbitPresent
    && modalCancelled.activeIsTrigger && modalCancelled.activeConnected && modalCancelled.expanded === 'false', modalCancelled)

  if (modalCancelled.orbitPresent) {
    await page.keyboard.press('Escape')
    await waitOrbitClosed()
  }

  const errors = await page.evaluate(() => ({
    capture: window.__captureErrors.filter((event) => !String(event.message).includes('intentional-capture-stop')),
    network: window.__networkViolations,
  }))
  check('Aucune erreur de page ni requête externe', errors.capture.length === 0 && errors.network.length === 0, errors)
  // Écarter uniquement les écritures prévues sur le serveur local.
  const mutations = apiLog.filter((row) => row.method !== 'GET' && !row.path.startsWith('/session-superagent/gates') && !isIssue58WatchMutation(row) && !isIssue60WatchMutation(row) && !isSimulation(row) && !isAccessCheck(row))
  const traceCalls = apiLog.filter((row) => row.path.startsWith('/session-superagent/trace'))
  const updateCalls = apiLog.filter((row) => row.path.startsWith('/session-superagent/update'))
  check('Les trois routes locales répondent aux appels du panneau', apiLog.some((row) => row.path === '/session-superagent/state')
    && traceCalls.length === 1 && traceCalls[0].path === '/session-superagent/trace?number=42'
    && updateCalls.length >= 1 && updateCalls.every((row) => row.method === 'GET'), { traceCalls, updateCalls, origin })
  check('Aucune écriture hors des scénarios autorisés', mutations.length === 0 && errors.network.length === 0, { mutations, external: errors.network })

  // Provoquer un refus explicite sur la boucle locale pour contrôler la protection en écriture.
  const guardProbe = await page.fetch('/session-superagent/watch', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'delete', id: 'fixture-read-only-guard-probe' }), timeout: 5000,
  })
  check('La tentative d’écriture interdite reçoit une réponse 403', guardProbe.status === 403
    && String(guardProbe.body).includes('fixture-read-only')
    && apiLog.filter((row) => row.method !== 'GET' && !row.path.startsWith('/session-superagent/gates') && !isIssue58WatchMutation(row) && !isIssue60WatchMutation(row) && !isSimulation(row) && !isAccessCheck(row)).length === 1
    && apiLog.at(-1)?.body.includes('fixture-read-only-guard-probe'),
  { status: guardProbe.status, body: guardProbe.body, request: apiLog.at(-1) })
  // Ticket 35 · Le dock étroit cumule transform, contain et overflow hidden.
  // Le portail doit sortir de ce contexte pour que les commandes restent cliquables.
  // Le serveur local répond 403 au clic de confirmation pour en prouver la réception.
  mkdirSync(ISSUE35_ARTIFACTS, { recursive: true })
  const dockTrigger = '#dock-app .sa-orbit-trigger'
  const dockPanelSelector = '.sa-dock-panel[role="dialog"]'
  const confirmModalSelector = '.dt-modal-root .dt-modal[role="dialog"][aria-modal="true"]'
  const dockGeometry = async () => page.evaluate((selectors) => {
    const dock = document.getElementById('dock-app')
    const root = document.querySelector('.dt-modal-root')
    const modal = document.querySelector(selectors.confirmModal)
    const footer = modal && modal.querySelector('.dt-modal-footer')
    const buttons = [...((footer && footer.querySelectorAll('button')) || [])]
    const cancel = buttons.find((node) => node.textContent === "Annuler")
    const confirm = buttons.find((node) => node.textContent === "Confirmer la suppression")
    const box = (node) => {
      if (!node) return null
      const rect = node.getBoundingClientRect()
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    }
    const cover = (node) => {
      const rect = box(node)
      if (!rect) return null
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    }
    const cancelHit = cover(cancel)
    const confirmHit = cover(confirm)
    const dockRect = box(dock)
    const cancelRect = box(cancel)
    const confirmRect = box(confirm)
    const rootStyle = root ? getComputedStyle(root) : null
    const dockStyle = dock ? getComputedStyle(dock) : null
    const cancelled = cancelHit && cancel && (cancelHit === cancel || cancel.contains(cancelHit))
    const confirmed = confirmHit && confirm && (confirmHit === confirm || confirm.contains(confirmHit))
    const inViewport = (rect) => Boolean(rect && rect.left >= 0 && rect.top >= 0
      && rect.right <= innerWidth && rect.bottom <= innerHeight)
    return {
      rootParent: root && root.parentElement ? root.parentElement.tagName : null,
      root: box(root),
      dock: dockRect,
      modal: box(modal),
      footer: box(footer),
      cancel: cancelRect,
      confirm: confirmRect,
      cancelHit: cancelHit ? (cancelHit.tagName + '.' + String(cancelHit.className || '')) : null,
      confirmHit: confirmHit ? (confirmHit.tagName + '.' + String(confirmHit.className || '')) : null,
      cancelHitIsButton: Boolean(cancelled),
      confirmHitIsButton: Boolean(confirmed),
      cancelInViewport: inViewport(cancelRect),
      confirmInViewport: inViewport(confirmRect),
      dockAncestor: dockStyle ? { contain: dockStyle.contain, transform: dockStyle.transform, overflow: dockStyle.overflow } : null,
      rootPosition: rootStyle ? rootStyle.position : null,
      viewport: { width: innerWidth, height: innerHeight },
      modalInsideDock: Boolean(dockRect && box(modal)
        && box(modal).left >= dockRect.left && box(modal).right <= dockRect.right
        && box(modal).top >= dockRect.top && box(modal).bottom <= dockRect.bottom),
    }
  }, { confirmModal: confirmModalSelector })

  const openDockOrbit = async () => {
    await page.click(dockTrigger)
    await page.waitForFunction((selector) => {
      const panel = document.querySelector(selector)
      return panel && getComputedStyle(panel).visibility === 'visible'
    }, dockPanelSelector, { timeout: 5000 })
  }
  const openDockConfirm = async () => {
    await page.click('.sa-dock-panel[role="dialog"] .sa-dock-row:first-child .sa-dock-actions button[aria-label="Supprimer"]')
    await page.waitForSelector(confirmModalSelector, { state: 'visible', timeout: 5000 })
    await page.waitForFunction((selector) => {
      const modal = document.querySelector(selector)
      return modal && modal.contains(document.activeElement) && document.activeElement !== document.body
    }, confirmModalSelector, { timeout: 3000 })
  }
  const waitDockConfirmClosed = async () => {
    try {
      await page.waitForFunction((selector) => !document.querySelector(selector), confirmModalSelector, { timeout: 4000 })
      return true
    } catch {
      return false
    }
  }
  const dockFocus = async () => page.evaluate((selector) => {
    const trigger = document.querySelector(selector)
    return {
      activeIsTrigger: document.activeElement === trigger,
      activeConnected: document.activeElement?.isConnected === true,
      expanded: trigger?.getAttribute('aria-expanded'),
      modalPresent: Boolean(document.querySelector('.dt-modal-root .dt-modal[role="dialog"]')),
      orbitPresent: Boolean(document.querySelector('.sa-dock-panel[role="dialog"]')),
    }
  }, dockTrigger)
  const dockPoint = async (text) => page.evaluate(({ selector, text }) => {
    const modal = document.querySelector(selector)
    const button = [...(modal?.querySelectorAll('.dt-modal-footer button') || [])].find((node) => node.textContent === text)
    if (!button) return null
    const rect = button.getBoundingClientRect()
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
    }
  }, { selector: confirmModalSelector, text })
  const dockClickButton = async (text, label) => {
    const point = await dockPoint(text)
    if (!point || !point.inViewport) return { point, clicked: false }
    await page.mouse.click(point.x, point.y, { label })
    return { point, clicked: true }
  }

  // Masquer le dock hors de ces scénarios pour laisser les réglages accessibles.
  await page.evaluate(() => { document.getElementById('dock-app').style.visibility = 'visible' })
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
  await page.waitForTimeout(250)
  await openDockOrbit()
  await openDockConfirm()
  const dockOpened = await dockGeometry()
  writeFileSync(join(ISSUE35_ARTIFACTS, 'dock-confirm-geometry.json'), JSON.stringify({ phase: 'modal-open-390', dockOpened }, null, 2))
  observe('#35 · Géométrie de la confirmation à 390 px', dockOpened)
  check('#35 · La confirmation est montée dans document.body', dockOpened.rootParent === 'BODY'
    && dockOpened.rootPosition === 'fixed'
    && dockOpened.root?.width >= dockOpened.viewport.width - 1
    && dockOpened.root?.height >= dockOpened.viewport.height - 1, dockOpened)
  check('#35 · Les boutons du pied de fenêtre sont visibles et cliquables', dockOpened.footer !== null
    && dockOpened.cancelInViewport && dockOpened.confirmInViewport
    && dockOpened.cancelHitIsButton && dockOpened.confirmHitIsButton
    && dockOpened.modalInsideDock === false, dockOpened)

  // Le cycle Tab reste dans la confirmation montée sous body.
  const dockTabCycle = []
  let dockTabHeld = true
  for (let index = 0; index < 3; index += 1) {
    await page.keyboard.press('Tab')
    const focus = await page.evaluate((selector) => {
      const modal = document.querySelector(selector)
      return {
        inside: Boolean(modal && modal.contains(document.activeElement)),
        label: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent,
        connected: document.activeElement?.isConnected === true,
      }
    }, confirmModalSelector)
    dockTabCycle.push(focus)
    dockTabHeld = dockTabHeld && focus.inside && focus.connected
  }
  check('#35 · Tab reste dans la confirmation', dockTabHeld
    && JSON.stringify(dockTabCycle.map((row) => row.label)) === JSON.stringify(["Annuler", "Confirmer la suppression", "Fermer"]), dockTabCycle)

  // Prendre une capture étroite dans chaque thème.
  const issue35Shots = []
  const issue35Shot = async (name) => {
    const path = join(ISSUE35_ARTIFACTS, name)
    try {
      await page.screenshot({ path })
      issue35Shots.push(path)
      observe('#35 · Capture', { path, bytes: statSync(path).size })
    } catch (error) {
      const detail = String((error && error.message) || error)
      console.log(`SKIP Issue #35 Capture ${name} ${JSON.stringify(detail)}`)
      observe('#35 · Capture indisponible', { name, error: detail })
    }
  }
  await issue35Shot('issue35-dock-confirm-dark-390.png')
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  await page.waitForTimeout(120)
  await issue35Shot('issue35-dock-confirm-light-390.png')
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', 'true'))
  await page.waitForTimeout(120)

  // La confirmation doit émettre un seul POST et garder l’erreur 403 visible.
  const beforeConfirmPosts = apiLog.filter((row) => row.method === 'POST' && row.path === '/session-superagent/watch').length
  const confirmClick = await dockClickButton("Confirmer la suppression", "Confirmer la suppression")
  let confirmErrorShown = false
  if (confirmClick.clicked) {
    try {
      await page.waitForFunction((selector) => {
        const error = document.querySelector(selector + ' .dt-error')
        return Boolean(error && error.textContent.includes('Échec de la suppression'))
      }, confirmModalSelector, { timeout: 3000 })
      confirmErrorShown = true
    } catch {}
  }
  const confirmClicked = await page.evaluate((selector) => {
    const modal = document.querySelector(selector)
    const error = modal?.querySelector('.dt-error')
    const button = [...(modal?.querySelectorAll('.dt-modal-footer button') || [])].find((node) => node.textContent === "Confirmer la suppression")
    return {
      error: error?.textContent || null,
      errorRole: error?.getAttribute('role') || null,
      buttonText: button?.textContent || null,
      buttonBusy: button?.getAttribute('aria-busy') || null,
      modalPresent: Boolean(modal),
    }
  }, confirmModalSelector)
  const confirmPosts = apiLog.filter((row) => row.method === 'POST' && row.path === '/session-superagent/watch')
  check('#35 · La confirmation émet une seule demande de suppression et affiche l’erreur 403 dans la fenêtre',
    confirmClick.clicked && confirmErrorShown && confirmClicked.modalPresent
    && confirmPosts.length === beforeConfirmPosts + 1
    && confirmPosts.at(-1)?.body.includes('"action":"delete"')
    && confirmClicked.errorRole === 'alert',
    { confirmClick, confirmClicked, confirmPosts: confirmPosts.length })

  // L’annulation ferme la fenêtre et rend le focus à l’anneau.
  const cancelClick = await dockClickButton("Annuler", "Annuler")
  const cancelClosed = cancelClick.clicked ? await waitDockConfirmClosed() : false
  if (cancelClosed) {
    try {
      await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), dockTrigger, { timeout: 3000 })
    } catch {}
  }
  const dockCancelled = await dockFocus()
  check('#35 · Annuler ferme la fenêtre et rend le focus à l’anneau',
    cancelClick.clicked && cancelClosed && !dockCancelled.modalPresent
    && !dockCancelled.orbitPresent && dockCancelled.activeIsTrigger
    && dockCancelled.activeConnected && dockCancelled.expanded === 'false',
    { cancelClick, cancelClosed, dockCancelled })

  // Tester Échap si l’annulation a bien fermé la fenêtre précédente.
  let dockEscaped = null
  if (cancelClosed) {
    await openDockOrbit()
    await openDockConfirm()
    await page.keyboard.press('Escape')
    const escapeClosed = await waitDockConfirmClosed()
    if (escapeClosed) {
      try {
        await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), dockTrigger, { timeout: 3000 })
      } catch {}
    }
    dockEscaped = await dockFocus()
    check('#35 · Échap ferme la fenêtre et rend le focus à l’anneau',
      escapeClosed && !dockEscaped.modalPresent && !dockEscaped.orbitPresent
      && dockEscaped.activeIsTrigger && dockEscaped.activeConnected, dockEscaped)
  } else {
    check('#35 · Échap ferme la fenêtre et rend le focus à l’anneau', false, { skipped: 'La fenêtre est restée ouverte après annulation' })
  }

  // Reprendre les mesures à 1440 px.
  let dockDesktop = null
  if (dockEscaped && !dockEscaped.modalPresent) {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
    await page.waitForTimeout(250)
    await openDockOrbit()
    await openDockConfirm()
    dockDesktop = await dockGeometry()
    writeFileSync(join(ISSUE35_ARTIFACTS, 'dock-confirm-geometry-desktop.json'), JSON.stringify({ phase: 'desktop-1440', dockDesktop }, null, 2))
    await issue35Shot('issue35-dock-confirm-dark-1440.png')
    check('#35 · Fenêtre complète et boutons cliquables à 1440 px', dockDesktop.rootParent === 'BODY'
      && dockDesktop.cancelInViewport && dockDesktop.confirmInViewport
      && dockDesktop.cancelHitIsButton && dockDesktop.confirmHitIsButton, dockDesktop)
    await dockClickButton("Annuler", "Annuler")
    await waitDockConfirmClosed()
  } else {
    check('#35 · Fenêtre complète et boutons cliquables à 1440 px', false, { skipped: 'La fenêtre précédente reste ouverte' })
  }
  if (issue35Shots.length >= 2) {
    check('#35 · Une capture par thème en vue étroite', issue35Shots.some((path) => path.includes('dark'))
      && issue35Shots.some((path) => path.includes('light')), issue35Shots.map((path) => path.replace(`${REPO}/`, '')))
  } else {
    observe('#35 · Captures incomplètes', issue35Shots)
  }

  // Comparer les rectangles à la zone visible pour quatre hauteurs.
  // À 180 et 140 px, faire défiler jusqu’aux boutons de confirmation.
  for (const height of [415, 320, 180, 140]) {
    const width = 520
    const name = `Confirmation de suppression ${width}x${height} géométrie, défilement, focus et Échap`
    const artifactBase = `orbit-viewport-${width}x${height}`
    let before = null
    let after = null
    let escaped = null
    let escapeClosed = false
    let runError = null
    const measure = () => page.evaluate((selector) => {
      const root = document.querySelector('.dt-modal-root')
      const modal = document.querySelector(selector)
      const body = modal?.querySelector('.dt-modal-body')
      const header = modal?.querySelector('.dt-modal-header')
      const description = modal?.querySelector('.dt-modal-description')
      const footer = modal?.querySelector('.dt-modal-footer')
      const buttons = [...(footer?.querySelectorAll('button') || [])]
      const cancel = buttons.find((node) => node.textContent === "Annuler")
      const confirm = buttons.find((node) => node.textContent === "Confirmer la suppression")
      const box = (node) => {
        if (!node) return null
        const rect = node.getBoundingClientRect()
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
      }
      const visual = window.visualViewport
      const viewport = {
        width: visual?.width || innerWidth,
        height: visual?.height || innerHeight,
        offsetLeft: visual?.offsetLeft || 0,
        offsetTop: visual?.offsetTop || 0,
        scale: visual?.scale || 1,
      }
      const inViewport = (rect) => Boolean(rect && rect.left >= viewport.offsetLeft && rect.top >= viewport.offsetTop
        && rect.right <= viewport.offsetLeft + viewport.width && rect.bottom <= viewport.offsetTop + viewport.height)
      const hit = (node) => {
        const rect = box(node)
        if (!rect || !inViewport(rect)) return null
        const element = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        return element ? { tag: element.tagName, className: String(element.className || ''), isButton: element === node || node.contains(element) } : null
      }
      const style = modal ? getComputedStyle(modal) : null
      const rootStyle = root ? getComputedStyle(root) : null
      const bodyStyle = body ? getComputedStyle(body) : null
      const modalRect = box(modal)
      const rootRect = box(root)
      return {
        rootParent: root?.parentElement?.tagName || null,
        root: rootRect,
        rootInViewport: inViewport(rootRect),
        rootStyle: rootStyle ? {
          position: rootStyle.position,
          boxSizing: rootStyle.boxSizing,
          paddingTop: rootStyle.paddingTop,
          paddingRight: rootStyle.paddingRight,
          paddingBottom: rootStyle.paddingBottom,
          paddingLeft: rootStyle.paddingLeft,
          overflowY: rootStyle.overflowY,
        } : null,
        viewport,
        dialog: modalRect,
        dialogInViewport: inViewport(modalRect),
        header: box(header),
        description: box(description),
        body: body ? {
          rect: box(body),
          scrollTop: body.scrollTop,
          scrollHeight: body.scrollHeight,
          clientHeight: body.clientHeight,
          minHeight: bodyStyle?.minHeight || null,
          overflowY: bodyStyle?.overflowY || null,
        } : null,
        footer: box(footer),
        cancel: box(cancel),
        confirm: box(confirm),
        cancelInViewport: inViewport(box(cancel)),
        confirmInViewport: inViewport(box(confirm)),
        cancelHit: hit(cancel),
        confirmHit: hit(confirm),
        activeInside: Boolean(modal?.contains(document.activeElement)),
        activeLabel: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || null,
        activeConnected: document.activeElement?.isConnected === true,
        scroll: modal ? { top: modal.scrollTop, height: modal.scrollHeight, clientHeight: modal.clientHeight } : null,
        style: style ? {
          position: style.position,
          width: style.width,
          height: style.height,
          minHeight: style.minHeight,
          maxHeight: style.maxHeight,
          gap: style.gap,
          overflowY: style.overflowY,
          transform: style.transform,
          boxSizing: style.boxSizing,
        } : null,
        wheelPoint: modalRect ? {
          x: Math.max(1, Math.min(modalRect.left + modalRect.width / 2, viewport.offsetLeft + viewport.width - 1)),
          y: Math.max(1, Math.min(modalRect.top + Math.min(modalRect.height, viewport.height) / 2, viewport.offsetTop + viewport.height - 1)),
        } : null,
      }
    }, confirmModalSelector)
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await page.evaluate(() => { document.getElementById('app').style.minHeight = '0' })
      await page.waitForTimeout(150)
      await openDockOrbit()
      await openDockConfirm()
      before = await measure()
      await issue35Shot(`${artifactBase}.png`)
      if (before.wheelPoint) {
        await page.mouse.move(before.wheelPoint.x, before.wheelPoint.y)
        await page.mouse.wheel(0, 720)
      }
      await page.waitForTimeout(100)
      after = await measure()
      await page.keyboard.press('Escape')
      escapeClosed = await waitDockConfirmClosed()
      if (escapeClosed) {
        try {
          await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), dockTrigger, { timeout: 3000 })
        } catch {}
      }
      escaped = await dockFocus()
    } catch (error) {
      runError = String(error && error.stack || error)
    }
    const detail = { before, after, escapeClosed, escaped, runError }
    writeFileSync(join(ISSUE35_ARTIFACTS, `${artifactBase}.json`), JSON.stringify(detail, null, 2))
    observe(`Confirmation de suppression sur petit écran ${width}x${height}`, detail)
    const noScrollNeeded = before?.scroll && before.scroll.height <= before.scroll.clientHeight + 1
    const scrolled = after?.scroll?.top > 0
    check(name, !runError && before?.rootParent === 'BODY' && before.rootInViewport && before.dialogInViewport
      && before.activeInside && before.activeConnected
      && (noScrollNeeded || scrolled)
      && after?.cancelInViewport && after?.confirmInViewport
      && after?.cancelHit?.isButton && after?.confirmHit?.isButton
      && after.activeInside && after.activeConnected
      && escapeClosed && escaped && !escaped.modalPresent && !escaped.orbitPresent
      && escaped.activeIsTrigger && escaped.activeConnected && escaped.expanded === 'false', detail)
  }
  if (SCREENSHOTS) {
    check('Les deux thèmes des vues du panneau et des réglages', [...DESK_VIEWS].every(name => deskCaptures.includes(name)), deskCaptures)
  } else {
    console.log(`SKIP desk captures ${deskCaptures.length}/${DESK_VIEWS.size} · contrôles fonctionnels terminés`)
    observe('Captures du panneau incomplètes, références conservées', deskCaptures)
  }
  if (SCREENSHOTS) {
    const expected = ['orbit-open', 'orbit-modal'].flatMap(view =>
      ['', '-light'].map(suffix => join(SCREENSHOTS, 'panel-chromium-' + view + suffix + '.png')))
    check('L’anneau et sa confirmation ont chacun une capture claire et une capture sombre',
      expected.every(path => artifacts.includes(path) && existsSync(path) && statSync(path).size > 0),
      expected.map(path => path.replace(`${REPO}/`, '')))
  }
  completed = true
  if (results.some((row) => !row.pass)) process.exitCode = 1
} catch (error) {
  debug(`VERIFY_ERROR ${String(error && error.stack || error)}`)
  console.error('VERIFY_ERROR', error)
  check('Exécution du banc', false, String(error && error.stack || error))
  try {
    console.error('LAST_SNAPSHOT', JSON.stringify(await page.evaluate(() => ({
      ready: window.__harnessReady,
      harnessError: window.__harnessError,
      captured: window.__captured,
      clientCaptured: window.__clientCaptured,
      errors: window.__captureErrors,
      body: document.body.innerText.slice(0, 4000),
    })), null, 2))
  } catch {}
  process.exitCode = 1
} finally {
  const summary = {
    passed: results.filter((row) => row.pass).length,
    failed: results.filter((row) => !row.pass).length,
    total: results.length,
    chromium,
    repoVersion: repoPackage.version,
    clientSha256,
    scriptSha256,
    frontendVersion: installed.frontendVersion,
    asarSha256: installed.asarSha256,
    exitCode: process.exitCode || 0,
    checks: results,
    screenshots: artifacts.map((path) => ({
      path: path.replace(`${REPO}/`, ''),
      bytes: readFileSync(path).length,
      sha256: sha256(readFileSync(path)),
    })),
    deskCaptures,
    screenshotSkips: observations.filter((row) => row.name.includes('Capture') && (row.detail?.error || row.detail?.reason)),
    apiLog,
    unverified,
  }
  debug(`SUMMARY ${JSON.stringify(summary, null, 2)}`)
  console.log(`SUMMARY ${JSON.stringify(summary, null, 2)}`)
  const closing = new Promise((resolve) => server.close(resolve))
  server.closeAllConnections?.()
  await closing
  if (completed) await task.finish({ keep: [] })
  else console.log(`TASK_SPACE_KEPT ${task.spaceId} · environnement conservé après erreur`)
}
