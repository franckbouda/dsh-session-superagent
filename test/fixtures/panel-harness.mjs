// Exécuter le vrai client.js sans navigateur avec un double de React. Les tests et les instantanés des libellés
// partagent ce banc de rendu.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SOURCE = readFileSync(fileURLToPath(new URL('../../client.js', import.meta.url)), 'utf8')

// Charger le client dans un environnement minimal et recueillir ses emplacements d’interface. options.fetch
// permet de simuler un code 304 ou une erreur du serveur. Sans option, fournir une réponse 200 avec un objet
// vide.
export function loadClient(options = {}) {
  let mod = null
  // Registre des setTimeout (les cas ne les exécutent vraiment qu’à flushTimers()) + file des microtasks
  const timers = []
  const micro = []
  // Issue #114 : avec persistentRefs, les refs sont positionnelles et survivent aux
  // rendus successifs (sémantique React réelle) — nécessaire pour tester les
  // créations successives : la référence qui compare les valeurs à envoyer doit traverser
  // le POST suivant. Désactivé par défaut : les tests existants gardent des refs neuves
  // à chaque rendu (comportement inchangé).
  const persistentRefs = options.persistentRefs === true
  const refSlots = []
  let refCursor = 0
  // #148 : simulation de focus optionnelle — loadClient({ dom: ['un-id', …] }) enregistre
  // des bouchons focalisables ; document.getElementById les renvoie et focus() y consigne
  // l'appel. Par défaut getElementById renvoie toujours null : les cas existants qui
  // comptent sur « pas de DOM » restent inchangés (fidélité du banc avant tout).
  const domIds = new Set(options.dom || [])
  const domElements = new Map()
  const focusLog = []
  const getDomElement = (id) => {
    if (!domIds.has(id)) return null
    if (!domElements.has(id)) {
      domElements.set(id, { id, textContent: '', parentNode: null, focus() { focusLog.push(id) } })
    }
    return domElements.get(id)
  }
  // Les écouteurs de niveau window doivent pouvoir être déclenchés par les cas (le nom de l’onglet suit les autres pages via l’événement « storage ») :
  // auparavant addEventListener était une fonction vide : un écouteur enregistré ne recevait jamais d’événement — un stub plus propre que le runtime masque les bugs.
  const windowListeners = new Map()
  // Conserver les rappels enregistrés avec ctx.inject(deps, cb).
  const deferredInjects = []
  // Garder également la liste complète pour rejouer les injections après reconstruction d’un service.
  const injectCalls = []
  const sandbox = {
    window: {
      __ModuleLoader__: { load(m) { mod = m } },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener(type, fn) {
        if (typeof fn !== 'function') return
        if (!windowListeners.has(type)) windowListeners.set(type, new Set())
        windowListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        const set = windowListeners.get(type)
        if (set) set.delete(fn)
      },
    },
    // Issue #52 : la locale navigateur initiale (navigator.language) doit pouvoir être
    // simulée — client.js la lit au chargement du module, avant toute réponse serveur.
    // Sans option, le sandbox n'a toujours pas de navigator (comportement inchangé).
    navigator: options.navigator,
    document: {
      getElementById: getDomElement,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
      // Issue #97 : le parcours « retour depuis un ticket » requiert querySelector ;
      // surcharge optionnelle — sans elle, le sandbox n'en a toujours pas (inchangé).
      querySelector: options.querySelector,
      // Issue #152 : la restitution du focus compare document.activeElement au nœud du
      // bouton. Le banc l'expose (options.document + client.document) pour que les cas
      // puissent poser un activeElement factice ; par défaut il n'y a pas de focus.
      activeElement: null,
      ...(options.document || {}),
    },
    fetch: options.fetch || (() => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') })),
    // Le remplacement local du nom de l’onglet vit dans localStorage (périmètre du profil de ce navigateur). Le sandbox n’en a par défaut **aucun** —
    // équivalent du mode privé ou d’un sandbox restreinte ; les cas qui simulent une « écriture qui tient » passent explicitement une implémentation en mémoire.
    localStorage: options.localStorage,
    sessionStorage: options.sessionStorage,
    ...(options.clock?.Date ? { Date: options.clock.Date } : {}),
    setInterval: options.clock?.setInterval || (() => 0),
    clearInterval: options.clock?.clearInterval || (() => {}),
    // Simuler setTimeout pour que les messages de confirmation ou d’erreur puissent s’afficher après un
    // enregistrement. L’absence de minuteurs provoquait un échec dans ces interactions (audit T38).
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms }); return id },
    clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1) },
    queueMicrotask: (fn) => { micro.push(fn) },
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox)
  assert.ok(mod, 'Le module n’a pas appelé __ModuleLoader__.load')

  // Enregistrer les appels de mise à jour pour vérifier l’effet réel d’une interaction sur l’état.
  const hooks = { queue: [], index: 0, stateCalls: [] }
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      // Comme React, sortir key des propriétés du composant. Le conserver dans props rendrait le test plus
      // permissif que le véritable rendu dans l’hôte.
      const { key, ...rest } = props || {}
      const node = {
        type,
        props: { ...rest, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) },
      }
      if (key !== undefined) node.key = key
      return node
    },
    memo: (fn) => fn,
    // Activer les primitives de l’hôte à la demande. Les autres tests conservent le repli local.
    ...(options.hostReact ? {
      isValidElement: value => Boolean(value && typeof value === 'object' && 'type' in value && 'props' in value),
      forwardRef: render => props => render(props, props.ref ?? null),
    } : {}),
    // Conserver les mises à jour de chaque état. Une fonction vide ne détecterait aucune rupture entre un clic et
    // le changement de section attendu (audit T38).
    useState(init) {
      const index = hooks.index
      const value = index < hooks.queue.length ? hooks.queue[index] : (typeof init === 'function' ? init() : init)
      hooks.index += 1
      const setter = (next) => {
        hooks.stateCalls.push({ index, next: typeof next === 'function' ? next(value) : next })
      }
      return [value, setter]
    },
    // L’effect n’est **pas exécuté** par défaut (le faire tourner déclencherait le polling /state et casserait les cas statiques existants).
    // Mais les comportements « abonnement → événement externe → changement d’état » doivent rester vérifiables : ils sont enregistrés ici et les cas les exécutent explicitement via runEffects().
    useEffect(fn, deps) { if (typeof fn === 'function') effects.push({ fn, deps }) },
    useCallback: (fn) => fn,
    useRef: persistentRefs
      ? (initial) => {
          const index = refCursor
          refCursor += 1
          if (!refSlots[index]) refSlots[index] = { current: initial }
          return refSlots[index]
        }
      : (value) => ({ current: value }),
  }

  // Effects enregistrés pendant ce render (exécutés seulement par runEffects()), vidés à chaque render
  const effects = []
  const registrations = []
  const defaultSessionCatalog = { phase: 'ready', byId: { s1: { title: 'Session du projet courant' }, 'session-a': { title: 'Session A' } } }
  // Le contexte par défaut fournit les services nécessaires à la vue globale et au panneau de session. Une option
  // services explicite, même vide, doit reproduire exactement les services choisis par le test pour couvrir les
  // modes dégradés.
  const defaultDefinitions = new Map()
  const services = options.services === undefined ? {
    layout: { selectPanel() {} },
    sidebarRight: { openTab() {} },
    sidebarRightTabs: {
      register(definition) {
        defaultDefinitions.set(definition.kind, definition)
        return () => {
          if (defaultDefinitions.get(definition.kind) === definition) defaultDefinitions.delete(definition.kind)
        }
      },
      get: (kind) => defaultDefinitions.get(kind),
      entries: () => [...defaultDefinitions.values()],
    },
    sessions: { list: { getSnapshot: () => defaultSessionCatalog }, refresh: async () => {} },
  } : options.services
  // Maintenir les inscriptions actives. Une seconde inscription avec le même identifiant et la même priorité doit
  // reproduire le conflit que signalerait le service de l’hôte.
  const live = new Set()
  // Reproduire l’injection Cordis. Attendre la disponibilité des dépendances avant le premier appel, puis
  // permettre une nouvelle exécution si un service est reconstruit.
  const ctx = {
    effect: (fn) => fn(),
    // Les tests de navigation peuvent remplacer explicitement layout, sidebarRight et sessions.
    get: (name) => services[name],
    inject: (deps, fn) => {
      const call = { deps: deps || [], fn }
      injectCalls.push(call)
      if (options.deferInject) deferredInjects.push(call)
      else fn()
    },
    slots: {
      inject: (_name, fn) => fn(),
      register(opts, Component) {
        const clash = registrations.find((r) => live.has(r)
          && r.opts.name === opts.name && r.opts.id === opts.id
          && (r.opts.priority ?? 0) === (opts.priority ?? 0))
        if (clash) {
          throw new Error('list slot "' + opts.name + '" already has an entry with id "' + opts.id
            + '" — register at a different priority to shadow it (lowest renders)')
        }
        const registration = { opts, Component }
        registrations.push(registration)
        live.add(registration)
        return () => { live.delete(registration) }
      },
    },
  }
  mod.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives' && options.primitives !== undefined) return options.primitives
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)

  // Transmettre les propriétés du panneau pour tester en particulier les vues avec et sans session sélectionnée.
  const render = (registration, queue, props = {}) => {
    effects.length = 0
    hooks.queue = queue || []
    hooks.index = 0
    refCursor = 0
    const tree = registration.Component(props)
    // Audit T38 : les files positionnelles se **désalignent en silence**. Mais la vérification ne peut pas se faire ici —
    // à ce stade seul le **composant racine** a fini de tourner ; les sous-composants (ConfirmBtn avec son propre useState, par exemple) ne tournent qu’à l’expansion par walk().
    // On note donc le « nombre de slots attendu » sur l’arbre, et walk() le compare en fin de parcours.
    Object.defineProperty(tree, '__panelVerify', {
      enumerable: false,
      value: () => {
        const message = 'Décalage dans la file de ' + hooks.queue.length + ' états, le composant utilise ' + hooks.index
          + ' appels useState (' + registration.opts.id + '). Le rendu risque d’afficher un état erroné.'
        if (hooks.queue.length === hooks.index) return
        // Refuser tout excédent d’états. Accepter une liste plus courte hors mode strict, lorsque les valeurs par
        // défaut suffisent.
        const strict = globalThis.process && globalThis.process.env && globalThis.process.env.PANEL_STRICT === '1'
        if (hooks.queue.length > hooks.index || strict) throw new Error(message)
        if (globalThis.process && globalThis.process.env && globalThis.process.env.PANEL_WARN === '1') {
          console.warn('[panel-harness] ' + message)
        }
      },
    })
    return tree
  }
  // Simuler une fenêtre étroite sans exposer les détails internes de l’environnement au test.
  const setViewport = (width) => { sandbox.window.innerWidth = width }
  return {
    id: mod.id,
    registrations,
    // Exécuter les injections dont les dépendances sont disponibles. Garder les autres en attente du prochain
    // passage.
    flushInjects: () => {
      let called = 0
      const pending = []
      for (const call of deferredInjects.splice(0)) {
        if (!call.deps.every((name) => services[name] !== undefined)) {
          pending.push(call)
          continue
        }
        call.fn()
        called += 1
      }
      deferredInjects.push(...pending)
      return called
    },
    // Rejouer les injections après une reconstruction de service ou un rechargement du module.
    replayInjects: () => {
      let called = 0
      for (const call of injectCalls) {
        if (!call.deps.every((name) => services[name] !== undefined)) continue
        call.fn()
        called += 1
      }
      return called
    },
    // Observer uniquement les inscriptions encore actives pour vérifier le remplacement d’un onglet. L’historique
    // complet inclut les entrées déjà libérées.
    liveRegistrations: () => registrations.filter((registration) => live.has(registration)),
    // Déclencher les effets du dernier rendu et restituer leurs fonctions de nettoyage dans l’ordre
    // d’enregistrement.
    runEffects: () => {
      const cleanups = []
      for (const effect of effects) {
        const cleanup = effect.fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      }
      return cleanups
    },
    // #148 : setTimeout est enregistré mais jamais exécuté (voir plus haut) — les cas qui
    // déclenchent un effet différé (transfert de focus après rendu) appellent ceci.
    flushTimers: () => {
      const due = timers.splice(0)
      for (const timer of due) { try { timer.fn() } catch { /* le cas examine focusLog */ } }
      return due.length
    },
    // #148 : ids réellement reçus par focus(), dans l'ordre — uniquement si options.dom.
    focusLog: () => [...focusLog],
    // Déclenche un événement de niveau window (comme « storage ») et renvoie le nombre d’écouteurs réellement appelés — 0 signifie que le code n’a enregistré aucun écouteur.
    dispatchWindowEvent: (type, event) => {
      const set = windowListeners.get(type)
      if (!set) return 0
      let called = 0
      for (const fn of [...set]) { fn(event); called += 1 }
      return called
    },
    windowListenerCount: (type) => (windowListeners.get(type) || new Set()).size,
    render,
    setViewport,
    context: ctx,
    // Issue #152 : le document du banc, pour poser un activeElement factice.
    document: sandbox.document,
// Audit T38 : le setter était autrefois une fonction vide — couverture nulle de « clic → changement d’état ».
// Désormais le setter journalise les appels ici : le cas de test peut affirmer « ce bouton a bien changé l’état ».
    stateCalls: () => hooks.stateCalls,
    resetStateCalls: () => { hooks.stateCalls.length = 0 },
  }
}

// Développer les composants fonctionnels et collecter les nœuds, textes compris. Vérifier ensuite les positions
// useState. Un décalage peut produire un rendu d’apparence cohérente dont les contrôles utilisent de mauvaises
// valeurs.
export function walk(node, out = [], check = { top: true }) {
  if (check.top) {
    const result = walkInner(node, out)
    // Le parcours complet donne le nombre final d’états à comparer aux valeurs du test.
    if (node && typeof node === 'object' && typeof node.__panelVerify === 'function') node.__panelVerify()
    return result
  }
  return walkInner(node, out)
}

function walkInner(node, out) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ type: '#text', text: String(node) })
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') return walkInner(node.type(node.props || {}), out)
  out.push(node)
  for (const child of node.props?.children || []) walkInner(child, out)
  return out
}


// Valeurs initiales de la file useState du panneau SuperAgent.
export const deskForm = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, activeHours: '', isolated: false, workdir: '', createSessionId: 's1' }
export const deskQueue = (snapshot, editing = null, draft = {}, tab = 'overview', search = '', glossary = false, update = null, tabName = 'SuperAgent') =>
  // Respecter strictement l’ordre des appels useState. Ajouter les nouveaux champs à la fin de la file, après les
  // états de mise à jour, les filtres, le compte gh, la trace, le reçu d’installation, le titre d’onglet et le
  // jeton GitLab (#29).
  [snapshot, tab, null, deskForm, '', '', false, null, editing, draft, search, glossary, update, false, 'source', null, null, false, null, '', '', null, null, tabName, '']

export const watcher = (repo, extra = {}) => ({
  repo,
  sessionId: 'session-' + repo,
  intervalSec: 30,
  enabled: true,
  cursor: null,
  // Utiliser une date relative à l’horloge courante. Une date fixe produisait une ancienneté différente à chaque
  // heure et rendait les instantanés instables.
  lastPoll: new Date(Date.now() - 68 * 3600 * 1000).toISOString(),
  lastWake: null,
  lastError: null,
  title: 'Session ' + repo,
  goal: null,
  ...extra,
})


// Les réponses réelles de /state peuvent inclure des valeurs absentes, un objectif structuré ou des champs
// ajoutés lors d’une migration. Ces cas complètent les exemples minimaux et préviennent les erreurs de rendu sur
// une installation existante.
export const dirtyWatcher = (repo, extra = {}) => ({
  repo,
  sessionId: 'session-' + repo,
  // Les anciennes veilles peuvent laisser ces champs sans valeur après migration.
  intervalSec: undefined,
  enabled: true,
  cursor: null,
  lastPoll: null,
  lastWake: null,
  lastError: null,
  title: null,
  // La projection goalView expose un objet pour l’objectif.
  goal: { objective: 'Terminer le parcours de connexion', phase: 'active', revision: 3, updatedAt: '2026-11-05T00:00:00.000Z' },
  note: '',
  repoAccess: { private: true, archived: true, canPush: false, hasIssues: false, isFork: true },
  filters: { labels: null, onlyAssigned: null },
  priority: null,
  wakeTimes: null,
  dailyWakes: null,
  history: null,
  silentWakes: null,
  batchLimit: null,
  maxWakesPerHour: null,
  deferReason: 'quota',
  lastDeferred: null,
  ...extra,
})

// Reproduire la racine de /state, y compris les trois états de gh, les indicateurs de présence des identifiants
// et les valeurs par défaut.
export const dirtyState = (watchers = []) => ({
  loading: false,
  error: null,
  body: {
    sessionGoal: null,
    sessionTitle: null,
    credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
    sessionUsage: { used: 0, cap: 12, capped: 0 },
    // Cas d’une session sans veille ou avec Gitee uniquement.
    gh: { ok: null, skipped: 'Aucune veille GitHub' },
    defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
    watchers,
  },
})
