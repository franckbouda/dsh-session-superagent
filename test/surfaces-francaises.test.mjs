import assert from 'node:assert/strict'
import test from 'node:test'
import { deskQueue, dirtyState, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { decodeText } from '../scripts/controle-francais.mjs'

const primitives = { Tooltip: 'dsh-tooltip', Modal: 'dsh-modal', Toast: 'dsh-toast', IconWarningOutlineMedium: 'dsh-warning' }

function panneau(options) {
  const ui = loadClient(options)
  const desk = ui.registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  return {
    rendre: queue => walk(ui.render(desk, queue)),
    appliquer(queue) {
      for (const { index, next } of ui.stateCalls()) queue[index] = next
      ui.resetStateCalls()
    },
  }
}

function notification(nodes, native) {
  const element = nodes.find(n => native ? n.type === 'dsh-toast' : n.props?.className?.split(' ').includes('dt-toast'))
  assert.ok(element, 'Notification attendue sur le chemin ' + (native ? 'DSH' : 'local'))
  return native ? element.props.text : element.props.children.join('')
}

for (const native of [false, true]) {
  const chemin = native ? 'DSH' : 'local'
  for (const mode of ['autorisée', 'refusée', 'indisponible']) {
    test('Copie ' + mode + ' · message du panneau ' + chemin, async () => {
      const textes = []
      const clipboard = mode === 'indisponible' ? undefined : {
        async writeText(text) {
          textes.push(text)
          if (mode === 'refusée') throw new Error('Write permission denied')
        },
      }
      const ui = panneau({ hostReact: native, navigator: { clipboard }, primitives: native ? primitives : undefined })
      const update = { current: '1.0.0', latest: '1.0.1', hasUpdate: true, command: 'dsh plugin add demo' }
      const queue = deskQueue(dirtyState(), null, {}, 'settings', '', false, update)
      queue[14] = 'update'
      const bouton = ui.rendre(queue).find(n => n.type === 'button' && n.props.children.join('') === 'Copier la commande')
      assert.ok(bouton)
      await bouton.props.onClick()
      ui.appliquer(queue)
      assert.deepEqual(textes, mode === 'indisponible' ? [] : [update.command])
      assert.equal(notification(ui.rendre(queue), native), mode === 'autorisée'
        ? 'Commande de mise à jour copiée'
        : mode === 'indisponible'
          ? 'Presse-papiers indisponible dans cette fenêtre. Réessayez depuis une autre fenêtre DSH.'
          : 'Copie impossible. Vérifiez l’accès au presse-papiers et réessayez.')
    })
  }
}

// Les diagnostics proviennent du vrai outil. Une cible sans veille évite la
// découverte des dépôts. Les échanges du panneau sont tous interceptés.
process.env.DSH_SUPERAGENT_STATE = tempDir('surfaces-fr-')
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('surfaces-francaises.test.mjs')
const { apply, __test } = await import('../lib/index.js')

const situations = [
  {
    nom: 'chargement', loading: true, error: null, serveur: { routes: 4, failed: [] },
    affichage: /Chargement…/, diagnostic: /Routes du panneau chargées : 4\. Aucun échec/, statut: 'ok',
    avis: /Diagnostic copié/,
  },
  {
    nom: 'erreur', loading: false, error: 'HTTP 503', serveur: { error: 'HTTP 503' },
    affichage: /DSH n’a pas pu actualiser le panneau/, diagnostic: /Chargement des routes du panneau : HTTP 503/, statut: 'fail',
    avis: /Impossible de produire le diagnostic.*HTTP 503/,
  },
  {
    nom: 'hors ligne', loading: false, error: 'Failed to fetch', serveur: null,
    affichage: /Connexion à DSH impossible/, diagnostic: /Aucun chargement des routes enregistré/, statut: 'warn',
    avis: /Impossible de produire le diagnostic.*Connexion à DSH impossible/,
  },
]

async function diagnostic(locale, serveur) {
  const outils = new Map()
  apply({
    tools: { register: outil => outils.set(outil.name, outil) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => null },
    get: () => null, on() {}, effect: fn => fn(), inject() {},
  }, { locale })
  __test.writeState({ watchers: {}, server: serveur })
  const outil = outils.get('watch_doctor')
  const repo = 'atelier/exemple'
  return {
    texte: await outil.execute({ repo }),
    json: JSON.parse(await outil.execute({ repo, format: 'json' })),
  }
}

async function capturer(locale, situation) {
  const { loading, error, serveur } = situation
  const sortie = await diagnostic(locale, serveur)
  const copies = []
  const lectures = []
  const ui = panneau({
    hostReact: true,
    primitives,
    navigator: { language: locale, clipboard: { writeText: async texte => copies.push(texte) } },
    fetch: async (url, init) => {
      if (String(url).includes('/diagnose')) lectures.push(init?.method || 'GET')
      if (error === 'Failed to fetch') throw new TypeError(error)
      return { ok: !error, status: error ? 503 : 200, text: async () => error ? '{}' : JSON.stringify({ text: sortie.texte }) }
    },
  })
  // Vérifier le tout premier écran sans données. Pendant une relecture, la
  // dernière vue valide garde également ses aides et le bouton de diagnostic.
  const instantane = dirtyState([watcher('atelier/exemple')])
  Object.assign(instantane, { loading, error })
  instantane.body.locale = locale
  const accueil = ui.rendre(deskQueue({ loading, error, body: null }))
  const journal = ui.rendre(deskQueue(instantane, null, {}, 'judge'))
  const reglages = deskQueue(instantane, null, {}, 'settings')
  reglages[14] = 'update'
  const bouton = ui.rendre(reglages).find(n => n.type === 'button' && n.props.children.join('') === 'Copier le diagnostic')
  assert.ok(bouton)
  await bouton.props.onClick()
  ui.appliquer(reglages)
  assert.deepEqual(lectures, error === 'Failed to fetch' ? ['GET', 'GET'] : ['GET'])
  assert.deepEqual(copies, error ? [] : [sortie.texte])
  const nodes = [...accueil, ...journal, ...ui.rendre(reglages)]
  return { nodes, ...sortie }
}

// Inspecter le rendu et les réponses, y compris les attributs que l’instantané
// des seuls nœuds de texte ne voit pas. Ne jamais journaliser la valeur fautive.
function verifier({ nodes, texte, json }) {
  function lire(surface, value) {
    if (typeof value !== 'string') return
    if (/[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]/u.test(decodeText(value))) {
      throw new Error('Texte à traduire · ' + surface)
    }
  }
  for (const { type, text, props } of nodes) {
    if (type === '#text') lire('DOM', text)
    for (const prop of ['aria-label', 'aria-description', 'aria-valuetext', 'alt', 'placeholder']) lire('accessibilité', props?.[prop])
    lire('infobulle', props?.title)
    if (type === primitives.Tooltip) lire('infobulle', props.label)
    if (type === primitives.Toast) lire('notification', props.text)
  }
  lire('diagnostic', texte)
  function parcourir(value) {
    if (value && typeof value === 'object') Object.values(value).forEach(parcourir)
    else lire('JSON', value)
  }
  parcourir(json)
}

for (const locale of ['fr', 'fr-FR', 'fr-CA']) {
  for (const situation of situations) {
    test(locale + ' · six surfaces françaises et injections isolées · ' + situation.nom, async () => {
      const sortie = await capturer(locale, situation)
      verifier(sortie)
      const { nodes, json } = sortie
      const message = nodes.find(n => n.type === '#text' && situation.affichage.test(n.text))
      const onglets = nodes.find(n => n.props?.role === 'tablist')
      const aide = nodes.find(n => n.type === 'dsh-tooltip')
      const avis = nodes.find(n => n.type === 'dsh-toast')
      const controle = json.checks.find(c => situation.diagnostic.test(c.text))
      assert.ok(message, 'État du panneau attendu')
      assert.ok(onglets && aide && avis && controle, 'Rubriques, aide, notification et contrôle de diagnostic attendus')
      assert.equal(onglets.props['aria-label'], 'Rubriques de SuperAgent')
      assert.match(aide.props.label, /Chaque vérification indique sa décision/)
      assert.match(avis.props.text, situation.avis)
      assert.doesNotMatch(avis.props.text, /Failed to fetch/)
      assert.match(sortie.texte, situation.diagnostic)
      assert.equal(json.schemaVersion, 1)
      assert.equal(controle.status, situation.statut)
      assert.ok(sortie.texte.includes(controle.text))

      // Modifier les vraies sorties après le masquage des textes externes.
      // Une mutation sur une autre surface ne doit jamais satisfaire ce test.
      for (const [surface, cible, cle] of [
        ['DOM', message, 'text'],
        ['accessibilité', onglets.props, 'aria-label'],
        ['infobulle', aide.props, 'label'],
        ['notification', avis.props, 'text'],
        ['diagnostic', sortie, 'texte'],
        ['JSON', controle, 'text'],
      ]) {
        const original = cible[cle]
        for (const marqueur of [String.fromCodePoint(0x20000), '&#' + 0x4e01 + ';']) {
          try {
            cible[cle] = original + marqueur
            assert.throws(() => verifier(sortie), { message: 'Texte à traduire · ' + surface })
          } finally {
            cible[cle] = original
          }
        }
      }
      verifier(sortie)
    })
  }
}
