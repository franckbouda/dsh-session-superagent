/**
 * Test de fumée du rendu client : sans navigateur, exécute le vrai client.js avec un faux React.
 *
 * Couvre trois pièges rencontrés avant la 0.3.1 :
 *   1. les composants sont vraiment enregistrés dans les slots (pas « le code est là, l’enregistrement n’a pas tourné ») ;
 *   2. sans suivi, aucune place n’est réservée (pas d’icône morte dans la rangée du dock) ;
 *   3. nombre de satellites = nombre de suivis (plafond 6), l’état d’erreur va dans le panneau de détails.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createGate, loadGateConfig, readGateScope, validateConfig, writeGateConfig } from '@mycf711/dsh-gate'
import { GATE_MODEL_SCENARIO_IDS, GATE_MODEL_SCENARIOS, GATE_MODEL_REGISTRAR } from '../scripts/gate-model-scenarios.mjs'
import { deskForm, deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'
import { gateDeferred, gatePayload, gateResponse, gateUrlRepo, loadGatePanel } from './fixtures/gate-panel.mjs'
import { tempDir } from './fixtures/tmpdir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('client.js enregistre les entrées globales/de session et le dock du compositeur, sans réenregistrer l’ancienne colonne centrale', () => {
  const { id, registrations } = loadClient()
  // Issue #20 : l'id du module navigateur suit le nom du paquet publié (manifeste hôte).
  assert.equal(id, 'dabou-dsh-superagent')
  const names = registrations.map((r) => r.opts.name + '#' + (r.opts.id || r.opts.key))
  assert.ok(names.includes('main#session-superagent'), names.join(','))
  assert.ok(names.includes('sidebar.panellist#session-superagent'), names.join(','))
  assert.ok(names.includes('sidebar.right.pane.tab#dsh-session-superagent/session'), names.join(','))
  assert.ok(names.includes('sidebar.right.pane.tab.title#dsh-session-superagent/session'), names.join(','))
  assert.ok(names.includes('conversation.session.header.utilities#session-superagent-current'), names.join(','))
  assert.ok(names.includes('conversation.composer.dock#session-superagent-orbit'), names.join(','))
  assert.equal(registrations.some((r) => r.opts.name === 'conversation.view'), false, 'L’ancien enregistrement de colonne centrale doit être supprimé')
  assert.ok(!names.some((n) => n.includes('header.actions')), 'L’ancien badge d’en-tête reste retiré')
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  assert.ok(orbit.opts.order < 0, 'order doit être négatif pour se classer à gauche de activity(0)/usage(1)')
})

test('Zéro suivi réserve quand même sa place : anneau vide gris, pas de satellite, pas de rotation', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const tree = render(orbit, [[]])
  assert.ok(tree, 'Avec 0 suivi, la rangée ne doit pas disparaître entièrement, sinon on croirait la fonction cassée')
  const nodes = walk(tree)
  const circles = nodes.filter((n) => n.type === 'circle')
  assert.equal(circles.length, 1, 'Un seul anneau, pas de satellite')
  assert.equal(circles[0].props.stroke, 'currentColor', 'L’état vide utilise la couleur héritée (gris)')
  assert.equal(circles[0].props.opacity, 0.38, 'État vide atténué')
  assert.equal(nodes.filter((n) => n.type === 'animateTransform' || n.type === 'animate').length, 0, 'L’état vide ne doit pas avoir d’animation')
  assert.match(String(tree.props.title), /Aucun suivi/)
})

test('En état vide, le panneau ouvert affiche le texte d’accompagnement', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const nodes = walk(render(orbit, [[], null, true, { x: 720, y: 860 }]))
  const panel = nodes.find((n) => n.props && n.props.role === 'dialog')
  assert.ok(panel, 'En état vide, le panneau doit aussi pouvoir s’ouvrir')
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('0 en cours'), 'L’indicateur en état vide doit indiquer « 0 en cours » : ' + text.slice(0, 120))
  assert.ok(text.includes('SuperAgent') && text.includes('organisation/projet'), 'L’état vide doit indiquer où ajouter : ' + text.slice(0, 120))
  assert.ok(!text.includes('Suspendre'), 'Sans suivi, la notice pause/suppression ne doit pas apparaître')
  assert.equal(panel.props.style.width, 252, 'Le panneau d’état vide doit être plus étroit que le panneau ordinaire')
})

test('Le nombre de satellites suit celui des suivis, au-delà de 6 il est tronqué', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const circlesOf = (list) => walk(render(orbit, [list])).filter((n) => n.type === 'circle').length
  assert.equal(circlesOf([watcher('a/b')]), 2, 'Anneau + 1 satellite')
  assert.equal(circlesOf(['a/b', 'c/d', 'e/f'].map((r) => watcher(r))), 4, 'Anneau + 3 satellites')
  assert.equal(circlesOf(['a/b', 'c/d', 'e/f', 'g/h', 'i/j', 'k/l', 'm/n'].map((r) => watcher(r))), 7, '6 au maximum')
})

test('Seul le suivi actif tourne : grâce au SMIL intégré au SVG, pas à une feuille de style externe', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const animsOf = (list) => {
    const group = walk(render(orbit, [list])).find((n) => n.type === 'g')
    return (group.props.children || []).filter((c) => c && c.type === 'animateTransform')
  }
  assert.equal(animsOf([watcher('a/b', { enabled: false })]).length, 0, 'En pause, ne doit pas tourner')
  assert.equal(animsOf([watcher('a/b', { lastError: 'boom' })]).length, 0, 'En anomalie, ne doit pas tourner')
  const active = animsOf([watcher('a/b')])
  assert.equal(active.length, 1, 'Un suivi actif doit avoir une animation de rotation')
  assert.equal(active[0].props.type, 'rotate')
  assert.equal(active[0].props.from, '0 8 8', 'Le centre de rotation doit être le centre de l’anneau')
  assert.equal(active[0].props.repeatCount, 'indefinite')
  // Toujours rendu sans suivi, seulement l’anneau gris sans satellite (voir le cas d’état vide)
})

test('Le satellite en anomalie respire, le satellite normal non, l’anneau lui respire', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const opacityDurs = (list) => walk(render(orbit, [list]))
    .filter((n) => n.type === 'animate' && n.props.attributeName === 'opacity')
    .map((n) => n.props.dur)
  // Anomalie : seul le point rouge respire (1,6 s), l’anneau ne respire pas (pas d’active)
  assert.deepEqual(opacityDurs([watcher('a/b', { lastError: 'boom' })]), ['1.6s'])
  // Suivi normal : seul l’anneau respire (2,6 s), le point ne respire pas
  assert.deepEqual(opacityDurs([watcher('a/b')]), ['2.6s'])
  // Pause : tout est immobile
  assert.deepEqual(opacityDurs([watcher('a/b', { enabled: false })]), [])
})

test('Le panneau déplié au clic liste repo / session / intervalle / interrogation / état, entrée par entrée', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [
    watcher('a/b', { sessionId: 'session-1e82afca-8be2-42f9-8186-2bd274e30342', goal: { objective: 'Synchroniser l’objectif', phase: null, revision: 3 } }),
    watcher('c/d', { sessionId: 'session-7f7155cf-20f0-4d9a', lastError: 'HttpError: 401 bad credentials' }),
  ]
  const nodes = walk(render(orbit, [list, null, true, { x: 720, y: 860 }]))
  const panel = nodes.find((n) => n.props && n.props.role === 'dialog')
  assert.ok(panel, 'Le panneau n’est pas rendu')
  assert.equal(panel.props.style.position, 'fixed')
  assert.equal(panel.props.style.width, 368, 'Largeur de la couche : 344 tronquerait des noms de repo comme MYCF711/dsh-go')
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  const needles = [
    'SuperAgent', '1 / 2 en cours', 'a/b', 'c/d', 'Suivi actif', 'En erreur', 'Intervalle : 30s', '401 bad credentials',
    // Le nom de session affiche d’abord le titre (celui que l’on reconnaît), tout en gardant le suffixe de 8 caractères pour dédupliquer
    '1e82afca', '7f7155cf',
  ]
  for (const needle of needles) assert.ok(text.includes(needle), 'Le panneau n’a pas « ' + needle + ' » : ' + text.slice(0, 240))
  // Les détails (goal / filtre / attente / historique) vont dans le title, lisibles au survol de la souris, sans encombrer la rangée
  const titles = nodes.filter((n) => n.props && n.props.className === 'sa-dock-row').map((n) => String(n.props.title || ''))
  assert.ok(titles.some((t) => t.includes('goal · Synchroniser l’objectif')), 'Le goal doit être dans les détails au survol : ' + titles.join(' | '))
  assert.ok(!text.includes('[object Object]'), 'Le goal a été concaténé dans le texte comme un objet')
})

test('Chaque rangée du panneau de la barre d’état a pause/suppression, on peut arrêter un suivi directement', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b'), watcher('c/d', { enabled: false })]
  const nodes = walk(render(orbit, [list, null, true, { x: 720, y: 860 }]))
  const labels = nodes
    .filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.includes('Suspendre'), 'La rangée en cours doit avoir le « Suspendre » : ' + labels.join('|'))
  assert.ok(labels.includes('Reprendre'), 'La rangée déjà en pause doit avoir le « Reprendre » : ' + labels.join('|'))
  assert.ok(labels.includes('Supprimer'), 'Chaque rangée doit pouvoir supprimer : ' + labels.join('|'))
})

test('Panneau des suivis : la vue d’ensemble a les statistiques et les actions par rangée (après la migration vers la GUI officielle)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [
        watcher('a/b', { id: 'a/b#s1', enabled: true }),
        watcher('c/d', { id: 'c/d#s2', enabled: false }),
      ],
    },
  }
  const form = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, activeHours: '', isolated: false, workdir: '' }
  // Issue #152 : «Tout suspendre» vit désormais dans l'en-tête de la liste des suivis,
  // côté global uniquement — ce test vérifie la vue globale, pas le volet de session.
  const nodes = walk(render(desk, deskQueue(snapshot), { scope: 'global' }))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  for (const needle of ['SuperAgent', 'Vue d’ensemble', 'Déclencheurs', 'Réglages', 'suivis SuperAgent', 'en cours', 'Suspendu', 'Tout suspendre']) {
    assert.ok(text.includes(needle), 'Le panneau n’a pas « ' + needle + ' » : ' + text.slice(0, 200))
  }
  const labels = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  for (const want of ['Vérifier maintenant', 'Suspendre', 'Supprimer']) {
    assert.ok(labels.includes(want), 'Bouton « ' + want + ' » manquant : ' + labels.join('|'))
  }
})

test('Panneau des suivis : l’attente en cours et l’état d’isolation apparaissent sous forme d’étiquettes', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', enabled: true, consecutiveFailures: 2,
        nextAt: new Date(Date.now() + 45000).toISOString(),
        isolated: true, workdir: 'E:/temp/iso', lastWorktree: 'E:/temp/iso/.dsh-zhuli/a-b-1',
      })],
    },
  }
  const form = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, activeHours: '', isolated: false, workdir: '' }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(/Délai restant · \d+\s*s/.test(text), 'L’attente doit s’afficher : ' + text.slice(0, 240))
  assert.ok(text.includes('Exécution isolée · '), 'L’isolation doit s’afficher : ' + text.slice(0, 240))
})

test('Le panneau affiche le filtre et l’attente en cas d’échec', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', {
    filters: { labels: ['ai-fix'], ignoreLabels: ['wontfix'], onlyAssigned: false },
    nextAt: new Date(Date.now() + 45000).toISOString(),
    consecutiveFailures: 1,
  })]
  const nodes = walk(render(orbit, [list, null, true, { x: 720, y: 860 }]))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  const titles = nodes.filter((n) => n.props && n.props.className === 'sa-dock-row').map((n) => String(n.props.title || '')).join(' | ')
  assert.ok(titles.includes('Étiquettes : ai-fix'), 'Les détails au survol doivent contenir la liste blanche d’étiquettes : ' + titles.slice(0, 200))
  assert.ok(titles.includes('Étiquettes exclues : wontfix'), 'Les détails au survol doivent contenir les étiquettes exclues')
  assert.ok(/Délai restant · \d+\s*s/.test(titles), 'Les détails au survol doivent contenir les secondes d’attente restantes : ' + titles.slice(0, 200))
})

test('Le panneau affiche l’état d’exécution isolée et la plage active', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', {
    isolated: true,
    lastWorktree: 'E:/temp/iso/.dsh-zhuli/a-b-123',
    workdir: 'E:/temp/iso',
    activeHours: '09:00-23:00',
  })]
  const nodes = walk(render(orbit, [list, null, true, { x: 720, y: 860 }]))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Plage horaire : 09:00-23:00'), 'La plage active doit rester dans la sous-rangée en ligne : ' + text.slice(0, 200))
  const titles = nodes.filter((n) => n.props && n.props.className === 'sa-dock-row').map((n) => String(n.props.title || '')).join(' | ')
  assert.ok(titles.includes('Exécution isolée'), 'Les détails au survol doivent contenir l’état d’isolation : ' + titles.slice(0, 200))
  assert.ok(titles.includes('dsh-zhuli/a-b-123'), 'Les détails au survol doivent contenir le dernier segment du worktree')
})

// Issue #152 : « Tout suspendre » / « Tout reprendre » n'appartiennent plus à la barre
// d'outils globale — elle reste visible sur les onglets sans liste de suivis. Les deux
// actions vivent dans l'en-tête de la liste des suivis, seulement quand cette liste
// contient des cibles, et n'envoient que les identifiants visibles et éligibles.
// L'ancien test «Le panneau propose des actions collectives» encode l'emplacement toolbar + les deux
// boutons avec un seul suivi actif : il est remplacé par la série ci-dessous.
function bulkButtons(nodes) {
  return nodes.filter((n) => n.type === 'button')
    .filter((b) => {
      const label = (b.props.children || []).filter((c) => typeof c === 'string').join('')
      return label === 'Tout suspendre' || label === 'Tout reprendre'
        || /^(Suspendre|Reprendre) \d+ suivis?$/.test(label)
    })
}

function bulkSnapshot(watchers) {
  return {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers,
    },
  }
}

test('#152 : les actions groupées vivent dans l\'en-tête de la liste des suivis', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([
    watcher('a/b', { id: 'a/b#s1', enabled: true }),
    watcher('c/d', { id: 'c/d#s2', enabled: false }),
  ])
  const nodes = walk(render(desk, deskQueue(snapshot), { scope: 'global' }))
  assert.equal(bulkButtons(nodes).length, 2, 'états mélangés : les deux actions sont présentées')
  const toolbar = nodes.find((n) => n.props && String(n.props.className || '').includes('dt-toolbar'))
  assert.ok(toolbar, 'la barre d\'outils existe toujours (recherche + actualiser)')
  assert.equal(bulkButtons([toolbar]).length, 0, 'la barre d\'outils ne porte plus les actions groupées')
  const title = nodes.find((n) => n.type === 'h2' && n.props && n.props.id === 'sa-followup-list')
  assert.ok(title, 'la liste des suivis a un titre identifié (restitution du focus)')
  assert.equal(bulkButtons(walk(title)).length, 2, 'les deux actions sont dans l\'en-tête de la liste')
})

test('#152 : les onglets sans liste des suivis n\'affichent aucune action groupée', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([watcher('a/b', { id: 'a/b#s1', enabled: true })])
  for (const tab of ['judge', 'trigger', 'settings']) {
    const nodes = walk(render(desk, deskQueue(snapshot, null, {}, tab), { scope: 'global' }))
    assert.equal(bulkButtons(nodes).length, 0, tab + ' : aucune action groupée quand la liste est absente')
  }
})

test('#152 : filtre vide = aucune cible = aucune action groupée', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([watcher('a/b', { id: 'a/b#s1', enabled: true })])
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', 'zzz-introuvable'), { scope: 'global' }))
  assert.equal(bulkButtons(nodes).length, 0, 'filtre sans résultat : pas d\'action groupée')
})

test('#152 : chaque action groupée n\'apparaît que si la liste contient sa cible', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const onlyActive = bulkSnapshot([watcher('a/b', { id: 'a/b#s1', enabled: true })])
  const onlyPaused = bulkSnapshot([watcher('c/d', { id: 'c/d#s2', enabled: false })])
  const labelsOf = (snapshot) => {
    const nodes = walk(render(desk, deskQueue(snapshot), { scope: 'global' }))
    return bulkButtons(nodes).map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  }
  assert.deepEqual(labelsOf(onlyActive), ['Tout suspendre'], 'tout actif : seule « Tout suspendre » a une cible')
  assert.deepEqual(labelsOf(onlyPaused), ['Tout reprendre'], 'tout suspendu : seule « Tout reprendre » a une cible')
})

test('#152 : le volet de session ne gagne pas d\'actions groupées', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([
    watcher('a/b', { id: 'a/b#s1', enabled: true }),
    watcher('c/d', { id: 'c/d#s2', enabled: false }),
  ])
  // Le volet de session est une registration distincte (SuperagentSessionPage, scope codé
  // en dur) ; la page principale (desk) est toujours globale.
  const sessionDesk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab'
    && (r.opts.id || r.opts.key) === 'dsh-session-superagent/session')
  assert.ok(sessionDesk, 'la registration du volet de session existe')
  const nodes = walk(render(sessionDesk, deskQueue(snapshot), { sessionId: 'session-a' }))
  assert.equal(bulkButtons(nodes).length, 0, 'volet de session : aucune action groupée (ni barre d\'outils, ni liste)')
})

test('#152 : l\'action groupée n\'envoie que les identifiants visibles et éligibles', async () => {
  const requests = []
  const { registrations, render } = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([
    watcher('a/b', { id: 'a/b#s1', enabled: true }),
    watcher('c/d', { id: 'c/d#s2', enabled: false }),
    watcher('e/f', { id: 'e/f#s3', enabled: true }),
  ])
  for (const [i, row] of snapshot.body.watchers.entries()) row.actionRevision = String(i).repeat(64)
  snapshot.error = 'Lecture interrompue'
  const stale = bulkButtons(walk(render(desk, deskQueue(snapshot), { scope: 'global' })))
  assert.equal(stale.length, 2)
  for (const button of stale) {
    assert.equal(button.props.disabled, true)
    assert.equal(await button.props.onClick({ currentTarget: button }), false)
  }
  assert.ok(!requests.some(r => r.options.method === 'POST'))
  snapshot.error = null
  const clickBulk = async (scopeProps, search, label) => {
    requests.length = 0
    const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', search), scopeProps))
    const button = bulkButtons(nodes).find((b) => (b.props.children || []).includes(label))
    assert.ok(button, 'il faut le bouton « ' + label + ' » pour cliquer')
    await button.props.onClick({ currentTarget: button })
    return requests.filter((r) => String(r.url).endsWith('/watch') && r.options.method === 'POST')
      .map((r) => JSON.parse(r.options.body))
  }
  // Tout visible : suspendre n'écrit que sur les actifs ; reprendre que sur les suspendus.
  const paused = await clickBulk({ scope: 'global' }, '', 'Tout suspendre')
  assert.deepEqual(paused.map((body) => body.id).sort(), ['a/b#s1', 'e/f#s3'], 'pause : uniquement les suivis actifs visibles')
  assert.ok(paused.every((body) => body.action === 'pause'))
  assert.deepEqual(paused.map(p => p.expectedActionRevision).sort(), ['0'.repeat(64), '2'.repeat(64)])
  const resumed = await clickBulk({ scope: 'global' }, '', 'Tout reprendre')
  assert.deepEqual(resumed.map((body) => body.id), ['c/d#s2'], 'reprise : uniquement le suivi suspendu visible')
  assert.ok(resumed.every((body) => body.action === 'resume'))
  // Filtre actif : e/f hors écran ne doit pas être touché même s'il est actif.
  const filtered = await clickBulk({ scope: 'global' }, 'a/', 'Suspendre 1 suivi')
  assert.deepEqual(filtered.map((body) => body.id), ['a/b#s1'], 'pause filtrée : e/f hors écran n\'est pas envoyé')
})

test('#152 : focus rendu au titre de la liste quand le bouton groupé était focalisé', async () => {
  const { registrations, render, document } = loadClient({
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = bulkSnapshot([watcher('a/b', { id: 'a/b#s1', enabled: true })])
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const suspend = bulkButtons(nodes).find((b) => (b.props.children || []).includes('Tout suspendre'))
  assert.ok(suspend, 'cible unique active : « Tout suspendre » existe')
  const title = nodes.find((n) => n.type === 'h2' && n.props && n.props.id === 'sa-followup-list')
  assert.ok(title, 'le titre de la liste est identifié')
  assert.equal(title.props.tabIndex, -1, 'le titre peut recevoir le focus programmatique')
  // Le banc n'a pas de DOM : on branche le handle du titre à la main — même principe que
  // les refs des onglets fallback dans update-ui.test.mjs.
  let focused = 0
  title.props.ref({ focus: () => { focused += 1 } })
  document.activeElement = suspend
  await suspend.props.onClick({ currentTarget: suspend })
  assert.equal(focused, 1, 'bouton focalisé : le focus revient au titre de la liste')
  // Bouton non focalisé : aucunevol de focus sur le titre.
  document.activeElement = null
  await suspend.props.onClick({ currentTarget: suspend })
  assert.equal(focused, 1, 'bouton non focalisé : le titre n\'est pas dérobé le focus')
})

test('Le panneau affiche le résultat du dernier réveil', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const at = new Date(Date.now() - 120000).toISOString()
  const list = [watcher('a/b', { history: [{ at, numbers: [12, 13], ok: true, reason: null }] })]
  const nodes = walk(render(orbit, [list, null, true, { x: 720, y: 860 }]))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  const titles = () => nodes.filter((n) => n.props && n.props.className === 'sa-dock-row').map((n) => String(n.props.title || '')).join(' | ')
  assert.ok(titles().includes('Dernier réveil : #12 #13'), titles().slice(0, 220))
  assert.ok(titles().includes('2 min plus tôt'), titles().slice(0, 220))

  const failed = render(orbit, [[watcher('a/b', { history: [{ at, numbers: [7], ok: false, reason: 'session not live' }] })], null, true, { x: 720, y: 860 }])
  const failedTitles = walk(failed).filter((n) => n.props && n.props.className === 'sa-dock-row').map((n) => String(n.props.title || '')).join(' | ')
  assert.ok(failedTitles.includes('Échec du dernier réveil : #7'), failedTitles.slice(0, 220))
  const recent = new Date(Date.now() - 15000).toISOString()
  const older = { at, numbers: [7], ok: false }
  for (const history of [[older], [{ at: recent, numbers: [12], ok: true }, older]]) {
    const observed = render(orbit, [[watcher('a/b', { lastWake: recent, history })], null, true, { x: 720, y: 860 }])
    const title = walk(observed).find(n => n.props?.className === 'sa-dock-row').props.title
    assert.doesNotMatch(title, /Échec du dernier réveil/)
    if (history.length > 1) assert.match(title, /Dernier réveil : #12/)
  }
})

test('Panneau des suivis : un échec devient un problème lisible dans « Points à vérifier »', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', enabled: true, lastError: 'gh: Not Found (HTTP 404)' })],
    },
  }
  const form = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, activeHours: '', isolated: false, workdir: '' }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Points à vérifier'), 'La zone problems doit exister : ' + text.slice(0, 200))
  assert.ok(text.includes('Échec de l’interrogation'), 'lastError doit être traduit en langage humain')
  assert.ok(text.includes('Aucun jeton configuré'), 'L’invite d’identifiant compte aussi comme un problème')
})

test('Panneau des suivis : chaque rangée a un bouton « Modifier » (après ouverture : intervalle/filtre/plage/isolation modifiables)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', enabled: true })],
    },
  }
  const form = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, activeHours: '', isolated: false, workdir: '' }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  // Aligné sur le TicketLine officiel : on déplie en cliquant sur le titre (bouton dt-open), au lieu d’un bouton « Modifier » séparé
  const opens = nodes.filter((n) => n.type === 'button' && String(n.props.className || '').includes('dt-open'))
  assert.equal(opens.length, 1, 'Chaque rangée doit avoir un titre cliquable (dt-open)')
  assert.equal(opens[0].props['aria-expanded'], false, 'Non déplié, aria-expanded=false')
  assert.ok(String(opens[0].props.children).includes('a/b'), 'Le titre est le nom du repo')
  const labels = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.includes('Vérifier maintenant') && labels.includes('Suspendre'), 'Les actions en ligne sont toujours là : ' + labels.join('|'))
  // Ouverture de l’édition : sauvegarder/abandonner apparaissent quand editing === id
  const editing = walk(render(desk, deskQueue(snapshot, snapshot.body.watchers[0].id, { intervalSec: '60', labels: '', activeHours: '', isolated: false })))
  const editingLabels = editing.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(editingLabels.includes('Enregistrer'), 'En édition, sauvegarder doit être là : ' + editingLabels.join('|'))
  assert.ok(editingLabels.includes('Abandonner'), 'En édition, abandonner doit être là')
})

test('Panneau des suivis : l’étiquette observation seule + la liste des derniers éléments filtrés', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', enabled: true, observe: true,
        filteredLog: [
          { at: '2026-11-01T12:00:00Z', number: 7, title: 'CI', reason: 'Robot' },
          { at: '2026-11-01T12:00:00Z', number: 8, title: 'Brouillon', reason: 'Brouillon PR' },
        ],
      })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Observation seule'), 'L’étiquette « Observation seule » doit exister : ' + text.slice(0, 200))
  assert.ok(text.includes('Éléments filtrés récemment'), 'La liste de filtrage doit exister')
  assert.ok(text.includes('Robot'), 'La cause de filtrage doit s’afficher')
  assert.ok(text.includes('#7'), 'Le numéro de l’élément filtré doit s’afficher')
})

test('Panneau des suivis : la recherche filtre, le glossaire s’ouvre, la page réglages a la carte des sources', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      watchers: [watcher('a/b', { id: 'a/b#s1' }), watcher('c/d', { id: 'c/d#s2' })],
    },
  }
  const filtered = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', 'a/b')))
  const filteredText = filtered.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(filteredText.includes('a/b'), 'L’élément correspondant doit rester')
  assert.ok(!filteredText.includes('c/d'), 'L’élément non correspondant doit être filtré : ' + filteredText.slice(0, 160))
  assert.ok(filteredText.includes('Résultats de recherche'), 'Pendant la recherche, le titre devient « résultats de recherche »')

  const settings = walk(render(desk, deskQueue(snapshot, null, {}, 'settings')))
  const settingsText = settings.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(settingsText.includes('Sources'), 'La page réglages doit avoir la carte des sources')
  assert.ok(settingsText.includes('gh version'), 'La version de la CLI gh doit s’afficher : ' + settingsText.slice(0, 200))

  const glossary = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', '', true)))
  const glossaryText = glossary.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(glossaryText.includes('SuperAgent · Glossaire'), 'Le glossaire doit pouvoir s’ouvrir')
  assert.ok(glossaryText.includes('Surveiller') && glossaryText.includes('Traiter'), 'Le glossaire doit avoir les deux entrées « Surveiller » et « Traiter »')
})

test('Panneau des suivis : la page « Décisions » liste le résultat et la cause de chaque cycle', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = new Date(Date.now() - 60000).toISOString()
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', {
        id: 'a/b#s1',
        history: [
          { at, numbers: [12], ok: true, reason: null },
          { at, numbers: [13], ok: false, reason: 'observe' },
          { at, numbers: [14], ok: false, reason: 'agent busy (running)' },
        ],
      })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'judge')))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Journal des décisions'), text.slice(0, 200))
  assert.ok(text.includes('Réveil effectué'), 'Un cycle réussi doit afficher « Réveil effectué »')
  assert.ok(text.includes('Observation seule (sans réveil)'), 'Les observe doivent être signalés')
  assert.ok(text.includes('#13'), 'Le numéro doit s’afficher')
})

test('Le bouton de suppression doit conserver la classe de base dt-btn (la revue a trouvé className écrasée par ...rest)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1' })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const buttons = nodes.filter((n) => n.type === 'button')
  const labels = buttons.map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  const deleteIndex = labels.indexOf('Supprimer')
  assert.ok(deleteIndex >= 0, 'Bouton de suppression introuvable : ' + labels.join('|'))
  const deleteClass = String(buttons[deleteIndex].props.className || '')
  assert.ok(deleteClass.includes('dt-btn '), 'Le bouton de suppression a perdu la classe de base dt-btn : ' + deleteClass)
  assert.ok(deleteClass.includes('dt-btn-sm'), 'Le bouton de suppression a perdu la classe de taille : ' + deleteClass)
})

test('Le panneau affiche de nouveau le titre de session et le goal de chaque rangée', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionTitle: 'Refonte de SuperAgent',
      sessionGoal: null,
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', note: 'Traiter tous les tickets du composant' })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot), { sessionId: 's1' }))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Session : Refonte de SuperAgent'), 'L’en-tête doit afficher le titre de session : ' + text.slice(0, 180))
  assert.ok(text.includes('Objectif : Traiter tous les tickets du composant'), 'Chaque rangée doit afficher l’objectif/la règle : ' + text.slice(0, 240))
})

test('Le bouton de suppression en état armé conserve la classe de base dt-btn (et prend la couleur danger)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1' })],
    },
  }
  // Le 13e slot de hook est l’armed du ConfirmBtn
  const armed = walk(render(desk, [...deskQueue(snapshot), true]))
  const buttons = armed.filter((n) => n.type === 'button')
  const labels = buttons.map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  const index = labels.indexOf('Confirmer la suppression')
  assert.ok(index >= 0, 'En état armé, le texte doit devenir « Confirmer la suppression » : ' + labels.join('|'))
  const className = String(buttons[index].props.className || '')
  assert.ok(className.includes('dt-btn '), 'L’état armé a perdu la classe de base dt-btn : ' + className)
  assert.ok(className.includes('dt-danger'), 'L’état armé doit être marqué danger : ' + className)
})

test('Quand une nouvelle version existe, le haut du panneau affiche une bannière, on clique pour voir la commande de mise à niveau', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'configured', sshKeyPath: 'none' }, watchers: [] },
  }
  const update = { current: '0.8.38', latest: '0.9.0', hasUpdate: true, command: 'dsh plugin add dsh-session-superagent@0.9.0' }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', '', false, update)))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Nouvelle version : 0.9.0'), 'La bannière doit nommer la nouvelle version : ' + text.slice(0, 200))
  assert.ok(text.includes('Voir la mise à jour'), 'L’entrée doit exister')

  // Sans nouvelle version, la bannière ne doit pas apparaître
  const quiet = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', '', false, { current: '0.8.38', latest: '0.8.38', hasUpdate: false })))
  const quietText = quiet.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!quietText.includes('Nouvelle version :'), 'Sans nouvelle version, ne pas déranger')
})

test('Un veilleur hors plage active ne signale plus à tort « en cours » (affiche « hors plage active » à la place)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  // Créer une plage forcément hors fenêtre : décaler d’une heure le « moment présent » comme départ, sur une heure d’amplitude
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const from = (now.getHours() + 2) % 24
  const to = (from + 1) % 24
  const window = pad(from) + ':00-' + pad(to) + ':00'
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/window', { activeHours: window })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('hors plage active'), 'Hors fenêtre, « hors plage active » doit s’afficher ; obtenu : ' + text.slice(0, 200))
  assert.ok(text.includes('Horaires : ' + window), 'La plage elle-même doit quand même être affichée')
})

test('La page réglages utilise la navigation officielle du volet gauche (dt-settings + dt-settings-nav)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'none', sshKeyPath: 'none' }, watchers: [] },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'settings')))
  const grid = nodes.filter((n) => String(n.props && n.props.className || '').includes('dt-settings'))
  assert.ok(grid.length >= 1, 'La page réglages doit utiliser la grille dt-settings')
  const links = nodes.filter((n) => String(n.props && n.props.className || '').includes('dt-settings-link'))
  assert.equal(links.length, 7, 'Le volet gauche doit avoir 7 sections (sources/identifiants/gate/versions et mise à jour/diagnostic/goal/glossaire)')
  const current = links.filter((n) => n.props['aria-current'] === 'page')
  assert.equal(current.length, 1, 'La section courante doit avoir aria-current=page')
})

test('L’état vide n’est pas un écran blanc : guide en trois étapes + une action pour démarrer directement', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'none', sshKeyPath: 'none' }, watchers: [] },
  }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('trois étapes'), 'L’état vide doit donner un chemin de démarrage : ' + text.slice(0, 160))
  // Depuis la 0.9.152, plus de caractère « ① » : la puce de liste doublait le numéro d’étape ; remplacé par un numéro d’étape circulaire + titre + explication
  const steps = nodes.filter((n) => n.props && n.props.className === 'dt-step')
  assert.equal(steps.length, 3, 'Les trois étapes doivent être là, obtenu ' + steps.length)
  const nums = nodes.filter((n) => n.props && n.props.className === 'dt-step-num').map((n) => String((n.props.children || []).join('')))
  assert.deepEqual(nums, ['1', '2', '3'], 'Les numéros d’étape doivent être consécutifs : ' + nums.join(','))
  const labels = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.some((l) => l.includes('Ajouter mon premier suivi')), 'Un bouton pour démarrer directement doit exister : ' + labels.join('|'))
})

test('Page Décisions : cliquer une étiquette de cause de saut ne montre que cette catégorie (comble le « pas encore fait » de la base de connaissances)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', {
        id: 'a/b#s1',
        filterCounts: { 'Étiquette non incluse: ai-fix': 7, 'Robot': 0 },
        filteredLog: [{ at: '2026-11-02T08:00:00.000Z', number: 42, title: 'Ticket filtré', reason: 'Étiquette non incluse: ai-fix' }],
      })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'judge')))
  const pills = nodes.filter((n) => String(n.props && n.props.className || '').includes('dt-pill'))
  assert.ok(pills.length >= 1, 'La cause doit être rendue en Pill cliquable')
  const labels = pills.map((p) => (p.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.some((l) => l.includes('Étiquette non incluse') && l.includes('7')), labels.join('|'))

  // Après sélection d’une cause, les entrées de cette catégorie doivent apparaître dans la liste
  const filtered = walk(render(desk, deskQueue(snapshot, null, {}, 'judge').map((v, i) => (i === 15 ? 'Étiquette non incluse: ai-fix' : v))))
  const text = filtered.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('#42'), 'Après filtrage, les entrées de la catégorie doivent être listées : ' + text.slice(0, 200))
})

test('Les badges de capacité sont cliquables : cliquer « Lecture seule » ne laisse que les suivis en lecture seule', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [
        watcher('ok/one', { id: 'ok/one#s1', repoAccess: { repo: 'ok/one', push: true, hasIssues: true } }),
        watcher('ro/two', { id: 'ro/two#s2', repoAccess: { repo: 'ro/two', push: false, hasIssues: true } }),
      ],
    },
  }
  // Sans filtre : les deux sont là
  const all = walk(render(desk, deskQueue(snapshot)))
  const allText = all.filter((n) => typeof n.text === 'string').map((n) => n.text).join('|')
  assert.ok(allText.includes('ok/one') && allText.includes('ro/two'), 'Sans filtre, les deux doivent s’afficher')

  // « Lecture seule » sélectionné : il ne reste que ro/two
  const filtered = walk(render(desk, deskQueue(snapshot).map((v, i) => (i === 16 ? 'Lecture seule' : v))))
  const filteredText = filtered.filter((n) => typeof n.text === 'string').map((n) => n.text).join('|')
  assert.ok(filteredText.includes('ro/two'), 'Le filtre lecture seule doit laisser ro/two : ' + filteredText.slice(0, 160))
  assert.ok(!filteredText.includes('ok/one'), 'Le filtre lecture seule ne doit pas laisser ok/one')
  assert.ok(filteredText.includes('Filtre : Lecture seule · suivis affichés'), 'Un invite d’état clair doit exister')
})

test('État intermédiaire : un suivi existe mais jamais réveillé — donner l’invite « en attente » au lieu du silence', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', lastPoll: '2026-11-02T08:00:00Z', lastWake: null })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot)))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Aucun réveil pour l’instant'), 'L’état « en attente » doit être expliqué : ' + text.slice(0, 200))
  assert.ok(text.includes('Vérifier maintenant'), 'Une action à essayer tout de suite doit être proposée')

  // Un suivi déjà réveillé ne doit plus voir cette phrase
  const woken = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', lastWake: '2026-11-02T08:00:00Z' })] },
  }
  const after = walk(render(desk, deskQueue(woken))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!after.includes('Aucun réveil pour l’instant'), 'Déjà réveillé, l’invite ne doit plus s’afficher')
})

test('Des suivis homonymes suspendus restent identifiables, sans promesse de réveil ni vérification forcée', async () => {
  const posts = []
  const { registrations, render } = loadClient({ fetch: async (url, opts) => { if (opts?.method === 'POST') posts.push({ url, opts }) } })
  const right = registrations.find(r => r.opts.name === 'sidebar.right.pane.tab')
  const shared = { enabled: false, title: 'Session', sessionId: 's1', lastErrorKind: 'network', lastError: 'Hors ligne' }
  const watchers = [
    watcher('equipe/demo', { ...shared, provider: 'github' }),
    watcher('equipe/demo', { ...shared, provider: 'gitlab', host: 'git.exemple.fr', kind: 'pr' }),
  ]
  const queue = deskQueue({ loading: false, body: { sessionTitle: 'Session', credentials: {}, watchers } })
  const nodes = walk(render(right, queue, { sessionId: 's1' }))
  const text = nodes.map(n => n.text || '').join(' ')
  assert.match(text, /Tous les suivis sont suspendus/)
  assert.doesNotMatch(text, /Vérification imminente|avant la prochaine vérification|peut réveiller|Aucun réveil pour l’instant/)
  const rows = nodes.filter(n => n.type === 'li' && n.props.className?.includes('dt-ticket'))
  assert.equal(rows.length, 2)
  for (const [index, row] of rows.entries()) {
    const target = index ? 'git.exemple.fr/equipe/demo · Demandes de fusion' : 'github.com/equipe/demo · Tickets'
    const subtree = walk(row)
    const visible = subtree.map(n => n.text || '').join(' ')
    assert.ok(visible.includes(index ? 'git.exemple.fr · Demandes de fusion' : 'github.com · Tickets'))
    const controls = subtree.filter(n => n.type === 'button' && n.props['aria-description']?.includes(target))
    assert.equal(controls.length, 5, 'Dépôt, relance, vérification, reprise, suppression')
    for (const button of controls) assert.ok(button.props.title.includes(target))
    const blocked = controls.filter(n => n.props.disabled)
    assert.equal(blocked.length, 2)
    for (const button of blocked) {
      assert.match(button.props['aria-description'], /Reprenez ce suivi/)
      assert.equal(await button.props.onClick(), false)
    }
  }
  assert.deepEqual(posts, [])
  const region = nodes.find(n => n.props?.id === 'sa-main-panel-overview')
  assert.equal(region.props['aria-label'], 'Vue d’ensemble')
  assert.equal(region.props['aria-labelledby'], undefined)
})

test('Quand un redémarrage est nécessaire, le haut du panneau doit avoir une bannière (la cause la plus fréquente du « la fonction n’a pas l’air de prendre effet »)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const base = {
    sessionGoal: null, sessionTitle: 'Session',
    credentials: { token: 'none', sshKeyPath: 'none' }, watchers: [],
  }
  const drifted = { loading: false, error: null, body: { ...base, installedVersion: '0.9.0', runningVersion: '0.8.4' } }
  const text = walk(render(desk, deskQueue(drifted))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Redémarrez DSH'), 'Il doit être clairement dit qu’il faut redémarrer : ' + text.slice(0, 160))
  assert.ok(text.includes('0.9.0') && text.includes('0.8.4'), 'Les deux numéros de version doivent être écrits')

  const same = { loading: false, error: null, body: { ...base, installedVersion: '0.9.0', runningVersion: '0.9.0' } }
  const quiet = walk(render(desk, deskQueue(same))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!quiet.includes('Redémarrez DSH'), 'Quand tout est aligné, la bannière ne doit pas apparaître')
})

test('Les erreurs du panneau lui-même doivent parler humain (le client ne comprend pas « Failed to fetch »)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = { loading: false, error: 'Failed to fetch', body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [] } }
  // Balayer les quatre onglets : un onglet propre ne garantit pas que les autres le soient
  const texts = ['overview', 'queue', 'trigger', 'settings'].map((tab) =>
    walk(render(desk, deskQueue(snap, null, {}, tab))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | '))
  const text = texts.join(' || ')
  assert.ok(!text.includes('Failed to fetch'), 'Ne doit pas jeter l’anglais brut au client')
  assert.ok(text.includes('Connexion à DSH impossible'), 'Ce qui s’est passé doit être expliqué : ' + text.slice(0, 200))
  assert.ok(text.includes('diagnostic'), 'L’action suivante doit être proposée')
})

test('La page Décisions doit montrer la chronologie (« pourquoi je n’ai pas été réveillé » doit être vérifiable)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('a/b', { id: 'a/b#s1', events: [
        { at: new Date().toISOString(), kind: 'cap-session', text: 'La session a été réveillée 12 fois (limite de 12), 3 éléments en attente' },
        { at: new Date().toISOString(), kind: 'wake', text: 'Deux réveils pour #1 et #2' },
      ] }),
    ] },
  }
  // La chronologie est sur la page « Décisions » : changer d’onglet puis rendre
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(nodes.some((n) => n.type === 'ol' && n.props.className === 'dt-timeline'), 'Les événements d’exécution doivent utiliser l’ol.dt-timeline officiel')
  assert.ok(nodes.filter((n) => n.type === 'li' && n.props.className === 'dt-event').length >= 2, 'Chaque événement d’exécution doit être un li.dt-event indépendant')
  assert.ok(text.includes('Événements récents'), 'La zone des événements d’exécution doit exister : ' + text.slice(0, 160))
  assert.ok(text.includes('Limite de session'), 'Le type d’événement doit s’afficher')
  assert.ok(text.includes('a été réveillée 12 fois'), 'Le contenu en langage humain doit s’afficher')
})

test('« Réveillé sans retour » doit donner l’action suivante : la règle suggérée est copiable (sans écrire les fichiers du repo à leur place)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('a/b', { id: 'a/b#s1', silentWakes: 3 }),
    ] },
  }
  // 1) Par défaut, le contenu de la couche ne rend pas (il ne doit pas prendre de place)
  const closed = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!closed.includes('Règles de traitement de SuperAgent'), 'Sans ouverture, le texte de la règle ne doit pas être rendu')
  assert.ok(closed.includes('Réveil sans réponse'), 'Cet invite doit exister (la formulation est passée de « retour » à « action », plus concrète)')

  // 2) Ouverte, la règle est visible et « n’écrit pas les fichiers à leur place » est explicite
  const opened = walk(render(desk, deskQueue(snap, null, {}, 'overview', '', 'rules:a/b'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(opened.includes('Règles de traitement de SuperAgent'), 'La règle copiable doit être fournie : ' + opened.slice(0, 200))
  assert.ok(opened.includes('watch_ack'), 'La règle doit insister sur ack')
  assert.ok(opened.includes('Copier la règle'), 'L’action de copie doit exister')
})

test('Dans le résumé « par repo », le nom du repo est cliquable (un clic ne montre que ce repo)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('a/b', { id: 'a/b#s1' }),
      watcher('c/d', { id: 'c/d#s2', sessionId: 'session-c/d' }),
    ] },
  }
  const nodes = walk(render(desk, deskQueue(snap)))
  const buttons = nodes.filter((n) => n.type === 'button' && n.props && typeof n.props.onClick === 'function' && n.props.title === 'Cliquer pour filtrer sur ce dépôt ; cliquer à nouveau pour annuler')
  assert.equal(buttons.length, 2, 'Un nom cliquable par repo')
  // Quand la recherche a déjà trouvé un repo, seuls ses détails doivent être visibles
  const filtered = walk(render(desk, deskQueue(snap, null, {}, 'overview', 'a/b')))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(filtered.includes('a/b'), 'L’élément correspondant doit rester')
  assert.ok(!filtered.includes('c/d'), 'L’élément non correspondant doit être filtré : ' + filtered.slice(0, 200))
})

test('Par dépôt · le clic et le second clic distinguent deux forges et deux instances GitLab homonymes', () => {
  const client = loadClient()
  const panel = client.registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const hosts = ['github.com', 'gitlab.com', 'git.exemple.fr']
  const watchers = hosts.map((host, i) => watcher('a/b', {
    provider: i ? 'gitlab' : 'github', host: i === 2 ? host : undefined,
    title: 'Voir également github.com/a/b',
  }))
  const queue = deskQueue({ loading: false, error: null, body: { watchers, credentials: {} } })
  const render = () => walk(client.render(panel, queue))
  const select = address => {
    const button = render().find(n => n.type === 'button' && n.props.className?.includes('dt-row-name')
      && n.props.children.join('') === address)
    client.resetStateCalls()
    button.props.onClick()
    const call = client.stateCalls().find(c => c.index === 10)
    queue[call.index] = call.next
  }
  for (const host of hosts) {
    const address = host + '/a/b'
    select(address)
    assert.equal(queue[10], address)
    assert.deepEqual(render().filter(n => n.props?.className === 'dt-watch-target')
      .map(n => n.props.children.join('')), [host + ' · Tickets'])
    select(address)
    assert.equal(queue[10], '')
  }
  queue[10] = 'a/b'
  assert.equal(render().filter(n => n.props?.className === 'dt-watch-target').length, 3)
})

test('« Ne voir que les problèmes » : un clic écarte les suivis sains, un clic revient à tout', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('ok/healthy', { id: 'ok/healthy#s1' }),
      watcher('bad/error', { id: 'bad/error#s2', sessionId: 's2', lastError: 'boom' }),
      watcher('bad/silent', { id: 'bad/silent#s3', sessionId: 's3', silentWakes: 3 }),
    ] },
  }
  const all = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(all.includes('Avec incidents uniquement (2)'), 'L’entrée doit exister avec le nombre : ' + all.slice(0, 200))

  // problemsOnly = true (le 18e slot)
  const only = walk(render(desk, deskQueue(snap, null, {}, 'overview', '', '', null, false))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const filteredQueue = deskQueue(snap)
  filteredQueue[17] = true
  const onlyBad = walk(render(desk, filteredQueue)).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(onlyBad.includes('bad/error') && onlyBad.includes('bad/silent'), 'Les problèmes doivent rester')
  assert.ok(!onlyBad.includes('ok/healthy'), 'Les sains ne doivent pas apparaître : ' + onlyBad.slice(0, 240))
  assert.ok(onlyBad.includes('Tous'), 'Un clic doit pouvoir revenir à tout')
})

test('Un repo en lecture seule doit apparaître dans « Points à vérifier » (pas seulement un petit badge en ligne)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('me/readonly', { id: 'me/readonly#s1', repoAccess: { repo: 'me/readonly', push: false, hasIssues: true } }),
      watcher('me/writable', { id: 'me/writable#s2', sessionId: 's2', repoAccess: { repo: 'me/writable', push: true, hasIssues: true } }),
    ] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('en lecture seule'), 'Une explication en langage humain doit être là : ' + text.slice(0, 240))
  assert.ok(text.includes('Utilisez un jeton avec accès en écriture'), 'L’étape suivante doit être donnée')
  assert.ok(!text.includes('Accès à me/writable en lecture seule'), 'Un repo avec droit d’écriture ne doit pas voir cette entrée')
})

test('Un suivi de dépôt en lecture seule signale les tickets désactivés uniquement pour les familles concernées', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const forFamilies = families => {
    const entry = watcher('equipe/demo', {
      kind: 'repository', provider: 'gitlab', host: 'git.exemple.fr', repoAccess: { push: false, hasIssues: false },
      repositoryRule: { preset: 'custom', families, delivery: 'observe' },
    })
    return walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } }))).map(n => n.text || '').join(' ')
  }
  const ci = forFamilies(['ci'])
  assert.doesNotMatch(ci, /n’accepte pas les tickets|Utilisez un jeton avec accès en écriture/)
  const mixed = forFamilies(['ci', 'issues'])
  assert.match(mixed, /git\.exemple\.fr\/equipe\/demo n’accepte pas les tickets/)
  assert.match(mixed, /Les autres activités restent accessibles/)
  assert.doesNotMatch(mixed, /Utilisez un jeton avec accès en écriture/)
})

test('Couverture · le filtre à vérifier réunit les sources partielles et les périodes antérieures', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const item = (name, status, coverageGaps) => watcher('equipe/' + name, {
    id: 'repo:equipe/' + name + '#s1', provider: 'gitlab', kind: 'repository',
    repositoryRule: { preset: 'custom', delivery: 'inbox', families: ['issues'] },
    repositoryStatus: { coverage: { issues: { status } }, coverageGaps },
  })
  const gap = { from: null, to: '2026-12-18T10:00:00Z', reason: 'Historique incomplet.' }
  const watchers = [item('temoin', 'active'), item('reprise', 'active', [gap]), item('limite', 'partial')]
  const view = rows => {
    const queue = deskQueue({ body: { watchers: rows, credentials: {} } })
    queue[18] = 'review'
    const nodes = walk(render(desk, queue))
    assert.ok(nodes.some(n => n.type === 'button' && n.props['aria-pressed'] === true && /à vérifier/.test(walk(n).map(c => c.text).join(' '))))
    return nodes.map(n => n.text || '').join(' ')
  }
  const text = view(watchers)
  assert.match(text, /suivis à vérifier/)
  assert.match(text, /Couverture à vérifier.*suivis affichés.*2/)
  assert.match(text, /equipe\/reprise.*Périodes à vérifier.*Début inconnu.*Historique incomplet/s)
  assert.match(text, /equipe\/limite/)
  assert.doesNotMatch(text, /equipe\/temoin/)
  assert.match(view([watchers[0]]), /suivis affichés.*0/)
})

test('Couverture · après une interruption, distinguer la reprise des limites et conserver les deux dates', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const from = '2026-12-18T10:00:00Z'
  const to = '2026-12-19T13:15:00Z'
  const renderGap = (code, status) => {
    const entry = watcher('equipe/demo', {
      provider: 'gitlab', kind: 'repository',
      repositoryRule: { preset: 'custom', delivery: 'inbox', families: ['issues', 'reviews'] },
      repositoryStatus: {
        coverage: { issues: { status: 'active' }, reviews: { status } },
        coverageGaps: [{ from, to, code, reason: 'Historique incomplet.' }],
      },
    })
    return walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } })))
  }
  const recovered = nodes => nodes.some(n => n.text === 'Périodes à vérifier · accès rétabli')
  const active = renderGap('interruption', 'active')
  assert.ok(recovered(active))
  const times = active.filter(n => n.type === 'time' && [from, to].includes(n.props.dateTime))
  assert.deepEqual(times.map(n => n.props.dateTime), [from, to])
  assert.ok(times.every(n => n.props.style.display === 'inline-block' && n.props.style.maxWidth === '100%'))
  assert.ok(!recovered(renderGap('interruption', 'partial')))
  assert.ok(!recovered(renderGap('retention', 'active')))
})

test('Vue d’ensemble · décrire la décision récente et chaque vote GitLab dans le détail', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const rows = [
    ['mr', 'unapproval', 'Retrait d’approbation'], ['mr', 'approval', 'Approbation'],
    ['approvals', 'withdrawn', 'Retrait d’approbation'], ['approvals', 'approved', 'Approbation'],
    ['mr', 'approved', 'Approbation globale'], ['mr', 'unapproved', 'Retrait de l’approbation globale'],
  ]
  const decisions = rows.map(([type, action], index) => ({
    id: 'vote-' + index, type, action, family: 'reviews', at: '2026-12-19T10:00:00Z',
    title: type === 'approvals' ? 'Approbations de la demande nº 8' : 'Documentation',
    branch: 'aide', reason: 'Observation seule.',
  }))
  const entry = watcher('equipe/demo', {
    kind: 'repository', provider: 'gitlab', repositoryRule: { preset: 'custom', families: ['reviews'], delivery: 'observe' },
    repositoryStatus: { decisions, coverage: { reviews: { status: 'active' } },
      coverageGaps: [{ reason: 'Vérifiez les approbations.', to: decisions[0].at }] },
  })
  const nodes = walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } })))
  assert.ok(nodes.some(n => n.text === 'Retrait d’approbation · Documentation · aide · Observation seule.'))
  assert.ok(nodes.some(n => n.text === 'Périodes à vérifier'))
  assert.ok(!nodes.some(n => n.text === 'Périodes à vérifier · voir le détail'))
  const list = nodes.find(n => n.type === 'ol' && n.props['aria-label'] === 'Décisions récentes')
  assert.ok(list)
  const items = walk(list).filter(n => n.type === 'li')
  assert.equal(items.length, rows.length)
  items.forEach((item, index) => {
    const parts = walk(item)
    const text = parts.map(n => n.text || '').join(' ')
    assert.equal(parts.find(n => n.type === 'time').props.dateTime, decisions[index].at)
    assert.equal(parts.find(n => n.type === 'strong').props.children.join(''), rows[index][2])
    assert.match(text, /aide.*Observation seule/s)
    if (decisions[index].type === 'approvals') assert.match(text, /Demande de fusion nº 8/)
    assert.doesNotMatch(text, /Approbations de la demande|unapproval|withdrawn/)
  })
})

test('Vue d’ensemble · les décisions distinguent CI et Git, même si les titres sont identiques', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const actions = [
    ['ci', 'failed', 'Échec'], ['ci', 'recovered', 'Retour au vert'], ['git', 'pushed', 'Envoi forcé'],
    ['ci', 'constructor', 'Changement'], ['ci', null, 'Changement'],
  ]
  const decisions = actions.map(([family, action], i) => ({
    family, action, id: 'etat-' + i, title: 'main', branch: 'main', reason: 'Dans le journal.',
    ...(family === 'git' ? { pushKind: 'forced', commits: ['abcdef01'] } : {}),
  }))
  const entry = watcher('equipe/demo', {
    kind: 'repository', provider: 'github', repositoryRule: { preset: 'custom', families: ['ci', 'git'], delivery: 'observe' },
    repositoryStatus: { decisions },
  })
  const nodes = walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } })))
  const list = nodes.find(n => n.type === 'ol' && n.props['aria-label'] === 'Décisions récentes')
  assert.ok(list)
  const items = walk(list).filter(n => n.type === 'li')
  assert.equal(items.length, actions.length)
  items.forEach((item, i) => {
    const parts = walk(item)
    const text = parts.map(n => n.text || '').join(' ')
    assert.equal(parts.find(n => n.type === 'strong').props.children.join(''), actions[i][2])
    assert.equal(text.match(/main/g)?.length, 1)
    if (i === 2) assert.match(text, /abcdef01/)
    assert.doesNotMatch(text, /constructor|undefined|invalide|NaN/)
  })
})

function coverageView({ provider = 'gitlab', families = ['issues'], types = ['label'], coverage, sources, overrides }) {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const entry = watcher('equipe/demo', {
    provider, kind: 'repository', repositoryRule: { preset: 'custom', families, types, delivery: 'inbox' },
    repositoryStatus: { sources, coverage }, ...overrides,
  })
  const body = { watchers: [entry], credentials: {} }
  const nodes = walk(render(desk, deskQueue({ body })))
  const text = items => items.map(n => n.text || '').join(' ')
  const summary = nodes.filter(n => n.type === 'summary').map(n => text(walk(n))).join(' ')
  return { summary, content: text(nodes) }
}

test('Limites · distinguer un filtre impossible de la lecture réussie des données', () => {
  const reason = 'Type de ressource non pris en charge sur GitLab · « label ».'
  const { summary, content } = coverageView({
    coverage: { issues: { status: 'unsupported', reason } },
    sources: [{ label: 'Tickets', status: 'active', reason: 'Lecture réussie.' }],
    overrides: { lastError: reason },
  })
  assert.match(summary, /Aucune ressource compatible · règle à modifier/)
  assert.doesNotMatch(summary, /Couverture partielle/)
  assert.match(content, /Aucun nouvel événement ne peut être retenu avec ce filtre/)
  assert.match(content, /Modifier.*Autres filtres.*Ressources.*label.*issue/)
  assert.match(content, /Accès aux données de la forge.*Tickets.*Lecture réussie/)
  assert.doesNotMatch(content, /Tickets · Indisponible|Échec de l’interrogation|échec de la vérification/)
  assert.match(content, /Filtre de ressources incompatible/)
  assert.match(content, /equipe\/demo · filtre à modifier/)
})

test('Limites · un filtre mixte indique ce qui reste sélectionné et où le corriger', () => {
  const { content, summary } = coverageView({ families: ['ci'], types: ['check', 'pipeline'],
    coverage: { ci: { status: 'partial', reason: 'Type de ressource non pris en charge sur GitLab · « check ».' } },
  })
  assert.match(summary, /Couverture partielle/)
  assert.match(content, /Les pipelines restent sélectionnés/)
  assert.match(content, /Modifier.*Autres filtres.*Ressources.*check/)
  assert.doesNotMatch(content, /Aucun nouvel événement/)
})

test('Limites · expliquer les deux usages des étiquettes sans exiger de relais sur une règle déjà couverte', () => {
  const sources = [{ key: 'label', label: 'Étiquettes du dépôt', status: 'relay', reason: 'Réception par relais uniquement.' }]
  const view = status => coverageView({ provider:'github', sources, coverage: { issues: { status } } })
  assert.match(view('partial').content, /liste des étiquettes.*relais.*tickets.*« issue »/i)
  assert.doesNotMatch(view('active').content, /liste des étiquettes|Aucun nouvel événement/)
})

test('Limites · ne pas masquer un incident de connexion ni présenter une règle multisélection comme entièrement bloquée', () => {
  const blocked = { status: 'unsupported', reason: 'Ressource indisponible.' }
  const mixed = coverageView({ families: ['issues', 'reviews'], types: ['label', 'mr'],
    coverage: { issues: blocked, reviews: { status: 'active' } } })
  assert.doesNotMatch(mixed.content, /Aucune ressource compatible|Aucun nouvel événement/)
  for (const [status, label] of [['forbidden', 'Accès refusé'], ['deferred', 'Quota atteint'], ['unavailable', 'Source indisponible']]) {
    const { content, summary } = coverageView({ coverage: { issues: blocked },
      sources: [{ status, reason: 'Relevé incomplet.', label:'Tickets' }] })
    assert.ok(summary.includes(label), summary)
    assert.doesNotMatch(content, /Aucune ressource compatible|Aucun nouvel événement/)
  }
})

test('Limites · une couverture absente, active ou non prise en charge sans filtre ne fabrique pas un diagnostic de règle', () => {
  for (const args of [{}, { coverage: {issues: {status:'active'}} },
    { types: [], coverage: {issues:{status:'unsupported', reason:'Forge non prise en charge.'}} },
    { types: ['pipeline','check'], families: ['ci'], provider:'github', coverage:{ci:{status:'partial'}} },
    { coverage:{issues:{status:'unsupported'}}, overrides:{lastError:'Erreur indépendante à conserver', needsReauth:true} }]) {
    const { content } = coverageView(args)
    assert.doesNotMatch(content, /Aucune ressource compatible|Aucun nouvel événement|Les pipelines restent sélectionnés/)
    if (args.overrides) {
      assert.match(content, /Erreur indépendante à conserver/)
      assert.doesNotMatch(content, /Filtre de ressources incompatible/)
    }
  }
})

test('Couverture · montrer les sources refusées avant les réussites sans modifier la règle', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const sources = [
    { label: 'Tickets', status: 'active', reason: 'Lecture réussie.' },
    { label: 'Sécurité des dépendances', status: 'forbidden', reason: 'Accès refusé. Vérifiez les droits.', httpStatus: 403 },
  ]
  const entry = watcher('equipe/demo', {
    kind: 'repository', provider: 'github', repositoryRule: { preset: 'custom', families: ['issues', 'activity'], delivery: 'observe' },
    repositoryStatus: { sources, coverage: { issues: { status: 'active' }, activity: { status: 'partial', reason: 'Lecture incomplète.' } } },
  })
  const body = { watchers: [entry], credentials: {} }
  const text = walk(render(desk, deskQueue({ body }))).map(n => n.text || '').join(' ')
  assert.match(text, /Sources du dernier sondage.*Sécurité des dépendances.*Accès refusé.*HTTP\s403.*Tickets.*Lecture réussie.*Limites de la surveillance.*Lecture incomplète/s)
  assert.equal(sources[0].label, 'Tickets')
  delete entry.repositoryStatus.sources
  const older = walk(render(desk, deskQueue({ body }))).map(n => n.text || '').join(' ')
  assert.doesNotMatch(older, /Sources du dernier sondage/)
  assert.match(older, /Tickets · Actif/)
})

test('Quota · séparer le délai minimal de la vérification estimée dans la fiche et au survol', t => {
  const { registrations, render } = loadClient({ clock: { Date } })
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const orbit = registrations.find(r => r.opts.id === 'session-superagent-orbit')
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const at = delta => new Date(now + delta).toISOString()
  const entry = watcher('equipe/demo', {
    intervalSec: 3600, lastPoll: at(-2000), nextAt: at(2500), nextPollAt: at(3540000),
    enabled: true, deferReason: 'ratelimit',
    lastDeferred: 'Quota de la forge atteint. Nouvelle tentative dans 5 s.',
  })
  const panel = () => walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } })))
    .map(n => n.text || '').join(' ')
  const tooltip = () => walk(render(orbit, [[entry], null, true, { x: 720, y: 860 }]))
    .filter(n => n.props?.className === 'sa-dock-row').map(n => n.props.title).join(' ')
  for (const display of [panel, tooltip]) {
    const text = display()
    assert.match(text, /Délai restant · 3\s*s/)
    assert.match(text, /Prochaine vérification estimée · \d/)
    assert.match(text, /Quota de la forge atteint\./)
    assert.match(text, /« Vérifier maintenant » relance la lecture sans attendre/)
    assert.doesNotMatch(text, /Délai minimal/)
    assert.doesNotMatch(text, /(?:nouvel essai|nouvelle tentative) dans/i)
  }
  entry.nextAt = at(65_000)
  assert.match(panel(), /Délai restant · 1\s*min 5\s*s/)
  assert.match(tooltip(), /Délai restant · 1\s*min 5\s*s/)
  entry.nextAt = at(-1000)
  assert.match(panel(), /Dernier report · Quota de la forge atteint/)
  assert.doesNotMatch(panel(), /relance la lecture sans attendre/)
  assert.doesNotMatch(panel(), /Délai restant/)
  assert.match(tooltip(), /Prochaine vérification estimée/)
  entry.enabled = false
  assert.doesNotMatch(panel(), /Délai restant|Prochaine vérification estimée|Dernier report/)
  assert.doesNotMatch(tooltip(), /Délai restant|Prochaine vérification estimée|Quota de la forge/)
  assert.match(entry.lastDeferred, /Nouvelle tentative dans 5 s/, 'la lecture ne modifie pas le journal')
})

test('Le compteur local expire sans nouvelle lecture et s’arrête à la fermeture', () => {
  for (const view of ['main', 'orbit']) {
    let now = Date.now()
    const active = new Map()
    const clock = {
      Date: class extends Date { static now() { return now } },
      setInterval(fn, ms) { active.set(fn, ms); return fn },
      clearInterval(fn) { active.delete(fn) },
    }
    let requests = 0
    const client = loadClient({ clock, fetch: () => { requests++; return new Promise(() => {}) } })
    const element = client.registrations.find(r => view === 'main'
      ? r.opts.name === 'main' && r.opts.key === 'session-superagent'
      : r.opts.id === 'session-superagent-orbit')
    const rows = [1000, 3000, 5000].map((delta, i) => watcher('equipe/demo' + i, {
      nextAt: new Date(now + delta).toISOString(), enabled: i !== 2,
    }))
    const snap = { body: { watchers: rows, credentials: {} } }
    const show = (open = true) => walk(client.render(element, view === 'main'
      ? deskQueue(snap) : [rows, null, open, { x: 720, y: 860 }]))
    const clocks = () => [...active].filter(([, ms]) => ms === 1000).map(([fn]) => fn)
    show()
    let cleanup = client.runEffects()
    assert.equal(clocks().length, 1)
    cleanup.forEach(fn => fn())
    assert.equal(clocks().length, 0)
    show()
    cleanup = client.runEffects()
    const before = requests
    client.resetStateCalls()
    const [tick] = clocks()
    for (let second = 1; second <= 3; second++) {
      now += 1000
      tick()
      const change = client.stateCalls().at(-1)
      assert.equal(change.index, 0)
      assert.notEqual(change.next, view === 'main' ? snap : rows)
      assert.equal(view === 'main' ? change.next.body.watchers[0] : change.next[0], rows[0])
      assert.equal(clocks().length, second < 3 ? 1 : 0)
    }
    assert.equal(requests, before)
    cleanup.forEach(fn => fn())
    show()
    client.runEffects().forEach(fn => fn())
    assert.equal(clocks().length, 0)
    if (view === 'orbit') {
      now -= 3000
      show(false)
      const close = client.runEffects()
      assert.equal(clocks().length, 0)
      close.forEach(fn => fn())
    }
  }
})

test('Deux suivis restent lisibles si un report de notification ne possède aucun code', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  for (const deferReason of [null, '', undefined]) {
    const watchers = [
      watcher('equipe/demo', {
        enabled: true, deferReason, lastDeferred: 'Notification suspendue en attendant le retour des droits de lecture.',
      }),
      watcher('equipe/temoin', {
        enabled: true, deferReason: 'ratelimit', nextAt: new Date(Date.now() + 30000).toISOString(),
        lastDeferred: 'Quota GitLab atteint. Délai minimal de 60 s.',
      }),
    ]
    const text = walk(render(desk, deskQueue({ body: { watchers, credentials: {} } })))
      .map(n => n.text || '').join(' ')
    assert.match(text, /Notification suspendue en attendant le retour des droits/)
    assert.match(text, /Quota GitLab atteint\./)
    assert.match(text, /Délai restant/)
  }
})

test('Les dates de collecte et de prochaine vérification distinguent une couverture partielle et une pause', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const state = enabled => {
    const entry = watcher('equipe/demo', {
      kind: 'repository', enabled, nextPollAt: '2027-01-19T13:42:00Z',
      repositoryRule: { preset: 'custom', families: ['ci', 'comments'], delivery: 'observe' },
      repositoryStatus: { lastCompleteAt: new Date(Date.now() - 480_000).toISOString(),
        coverage: { ci: { status: 'active' } }, requests: 9 },
    })
    return walk(render(desk, deskQueue({ body: { watchers: [entry], credentials: {} } }))).map(n => n.text || '').join(' ')
  }
  const active = state(true)
  assert.match(active, /Dernière collecte complète · 8\s*min/)
  assert.match(active, /Prochaine vérification estimée · \d/)
  assert.match(active, /Couverture partielle · voir les limites/)
  assert.match(active, /Requêtes de collecte · 9/)
  assert.doesNotMatch(state(false), /Prochaine vérification estimée/)
})

test('Sources · qualifier les homonymes, compter chaque dépôt une fois et distinguer un jeton GitLab absent d’une veille absente', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const body = {
    credentials: {},
    gitlab: { ok: null, skipped: 'Aucun jeton GitLab configuré.' },
    gitlabHosts: { 'git.exemple.fr': { ok: true, login: 'alice' } },
    watchers: [
      watcher('equipe/demo', { sessionId: 's1' }),
      watcher('equipe/demo', { sessionId: 's2' }),
      watcher('equipe/demo', { sessionId: 's3', enabled: false, provider: 'gitlab' }),
      watcher('equipe/demo', { sessionId: 's4', enabled: false, provider: 'gitlab', host: 'git.exemple.fr' }),
    ],
  }
  const text = walk(render(desk, deskQueue({ body }, null, {}, 'settings'))).map(n => n.text || '').join('')
  assert.match(text, /3 · github\.com\/equipe\/demo, gitlab\.com\/equipe\/demo, git\.exemple\.fr\/equipe\/demo/)
  assert.match(text, /gitlab\.com · Aucun jeton GitLab configuré\./)
  assert.match(text, /git\.exemple\.fr · Disponible · @alice/)
  assert.doesNotMatch(text, /aucun(?:e veille| dépôt) GitLab/i)
})

test('Salles sans ticket · réserver la suggestion d’ajouter un premier suivi aux profils sans veille', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const modular = {
    locale: 'fr', firstRun: true, records: { records: [], total: 0, outbox: { records: [], counts: { sent: 0 }, total: 0 } },
  }
  const view = watchers => walk(render(desk, deskQueue({ body: { watchers, modular, credentials: {} } }, null, {}, 'modular')))
  const text = nodes => nodes.map(n => n.text || '').join(' ')
  assert.match(text(view([])), /ajoutez votre premier suivi/)
  const tracked = view([watcher('equipe/demo', { enabled: false })])
  assert.match(text(tracked), /Aucun ticket pour l’instant. Vérifiez vos suivis/)
  assert.doesNotMatch(text(tracked), /premier suivi|Ouvrir les déclencheurs/)
  const counters = tracked.find(n => n.props?.className?.includes('sa-outbox-counts'))
  assert.match(text(walk(counters)), /Envoyé 0/)
})

test('gh indisponible : les conséquences et l’étape suivante doivent être claires (pas seulement l’erreur brute)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'x', credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: false, error: 'gh: command not found' },
      watchers: [watcher('a/b', { id: 'a/b#s1' })],
    },
  }
  const text = walk(render(desk, deskQueue(snap, null, {}, 'settings', '', false, null, false, 'source')))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('gh auth login'), 'La commande suivante doit être donnée : ' + text.slice(0, 300))
  assert.ok(text.includes('saisir un jeton'), 'Une solution de repli doit être donnée')

  const overviewText = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.match(overviewText, /Les vérifications GitHub sont bloquées\. Installez ou réparez la commande gh/)
  assert.doesNotMatch(overviewText, /toutes les vérifications échoueront/)
})

test('L’alerte et le guide de connexion GitHub renvoient à la rubrique Identifiants', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'x', credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: false, error: 'gh: command not found' },
      watchers: [watcher('a/b', { id: 'a/b#s1' })],
    },
  }
  const overviewText = walk(render(desk, deskQueue(snap)))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(overviewText.includes('Réglages → Identifiants'), 'L’alerte token doit pointer vers les identifiants : ' + overviewText.slice(0, 400))
  assert.ok(!overviewText.includes('Réglages → Sources'), 'L’alerte token ne doit plus pointer vers les sources : ' + overviewText.slice(0, 400))

  const sourceQueue = deskQueue(snap, null, {}, 'settings')
  sourceQueue[14] = 'source'
  const sourceText = walk(render(desk, sourceQueue))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(sourceText.includes('saisir un jeton dans « Identifiants »'), 'L’guide token de la page sources doit nommer la section identifiants : ' + sourceText.slice(0, 500))
  assert.ok(!sourceText.includes('saisir un jeton ci-dessous'), 'Sous la page sources, il n’y a pas de formulaire token : ne pas induire en erreur sur la position : ' + sourceText.slice(0, 500))
})

test('Les repos archivés / désactivés doivent aussi être expliqués dans « Points à vérifier » (le client ommitait ces deux cas)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('old/archived', { id: 'old/archived#s1', repoAccess: { repo: 'old/archived', archived: true, push: false } }),
      watcher('gone/disabled', { id: 'gone/disabled#s2', sessionId: 's2', repoAccess: { repo: 'gone/disabled', disabled: true, push: true } }),
    ] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Archivé'), 'L’archivage doit être dit : ' + text.slice(0, 240))
  assert.ok(text.includes('est désactivé'), 'La désactivation doit être dite')
  assert.ok(text.includes('consultation possible, mais pas de commentaires ni d’étiquettes'), 'L’archivage doit expliquer les conséquences')
})

test('Le panneau affiche l’usage de cette session et, à la limite, donne un conseil exécutable', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const base = { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1' })] }

  const half = walk(render(desk, deskQueue({ loading: false, error: null, body: { ...base, sessionUsage: { used: 3, cap: 12, capped: 0 } } })))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  // Depuis la 0.9.164, l’usage est aussi un Stat (valeur 3 / 12 + unité « Réveils sur la dernière heure ») ; on vérifie que les deux sont là
  assert.ok(half.includes('3 / 12'), 'La valeur d’usage doit être là : ' + half.slice(0, 200))
  assert.ok(half.includes('réveils de cette session sur la dernière heure'), 'L’explication de l’unité doit être là : ' + half.slice(0, 200))
  assert.ok(!half.includes('Limite atteinte'), 'Sans épuisement, pas d’alerte')

  const full = walk(render(desk, deskQueue({ loading: false, error: null, body: { ...base, sessionUsage: { used: 12, cap: 12, capped: 2, suggest: 24 } } })))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(full.includes('Limite atteinte'), 'À la limite, un invite doit s’afficher')
  assert.ok(full.includes('recommandée pour cette session : 24'), 'Un chiffre concret doit être donné au lieu de seulement « augmenter » : ' + full.slice(0, 260))
  assert.ok(full.includes('2 suivis suspendus par la limite horaire'), 'L’impact doit être clairement dit')
})

test('Les causes de pause se filtrent par code de cause (un clic sur la Pill ne montre que cette catégorie)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [
      watcher('a/cap', { id: 'a/cap#s1', deferReason: 'cap-session', lastDeferred: 'La session a été réveillée 12 fois' }),
      watcher('b/rate', { id: 'b/rate#s2', sessionId: 's2', deferReason: 'ratelimit', lastDeferred: 'Limite de requêtes GitHub atteinte' }),
    ] },
  }
  // La page Décisions doit lister les codes de cause et le langage humain
  const judge = walk(render(desk, deskQueue(snap, null, {}, 'judge'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(judge.includes('Limite de la session atteinte'), 'Le code de cause doit être traduit en langage humain : ' + judge.slice(0, 240))
  assert.ok(judge.includes('Limite de requêtes GitHub atteinte'), 'L’autre cause doit aussi être là')

  // Après sélection de defer:cap-session, les détails ne laissent que cette catégorie
  const filtered = deskQueue(snap, null, {}, 'overview')
  filtered[15] = 'defer:cap-session'
  const text = walk(render(desk, filtered)).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('a/cap'), 'L’élément correspondant à la cause doit rester')
  assert.ok(!text.includes('b/rate'), 'Les autres causes ne doivent pas apparaître : ' + text.slice(0, 240))
})

test('Page Décisions : après saisie d’un numéro dans la recherche, on peut remonter (un clic demande la conclusion au serveur)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1' })] },
  }
  const empty = walk(render(desk, deskQueue(snap, null, {}, 'judge'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(empty.includes('Historique d’un élément'), 'La zone de remontée doit exister')
  assert.ok(empty.includes('saisissez son numéro'), 'Sans saisie, comment utiliser doit être indiqué')

  const filled = walk(render(desk, deskQueue(snap, null, {}, 'judge', '42'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(filled.includes('Suivre le parcours du nº 42'), 'Après saisie du numéro, le bouton de remontée doit apparaître : ' + filled.slice(0, 200))
  assert.ok(filled.includes('dans a/b'), 'S’il y a un seul suivi, il doit dire dans quel repo chercher')
})

test('Le panneau affiche le cumulé des derniers jours (depuis le daily de chaque suivi)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 2, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', daily: { days: 3, total: 9, avg: 3 } })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Sur 3 jours : 9 réveils'), 'Le cumulé historique doit s’afficher : ' + text.slice(0, 240))
})

test('« Aujourd’hui nettement plus occupé qu’à l’habitude » ne s’affiche que si busy=true (le seuil est jugé côté serveur)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const mk = (busy) => ({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 2, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', daily: { days: 4, total: 12, avg: 3, today: 9 }, busy })] },
  })
  const calm = walk(render(desk, deskQueue(mk(false)))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!calm.includes('L’activité du jour dépasse la normale'), 'Ne doit pas l’afficher : ' + calm.slice(0, 200))
  const hot = walk(render(desk, deskQueue(mk(true)))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(hot.includes('L’activité du jour dépasse la normale'), 'Quand il faut l’afficher, il l’affiche')
  assert.ok(hot.includes('La limite risque d’être insuffisante'), 'Pourquoi c’est à surveiller doit être expliqué')
})

test('Le panneau et les messages de réveil parlent la même règle (AGENTS.md → réparer/répondre/en attente → ack)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1' })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' ')
  // La règle n’est plus en permanence dans le panneau principal (quatre lignes de texte gris compresseraient le volet droit), mais elle doit rester consultable dans le panneau :
  // elle est accrochée à l’invite d’interrogation de la page « Décisions », pour répondre quand le client demande « qu’est-ce qui se passe après le réveil ».
  assert.ok(!text.includes('AGENTS.md'), 'Le panneau principal n’a plus cette règle en permanence, pour éviter la compression')
  const tips = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
    .filter((n) => typeof n.text === 'string').map((n) => n.text).join(' ')
  assert.ok(tips.includes('AGENTS.md'), 'L’invite de la page Décisions doit mentionner le juge selon la règle du repo')
  assert.ok(tips.includes('corriger, répondre ou différer'), 'L’invite de la page Décisions doit donner les trois modes de traitement')
  assert.ok(tips.includes('watch_ack'), 'L’invite de la page Décisions doit dire qu’il faut finir par ack')
  assert.ok(tips.includes('sans sortir de la liste'), 'L’invite de la page Décisions doit dire clairement que seules les entrées listées sont traitées')
  // L’explication de l’exécution isolée est sur la page « Déclencheurs », rendue une fois à part
  const triggerText = walk(render(desk, deskQueue(snap, null, {}, 'trigger'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' ')
  assert.ok(triggerText.includes('supprimée automatiquement après utilisation'), 'L’exécution isolée doit dire qu’elle est recyclée après usage : ' + triggerText.slice(0, 200))
})

test('L’invite lecture seule doit citer le nom du repo (pas le texte générique « Accès à Ce dépôt »)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 0, cap: 12, capped: 0 },
      watchers: [watcher('acme/widgets', { id: 'acme/widgets#s1', repoAccess: { repo: undefined, push: false } })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Accès à acme/widgets en lecture seule'), 'Le nom du repo doit être inclus : ' + text.slice(0, 240))
  assert.ok(!text.includes('Accès à Ce dépôt'), 'Le texte générique ne doit pas apparaître')
})

test('Le glossaire couvre les mots que le client rencontre dans le panneau (y compris les ambigus comme « limite »)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1' })] },
  }
  const text = walk(render(desk, deskQueue(snap, null, {}, 'overview', '', true))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  for (const term of ['SuperAgent', 'Réveil', 'Exécution isolée', 'ack', 'Limites', 'Sans action', 'Copie temporaire']) {
    assert.ok(text.includes(term), 'Au glossaire, il manque « ' + term + ' »')
  }
  // « Limite » doit avoir une clarification d’ambigu : limite de session vs limitation de débit GitHub
  assert.ok(text.includes('distinctes des limites GitHub'), 'Il doit être clair que « limite » et la limitation de débit GitHub ne sont pas la même chose')
})

test('Une longue erreur ne doit pas couper le conseil (la troncature coupait justement le passage le plus utile)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const longMain = '· échec de la vérification :' + 'x'.repeat(200)
  const hint = ' (Connexion à GitHub interrompue, nouvel essai automatique après délai, aucune intervention requise)'
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 0, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', lastError: longMain + hint })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('nouvel essai automatique après délai'), 'Le conseil doit apparaître en entier : ' + text.slice(0, 300))
  assert.ok(!text.includes('x'.repeat(150)), 'La partie phénomène doit être tronquée, pour ne pas remplir la mise en page')
})

test('Première utilisation (état vide) : pas de noms de champs internes, et un guide en trois étapes', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const empty = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: null, credentials: {}, sessionUsage: null, watchers: [] },
  }
  const text = walk(render(desk, deskQueue(empty))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Suivre un dépôt depuis cette session en trois étapes'), 'L’état vide doit avoir le guide : ' + text.slice(0, 200))
  for (const leaked of ['deferReason', 'silentWakes', 'cursor', 'filterCounts', 'watch_ack']) {
    assert.ok(!text.includes(leaked), 'L’état vide a exposé un champ interne : ' + leaked)
  }
  assert.ok(!text.includes('Contexte de session requis'), '« Contexte de session requis » est un terme interne, le client ne comprend pas')
})

test('Les contrôles cités dans les trois étapes du guide doivent exister réellement sur la page « Déclencheurs » (un renommage casserait le guide)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const empty = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: null, watchers: [] },
  }
  const text = (tree) => walk(tree).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const overview = text(render(desk, deskQueue(empty), { sessionId: 's1' }))
  const trigger = text(render(desk, deskQueue(empty, null, {}, 'trigger'), { sessionId: 's1' }))

  // Extraire du guide tous les noms de contrôle/libellés entre guillemets « … »
  const quoted = [...overview.matchAll(/«\s*([^»]{2,60})»/g)].map((m) => m[1].trim())
  assert.deepEqual(quoted, ['Ajouter à la session actuelle', 'Observation seule'], 'Le guide doit contenir plusieurs noms de contrôle citables : ' + quoted.join('/'))
  for (const name of quoted) {
    // Ne vérifier que la page « Déclencheurs » : le texte du guide contient lui-même ce mot, utiliser tout le texte de page ferait passer l’auto-référence (c’est ainsi que la première version a faux-passé)
    assert.ok(trigger.includes(name), 'Le « ' + name + ' » cité par le guide est introuvable sur la page « Déclencheurs » (peut-être renommé)')
  }
  // Les mots-clés des trois étapes doivent aussi correspondre aux champs réels
  for (const word of ['Dépôt', 'Intervalle']) {
    assert.ok(trigger.includes(word), 'À la page « Déclencheurs », il manque le champ : ' + word)
  }
})

test('« Points à vérifier » est trié par gravité : ce qui perd des messages en premier, les invites statiques après', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'x', credentials: { token: 'ok' }, sessionUsage: { used: 0, cap: 12, capped: 0 },
      watchers: [watcher('a/b', {
        id: 'a/b#s1',
        lastError: 'Requête API GitHub: EOF (Connexion à GitHub interrompue, nouvel essai automatique après délai, aucune intervention requise)',
        repoAccess: { push: false, archived: true, hasIssues: true },
        silentWakes: 3,
      })],
    },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const at = (needle) => text.indexOf(needle)
  const errPos = at('a/b · échec de la vérification')
  const silentPos = at('réveils consécutifs sans action')
  const structurePos = at('est archivé et en lecture seule sur GitHub')
  const readonlyPos = at('Utilisez un jeton avec accès en écriture')
  assert.ok(errPos >= 0 && silentPos >= 0 && structurePos >= 0 && readonlyPos >= 0, 'Les quatre catégories d’invites doivent être là : ' + text.slice(0, 300))
  assert.ok(errPos < structurePos, 'L’échec de sondage doit précéder « Archivé » (archivé)')
  assert.ok(errPos < readonlyPos, 'L’échec de sondage doit précéder « lecture seule »')
  assert.ok(silentPos < structurePos, '« Sans retour » doit précéder « Archivé »')
})

test('Décisions · préciser la limite par suivi sans compter les observations comme des réveils', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', history: [
        { at: at(50), numbers: [1], ok: true },
        { at: at(40), numbers: [2], ok: false, reason: 'agent busy' },
        { at: at(30), numbers: [3, 4], ok: true },
      ] })] },
  }
  const text = walk(render(desk, deskQueue(snap, null, {}, 'judge'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Journal des décisions'))
  assert.ok(text.includes('5 dernières décisions de chaque suivi'))
  assert.doesNotMatch(text, /5 derniers réveils/)
  assert.ok(text.includes('#3 #4'), 'Les entrées du dernier réveil doivent être visibles')
  assert.match(text, /Session occupée/)
  assert.doesNotMatch(text, /agent busy/)
})

test('Quand plusieurs session gardent le même repo, le panneau doit dire « qui d’autre veille »', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', lastWake: '2026-11-02T09:00:00.000Z', otherSessions: ['session-2', 'session-3'] })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Ce dépôt est aussi suivi par 2 autres sessions'), 'La ligne de vue d’ensemble doit dire qui d’autre : ' + text.slice(0, 300))
  assert.ok(text.includes('l’étiquette d’acquittement est commune au dépôt'), 'Il doit être clair que l’étiquette ack est partagée : ' + text.slice(0, 400))

  // Sans autre session, ne pas afficher
  const solo = { ...snap, body: { ...snap.body, watchers: [watcher('a/b', { id: 'a/b#s1', lastWake: '2026-11-02T09:00:00.000Z', otherSessions: [] })] } }
  const soloText = walk(render(desk, deskQueue(solo, null, {}, 'judge'))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(!soloText.includes('Ce dépôt est aussi suivi par'), 'En exclusivité, ne pas afficher')
})

test('À côté d’une erreur, un bouton « étape suivante » doit exister (connexion expirée → saisir le token ; renommage → changer l’adresse du repo)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const base = (kind, err) => ({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', lastWake: at(30), history: [{ at: at(30), numbers: [1], ok: true }],
        lastError: err, lastErrorKind: kind,
      })] },
  })
  const text = (snap) => walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')

  const auth = text(base('auth', 'Requête API GitHub: 401 (Identifiants expirés, lancez gh auth login ou saisissez un jeton)'))
  assert.ok(auth.includes('Renseigner un jeton'), 'Si la connexion a expiré, « saisir le token » doit être proposé : ' + auth.slice(0, 300))

  const moved = text(base('moved', 'Requête API GitHub: 301 (Dépôt renommé ou déplacé, utilisez sa nouvelle adresse)'))
  assert.ok(moved.includes('Modifier l’adresse du dépôt'), 'En cas de renommage, « changer l’adresse du repo » doit être proposé')

  const net = text(base('network', 'Requête API GitHub: EOF (Connexion instable, nouvel essai automatique après délai)'))
  assert.ok(net.includes('Réessayer maintenant'), 'En cas de problème réseau, « réessayer maintenant » doit être proposé')

  const other = text(base('other', 'Requête API GitHub: 418 Je suis une théière'))
  assert.ok(!other.includes('Renseigner un jeton') && !other.includes('Modifier l’adresse du dépôt') && !other.includes('Réessayer maintenant'), 'Aux erreurs non classées, ne pas donner de boutons qui orientent mal')
})

// Créer une plage « forcément hors fenêtre à cet instant » : à partir de l’heure courante +6, sur 1 heure (le passage minuit se calcule aussi)
function outsideWindow() {
  const start = (new Date().getHours() + 6) % 24
  const pad = (n) => String(n).padStart(2, '0')
  return pad(start) + ':00-' + pad((start + 1) % 24) + ':00'
}

test('Les quatre compteurs du haut doivent additionner le total (mutuellement exclusifs, pas de double comptage)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  // Une entrée par état (quatre) + une « en pause et en erreur » (qui était comptée deux fois)
  const list = [
    watcher('a/active', { id: 'a/active#s1', lastWake: at(10) }),
    watcher('a/paused', { id: 'a/paused#s1', enabled: false, lastWake: at(10) }),
    watcher('a/error', { id: 'a/error#s1', lastError: 'Requête API GitHub: EOF (Connexion instable)', lastWake: at(10) }),
    // La plage doit « forcément être hors fenêtre à cet instant » — écrire 03:00-04:00 en dur devient inside quand on lance les tests à l’aube (vécu)
    watcher('a/dormant', { id: 'a/dormant#s1', activeHours: outsideWindow(), lastWake: at(10) }),
    watcher('a/both', { id: 'a/both#s1', enabled: false, lastError: 'Requête API GitHub: EOF (Connexion instable)', lastWake: at(10) }),
  ]
  const snap = { loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 }, watchers: list } }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const value = (label) => {
    const idx = text.indexOf(' | ' + label)
    const before = text.slice(0, idx).split(' | ')
    return Number(before[before.length - 1])
  }
  const total = value('suivis SuperAgent')
  const sum = value('en cours') + value('suspendu') + value('en erreur') + value('hors plage active')
  assert.equal(total, 5, 'Total : 5 entrées : ' + text.slice(0, 200))
  assert.equal(sum, total, 'La somme des sous-totaux doit égaler le total (obtenu ' + sum + ' vs ' + total + ')')
})

test('Un 304 résiduel dans les données historiques ne doit pas être compté comme « anomalie »', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', { id: 'a/b#s1', lastWake: at(10), lastError: 'gh: HTTP 304 (Aucun changement, lecture conditionnelle 304)' })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const counters = text.match(/(\d+)\s*\|\s*en erreur/) || []
  assert.ok(!/\|\s*1\s*\|\s*en erreur/.test(text), 'Un 304 ne doit pas compter dans les anomalies : ' + text.slice(0, 200))
})

test('Les erreurs datent « il y a … » ; au-delà d’une heure, l’étiquette « Ancien incident » apparaît', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const snap = (mins) => ({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', lastWake: at(5), lastError: 'Requête API GitHub: EOF (Connexion instable)', lastErrorKind: 'network',
        lastErrorAt: at(mins),
      })] },
  })
  const text = (mins) => walk(render(desk, deskQueue(snap(mins)))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')

  const fresh = text(3)
  assert.ok(/\d+ min plus tôt/.test(fresh), 'Une erreur récente doit porter l’heure : ' + fresh.slice(0, 200))
  assert.ok(!fresh.includes('Ancien incident'), 'Une erreur survenant à l’instant ne doit pas porter « Ancien incident »')

  const old = text(150)
  assert.ok(old.includes('Ancien incident'), 'Une erreur d’il y a 150 minutes doit porter « Ancien incident » : ' + old.slice(0, 200))
})

test('Identifiants expirés : le panneau affiche un invite visible disant que ça ne se rétablit pas tout seul', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', lastWake: at(10), needsReauth: true,
        lastError: 'Requête API GitHub: 401 (Identifiants expirés, lancez gh auth login ou saisissez un jeton)',
        lastErrorKind: 'auth', lastErrorAt: at(5),
      })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Identifiants expirés'), 'L’invite d’identifiants expirés doit exister : ' + text.slice(0, 300))
  assert.ok(text.includes('restera en échec tant que la connexion ne sera pas rétablie'), 'Il doit être clair que ça ne s’auto-guérit pas')
  assert.ok(text.includes('gh auth login'), 'La commande concrète doit être donnée')
  snap.body.watchers[0] = watcher('a/b', {
    id: 'gitlab:git.exemple.fr/a/b#s1', provider: 'gitlab', host: 'git.exemple.fr', needsReauth: true,
    lastError: 'Autorisation requise', lastErrorKind: 'auth', lastErrorAt: at(5),
  })
  const gitlab = walk(render(desk, deskQueue(snap))).map(n => n.text || '').join(' | ')
  assert.match(gitlab, /Identifiants expirés pour git.exemple.fr/)
  assert.doesNotMatch(gitlab, /gh auth login/)
})

test('En cas d’échecs consécutifs, le panneau affiche « quel nième échec + prochaine reprise »', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const soon = (mins) => new Date(Date.now() + mins * 60000).toISOString()
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      watchers: [watcher('a/b', {
        id: 'a/b#s1', lastWake: at(10), consecutiveFailures: 7, nextAt: soon(90),
        lastError: 'Requête API GitHub: 401 (Identifiants expirés)', lastErrorKind: 'auth', lastErrorAt: at(30),
      })] },
  }
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Échecs consécutifs : 7'), 'Le nombre d’échecs doit être annoncé : ' + text.slice(0, 300))
  assert.match(text, /Délai restant · 90\s*min/)
  assert.doesNotMatch(text, /nouvel essai dans/i)
  assert.ok(text.includes('intervalle porté à 2 h'), 'Au-delà du budget, il doit être dit que le rythme a été ralenti')
})

test('« Ralenti au palier de X heures » est calculé depuis le retryPolicy du back-end, pas en dur', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString()
  const soon = (mins) => new Date(Date.now() + mins * 60000).toISOString()
  const snap = (policy) => ({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 1, cap: 12, capped: 0 },
      retryPolicy: policy,
      watchers: [watcher('a/b', { id: 'a/b#s1', lastWake: at(10), consecutiveFailures: 8, nextAt: soon(60) })] },
  })
  const text = (policy) => walk(render(desk, deskQueue(snap(policy)))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')

  assert.ok(text({ budgetAttempts: 6, slowCapMinutes: 120 }).includes('intervalle porté à 2 h'), 'Le palier par défaut doit être 2 heures')
  assert.ok(text({ budgetAttempts: 6, slowCapMinutes: 90 }).includes('intervalle porté à 1 h 30 min'), 'Passer à 90 minutes doit se répercuter : ' + text({ budgetAttempts: 6, slowCapMinutes: 90 }).slice(0, 200))
  // Budget élargi, 8 essais ne dépassent pas le budget : il ne faut pas dire « ralenti »
  assert.ok(!text({ budgetAttempts: 20, slowCapMinutes: 120 }).includes('intervalle porté à'), 'Sans dépassement de budget, ne pas parler de ralentissement')
})

test('Les invites de valeurs par défaut se lisent dans les defaults de /state, pas en dur 12/3/6', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const base = (defaults) => ({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, sessionUsage: { used: 0, cap: 12, capped: 0 },
      defaults, watchers: [watcher('a/b', { id: 'a/b#s1' })] },
  })
  const text = (defaults, tab) => walk(render(desk, deskQueue(base(defaults), null, {}, tab))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')

  // Revue T23 : ce test n’affirmait auparavant que all.length > 0 — le nom dit « lu dans defaults », mais rien n’était vérifié.
  // Les placeholders sont des **propriétés**, pas du texte : à collecter séparément.
  const attrs = (defaults, tab) => walk(render(desk, deskQueue(base(defaults), null, {}, tab)))
    .map((n) => (n.props && typeof n.props.placeholder === 'string' ? n.props.placeholder : ''))
    .filter(Boolean).join(' | ')
  const customPlaceholders = attrs({ sessionMaxWakes: 30, maxWakesPerHour: 4, isolateKeepDays: 7 }, 'trigger')
  const defaultPlaceholders = attrs({}, 'trigger')
  assert.ok(customPlaceholders.includes('4 (1–60)'), 'Le placeholder de la limite horaire doit suivre les defaults ; obtenu : ' + customPlaceholders)
  assert.ok(defaultPlaceholders.includes('6 (1–60)'), 'Sans defaults, seul le repli sur 6 s’applique ; obtenu : ' + defaultPlaceholders)
  assert.ok(!/undefined/.test(customPlaceholders + defaultPlaceholders), 'Les placeholders ne doivent pas se rendre en undefined')
})

test('La barre de proportion ne trace un segment que pour les catégories non nulles (éviter le point sale de 1 px) et garde le nombre total de segments juste', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const one = [watcher('a/b', { id: 'a/b#s1', enabled: true })]
  const nodes = walk(render(orbit, [one, null, true, { x: 500, y: 700 }]))
  const bar = nodes.find((n) => n.props && n.props.className === 'sa-dock-bar')
  assert.ok(bar, 'Avec un suivi, la barre de proportion doit exister')
  const segs = (bar.props.children || []).filter((c) => c && c.props && c.props['data-tone'])
  assert.equal(segs.length, 1, 'S’il n’y a qu’un seul état « en cours », un seul segment doit être tracé (obtenu ' + segs.length + ')')
  assert.equal(segs[0].props['data-tone'], 'ok')

  const mixed = [
    watcher('a/b', { id: 'a/b#s1', enabled: true }),
    watcher('c/d', { id: 'c/d#s2', enabled: false }),
    watcher('e/f', { id: 'e/f#s3', enabled: true, lastError: 'gh: HTTP 502 (passerelle)', lastErrorKind: 'gateway' }),
  ]
  const segs2 = walk(render(orbit, [mixed, null, true, { x: 500, y: 700 }]))
    .find((n) => n.props && n.props.className === 'sa-dock-bar').props.children
    .filter((c) => c && c.props && c.props['data-tone'])
  assert.equal(segs2.length, 3, 'Avec les trois états, 3 segments sont tracés')
})

test('La plage active utilise deux sélecteurs d’heure natifs (début / fin), fini la saisie manuelle de 09:00-23:00', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'none', sshKeyPath: 'none' },
      watchers: [watcher('a/b', { id: 'a/b#s1', activeHours: '09:00-23:00' })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'trigger')))
  const times = nodes.filter((n) => n.type === 'input' && n.props && n.props.type === 'time')
  assert.ok(times.length >= 2, 'Les deux sélecteurs d’heure début/fin doivent exister (obtenu ' + times.length + ')')
  assert.ok(times.some((n) => n.props['aria-label'] === 'Heure de début'), 'Le « Heure de début » (heure de début) doit exister')
  assert.ok(times.some((n) => n.props['aria-label'] === 'Heure de fin'), 'Le « Terminé le » (heure de fin) doit exister')

  // Le passage minuit doit être écrit (22:00-06:00)
  const night = walk(render(desk, deskQueue({
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] },
  }, null, {}, 'trigger')))
  assert.ok(night.length > 0)
})

test('issue #58 : HoursField multi-segments rend 4 time input ; édition/ajout/suppression recollent proprement', () => {
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] },
  }
  const queue = deskQueue(snap, null, {}, 'trigger')
  queue[3] = { ...deskForm, activeHours: '09:00-12:00,14:00-23:00' }
  const nodes = walk(render(desk, queue, { sessionId: 's1' }))
  const times = nodes.filter((n) => n.type === 'input' && n.props.type === 'time')
  assert.equal(times.length, 4, 'Deux segments = deux rangées et quatre saisies d’heure natives')
  assert.deepEqual(times.map((n) => n.props.value), ['09:00', '12:00', '14:00', '23:00'])
  assert.equal(times[0].props.id, 'watcher-new-activeHours', 'L’id de début de la première rangée garde l’ancien contrat')
  assert.equal(times[1].props.id, 'watcher-new-activeHours-end', 'L’id de fin de la première rangée garde l’ancien contrat')
  assert.equal(new Set(times.map((n) => n.props.id)).size, 4, 'Les ids des rangées supplémentaires doivent être uniques')
  assert.ok(times.slice(2).every((n) => String(n.props['aria-label']).includes('Plage horaire 2')), 'L’aria-label des rangées supplémentaires doit indiquer le numéro de segment')

  resetStateCalls()
  times[2].props.onChange({ target: { value: '15:00' } })
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '09:00-12:00,15:00-23:00')

  const remove = nodes.find((n) => n.type === 'button' && n.props['aria-label'] === 'Supprimer la plage horaire 2 de la liste')
  assert.ok(remove, 'Le deuxième segment doit avoir un bouton de suppression accessible')
  remove.props.onClick()
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '09:00-12:00', 'Après suppression, les segments restants doivent être recollés, sans virgule superflue en fin')

  const blankQueue = deskQueue(snap, null, {}, 'trigger')
  const blankNodes = walk(render(desk, blankQueue, { sessionId: 's1' }))
  const add = blankNodes.find((n) => n.type === 'button' && n.props['aria-label'] === 'Ajouter une plage horaire')
  assert.ok(add, 'L’état vide « toute la journée » doit aussi avoir une entrée d’ajout, pas seulement un contrôle vide')
  add.props.onClick()
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '09:00-10:00')
})

test('HoursField : segments unique début/fin, toute la journée, passage minuit — comportement d’origine inchangé', () => {
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] } }
  const queue = deskQueue(snap, null, {}, 'trigger')
  queue[3] = { ...deskForm, activeHours: '22:00-06:00' }
  const nodes = walk(render(desk, queue, { sessionId: 's1' }))
  const times = nodes.filter((n) => n.type === 'input' && n.props.type === 'time')
  assert.equal(times.length, 2)
  assert.ok(nodes.some((n) => n.type === '#text' && n.text === 'Fin le lendemain'))
  times[0].props.onChange({ target: { value: '21:30' } })
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '21:30-06:00')
  times[1].props.onChange({ target: { value: '05:30' } })
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '22:00-05:30')
  const allDay = nodes.find((n) => n.type === 'button' && (n.props.children || []).join('') === 'Toute la journée')
  assert.ok(allDay)
  allDay.props.onClick()
  assert.equal(stateCalls().filter((call) => call.index === 3).at(-1).next.activeHours, '')

  resetStateCalls()
  const blank = walk(render(desk, deskQueue(snap, null, {}, 'trigger'), { sessionId: 's1' }))
  assert.ok(blank.some((n) => n.type === '#text' && n.text === 'Laissez vide pour couvrir toute la journée.'))
  assert.deepEqual(blank.filter((n) => n.type === 'input' && n.props.type === 'time').map((n) => n.props.value), ['', ''])
})

test('inWindowNow multi-segments some : hors fenêtre seulement si tout est dehors, un segment invalide fait renvoyer null à toute la chaîne', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const pad = (n) => String(n).padStart(2, '0')
  const hour = new Date().getHours()
  const windowAt = (offset) => {
    const start = (hour + offset) % 24
    return pad(start) + ':00-' + pad((start + 1) % 24) + ':00'
  }
  const insideStart = (hour + 23) % 24
  const inside = pad(insideStart) + ':00-' + pad((insideStart + 3) % 24) + ':00'
  const statesFor = (activeHours) => {
    const snap = {
      loading: false, error: null,
      body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1', activeHours })] },
    }
    return walk(render(desk, deskQueue(snap)))
      .filter((n) => n.props && n.props.className === 'dt-stage')
      .map((n) => (n.props.children || []).join(''))
  }
  assert.deepEqual(statesFor(windowAt(6) + ',' + windowAt(9)), ['Hors plage horaire'])
  assert.deepEqual(statesFor(windowAt(6) + ',' + inside), ['Suivi actif'], 'Si le deuxième segment correspond, actif est obligatoire')
  assert.deepEqual(statesFor(windowAt(6) + ',bad'), ['Suivi actif'], 'Un multi-segments invalide renvoie null, sans marquer à tort « hors plage »')
  assert.deepEqual(statesFor('23:60-24:00'), ['Suivi actif'], 'Des minutes invalides renvoient aussi null')
})

test('Couche accessible au clavier : tabIndex=-1 et role=dialog (une fois ouverte, le focus peut y entrer)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const nodes = walk(render(orbit, [[watcher('a/b')], null, true, { x: 720, y: 860 }]))
  const panel = nodes.find((n) => n.props && n.props.role === 'dialog')
  assert.ok(panel, 'La couche n’est pas rendue')
  assert.equal(panel.props.tabIndex, -1, 'La couche doit pouvoir être mise au focus par programme (tabIndex=-1)')
  assert.ok(panel.props['aria-label'], 'La couche doit avoir un aria-label (le lecteur d’écran peut en lire le résumé)')
})

test('Fenêtre très étroite : la couche ne doit pas déborder de l’écran (368 -> largeur du viewport - 16)', () => {
  const { registrations, render, setViewport } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  try {
    setViewport(360)
    const nodes = walk(render(orbit, [[watcher('a/b')], null, true, { x: 180, y: 700 }]))
    const panel = nodes.find((n) => n.props && n.props.role === 'dialog')
    assert.ok(panel, 'La couche n’est pas rendue')
    assert.equal(panel.props.style.width, 344, 'Sous un viewport de 360, ce doit être 344 (360-16)')
    const left = Number(panel.props.style.left)
    assert.ok(left >= 8, 'La marge gauche ne peut pas être négative : ' + left)
    assert.ok(left + 344 <= 360, 'À droite non plus, pas de débordement : ' + (left + 344))
  } finally {
    setViewport(1440)
  }
})

test('Ligne d’événement de la page Décisions plafonnée à deux rangées : repo + heure alignée à droite, deuxième rangée avec le résultat et le numéro', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = new Date(Date.now() - 600000).toISOString()
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [
        watcher('a/b', { id: 'a/b#s1', history: [{ at, numbers: [12, 13], ok: true, reason: null }] }),
      ],
    },
  }
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  const head = nodes.find((n) => n.props && n.props.className === 'dt-event-head')
  assert.ok(head, 'La ligne d’événement doit avoir dt-event-head (repo + heure sur la même rangée)')
  const texts = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(texts.includes('#12 #13'), 'La deuxième rangée doit porter le numéro : ' + texts.slice(0, 240))
  assert.ok(texts.includes('10 min plus tôt'), 'L’heure doit être dans la rangée (alignée à droite) : ' + texts.slice(0, 240))
})

test('Décisions · regrouper selon le jour local après minuit et pendant les changements d’heure', () => {
  // À Paris, la veille du 30 mars dure 23 h et le 25 octobre dure 25 h.
  // Une soustraction de 24 h donnerait le mauvais jour dans les deux cas.
  for (const [month, day, hour, older] of [[11, 19, 0, '17 décembre'], [2, 30, 0, '28 mars'], [9, 25, 23, '23 octobre']]) {
    const local = (offset, h, m, sec = 0) => new Date(2026, month, day + offset, h, m, sec).toISOString()
    const now = Date.parse(local(0, hour, 0, 15))
    class PanelDate extends Date {
      constructor(...args) { super(...(args.length ? args : [now])) }
      static now() { return now }
    }
    const { registrations, render } = loadClient({ clock: { Date: PanelDate } })
    const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
    const entry = (at, number) => ({ at, numbers: [number], ok: true, reason: null })
    const history = [
      entry(local(-1, 23, 59, 59), 10),
      entry(local(0, 0, 0), 12),
      entry(local(-2, 12, 0), 9),
      entry(local(-1, 0, 5), 11),
    ]
    const snap = { body: { credentials: {}, watchers: [watcher('a/b', { id: 'a/b#s1', history })] } }
    const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
    const days = nodes.filter(n => n.props?.className === 'dt-timeline-day').map(a11yText)
    assert.deepEqual(days, ['Aujourd’hui', 'Hier', older])
    const timeline = nodes.filter(n => n.type === '#text').map(n => n.text).join(' ')
    assert.match(timeline, /Aujourd’hui.*#12.*Hier.*#10.*#11.*#9/s)
  }
})

test('Chaque suivi de la vue d’ensemble a trois boutons d’action (maintenant / pause ou reprise / supprimer)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [
        watcher('a/b', { id: 'a/b#s1', enabled: true }),
        watcher('c/d', { id: 'c/d#s2', enabled: false }),
      ],
    },
  }
  const nodes = walk(render(desk, deskQueue(snap)))
  // Chaque conteneur dt-ticket-actions doit avoir 3 contrôles cliquables (pause/reprise au choix selon l’état)
  const groups = nodes.filter((n) => n.props && String(n.props.className || '').includes('dt-ticket-actions'))
  assert.equal(groups.length, 2, 'Les deux suivis doivent avoir deux conteneurs d’action, obtenu ' + groups.length)
  for (const group of groups) {
    const buttons = walk({ type: 'div', props: group.props })
      .filter((n) => n.type === 'button' || (n.props && typeof n.props.onClick === 'function'))
    assert.ok(buttons.length >= 3, 'Chaque conteneur d’action au moins 3 contrôles, obtenu ' + buttons.length)
  }
})

test('L’état vide de la page Décisions donne aussi un chemin : explication + bouton « aller ajouter » (pas seulement « Aucun suivi »)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [] },
  }
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  const empty = nodes.find((n) => n.props && n.props.className === 'dt-empty')
  assert.ok(empty, 'L’état vide de la page Décisions doit avoir un bloc d’accompagnement')
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('Aucune décision enregistrée'), text.slice(0, 200))
  assert.ok(text.includes('pour voir ici chaque décision'), 'Il doit être clair ce qui se passera après l’ajout d’une entrée : ' + text.slice(0, 240))
  const labels = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.some((l) => l.includes('Ajouter le premier suivi')), 'Un clic doit pouvoir ajouter : ' + labels.join('|'))
})

test('La sous-rangée de la couche affiche le titre de session (pas seulement l’ID à 8 caractères)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', { title: 'Réparer la session expirée', intervalSec: 60 })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  const subs = nodes.filter((n) => n.props && n.props.className === 'sa-dock-sub').map((n) => (n.props.children || []).join(''))
  assert.ok(subs.length === 1, 'Une rangée de sous-titre doit exister')
  assert.ok(subs[0].includes('Réparer la session expirée'), 'D’abord le nom de session reconnaissable par le client : ' + subs[0])
  assert.ok(subs[0].includes('#'), 'Le court ID est conservé en même temps pour dédupliquer : ' + subs[0])
})

test('La couche affiche « quelle entrée a été réveillée en dernier » (numéro + titre + heure ; le nombre vient des nouveaux du cycle)', () => {
  // Le client demande « quelle entrée de quel repo est en traitement » : « Suivi actif » seul ne montre pas à qui c’est le tour.
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', {
    id: 'a/b#s1',
    lastWake: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    lastWakeCount: 2,
    lastWakeItem: { number: '12', title: 'Erreur 500', kind: 'issue' },
  })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  const lines = nodes.filter((n) => n.props && n.props.className === 'sa-dock-wake')
    .map((n) => (n.props.children || []).join(''))
  assert.equal(lines.length, 1, 'Une rangée « dernier réveil » doit exister : ' + JSON.stringify(lines))
  assert.ok(!lines[0].includes('a/b'), 'Le nom du repo est donné par la rangée sa-dock-name, pas ici en double : ' + lines[0])
  // Égalité stricte : « et N autres » doit venir de lastWakeCount (nouveaux du cycle), pas de la longueur du tableau d’entrées.
  // Avec includes, une régression écrivant « et 1 autre » au lieu de « et 2 autres » resterait verte (piège 7 d’AGENTS).
  assert.equal(lines[0], 'Dernier réveil : issue #12 Erreur 500 (2 éléments au total) · 5 min plus tôt')
})

test('Sans enregistrement de réveil, la couche ne prend pas de rangée (vieille entrée / jamais réveillé)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', { id: 'a/b#s1', lastWake: null, lastWakeItem: undefined })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  const lines = nodes.filter((n) => n.props && n.props.className === 'sa-dock-wake')
  assert.equal(lines.length, 0, 'Sans enregistrement de réveil, aucune rangée vide de trop')
})

test('En cas d’échec de réveil, les entrées du lot précédent sont conservées, mais « il y a … » ne s’affiche pas (un échec n’est pas un traitement)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', {
    id: 'a/b#s1',
    lastWake: 'failed: gh: HTTP 502 (passerelle)',
    lastWakeCount: 2,
    lastWakeItem: { number: '12', title: 'Erreur 500', kind: 'issue' },
  })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  const lines = nodes.filter((n) => n.props && n.props.className === 'sa-dock-wake')
    .map((n) => (n.props.children || []).join(''))
  assert.equal(lines.length, 1, 'Les entrées du lot précédent doivent rester, pour que le client sache à qui c’est le tour')
  // Égalité stricte : le préfixe « dernier réveil réussi » est le seul signal distinguant « le lot précédent » en état d’échec ;
  // il ne doit pas non plus porter l’heure — ageText('failed: …') renvoie « — », includes('plus tôt') ne l’attraperait pas.
  assert.equal(lines[0], 'Dernier réveil réussi : issue #12 Erreur 500 (2 éléments au total)')
})

test('Les métriques de la couche utilisent les deux segments officiels « valeur forte + unité faible » (pas une seule phrase 1 / 2 en cours)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', { id: 'a/b#s1', enabled: true }), watcher('c/d', { id: 'c/d#s2', enabled: false })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  // Depuis la 0.9.155, plus de sa-dock-metric-main/-unit maison : on utilise directement le dt-stat / dt-stat-value officiel
  const stat = nodes.find((n) => n.props && String(n.props.className || '') === 'dt-stat sa-dock-metric')
  assert.ok(stat, 'Les métriques doivent utiliser le dt-stat officiel')
  const value = nodes.find((n) => n.props && n.props.className === 'dt-stat-value')
  assert.ok(value, 'dt-stat-value (valeur forte) doit exister')
  assert.equal(String((value.props.children || []).join('')), '1 / 2')
})

test('La barre de statistiques du panneau et les métriques de la couche partagent le même Stat (dt-stat + dt-stat-value tous les deux)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [
        watcher('a/b', { id: 'a/b#s1', enabled: true }),
        watcher('c/d', { id: 'c/d#s2', enabled: false }),
      ],
    },
  }
  const nodes = walk(render(desk, deskQueue(snap)))
  const strip = nodes.filter((n) => n.props && n.props.className === 'dt-stats')
  assert.equal(strip.length, 1, 'La vue d’ensemble doit avoir une barre de statistiques')
  // Ne compter que l’unité statistique elle-même : className === 'dt-stat' ou commençant par 'dt-stat ' (dt-stat-value ne compte pas)
  const isStatUnit = (c) => c === 'dt-stat' || c.startsWith('dt-stat ')
  const stats = nodes.filter((n) => n.props && isStatUnit(String(n.props.className || '')))
  assert.ok(stats.length >= 3, 'La barre de statistiques a au moins 3 unités, obtenu ' + stats.length)
  const values = nodes.filter((n) => n.props && n.props.className === 'dt-stat-value')
  assert.ok(values.length >= stats.length, 'Chaque unité statistique doit avoir dt-stat-value : ' + values.length + ' vs ' + stats.length)
})

test('Cliquer un chiffre de statistique filtre : avec stateFilter=error, il ne reste que l’entrée en anomalie, et « anomalie » est à l’état pressé', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 's', credentials: {}, watchers: [
        watcher('ok/one', { id: 'ok/one#s1', enabled: true }),
        watcher('bad/one', { id: 'bad/one#s2', enabled: true, lastError: 'gh: HTTP 502 (passerelle)', lastErrorKind: 'gateway' }),
      ],
    },
  }
  const queue = deskQueue(snap)
  queue[18] = 'error'
  const nodes = walk(render(desk, queue))
  const pressed = nodes.filter((n) => n.type === 'button' && n.props && n.props['aria-pressed'] === true)
  const pressedText = pressed.map((b) => (b.props.children || []).map((c) => (c && c.props && c.props.children) || c).flat(2).join(''))
  assert.ok(pressedText.some((t) => String(t).includes('en erreur')), 'La statistique « anomalie » doit s’afficher pressée : ' + pressedText.join('|'))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(text.includes('bad/one'), 'L’entrée en anomalie doit rester')
  assert.ok(!text.includes('ok/one'), 'L’entrée saine doit être filtrée : ' + text.slice(0, 200))
  // Le filtrage doit avoir un invite visible et pouvoir s’effacer en un clic
  // Le texte de l’invite est affirmé par « concaténation de blocs de texte » (normaliser les espaces avant de comparer quand ça traverse plusieurs nœuds de texte)
  const flat = text.replace(/\s+/g, '')
  assert.ok(flat.includes('Filtre:Enerreur'), 'L’invite de filtrage doit exister : ' + text.slice(0, 200))
  assert.ok(flat.includes('suivisaffichés:1.'), 'L’invite doit dire combien il en reste : ' + text.slice(0, 200))
  const labels = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(labels.some((l) => l.includes('En erreur ✕')), 'L’étiquette de filtre doit pouvoir s’effacer seule : ' + labels.join('|'))
})

test('L’anneau de la barre d’état monté seul doit aussi injecter la feuille de style (sinon la couche est du texte nu sans style)', () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = src.indexOf('function StatusOrbit')
  assert.ok(start > 0, 'StatusOrbit introuvable')
  // Fenêtre dimensionnée selon la taille du composant de la barre d’état : depuis que la 0.10.x a ajouté l’état de marque et le texte, 2500 caractères ne suffisent plus ;
  // l’affirmation elle-même ne change pas (ensurePortedCss doit être appelé au montage et à l’ouverture de la couche).
  const seg = src.slice(start, start + 3200)
  assert.ok(seg.includes('ensurePortedCss'), 'L’effet de montage de StatusOrbit doit appeler ensurePortedCss')
  assert.ok(seg.includes('ensurePortedCss(true)'), 'À l’ouverture de la couche, la feuille de style doit être reconstruite de force (par sécurité si elle a été effacée après la mise en place du site)')
  assert.ok(!src.slice(src.indexOf('const act = async', start), src.indexOf('const act = async', start) + 500).includes('window.confirm'), 'La suppression passe uniquement par la confirmation en deux temps de ConfirmBtn, plus de window.confirm en plus')
  // Une barrière plus fondamentale : le module doit injecter une fois dans apply(), pour que tout slot puisse utiliser la feuille de style
  const applyAt = src.indexOf('apply(ctx) {')
  assert.ok(applyAt > 0, 'apply introuvable')
  assert.ok(src.slice(applyAt, applyAt + 600).includes('ensurePortedCss'), 'apply() doit contenir ensurePortedCss')
})

test('La sous-rangée de la couche n’a pas le suffixe répété « secondes avant avant » (vu sur la vraie machine)', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', {
    id: 'a/b#s1', title: 'Corriger un bug', intervalSec: 60,
    lastPoll: new Date(Date.now() - 76000).toISOString(), activeHours: '09:00-23:00',
  })]
  const nodes = walk(render(orbit, [list, null, true, { x: 700, y: 800 }]))
  const subs = nodes.filter((n) => n.props && n.props.className === 'sa-dock-sub').map((n) => (n.props.children || []).join(''))
  assert.equal(subs.length, 1)
  assert.ok(!subs[0].includes('plus tôt plus tôt'), 'Suffixe répété : ' + subs[0])
  assert.ok(subs[0].includes('76 s plus tôt') || subs[0].includes('s plus tôt'), 'Un temps relatif doit exister : ' + subs[0])
})

test('Un 304 au premier image ne doit pas bloquer le panneau sur « lecture en cours » : sans body local, un rechargement complet est obligatoire', async () => {
  // Constat sur la vraie machine : l’anneau de la barre d’état tire /state en complet toutes les 5 secondes et rafraîchit l’etag au niveau module vers le plus récent ;
  // le panneau des suivis, en se montant pour la première fois, arrive justement avec cet etag → 304 au premier image.
  // L’ancien code faisait un return sec dans la branche 304, sans jamais setSnap : le panneau restait éternellement
  // sur {loading:true, body:null} : statistiques toutes à 0, liste à l’état vide, et « lecture en cours… » accroché en dessous.
  const stateBody = { routeBase: '/session-superagent', serverVersion: '0.9.167', watchers: [watcher('a/b'), watcher('c/d')] }
  const sessionId = 'session /?&=# français éè'
  const expectedStateUrl = '/session-superagent/state?sessionId=' + encodeURIComponent(sessionId)
  const calls = []
  const fakeFetch = (url, init) => {
    const headers = (init && init.headers) || {}
    const etag = headers['if-none-match'] || null
    calls.push({ url, etag })
    // Avec en-têtes conditionnels → le serveur répond 304 (aucun corps)
    if (etag) return Promise.resolve({ ok: false, status: 304, headers: { get: () => etag }, text: () => Promise.resolve('') })
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'W/"v1"' }, text: () => Promise.resolve(JSON.stringify(stateBody)) })
  }
  // La query fait partie du contrat : chercher l’appel par pathname ET affirmer chaque URL complète, pas masquer la query avec endsWith.
  const stateCalls = () => calls.filter((c) => new URL(c.url, 'http://fixture.local').pathname === '/session-superagent/state')
  const { registrations, render } = loadClient({ fetch: fakeFetch })
  const desk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const findRefresh = (tree) => walk(tree).find((n) => n.props && typeof n.props.onClick === 'function'
    && walk(n).some((x) => x.type === '#text' && x.text === 'Actualiser'))

  // 1) Le tirage complet ordinaire de l’anneau de la barre d’état : écrire l’etag au niveau module
  const first = findRefresh(render(desk, deskQueue({ loading: true, error: null, body: null }), { sessionId }))
  assert.ok(first, 'Bouton « Actualiser » introuvable dans le panneau')
  await first.props.onClick()
  assert.equal(stateCalls().length, 1, 'Un seul /state au premier tirage')
  assert.equal(stateCalls()[0].url, expectedStateUrl, 'Le panneau principal doit porter le sessionId courant encodé')
  assert.equal(stateCalls()[0].etag, null, 'Le premier tirage ne doit pas porter d’en-têtes conditionnels')

  // 2) Le panneau se remonte : pas encore de body local, mais il va demander avec l’etag d’un autre → 304 au premier image
  const second = findRefresh(render(desk, deskQueue({ loading: true, error: null, body: null }), { sessionId }))
  const got = await second.props.onClick()

  assert.equal(stateCalls().length, 3, 'Après un 304, un rechargement complet est obligatoire, pas de blocage en loading')
  assert.equal(stateCalls()[1].etag, 'W/"v1"', 'Le deuxième est une requête conditionnelle')
  assert.equal(stateCalls()[2].etag, null, 'Le rechargement ne doit pas réutiliser cet etag')
  assert.deepEqual(stateCalls().map((call) => call.url), [expectedStateUrl, expectedStateUrl, expectedStateUrl],
    'La requête conditionnelle et le rechargement après 304 ne doivent pas perdre sessionId')
  assert.ok(got && Array.isArray(got.watchers) && got.watchers.length === 2, 'load doit recevoir un body rendable')
})

test('Le panneau principal global demande explicitement scope=global, sans ajouter une query sessionId vide', async () => {
  for (const props of [{ sessionId: '' }, {}]) {
    const calls = []
    const { registrations, render } = loadClient({
      fetch: async (url) => {
        calls.push(url)
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ watchers: [] }) }
      },
    })
    const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
    const tree = render(desk, deskQueue({ loading: true, error: null, body: null }), props)
    const refresh = walk(tree).find((n) => n.props && typeof n.props.onClick === 'function'
      && walk(n).some((x) => x.type === '#text' && x.text === 'Actualiser'))
    assert.ok(refresh, 'Bouton « Actualiser » introuvable dans le panneau')
    await refresh.props.onClick()
    assert.deepEqual(calls.filter((url) => new URL(url, 'http://fixture.local').pathname === '/session-superagent/state'),
      ['/session-superagent/state?scope=global'], 'La lecture globale doit être explicitement scope=global et ne doit pas ajouter de sessionId vide')
  }
})

test('La sauvegarde d’édition n’envoie que les champs modifiés (M2 : un PUT complet réécrirait ailleurs des valeurs fraîchement modifiées avec un ancien snapshot)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  // L’édition champ par champ doit passer par setField (il note « quelles clés ont été modifiées »)
  assert.ok(src.includes('const setField = (next) => {'), 'L’emballage setField manque')
  assert.ok(src.includes('touchedRef.current.add(key)'), 'setField n’enregistre pas les clés modifiées')
  // À la sauvegarde, filtrer d’après touchedRef, au lieu d’envoyer tout
  assert.ok(src.includes('for (const key of touchedRef.current)'), 'La sauvegarde ne filtre pas d’après touchedRef')
  assert.ok(!/body: JSON\.stringify\(\{\s*\r?\n\s*repo: watcher\.repo/.test(src), 'Le corps de sauvegarde est retourné en PUT complet')
})

test('Éditer un suivi Gitee : la sauvegarde doit remettre le préfixe `gitee:` dans repo (0.10.12 sur la vraie machine : changer 600 et sauvegarder restait 180, avec un jumeau gh 404 en plus)', async () => {
  const requests = []
  const { registrations, render } = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  // La vraie forme de /state : repo est le owner/name **normalisé**, provider dans un champ à part ;
  // c’est l’id qui porte le préfixe (`gitee:owner/name#session-…`).
  const repo = 'iJetLi/deepseek-harness-codearts'
  const sessionId = 'session-' + repo
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {},
      watchers: [watcher(repo, { id: 'gitee:' + repo + '#' + sessionId, provider: 'gitee', sessionId, intervalSec: 180 })],
    },
  }
  // L’édition en ligne et le serveur utilisent tous deux provider + repo + sessionId.
  // Le brouillon doit être sale : SaveBar ne rend rien du tout quand `!dirty` ; ne pas trouver le bouton de sauvegarde ne veut pas dire que le composant est cassé.
  const queue = deskQueue(snap, 'gitee:' + repo + '#' + sessionId, { intervalSec: '600' })
  const nodes = walk(render(desk, queue))
  const labelOf = (node) => walk(node).filter((n) => typeof n.text === 'string').map((n) => n.text).join('')
  const save = nodes.find((n) => n.type === 'button' && labelOf(n).includes('Enregistrer'))
  assert.ok(save, 'L’éditeur doit avoir un bouton de sauvegarde')
  const interval = nodes.find((n) => n.type === 'input' && String(n.props.value) === '600')
  assert.ok(interval, 'L’éditeur doit avoir un champ de saisie d’intervalle')
  // Le stub de test ne re-rend pas : onChange se contente de noter ce champ dans touched (la valeur doit différer du brouillon pour être notée).
  interval.props.onChange({ target: { value: '900' } })
  await save.props.onClick()
  const saved = requests.find((r) => String(r.url).endsWith('/watch'))
  assert.ok(saved, 'La sauvegarde doit vraiment émettre une requête')
  const body = JSON.parse(saved.options.body)
  // Verdict : parseRepoSpec côté serveur ne reconnaît le provider que par le préfixe/URL. Dès que repo perd `gitee:`,
  // l’id passe de `gitee:owner/name#s` à `owner/name#s` — le suivi existant n’est plus matché ⇒ création silencieuse
  // d’un suivi jumeau provider=github (gh 404 à chaque cycle), l’intervalle du suivi d’origine sans le moindre changement.
  assert.equal(body.repo, 'gitee:' + repo, 'Si repo perd le préfixe gitee: ⇒ un suivi jumeau GitHub sera créé, le suivi d’origine reste inchangé')
  assert.equal(body.sessionId, sessionId)
  assert.equal(body.intervalSec, 600, 'L’intervalle doit vraiment être soumis (les champs de touched ne doivent pas se perdre)')
})

test('#116 : l\'édition n\'envoie que les sous-champs touchés — ni le groupe filters, ni le groupe priority entier', async () => {
  // Issue #116 : deux éditeurs partent des mêmes réglages. L'un modifie la liste des
  // auteurs, l'autre un booléen de priorité. En envoyant le groupe entier, le POST du
  // second remonterait l'ancienne valeur du premier et la fusion serveur annulerait sa
  // modification. Seuls les SOUS-CHAMPS touchés partent — la fusion champ par champ
  // documentée : le dernier enregistrement l'emporte champ par champ, jamais par groupe.
  const requests = []
  const client = loadClient({
    persistentRefs: true,
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = client.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const repo = 'o/ui116'
  const sessionId = 'session-' + repo
  const id = repo + '#' + sessionId
  const editorPrefix = 'watcher-edit-' + encodeURIComponent(id)
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      defaults: {},
      watchers: [watcher(repo, {
        id, sessionId, intervalSec: 60,
        filters: { labels: ['bug'], ignoreLabels: [], onlyAssigned: false, assignee: null, allowAuthors: ['alice'] },
        priority: { reopened: true, comments: true, labels: true, unassigned: false, stale: false },
      })],
    },
  }
  const labelOf = (node) => walk(node).filter((n) => typeof n.text === 'string').map((n) => n.text).join('')
  const queue = deskQueue(snap, id, {})
  let nodes = walk(client.render(desk, queue))
  const saveButton = (tree) => {
    const found = tree.find((n) => n.type === 'button' && labelOf(n).includes('Enregistrer'))
    assert.ok(found, 'éditeur : bouton de sauvegarde introuvable')
    return found
  }

  // Éditeur A : touche seulement la liste des auteurs.
  const authorsInput = nodes.find((n) => n.type === 'input' && n.props.id === editorPrefix + '-allowAuthors')
  assert.ok(authorsInput, 'éditeur : champ auteurs introuvable')
  authorsInput.props.onChange({ target: { value: 'bob' } })
  queue[9] = { allowAuthors: 'bob' }
  nodes = walk(client.render(desk, queue))
  await saveButton(nodes).props.onClick()
  const first = requests.filter((r) => String(r.url).endsWith('/watch')).at(-1)
  assert.ok(first, 'la sauvegarde doit émettre un POST /watch')
  const firstBody = JSON.parse(first.options.body)
  assert.deepEqual(firstBody.filters, { allowAuthors: ['bob'] },
    'seul le sous-champ auteurs doit partir — pas le groupe filters entier : ' + JSON.stringify(firstBody.filters))
  assert.ok(!('priority' in firstBody), 'les priorités ne sont pas touchées : elles ne doivent pas partir')

  // Éditeur B : ouvre les réglages avancés et touche seulement « commentaires » (priorités).
  const disclosure = nodes.find((n) => n.props && n.props.role === 'button'
    && n.props['aria-controls'] === editorPrefix + '-advanced-body')
  assert.ok(disclosure, 'éditeur : ligne « réglages avancés » introuvable')
  client.resetStateCalls()
  disclosure.props.onClick()
  const openCall = client.stateCalls().at(-1)
  assert.ok(openCall && openCall.next === true, 'l’ouverture des réglages avancés doit être enregistrée')
  queue[openCall.index] = openCall.next
  nodes = walk(client.render(desk, queue))
  const toggleComments = nodes.find((n) => n.type === 'button' && n.props.role === 'switch'
    && n.props.id === editorPrefix + '-priorityComments')
  assert.ok(toggleComments, 'éditeur : commutateur « commentaires » introuvable après ouverture')
  client.resetStateCalls()
  toggleComments.props.onClick()
  queue[9] = { allowAuthors: 'bob', priorityComments: false }
  nodes = walk(client.render(desk, queue))
  await saveButton(nodes).props.onClick()
  const second = requests.filter((r) => String(r.url).endsWith('/watch')).at(-1)
  const secondBody = JSON.parse(second.options.body)
  assert.deepEqual(secondBody.priority, { comments: false },
    'seul le booléen « commentaires » doit partir — pas le groupe priority entier : ' + JSON.stringify(secondBody.priority))
  assert.ok(!('filters' in secondBody), 'les filtres ne sont pas touchés : ils ne doivent pas partir')
})

test('Le repo du corps de sauvegarde doit être résolu tel quel par parseRepoSpec du serveur vers le même suivi (GitHub / Gitee / GitLab, aucune ne doit devenir une création)', async () => {
  // Cas du mainteneur (le cas de l’auteur ne fixait que l’entrée Gitee) :
  //  ① affirmer strictement la structure du corps — trop de champs = retour au PUT complet (réécriture d’autres valeurs fraîchement modifiées avec un ancien snapshot),
  //     trop peu = les changements de touched sont perdus ; les deux donnent « la porte est verte mais la fonction est cassée ».
  //  ② faire une fois le vrai contrat avec le parseRepoSpec du serveur lui-même : l’id de POST /watch est
  //     `(gitee:?)+repo+'#'+sessionId`, le résultat résolu doit être verbatim identique à l’id de ce suivi dans /state,
  //     sinon created = !state.watchers[id] est vrai ⇒ création silencieuse d’un suivi jumeau.
  const { parseRepoSpec } = await import('../lib/watch.js')
  const cases = [
    { provider: 'gitee', repo: 'iJetLi/deepseek-harness-codearts' },
    { provider: 'gitlab', repo: 'equipe/groupe/projet' },
    // Un suivi GitHub ne porte aucun préfixe : ni ajouter gitee:, ni github: (ce dernier passerait juste parce que parseRepoSpec le tolère,
    // mais la présence d’un préfixe provider dans le corps est fausse en soi — GitHub utilise le nom sans préfixe).
    { provider: 'github', repo: 'MYCF711/dsh-session-superagent' },
  ]
  for (const { provider, repo } of cases) {
    const sessionId = 'session-' + provider
    const id = (provider === 'github' ? '' : provider + ':') + repo + '#' + sessionId
    const requests = []
    const { registrations, render } = loadClient({
      fetch: async (url, options = {}) => {
        requests.push({ url, options })
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      },
    })
    const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
    const snap = {
      loading: false, error: null,
      body: {
        credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
        gh: { ok: true, version: '2.0' }, defaults: {},
        watchers: [watcher(repo, { id, provider, sessionId, intervalSec: 180 })],
      },
    }
    // La clé de la rangée est identique à l’identifiant serveur, préfixes GitLab/Gitee compris ;
    // le brouillon doit être sale pour que SaveBar rende « sauvegarder ».
    const nodes = walk(render(desk, deskQueue(snap, id, { intervalSec: '600' })))
    const labelOf = (node) => walk(node).filter((n) => typeof n.text === 'string').map((n) => n.text).join('')
    const save = nodes.find((n) => n.type === 'button' && labelOf(n).includes('Enregistrer'))
    assert.ok(save, provider + ' : l’éditeur doit avoir un bouton de sauvegarde')
    const interval = nodes.find((n) => n.type === 'input' && String(n.props.value) === '600')
    assert.ok(interval, provider + ' : l’éditeur doit avoir un champ de saisie d’intervalle')
    // Le stub de test ne re-rend pas : onChange se contente de noter intervalSec dans touched (ce qui est soumis reste le brouillon 600 au moment du rendu).
    interval.props.onChange({ target: { value: '900' } })
    await save.props.onClick()

    const posts = requests.filter((r) => String(r.url).endsWith('/watch'))
    assert.equal(posts.length, 1, provider + ' : une sauvegarde ne doit émettre qu’un seul /watch')
    assert.equal(posts[0].options.method, 'POST')
    const body = JSON.parse(posts[0].options.body)
    // Égalité stricte : seuls « les clés de localisation + les champs touched » sont autorisés.
    // watchKind fait partie des clés de localisation — il décide du préfixe id côté serveur (`pr:`) et, comme repo/sessionId,
    // doit être envoyé inconditionnellement ; or il ne se rend pas en état d’édition, touchedRef ne le contient jamais.
    assert.deepEqual(body, {
      id,
      repo: (provider === 'github' ? '' : provider === 'gitlab' ? 'gitlab://gitlab.com/' : 'gitee:') + repo,
      sessionId,
      watchKind: 'issue',
      intervalSec: 600,
    }, provider + ' : le corps de sauvegarde ne peut être que les clés de localisation + les champs touched (un PUT complet réécrit l’ancien snapshot)')

    // Contrat serveur (lib/index.js POST /watch) : id = (pr:?)+(gitee:?)+repo+'#'+sessionId.
    const spec = parseRepoSpec(body.repo)
    assert.equal(spec.ok, true, provider + ' : repo doit être dans une forme reconnue par le serveur')
    assert.equal(spec.provider, provider, provider + ' : provider résolu en erreur')
    assert.equal(spec.repo, repo, provider + ' : le owner/name normalisé doit rester tel quel')
    assert.equal((body.watchKind === 'pr' ? 'pr:' : '') + (spec.provider === 'github' ? '' : spec.provider + ':') + spec.repo + '#' + body.sessionId, id,
      provider + ' : l’id résolu ne correspond pas au suivi de /state ⇒ la sauvegarde créerait silencieusement un suivi jumeau')
  }
})

test('Éditer un suivi de PR : le corps de sauvegarde doit porter watchKind=pr, l’id doit encore se résoudre vers le préfixe pr:', async () => {
  // Cas de régression : le contrôle `watchKind` ne se rend pas en état d’édition (modes: ['create']), touchedRef ne le contient jamais.
  // Si le corps de sauvegarde n’envoie que les champs touched, le serveur calcule l’id en `owner/name#session` (sans `pr:`) —
  // « sauvegarder » devient alors la création silencieuse d’un suivi issue, les paramètres du suivi PR d’origine sans le moindre changement.
  const { parseRepoSpec } = await import('../lib/watch.js')
  const { loadClient, walk, watcher, deskQueue } = await import('./fixtures/panel-harness.mjs')
  const repo = 'MYCF711/dsh-session-superagent'
  const sessionId = 'session-pr'
  const id = 'pr:' + repo + '#' + sessionId
  const requests = []
  const { registrations, render } = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {},
      watchers: [watcher(repo, {
        id, sessionId, intervalSec: 180, kind: 'pr',
        audit: true, adversarialAudit: false, auditMode: 'inline',
      })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snap, id, { intervalSec: '600' })))
  const labelOf = (node) => walk(node).filter((n) => typeof n.text === 'string').map((n) => n.text).join('')
  const save = nodes.find((n) => n.type === 'button' && labelOf(n).includes('Enregistrer'))
  assert.ok(save, 'L’éditeur de suivi de PR doit avoir un bouton de sauvegarde')
  await save.props.onClick()

  const posts = requests.filter((r) => String(r.url).endsWith('/watch'))
  assert.equal(posts.length, 1, 'Une sauvegarde ne doit émettre qu’un seul /watch')
  const body = JSON.parse(posts[0].options.body)
  assert.equal(body.watchKind, 'pr', 'Éditer un suivi de PR doit porter watchKind=pr, sinon le serveur calcule l’id comme une issue')
  assert.equal(body.repo, repo, 'Le repo d’un suivi de PR ne porte pas le préfixe pr: (le préfixe va seulement dans l’id)')
  const spec = parseRepoSpec(body.repo)
  assert.equal(spec.ok, true)
  assert.equal((body.watchKind === 'pr' ? 'pr:' : '') + (spec.provider === 'gitee' ? 'gitee:' : '') + spec.repo + '#' + body.sessionId, id,
    'L’id résolu doit correspondre au suivi de PR de /state')
})

test('La sauvegarde d’édition en ligne doit vraiment porter filters / priority (T24 M1 : noms de contrôles et noms de champs qui ne matchent pas, les changements ne partent jamais)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  // Le mapping nom de contrôle → nom de champ doit exister (sinon labels/onlyAssigned/priority* ne partent jamais)
  // Issue #116 : la carte est devenue FILTER_SUBFIELD / PRIORITY_SUBFIELD (fusion champ
  // par champ) — l'invariant T24 M1 reste : chaque contrôle a bien son sous-champ.
  assert.ok(src.includes('FILTER_SUBFIELD'), 'Le mapping « nom de contrôle → nom de champ » manque')
  assert.ok(src.includes('PRIORITY_SUBFIELD'), 'Le mapping « nom de contrôle → nom de champ » des priorités manque')
  for (const control of ['labels:', 'ignoreLabels:', 'onlyAssigned:', 'onlyNewComments:', 'assignee:', 'allowAuthors:']) {
    assert.ok(src.includes(control), 'Au mapping, il manque ' + control)
  }
  for (const control of ['priorityReopened:', 'priorityComments:', 'priorityLabels:', 'priorityUnassigned:', 'priorityStale:']) {
    assert.ok(src.includes(control), 'Au mapping, il manque ' + control)
  }
  assert.ok(src.includes('filtersPatch[FILTER_SUBFIELD[key]]'), 'Le mapping n’est pas utilisé')
  assert.ok(src.includes('priorityPatch[PRIORITY_SUBFIELD[key]]'), 'Le mapping des priorités n’est pas utilisé')
})

test('Pas de setter indéfini comme setDeferFilter (T24 M2 : un clic part directement en ReferenceError)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(!src.includes('setDeferFilter('), 'setDeferFilter traîne encore — ce setter n’existe pas dans le composant')
})

test('L’action « voir les règles suggérées » doit être rendue (T24 M4 : personne ne la consomme = le bouton n’apparaît jamais)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(src.includes('item.action ?'), 'item.action n’est pas consommé')
  assert.ok(src.includes('setGlossary('), 'L’entrée de la couche des règles suggérées a disparu')
})

test('Après rendu de données sales (la vraie forme de /state), undefined / NaN / [object Object] sont interdits (T26 : le stub est plus propre que le vrai body)', async () => {
  const { loadClient } = await import('./fixtures/panel-harness.mjs')
  const { dirtyWatcher, dirtyState } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = dirtyState([
    dirtyWatcher('acme/dirty-one'),
    dirtyWatcher('acme/dirty-two', { enabled: false, lastError: 'HTTP 401: Bad credentials' }),
  ])
  const text = walk(render(desk, deskQueue(snap))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.length > 0, 'Le panneau doit avoir du contenu')
  for (const bad of ['undefined', 'NaN', '[object Object]']) {
    assert.ok(!text.includes(bad), 'Les données sales ont rendu « ' + bad + ' » : ' + text.slice(0, 400))
  }
  // Quelques valeurs réellement présentes sur la vraie machine doivent vraiment s’afficher (pas être silencieusement omises faute d’accès)
  assert.ok(text.includes('acme/dirty-one'), 'Le nom du repo doit s’afficher')
  assert.ok(/inutile|sans GitHub/.test(text) || text.includes('gh'), 'Les trois états de gh doivent être correctement traités')
})

test('Quand deux session gardent le même repo, « Points à vérifier » ne doit pas contenir deux entrées identiques (T34 : la règle de la base de connaissances n’avait jamais atterri)', async () => {
  const { loadClient, walk, deskQueue, watcher } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [
        { ...watcher('a/b'), sessionId: 's1', repoAccess: { archived: true } },
        { ...watcher('a/b'), sessionId: 's2', repoAccess: { archived: true } },
      ],
    },
  }
  const text = walk(render(desk, deskQueue(snap)))
    .filter((n) => typeof n.text === 'string')
    .map((n) => n.text).join(' | ')
  // La longue phrase dans « Points à vérifier » ne doit apparaître qu’une fois (le badge « Archivé » en ligne est une autre chose, un par suivi)
  const hits = (text.match(/archivé et en lecture seule sur GitHub/g) || []).length
  assert.equal(hits, 1, 'Le même problème ne doit apparaître qu’une fois, obtenu ' + hits + ' fois')
})

test('Dans la page réglages, cliquer une entrée du volet gauche change le bloc à droite (constat client : bloqué sur « Sources »)', async () => {
  const { loadClient, walk, watcher, deskForm } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render } = loadClient()
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [watcher('a/b')],
    },
  }
  // Slots : snapshot / tab / ... / settingsSection (le 15e)
  const queue = (section) => [snap, 'settings', null, deskForm, '', '', false, [], null, {}, '', false, null, false, section, null, null, false, null, '', '']
  const bodyOf = (section) => {
    const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
    const text = walk(render(desk, queue(section))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
    // Sauter les boutons de navigation en trop : se positionner sur le **dernier** élément de navigation, puis ajouter la longueur littérale pour l’offset.
    // Écrire indexOf('Objectif de la session |') + 10 en dur casse avec l’ajout/retrait d’éléments de navigation (la 2.0.59 a ajouté « Glossaire » et tout s’est décalé).
    const NAV_LAST = '· Glossaire |'
    const at = text.lastIndexOf(NAV_LAST)
    // Couper les séparateurs et espaces suivants : entre les éléments de navigation c’est «  |  », après la coupe il reste un espace au début.
    const BSEP = String.fromCharCode(92)
    const trimSep = new RegExp('^[' + BSEP + 's|]+')
    return at >= 0 ? text.slice(at + NAV_LAST.length).replace(trimSep, '') : text
  }
  // Cause racine : React retire `key` des props ; chercher un enfant via `props.key` donne undefined sur la vraie machine.
  assert.match(bodyOf('source'), /^Sources/, 'source doit afficher « Sources » (sources)')
  assert.match(bodyOf('creds'), /^Identifiants/, 'creds doit afficher « Identifiants » (identifiants) ; c’était « Sources » avant')
  assert.match(bodyOf('goal'), /^Objectif de la session/, 'goal doit afficher le goal de session')
  assert.notEqual(bodyOf('creds').slice(0, 6), bodyOf('source').slice(0, 6), 'Les deux blocs ne doivent pas être identiques')
})

test('Dans la page réglages, cliquer une entrée du volet gauche appelle le bon setter (T38 : les setters étaient des fonctions vides, toute la chaîne d’interaction sans couverture)', async () => {
  const { loadClient, walk, watcher, deskForm } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [watcher('a/b')],
    },
  }
  const queue = (section) => [snap, 'settings', null, deskForm, '', '', false, [], null, {}, '', false, null, false, section, null, null, false, null, '', '']
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const tree = walk(render(desk, queue('source')))
  const navBtn = tree.filter((n) => n.type === 'button' && (n.props.children || []).join('') === 'Identifiants')
  assert.equal(navBtn.length, 1, 'La page réglages doit avoir l’entrée « Identifiants » (identifiants) dans le volet gauche')
  resetStateCalls()
  navBtn[0].props.onClick()
  const calls = stateCalls()
  assert.equal(calls.length, 1, 'Un clic doit déclencher un setter une fois, obtenu ' + calls.length)
  assert.equal(calls[0].next, 'creds', 'creds (la clé de section) doit être écrit, obtenu ' + JSON.stringify(calls[0].next))
})

test('Un onglet cliqué amène à l’onglet (T38 M6 : avec onChange vidé en fonction vide, les 82 cas restaient verts)', async () => {
  const { loadClient, walk, watcher, deskQueue } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [watcher('a/b')],
    },
  }
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const tree = walk(render(desk, deskQueue(snap, null, {}, 'overview')))
  const tab = tree.filter((n) => n.type === 'button' && (n.props.children || []).join('') === 'Décisions')
  assert.equal(tab.length, 1, 'L’onglet « Décisions » doit exister')
  resetStateCalls()
  tab[0].props.onClick()
  const calls = stateCalls()
  assert.equal(calls.length, 1, 'Le clic sur l’onglet doit déclencher un setter une fois')
  assert.ok(['queue', 'judge', 'trace', 'trigger', 'settings'].includes(calls[0].next), 'Le nom d’onglet doit être écrit, obtenu ' + JSON.stringify(calls[0].next))
  const queue = deskQueue(snap, null, {}, 'overview')
  queue[7] = { id: 'ancien', text: 'Conflit en cours', tone: 'error' }
  const withToast = walk(render(desk, queue))
  resetStateCalls()
  withToast.find(n => n.type === 'button' && (n.props.children || []).join('') === 'Décisions').props.onClick()
  assert.deepEqual(stateCalls().map(({ index, next }) => [index, next]), [[7, null], [1, 'judge']])
})

test('La couche se positionne selon l’anchor et reste clampée aux bords de la fenêtre (T38 : ces 5 if n’avaient jamais tourné, anchor étant toujours null)', async () => {
  const { loadClient, walk, watcher } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render, setViewport } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b')]
  const leftOf = (anchor, width) => {
    setViewport(width)
    const nodes = walk(render(orbit, [list, null, true, anchor]))
    const panel = nodes.find((n) => n.props && n.props.style && n.props.style.left !== undefined)
    return panel ? Number(panel.props.style.left) : NaN
  }
  const mid = leftOf({ x: 600, y: 500 }, 1200)
  assert.ok(Number.isFinite(mid) && mid > 0, 'Avec un anchor, left doit être calculé (pas le 8 par défaut), obtenu ' + mid)
  // Anchor collé à droite : doit rester clampé dans le viewport
  const right = leftOf({ x: 1195, y: 500 }, 1200)
  assert.ok(right + 240 <= 1200, 'Collé à droite, pas de débordement (left=' + right + ')')
  // Anchor collé à gauche : pas de débordement non plus
  const leftEdge = leftOf({ x: 3, y: 500 }, 1200)
  assert.ok(leftEdge >= 8, 'Collé à gauche, left ne peut pas descendre sous 8, obtenu ' + leftEdge)
})

test('Le panneau peut régler « Limiter le suivi à ces auteurs » (ne traiter que les ouvertures de ces personnes) sans vider la liste existante (T : version minimale de la Policy officielle)', async () => {
  const { loadClient, walk, watcher } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {},
      watchers: [watcher('a/b', { filters: { labels: ['bug'], onlyAssigned: false, allowAuthors: ['alice'] } })],
    },
  }
  const queue = (draft) => [snap, 'overview', null, draft, '', '', false, [], 'a/b#session-a/b', draft, '', false, null, false, 'source', null, null, false, null, '', '']
  // À l’ouverture de l’éditeur, la liste existante doit être remplie dans le champ (sinon elle est vidée à la sauvegarde — filters est envoyé en bloc)
  const filled = { repo: '', intervalSec: '60', goal: '', labels: 'bug', onlyAssigned: false, activeHours: '', isolated: false, workdir: '', allowAuthors: 'alice' }
  const nodes = walk(render(desk, queue(filled)))
  const texts = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(texts.includes('Limiter le suivi à ces auteurs'), 'Le formulaire doit avoir ce champ')
  assert.ok(nodes.some((n) => n.type === 'input' && String(n.props.value) === 'alice'), 'La liste existante doit s’afficher dans le champ')
})

test('La vue d’ensemble doit afficher le « taux d’action » (Pourquoi ce produit : sans ce chiffre, « ne pas interrompre » n’est qu’une croyance)', async () => {
  const { loadClient, walk, watcher, deskQueue } = await import('./fixtures/panel-harness.mjs')
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [watcher('a/b', { quality: { itemsWoken: 10, itemsAcked: 7, actionRate: 0.7 } })],
    },
  }
  // Depuis la 2.0.59, cette métrique a quitté la carte de statistiques du premier écran pour la page « Décisions » (le premier écran ne garde que : combien sont surveillés / y a-t-il des anomalies / y a-t-il quoi traiter).
  // mais elle **doit rester visible** — sans ce chiffre, « ne pas interrompre » n’est qu’une croyance. Les deux pages la rendent, l’affirmation vérifie la visibilité au total.
  const textOf = (tab) => walk(render(desk, deskQueue(snap, null, {}, tab))).filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const text = textOf('overview') + ' | ' + textOf('judge')
  assert.match(text, /suivis d’une action/, 'Le taux d’action doit être visible (premier écran ou page Décisions)')
  assert.match(text, /7 \/ 10/, 'Le nombre d’ack / de réveils doit s’afficher : ' + text.slice(0, 200))
})

test('Le formulaire de création règle d’un coup la liste d’auteurs, la limite de session et la stratégie de rétention d’isolation (T40 W2)', async () => {
  const requests = []
  const { registrations, render } = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, warnings: [] }) }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
      watchers: [],
    },
  }
  const form = {
    repo: 'acme/demo', intervalSec: '60', goal: '', labels: 'bug', onlyAssigned: false, onlyNewComments: true,
    activeHours: '', isolated: true, workdir: '', observe: false,
    batchLimit: '3', maxWakesPerHour: '4', sessionMaxWakes: '8',
    allowAuthors: '@alice,bob', isolateKeepDays: '2', maxIsolated: '4',
  }
  const queue = deskQueue(snap, null, {}, 'trigger')
  queue[3] = form
  const nodes = walk(render(desk, queue, { sessionId: 's1' }))
  const labels = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  for (const title of ['Limiter le suivi à ces auteurs', 'Réveils par heure pour cette session (maximum)', 'Conservation des espaces isolés (jours)', 'Nombre maximal d’espaces isolés à conserver']) {
    assert.ok(labels.includes(title), 'Au formulaire de création, il manque le champ : ' + title)
  }
  const add = nodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')).includes('Ajouter à la session actuelle'))
  assert.ok(add, 'Le bouton d’ajout doit exister')
  await add.props.onClick()
  const created = requests.find((r) => String(r.url).endsWith('/watch'))
  assert.ok(created, 'Après le clic, /watch doit vraiment être émis')
  const body = JSON.parse(created.options.body)
  assert.deepEqual(body.filters.allowAuthors, ['alice', 'bob'], 'Le préfixe @ doit être retiré, les deux personnes doivent être conservées')
  assert.equal(body.filters.onlyNewComments, true, 'La valeur du nouveau Switch doit être soumise avec filters')
  assert.equal(body.sessionMaxWakes, 8)
  assert.equal(body.isolateKeepDays, 2)
  assert.equal(body.maxIsolated, 4)
})

test('Éditer un champ de filtre ne doit pas vider au passage la liste d’auteurs et la personne assignée existantes (T40 W3)', async () => {
  const requests = []
  const { registrations, render } = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {},
      watchers: [watcher('a/b', {
        filters: { labels: ['bug'], ignoreLabels: ['old'], onlyAssigned: true, onlyNewComments: true, assignee: 'octocat', allowAuthors: ['alice'] },
      })],
    },
  }
  const draft = {
    intervalSec: '60', labels: 'bug', ignoreLabels: 'old', onlyAssigned: true, onlyNewComments: true,
    assignee: 'octocat', allowAuthors: 'alice', activeHours: '', goal: '', isolated: false, workdir: '',
  }
  const queue = deskQueue(snap, 'a/b#session-a/b', draft)
  const nodes = walk(render(desk, queue))
  const ignore = nodes.find((n) => n.type === 'input' && n.props.value === 'old')
  assert.ok(ignore, 'Les étiquettes exclues existantes doivent s’afficher dans le champ')
  ignore.props.onChange({ target: { value: 'skip' } })
  const save = nodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')) === 'Enregistrer')
  assert.ok(save, 'L’éditeur doit avoir un bouton de sauvegarde')
  await save.props.onClick()
  const saved = requests.find((r) => String(r.url).endsWith('/watch'))
  assert.ok(saved, 'La sauvegarde doit vraiment émettre une requête')
  const body = JSON.parse(saved.options.body)
  // Issue #116 : la fusion est devenue champ par champ — seuls les sous-champs touchés
  // partent dans le POST. La garantie T40 W3 (« les autres valeurs ne sont pas vidées »)
  // est désormais assurée par la fusion serveur (mergeFilters) ; test/routes.test.mjs (#116)
  // la vérifie de bout en bout avec deux formulaires sur le même état. Renvoyer le groupe
  // entier ferait remonter des valeurs périmées et annulerait la modification d'un autre
  // éditeur — c'est exactement le défaut #116.
  assert.deepEqual(body.filters, { ignoreLabels: ['old'] },
    'seul le sous-champ touché doit partir — pas le groupe filters entier (#116)')
  assert.ok(!('allowAuthors' in body.filters) && !('assignee' in body.filters) && !('labels' in body.filters),
    'les autres sous-champs ne doivent pas être renvoyés — le serveur les préserve')
})

test('Le Switch « ne voir que les nouveaux commentaires » : visibilité par type, relecture à la vraie ouverture, sauvegarde d’édition et siblings préservés', async () => {
  const changes = []
  const issueFields = renderPrFormFields({ intervalSec: '60', watchKind: 'issue', onlyNewComments: false }, (key, next) => changes.push([key, next]))
  const issueSwitch = toggleOf(issueFields, 'Nouveaux commentaires uniquement')
  assert.ok(issueSwitch, 'Un suivi Issue/PR ordinaire doit afficher le Switch')
  assert.equal(issueSwitch.props['aria-checked'], false)
  issueSwitch.props.onClick()
  assert.deepEqual(changes, [['onlyNewComments', true]])
  assert.equal(toggleOf(renderPrFormFields({ intervalSec: '60', watchKind: 'pr' }), 'Nouveaux commentaires uniquement'), undefined,
    'Un suivi de réponse de PR externe ne suit déjà que les commentaires, il ne rend pas un interrupteur inutile')

  const requests = []
  const client = loadClient({
    fetch: async (url, options = {}) => {
      requests.push({ url, options })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  const desk = client.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const filters = { labels: ['bug'], ignoreLabels: ['old'], onlyAssigned: true, onlyNewComments: true, assignee: 'octocat', allowAuthors: ['alice'] }
  const snap = {
    loading: false, error: null,
    body: { credentials: {}, watchers: [watcher('a/b', { filters })] },
  }
  const closed = walk(client.render(desk, deskQueue(snap)))
  const opener = closed.find((node) => node.type === 'button' && String(node.props.className || '').includes('dt-open'))
  assert.ok(opener, 'Il faut vraiment cliquer sur le titre du repo pour ouvrir l’éditeur')
  opener.props.onClick()
  const draftCall = client.stateCalls().find((call) => call.index === 9 && call.next && call.next.onlyNewComments === true)
  assert.ok(draftCall, 'applyWatcherEditor doit relire true depuis watcher.filters')
  const opened = walk(client.render(desk, deskQueue(snap, 'a/b#session-a/b', draftCall.next)))
  assert.equal(toggleOf(opened, 'Nouveaux commentaires uniquement').props['aria-checked'], true)

  // Simule un brouillon contrôlé déjà basculé à false par l’utilisateur ; dans le même render, noter touched et sauvegarder.
  const editedDraft = { ...draftCall.next, onlyNewComments: false }
  const editing = walk(client.render(desk, deskQueue(snap, 'a/b#session-a/b', editedDraft)))
  toggleOf(editing, 'Nouveaux commentaires uniquement').props.onClick()
  const save = editing.find((node) => node.type === 'button' && String((node.props.children || []).join('')) === 'Enregistrer')
  assert.ok(save, 'Après modification, le bouton de sauvegarde doit exister')
  await save.props.onClick()
  const saved = requests.find((request) => String(request.url).endsWith('/watch'))
  assert.ok(saved, 'La sauvegarde du Switch doit vraiment émettre le POST /watch')
  // Issue #116 : seuls les sous-champs touchés partent. La « préservation des siblings »
  // (labels, assignee, allowAuthors…) est assurée par la fusion serveur mergeFilters —
  // vérifiée de bout en bout dans test/routes.test.mjs (#116).
  assert.deepEqual(JSON.parse(saved.options.body), {
    repo: 'a/b', sessionId: 'session-a/b', watchKind: 'issue',
    filters: { onlyNewComments: false },
  })
})

test('La liste affiche la liste blanche d’auteurs et l’étiquette ack, l’éditeur peut aussi changer l’étiquette (T40 W3/W4)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {},
      watchers: [watcher('a/b', {
        ackLabel: 'team:done', queuedWakes: 2,
        filters: { labels: [], ignoreLabels: [], onlyAssigned: false, allowAuthors: ['alice', 'bob'] },
      })],
    },
  }
  const textOf = (nodes) => nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  const overview = textOf(walk(render(desk, deskQueue(snap))))
  assert.match(overview, /Auteurs : alice,bob/, 'La liste doit afficher la liste blanche d’auteurs, sinon le réglage est invisible')
  assert.match(overview, /Étiquette de traitement : team:done/, 'La liste doit afficher l’étiquette ack réelle')
  assert.match(overview, /En attente : 2/, 'Le nombre en attente quand la session est occupée doit être visible, pas seulement dans la Map interne')

  const draft = {
    intervalSec: '60', labels: '', ignoreLabels: '', onlyAssigned: false,
    assignee: '', allowAuthors: 'alice,bob', ackLabel: 'team:done', activeHours: '', goal: '', isolated: false, workdir: '',
  }
  const editor = walk(render(desk, deskQueue(snap, 'a/b#session-a/b', draft)))
  assert.ok(textOf(editor).includes('Étiquette des éléments traités'), 'L’éditeur doit avoir un champ d’étiquette ack')
  assert.ok(editor.some((n) => n.type === 'input' && n.props.value === 'team:done'), 'L’éditeur doit afficher l’étiquette personnalisée courante')
})

test('Les résultats de remontée entrent dans la chronologie en ligne de la page Décisions, plus un seul Toast (absorption minimale des détails de Thread officiel)', async () => {
  const payload = {
    ok: true,
    text: '#42 @ a/b : Filtré',
    traces: [{
      number: '42', repo: 'a/b', verdict: 'Filtré',
      seen: '2026-11-05T10:00:00Z', reported: null,
      filtered: [{ at: '2026-11-05T10:01:00Z', reason: 'Robot' }],
      absorbed: [{ at: '2026-11-05T10:02:00Z' }],
      wakes: [{ at: '2026-11-05T10:03:00Z', ok: true }],
    }],
  }
  const { registrations, render, stateCalls } = loadClient({
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) }),
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' }, defaults: {}, watchers: [watcher('a/b')],
    },
  }
  const queue = deskQueue(snap, null, {}, 'judge', '42')
  const nodes = walk(render(desk, queue))
  const button = nodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')).includes('Suivre le parcours du nº 42'))
  assert.ok(button, 'Après saisie du numéro, le bouton de remontée doit exister')
  await button.props.onClick()
  assert.ok(stateCalls().some((call) => call.next && Array.isArray(call.next.traces)), 'Après le clic, le payload structuré doit être écrit dans l’état')

  queue[queue.length - 4] = payload
  const traced = walk(render(desk, queue))
  const text = traced.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.equal(traced.filter((n) => n.type === 'li' && n.props.className === 'dt-event').length, 5, '1 titre + 4 événements, chacun doit être un li.dt-event indépendant')
  assert.equal(traced.filter((n) => n.props && n.props.className === 'dt-event-text').length, 4, 'Le corps des événements utilise le dt-event-text officiel')
  for (const expected of ['#42 @ a/b : Filtré', 'Écarté par le filtre : Robot', 'Aucun réveil : délai minimal entre deux réveils non écoulé', 'Réveil réussi']) {
    assert.ok(text.includes(expected), 'À la chronologie en ligne, il manque : ' + expected)
  }
})

test('Les icônes génériques réutilisent directement le path officiel DSH 16×16, les icônes derived restent en 24×24', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { credentials: {}, gh: { ok: true }, defaults: {}, watchers: [watcher('a/b')] },
  }
  const emptySnap = { ...snap, body: { ...snap.body, watchers: [] } }
  const emptyNodes = walk(render(desk, deskQueue(emptySnap)))
  assert.ok(emptyNodes.some((n) => n.type === 'path' && n.props.d === 'M8 2V14'), 'Le plus doit utiliser le path officiel composer/plus-medium')
  assert.ok(emptyNodes.some((n) => n.type === 'path' && n.props.d === 'M2 8H14'), 'Le deuxième path du plus officiel non plus ne doit pas se perdre')
  assert.ok(emptyNodes.some((n) => n.type === 'svg' && n.props.viewBox === '0 0 16 16'), 'Les ressources officielles doivent utiliser le viewBox 16×16')
  const nodes = walk(render(desk, deskQueue(snap)))
  assert.ok(nodes.some((n) => n.type === 'svg' && n.props.viewBox === '0 0 24 24'), 'Les icônes derived absentes de l’officiel restent en 24×24, pas de mélange de systèmes de coordonnées')
})

test('La bannière de mise à niveau va directement à la section « versions et mise à jour », pas juste à la page réglages (équivalent minimal du settingsRoute officiel)', async () => {
  const { registrations, render, stateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = { loading: false, error: null, body: { credentials: {}, gh: { ok: true }, defaults: {}, watchers: [watcher('a/b')] } }
  const queue = deskQueue(snap, null, {}, 'overview', '', false, { current: '1.0.0', latest: '1.0.1', hasUpdate: true, command: 'dsh plugin update' })
  const nodes = walk(render(desk, queue))
  const button = nodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')).includes('Voir la mise à jour'))
  assert.ok(button, 'S’il y a une mise à jour, l’entrée de mise à niveau doit apparaître')
  await button.props.onClick()
  assert.ok(stateCalls().some((call) => call.next === 'update'), 'settingsSection=update doit être positionné')
  assert.ok(stateCalls().some((call) => call.next === 'settings'), 'Et basculer en même temps vers la page réglages')
})

test('Les réglages distinguent une version npm inconnue d’une version à jour', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = { loading: false, error: null, body: { credentials: {}, gh: { ok: true }, defaults: {}, watchers: [watcher('a/b')] } }
  const statut = (latest, hasUpdate = false) => {
    const queue = deskQueue(snap, null, {}, 'settings', '', false, { current: '1.0.0', latest, hasUpdate, error: null })
    queue[14] = 'update'
    return walk(render(desk, queue)).filter(n => n.type === '#text').map(n => n.text).join(' | ')
  }
  for (const texte of [statut(null), statut('', true)]) {
    assert.match(texte, /Version non vérifiée/)
    assert.doesNotMatch(texte, /Déjà à jour|Nouvelle version disponible|Installer la mise à jour|Copier la commande|Voir la mise à jour/)
  }
  assert.match(statut('1.0.0'), /Déjà à jour/)
  assert.match(statut('1.0.1', true), /Nouvelle version disponible/)
})

test('Un échec de vérification de mise à jour affiche « échec de la vérification », sans annoncer à tort « déjà à jour »', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = { loading: false, error: null, body: { credentials: {}, gh: { ok: true }, defaults: {}, watchers: [watcher('a/b')] } }
  const queue = deskQueue(snap, null, {}, 'settings', '', false, { current: '1.0.0', latest: null, hasUpdate: false, error: 'network down' })
  queue[14] = 'update'
  const text = walk(render(desk, queue)).filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Échec de la vérification'), text)
  assert.ok(!text.includes('Déjà à jour'), 'Un échec ne doit pas s’afficher comme « à jour » : ' + text)
})

test('Le premier loading/error d’Orbit n’affiche ni statistiques à zéro ni état vide ; en cas d’échec, l’ancienne liste est conservée et signalée', () => {
  const { registrations, render } = loadClient()
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const anchor = { x: 720, y: 860 }
  const textOf = (queue) => walk(render(orbit, queue)).filter((n) => n.type === '#text').map((n) => n.text).join(' | ')

  const loading = textOf([null, null, true, anchor])
  assert.ok(loading.includes('Chargement…'), 'La première lecture doit afficher l’état de chargement : ' + loading)
  assert.ok(!loading.includes('0 / 0'), 'Un état inconnu ne doit pas afficher de statistiques à zéro : ' + loading)
  assert.ok(!loading.includes('Aucun suivi. Dans l’onglet « SuperAgent »'), 'Un état inconnu ne doit pas afficher l’guide de liste vide : ' + loading)

  const failed = textOf([null, 'Échec de la lecture : offline', true, anchor])
  assert.ok(failed.includes('Échec de la lecture : offline'), 'Le premier échec doit afficher la vraie erreur : ' + failed)
  assert.ok(!failed.includes('0 / 0'), 'Le premier échec ne doit pas afficher de statistiques à zéro : ' + failed)
  assert.ok(!failed.includes('Aucun suivi. Dans l’onglet « SuperAgent »'), 'Le premier échec ne doit pas feindre l’état vide : ' + failed)

  const stale = textOf([[watcher('a/b')], 'Échec de la lecture : offline', true, anchor])
  assert.ok(stale.includes('a/b'), 'Un échec de rafraîchissement doit conserver l’ancien watcher : ' + stale)
  assert.ok(stale.includes('Échec de la lecture : offline'), 'L’erreur de rafraîchissement doit s’afficher à côté de l’ancien watcher : ' + stale)
  assert.ok(!stale.includes('Échec de l’action : Échec de la lecture'), 'Un échec de lecture ne doit pas être marqué à tort comme échec d’écriture : ' + stale)

  const empty = textOf([[], null, true, anchor])
  assert.ok(empty.includes('0 / 0') && empty.includes('Aucun suivi. Dans l’onglet « SuperAgent »'), 'Ce n’est qu’un vrai vide renvoyé avec succès que les statistiques à zéro et l’état vide s’affichent')
})

test('N2 : l’échec de suppression précédent ne doit pas traîner dans la prochaine boîte de confirmation de suppression ; l’échec courant reste visible dans la boîte', async () => {
  // Revue finale N2 : échec de suppression de A → annuler → clic sur « Supprimer » de B, la nouvelle boîte de confirmation s’ouvrait déjà avec « Échec de la suppression : A … »,
  // alors que B n’avait encore émis aucune requête. La correction : « effacer l’échec de suppression à l’ouverture de la confirmation (en gardant l’erreur de lecture) ».
  const writes = []
  const { registrations, render, stateCalls } = loadClient({
    fetch: async (url, init) => {
      if (init && init.method === 'POST') {
        writes.push(JSON.parse(init.body))
        return writes.length === 1
          ? { ok: false, status: 500, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'A denied' }) }
          : { ok: true, status: 200, headers: { get: () => null }, text: async () => '{"ok":true}' }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ watchers: [watcher('a/b', { id: 'a/b#s1' }), watcher('c/d', { id: 'c/d#s2' })] }),
      }
    },
  })
  const orbit = registrations.find((r) => r.opts.id === 'session-superagent-orbit')
  const list = [watcher('a/b', { id: 'a/b#s1' }), watcher('c/d', { id: 'c/d#s2' })]
  const labelOf = (node) => walk(node).filter((n) => n.type === '#text').map((n) => n.text).join('')
  // Le texte du sous-arbre (walk ne déplie qu’un niveau de tableau ; à l’intérieur de la couche, repasser une fois)
  const textOf = (node) => labelOf(node)
  const modalText = (nodes) => modals(nodes).map(labelOf).join(' | ')
  const modals = (nodes) => nodes.filter((n) => n.type === 'div'
    && String(n.props.className || '').split(/\s+/).includes('dt-modal'))
  const buttons = (nodes, text) => nodes.filter((n) => n.type === 'button' && labelOf(n) === text)
  const take = (from) => stateCalls().slice(from)
  const applyCallsTo = (base, calls) => {
    const next = [...base]
    for (const call of calls) next[call.index] = call.next
    return next
  }

  let queue = [list, null, true, { x: 700, y: 800 }]
  let nodes = walk(render(orbit, queue))
  assert.equal(buttons(nodes, 'Supprimer').length, 2, 'Un bouton de suppression par suivi (deux au total)')

  // 1) Échec de suppression de A : l’erreur doit rester dans la boîte de confirmation courante (l’échec courant est visible)
  let mark = stateCalls().length
  buttons(nodes, 'Supprimer')[0].props.onClick()
  queue = applyCallsTo(queue, take(mark))
  let opened = walk(render(orbit, queue))
  assert.equal(modals(opened).length, 1, 'Le clic sur supprimer doit ouvrir la boîte de confirmation')
  mark = stateCalls().length
  await buttons(opened, 'Confirmer la suppression')[0].props.onClick()
  queue = applyCallsTo(queue, take(mark))
  nodes = walk(render(orbit, queue))
  assert.equal(modals(nodes).length, 1, 'Après un échec de suppression, la boîte de confirmation doit rester pour réessayer')
  assert.ok(modalText(nodes).includes('Échec de la suppression : A denied'), 'L’échec courant doit être visible dans la boîte : ' + modalText(nodes))

  // 2) Après annulation, rouvrir avec la suppression de B : l’ancien échec doit d’abord être effacé
  mark = stateCalls().length
  buttons(nodes, 'Annuler')[0].props.onClick()
  queue = applyCallsTo(queue, take(mark))
  assert.equal(modals(walk(render(orbit, queue))).length, 0, 'L’annulation doit fermer la boîte de confirmation')
  assert.equal(queue[1], 'Échec de la suppression : A denied', 'Précondition : l’ancienne erreur doit encore être dans l’état pour mesurer si elle est effacée à l’ouverture')

  mark = stateCalls().length
  buttons(walk(render(orbit, queue)), 'Supprimer')[1].props.onClick()
  const opening = take(mark)
  assert.ok(opening.some((call) => call.index === 1 && call.next === null),
    'À l’ouverture de la confirmation de suppression, l’échec de suppression précédent doit être effacé : ' + JSON.stringify(opening))
  queue = applyCallsTo(queue, opening)
  nodes = walk(render(orbit, queue))
  assert.equal(modals(nodes).length, 1, 'La boîte de confirmation de B doit être ouverte')
  assert.ok(!modalText(nodes).includes('Échec de la suppression'), 'B n’a encore rien émis, l’échec de suppression de A ne doit pas s’afficher : ' + modalText(nodes))

  // 3) Suppression de B réussie : l’erreur et la boîte de confirmation disparaissent ensemble
  mark = stateCalls().length
  assert.equal(await buttons(nodes, 'Confirmer la suppression')[0].props.onClick(), true, 'La suppression réussie de B doit renvoyer true')
  queue = applyCallsTo(queue, take(mark))
  nodes = walk(render(orbit, queue))
  assert.equal(modals(nodes).length, 0, 'Après succès, la boîte de confirmation se ferme')
  assert.equal(queue[1], null, 'Après succès, aucun échec de suppression ne doit traîner')
  assert.deepEqual(writes.map((write) => write.action), ['delete', 'delete'])
})

test('Le premier loading/error ne rend ni statistiques à zéro, ni Onboarding, ni page métier ; en cas d’échec, l’ancien snapshot est conservé', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const scenarios = [
    { snap: { loading: true, error: null, body: null }, expected: 'Chargement…' },
    { snap: { loading: false, error: 'Failed to fetch', body: null }, expected: 'Impossible de lire les données du panneau' },
  ]
  for (const { snap, expected } of scenarios) {
    const nodes = walk(render(desk, deskQueue(snap)))
    const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
    assert.ok(text.includes(expected), 'Le texte d’état manque : ' + expected)
    assert.ok(!text.includes('Suivre un dépôt depuis cette session en trois étapes'), 'Sans premier succès, l’Onboarding ne doit pas s’afficher : ' + text)
    assert.ok(!text.includes('suivis SuperAgent'), 'Sans premier succès, les statistiques à zéro ne doivent pas s’afficher : ' + text)
    if (snap.error) {
      assert.ok(nodes.some((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('Connexion à DSH impossible')), 'Même en cas de premier échec sans body, il doit y avoir un alert')
    } else {
      assert.equal(nodes.filter((node) => node.props && node.props.role === 'alert').length, 0, 'Pendant le chargement, ne pas prématurément diffuser d’erreur')
    }
    assert.equal(nodes.filter((n) => n.props && n.props.role === 'tabpanel').length, 0, 'Sans body, la page métier ne doit pas être rendue')
    assert.equal(nodes.filter((n) => n.props && String(n.props.className || '').includes('dt-stats')).length, 0, 'Sans body, la barre de statistiques ne doit pas être rendue')
  }

  const stale = {
    loading: false, error: 'Failed to fetch',
    body: { sessionGoal: null, sessionTitle: 'Ancien instantané', credentials: {}, watchers: [watcher('a/b')] },
  }
  const nodes = walk(render(desk, deskQueue(stale)))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Impossible de lire les données du panneau'), 'L’ancien snapshot doit aussi afficher l’échec de rafraîchissement')
  assert.ok(text.includes('a/b') && text.includes('suivi SuperAgent'), 'Un échec de rafraîchissement ne doit pas effacer les anciennes données : ' + text)
  assert.ok(!text.includes('Suivre un dépôt depuis cette session en trois étapes'), 'S’il y a d’anciens watchers, l’état vide ne doit pas s’afficher')
})

// La régression de course doit conserver useRef à travers les renders ; le panel-harness générique recrée un ref à chaque render,
// ce ne convient qu’aux affirmations statiques/au clic unique. Ici, le vrai client.js complet est toujours exécuté, seul state/ref persiste selon la sémantique React.
function loadStatefulPanel({ fetch, queue }) {
  const states = [...queue]
  const refs = []
  let stateCursor = 0
  let refCursor = 0
  let mod = null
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
    fetch,
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), sandbox)
  assert.ok(mod, 'Le test de ref persistant doit aussi exécuter le vrai client.js')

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
      const index = stateCursor++
      if (index >= states.length) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (next) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next
      }]
    },
    useEffect() {},
    useCallback: (fn) => fn,
    useRef(initial) {
      const index = refCursor++
      if (!refs[index]) refs[index] = { current: initial }
      return refs[index]
    },
  }
  const registrations = []
  const ctx = {
    effect: (fn) => fn(),
    get: (name) => ({
      layout: { selectPanel() {} },
      sidebarRight: { openTab() {} },
      sidebarRightTabs: { register() { return () => {} } },
    })[name],
    slots: {
      inject: (_name, fn) => fn(),
      register(opts, Component) { registrations.push({ opts, Component }); return () => {} },
    },
  }
  mod.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  }).apply(ctx)
  const desk = registrations.find((item) => item.opts.name === 'sidebar.right.pane.tab' && item.opts.key === 'dsh-session-superagent/session')
  assert.ok(desk, 'L’enregistrement du panneau principal est introuvable')
  const traceIndex = deskQueue({ loading: true, error: null, body: null }).length - 4
  const render = () => {
    stateCursor = 0
    refCursor = 0
    return desk.Component({ sessionId: 'session-race' })
  }
  const nodes = () => walk(render())
  const textOf = (node) => walk(node).filter((item) => item.type === '#text').map((item) => item.text).join('')
  const button = (label) => {
    const found = nodes().find((node) => node.type === 'button' && textOf(node).includes(label))
    assert.ok(found, 'Bouton introuvable : ' + label)
    return found
  }
  return {
    nodes,
    button,
    snap: () => states[0],
    trace: () => states[traceIndex],
    search(value) {
      const input = nodes().find((node) => node.type === 'input' && node.props['aria-label'] === 'Rechercher par dépôt, numéro ou titre')
      assert.ok(input, 'Champ de recherche introuvable')
      input.props.onChange({ target: { value } })
    },
  }
}

function raceResponse(body, status = 200, etag = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => String(name).toLowerCase() === 'etag' ? etag : null },
    text: async () => status === 304 ? '' : JSON.stringify(body),
  }
}

function raceDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function raceSnapshot() {
  return {
    loading: false,
    error: null,
    body: {
      sessionGoal: null,
      sessionTitle: 'Régression des requêtes concurrentes',
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: {},
      watchers: [watcher('a/b')],
    },
  }
}

function journalSearchFixture(search, reasonFilter = null) {
  const snapshot = raceSnapshot()
  const at = (hours) => '2026-11-05T' + hours + ':00:00Z'
  const decision = (hour, ...numbers) => ({ at: at(hour), numbers, ok: false, reason: 'observe' })
  snapshot.body.watchers = [
    watcher('demo/brume', {
      id: 'suivi-1', title: 'Interface publique',
      history: [decision(11, 1000), decision(13, 100, 101), decision(12, 98)],
      events: [
        { at: at(11), kind: 'wake', text: 'Autre numéro', number: 1000 },
        { at: at(13), kind: 'wake', text: 'Lot de tickets', numbers: [100, 101] },
      ],
    }),
    watcher('demo/brume', {
      id: 'suivi-2', sessionId: 'session-labo', provider: 'gitlab', host: 'git.example.test',
      title: 'Copie de github.com/demo/brume', deferReason: 'unchanged',
      history: [decision(10, '100'), decision(14, 99)],
      events: [{ at: at(10), kind: 'wake', text: 'Autre forge', number: '100' }],
    }),
  ]
  const queue = deskQueue(snapshot, null, {}, 'judge', search)
  queue[15] = reasonFilter
  const panel = loadStatefulPanel({ queue, fetch: () => assert.fail('La recherche locale ne doit pas interroger le serveur') })
  return {
    ...panel,
    byClass: name => panel.nodes().filter(n => n.props?.className === name).map(a11yText),
    count: () => a11yText(panel.nodes().find(n => n.type === 'h2' && a11yText(n).startsWith('Journal des décisions'))),
  }
}

test('Recherche du journal · numéro exact, lot intact et ordre des deux suivis', () => {
  const panel = journalSearchFixture('100')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100 #101', '#100'])
  assert.match(panel.count(), /2$/)
  assert.deepEqual(panel.byClass('dt-event-text'), ['demo/brume · Lot de tickets', 'demo/brume · Autre forge'])
  panel.search('!100')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100 #101', '#100'])
  panel.search('  #101  ')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100 #101'])
  assert.match(panel.count(), /1$/)
  assert.deepEqual(panel.byClass('dt-event-text'), ['demo/brume · Lot de tickets'])
})

test('Recherche du journal · retrouver les numéros dans le texte des événements historiques sans confusion de préfixe', () => {
  const snapshot = raceSnapshot()
  const labels = ['Réveil #42×2', 'Réveil #420', 'MR !42', 'Attente de 42 secondes', 'Élément nº 42', 'Autre #42-bis']
  snapshot.body.watchers[0].events = labels.map((text, i) => ({ kind: 'wake', at: new Date(i * 1000).toISOString(), text }))
  const panel = loadStatefulPanel({ queue: deskQueue(snapshot, null, {}, 'judge', '#42') })
  const results = () => panel.nodes().filter(n => n.props?.className === 'dt-event-text').map(a11yText)
  const expected = ['a/b · Élément nº 42', 'a/b · MR !42', 'a/b · Réveil #42×2']
  assert.deepEqual(results(), expected)
  panel.search('42')
  assert.deepEqual(results(), expected)
  panel.search('!42')
  assert.deepEqual(results(), expected)
  panel.search('attente')
  assert.deepEqual(results(), ['a/b · Attente de 42 secondes'])
})

test('Recherche du journal · avant la limite des 20 événements, trier deux suivis par instant, indépendamment du fuseau', () => {
  const snapshot = raceSnapshot()
  const suivi = (repo, at, number) => watcher(repo, {
    id: repo + '#s1',
    history: [{ at, numbers: [42, number], ok: true }],
    events: [
      { at, kind: 'wake', number: 42, text: 'Nouvelle décision' },
      ...Array.from({ length: 11 }, (_, i) => ({
        at: '2026-11-06T12:00:' + String(i).padStart(2, '0') + 'Z', kind: 'wake', number: i, text: 'Autre décision',
      })),
    ],
  })
  snapshot.body.watchers = [
    suivi('demo/ancien', '2026-11-06T00:01:00+01:00', 11),
    suivi('demo/recent', '2026-11-05T23:59:59Z', 12),
  ]
  const panel = loadStatefulPanel({ queue: deskQueue(snapshot, null, {}, 'judge', '#42') })
  const nodes = panel.nodes()
  const byClass = name => nodes.filter(n => n.props?.className === name).map(a11yText)
  assert.deepEqual(byClass('dt-event-nums'), ['#42 #12', '#42 #11'])
  assert.deepEqual(byClass('dt-event-text'), ['demo/recent · Nouvelle décision', 'demo/ancien · Nouvelle décision'])
})

test('Recherche du journal · l’adresse exacte isole la forge malgré un titre homonyme', () => {
  const panel = journalSearchFixture('github.com/demo/brume')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100 #101', '#98', '#1000'])
  assert.match(panel.count(), /3$/)
  assert.deepEqual(panel.byClass('dt-event-text'), ['demo/brume · Lot de tickets', 'demo/brume · Autre numéro'])
  panel.search('git.example.test/demo/brume')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#99', '#100'])
  panel.search('Interface PUBLIQUE')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100 #101', '#98', '#1000'])
  panel.search('demo/brume')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#99', '#100 #101', '#98', '#1000', '#100'])
})

test('Recherche du journal · une saisie sans correspondance vide les deux listes et son effacement les restitue', () => {
  const panel = journalSearchFixture('987654')
  assert.deepEqual(panel.byClass('dt-event-nums'), [])
  assert.deepEqual(panel.byClass('dt-timeline-day'), [])
  assert.deepEqual(panel.byClass('dt-event-text'), [])
  assert.match(panel.count(), /0$/)
  assert.ok(panel.nodes().some(n => n.props?.role === 'status' && /Aucune décision.*987654/.test(a11yText(n))))
  assert.ok(panel.button('Suivre le parcours du nº 987654'))
  panel.search('')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#99', '#100 #101', '#98', '#1000', '#100'])
  assert.equal(panel.byClass('dt-event-text').length, 3)
  assert.match(panel.count(), /5$/)
})

test('Recherche du journal · la sélection de résultat reste appliquée pendant la recherche et après effacement', () => {
  const panel = journalSearchFixture('#100', 'defer:unchanged')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#100'])
  assert.deepEqual(panel.byClass('dt-event-text'), ['demo/brume · Autre forge'])
  panel.search('github.com/demo/brume')
  assert.deepEqual(panel.byClass('dt-event-nums'), [])
  panel.search('')
  assert.deepEqual(panel.byClass('dt-event-nums'), ['#99', '#100'])
  assert.ok(panel.button('Retirer le filtre'))
})

test('Recherche du journal · changer ou effacer la saisie retire le parcours affiché, même si le numéro revient', async () => {
  for (const next of ['99', '', 'github.com/a/b']) {
    const panel = loadStatefulPanel({
      queue: deskQueue(raceSnapshot(), null, {}, 'judge', '100'),
      fetch: async () => raceResponse({ traces: [{ number: '100', repo: 'a/b', verdict: 'Parcours du premier ticket' }] }),
    })
    await panel.button('Suivre le parcours du nº 100').props.onClick()
    const old = () => panel.nodes().some(n => n.type === '#text' && n.text.includes('Parcours du premier ticket'))
    assert.ok(old())
    panel.search(next)
    assert.equal(old(), false, next)
    panel.search('100')
    assert.equal(old(), false)
    assert.equal(panel.trace(), null)
  }
})

test('Recherche du journal · une réponse ou une erreur tardive ne revient pas après effacement sans second clic', async () => {
  for (const failure of [false, true]) {
    const delayed = raceDeferred()
    const panel = loadStatefulPanel({
      queue: deskQueue(raceSnapshot(), null, {}, 'judge', '100'),
      fetch: () => delayed.promise,
    })
    const pending = panel.button('Suivre le parcours du nº 100').props.onClick()
    assert.equal(panel.trace().loading, true)
    panel.search('')
    assert.equal(panel.trace(), null)
    panel.search('100')
    delayed.resolve(failure ? raceResponse({ error: 'Ancienne erreur' }, 500) : raceResponse({ traces: [], text: 'Ancien parcours' }))
    await pending
    assert.equal(panel.trace(), null)
    assert.ok(panel.button('Suivre le parcours du nº 100'))
  }
})

test('Recherche du journal · le refus de lecture du panneau invalide une demande de parcours en cours', async () => {
  const delayed = raceDeferred()
  const panel = loadStatefulPanel({
    queue: deskQueue(raceSnapshot(), null, {}, 'judge', '100'),
    fetch: url => String(url).includes('/trace?') ? delayed.promise : Promise.resolve(raceResponse({ error: 'Accès refusé' }, 403)),
  })
  const pending = panel.button('Suivre le parcours du nº 100').props.onClick()
  await panel.button('Actualiser').props.onClick()
  assert.equal(panel.snap().denied, true)
  delayed.resolve(raceResponse({ traces: [], text: 'Ancien parcours' }))
  await pending
  assert.equal(panel.trace(), null)
})

test('trace A lente, B rapide : le nouveau numéro passe immédiatement en loading, l’ancien résultat lent ne doit pas réécraser le nouveau numéro', async () => {
  const slowA = raceDeferred()
  const fastB = raceDeferred()
  const requests = []
  const panel = loadStatefulPanel({
    queue: deskQueue(raceSnapshot(), null, {}, 'judge', '1'),
    fetch: (url) => {
      const parsed = new URL(url, 'http://fixture.local')
      if (!parsed.pathname.endsWith('/trace')) return Promise.resolve(raceResponse({ ok: true }))
      const number = parsed.searchParams.get('number')
      requests.push(number)
      return number === '1' ? slowA.promise : fastB.promise
    },
  })

  const first = panel.button('Suivre le parcours du nº 1').props.onClick()
  assert.equal(panel.trace().loading, true)
  assert.equal(panel.trace().number, '1')
  panel.search('2')
  const second = panel.button('Suivre le parcours du nº 2').props.onClick()
  assert.equal(panel.trace().loading, true, 'Le nouveau numéro doit immédiatement invalider l’ancien résultat et entrer dans son propre loading')
  assert.equal(panel.trace().number, '2')

  const payloadB = { text: '#2 Nouveau résultat', traces: [{ number: '2', repo: 'a/b', verdict: 'Nouveau résultat' }] }
  fastB.resolve(raceResponse(payloadB))
  await second
  assert.equal(panel.trace().text, '#2 Nouveau résultat')
  assert.equal(panel.trace().loading, undefined)

  slowA.resolve(raceResponse({ text: '#1 Ancien résultat', traces: [{ number: '1', repo: 'a/b', verdict: 'Ancien résultat' }] }))
  await first
  assert.deepEqual(requests, ['1', '2'])
  assert.equal(panel.trace().text, '#2 Nouveau résultat', 'Même arrivée en retard, A ne doit pas remettre le résultat de B à #1')
  assert.equal(panel.trace().traces[0].number, '2')
})

test('Après une erreur de trace, il est possible de réessayer ; une ancienne erreur plus lente ne doit pas écraser le succès de la nouvelle tentative', async () => {
  const staleRetry = raceDeferred()
  const latestRetry = raceDeferred()
  let attempt = 0
  const panel = loadStatefulPanel({
    queue: deskQueue(raceSnapshot(), null, {}, 'judge', '9'),
    fetch: (url) => {
      if (!new URL(url, 'http://fixture.local').pathname.endsWith('/trace')) return Promise.resolve(raceResponse({ ok: true }))
      attempt += 1
      if (attempt === 1) return Promise.resolve(raceResponse({ error: 'first failed' }, 500))
      return attempt === 2 ? staleRetry.promise : latestRetry.promise
    },
  })

  const button = panel.button('Suivre le parcours du nº 9')
  await button.props.onClick()
  assert.equal(panel.trace().error, 'first failed')
  assert.equal(panel.trace().number, '9')
  assert.ok(panel.nodes().some((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('first failed')),
    'Le premier échec de trace doit insérer un alert')

  const stale = button.props.onClick()
  assert.equal(panel.trace().loading, true, 'La nouvelle tentative après échec doit effacer l’ancienne erreur et afficher le loading')
  const latest = button.props.onClick()
  latestRetry.resolve(raceResponse({ text: '#9 Nouvel essai réussi', traces: [{ number: '9', repo: 'a/b', verdict: 'Réussite' }] }))
  await latest
  assert.equal(panel.trace().text, '#9 Nouvel essai réussi')

  staleRetry.resolve(raceResponse({ error: 'stale failed' }, 500))
  await stale
  assert.equal(panel.trace().text, '#9 Nouvel essai réussi', 'L’ancienne erreur ne doit pas réécraser le succès le plus récent')
  assert.equal(panel.trace().error, undefined)
  assert.equal(panel.nodes().filter((node) => node.props && node.props.role === 'alert' && /first failed|stale failed/.test(a11yText(node))).length, 0,
    'Après rétablissement de la trace, l’ancien alert doit être retiré')
})

function notificationPanel() {
  const box = (id, patch) => watcher('groupe/projet', { id: 'repo:groupe/projet#' + id, sessionId: id,
    createdAt: '2026-12-01T10:00:00Z', kind: 'repository', actionRevision: id.repeat(64),
    repositoryRule: { preset: 'all', families: ['issues'], delivery: 'inbox' },
    repositoryStatus: { unread: 1, notifications: [{ notificationId: id.repeat(64),
      action: 'created', family: 'issues', title: 'Confidentiel ' + id, at: '2026-12-12T10:00:00Z' }] }, ...patch })
  let next
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: async (url, init) => {
      assert.notEqual(init?.method, 'POST')
      return new URL(url, 'http://fixture.local').pathname.endsWith('/state') ? next : raceResponse({ ok: true })
    },
  })
  const load = async (rows, code = 200) => {
    next = raceResponse({ watchers: rows }, code)
    await panel.button(code === 200 && panel.snap().error ? 'Réessayer' : 'Actualiser').props.onClick()
    return panel.nodes().filter(n => n.type === 'details' && n.props.className?.includes('sa-inbox'))
  }
  return { load, box, panel }
}

test('Notifications · signaler un accès interrompu même sans liste, puis effacer le message à la reprise', async () => {
  const { load, box, panel } = notificationPanel()
  const summary = () => panel.nodes().filter(n => n.type === 'summary').map(a11yText).join(' ')
  const warnings = () => panel.nodes().filter(n => n.props?.role === 'status' && /Certaines alertes peuvent manquer/.test(a11yText(n)))
  for (const [status, httpStatus, expected] of [
    ['deferred', 429, /Quota atteint/], ['deferred', 403, /Quota atteint/], ['deferred', undefined, /Quota atteint/],
    ['forbidden', 401, /Connexion refusée/], ['forbidden', 403, /Accès refusé/],
    ['unavailable', 404, /Source indisponible/], ['unavailable', 503, /Source indisponible/],
  ]) {
    const source = { key: 'issue', label: 'Tickets', status, httpStatus }
    const blocked = box('a', { repositoryStatus: { sources: [source], coverage: { issues: { status: 'partial' } } } })
    assert.equal((await load([blocked])).length, 0)
    assert.match(summary(), expected)
    assert.equal(warnings().length, 1)
    assert.doesNotMatch(a11yText(warnings()[0]), /Confidentiel|[0-9]/)
    assert.match(a11yText(warnings()[0]), /github\.com\/groupe\/projet/)
    const wake = box('a', { ...blocked, repositoryRule: { families: ['issues'], delivery: 'notify' } })
    await load([wake])
    assert.ok(!panel.nodes().some(n => n.type === '#text' && n.text.includes('Pour essayer, cliquez sur')))
    assert.equal(warnings().length, 0)
    assert.equal((await load([blocked, box('b')])).length, 1)
    assert.equal(warnings().length, 1)
    await load([box('a', { repositoryStatus: { sources: [{ ...source, status: 'active', httpStatus: 200 }] } })])
    assert.equal(warnings().length, 0)
  }
})

test('Couverture · priorité aux droits, conserver les périodes et distinguer une limite ordinaire', async () => {
  const { load, box, panel } = notificationPanel()
  const quota = { key: 'issue', status: 'deferred', httpStatus: 429 }
  const denied = { key: 'pull', status: 'forbidden', httpStatus: 403 }
  const problem = box('a', { repositoryRule: { families: ['reviews', 'issues'], delivery: 'observe' },
    repositoryStatus: { sources: [quota, denied], coverageGaps: [{ from: null, to: '2026-12-18T10:00:00Z' }] } })
  const limited = box('b', { repositoryStatus: { sources: [{ key: 'issue', status: 'partial' }],
    coverage: { issues: { status: 'partial' } } } })
  await load([problem, limited])
  const summaries = panel.nodes().filter(n => n.type === 'summary').map(a11yText).join(' ')
  assert.match(summaries, /Accès refusé.*[Pp]ériodes à vérifier/)
  assert.match(summaries, /Couverture partielle · voir les limites/)
  assert.ok(!panel.nodes().some(n => n.type === '#text' && n.text.includes('Certaines alertes peuvent manquer')))
  assert.ok(panel.button('Avec incidents uniquement (1)'))
})

test('Incidents · sélectionner uniquement les suivis interrompus et retirer les alertes hors filtre', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const watchers = ['deferred', 'forbidden', 'unavailable', 'active', 'partial', 'pending'].map((status, i) =>
    watcher('equipe/depot' + i, { id: 'suivi' + i, kind: 'repository',
      repositoryRule: { families: ['issues'], delivery: 'inbox' }, repositoryStatus: { sources: [{ key: 'issue', status }] } }))
  const queue = deskQueue({ body: { watchers, credentials: {} } })
  queue[17] = true
  const nodes = walk(render(desk, queue))
  const filter = nodes.find(n => n.type === 'button' && a11yText(n).includes('Avec incidents uniquement (3)'))
  assert.equal(filter?.props['aria-pressed'], true)
  assert.match(filter.props.className, /sa-incident-filter/)
  const rows = nodes.filter(n => n.props?.className === 'dt-open').map(n => a11yText(n))
  assert.deepEqual(rows, ['equipe/depot0', 'equipe/depot1', 'equipe/depot2'])
  const byRepo = nodes.filter(n => n.props?.className === 'dt-row' && walk(n).some(c => c.props?.className === 'dt-textlink dt-row-name'))
  assert.equal(byRepo.length, 3)
  for (const [i, message] of ['Quota atteint', 'Accès refusé', 'Source indisponible'].entries()) {
    const row = byRepo.find(r => a11yText(r).includes('equipe/depot' + i))
    assert.ok(a11yText(row).includes(message), message)
    assert.ok(walk(row).some(c => c.props?.className === 'dt-state-dot' && c.props['data-state'] === 'warning'))
  }
  assert.equal(nodes.filter(n => n.props?.role === 'status' && /Certaines alertes peuvent manquer/.test(a11yText(n))).length, 1)
  const warning = nodes.find(n => n.props?.role === 'status' && /Certaines alertes peuvent manquer/.test(a11yText(n)))
  assert.match(a11yText(warning), /depot0.*depot1.*depot2/)
  assert.doesNotMatch(a11yText(warning), /depot[345]/)
  queue[17] = false
  queue[10] = 'equipe/depot3'
  const filtered = walk(render(desk, queue))
  assert.ok(filtered.some(n => n.props?.className === 'dt-open' && a11yText(n) === 'equipe/depot3'))
  assert.ok(filtered.some(c => c.props?.className === 'dt-state-dot' && c.props['data-state'] === 'done'))
  assert.ok(!filtered.some(c => c.props?.className === 'dt-state-dot' && c.props['data-state'] === 'warning'))
  assert.ok(!filtered.some(n => n.type === '#text' && n.text.includes('Certaines alertes peuvent manquer')))
})

test('Notifications · restaurer uniquement le groupe ouvert avant un quota, même en cas de tri', async () => {
  const { load, box, panel } = notificationPanel()
  for (const [status, reason] of [[429, null], [403, null], [null, 'ratelimit']]) {
    const [opened, closed] = await load([box('a'), box('b')])
    opened.props.onToggle({ currentTarget: { open: true } })
    assert.ok(!closed.props.open)
    const hidden = { deferReason: reason, repositoryStatus: {
      sources: status ? [{ key: 'issue', status: 'deferred', httpStatus: status }] : [] } }
    const [other] = await load([box('b'), box('a', hidden)])
    assert.ok(!other.props.open)
    assert.ok(!panel.nodes().some(n => n.type === '#text' && n.text.includes('Confidentiel a')))
    const [second, first] = await load([box('b'), box('a')])
    assert.equal(first.props.open, true)
    assert.ok(!second.props.open)
    first.props.onToggle({ currentTarget: { open: false } })
    await load([box('a', hidden)])
    assert.ok(!(await load([box('a')]))[0].props.open)
  }
})

test('Notifications · une révocation, une boîte vide, une autre cible ou une suppression oublie l’ouverture', async () => {
  const { load, box } = notificationPanel()
  for (const [rows, status] of [
    [[], 401], [[], 403], [[], 200], [[box('a', { repositoryStatus: {} })], 200],
    [[box('a', { actionRevision: 'c'.repeat(64) })], 200],
    [[box('a', { needsReauth: true, deferReason: 'ratelimit', repositoryStatus: {} })], 200],
    [[box('a', { deferReason: 'ratelimit', repositoryStatus: { sources: [{ status: 'forbidden', httpStatus: 403 }] } })], 200],
    [[box('a', { repositoryStatus: { sources: [{ status: 'unavailable', httpStatus: 404 }] } })], 200],
  ]) {
    const [opened] = await load([box('a')])
    opened.props.onToggle({ currentTarget: { open: true } })
    for (const group of await load(rows, status)) assert.ok(!group.props.open)
    opened.props.onToggle({ currentTarget: { open: true, isConnected: false } })
    assert.ok(!(await load([box('a')]))[0].props.open)
  }
})

test('Panneau · une liste ancienne reste consultable, les actions attendent le retour du serveur', async () => {
  const posts = []
  const row = watcher('ancien/depot', { actionRevision: 'a'.repeat(64), createdAt: '2026-12-01T10:00:00Z' })
  const values = [raceResponse({ watchers: [row] }, 200, '"bon"'), raceResponse({}, 500),
    raceResponse(null, 304, '"bon"'), raceResponse({ watchers: [row] })]
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: async (url, init) => {
      if (init?.method === 'POST') posts.push(JSON.parse(init.body))
      return new URL(url, 'http://fixture.local').pathname.endsWith('/state') ? values.shift() : raceResponse({ ok: true })
    },
  })
  await panel.button('Actualiser').props.onClick()
  const old = panel.button('Suspendre')
  await panel.button('Actualiser').props.onClick()
  assert.equal(await old.props.onClick(), false)
  assert.equal(panel.snap().body.watchers[0].repo, 'ancien/depot')
  assert.ok(panel.nodes().some(n => n.props?.['aria-label'] === 'Voir les réglages · ancien/depot'))
  assert.ok(!panel.nodes().some(n => n.type === '#text' && n.text.includes('Pour essayer, cliquez sur')))
  for (const name of ['Suspendre', 'Supprimer', 'Vérifier maintenant']) assert.equal(panel.button(name).props.disabled, true, name)
  assert.deepEqual(posts, [])
  await panel.button('Réessayer').props.onClick()
  assert.ok(!panel.button('Suspendre').props.disabled)
  assert.equal(await panel.button('Suspendre').props.onClick(), true)
  assert.deepEqual(posts.map(p => [p.action, p.expectedActionRevision]), [['pause', row.actionRevision]])
})

test('/state 200→500→304 : avec un snapshot déjà présent, le 304 le plus récent est un succès, l’ancienne erreur de lecture doit être effacée', async () => {
  const requests = []
  let attempt = 0
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: (url, init) => {
      if (!new URL(url, 'http://fixture.local').pathname.endsWith('/state')) return Promise.resolve(raceResponse({ ok: true }))
      attempt += 1
      requests.push({ url, etag: init?.headers?.['if-none-match'] || null })
      if (attempt === 1) return Promise.resolve(raceResponse({ watchers: [watcher('new/state')], marker: 'fresh' }, 200, 'W/"v1"'))
      if (attempt === 2) return Promise.resolve(raceResponse({ error: 'temporary failure' }, 500))
      return Promise.resolve(raceResponse(null, 304, 'W/"v1"'))
    },
  })

  const refresh = panel.button('Actualiser')
  await refresh.props.onClick()
  assert.equal(panel.snap().body.marker, 'fresh')
  assert.equal(panel.snap().error, null)

  await refresh.props.onClick()
  assert.equal(panel.snap().body.marker, 'fresh', 'Un 500 doit conserver le snapshot déjà rendu')
  assert.equal(panel.snap().error, 'temporary failure')
  assert.ok(panel.nodes().some((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('temporary failure')),
    'stale+500 doit avoir un alert indépendant')
  assert.ok(panel.nodes().some(node => node.props?.role === 'alert' && a11yText(node).includes('dernière lecture réussie')))

  // Re-rendre après la mise en cache de la réponse 200 ; le troisième coup porte sur la branche de sortie anticipée 304.
  const retry = panel.button('Réessayer')
  await retry.props.onClick()
  assert.equal(panel.snap().body.marker, 'fresh')
  assert.equal(panel.snap().error, null, 'Un 304 avec snapshot est la relecture réussie la plus récente, l’ancienne erreur du 500 ne doit pas rester')
  assert.equal(panel.snap().loading, false)
  assert.ok(!panel.nodes().some(node => node.type === '#text' && node.text.includes('dernière lecture réussie')))
  assert.equal(panel.nodes().filter((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('temporary failure')).length, 0,
    'Après rétablissement par 304, l’alert de lecture doit être retiré')
  assert.deepEqual(requests.map((request) => request.etag), [null, 'W/"v1"', 'W/"v1"'])
})

test('Deux panneaux de la même session gardent chacun la version de leur propre affichage', async () => {
  const calls = []
  let current = '"a"'
  const client = loadClient({ fetch: async (url, init) => {
    if (!url.includes('/state')) return raceResponse({ ok: true })
    const tag = init.headers['if-none-match'] || null
    calls.push(tag)
    if (tag === current) return raceResponse(null, 304, current)
    return raceResponse({ watchers: [], version: current }, 200, current)
  } })
  const desk = client.registrations.find(r => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const refresh = () => {
    const tree = client.render(desk, deskQueue({ loading: true, error: null, body: null }), { sessionId: 'session' })
    return walk(tree).find(n => typeof n.props?.onClick === 'function'
      && walk(n).some(t => t.type === '#text' && t.text === 'Actualiser')).props.onClick
  }
  const first = refresh()
  assert.equal((await first()).version, '"a"')
  current = '"b"'
  const second = refresh()
  assert.equal((await second()).version, '"b"')
  assert.equal((await first()).version, '"b"')
  assert.equal((await second()).notModified, true)
  assert.deepEqual(calls, [null, '"a"', '"a"', '"b"'])
})

test('Deux réponses croisées ne séparent pas le contenu affiché de son ETag', async () => {
  const slow = raceDeferred()
  const requests = []
  const visible = raceSnapshot().body
  const hidden = { ...visible, watchers: [] }
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: async (url, init) => {
      if (!url.includes('/state')) return raceResponse({ ok: true })
      const tag = init.headers['if-none-match'] || null
      requests.push(tag)
      if (requests.length === 1) return slow.promise
      if (requests.length === 2) return raceResponse(visible, 200, '"ancien"')
      return tag === '"actuel"' ? raceResponse(null, 304, tag) : raceResponse(hidden, 200, '"actuel"')
    },
  })
  const refresh = () => panel.button('Actualiser').props.onClick()
  const first = refresh()
  await refresh()
  slow.resolve(raceResponse(hidden, 200, '"actuel"'))
  await first
  assert.equal(panel.snap().body.watchers.length, 1)
  await refresh()
  assert.equal(requests.at(-1), '"ancien"')
  assert.equal(panel.snap().body.watchers.length, 0)
  await refresh()
  assert.equal(requests.at(-1), '"actuel"')
  assert.equal(panel.snap().body.watchers.length, 0)
})

for (const status of [401, 403]) {
  test('Un refus HTTP ' + status + ' retire les données et le cache du panneau jusqu’à la prochaine lecture valide', async () => {
    const requests = []
    const visible = raceSnapshot().body
    const panel = loadStatefulPanel({
      queue: deskQueue({ loading: true, error: null, body: null }),
      fetch: async (url, init) => {
        if (!url.includes('/state')) return raceResponse({ ok: true })
        requests.push(init.headers['if-none-match'] || null)
        if (requests.length === 1) return raceResponse(visible, 200, '"ancien"')
        if (requests.length === 2) return { status, text: async () => { throw new Error('Détail privé') } }
        if (requests.length === 3) return raceResponse({}, 500)
        return raceResponse({ ...visible, watchers: [] }, 200, '"nouveau"')
      },
    })
    await panel.button('Actualiser').props.onClick()
    const mentionsRepo = () => panel.nodes().some(n => n.type === '#text' && n.text.includes('a/b'))
    assert.ok(mentionsRepo())
    await panel.button('Actualiser').props.onClick()
    assert.equal(panel.snap().body, null)
    assert.equal(mentionsRepo(), false)
    assert.match(panel.snap().error, /DSH/)
    assert.doesNotMatch(panel.snap().error, /Détail privé/)
    await panel.button('Réessayer').props.onClick()
    assert.equal(panel.snap().body, null)
    await panel.button('Réessayer').props.onClick()
    assert.deepEqual(requests, [null, '"ancien"', null, null])
    assert.equal(panel.snap().error, null)
    assert.equal(panel.snap().body.watchers.length, 0)
  })
}

test('Une réponse sans ETag efface le précédent et deux réponses 304 sans corps arrêtent la relance', async () => {
  const requests = []
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: async (url, init) => {
      if (!url.includes('/state')) return raceResponse({ ok: true })
      requests.push(init.headers['if-none-match'] || null)
      if (requests.length === 1) return raceResponse(raceSnapshot().body, 200, '"ancien"')
      if (requests.length === 2) return raceResponse(null)
      if (requests.length < 5) return raceResponse(null, 304, '"absent"')
      return raceResponse(raceSnapshot().body)
    },
  })
  const refresh = () => panel.button('Actualiser').props.onClick()
  await refresh()
  await refresh()
  await refresh()
  assert.deepEqual(requests, [null, '"ancien"', null, null])
  assert.match(panel.snap().error, /DSH/)
  assert.equal(panel.snap().body, null)
  await refresh()
  assert.equal(panel.snap().error, null)
})

test('#107 : une lecture de /state interrompue conserve le dernier corps valide et ne fait pas avancer l’ETag', async () => {
  // Issue #107 : le panneau reçoit le corps A avec son ETag a, puis une réponse portant
  // l’ETag b dont la lecture est interrompue. L’ancien code écrivait l’ETag avant de lire
  // le corps : la requête conditionnelle suivante obtenait 304, le panneau gardait A en
  // croyant être à jour, et le serveur n’avait plus raison de renvoyer B.
  const requests = []
  let phase = 'fresh'
  const bodyA = { sessionGoal: null, credentials: {}, watchers: [], marker: 'A' }
  const bodyB = { sessionGoal: null, credentials: {}, watchers: [], marker: 'B' }
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: (url, init) => {
      const parsed = new URL(url, 'http://fixture.local')
      if (!parsed.pathname.endsWith('/state')) return Promise.resolve(raceResponse({ ok: true }))
      const etag = (init && init.headers && init.headers['if-none-match']) || null
      requests.push(etag)
      if (phase === 'fresh') return Promise.resolve(raceResponse(bodyA, 200, 'W/"a"'))
      if (phase === 'broken') {
        // 200 + nouvel ETag, mais la lecture du corps est interrompue en route.
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: (name) => (String(name).toLowerCase() === 'etag' ? 'W/"b"' : null) },
          text: () => Promise.reject(new Error('read interrupted')),
        })
      }
      if (etag === 'W/"b"') return Promise.resolve(raceResponse(null, 304, 'W/"b"'))
      return Promise.resolve(raceResponse(bodyB, 200, 'W/"b"'))
    },
  })
  const refresh = () => panel.button('Actualiser').props.onClick()

  await refresh()
  assert.equal(panel.snap().body.marker, 'A')
  assert.deepEqual(requests, [null], 'la première lecture ne porte aucun en-tête conditionnel')

  phase = 'broken'
  await refresh()
  assert.equal(panel.snap().body.marker, 'A', 'une lecture interrompue ne doit pas effacer le dernier corps valide')
  assert.ok(panel.snap().error, 'une lecture interrompue doit être une erreur visible (pas un état vide)')

  phase = 'recovered'
  await refresh()
  assert.equal(requests.at(-1), 'W/"a"', 'un corps jamais validé ne doit pas faire avancer l’ETag')
  assert.equal(panel.snap().body.marker, 'B', 'la requête suivante doit pouvoir récupérer B')
  assert.equal(panel.snap().error, null)

  await refresh()
  assert.equal(requests.at(-1), 'W/"b"')
  assert.equal(panel.snap().body.marker, 'B', 'une vraie 304 doit pouvoir réutiliser le corps validé B')
  assert.equal(panel.snap().error, null)
})

test('#107 : un JSON invalide sur /state est une lecture échouée, pas un état vide', async () => {
  const requests = []
  let phase = 'fresh'
  const bodyA = { sessionGoal: null, credentials: {}, watchers: [], marker: 'A' }
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: (url, init) => {
      const parsed = new URL(url, 'http://fixture.local')
      if (!parsed.pathname.endsWith('/state')) return Promise.resolve(raceResponse({ ok: true }))
      const etag = (init && init.headers && init.headers['if-none-match']) || null
      requests.push(etag)
      if (phase === 'fresh') return Promise.resolve(raceResponse(bodyA, 200, 'W/"a"'))
      if (phase === 'broken') {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: (name) => (String(name).toLowerCase() === 'etag' ? 'W/"b"' : null) },
          text: async () => '{"watchers": [ tronqué',
        })
      }
      return Promise.resolve(raceResponse(bodyA, 200, 'W/"a"'))
    },
  })
  const refresh = () => panel.button('Actualiser').props.onClick()
  await refresh()
  assert.equal(panel.snap().body.marker, 'A')

  phase = 'broken'
  await refresh()
  assert.equal(panel.snap().body.marker, 'A', 'un JSON invalide ne doit pas remplacer le dernier corps valide')
  assert.ok(panel.snap().error, 'un JSON invalide doit être un échec de lecture visible')

  phase = 'recovered'
  await refresh()
  assert.equal(requests.at(-1), 'W/"a"', 'un JSON invalide ne doit pas faire avancer l’ETag')
  assert.equal(panel.snap().body.marker, 'A')
  assert.equal(panel.snap().error, null)
})

test('/state en concurrence : un ancien échec ne doit pas écraser le succès 200 plus récent ni la résolution d’erreur', async () => {
  const older = raceDeferred()
  const newer = raceDeferred()
  const initial = raceSnapshot()
  initial.error = 'previous failure'
  const panel = loadStatefulPanel({
    queue: deskQueue(initial),
    fetch: (url) => new URL(url, 'http://fixture.local').pathname.endsWith('/state')
      ? panelRequests.shift().promise
      : Promise.resolve(raceResponse({ ok: true })),
  })
  const panelRequests = [older, newer]
  const refresh = panel.button('Actualiser')
  const oldRequest = refresh.props.onClick()
  const newRequest = refresh.props.onClick()

  newer.resolve(raceResponse({ watchers: [watcher('new/state')], marker: 'newest' }))
  await newRequest
  assert.equal(panel.snap().body.marker, 'newest')
  assert.equal(panel.snap().error, null, 'Le 200 le plus récent doit effacer l’ancienne erreur antérieure à la requête')

  older.resolve(raceResponse({ error: 'stale failure' }, 500))
  await oldRequest
  assert.equal(panel.snap().body.marker, 'newest')
  assert.equal(panel.snap().error, null, 'Un ancien échec ne doit pas réécrire l’erreur')
})

test('N1 : quand la relecture de sauvegarde est doublée par une nouvelle requête de rafraîchissement, attendre le snapshot le plus récent, sans faux rapport d’échec de relecture', async () => {
  // Séquence réelle de la revue finale N1 : POST réussi → run() émet la relecture GET#1 → l’utilisateur clique « Actualiser » (rafraîchir) → GET#2 (nouveau numéro)
  // → GET#1 revient le premier, jugé ancien par loadSeqRef et jeté → run() reçoit null et rapporte à tort « échec de relecture, réessayez ».
  // Sémantique correcte : être doublé n’est pas un échec, attendre le résultat du plus récent ; POST200+GET500 doit toujours faire une erreur (voir le cas suivant).
  for (const scenario of [
    { label: 'Enregistrer l’objectif', success: 'Objectif de la session enregistré', section: 'goal', setup: (queue) => { queue[5] = 'Nouvel objectif'; queue[6] = true } },
    { label: 'Enregistrer les identifiants', success: 'Identifiants enregistrés', section: 'creds', setup: (queue) => { queue[4] = 'github-secret' } },
  ]) {
    const post = raceDeferred()
    const reads = []
    const queue = deskQueue(raceSnapshot(), null, {}, 'settings')
    queue[14] = scenario.section
    scenario.setup(queue)
    const panel = loadStatefulPanel({
      queue,
      fetch: (url, init) => {
        if (init && init.method === 'POST') return post.promise
        if (!new URL(url, 'http://fixture.local').pathname.endsWith('/state')) return Promise.resolve(raceResponse({ ok: true }))
        // Ne bloquer que les deux premières lectures ; avant la correction, un appel de trop partait (la relecture de la branche d’échec) — lui donner un résultat immédiat pour que le cas échoue proprement
        if (reads.length >= 2) return Promise.resolve(raceResponse({ watchers: [watcher('a/b')] }))
        const read = raceDeferred()
        reads.push(read)
        return read.promise
      },
    })

    const saved = panel.button(scenario.label).props.onClick()
    assert.equal(reads.length, 0, scenario.label + ' : avant le retour du POST, pas de relecture')
    post.resolve(raceResponse({ ok: true }))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(reads.length, 1, scenario.label + ' : après succès du POST, une relecture est obligatoire')

    const refreshed = panel.button('Actualiser').props.onClick()
    assert.equal(reads.length, 2, scenario.label + ' : la relecture de sauvegarde et le rafraîchissement doivent être concurrents')

    // La sauvegarde (ancien numéro) revient la première : les données ont en réalité réussi, mais elle tombe dans la branche « doublée »
    reads[0].resolve(raceResponse({ watchers: [watcher('a/b')] }))
    await new Promise((resolve) => setImmediate(resolve))
    // La plus récente (rafraîchissement) revient après : la sauvegarde doit l’attendre et la traiter comme un succès
    reads[1].resolve(raceResponse({ watchers: [watcher('a/b')] }))
    assert.equal(await saved, true, scenario.label + ' : être doublé n’est pas un échec, la sauvegarde doit renvoyer le succès')
    await refreshed

    const text = panel.nodes().filter((node) => node.type === '#text').map((node) => node.text).join(' | ')
    assert.ok(text.includes(scenario.success), scenario.label + ' : le Toast de succès doit passer : ' + text.slice(0, 300))
    assert.ok(!text.includes('relecture a échoué'), scenario.label + ' : l’invite rouge d’échec de relecture ne doit pas apparaître : ' + text.slice(0, 300))
  }
})

test('#29 : le champ GitLab des identifiants existe et sa ligne d\'état suit credentials.gitlabToken', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: { token: 'none', sshKeyPath: 'none', gitlabToken: 'configured' }, watchers: [] },
  }
  const queue = deskQueue(snap, null, {}, 'settings')
  queue[14] = 'creds'
  const nodes = walk(render(desk, queue))
  const text = nodes.filter((n) => typeof n.text === 'string').map((n) => n.text).join(' | ')
  assert.ok(text.includes('Jeton GitLab'), 'la ligne d\'état GitLab doit exister : ' + text.slice(0, 300))
  assert.ok(text.includes('En place'), 'jeton configuré → « En place »')
  const gitlabInput = nodes.find((n) => n.type === 'input' && String(n.props.placeholder || '').includes('glpat'))
  assert.ok(gitlabInput, 'un champ de saisie GitLab (placeholder glpat-…) doit exister')
})

test('#29 : la sauvegarde envoie gitlabToken ; un champ vide n\'efface rien (T24 M3)', async () => {
  // Cas 1 : champ GitLab rempli seul → POST avec gitlabToken, sans token/ghConfigDir.
  const posts = []
  const queue = deskQueue(raceSnapshot(), null, {}, 'settings')
  queue[14] = 'creds'
  const panel = loadStatefulPanel({
    queue,
    fetch: async (url, init) => {
      if (init && init.method === 'POST') posts.push(JSON.parse(init.body))
      return raceResponse({ ok: true })
    },
  })
  const gitlabInput = panel.nodes().find((n) => n.type === 'input' && String(n.props.placeholder || '').includes('glpat'))
  assert.ok(gitlabInput, 'champ GitLab présent')
  gitlabInput.props.onChange({ target: { value: 'glpat-testtesttesttest1234' } })
  await panel.button('Enregistrer les identifiants').props.onClick()
  assert.equal(posts.length, 1, 'un POST /credentials')
  assert.equal(posts[0].gitlabToken, 'glpat-testtesttesttest1234', 'gitlabToken porte la valeur saisie')
  assert.equal(posts[0].token, undefined, 'les autres champs vides ne partent pas')
  assert.equal(posts[0].ghConfigDir, undefined, 'ghConfigDir vide ne part pas (T24 M3)')

  // Cas 2 : champ GitLab vide, token GitHub rempli → pas de gitlabToken dans le payload.
  const posts2 = []
  const queue2 = deskQueue(raceSnapshot(), null, {}, 'settings')
  queue2[14] = 'creds'
  const panel2 = loadStatefulPanel({
    queue: queue2,
    fetch: async (url, init) => {
      if (init && init.method === 'POST') posts2.push(JSON.parse(init.body))
      return raceResponse({ ok: true })
    },
  })
  const tokenInput = panel2.nodes().find((n) => n.type === 'input' && String(n.props.placeholder || '').includes('ghp_'))
  assert.ok(tokenInput, 'champ token GitHub présent')
  tokenInput.props.onChange({ target: { value: 'ghp_testtesttesttest1234' } })
  await panel2.button('Enregistrer les identifiants').props.onClick()
  assert.equal(posts2.length, 1, 'un POST /credentials')
  assert.equal(posts2[0].token, 'ghp_testtesttesttest1234')
  assert.equal(posts2[0].gitlabToken, undefined, 'champ GitLab vide → pas de gitlabToken (pas d\'effacement accidentel)')
})

test('N3 : les ETag des requêtes conditionnelles sont séparés par portée, le /state de l’anneau ne doit pas déborder vers le panneau de session, deux sessions ne se réutilisent pas mutuellement', async () => {
  // Revue finale N3 : le stateEtag au niveau module est partagé entre Orbit (/state global) et le panneau principal (/state?sessionId=…) ;
  // l’etag serveur étant évalué sur tout le body, les deux portées ne peuvent pas correspondre → la requête conditionnelle du panneau ne touchait jamais le 304.
  const etags = {
    '/session-superagent/state?scope=global': 'W/"global-1"',
    '/session-superagent/state?sessionId=s1': 'W/"s1-1"',
    '/session-superagent/state?sessionId=s2': 'W/"s2-1"',
  }
  const calls = []
  const client = loadClient({
    fetch: async (url, init) => {
      const parsed = new URL(url, 'http://fixture.local')
      // Le client écrit aussi des sondes client-note (sans rapport avec l’etag) — ne pas les mélanger dans les affirmations de portée
      if (!parsed.pathname.endsWith('/state')) {
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }
      }
      const scope = parsed.pathname + parsed.search
      const etag = (init && init.headers && init.headers['if-none-match']) || null
      calls.push({ scope, etag })
      const current = etags[scope]
      assert.ok(current, 'Portée /state inattendue : ' + scope)
      if (etag && etag === current) {
        return { ok: false, status: 304, headers: { get: () => current }, text: async () => '' }
      }
      return { ok: true, status: 200, headers: { get: () => current }, text: async () => JSON.stringify({ watchers: [] }) }
    },
  })
  const globalDesk = client.registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const sessionDesk = client.registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab' && r.opts.key === 'dsh-session-superagent/session')
  const snapshot = { loading: false, error: null, body: { sessionGoal: null, sessionTitle: 'x', credentials: {}, watchers: [] } }
  const refreshOf = (props) => {
    const desk = props && props.sessionId ? sessionDesk : globalDesk
    const nodes = walk(client.render(desk, deskQueue(snapshot), props))
    const found = nodes.find((node) => node.props && typeof node.props.onClick === 'function'
      && walk(node).some((child) => child.type === '#text' && child.text === 'Actualiser'))
    assert.ok(found, 'Le bouton de rafraîchissement est introuvable dans le panneau')
    return found.props.onClick
  }

  // 1) Portée de l’anneau (sans sessionId) : l’ancien comportement est conservé — son propre etag peut toucher le 304
  await refreshOf({})()
  assert.equal(calls.at(-1).etag, null, 'Le premier tirage n’emporte pas d’en-têtes conditionnels')
  const globalRetry = await refreshOf({})()
  assert.equal(calls.at(-1).etag, 'W/"global-1"', 'Ancien comportement sans sessionId : la même portée réutilise son propre etag')
  assert.equal(Boolean(globalRetry && globalRetry.notModified), true, 'La deuxième dans la même portée doit toucher le 304')

  // 2) Panneau de session : ne doit pas réutiliser l’etag de l’anneau (sinon il ne toucherait jamais le 304)
  await refreshOf({ sessionId: 's1' })()
  assert.equal(calls.at(-1).etag, null, 'Le panneau de session ne doit pas porter l’etag de la portée de l’anneau')

  // 3) Deuxième fois dans la même session : avec son propre etag → 304, et sans produire de nouveau body
  client.resetStateCalls()
  const s1Retry = await refreshOf({ sessionId: 's1' })()
  assert.equal(calls.at(-1).etag, 'W/"s1-1"', 'La même session doit réutiliser son propre etag')
  assert.equal(Boolean(s1Retry && s1Retry.notModified), true, 'La deuxième fois dans la même session doit toucher le 304')
  const snapCalls = client.stateCalls().filter((call) => call.index === 0)
  assert.ok(snapCalls.length === 0 || snapCalls.every((call) => call.next === snapshot),
    'Un 304 ne doit pas produire de nouveau body : ' + JSON.stringify(snapCalls))

  // 4) Une autre session : ne doit pas réutiliser l’etag de s1
  await refreshOf({ sessionId: 's2' })()
  assert.equal(calls.at(-1).etag, null, 'Deux sessions ne doivent pas réutiliser le même etag')

  // 5) La portée de l’anneau n’est pas affectée par le panneau de session
  const globalAgain = await refreshOf({})()
  assert.equal(calls.at(-1).etag, 'W/"global-1"')
  assert.equal(Boolean(globalAgain && globalAgain.notModified), true)

  assert.deepEqual(calls.map((call) => call.scope), [
    '/session-superagent/state?scope=global',
    '/session-superagent/state?scope=global',
    '/session-superagent/state?sessionId=s1',
    '/session-superagent/state?sessionId=s1',
    '/session-superagent/state?sessionId=s2',
    '/session-superagent/state?scope=global',
  ], 'Chaque requête doit rester dans sa propre portée')
})

test('W2 : « rouvert seulement » et « rouvert + erreur » comptent tous deux dans le nombre de problèmes et le filtre de problèmes ; les suivis sains restent exclus', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'x', credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [
        watcher('a/reopened', { id: 'a/reopened#s1', sessionId: 's1', lastReopened: 42 }),
        watcher('b/both', { id: 'b/both#s2', sessionId: 's2', lastReopened: 7, lastError: 'boom' }),
        watcher('c/healthy', { id: 'c/healthy#s3', sessionId: 's3' }),
      ],
    },
  }
  const textOf = (nodes) => nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  const allText = textOf(walk(render(desk, deskQueue(snap))))
  assert.ok(allText.includes('3 incidents · 2 suivis concernés'), 'La construction des problèmes et le nombre de suivis concernés doivent être à la même échelle : ' + allText.slice(0, 500))
  assert.ok(allText.includes('Avec incidents uniquement (2)'), 'Le compteur du filtre de problèmes doit inclure les suivis seulement rouverts')
  assert.ok(allText.includes('a/reopened #42 a été rouvert'), 'Un suivi rouvert doit quand même être affiché dans la zone de problèmes')

  const queue = deskQueue(snap)
  queue[17] = true
  const nodes = walk(render(desk, queue))
  const rows = nodes.filter((n) => n.type === 'button' && String(n.props.className || '').includes('dt-open'))
    .map((n) => String(n.props.children)).sort()
  assert.deepEqual(rows, ['a/reopened', 'b/both'], 'Le filtre de problèmes doit laisser « seulement rouvert » et « rouvert+erreur », et retirer les suivis sains')
})

test('W5 : les événements d’exécution, tous suivis confondus, sont en ordre chronologique inverse ; seuls les 20 plus récents globaux sont rendus, avec la source', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const repos = ['a/one', 'b/two', 'c/three', 'd/four']
  const base = Date.parse('2026-11-06T00:00:00.000Z')
  const watchers = repos.map((repo, watcherIndex) => watcher(repo, {
    id: repo + '#s' + watcherIndex,
    sessionId: 'session-source-' + watcherIndex,
    events: Array.from({ length: 6 }, (_, eventIndex) => ({
      at: new Date(base + (eventIndex * 4 + watcherIndex) * 1000).toISOString(),
      kind: 'poll', number: watcherIndex * 10 + eventIndex,
      text: 'event-' + watcherIndex + '-' + eventIndex,
    })),
  }))
  const expected = watchers.flatMap((w) => w.events.map((event) => ({ watcher: w, event })))
    .sort((a, b) => String(b.event.at).localeCompare(String(a.event.at))).slice(0, 20)
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: { token: 'configured' }, watchers },
  }
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  const timeline = nodes.find((n) => n.type === 'ol' && n.props.className === 'dt-timeline')
  assert.ok(timeline, 'La chronologie des événements d’exécution manque')
  const items = timeline.props.children.filter((n) => n.type === 'li')
  assert.equal(items.length, 20, 'Si le titre promet les 20 derniers, les 24 (4×6) ne doivent pas tous être rendus')
  const texts = items.map((item) => walk(item).filter((n) => n.type === '#text').map((n) => n.text).join(' | '))
  expected.forEach(({ watcher: w, event }, index) => {
    assert.ok(texts[index].includes(event.text), 'L’entrée ' + index + ' devrait être ' + event.text + ' ; obtenu : ' + texts[index])
    assert.ok(texts[index].includes(w.repo), 'Les événements d’exécution doivent afficher le repo')
    assert.ok(texts[index].includes('source-' + watcherIndexFor(w, watchers)), 'Les événements d’exécution doivent afficher la session : ' + texts[index])
    const [clock] = walk(items[index]).filter(n => n.type === 'time')
    assert.equal(clock.props.dateTime, event.at)
    assert.equal(clock.props.title, a11yText(clock))
    const date = new Date(event.at)
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
    assert.ok(texts[index].includes(time), 'Les événements d’exécution doivent afficher l’heure locale complète')
  })

  const empty = { ...snap, body: { ...snap.body, watchers: watchers.map((w) => ({ ...w, events: [] })) } }
  const emptyNodes = walk(render(desk, deskQueue(empty, null, {}, 'judge')))
  assert.equal(emptyNodes.filter((n) => n.type === 'ol' && n.props.className === 'dt-timeline').length, 0,
    'Avec des suivis mais zéro événement, l’ol vide ne doit pas être rendu')
  assert.ok(emptyNodes.some((n) => n.type === '#text' && n.text.includes('Aucun événement pour l’instant')), 'Zéro événement doit avoir un état vide clair')
})

function watcherIndexFor(target, watchers) {
  return watchers.findIndex((w) => w === target)
}

test('W7 : les clés des événements d’exécution d’un même repo avec plusieurs sessions sont uniques et contiennent session/repo/number/kind/time', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const at = '2026-11-06T08:00:00.000Z'
  const watchers = ['session-alpha', 'session-beta'].map((sessionId) => watcher('same/repo', {
    id: 'same/repo#' + sessionId, sessionId,
    events: [
      { at, kind: 'poll', number: 7, text: 'poll-' + sessionId },
      { at, kind: 'wake', number: 7, text: 'wake-' + sessionId },
    ],
  }))
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: { token: 'configured' }, watchers },
  }
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  const timeline = nodes.find((n) => n.type === 'ol' && n.props.className === 'dt-timeline')
  const items = timeline.props.children.filter((n) => n.type === 'li')
  assert.equal(new Set(items.map((item) => item.key)).size, items.length, 'Un même repo avec des sessions différentes ne doit pas réutiliser a/b-ev0')
  for (const item of items) {
    const text = walk(item).filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
    const w = watchers.find((candidate) => text.includes(candidate.sessionId.replace(/^session-/, '')))
    assert.ok(w, 'Le corps de l’événement doit permettre de localiser la session : ' + text)
    for (const part of [w.sessionId, w.repo, '7', at]) assert.ok(String(item.key).includes(part), 'À la key, il manque ' + part + ' : ' + item.key)
    assert.ok(String(item.key).includes(text.includes('wake-') ? 'wake' : 'poll'), 'La key doit contenir le kind de l’événement')
  }
})

test('W6 : les derniers éléments filtrés sont triés par heure globale ; le résumé et l’ouverture contiennent tous repo/session/numéro/cause/heure, sans collision de clés', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const base = Date.parse('2026-11-06T00:00:00.000Z')
  const definitions = [
    ['same/repo', 'session-alpha', [0, 5]],
    ['same/repo', 'session-beta', [1, 4]],
    ['other/repo', 'session-gamma', [2, 3]],
  ]
  const watchers = definitions.map(([repo, sessionId, offsets]) => watcher(repo, {
    id: repo + '#' + sessionId, sessionId,
    filteredLog: offsets.map((offset) => ({
      at: new Date(base + offset * 1000).toISOString(), number: 7,
      title: 'filtered-' + offset, reason: offset % 2 ? 'Robot' : 'Brouillon PR',
    })),
  }))
  const expected = watchers.flatMap((w) => w.filteredLog.map((entry) => ({ watcher: w, entry })))
    .sort((a, b) => String(b.entry.at).localeCompare(String(a.entry.at)))
  const snap = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'x', credentials: { token: 'configured' }, watchers },
  }
  const opened = walk(render(desk, [...deskQueue(snap), true]))
  const list = opened.find((n) => n.type === 'ul' && n.props.className === 'dt-plain-list'
    && n.props.children.some((item) => String(item.key).includes('filtered') || typeof item.props.children[0] === 'string' && item.props.children[0].startsWith('#')))
  assert.ok(list, 'Après ouverture, la liste des enregistrements de filtrage doit exister')
  const items = list.props.children.filter((n) => n.type === 'li')
  assert.equal(items.length, expected.length)
  assert.equal(new Set(items.map((item) => item.key)).size, items.length, 'Les clés de filtrage d’un même numéro à travers les sessions ne doivent pas se répéter')
  const texts = items.map((item) => walk(item).filter((n) => n.type === '#text').map((n) => n.text).join(' | '))
  expected.forEach(({ watcher: w, entry }, index) => {
    const session = w.sessionId.replace(/^session-/, '').slice(0, 8)
    for (const part of [w.repo, session, '#' + entry.number, entry.title, entry.reason, entry.at]) {
      assert.ok(texts[index].includes(part), 'À l’entrée ' + index + ', il manque ' + part + ' : ' + texts[index])
    }
    for (const part of [w.sessionId, w.repo, String(entry.number), 'filtered', entry.at]) {
      assert.ok(String(items[index].key).includes(part), 'À la clé de filtrage, il manque ' + part + ' : ' + items[index].key)
    }
    const times = walk(items[index]).filter((n) => n.type === 'time')
    assert.equal(times.length, 1, 'Chaque enregistrement de filtrage doit avoir un time sémantique')
    assert.equal(times[0].props.dateTime, entry.at)
  })
  const closed = walk(render(desk, deskQueue(snap)))
  const closedText = closed.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  assert.ok(closedText.includes('same/repo · session alpha'), 'Le résumé replié doit aussi prendre le plus récent globalement avec la source')
  assert.ok(!closedText.includes('[object Object]'), 'Les enregistrements structurés ne doivent pas fuir en [object Object]')
})

test('W8 : recherche / filtre sans recherche / état vide zéro suivi — voies distinctes ; le bouton de rétablissement efface réellement toutes les conditions', () => {
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snap = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'x', credentials: { token: 'configured' },
      watchers: [watcher('ok/one', {
        id: 'ok/one#s1', sessionId: 's1', repoAccess: { repo: 'ok/one', push: true, hasIssues: true },
      })],
    },
  }
  const textOf = (nodes) => nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  const clear = (nodes) => nodes.find((n) => n.type === 'button'
    && (n.props.children || []).filter((child) => typeof child === 'string').join('') === 'Effacer tous les filtres')
  for (const [name, index, value] of [['badge', 16, 'Lecture seule'], ['état', 18, 'error'], ['problème', 17, true]]) {
    const queue = deskQueue(snap)
    queue[index] = value
    const nodes = walk(render(desk, queue))
    const text = textOf(nodes)
    assert.ok(text.includes('Aucun suivi ne correspond aux filtres dans SuperAgent.'), name + ' : le filtre doit dire l’état vide du filtre : ' + text.slice(-500))
    assert.ok(!text.includes('Aucun résultat pour «  »'), name + ' : le filtre ne doit pas feindre un terme de recherche vide')
    assert.ok(!text.includes('cliquez sur « Tous » ci-dessus'), name + ' : le filtre ne doit pas pointer vers un « tout » inexistant')
    const button = clear(nodes)
    assert.ok(button, name + ' : l’état vide du filtre doit avoir un vrai bouton de rétablissement')
    resetStateCalls()
    button.props.onClick()
    assert.deepEqual(stateCalls().map((call) => [call.index, call.next]), [
      [16, null], [18, null], [10, ''], [17, false], [15, null],
    ], name + ' : le rétablissement du filtre doit effacer toutes les conditions superposées')
  }

  for (const withBadge of [false, true]) {
    const queue = deskQueue(snap, null, {}, 'overview', 'not-found')
    if (withBadge) queue[16] = 'Lecture seule'
    const nodes = walk(render(desk, queue))
    const text = textOf(nodes)
    assert.ok(text.includes('Aucun résultat pour « not-found » dans SuperAgent.'), 'L’état vide de recherche doit conserver le vrai terme de recherche')
    assert.ok(clear(nodes), (withBadge ? 'L’état vide recherche+filtre doit pouvoir se rétablir' : 'L’état vide recherche doit pouvoir se rétablir'))
  }

  const empty = { ...snap, body: { ...snap.body, watchers: [] } }
  const zeroText = textOf(walk(render(desk, deskQueue(empty))))
  assert.ok(zeroText.includes('Suivre un dépôt depuis cette session en trois étapes'), 'Un vrai zéro suivi suit quand même le guide de démarrage')
  assert.ok(!zeroText.includes('Aucun résultat pour «  »') && !zeroText.includes('Effacer tous les filtres'), 'Un zéro suivi sans filtre ne doit pas feindre un « aucun résultat de filtre »')
})

// W11–W14 : exécuter directement les composants partagés internes de client.js, éviter de juger l’accessibilité rien qu’aux chaînes du source.
function loadA11yInternals(states = []) {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const needle = "    return {\n      inject: ['slots'],"
  assert.ok(source.includes(needle), 'La sortie de retour de client.js est introuvable')
  const instrumented = source.replace(needle,
    "    window.__a11yInternals = { DisclosureRow, Section, TraceTimeline, WatcherForm, restoreSaveBarFocus: typeof restoreSaveBarFocus === 'function' ? restoreSaveBarFocus : null }\n"
    + needle)
  let mod = null
  let stateCursor = 0
  const timers = []
  const stateCalls = []
  const document = { activeElement: null, body: null }
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const { key, ...rest } = props || {}
      const node = { type, props: { ...rest, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) } }
      if (key !== undefined) node.key = key
      return node
    },
    useState(initial) {
      const index = stateCursor++
      return [index < states.length ? states[index] : (typeof initial === 'function' ? initial() : initial),
        (next) => stateCalls.push({ index, next })]
    },
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useEffect() {},
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { mod = value } } },
    document,
    setTimeout: (fn) => { timers.push(fn); return timers.length },
    clearTimeout() {},
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(instrumented, sandbox)
  assert.ok(mod, 'Le test des composants internes d’accessibilité doit aussi exécuter le vrai client.js')
  mod.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  return {
    internals: sandbox.window.__a11yInternals,
    document,
    timers,
    stateCalls,
    flushFocus: () => timers.splice(0).forEach((fn) => fn()),
  }
}

function a11yText(node) {
  return walk(node).filter((item) => item.type === '#text').map((item) => item.text).join('')
}

test('Après ajout, attendre la réactivation du formulaire sans reprendre le focus ailleurs', () => {
  for (const step of ['réactivation', 'déplacement', 'abandon', 'retrait', 'expiration']) {
    const { internals, document, flushFocus } = loadA11yInternals()
    let disabled = true, allowed = true, callback, focusCount = 0
    const input = { focus() { focusCount++; document.activeElement = input } }
    const form = {
      isConnected: true,
      querySelector(selector) {
        if (selector === 'fieldset:disabled') return disabled ? {} : null
        assert.ok(selector.startsWith('input:not(:disabled)'))
        return disabled ? null : input
      },
    }
    document.defaultView = { MutationObserver: class {
      constructor(fn) { this.run = fn }
      observe(node, options) {
        assert.equal(node, form)
        assert.equal(options.subtree, true)
        assert.deepEqual([...options.attributeFilter], ['disabled'])
        callback = this.run
      }
      disconnect() { callback = null }
    } }
    document.activeElement = document.body = {}
    internals.restoreSaveBarFocus({ form, created: true, wasFocused: true, shouldRestore: () => allowed })
    flushFocus()
    assert.equal(focusCount, 0)
    assert.equal(typeof callback, 'function', step)
    if (step === 'déplacement') document.activeElement = {}
    if (step === 'abandon') allowed = false
    if (step === 'retrait') form.isConnected = false
    if (step === 'expiration') flushFocus()
    const previous = document.activeElement
    disabled = false
    callback?.()
    assert.equal(focusCount, step === 'réactivation' ? 1 : 0, step)
    assert.equal(document.activeElement, step === 'réactivation' ? input : previous)
    assert.equal(callback, null, step)
  }
})

test('W11 : après abandon en création/édition, retour au premier contrôle éditable encore vivant', () => {
  const { internals, document, flushFocus } = loadA11yInternals()
  assert.equal(typeof internals.restoreSaveBarFocus, 'function', 'Le helper de restitution du focus du SaveBar manque')
  for (const mode of ['create', 'edit']) {
    const input = { name: mode + '-input', isConnected: true, focus() { document.activeElement = this } }
    const discard = { name: mode + '-discard', isConnected: true }
    const saveBar = { contains: (node) => node === discard }
    const form = {
      isConnected: true,
      querySelector: (selector) => selector.startsWith('input:not(:disabled)') ? input : null,
    }
    document.body = { name: 'body', isConnected: true }
    document.activeElement = discard
    internals.restoreSaveBarFocus({ form, saveBar })
    assert.equal(document.activeElement, discard, 'Avant le commit React, ne doit pas voler le focus')
    flushFocus()
    assert.equal(document.activeElement, input, mode + ' : après l’abandon, ne doit pas tomber sur le body')
  }
})

test('W11 : après fermeture du formulaire par sauvegarde d’édition, retour à l’opener ; quand l’utilisateur bouge le focus lui-même, ne pas le voler', () => {
  const { internals, document, flushFocus } = loadA11yInternals()
  assert.equal(typeof internals.restoreSaveBarFocus, 'function')
  const opener = { name: 'opener', isConnected: true, focus() { document.activeElement = this } }
  const save = { name: 'save', isConnected: true }
  const saveBar = { contains: (node) => node === save }
  const form = { isConnected: false, querySelector: () => null }
  document.body = { name: 'body', isConnected: true }
  document.activeElement = save
  internals.restoreSaveBarFocus({ form, saveBar, opener })
  document.activeElement = document.body // Après le démontage du formulaire par React, le navigateur retombe naturellement
  flushFocus()
  assert.equal(document.activeElement, opener, 'Après démontage de la sauvegarde d’édition, doit revenir au titre de la rangée')

  for (const moveTiming of ['before-schedule', 'after-schedule']) {
    const elsewhere = { name: moveTiming, isConnected: true, focus() { document.activeElement = this } }
    document.activeElement = moveTiming === 'before-schedule' ? elsewhere : save
    internals.restoreSaveBarFocus({ form, saveBar, opener })
    document.activeElement = elsewhere
    flushFocus()
    assert.equal(document.activeElement, elsewhere, moveTiming + ' : le déplacement de focus volontaire doit être conservé')
  }
})

function watcherFocusScenario(mode, onSave, onDiscard = () => {}) {
  const context = loadA11yInternals([false, false, null])
  const tree = context.internals.WatcherForm({
    mode, idPrefix: 'watcher-focus-' + mode,
    value: { intervalSec: '90', repo: mode === 'create' ? 'acme/new' : undefined },
    snapshot: { intervalSec: '60', repo: mode === 'create' ? '' : undefined },
    sessionId: 'session-focus', submitLabel: mode === 'create' ? 'Ajouter' : 'Enregistrer',
    onChange() {}, onSave, onDiscard,
  })
  const nodes = walk(tree)
  const formView = nodes.find((node) => node.type === 'form')
  const saveView = nodes.find((node) => node.type === 'button' && a11yText(node) === (mode === 'create' ? 'Ajouter' : 'Enregistrer'))
  const discardView = nodes.find((node) => node.type === 'button' && a11yText(node) === 'Abandonner')
  const { document } = context
  document.body = { name: 'body', isConnected: true }
  const input = { name: mode + '-input', isConnected: true, focus() { document.activeElement = this } }
  const opener = { name: mode + '-opener', isConnected: true, focus() { document.activeElement = this } }
  const save = { name: mode + '-save', isConnected: true }
  const discard = { name: mode + '-discard', isConnected: true }
  let editable = true
  const saveBar = { contains: (node) => node === save || node === discard }
  const form = {
    isConnected: true,
    contains: (node) => node === save || node === discard || node === input,
    closest: () => ({ querySelector: () => opener }),
    querySelector(selector) {
      if (selector === '.dt-savebar') return saveBar
      if (selector.startsWith('input:not(:disabled)')) return editable ? input : null
      return null
    },
  }
  formView.props.ref.current = form
  formView.props.onFocusCapture()
  return { ...context, form, input, opener, save, discard, saveView, discardView, setEditable: (value) => { editable = value } }
}

test('W11 : le vrai WatcherForm ne rend le focus qu’après un câblage sauvegarde/abandon réussi ; en cas d’échec, le focus et l’erreur sont conservés', async () => {
  for (const mode of ['create', 'edit']) {
    const scenario = watcherFocusScenario(mode, async () => {
      scenario.setEditable(false)
      if (mode === 'edit') {
        scenario.form.isConnected = false
        scenario.input.isConnected = false
      }
      scenario.document.activeElement = scenario.document.body
      return true
    })
    scenario.document.activeElement = scenario.save
    assert.equal(await scenario.saveView.props.onClick({ preventDefault() {}, currentTarget: { form: null } }), true)
    scenario.setEditable(true)
    scenario.flushFocus()
    assert.equal(scenario.document.activeElement, mode === 'edit' ? scenario.opener : scenario.input,
      mode + ' : cible de restitution du focus erronée après une sauvegarde réussie')
  }

  for (const mode of ['create', 'edit']) {
    const scenario = watcherFocusScenario(mode, async () => true)
    scenario.document.activeElement = scenario.discard
    scenario.discardView.props.onClick()
    scenario.flushFocus()
    assert.equal(scenario.document.activeElement, scenario.input, mode + ' : l’abandon doit revenir au premier champ, pas à l’opener')
  }

  const failure = watcherFocusScenario('edit', async () => { throw new Error('save failed') })
  failure.document.activeElement = failure.save
  assert.equal(await failure.saveView.props.onClick({ preventDefault() {}, currentTarget: { form: null } }), false)
  assert.equal(failure.timers.length, 0, 'En cas d’échec, ne pas planifier la restitution du focus à l’opener')
  assert.equal(failure.document.activeElement, failure.save)
  assert.ok(failure.stateCalls.some((call) => call.index === 2 && call.next === 'save failed'), 'En cas d’échec, doit rester au SaveBar')
})

test('Après un ajout, seul le champ qui reprend le focus est centré sous la confirmation', async () => {
  for (const action of ['create', 'edit', 'discard', 'moved', 'refused']) {
    const scenario = watcherFocusScenario(action === 'edit' ? 'edit' : 'create', async () => true)
    const calls = []
    scenario.input.scrollIntoView = scenario.opener.scrollIntoView = options => calls.push({ ...options })
    if (action === 'refused') scenario.input.focus = () => {}
    scenario.document.activeElement = action === 'discard' ? scenario.discard : scenario.save
    if (action === 'discard') scenario.discardView.props.onClick()
    else assert.equal(await scenario.saveView.props.onClick({ preventDefault() {}, currentTarget: { form: null } }), true)
    const outside = { isConnected: true }
    scenario.document.activeElement = action === 'moved' ? outside : scenario.document.body
    scenario.flushFocus()
    if (action === 'moved') assert.equal(scenario.document.activeElement, outside)
    if (action === 'create') assert.equal(scenario.document.activeElement, scenario.input)
    assert.deepEqual(calls, action === 'create' ? [{ block: 'center', inline: 'nearest', behavior: 'instant' }] : [], action)
  }
})

test('W12 : le Disclosure busy n’est pas focusable et a la sémantique disabled/busy ; click/Enter/Space ne basculent pas', () => {
  const { internals, stateCalls } = loadA11yInternals([false, true, null])
  const tree = internals.WatcherForm({
    mode: 'edit', value: { intervalSec: '60' }, snapshot: { intervalSec: '60' },
    onChange() {}, onSave: async () => true, onDiscard() {},
  })
  const row = walk(tree).find((node) => node.props && node.props.className === 'dt-disclosure-row')
  assert.ok(row, 'WatcherForm doit rendre le Disclosure avancé')
  assert.equal(row.props.tabIndex, -1, 'En busy, doit sortir de l’ordre Tab')
  assert.equal(row.props['aria-disabled'], true)
  assert.equal(row.props['aria-busy'], 'true')
  const key = (key, repeat = false) => row.props.onKeyDown({ key, repeat, preventDefault() {} })
  row.props.onClick()
  key('Enter')
  key(' ')
  assert.equal(stateCalls.filter((call) => call.index === 0).length, 0, 'En busy, ne doit pas appeler le setter advancedOpen')

  let toggles = 0
  const direct = walk(internals.DisclosureRow({
    title: 'Réglages avancés', open: false, busy: true, onToggle: () => { toggles += 1 },
  })).find((node) => node.props && node.props.className === 'dt-disclosure-row')
  direct.props.onClick()
  direct.props.onKeyDown({ key: 'Enter', repeat: false, preventDefault() {} })
  direct.props.onKeyDown({ key: ' ', repeat: false, preventDefault() {} })
  assert.equal(toggles, 0, 'Le Disclosure lui-même doit absorber les actions en busy, au lieu de compter seulement sur le guard de l’appelant')
})

test('W12 : un Disclosure ordinaire ne bascule qu’une fois par touche ; les keydown répétés sont ignorés', () => {
  const { internals } = loadA11yInternals()
  let toggles = 0
  const row = walk(internals.DisclosureRow({
    title: 'Réglages avancés', open: false, onToggle: () => { toggles += 1 },
  })).find((node) => node.props && node.props.className === 'dt-disclosure-row')
  const key = (key, repeat) => row.props.onKeyDown({ key, repeat, preventDefault() {} })
  key('Enter', true)
  key(' ', true)
  assert.equal(toggles, 0, 'Un appui long repeat=true ne doit pas ouvrir/fermer en boucle')
  key('Enter', false)
  assert.equal(toggles, 1, 'Un Enter ordinaire ne doit basculer qu’une fois')
  key(' ', false)
  assert.equal(toggles, 2, 'Un Space ordinaire ne doit basculer qu’une fois')
  assert.equal(row.props['aria-disabled'], false)
  assert.equal(row.props.tabIndex, 0)
})

// Surveillance des réponses de PR : quatre nouveaux champs (type de surveillance / audit / audit adversarial / mode d’exécution).
// Toujours affirmer d’après « est-ce que le contrôle existe dans l’arbre après un vrai WatcherForm, est-il cliquable » — pas d’affirmation sur les chaînes du source.
function renderPrFormFields(value, onChange = () => {}, disabled = false) {
  const { internals } = loadA11yInternals()
  const tree = internals.WatcherForm({
    mode: 'edit', idPrefix: 'watcher-pr', value, snapshot: { ...value },
    disabled, onChange, onSave: async () => true, onDiscard() {},
  })
  return walk(tree)
}

const segmented = (nodes, label) => nodes.find((node) => node.type === 'div'
  && node.props.role === 'radiogroup' && node.props['aria-label'] === label)

const segmentButtons = (group, label = '') => {
  assert.ok(group, 'Le contrôle segmenté manque' + (label ? ' « ' + label + ' »' : ''))
  return walk(group).filter((node) => node.type === 'button' && node.props.role === 'radio')
}

const toggleOf = (nodes, label) => nodes.find((node) => node.type === 'button'
  && node.props.role === 'switch' && node.props['aria-label'] === label)

test('Panneau PR : le type de surveillance est un contrôle segmenté natif, la valeur sélectionnée suit watchKind', () => {
  const segments = segmentButtons(segmented(renderPrFormFields({ intervalSec: '60', watchKind: 'pr' }), 'Type de suivi'))
  assert.deepEqual(segments.map((node) => a11yText(node)), ['Tickets et demandes de fusion reçus', 'Mes demandes de fusion'])
  assert.deepEqual(segments.map((node) => node.props['aria-checked']), [false, true], 'watchKind=pr doit sélectionner « Mes demandes de fusion » (PR émises vers l’extérieur)')
  assert.deepEqual(segments.map((node) => node.props.tabIndex), [-1, 0], 'Le roving tab stop ne peut se poser que sur l’élément sélectionné')

  const issue = segmentButtons(segmented(renderPrFormFields({ intervalSec: '60', watchKind: 'issue' }), 'Type de suivi'))
  assert.deepEqual(issue.map((node) => node.props['aria-checked']), [true, false], 'watchKind=issue doit sélectionner « Tickets et demandes de fusion reçus » (Issue/PR reçues)')
})

test('Panneau PR : le type PR affiche les interrupteurs d’audit et d’audit adversarial (éteints par défaut, hint lisible)', () => {
  const nodes = renderPrFormFields({ intervalSec: '60', watchKind: 'pr' })
  for (const label of ['Audit', 'Audit contradictoire']) {
    const toggle = toggleOf(nodes, label)
    assert.ok(toggle, 'Le type PR doit afficher l’interrupteur « ' + label + ' »')
    assert.equal(toggle.props['aria-checked'], false, label + ' doit être éteint par défaut')
  }
  const tip = (text) => nodes.some((node) => node.type === 'button' && node.props['aria-label'] === text)
  assert.ok(tip('Relire les modifications avant de les soumettre.'), 'Le hint de « Audit » (audit) doit être lisible par le lecteur d’écran')
  assert.ok(tip('Chercher les défauts en partant du principe que le code contient un bug.'), 'Le hint de « Audit contradictoire » (audit adversarial) doit être lisible par le lecteur d’écran')
})

test('Panneau PR : le type Issue n’affiche pas les trois éléments d’audit, le type de surveillance reste', () => {
  const nodes = renderPrFormFields({ intervalSec: '60', watchKind: 'issue' })
  assert.equal(toggleOf(nodes, 'Audit'), undefined)
  assert.equal(toggleOf(nodes, 'Audit contradictoire'), undefined)
  assert.equal(segmented(nodes, 'Mode d’exécution'), undefined)
  assert.ok(segmented(nodes, 'Type de suivi'), 'Le type de surveillance lui-même ne dépend pas du type, il doit toujours être visible')
})

test('Panneau PR : quand les deux audits sont éteints, le mode d’exécution est grisé, la valeur reste lisible', () => {
  const nodes = renderPrFormFields({
    intervalSec: '60', watchKind: 'pr', audit: false, adversarialAudit: false, auditMode: 'subagent',
  })
  const segments = segmentButtons(segmented(nodes, 'Mode d’exécution'))
  assert.deepEqual(segments.map((node) => a11yText(node)), ['Session actuelle', 'Sous-agent'])
  assert.ok(segments.every((node) => node.props.disabled === true), 'Quand les deux audits sont éteints, le mode d’exécution doit être non cliquable')
  assert.deepEqual(segments.map((node) => node.props['aria-checked']), [false, true], 'Griser n’est pas masquer : la valeur sélectionnée est rendue normalement')
})

test('Panneau PR : dès qu’un audit est activé, le mode d’exécution est cliquable, le clic réécrit auditMode', () => {
  for (const [name, flags] of [['Audit activé', { audit: true }], ['Audit contradictoire activé', { adversarialAudit: true }]]) {
    const changes = []
    const nodes = renderPrFormFields(
      { intervalSec: '60', watchKind: 'pr', auditMode: 'subagent', ...flags },
      (key, next) => changes.push([key, next]),
    )
    const segments = segmentButtons(segmented(nodes, 'Mode d’exécution'))
    assert.ok(segments.every((node) => node.props.disabled === false), name + ' : le mode d’exécution doit être cliquable')
    segments[0].props.onClick()
    assert.deepEqual(changes, [['auditMode', 'inline']], name + ' : le clic sur « Session actuelle » (session courante) doit passer auditMode à inline')
  }
})

test('Panneau PR : formulaire entier disabled (sans session), le type de surveillance et le mode d’exécution sont ensemble non cliquables', () => {
  const nodes = renderPrFormFields(
    { intervalSec: '60', watchKind: 'pr', audit: true, auditMode: 'inline' }, undefined, true,
  )
  assert.ok(segmentButtons(segmented(nodes, 'Type de suivi')).every((node) => node.props.disabled === true),
    'disabledWhen ne doit pas contourner le disabled de tout le formulaire — les deux doivent être unifiés')
  assert.ok(segmentButtons(segmented(nodes, 'Mode d’exécution')).every((node) => node.props.disabled === true))
})

test('Panneau PR : à l’ouverture d’un watcher de type PR existant, les quatre valeurs viennent du snapshot serveur', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((registration) => registration.opts.name === 'main' && registration.opts.key === 'session-superagent')
  const item = watcher('a/b', {
    id: 'pr:a/b#session-a/b', kind: 'pr', audit: true, adversarialAudit: false, auditMode: 'inline',
  })
  const snapshot = {
    loading: false, error: null,
    body: { sessionGoal: null, sessionTitle: 'Session', credentials: {}, watchers: [item] },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, 'pr:a/b#session-a/b'), { sessionId: 'session-a/b' }))
  // L’initialisation des valeurs est dans watcherValuesFrom : kind/audit/auditMode doivent être mappés tels quels sur les quatre champs.
  assert.deepEqual(segmentButtons(segmented(nodes, 'Type de suivi'), 'Type de suivi').map((node) => node.props['aria-checked']),
    [false, true], 'watcher.kind=pr doit sélectionner « Mes demandes de fusion »')
  assert.equal(toggleOf(nodes, 'Audit').props['aria-checked'], true, 'audit:true doit allumer « Audit » (audit)')
  assert.equal(toggleOf(nodes, 'Audit contradictoire').props['aria-checked'], false, 'adversarialAudit par défaut doit être éteint')
  const mode = segmentButtons(segmented(nodes, 'Mode d’exécution'), 'Mode d’exécution')
  assert.deepEqual(mode.map((node) => node.props['aria-checked']), [true, false], 'auditMode:inline doit sélectionner « Session actuelle » (session courante)')
  assert.ok(mode.every((node) => node.props.disabled === false), 'Quand l’audit est allumé, le mode d’exécution doit être cliquable')
})

test('W13 : chaque titre de Section de la vue d’ensemble/jugement/déclenchement/réglages est un h2, les classes visuelles sont conservées', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
  const snap = raceSnapshot()
  const scenarios = [['overview'], ['judge'], ['trigger'], ...['source', 'creds', 'update', 'diagnose', 'goal'].map((section) => ['settings', section])]
  for (const [tab, section] of scenarios) {
    const queue = deskQueue(snap, null, {}, tab)
    if (section) queue[14] = section
    const nodes = walk(render(desk, queue))
    const headings = nodes.filter((node) => node.props && node.props.className === 'dt-section-title')
    assert.ok(headings.length > 0, tab + '/' + (section || '') + ' au moins une section')
    assert.ok(headings.every((node) => node.type === 'h2'), tab + '/' + (section || '') + ' : il existe un titre de Section non h2')
    assert.ok(nodes.some((node) => node.type === 'h1'), 'La page doit conserver la hiérarchie h1→h2')
  }
})

test('W14 : la remontée, le premier échec/stale, les actions persistantes et l’échec de mise à jour ont chacun un alert indépendant, retiré après rétablissement', () => {
  const { internals } = loadA11yInternals()
  const trace = walk(internals.TraceTimeline({ payload: { error: 'trace failed' } }))
  assert.equal(trace[0].props.role, 'alert')
  assert.equal(trace[0].props['aria-atomic'], 'true')

  const { registrations, render } = loadClient()
  const desk = registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
  const queue = deskQueue({ ...raceSnapshot(), error: 'Failed to fetch' })
  queue[2] = { ok: false, text: 'save failed' }
  let nodes = walk(render(desk, queue))
  for (const message of ['Connexion à DSH impossible', 'save failed']) {
    const alert = nodes.find((node) => node.props && node.props && node.props.role === 'alert' && a11yText(node).includes(message))
    assert.ok(alert, 'L’alert d’erreur persistante manque : ' + message)
    assert.equal(alert.props['aria-atomic'], 'true')
  }
  const page = nodes.find((node) => node.props && node.props.className === 'dt-page')
  assert.equal(page.props['aria-live'], undefined, 'Ne pas mettre toute la page en live, la sondage répéterait les annonces')

  const updateQueue = deskQueue(raceSnapshot(), null, {}, 'settings')
  updateQueue[12] = { current: '0.9.286', latest: null, hasUpdate: false, error: 'npm failed' }
  updateQueue[14] = 'update'
  nodes = walk(render(desk, updateQueue))
  const updateAlerts = nodes.filter((node) => node.props && node.props && node.props.role === 'alert' && a11yText(node).includes('npm failed'))
  assert.equal(updateAlerts.length, 1, 'Un même échec de mise à jour ne doit avoir qu’un seul alert')
})

// ── W15–W17 : stubs ciblés d’accessibilité du fallback ──────────────
// Le useEffect du panel-harness est une implémentation vide et les slots de hook ne persistent pas : impossible de mesurer « combien de niveaux une Escape ferme ».
// Ici, un petit stub à part : slots de hook persistants, effects réellement exécutés/nettoyés, écouteurs capture/bubble sur document enregistrés — pour reproduire la concurrence d’un même événement entre Modal et Orbit.
//
// Issue #35 : le stub répond aussi à « sous quel sous-arbre la couche de confirmation est-elle accrochée » — enregistrer le (children, container) de createPortal permet de distinguer « portal vers le body » et « reste dans le sous-arbre du dock ».
const FALLBACK_PORTAL = Symbol('react.portal')
const HOST_ORBIT_ROW = 'dsh-disclosure-row'

/**
 * Expander dédié à l’Issue #35 : le DisclosureRow hôte place ses actions dans le slot headerAccessory ;
 * le walk partagé, qui ne descend que dans les children, raterait « supprimer ». Les nœuds portal déploient normalement leurs propres children.
 */
function expandHostTree(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ type: '#text', text: String(node) })
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) expandHostTree(child, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') return expandHostTree(node.type(node.props || {}), out)
  out.push(node)
  if (node.type === HOST_ORBIT_ROW) {
    expandHostTree(node.props?.icon, out)
    expandHostTree(node.props?.title, out)
    expandHostTree(node.props?.collapsedContent, out)
    expandHostTree(node.props?.headerAccessory, out)
  }
  // La description / le footer de la Modal sont des props, pas des children : sans déploiement, annuler/confirmer est introuvable.
  if (node.props && (node.props.description !== undefined || node.props.footer !== undefined)) {
    expandHostTree(node.props.description, out)
    expandHostTree(node.props.footer, out)
  }
  expandHostTree(node.props?.children, out)
  return out
}

/** Après déploiement, chercher boutons/textes par le texte visible (`#text` est aussi un nœud indépendant ; ne pas regarder que node.props.children). */
function labelOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node.type === '#text') return String(node.text)
  return (node.props?.children || []).map(labelOf).join('')
}

function loadFallbackA11y(options = {}) {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const needle = "    return {\n      inject: ['slots'],"
  assert.ok(source.includes(needle), 'La sortie de retour de client.js est introuvable')
  const instrumented = source.replace(needle,
    '    window.__fallbackA11y = { FallbackInfoTip, Modal, StatusOrbit, SegmentedControl, isLocalDialogOpen: () => localDialogDepth > 0 }\n'
    + needle)

  let mod = null
  const listeners = []
  const timers = []
  // Issue #35 : la reproduction du portal nécessite d’enregistrer le (children, container) de createPortal.
  const portals = []
  const document = {
    activeElement: null,
    // options.portal : le body devient un hôte « réellement montable » (appendChild/contains complets) ;
    // sans l’option, tout reste comme avant — les anciens cas mesurent le chemin inline quand le portal est indisponible.
    body: options.portal
      ? { nodeName: 'BODY', isConnected: true, appendChild() {}, contains() { return true } }
      : { nodeName: 'BODY', isConnected: true },
    hidden: false,
    addEventListener(type, listener, capture) {
      listeners.push({ type, listener, capture: Boolean(capture) })
    },
    removeEventListener(type, listener, capture) {
      const index = listeners.findIndex((entry) => entry.type === type
        && entry.listener === listener && entry.capture === Boolean(capture))
      if (index >= 0) listeners.splice(index, 1)
    },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
  }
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
    navigator: { clipboard: { writeText: async () => {} } },
    // La lecture d’état reste en attente : ce tour ne vérifie que la hiérarchie Escape, on laisse le loadState asynchrone ne pas changer l’état.
    // Les cas nécessitant de vraies requêtes d’écriture (confirmation/anti-réentrance de l’Issue #35) sont injectés via options.fetch.
    fetch: options.fetch || (() => new Promise(() => {})),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn, ms) => {
      timers.push({ id: timers.length + 1, fn, ms })
      return timers.length
    },
    clearTimeout: (id) => {
      const index = timers.findIndex((timer) => timer.id === id)
      if (index >= 0) timers.splice(index, 1)
    },
    queueMicrotask: (fn) => fn(),
    console,
  }

  let currentCtx = null
  const depsEqual = (a, b) => Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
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
    // Issue #35 : createPortal seulement avec options.portal ; les autres cas suivent comme avant le chemin inline.
    createPortal(children, containerInfo) {
      const portal = { type: FALLBACK_PORTAL, props: { children: [children] }, children, containerInfo }
      portals.push(portal)
      return portal
    },
    forwardRef: (render) => function ForwardRef(props = {}) { return render(props, props.ref || null) },
    memo: (fn) => fn,
    useState(initial) {
      const ctx = currentCtx
      const index = ctx.cursor
      ctx.cursor += 1
      if (!(index in ctx.slots)) ctx.slots[index] = typeof initial === 'function' ? initial() : initial
      const setter = (next) => {
        const resolved = typeof next === 'function' ? next(ctx.slots[index]) : next
        ctx.slots[index] = resolved
        ctx.stateCalls.push({ index, next: resolved })
      }
      return [ctx.slots[index], setter]
    },
    useRef(initial) {
      const ctx = currentCtx
      const index = ctx.cursor
      ctx.cursor += 1
      if (!(index in ctx.slots)) ctx.slots[index] = { current: initial }
      return ctx.slots[index]
    },
    useCallback(fn) {
      currentCtx.cursor += 1
      return fn
    },
    useEffect(create, deps) {
      const ctx = currentCtx
      const index = ctx.cursor
      ctx.cursor += 1
      ctx.seen.add(index)
      const previous = ctx.effects.get(index)
      if (previous && depsEqual(previous.deps, deps)) return
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = create()
      ctx.effects.set(index, { deps, cleanup })
    },
  }

  vm.createContext(sandbox)
  vm.runInContext(instrumented, sandbox)
  assert.ok(mod, 'Le test d’accessibilité du fallback doit aussi exécuter le vrai client.js')
  mod.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      if (options.primitives === undefined) throw new Error('MODULE_NOT_FOUND: ' + name)
      return options.primitives
    }
    if (name === 'react-dom') {
      // Les cas sans portal restent sur l’ancien hôte : le require échoue direct, le code produit doit rétrograder entièrement en inline.
      if (!options.portal) throw new Error('MODULE_NOT_FOUND: ' + name)
      return { createPortal: React.createPortal }
    }
    throw new Error('unexpected require: ' + name)
  })

  // expand est remplaçable : les actions du host DisclosureRow sont dans headerAccessory, le walk partagé n’y entre pas.
  const mount = (Component, props = {}, seed = [], expand = walk) => {
    const ctx = { slots: [...seed], cursor: 0, seen: new Set(), effects: new Map(), stateCalls: [] }
    const render = () => {
      ctx.cursor = 0
      ctx.seen = new Set()
      currentCtx = ctx
      let nodes
      try {
        nodes = expand(Component(props))
      } finally {
        currentCtx = null
        // Les effects qui ne réapparaissent pas à ce rendu sont considérés démontés : le vrai React exécute le nettoyage après le commit.
        for (const [index, entry] of [...ctx.effects]) {
          if (ctx.seen.has(index)) continue
          ctx.effects.delete(index)
          if (typeof entry.cleanup === 'function') entry.cleanup()
        }
      }
      return nodes
    }
    return { render, ctx, stateCalls: ctx.stateCalls }
  }

  const dispatchKey = (key, extra = {}) => {
    const event = {
      key, repeat: false, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { this.propagationStopped = true },
      ...extra,
    }
    const keydown = listeners.filter((entry) => entry.type === 'keydown')
    // capture avant bubble, comme la vraie distribution d’événements.
    for (const entry of keydown) if (entry.capture) entry.listener(event)
    for (const entry of keydown) if (!entry.capture) entry.listener(event)
    return event
  }
  const dispatchEscape = (extra = {}) => dispatchKey('Escape', extra)

  return {
    internals: sandbox.window.__fallbackA11y,
    document,
    listeners,
    timers,
    portals,
    mount,
    dispatchEscape,
    dispatchKey,
  }
}

function tipNodes(nodes) {
  return nodes.filter((node) => String(node.props?.className || '').split(/\s+/).includes('dt-tooltip'))
}

function infoTrigger(nodes, text) {
  return nodes.filter((node) => node.type === 'button'
    && String(node.props?.className || '').split(/\s+/).includes('dt-info')
    && (text === undefined || node.props['aria-label'] === text))
}

test('W15 : le Tooltip du fallback a un id stable et aria-describedby ; Escape ferme et le focus reste sur le trigger', () => {
  const HOST_WITHOUT_TOOLTIP = { Modal: 'm', Toast: 't', IconWarningOutlineMedium: 'w' }
  for (const primitives of [undefined, HOST_WITHOUT_TOOLTIP]) {
    const client = loadFallbackA11y({ primitives })
    const text = 'Aide initiale'
    const tip = client.mount(client.internals.FallbackInfoTip, { text, icon: 'alert', warn: true })
    let nodes = tip.render()
    let trigger = infoTrigger(nodes, text)[0]
    assert.ok(trigger, 'Au fallback, le trigger d’origine manque')
    assert.equal(trigger.props['aria-describedby'], undefined, 'Fermé, describedby ne doit pas être conservé')
    assert.equal(tipNodes(nodes).length, 0)

    trigger.props.onClick()
    nodes = tip.render()
    trigger = infoTrigger(nodes, text)[0]
    let bubble = tipNodes(nodes)[0]
    assert.ok(bubble, 'Après le clic, la bulle locale doit s’afficher')
    assert.ok(bubble.props.id, 'Le tooltip doit avoir un id stable')
    assert.equal(trigger.props['aria-describedby'], bubble.props.id, 'Ouvert, le trigger doit être associé à l’id du tooltip')
    assert.equal(trigger.props['aria-expanded'], true)
    const firstId = bubble.props.id

    // Escape : preventDefault, fermeture, le focus reste sur le trigger.
    const triggerNode = { name: 'trigger', isConnected: true }
    client.document.activeElement = triggerNode
    let prevented = 0
    trigger.props.onKeyDown({ key: 'Escape', repeat: false, preventDefault() { prevented += 1 } })
    assert.equal(prevented, 1, 'Escape doit preventDefault')
    assert.equal(client.document.activeElement, triggerNode, 'Après Escape, le focus doit rester sur le trigger')
    nodes = tip.render()
    trigger = infoTrigger(nodes, text)[0]
    assert.equal(tipNodes(nodes).length, 0, 'Escape doit fermer la bulle')
    assert.equal(trigger.props['aria-expanded'], false)
    assert.equal(trigger.props['aria-describedby'], undefined, 'Après fermeture, describedby doit être effacé')

    // Rouvrir : l’id du même trigger doit rester stable, pas de reconstruction à chaque fois.
    trigger.props.onClick()
    nodes = tip.render()
    bubble = tipNodes(nodes)[0]
    assert.equal(bubble.props.id, firstId, 'Des ouvertures répétées du même trigger doivent réutiliser le même id de tooltip')

    // blur reste le chemin de fermeture existant et efface aussi l’association.
    trigger = infoTrigger(nodes, text)[0]
    trigger.props.onBlur()
    nodes = tip.render()
    assert.equal(tipNodes(nodes).length, 0, 'blur doit continuer à fermer la bulle')
    assert.equal(infoTrigger(nodes, text)[0].props['aria-describedby'], undefined)
  }
})

test('W16 : la Modal de confirmation du fallback occupe Escape seule ; l’Orbit en dessous ne se ferme pas en même temps et le focus revient à l’opener', () => {
  const client = loadFallbackA11y()
  const list = [watcher('a/b', { id: 'a/b#s1', title: 'Session a/b', intervalSec: 30 })]
  // Hooks StatusOrbit pour watchers / orbitError / open / anchor puis références et effets.
  const orbit = client.mount(client.internals.StatusOrbit, {}, [list, null, true, { x: 700, y: 800 }])
  let nodes = orbit.render()
  const opener = { name: 'delete-opener', isConnected: true, focus() { client.document.activeElement = this } }
  client.document.activeElement = opener
  const deleteButton = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'Supprimer')
  assert.ok(deleteButton, 'La couche du fallback n’a pas de bouton de suppression')
  deleteButton.props.onClick()
  nodes = orbit.render()
  const dialog = nodes.find((node) => node.props && node.props.role === 'dialog'
    && String(node.props.className || '').includes('dt-modal'))
  assert.ok(dialog, 'Le clic sur supprimer doit ouvrir la Modal de confirmation locale')
  assert.equal(client.internals.isLocalDialogOpen(), true, 'Pendant l’ouverture de la Modal, elle doit être enregistrée comme dialogue du plus haut niveau')

  // Le mousedown du fond/annulation ne doit pas non plus transpercer : tant que la couche Modal est là, l’Orbit ne traite pas la fermeture par clic extérieur.
  const mousedown = client.listeners.filter((entry) => entry.type === 'mousedown' && entry.capture)
  assert.equal(mousedown.length, 1, 'Ouvert, l’Orbit doit enregistrer le capture mousedown')
  orbit.stateCalls.length = 0
  mousedown[0].listener({ target: {}, preventDefault() {} })
  assert.ok(!orbit.stateCalls.some((call) => call.index === 2 && call.next === false),
    'Modal ouverte, le clic sur le fond ne doit pas fermer en même temps l’Orbit en dessous')

  orbit.stateCalls.length = 0
  const escaped = client.dispatchEscape()
  assert.equal(escaped.defaultPrevented, true, 'La Modal doit consommer cet Escape')
  assert.ok(orbit.stateCalls.some((call) => call.index !== 2 && call.next === false), 'Le premier Escape doit fermer la Modal')
  assert.ok(!orbit.stateCalls.some((call) => call.index === 2 && call.next === false),
    'L’Orbit en dessous ne doit pas se fermer en même temps : ' + JSON.stringify(orbit.stateCalls))

  nodes = orbit.render()
  assert.equal(client.internals.isLocalDialogOpen(), false, 'Après fermeture de la Modal, le niveau doit être libéré')
  assert.equal(nodes.filter((node) => node.props && String(node.props.className || '').includes('dt-modal')).length, 0,
    'Après fermeture de la Modal, aucun dialogue ne doit traîner')
  assert.equal(client.document.activeElement, opener, 'Après fermeture de la Modal, le focus doit revenir à l’opener')

  // Le second Escape revient à l’Orbit ; une touche ne ferme qu’un seul niveau.
  orbit.stateCalls.length = 0
  client.dispatchEscape()
  assert.ok(orbit.stateCalls.some((call) => call.index === 2 && call.next === false),
    'Le second Escape doit fermer l’Orbit en dessous')
})

test('Issue #35 : la couche de confirmation de suppression dans le dock doit être portalée vers document.body (annuler/confirmer/Escape/Tab/anti-réentrance)', async () => {
  const row = watcher('a/b', { id: 'a/b#s1', sessionId: 'session-a/b', title: 'Session a/b' })
  const primitives = {
    MenuSurface: 'dsh-menu-surface',
    DisclosureRow: HOST_ORBIT_ROW,
    useAnchoredPosition: () => ({ left: 32, top: 48 }),
    useDismissOnOutsidePointer: () => {},
  }
  // Enregistrer seulement /watch comme requête d’écriture ; /state renvoie normalement les watchers, pour que le loadState asynchrone ait un résultat déterministe.
  const writes = []
  const okResponse = (body) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) })
  const client = loadFallbackA11y({
    primitives,
    portal: true,
    fetch: async (url, init) => {
      if (String(url).endsWith('/watch')) {
        writes.push({ url: String(url), init })
        return okResponse({ ok: true })
      }
      return okResponse({ watchers: [row] })
    },
  })
  const orbit = client.mount(client.internals.StatusOrbit, {}, [[row], null, true, null], expandHostTree)
  let nodes = orbit.render()
  const opener = {
    name: 'dock-delete-opener',
    isConnected: true,
    focus() { client.document.activeElement = this },
  }
  const modalRoots = (list) => list.filter((node) => node.props && node.props.className === 'dt-modal-root')
  const byLabel = (list, label) => list.find((node) => node.type === 'button' && node.props['aria-label'] === label)

  // Ouvrir une fois la couche de confirmation : clic sur « supprimer » → fermer d’abord l’orbit → puis StatusOrbit détient le ConfirmDialog.
  const openConfirm = () => {
    // Après annuler/confirmer, l’orbit est déjà fermé ; pour supprimer à nouveau, rouvrir la couche comme le ferait l’utilisateur.
    if (!nodes.some((node) => node.type === 'button' && node.props['aria-label'] === 'Supprimer')) {
      const trigger = nodes.find((node) => node.type === 'button'
        && String(node.props.className || '').includes('sa-orbit-trigger'))
      assert.ok(trigger, 'Le trigger d’anneau de l’orbit manque')
      trigger.props.onClick()
      nodes = orbit.render()
    }
    const deleteButton = nodes.find((node) => node.type === 'button' && node.props['aria-label'] === 'Supprimer')
    assert.ok(deleteButton, 'La couche DSH n’a pas de bouton de suppression')
    client.document.activeElement = opener
    deleteButton.props.onClick()
    const before = client.portals.length
    nodes = orbit.render()
    return client.portals.slice(before)
  }

  // ① Structure : la couche de confirmation ne doit pas faire partie du sous-arbre du dock.
  const created = openConfirm()
  assert.equal(modalRoots(nodes).length, 1, 'La couche de confirmation doit avoir un dt-modal-root unique')
  assert.equal(created.length, 1,
    'Reproduction de l’Issue #35 : l’ancienne implémentation n’avait pas de createPortal, le dt-modal-root était accroché directement dans le sous-arbre de StatusOrbit, '
    + 'tombant dans les ancêtres transform/contain du composer dock — le fixed prenait l’ancêtre comme bloc conteneur et était rogné, le footer injoignable')
  assert.strictEqual(created[0].containerInfo, client.document.body, 'Le conteneur portal de la couche de confirmation doit être document.body')
  assert.equal(modalRoots(expandHostTree(created[0].children)).length, 1, 'Le dt-modal-root doit être dans le sous-arbre du portal body')

  // ② Annuler : fermer la couche de confirmation, aucune requête d’écriture, le focus revient à l’opener.
  const cancel = nodes.find((node) => node.type === 'button' && labelOf(node) === 'Annuler')
  assert.ok(cancel, 'La couche de confirmation n’a pas « Annuler » (annuler)')
  cancel.props.onClick()
  nodes = orbit.render()
  assert.equal(modalRoots(nodes).length, 0, 'Après annulation, la couche de confirmation doit être démontée')
  assert.equal(writes.length, 0, 'L’annulation ne doit émettre aucune requête d’écriture')
  assert.equal(client.document.activeElement, opener, 'Après annulation, le focus doit revenir à l’élément qui a ouvert la couche de confirmation')

  // ③ Escape : ne fermer que la couche de confirmation, le focus revient aussi.
  openConfirm()
  client.portals.length = 0
  const escaped = client.dispatchEscape()
  assert.equal(escaped.defaultPrevented, true, 'L’Escape de la couche de confirmation doit être consommé')
  nodes = orbit.render()
  assert.equal(modalRoots(nodes).length, 0, 'Après Escape, la couche de confirmation doit être fermée')
  assert.equal(client.document.activeElement, opener, 'Après Escape, le focus doit revenir à l’opener')
  assert.equal(writes.length, 0, 'Escape ne doit pas émettre de requête d’écriture')

  // ④ Cycle Tab : le portal ne change pas la sémantique clavier ; Tab/Shift+Tab ne cyclent que dans le dialog.
  openConfirm()
  const dialog = nodes.find((node) => node.props && node.props.role === 'dialog'
    && String(node.props.className || '').includes('dt-modal'))
  assert.ok(dialog && dialog.props.ref, 'La couche de confirmation n’a pas de ref dialog, impossible de vérifier le cycle Tab')
  const makeFocusable = (name) => ({
    name,
    focused: 0,
    matches: () => true,
    focus() { this.focused += 1; client.document.activeElement = this },
  })
  const dialogClose = makeFocusable('dialog-close')
  const dialogCancel = makeFocusable('dialog-cancel')
  const dialogConfirm = makeFocusable('dialog-confirm')
  const fakeDialog = {
    contains: (node) => [dialogClose, dialogCancel, dialogConfirm, fakeDialog].includes(node),
    querySelectorAll: () => [dialogClose, dialogCancel, dialogConfirm],
  }
  dialog.props.ref.current = fakeDialog
  client.document.activeElement = dialogConfirm
  const tab = client.dispatchKey('Tab', { shiftKey: false })
  assert.equal(tab.defaultPrevented, true, 'Focus sur le dernier bouton : Tab doit être intercepté')
  assert.equal(dialogClose.focused, 1, 'Tab doit revenir au premier bouton')
  client.document.activeElement = dialogClose
  const shiftTab = client.dispatchKey('Tab', { shiftKey: true })
  assert.equal(shiftTab.defaultPrevented, true, 'Focus sur le premier bouton : Shift+Tab doit être intercepté')
  assert.equal(dialogConfirm.focused, 1, 'Shift+Tab doit aller au dernier bouton')
  client.document.activeElement = dialogCancel

  // ⑤ Confirmer : pendant le busy, le bouton affiche l’état en cours, le second clic est bloqué, un seul delete émis.
  const confirmButton = byLabel(nodes, 'Confirmer la suppression')
  assert.ok(confirmButton, 'La couche de confirmation n’a pas « Confirmer la suppression » (confirmer la suppression)')
  const firstClick = confirmButton.props.onClick()
  const midNodes = orbit.render()
  const busyButton = byLabel(midNodes, 'Confirmer la suppression')
  assert.equal(labelOf(busyButton), 'Suppression…', 'Pendant le busy, le bouton doit afficher le texte d’état en cours')
  assert.equal(busyButton.props['aria-busy'], 'true', 'Pendant le busy, aria-busy doit être marqué')
  const secondClick = confirmButton.props.onClick()
  assert.equal(await secondClick, false, 'Pendant le busy, la seconde confirmation doit être bloquée (anti-réentrance)')
  assert.equal(await firstClick, true, 'La première confirmation doit aboutir')
  assert.equal(writes.length, 1, 'Anti-réentrance busy : une seule requête delete autorisée')
  assert.equal(writes[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(writes[0].init.body), { action: 'delete', id: 'a/b#s1' })
  nodes = orbit.render()
  assert.equal(modalRoots(nodes).length, 0, 'Après confirmation réussie, la couche de confirmation doit être fermée')
})

test('Petit viewport Orbit : la Modal de confirmation de suppression est défilable elle-même et header/description/footer ne rétrécissent pas', () => {
  // La preuve géométrique DOM rouge→verte est dans verify-panel-chromium.mjs ; ici on fixe le CSS de la même source pour éviter qu’on ne repasse à hidden plus tard.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const marker = '    const PORTED_CSS = '
  const start = source.indexOf(marker) + marker.length
  const end = source.indexOf(';\n\n    /** Accroche', start)
  assert.ok(start >= marker.length && end > start, 'Le vrai PORTED_CSS doit être lu')
  const rules = JSON.parse(source.slice(start, end)).split('\n')
  const modal = rules.find((rule) => rule.startsWith('.dt-modal {'))
  assert.ok(modal, 'La règle .dt-modal manque')
  assert.ok(modal.includes('overflow-y: auto'), 'La confirmation de suppression sans body doit pouvoir faire défiler tout le dialog')
  assert.ok(!modal.includes('overflow: hidden'), 'overflow:hidden rognait le footer hors du petit viewport, sans défilement possible')
  const fixed = rules.find((rule) => rule.startsWith('.dt-modal-header, .dt-modal-description, .dt-modal-footer {'))
  assert.ok(fixed?.includes('flex-shrink: 0'), 'header/description/footer ne doivent pas être comprimés puis rognés par flex')
  const body = rules.find((rule) => rule.startsWith('.dt-modal-body {'))
  assert.ok(body?.includes('min-height: 0') && body.includes('overflow: auto'), 'La sémantique de défilement du body existante doit être conservée')
})

test('W17 : le Toast du fallback utilise item.id comme clé ; les notifications successives se remontent et hold/timer sont alignés', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Toast key', credentials: {},
      gh: { ok: true }, defaults: {}, watchers: [watcher('a/b')],
    },
  }
  const toastOf = (item) => {
    const queue = deskQueue(snapshot)
    queue[7] = item
    const nodes = walk(render(desk, queue))
    const toast = nodes.find((node) => String(node.props?.className || '').split(/\s+/).includes('dt-toast'))
    assert.ok(toast, 'Le Toast du fallback manque : ' + JSON.stringify(item))
    return toast
  }
  const first = toastOf({ id: 'toast-a', text: 'Premier message', tone: 'success' })
  assert.equal(first.key, 'toast-a', 'Le Toast du fallback doit utiliser item.id comme clé React')
  assert.equal(first.props.key, undefined, 'La clé React ne doit pas rester dans les props')
  assert.equal(first.props.style['--dt-toast-hold'], '3000ms', 'Le hold CSS doit s’aligner sur le timer 4000 ms (3000 + 1000 de fade)')

  const second = toastOf({ id: 'toast-b', text: 'Deuxième message', tone: 'error' })
  assert.equal(second.key, 'toast-b')
  assert.notEqual(first.key, second.key, 'Deux notifications successives doivent changer de clé pour relancer l’animation')
})

test('W14 : un échec de sondage au texte identique réutilise le snap, sans reconstruire l’alert de lecture ; une nouvelle erreur peut toujours se mettre à jour', async () => {
  let attempt = 0
  const panel = loadStatefulPanel({
    queue: deskQueue(raceSnapshot()),
    fetch: (url) => {
      if (!new URL(url, 'http://fixture.local').pathname.endsWith('/state')) return Promise.resolve(raceResponse({ ok: true }))
      attempt += 1
      return Promise.resolve(raceResponse({ error: attempt < 3 ? 'same failure' : 'changed failure' }, 500))
    },
  })
  const refresh = panel.button('Actualiser')
  await refresh.props.onClick()
  const first = panel.snap()
  assert.ok(panel.nodes().some((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('same failure')))
  await refresh.props.onClick()
  assert.strictEqual(panel.snap(), first, 'Un échec au même texte et au même état doit renvoyer prev, pour éviter que la sondage ne répète')
  await refresh.props.onClick()
  assert.notStrictEqual(panel.snap(), first, 'Un changement de texte d’erreur reste une nouvelle notification')
  assert.equal(panel.snap().error, 'changed failure')
})

test('W14 : l’échec de vérification de mise à jour a un alert, retiré après une nouvelle vérification réussie', async () => {
  let attempt = 0
  const queue = deskQueue(raceSnapshot(), null, {}, 'settings')
  queue[14] = 'update'
  const panel = loadStatefulPanel({
    queue,
    fetch: (url) => {
      if (!new URL(url, 'http://fixture.local').pathname.endsWith('/update')) return Promise.resolve(raceResponse({ ok: true }))
      attempt += 1
      return Promise.resolve(attempt === 1
        ? raceResponse({ error: 'npm failed' }, 500)
        : raceResponse({ current: '0.9.286', latest: '0.9.286', hasUpdate: false }))
    },
  })
  const retry = panel.button('Relancer la vérification')
  assert.equal(await retry.props.onClick(), false)
  assert.equal(panel.nodes().filter((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('npm failed')).length, 1)
  assert.equal(await retry.props.onClick(), true)
  assert.equal(panel.nodes().filter((node) => node.props && node.props.role === 'alert' && a11yText(node).includes('npm failed')).length, 0)
})

// ── G3 : réglages → gate ──────────────────────────────────────────────────────
// La forme de GET /gates copie les quatre routes de lib/index.js : { ok, repo, sources, config, scopes }.
// Le panneau doit rendre les deux règles réelles du module fourni.
const [GATE_SECRET_RULE, GATE_PATH_RULE] = gatePayload('E:/work/demo').config.rules

const gateApiPayload = () => ({
  ok: true,
  repo: 'E:/work/demo',
  sources: [{ name: 'default', path: 'packages/dsh-gate/gates/default.json' }],
  config: {
    version: 1,
    name: 'default',
    rules: [GATE_SECRET_RULE, GATE_PATH_RULE],
    semantic: {
      enabled: false,
      model: 'group/deepseek-v4.1-flash-1017',
      prompt: 'Vérifiez les réponses concernant le dépôt.',
      baseURL: 'http://127.0.0.1:3425/v1',
    },
  },
  scopes: {
    default: { path: 'packages/dsh-gate/gates/default.json', exists: true, config: { rules: [GATE_SECRET_RULE, GATE_PATH_RULE] } },
    user: { path: '/home/u/.dsh/state/session-superagent/gates.json', exists: false, config: null },
    project: { path: 'E:/work/demo/.superagent/gates.json', exists: false, config: null },
    local: { path: 'E:/work/demo/.superagent/gates.local.json', exists: false, config: null },
  },
})

const gateSnapshot = () => ({
  loading: false,
  error: null,
  body: {
    credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
    gh: { ok: true, version: '2.0' },
    defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
    // workdir est la source du chemin du repo au niveau « projet » : le POST de gate doit l’emmener, pour que le serveur sache dans quel repo écrire
    watchers: [watcher('a/b', { id: 'a/b#s1', workdir: 'E:/work/demo' })],
  },
})

/**
 * Les slots d’état de la page gate = 24 du panneau principal + 12 propres à GateSettings.
 * L’ordre doit correspondre aux useState de GateSettings dans client.js (la file positionnelle s’ajoute seulement à la fin) :
 * data / loadError / scope / draft / advanced / sample / trigger / preview / models / busy / status / pendingSwitch
 *
 * `snapshot` sert à changer /state (par exemple remplacer le workdir du watcher = changer de repo) ; sans l’option, snapshot par défaut.
 */
const gateQueue = (over = {}) => {
  const queue = deskQueue(over.snapshot || gateSnapshot(), null, {}, 'settings')
  queue[14] = 'gate'
  return [...queue,
    'data' in over ? over.data : gateApiPayload(),
    over.loadError || '',
    over.scope || 'user',
    'draft' in over ? over.draft : null,
    over.advanced || '',
    over.sample || '',
    over.trigger || 'issue.reply',
    'preview' in over ? over.preview : null,
    over.models || { list: [], loading: false, error: '' },
    over.busy || '',
    'status' in over ? over.status : null,
    'pending' in over ? over.pending : null]
}

/** Index des slots d’état de GateSettings (après les slots deskQueue().length du panneau principal ; #29 ajoute gitlabToken à la fin → 25 slots).
 *  La confirmation de changement de portée/repo est le 12e slot. Contrat positionnel : quand deskQueue ajoute des slots à la fin, +1 ici en même temps. */
const GATE_SLOT = {
  data: 25, loadError: 26, scope: 27, draft: 28, advanced: 29, sample: 30,
  trigger: 31, preview: 32, models: 33, busy: 34, status: 35, pendingSwitch: 36,
}

// a11yText mange l’« arbre » ; lui donner un tableau de nœuds déjà walkés ne donne qu’une chaîne vide — ici on prend le texte par nœud.
const gateText = (nodes) => nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' | ')

const gateDraft = (rules, semantic) => ({
  rules: rules || [GATE_SECRET_RULE, GATE_PATH_RULE].map((rule) => ({ ...rule, enabled: true })),
  semantic: semantic || { enabled: true, model: 'group/deepseek-v4.1-flash-1017', prompt: 'Consigne de relecture', off: false },
})

test('La page réglages a une entrée « Règles de validation » (gate) en plus ; cliquer bascule vers la section gate', () => {
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, deskQueue(gateSnapshot(), null, {}, 'settings')))
  const nav = nodes.filter((n) => n.type === 'button' && (n.props.children || []).join('') === 'Règles de validation')
  assert.equal(nav.length, 1, 'La page réglages doit avoir « Règles de validation » (gate) dans le volet gauche')
  resetStateCalls()
  nav[0].props.onClick()
  assert.deepEqual(stateCalls().map((call) => call.next), ['gate'], 'Cliquer sur « Règles de validation » doit écrire la clé de section')
})

test('Portées de gate : par défaut lecture seule, « mienne » et « projet » modifiables', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const readOnlyNodes = walk(render(desk, gateQueue({ scope: 'default' })))
  const readOnlySwitches = readOnlyNodes.filter((n) => n.type === 'button' && n.props.role === 'switch'
    && String(n.props.id || '').startsWith('gate-rule-'))
  assert.equal(readOnlySwitches.length, 2, 'Un interrupteur par règle (deux au total)')
  assert.ok(readOnlySwitches.every((node) => node.props.disabled === true), 'Portée par défaut lecture seule : les interrupteurs de règles doivent être désactivés')
  const readOnlySemantic = readOnlyNodes.filter((n) => n.type === 'button' && n.props.id === 'gate-semantic-enabled')
  assert.equal(readOnlySemantic.length, 1, 'La portée par défaut doit aussi montrer l’interrupteur de revue sémantique')
  assert.equal(readOnlySemantic[0].props.disabled, true, 'Portée par défaut lecture seule : l’interrupteur de revue sémantique est aussi désactivé')
  assert.equal(readOnlyNodes.filter((n) => n.type === 'button' && (n.props.children || []).join('') === 'Enregistrer').length, 0,
    'La portée par défaut ne peut pas sauvegarder')
  assert.ok(gateText(readOnlyNodes).includes('Les règles par défaut sont fournies avec le plugin'), 'La portée par défaut doit dire clairement que c’est lecture seule')

  const editable = walk(render(desk, gateQueue({ scope: 'user' })))
  const toggles = editable.filter((n) => n.type === 'button' && n.props.role === 'switch'
    && String(n.props.id || '').startsWith('gate-rule-'))
  assert.ok(toggles.length === 2 && toggles.every((node) => node.props.disabled === false), 'À la portée « mienne », les interrupteurs de règles sont cliquables')
  assert.equal(editable.filter((n) => n.type === 'button' && (n.props.children || []).join('') === 'Enregistrer').length, 1,
    'La portée « mienne » doit avoir sauvegarder')
  assert.ok(gateText(editable).includes('votre configuration globale'), 'La portée « mienne » doit dire clairement où elle écrit')
  assert.ok(gateText(editable).includes('/home/u/.dsh/state/session-superagent/gates.json'), 'Le chemin du fichier de configuration doit s’afficher')
})

test('Changement de portée de gate : cliquer « projet » écrit scope=project', () => {
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, gateQueue({ scope: 'user' })))
  const radios = nodes.filter((n) => n.type === 'button' && n.props.role === 'radio')
  assert.deepEqual(radios.map((n) => (n.props.children || []).join('')), ['Par défaut (lecture seule)', 'Mes règles', 'Projet'],
    'Les trois portées doivent être là')
  resetStateCalls()
  radios[2].props.onClick()
  assert.ok(stateCalls().some((call) => call.next === 'project'), 'Cliquer « projet » doit écrire scope=project')
  const project = walk(render(desk, gateQueue({ scope: 'project' })))
  assert.ok(gateText(project).includes('suivent ainsi'), 'La portée projet doit dire clairement où elle écrit')
  assert.ok(gateText(project).includes('vous pouvez seulement désactiver la relecture par le modèle'), 'La portée projet ne peut pas changer de modèle : il faut l’expliquer')
})

test('La carte présente le libellé et la description en français et réserve le motif aux options avancées', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const closed = walk(render(desk, gateQueue({ scope: 'user' })))
  const closedText = gateText(closed)
  assert.ok(closedText.includes('Protéger les identifiants et les clés'), 'Libellé attendu dans la carte de règle')
  assert.ok(closedText.includes('Évitez les jetons'), 'Description attendue dans la carte de règle')
  assert.ok(!closedText.includes(GATE_SECRET_RULE.pattern), 'Le motif reste masqué par défaut')
  const disclosure = closed.filter((n) => n.props && n.props.role === 'button' && n.props['aria-controls'] === 'gate-rule-secret-body')
  assert.equal(disclosure.length, 1, 'Chaque règle doit avoir une ligne repliable « Options avancées » (avancé)')
  assert.equal(disclosure[0].props['aria-expanded'], false, 'Repliée par défaut')
  assert.ok(a11yText(disclosure[0]).includes('Options avancées'), 'La ligne repliable doit écrire « Options avancées »')

  const opened = walk(render(desk, gateQueue({ scope: 'user', advanced: 'secret' })))
  const openedText = gateText(opened)
  assert.ok(openedText.includes(GATE_SECRET_RULE.pattern), 'Le motif doit être accessible dans les options avancées')
  assert.ok(openedText.includes(GATE_SECRET_RULE.message), 'Le conseil de correction doit être accessible')
})

// Forme de GET /gates avec le contenu déjà écrit à une portée : désactivation à la portée / remplacement à la portée doivent tous deux être constructibles.
const gateApiWithLayer = (scope, layerRules, mergedRules = null) => {
  const base = gateApiPayload()
  return {
    ...base,
    config: mergedRules ? { ...base.config, rules: mergedRules } : base.config,
    scopes: {
      ...base.scopes,
      [scope]: { path: base.scopes[scope].path, exists: true, config: { name: scope, rules: layerRules } },
    },
  }
}

// La valeur de revue sémantique après fusion correspond à la configuration par défaut de gateApiPayload (éviter que « la sémantique n’a pas changé » s’écrive comme un changement).
const GATE_SEMANTIC_DERIVED = { enabled: false, model: 'group/deepseek-v4.1-flash-1017', prompt: 'Vérifiez les réponses concernant le dépôt.', off: false }

test('Sauvegarde de gate : les règles éteintes sont écrites enabled:false, les règles modifiées sont écrites ensemble, le succès doit avoir un reçu', async () => {
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({
      scope: 'user',
      draft: gateDraft([
        { ...GATE_SECRET_RULE, enabled: false },
        { ...GATE_PATH_RULE, enabled: true, message: 'Utilisez un chemin relatif au dépôt.' },
      ]),
    }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      const parsed = new URL(String(url), 'http://fixture.local')
      if (parsed.pathname.endsWith('/gates') && init.method === 'POST') {
        return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: '/home/u/.dsh/state/session-superagent/gates.json', config: {} }))
      }
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.url.includes('/gates') && item.init.method === 'POST')
  assert.ok(post, 'Le POST /gates doit vraiment partir')
  const payload = JSON.parse(post.init.body)
  assert.equal(payload.scope, 'user', 'Écrit à la portée « mienne »')
  assert.equal(payload.repo, 'E:/work/demo', 'La portée projet doit savoir dans quel repo écrire')
  assert.deepEqual(payload.config.rules.map((rule) => rule.id), ['secret', 'abs-path'], 'Les règles désactivées et les règles au texte modifié doivent toutes être écrites')
  const secret = payload.config.rules[0]
  assert.equal(secret.enabled, false, 'Éteindre doit s’écrire enabled:false, pas « cette portée ne remplace pas »')
  assert.equal(secret.type, 'regex', 'Désactiver doit aussi écrire la règle complète : une relance sans type serait jugée invalide par validateConfig')
  assert.equal(secret.pattern, GATE_SECRET_RULE.pattern, 'Désactiver doit conserver le contenu complet de la règle')
  const path = payload.config.rules[1]
  assert.equal(path.enabled, true, 'Les règles non éteintes doivent aussi s’écrire enabled:true')
  assert.equal(path.message, 'Utilisez un chemin relatif au dépôt.')
  assert.deepEqual(payload.config.semantic, { enabled: true, model: 'group/deepseek-v4.1-flash-1017', prompt: 'Consigne de relecture' })
  assert.ok(panel.nodes().some((node) => node.props && node.props.role === 'status' && /Configuration enregistrée/.test(String(node.props.children))),
    'Le succès de sauvegarde doit avoir un reçu')
  const reloads = requests.filter((item) => item.url.includes('/gates') && (!item.init.method || item.init.method === 'GET'))
  assert.equal(reloads.length, 1, 'Après une sauvegarde réussie, la configuration doit être relue (la carte revient au résultat de fusion des quatre portées)')
})

test('Interrupteur de gate : l’état de la carte vient de la fusion des quatre portées, les règles désactivées s’affichent éteintes', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const disabledSecret = { ...GATE_SECRET_RULE, enabled: false }
  const payload = gateApiWithLayer('user', [disabledSecret], [disabledSecret, GATE_PATH_RULE])

  const user = walk(render(desk, gateQueue({ scope: 'user', data: payload })))
  const switchOf = (id, nodes) => nodes.find((n) => n.type === 'button' && n.props.role === 'switch' && n.props.id === 'gate-rule-' + id + '-switch')
  assert.equal(switchOf('secret', user).props['aria-checked'], false, 'Après fusion, une règle désactivée doit avoir l’interrupteur éteint')
  assert.equal(switchOf('abs-path', user).props['aria-checked'], true, 'Une règle non désactivée reste normalement allumée')
  const text = gateText(user)
  assert.ok(text.includes('Désactivée à ce niveau'), 'Il doit être dit que cette règle est désactivée à cette portée : ' + text.slice(0, 240))
  assert.ok(!text.includes('Désactiver annule seulement la surcharge'), 'Ne plus dire « éteindre fait seulement que cette portée ne remplace pas »')
  assert.ok(!text.includes('Une désactivation n’agit que sur la surcharge'), 'L’explication du bas non plus ne doit pas dire « éteindre veut seulement dire ne pas remplacer »')
  assert.ok(!text.includes('La règle du même nom reste en vigueur'), 'Ne plus dire que la règle homonyme de la portée supérieure continue de s’appliquer')
  assert.ok(text.includes('Règles actives : 1 / 2'), 'Le comptage des règles se calcule d’après les interrupteurs après fusion : ' + text.slice(0, 240))

  const readOnly = walk(render(desk, gateQueue({ scope: 'default', data: payload })))
  const readOnlySecret = switchOf('secret', readOnly)
  assert.equal(readOnlySecret.props['aria-checked'], false, 'La portée par défaut est lecture seule, mais l’état s’affiche d’après la fusion')
  assert.equal(readOnlySecret.props.disabled, true, 'La portée par défaut reste non cliquable')
  assert.ok(gateText(readOnly).includes('Règle désactivée : elle ne participe pas aux vérifications.'), 'La portée lecture seule doit dire honnêtement la désactivation')
})

test('Interrupteur de gate : basculer seulement l’interrupteur compte comme changement, la sauvegarde n’écrit que cette enabled:false', async () => {
  const queue = gateQueue({
    scope: 'user',
    draft: gateDraft([{ ...GATE_SECRET_RULE, enabled: false }, { ...GATE_PATH_RULE, enabled: true }], GATE_SEMANTIC_DERIVED),
  })
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, queue))
  assert.ok(gateText(nodes).includes('Modifications non enregistrées'), 'Basculer seulement l’interrupteur doit compter comme « non sauvegardé » : ' + gateText(nodes).slice(0, 240))
  const save = nodes.find((n) => n.type === 'button' && (n.props.children || []).join('') === 'Enregistrer')
  assert.equal(save.props.disabled, false, 'Basculer seulement l’interrupteur doit aussi permettre de cliquer sur sauvegarder')

  const requests = []
  const panel = loadStatefulPanel({
    queue,
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: '/home/u/.dsh/state/session-superagent/gates.json', config: {} }))
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const payload = JSON.parse(post.init.body)
  assert.deepEqual(payload.config.rules.map((rule) => rule.id), ['secret'], 'N’écrire que cette règle modifiée')
  assert.equal(payload.config.rules[0].enabled, false)
})

test('Interrupteur de gate : rouvrir écrit la règle complète + enabled:true', async () => {
  const disabledSecret = { ...GATE_SECRET_RULE, enabled: false }
  const data = gateApiWithLayer('user', [disabledSecret], [disabledSecret, GATE_PATH_RULE])
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: '/home/u/.dsh/state/session-superagent/gates.json', config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  const switchOf = () => panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch')
  assert.equal(switchOf().props['aria-checked'], false)
  switchOf().props.onClick()
  assert.equal(switchOf().props['aria-checked'], true, 'Un clic sur l’interrupteur doit vraiment l’allumer')
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const sent = JSON.parse(post.init.body).config.rules
  const secret = sent.find((rule) => rule.id === 'secret')
  assert.ok(secret, 'La réactivation doit écrire la règle complète à cette portée')
  assert.equal(secret.enabled, true, 'Rouvrir écrit enabled:true')
  assert.equal(secret.type, 'regex', 'Ne pas écrire seulement { id, enabled:true } : l’absence de type serait jugée invalide')
  assert.equal(secret.pattern, GATE_SECRET_RULE.pattern, 'La réactivation doit écrire la règle complète, pas une coquille vide')
  assert.equal(sent.length, 1, 'L’autre n’a pas été touchée, pas besoin de l’écrire')
})

test('Sauvegarde de gate : le remplacement déjà présent à cette portée n’est pas supprimé par une autre action de sauvegarde', async () => {
  const base = gateApiPayload()
  const ownPath = { ...GATE_PATH_RULE, message: 'Consigne de ce niveau' }
  const data = {
    ...base,
    config: { ...base.config, rules: [GATE_SECRET_RULE, ownPath] },
    scopes: { ...base.scopes, user: { path: base.scopes.user.path, exists: true, config: { name: 'user', rules: [ownPath] } } },
  }
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: base.scopes.user.path, config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch').props.onClick()
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const sent = JSON.parse(post.init.body).config.rules
  assert.deepEqual(sent.map((rule) => rule.id), ['abs-path', 'secret'], 'Les règles existantes de cette portée + la règle nouvellement désactivée doivent toutes être là')
  const kept = sent.find((rule) => rule.id === 'abs-path')
  assert.equal(kept.message, 'Consigne de ce niveau', 'Le remplacement de cette portée qui n’a pas été touché ne doit pas être supprimé en catimini par la sauvegarde')
  assert.equal(kept.enabled, true)
  assert.equal(sent.find((rule) => rule.id === 'secret').enabled, false)
})

test('Échec de sauvegarde de gate : la cause doit être claire, pas de rapport de succès', async () => {
  const panel = loadStatefulPanel({
    queue: gateQueue({
      scope: 'user',
      draft: gateDraft([{ ...GATE_PATH_RULE, enabled: true, message: 'Consigne modifiée' }]),
    }),
    fetch: (url, init = {}) => {
      const parsed = new URL(String(url), 'http://fixture.local')
      if (parsed.pathname.endsWith('/gates') && init.method === 'POST') {
        return Promise.resolve(raceResponse({ ok: false, error: 'Règles actives : id en double · secret' }, 400))
      }
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await panel.button('Enregistrer').props.onClick()
  const nodes = panel.nodes()
  assert.ok(nodes.some((node) => node.props && node.props.role === 'alert' && /Échec de l’enregistrement : Règles actives : id en double/.test(a11yText(node))),
    'L’échec de sauvegarde doit avoir un alert, texte commençant par « Échec de l’enregistrement » (échec de sauvegarde) et expliquant la cause')
  assert.ok(!nodes.some((node) => node.props && node.props.role === 'status' && /Configuration enregistrée/.test(String(node.props.children))),
    'Un échec ne doit pas rapporter le succès')
})

test('Aperçu de gate : la requête porte déclencheur/corps/interrupteur sémantique ; correspondance et passage ont tous deux un résultat clair', async () => {
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({
      scope: 'user',
      sample: 'Exemple ghp_abcdefghijklmnopqrstuvwxyz0123',
      trigger: 'merge',
      draft: gateDraft(),
    }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      const parsed = new URL(String(url), 'http://fixture.local')
      if (parsed.pathname.endsWith('/gates/preview')) {
        return Promise.resolve(raceResponse({
          ok: false,
          trigger: 'merge',
          hits: [{ id: 'secret', label: GATE_SECRET_RULE.label, severity: 'error', message: GATE_SECRET_RULE.message }],
          semantic: { skipped: true },
        }))
      }
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await panel.button('Lancer l’aperçu').props.onClick()
  const post = requests.find((item) => item.url.includes('/gates/preview'))
  assert.ok(post, 'L’appel à /gates/preview doit vraiment partir')
  const payload = JSON.parse(post.init.body)
  assert.equal(payload.trigger, 'merge')
  assert.equal(payload.body, 'Exemple ghp_abcdefghijklmnopqrstuvwxyz0123', 'Le corps doit être emporté tel quel')
  assert.equal(payload.semantic, true, 'Fusion + revue sémantique allumée : l’interrupteur doit être emporté')
  assert.ok(gateText(panel.nodes()).includes('Règles déclenchées : 1 au total'), 'La correspondance doit donner le nombre : ' + gateText(panel.nodes()).slice(0, 200))

  const passed = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', preview: { ok: true, hits: [], semantic: { skipped: true } } }),
    fetch: () => Promise.resolve(raceResponse(gateApiPayload())),
  })
  assert.ok(gateText(passed.nodes()).includes('Validation réussie : aucun blocage'), 'Sans correspondance, il doit dire « passage »')

  const failed = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', preview: { ok: false, hits: [], failed: 'HTTP 500' } }),
    fetch: () => Promise.resolve(raceResponse(gateApiPayload())),
  })
  assert.ok(failed.nodes().some((node) => node.props && node.props.role === 'alert' && /Échec de l’aperçu/.test(a11yText(node))),
    'L’échec de l’aperçu doit avoir un alert')
})

test('« Optimiser l’invite » de gate : en cas de succès, réécriture dans le champ ; en cas d’échec, l’erreur', async () => {
  const requests = []
  const okPanel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', draft: gateDraft(null, { enabled: true, model: 'm-1', prompt: 'Ancienne consigne', off: false }) }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      const parsed = new URL(String(url), 'http://fixture.local')
      if (parsed.pathname.endsWith('/gates/optimize')) return Promise.resolve(raceResponse({ ok: true, text: 'Consigne plus claire' }))
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await okPanel.button('Optimiser la consigne avec le modèle').props.onClick()
  const post = requests.find((item) => item.url.includes('/gates/optimize'))
  assert.ok(post, 'L’appel à /gates/optimize doit vraiment partir')
  assert.deepEqual(JSON.parse(post.init.body), { repo: 'E:/work/demo', prompt: 'Ancienne consigne', model: 'm-1' })
  const area = okPanel.nodes().find((node) => node.type === 'textarea' && node.props.id === 'gate-semantic-prompt')
  assert.equal(area.props.value, 'Consigne plus claire', 'En cas de succès, la nouvelle invite doit être réécrite dans le champ')
  assert.ok(gateText(okPanel.nodes()).includes('La consigne a été mise à jour'), 'Le succès doit avoir un reçu')

  const badPanel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', draft: gateDraft() }),
    fetch: (url) => {
      const parsed = new URL(String(url), 'http://fixture.local')
      if (parsed.pathname.endsWith('/gates/optimize')) {
        return Promise.resolve(raceResponse({ ok: false, error: 'Échec de la révision · HTTP 502' }, 502))
      }
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  await badPanel.button('Optimiser la consigne avec le modèle').props.onClick()
  assert.ok(badPanel.nodes().some((node) => node.props && node.props.role === 'alert' && /Échec de la révision/.test(a11yText(node))),
    'L’échec de l’optimisation doit avoir un alert')
})

test('Liste déroulante des modèles de gate : la liste vient de /gates/models, la valeur courante ne se perd pas', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, gateQueue({
    scope: 'user',
    models: { repo: 'E:/work/demo', list: [{ id: 'gpt-x', label: 'GPT X' }], loading: false, error: '' },
    draft: gateDraft(null, { enabled: true, model: 'old-model', prompt: 'p', off: false }),
  })))
  const select = nodes.find((n) => n.type === 'select' && n.props.id === 'gate-semantic-model')
  assert.ok(select, 'La liste déroulante des modèles doit exister')
  assert.deepEqual((select.props.children || []).map((option) => option.props.value), ['old-model', 'gpt-x'],
    'La valeur courante en premier, la liste de la passerelle derrière')
  assert.equal(select.props.disabled, false, 'À la portée « mienne », on peut changer de modèle')

  const empty = walk(render(desk, gateQueue({ scope: 'user', draft: gateDraft(null, { enabled: true, model: '', prompt: 'p', off: false }) })))
  const emptySelect = empty.find((n) => n.type === 'select' && n.props.id === 'gate-semantic-model')
  assert.deepEqual((emptySelect.props.children || []).map((option) => option.props.value), [''],
    'Même sans modèle récupérable, il doit y avoir un élément affichable')
  assert.ok(gateText(empty).includes('Charger la liste des modèles'), 'Une entrée de relecture doit exister')
})

// ── U2 (correctifs Q1-F2 / F3 / F7) ───────────────────────────────────────────
// Ces trois manques sont tous « une sauvegarde qui écrase toute la portée » : quand la config composite porte semantic / extends,
// modifier une seule règle dans le panneau les perdait aussi. Ci-dessous, le **vrai paquet gate** fait l’écriture sur disque + la fusion des quatre portées + la frontière modèle —
// pas seulement l’affirmation de la forme du POST.

/** Lit un repo avec le vrai paquet gate et construit la réponse de GET /gates (scopes a la forme brute de readGateScope côté serveur). */
const realGateData = (repo, env) => {
  const loaded = loadGateConfig({ repo, env })
  const scopes = {}
  for (const name of ['default', 'user', 'project', 'local']) {
    const value = readGateScope(name, { repo, env })
    scopes[name] = { path: value.path, exists: Boolean(value.config), config: value.config }
  }
  return { ok: true, repo, sources: loaded.sources, config: loaded.config, scopes }
}

test('Sauvegarde de gate : le semantic de cette portée est réécrit tel quel, la relecture après sauvegarde le conserve toujours (Q1-F2 A)', async () => {
  const repo = tempDir('gate-u2-semantic-user-')
  const env = { ...process.env, DSH_GATE_USER_CONFIG: join(repo, '.superagent', 'user-gates.json') }
  mkdirSync(join(repo, '.superagent'), { recursive: true })
  writeGateConfig('user', {
    name: 'user',
    semantic: {
      enabled: true,
      baseURL: 'http://my-gateway.example/v1',
      model: 'my-model',
      mode: 'block',
      timeoutMs: 30000,
      maxInputChars: 20000,
      prompt: 'Ma consigne de relecture',
    },
    rules: [],
  }, { repo, env })
  const data = realGateData(repo, env)
  const rawUserSemantic = data.scopes.user.config.semantic
  assert.equal(rawUserSemantic.enabled, true, 'Préalable : la revue sémantique de cette portée est allumée')
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: data.scopes.user.path, config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  // Bascule une seule règle, sans toucher à la revue sémantique
  panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch').props.onClick()
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const sent = JSON.parse(post.init.body).config
  assert.deepEqual(sent.semantic, rawUserSemantic, 'Le semantic existant de cette portée doit être réécrit tel quel (y compris le mode non affiché par le panneau)')

  // Écriture réelle sur disque + fusion des quatre portées : la revue sémantique et la désactivation de règle sont toujours là
  writeGateConfig('user', sent, { repo, env })
  const reread = loadGateConfig({ repo, env })
  assert.equal(reread.config.semantic.enabled, true, 'Relecture après sauvegarde : la revue sémantique reste allumée')
  assert.equal(reread.config.semantic.model, 'my-model', 'Le modèle n’est pas écrasé')
  assert.equal(reread.config.semantic.mode, 'block', 'Le mode non affiché par le panneau non plus n’est pas écrasé')
  assert.equal(reread.config.semantic.baseURL, 'http://my-gateway.example/v1', 'L’adresse de passerelle personnalisée n’est pas écrasée')
  assert.equal(reread.config.semantic.timeoutMs, 30000, 'Le timeout n’est pas écrasé')
  assert.equal(reread.config.semantic.maxInputChars, 20000, 'La limite du corps n’est pas écrasée')
  assert.equal(reread.config.rules.find((rule) => rule.id === 'secret').enabled, false, 'La désactivation de règle dans la même sauvegarde prend aussi effet')

  // Frontière de requête modèle : sémantique allumée, merge demande le modèle 1 fois (le contre-exemple positif prouve que le compteur n’est pas mort)
  const calls = []
  const gate = createGate({
    config: reread.config,
    semanticOptions: { fetchImpl: () => { calls.push(1); throw new Error('stub') } },
  })
  const result = await gate.check({ trigger: 'merge', text: 'La correction est terminée et testée.' })
  assert.equal(calls.length, 1, 'Revue sémantique allumée : merge demande le modèle')
  assert.equal(result.semantic.skipped, false)
})

test('Sauvegarde de gate : en ne changeant que l’interrupteur sémantique, les champs non exposés baseURL/mode/timeout ne se perdent pas (Q2-F1 ③)', async () => {
  const repo = tempDir('gate-u2-semantic-fields-')
  const env = { ...process.env, DSH_GATE_USER_CONFIG: join(repo, 'user-gates.json') }
  writeGateConfig('user', {
    name: 'user',
    semantic: {
      enabled: false,
      baseURL: 'http://my-gateway.example/v1',
      model: 'my-model',
      mode: 'block',
      timeoutMs: 30000,
      maxInputChars: 20000,
      prompt: 'Ma consigne',
    },
    rules: [],
  }, { repo, env })
  const data = realGateData(repo, env)
  const rawSemantic = data.scopes.user.config.semantic
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: data.scopes.user.path, config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  const toggle = panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-semantic-enabled')
  assert.equal(toggle.props['aria-checked'], false, 'Préalable : la revue sémantique de cette portée est éteinte')
  toggle.props.onClick()
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const sent = JSON.parse(post.init.body).config
  assert.equal(sent.semantic.enabled, true, 'Le panneau a changé l’interrupteur')
  for (const key of ['baseURL', 'model', 'mode', 'timeoutMs', 'maxInputChars', 'prompt']) {
    assert.equal(sent.semantic[key], rawSemantic[key], 'Les champs non affichés par le panneau doivent être conservés tels quels : ' + key)
  }
  writeGateConfig('user', sent, { repo, env })
  const reread = loadGateConfig({ repo, env })
  assert.equal(reread.config.semantic.baseURL, 'http://my-gateway.example/v1', 'Après relecture, la passerelle personnalisée est toujours là')
  assert.equal(reread.config.semantic.timeoutMs, 30000, 'Après relecture, le timeout est toujours là')
})

test('Sauvegarde de gate : le semantic:false de la portée projet ne redemande pas le modèle à cause d’une sauvegarde sans rapport (Q1-F2 B)', async () => {
  const repo = tempDir('gate-u2-semantic-project-')
  const env = { ...process.env, DSH_GATE_USER_CONFIG: join(repo, 'no-user.json') }
  mkdirSync(join(repo, '.superagent'), { recursive: true })
  // La portée « mienne » a la revue sémantique allumée, la portée projet l’éteint explicitement — c’est l’extinction au niveau projet qui est la frontière réellement efficace
  writeGateConfig('user', { name: 'user', semantic: { enabled: true, model: 'my-model' }, rules: [] }, { repo, env })
  const projectFile = join(repo, '.superagent', 'gates.json')
  writeFileSync(projectFile, JSON.stringify({
    name: 'project',
    semantic: false,
    rules: [{ ...GATE_PATH_RULE, message: 'Consigne du projet' }],
  }))
  const data = realGateData(repo, env)
  assert.equal(data.scopes.user.config.semantic.enabled, true, 'Préalable : la portée « mienne » a la revue sémantique allumée')
  assert.equal(data.config.semantic.enabled, false, 'Préalable : le semantic:false de la portée projet remplace la portée supérieure')

  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'project', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'project', path: data.scopes.project.path, config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch').props.onClick()
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  const sent = JSON.parse(post.init.body).config
  assert.equal(sent.semantic, false, 'Le semantic:false existant de la portée projet doit être réécrit tel quel, ne pas se perdre parce qu’on n’a changé qu’une règle')

  writeGateConfig('project', sent, { repo, env })
  const reread = loadGateConfig({ repo, env })
  assert.equal(reread.config.semantic.enabled, false, 'Relecture après sauvegarde : la portée projet a toujours la revue sémantique éteinte')
  assert.equal(reread.config.rules.find((rule) => rule.id === 'secret').enabled, false, 'Le changement de règle dans la même sauvegarde prend aussi effet')

  // Frontière de requête modèle : portée projet éteinte → merge ne doit pas demander le modèle ; le contre-exemple positif prouve que le même compteur peut compter jusqu’à 1
  const calls = []
  const gate = createGate({
    config: reread.config,
    semanticOptions: { fetchImpl: () => { calls.push(1); throw new Error('Appel au modèle inattendu') } },
  })
  const result = await gate.check({ trigger: 'merge', text: 'La correction est terminée et testée.' })
  assert.equal(calls.length, 0, 'Revue sémantique éteinte au niveau projet : merge ne doit pas demander le modèle')
  assert.equal(result.semantic.skipped, true)
  const positive = createGate({
    config: { rules: [], semantic: { enabled: true, baseURL: 'http://stub.local', model: 'm' } },
    semanticOptions: { fetchImpl: () => { calls.push(1); throw new Error('stub') } },
  })
  await positive.check({ trigger: 'merge', text: 'La correction est terminée et testée.' })
  assert.equal(calls.length, 1, 'Contre-exemple positif : sémantique allumée, le modèle est bien demandé')
})

test('Sauvegarde de gate : quand cette portée a extends, la sauvegarde est refusée, les règles partagées ne disparaissent pas (Q1-F3)', async () => {
  const repo = tempDir('gate-u2-extends-')
  const env = { ...process.env, DSH_GATE_USER_CONFIG: join(repo, 'no-user.json') }
  mkdirSync(join(repo, '.superagent'), { recursive: true })
  writeFileSync(join(repo, '.superagent', 'shared.json'), JSON.stringify({
    version: 1,
    name: 'shared',
    rules: [GATE_SECRET_RULE, GATE_PATH_RULE],
  }))
  const projOnly = {
    id: 'proj-only', label: 'Règle propre au projet', description: 'Uniquement dans ce dépôt.', severity: 'warn',
    triggers: ['issue.reply'], type: 'contains', value: 'Publication', message: 'Attendez avant de publier.',
  }
  const projectFile = join(repo, '.superagent', 'gates.json')
  writeFileSync(projectFile, JSON.stringify({ name: 'project', extends: './shared.json', rules: [projOnly] }))
  const data = realGateData(repo, env)
  assert.equal(data.scopes.project.config.extends, './shared.json', 'Préalable : la portée projet a bien écrit extends')
  assert.ok(data.config.rules.some((rule) => rule.id === 'secret'), 'Préalable : les règles partagées du fichier de base extends sont fusionnées')

  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'project', data }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      return Promise.resolve(raceResponse(data))
    },
  })
  panel.nodes().find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch').props.onClick()
  const save = panel.button('Enregistrer')
  assert.equal(save.props.disabled, true, 'Quand cette portée a extends, la sauvegarde doit être désactivée')
  await save.props.onClick()
  assert.ok(!requests.some((item) => item.init.method === 'POST'), 'Ne doit pas POST /gates pour écraser extends')
  const nodes = panel.nodes()
  assert.ok(nodes.some((node) => node.props && node.props.role === 'alert' && /extends/.test(a11yText(node))),
    'Un alert doit expliquer pourquoi la sauvegarde est impossible')
  assert.ok(/Modifiez directement le fichier de configuration/.test(gateText(nodes)), 'L’étape suivante doit être donnée : modifier le fichier de configuration à la main')

  // Le vrai fichier n’a pas été touché : extends et les règles partagées sont toujours là
  const reread = loadGateConfig({ repo, env })
  for (const id of ['secret', 'abs-path', 'proj-only']) {
    assert.ok(reread.config.rules.some((rule) => rule.id === id), 'Les règles partagées/projet ne doivent pas disparaître : ' + id)
  }
  assert.equal(JSON.parse(readFileSync(projectFile, 'utf8')).extends, './shared.json', 'L’extends sur le disque n’est pas écrasé')
})

test('Désactivation de gate : quand la désactivation vient de la portée locale, la priorité locale est dite honnêtement, sans promettre de restauration en un clic (Q1-F7)', () => {
  const base = gateApiPayload()
  const disabledSecret = { ...GATE_SECRET_RULE, enabled: false }
  const data = {
    ...base,
    config: { ...base.config, rules: [disabledSecret, GATE_PATH_RULE] },
    scopes: {
      ...base.scopes,
      local: { path: 'E:/work/demo/.superagent/gates.local.json', exists: true, config: { name: 'local', rules: [disabledSecret] } },
    },
  }
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, gateQueue({ scope: 'user', data })))
  const secretSwitch = nodes.find((n) => n.type === 'button' && n.props.id === 'gate-rule-secret-switch')
  assert.equal(secretSwitch.props['aria-checked'], false, 'Après fusion, c’est désactivé')
  assert.equal(secretSwitch.props.disabled, true, 'La portée locale a la priorité : l’interrupteur du panneau ne doit pas feindre qu’il peut changer')
  const text = gateText(nodes)
  assert.ok(text.includes('niveau local'), 'Il doit être dit que c’est la portée locale qui a désactivé : ' + text.slice(0, 260))
  assert.ok(text.includes('modifiez directement ce fichier'), 'L’étape suivante doit être donnée : modifier le fichier de configuration local à la main')
  assert.ok(!text.includes('la restaurer en un clic'), 'Ne pas promettre de restauration en un clic (la portée locale a la priorité maximale)')
  assert.ok(!text.includes('activez pour remplacer la règle complète à ce niveau'), 'Ne plus dire « écrire à cette portée suffit à restaurer »')
  const localTag = nodes.find((node) => node.type === 'span'
    && String(node.props && node.props.className || '').includes('dt-tag')
    && (node.props.children || []).join('') === 'Local')
  assert.ok(localTag, 'La carte doit avoir l’étiquette de source « Local » (locale), sinon on ne voit pas qui a désactivé')
})

test('Portée projet de gate : quand semantic:false, le texte du bas et l’aperçu utilisent tous deux « actuellement désactivée » (actuel : éteint) (Q2-F3)', async () => {
  const base = gateApiPayload()
  const data = {
    ...base,
    // La valeur fusionnée reste l’enabled:true hérité de la portée supérieure, mais la portée projet a écrit false explicitement — les deux rendements doivent être cohérents.
    config: { ...base.config, semantic: { ...base.config.semantic, enabled: true } },
    scopes: {
      ...base.scopes,
      project: { path: base.scopes.project.path, exists: true, config: { name: 'project', semantic: false, rules: [] } },
    },
  }
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'project', data, trigger: 'merge', sample: 'La correction est terminée et testée.' }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST' && String(url).includes('/gates/preview')) {
        return Promise.resolve(raceResponse({ ok: true, trigger: 'merge', hits: [], semantic: { skipped: true } }))
      }
      return Promise.resolve(raceResponse(data))
    },
  })
  const nodes = panel.nodes()
  const offToggle = nodes.find((n) => n.type === 'button' && n.props.id === 'gate-semantic-off')
  assert.equal(offToggle.props['aria-checked'], true, 'L’interrupteur « Désactiver la relecture par le modèle pour ce projet » (éteindre la revue sémantique dans ce projet) est allumé')
  const text = gateText(nodes)
  assert.ok(text.includes('actuellement désactivée'), 'Le bas doit dire « actuellement désactivée » (actuel : éteint) : ' + text.slice(-320))
  assert.ok(!text.includes('Actuellement activée'), '« Actuellement activée » (actuel : allumé) ne doit pas apparaître sur le même écran')
  await panel.button('Lancer l’aperçu').props.onClick()
  const post = requests.find((item) => item.url.includes('/gates/preview'))
  assert.ok(post, 'L’appel à l’aperçu doit vraiment partir')
  assert.equal(JSON.parse(post.init.body).semantic, false, 'Portée projet éteinte : l’aperçu ne doit pas porter semantic:true')
  const previewText = gateText(panel.nodes())
  assert.ok(previewText.includes('Cet événement permet une relecture par le modèle (actuellement désactivée)'), 'La zone d’aperçu doit aussi dire clairement « actuel : éteint » : ' + previewText.slice(-240))
  assert.ok(!previewText.includes('Cet événement prévoit aussi une relecture par le modèle'), 'Éteinte, ne doit pas dire « la revue sémantique sera ajoutée »')

  // Contre-exemple positif : sémantique allumée, la zone d’aperçu dit honnêtement « sera ajoutée ».
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const enabledNodes = walk(render(desk, gateQueue({ scope: 'user', trigger: 'merge', draft: gateDraft() })))
  assert.ok(gateText(enabledNodes).includes('Cet événement prévoit aussi une relecture par le modèle'), 'Sémantique allumée : la zone d’aperçu doit dire qu’elle sera ajoutée')
})

// ── U1 (v3) : sémantique du panneau / extends false / bascule dirty ───────────────
// Les trois sont « la valeur affichée par le panneau ne correspond pas à ce qui sera réellement écrit sur disque » : interrupteur allumé quand la portée utilisateur a semantic:false,
// extends:false traité comme une règle partagée et sauvegarde refusée, changement de portée/repo qui vide le brouillon quand il y en a un.

test('Portée utilisateur de gate semantic:false : interrupteur / bas / aperçu affichent tous trois « éteint » de façon cohérente (U1-A)', async () => {
  const base = gateApiPayload()
  // Le résultat de fusion des quatre portées reste l’enabled:true hérité de la portée supérieure, mais la portée « mienne » a écrit semantic:false explicitement.
  const data = {
    ...base,
    config: { ...base.config, semantic: { ...base.config.semantic, enabled: true } },
    scopes: {
      ...base.scopes,
      user: { path: base.scopes.user.path, exists: true, config: { name: 'user', semantic: false, rules: [] } },
    },
  }
  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data, trigger: 'merge', sample: 'La correction est terminée et testée.' }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST' && String(url).includes('/gates/preview')) {
        return Promise.resolve(raceResponse({ ok: true, trigger: 'merge', hits: [], semantic: { skipped: true } }))
      }
      return Promise.resolve(raceResponse(data))
    },
  })
  const toggle = panel.nodes().find((node) => node.type === 'button' && node.props.id === 'gate-semantic-enabled')
  assert.equal(toggle.props['aria-checked'], false, 'Cette portée a écrit semantic:false : l’interrupteur doit être éteint')
  const text = gateText(panel.nodes())
  assert.ok(text.includes('actuellement désactivée'), 'Le bas doit dire « actuellement désactivée » (actuel : éteint) : ' + text.slice(-320))
  assert.ok(!text.includes('Actuellement activée'), '« Actuellement activée » ne doit pas apparaître sur le même écran')
  await panel.button('Lancer l’aperçu').props.onClick()
  const previewPost = requests.find((item) => item.url.includes('/gates/preview'))
  assert.ok(previewPost, 'L’appel à l’aperçu doit vraiment partir')
  assert.equal(JSON.parse(previewPost.init.body).semantic, false, 'Cette portée éteinte : l’aperçu ne doit pas demander la revue sémantique')
  assert.ok(gateText(panel.nodes()).includes('Cet événement permet une relecture par le modèle (actuellement désactivée)'),
    'La zone d’aperçu doit aussi dire clairement « actuel : éteint » : ' + gateText(panel.nodes()).slice(-240))

  // Contre-exemple positif inversé : après avoir allumé l’interrupteur, semantic:false doit vraiment être écrivable (pas « consultation seule »).
  const saved = []
  const savePanel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', data }),
    fetch: (url, init = {}) => {
      saved.push({ url: String(url), init })
      if (init.method === 'POST') return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: data.scopes.user.path, config: {} }))
      return Promise.resolve(raceResponse(data))
    },
  })
  savePanel.nodes().find((node) => node.type === 'button' && node.props.id === 'gate-semantic-enabled').props.onClick()
  assert.equal(savePanel.nodes().find((node) => node.type === 'button' && node.props.id === 'gate-semantic-enabled').props['aria-checked'],
    true, 'Après avoir allumé l’interrupteur, il doit s’afficher allumé')
  await savePanel.button('Enregistrer').props.onClick()
  const savePost = saved.find((item) => item.init.method === 'POST')
  assert.ok(savePost, 'Après avoir allumé l’interrupteur, la sauvegarde doit être possible')
  const sentSemantic = JSON.parse(savePost.init.body).config.semantic
  assert.equal(sentSemantic.enabled, true, 'La sauvegarde doit vraiment remplacer semantic:false par enabled:true')
  assert.equal(sentSemantic.model, base.config.semantic.model, 'À l’allumage, le modèle hérité est toujours conservé')
  assert.equal(sentSemantic.prompt, base.config.semantic.prompt, 'À l’allumage, l’invite héritée est toujours conservée')
})

test('Gate extends:false / "none" peuvent être sauvegardés, réécriture telle quelle sur disque (U1-B)', async () => {
  const projOnly = {
    id: 'proj-only', label: 'Règle propre au projet', description: 'Uniquement dans ce dépôt.', severity: 'warn',
    triggers: ['issue.reply'], type: 'contains', value: 'Publication', message: 'Attendez avant de publier.',
  }
  const payloadFor = (extendsValue) => {
    const base = gateApiPayload()
    return {
      ...base,
      config: { ...base.config, rules: [GATE_SECRET_RULE, GATE_PATH_RULE, projOnly] },
      scopes: {
        ...base.scopes,
        project: {
          path: base.scopes.project.path, exists: true,
          config: { name: 'project', extends: extendsValue, rules: [projOnly] },
        },
      },
    }
  }

  for (const value of ['none', false]) {
    const data = payloadFor(value)
    const requests = []
    const panel = loadStatefulPanel({
      queue: gateQueue({ scope: 'project', data }),
      fetch: (url, init = {}) => {
        requests.push({ url: String(url), init })
        if (init.method === 'POST') {
          return Promise.resolve(raceResponse({ ok: true, scope: 'project', path: data.scopes.project.path, config: {} }))
        }
        return Promise.resolve(raceResponse(data))
      },
    })
    // D’abord modifier une règle pour créer dirty : ainsi « sauvegarde désactivée » ne peut venir que du verdict extends, pas de « aucun changement ».
    panel.nodes().find((node) => node.type === 'button' && node.props.id === 'gate-rule-secret-switch').props.onClick()
    const save = panel.button('Enregistrer')
    assert.equal(save.props.disabled, false, 'extends:' + String(value) + ' n’est pas une règle partagée : la sauvegarde doit être possible')
    const text = gateText(panel.nodes())
    assert.ok(!text.includes('Règles partagées'), 'Ne pas dire de extends:' + String(value) + ' que c’est une règle partagée : ' + text.slice(-320))
    assert.ok(text.includes('conserve ce réglage'), 'Il doit être dit que cet élément est conservé tel quel : ' + text.slice(-320))
    await save.props.onClick()
    const post = requests.find((item) => item.init.method === 'POST')
    assert.ok(post, 'extends:' + String(value) + ' : le POST /gates doit vraiment partir')
    assert.equal(JSON.parse(post.init.body).config.extends, value,
      'extends:' + String(value) + ' doit être réécrit tel quel (sinon la sémantique replace redevient merge)')

    // Vraie écriture sur disque : la forme du POST du panneau est confiée au vrai paquet gate (la chaîne côté serveur), extends et la sémantique replace sont toujours là.
    const repo = tempDir('gate-u1-extends-' + String(value) + '-')
    const env = { ...process.env, DSH_GATE_USER_CONFIG: join(repo, 'no-user.json') }
    const checked = validateConfig(JSON.parse(post.init.body).config)
    assert.equal(checked.ok, true, 'La config émise par le panneau doit passer la validation serveur : ' + String(value))
    writeGateConfig('project', checked.config, { repo, env })
    const disk = JSON.parse(readFileSync(join(repo, '.superagent', 'gates.json'), 'utf8'))
    assert.equal(disk.extends, value, 'extends:' + String(value) + ' est toujours sur le disque')
    const reread = loadGateConfig({ repo, env })
    assert.equal(reread.config.rules.some((rule) => rule.id === 'abs-path'), false,
      'La sémantique replace de extends:' + String(value) + ' est toujours là (les règles du niveau par défaut non réécrites à cette portée ne doivent pas se re-fusionner)')
  }
})

test('Gate extends sous forme partagée (chaîne / objet / true) toujours refusé explicitement, l’erreur nomme la forme et le chemin (U1-C)', async () => {
  const cases = [
    { value: './shared.json', text: 'extends:./shared.json' },
    { value: { rules: [GATE_SECRET_RULE] }, text: 'extends (objet défini directement)' },
    { value: true, text: 'extends:true' },
  ]
  for (const item of cases) {
    const base = gateApiPayload()
    const data = {
      ...base,
      scopes: {
        ...base.scopes,
        project: { path: base.scopes.project.path, exists: true, config: { name: 'project', extends: item.value, rules: [] } },
      },
    }
    const requests = []
    const panel = loadStatefulPanel({
      queue: gateQueue({ scope: 'project', data }),
      fetch: (url, init = {}) => {
        requests.push({ url: String(url), init })
        return Promise.resolve(raceResponse(data))
      },
    })
    panel.nodes().find((node) => node.type === 'button' && node.props.id === 'gate-rule-secret-switch').props.onClick()
    assert.equal(panel.button('Enregistrer').props.disabled, true, 'Un extends partagé doit désactiver la sauvegarde : ' + item.text)
    await panel.button('Enregistrer').props.onClick()
    assert.equal(requests.some((request) => request.init.method === 'POST'), false, 'Ne doit pas POST pour écraser un extends partagé : ' + item.text)
    const alert = panel.nodes().find((node) => node.props && node.props.role === 'alert' && /extends/.test(a11yText(node)))
    assert.ok(alert, 'Un alert doit expliquer pourquoi la sauvegarde est impossible : ' + item.text)
    const alertText = a11yText(alert)
    assert.ok(alertText.includes(item.text), 'L’erreur doit nommer la forme d’extends (' + item.text + ') ; obtenu : ' + alertText)
    assert.ok(alertText.includes('E:/work/demo/.superagent/gates.json'), 'Le chemin du fichier de configuration doit être donné : ' + alertText)
    assert.ok(/Modifiez directement le fichier de configuration/.test(alertText), 'L’étape suivante doit être donnée : ' + alertText)
  }
})

test('Gate dirty changement de portée : confirmation d’abord ; annuler conserve le brouillon, confirmer l’abandonne seulement (U1-D)', () => {
  const dirtyDraft = gateDraft(
    [{ ...GATE_SECRET_RULE, enabled: false }, { ...GATE_PATH_RULE, enabled: true }],
    GATE_SEMANTIC_DERIVED,
  )
  const { registrations, render, stateCalls, resetStateCalls } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')

  // Sans brouillon : comportement d’origine conservé, bascule directe (contre-exemple positif pour éviter que « tout doit être confirmé » ne devienne du bruit).
  const clean = walk(render(desk, gateQueue({ scope: 'user' })))
  const cleanRadios = clean.filter((node) => node.type === 'button' && node.props.role === 'radio')
  resetStateCalls()
  cleanRadios[2].props.onClick()
  assert.ok(stateCalls().some((call) => call.index === GATE_SLOT.scope && call.next === 'project'),
    'Sans brouillon, cliquer « projet » doit basculer directement')

  const dirty = walk(render(desk, gateQueue({ scope: 'user', draft: dirtyDraft })))
  const radios = dirty.filter((node) => node.type === 'button' && node.props.role === 'radio')
  resetStateCalls()
  radios[2].props.onClick()
  assert.equal(stateCalls().some((call) => call.index === GATE_SLOT.scope), false, 'Avec un brouillon, ne doit pas basculer la portée directement')
  const pending = stateCalls().find((call) => call.index === GATE_SLOT.pendingSwitch)
  assert.ok(pending, 'Un état « confirmation de bascule » doit être accroché (dans GateSettings)')
  assert.equal(pending.next.type, 'scope')
  assert.equal(pending.next.next, 'project')

  // Couche de confirmation : dit clairement ce qui sera perdu, et les deux actions sont là.
  const pendingNodes = walk(render(desk, gateQueue({ scope: 'user', draft: dirtyDraft, pending: { type: 'scope', next: 'project' } })))
  const pendingText = gateText(pendingNodes)
  assert.ok(pendingText.includes('passez à « Projet », ce brouillon sera perdu'), 'La cible et la conséquence doivent être claires : ' + pendingText.slice(0, 320))
  const cancel = pendingNodes.find((node) => node.type === 'button' && (node.props.children || []).join('') === 'Annuler')
  assert.ok(cancel, 'La couche de confirmation doit avoir « Annuler » (annuler)')
  resetStateCalls()
  cancel.props.onClick()
  assert.equal(stateCalls().some((call) => call.index === GATE_SLOT.draft), false, 'L’annulation ne doit pas vider le brouillon')
  assert.ok(stateCalls().some((call) => call.index === GATE_SLOT.pendingSwitch && call.next === null),
    'L’annulation ferme seulement la couche de confirmation')

  const discard = pendingNodes.find((node) => node.type === 'button' && (node.props.children || []).join('') === 'Abandonner le brouillon et changer de portée')
  assert.ok(discard, 'La couche de confirmation doit avoir « Abandonner le brouillon et changer de portée » (abandonner le brouillon et basculer)')
  resetStateCalls()
  discard.props.onClick()
  assert.ok(stateCalls().some((call) => call.index === GATE_SLOT.scope && call.next === 'project'), 'Ce n’est qu’après confirmation que la bascule vers la portée projet a lieu')
  assert.ok(stateCalls().some((call) => call.index === GATE_SLOT.draft && call.next === null), 'Ce n’est qu’après confirmation que le brouillon est abandonné')
  assert.ok(stateCalls().some((call) => call.index === GATE_SLOT.pendingSwitch && call.next === null), 'Après confirmation, la couche de confirmation se ferme')
})

test('Gate dirty changement de repo : le brouillon n’est pas perdu silencieusement ; l’écriture sur disque va toujours au repo auquel appartient la donnée du panneau (U1-E)', async () => {
  const dirtyDraft = gateDraft(
    [{ ...GATE_SECRET_RULE, enabled: false }, { ...GATE_PATH_RULE, enabled: true }],
    GATE_SEMANTIC_DERIVED,
  )
  // /state remplace le workdir du watcher par E:/work/other : GET /gates renvoie toujours E:/work/demo en écho.
  const moved = gateSnapshot()
  const snapshot = {
    ...moved,
    body: { ...moved.body, watchers: [watcher('a/b', { id: 'a/b#s1', workdir: 'E:/work/other' })] },
  }

  const requests = []
  const panel = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', draft: dirtyDraft, snapshot }),
    fetch: (url, init = {}) => {
      requests.push({ url: String(url), init })
      if (init.method === 'POST') {
        return Promise.resolve(raceResponse({ ok: true, scope: 'user', path: '/home/u/.dsh/state/session-superagent/gates.json', config: {} }))
      }
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  const text = gateText(panel.nodes())
  assert.ok(text.includes('E:/work/other'), 'Il doit être dit que le repo a changé : ' + text.slice(0, 320))
  assert.ok(text.includes('E:/work/demo'), 'Il doit être dit quel repo le panneau affiche encore : ' + text.slice(0, 320))
  // Le brouillon appartient encore à l’ancien repo : la sauvegarde doit écrire à l’ancien repo, pas écraser avec le chemin du nouveau
  await panel.button('Enregistrer').props.onClick()
  const post = requests.find((item) => item.init.method === 'POST')
  assert.ok(post, 'Avec un brouillon, la sauvegarde doit vraiment POSTer')
  assert.equal(JSON.parse(post.init.body).repo, 'E:/work/demo',
    'L’écriture sur disque doit aller au repo auquel appartient la donnée du panneau, pas au repo vers lequel on vient de basculer')

  // L’annulation conserve le brouillon ; seule la confirmation d’abandon va lire le nouveau repo.
  const requests2 = []
  const panel2 = loadStatefulPanel({
    queue: gateQueue({ scope: 'user', draft: dirtyDraft, snapshot }),
    fetch: (url, init = {}) => {
      requests2.push({ url: String(url), init })
      return Promise.resolve(raceResponse(gateApiPayload()))
    },
  })
  const cancel = panel2.nodes().find((node) => node.type === 'button' && (node.props.children || []).join('') === 'Annuler')
  assert.ok(cancel, 'Le changement de repo doit aussi être confirmé d’abord')
  cancel.props.onClick()
  const kept = panel2.nodes()
  assert.ok(gateText(kept).includes('Brouillon conservé'), 'Après annulation, il doit être dit que le brouillon est toujours là : ' + gateText(kept).slice(0, 360))
  assert.equal(kept.find((node) => node.type === 'button' && node.props.id === 'gate-rule-secret-switch').props['aria-checked'],
    false, 'Après annulation, le brouillon est conservé tel quel (cette règle est toujours éteinte)')
  assert.equal(requests2.some((item) => item.url.includes('other')), false, 'L’annulation ne doit pas aller lire le nouveau repo (le lire équivaudrait à jeter le brouillon)')
  const discard = kept.find((node) => node.type === 'button' && (node.props.children || []).join('') === 'Abandonner le brouillon et changer de dépôt')
  assert.ok(discard, 'Après avoir conservé le brouillon, on doit toujours pouvoir choisir de basculer')
  await discard.props.onClick()
  assert.ok(requests2.some((item) => item.url.includes('/gates') && item.url.includes('other')),
    'Ce n’est qu’après la confirmation d’abandon que le nouveau repo est lu')

  // Les deux confirmations ne se gonflent pas mutuellement : après une annulation de bascule de portée, la décision précédente « changer de repo → conserver le brouillon » ne doit pas être effacée.
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const both = walk(render(desk, gateQueue({
    scope: 'user', draft: dirtyDraft, snapshot,
    pending: { type: 'scope', next: 'project', repoHeld: true },
  })))
  const bothText = gateText(both)
  assert.ok(bothText.includes('Brouillon conservé'), 'La décision de conserver le brouillon au changement de repo est toujours là : ' + bothText.slice(0, 360))
  assert.ok(bothText.includes('passez à « Projet », ce brouillon sera perdu'), 'La confirmation de portée doit aussi être là')
  assert.equal(bothText.includes('Le dépôt actif est maintenant «'), false, 'Ayant choisi de conserver le brouillon, une autre confirmation de repo ne doit plus être accrochée')
})

test('Gate : l’état reste dans GateSettings (panneau principal 25 + gate 12 = 37 slots, un de trop doit lever une erreur) (U1-F)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  assert.equal(deskQueue(gateSnapshot()).length, 25, 'Le panneau principal a toujours 25 slots d’état (#29 ajoute gitlabToken à la fin)')
  assert.equal(gateQueue().length, 37, 'Le fixture de la page gate = panneau principal 25 + GateSettings 12')
  // Un slot de trop doit être attrapé : ce test transforme aussi « le composant utilise exactement 37 hooks » en affirmation
  assert.throws(() => walk(render(desk, [...gateQueue({ scope: 'user' }), null])), /le composant utilise 37 appels useState/,
    'Un slot de trop doit lever : la file positionnelle doit être strictement alignée (le panneau principal ne doit pas ajouter de slots en catimini)')
  const nodes = walk(render(desk, gateQueue({ scope: 'user' })))
  assert.ok(gateText(nodes).includes(GATE_SECRET_RULE.label), 'Les emplacements doivent permettre le rendu complet de la page des contrôles')
})

// ── U1 : concurrence asynchrone du load de gate ───────────────────────────────
// Le useEffect du stub générique est une implémentation vide et les slots de hook ne persistent pas — impossible de mesurer « en vol / en désordre / démontage ».
// Ici on utilise fixtures/gate-panel.mjs : exécute le vrai client.js, mais les slots d’état persistent, les effects se déclenchent par dépendance et
// setState re-rend vraiment ; le fetch résout quand le cas le décide, pour pouvoir ordonner les réponses en désordre.
const gateRaceFetch = (options = {}) => {
  const requests = []
  const pending = []
  const models = []
  const fetchStub = (url, init = {}) => {
    const text = String(url)
    requests.push({ url: text, init })
    // Au chargement, client.js émet un battement client-note : ce n’est pas une requête de gate, répondre directement le succès.
    if (!text.includes('/gates')) return Promise.resolve(gateResponse({ ok: true }))
    if (text.includes('/gates/models')) {
      // La liste des modèles est suspendue à la demande : F2 veut que la réponse du nouveau repo revienne après « l’annulation du changement de repo ».
      if (options.deferModels) {
        const deferred = gateDeferred()
        models.push({ url: text, repo: gateUrlRepo(text), deferred })
        return deferred.promise
      }
      return Promise.resolve(gateResponse({ ok: true, models: [] }))
    }
    if (text.includes('/gates/preview')) return Promise.resolve(gateResponse({ ok: true, hits: [], semantic: { skipped: true } }))
    if (text.includes('/gates/optimize')) return Promise.resolve(gateResponse({ ok: true, text: 'Consigne améliorée' }))
    if (String(init.method || 'GET').toUpperCase() === 'POST') {
      return Promise.resolve(gateResponse({ ok: true, scope: 'user', path: '/home/u/.dsh/state/session-superagent/gates.json', config: {} }))
    }
    const deferred = gateDeferred()
    pending.push({ url: text, deferred })
    return deferred.promise
  }
  return {
    fetch: fetchStub,
    requests,
    pending,
    models,
  }
}

/** Corps de la requête de sauvegarde : ne reconnaît que le POST /gates lui-même (/gates/preview et /gates/optimize sont aussi des POST, ne pas chercher avec includes). */
const gatePostBody = (api) => {
  const post = api.requests.find((item) => String(item.init.method || '').toUpperCase() === 'POST'
    && String(item.url).split('?')[0].endsWith('/gates'))
  assert.ok(post, 'La sauvegarde doit vraiment POSTer /gates')
  return JSON.parse(post.init.body)
}

test('Load de gate en désordre : une réponse ancienne en retard ne doit pas écraser le nouveau repo (U1-G1)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  assert.equal(api.pending.length, 1, 'Au premier montage, /gates doit être lu une fois')
  assert.equal(gateUrlRepo(api.pending[0].url), 'E:/work/demo', 'C’est le repo courant qui est lu')

  // /state arrive en retard et remplace le repo par other : pas de brouillon confirmé (il n’y en a pas), il faut aller lire le nouveau repo.
  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Le changement de repo doit relire une fois')
  assert.equal(gateUrlRepo(api.pending[1].url), 'E:/work/other')

  // Le nouveau repo revient le premier.
  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne')

  // L’ancien repo revient après : il appartient à la requête doublée, il ne doit pas réécraser les données du nouveau repo.
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne', 'L’ancienne réponse ne doit pas écraser les données du nouveau repo')
  assert.equal(panel.text().includes('demo consigne'), false, 'La config de l’ancien repo ne doit plus réapparaître dans le panneau')
})

test('Load de gate en vol avec dirty : la réponse du changement de repo ne doit pas vider le nouveau brouillon (U1-G2)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()

  // Pendant que la requête vers other est en vol, l’utilisateur modifie ce brouillon.
  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Un brouillon propre ne bloque pas le changement de repo (lire d’abord le nouveau repo)')
  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Consigne modifiée à la main' } })
  panel.flush()
  assert.ok(panel.text().includes('Modifications non enregistrées'), 'Après avoir modifié le brouillon, doit afficher non sauvegardé')

  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'Consigne modifiée à la main', 'Le dirty en vol ne doit pas être vidé par la réponse')
  assert.ok(panel.text().includes('Modifications non enregistrées'), 'Le brouillon reste à l’état non sauvegardé')
})

test('Numérotation du load de gate : deux lectures du même repo en désordre, la première partie mais arrivée en retard ne doit pas écraser (U1-G3)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse({ error: 'Échec de la première lecture' }, 500))
  await panel.settle()
  assert.ok(panel.text().includes('Échec de la première lecture'), 'Le premier échec de lecture doit être visible')

  // Deux clics sur « relire » dans le même frame : deux requêtes en vol, le repo n’a pas changé, seule la numérotation départage l’ancien du nouveau.
  const retry = panel.button('Recharger')
  retry.props.onClick()
  retry.props.onClick()
  panel.flush()
  assert.equal(api.pending.length, 3, 'Deux nouvelles tentatives = deux nouvelles requêtes')

  api.pending[2].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'Deuxième lecture' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'Deuxième lecture')

  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'Première lecture' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'Deuxième lecture', 'Une ancienne requête arrivée en retard ne doit pas écraser le nouveau résultat')
  assert.equal(panel.text().includes('Première lecture'), false)
})

test('Changement de repo de gate : l’annulation n’émet pas de requête et conserve le brouillon, ce n’est qu’après confirmation que le nouveau repo est lu (U1-G4)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()
  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Brouillon de consigne' } })
  panel.flush()

  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 1, 'Avec un brouillon, ne doit pas aller lire le nouveau repo en catimini')
  panel.button('Annuler').props.onClick()
  panel.flush()
  assert.ok(panel.text().includes('Brouillon conservé'), 'Après annulation, il doit être dit que le brouillon est toujours là')
  assert.equal(api.pending.length, 1, 'L’annulation ne doit pas émettre de requête')
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'Brouillon de consigne')

  panel.button('Abandonner le brouillon et changer de dépôt').props.onClick()
  panel.flush()
  const switched = api.pending.slice(1)
  assert.ok(switched.length >= 1, 'Attendre la confirmation avant de lire le dépôt cible')
  assert.deepEqual(switched.map((item) => gateUrlRepo(item.url)), switched.map(() => 'E:/work/other'))
  // Après la confirmation d’abandon, le brouillon est vidé, l’effet [dirty] relit une fois de plus (ancien comportement : les deux lisent le nouveau repo), les deux reviennent avec la même donnée.
  for (const item of switched) item.deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne')
  assert.equal(panel.text().includes('Brouillon conservé'), false, 'Après la confirmation de bascule, l’invite de conservation du brouillon ne doit plus être accrochée')
})

test('Annulation du changement de repo de gate : même une réponse du nouveau repo déjà en vol ne doit pas dérouter les données (U1-G4b)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()

  // Changement de repo à propre → la lecture du nouveau repo est déjà partie ; ensuite l’utilisateur crée un brouillon et clique « Annuler » (annuler).
  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Un changement de repo propre lit d’abord le nouveau repo')
  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Brouillon de consigne' } })
  panel.flush()
  panel.button('Annuler').props.onClick()
  panel.flush()

  // La requête est déjà en vol : une réponse en retard ne doit pas dérouter les données vers le nouveau repo (sinon la promesse « brouillon conservé » est fausse).
  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'Brouillon de consigne')
  assert.ok(panel.text().includes('Brouillon conservé'), 'Après annulation, l’invite de conservation du brouillon doit toujours s’afficher')
  assert.equal(panel.text().includes('other consigne'), false, 'Après annulation, ne plus dérouter les données vers le nouveau repo')
})

test('Sauvegarde/aperçu/optimisation de gate : le repo cible est data.repo renvoyé en écho par le GET (U1-G5)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()

  // /state bascule vers other, mais le brouillon est encore là : la donnée du panneau appartient toujours à demo, les trois écritures doivent toutes aller à demo.
  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Brouillon de consigne' } })
  panel.flush()
  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 1, 'Avec un brouillon, ne pas changer la donnée d’abord')

  await panel.button('Lancer l’aperçu').props.onClick()
  panel.flush()
  const preview = api.requests.find((item) => item.url.includes('/gates/preview'))
  assert.equal(JSON.parse(preview.init.body).repo, 'E:/work/demo', 'L’aperçu doit utiliser le repo auquel appartient la donnée du panneau')

  await panel.button('Optimiser la consigne avec le modèle').props.onClick()
  panel.flush()
  const optimize = api.requests.find((item) => item.url.includes('/gates/optimize'))
  assert.equal(JSON.parse(optimize.init.body).repo, 'E:/work/demo', 'L’optimisation de l’invite doit utiliser le repo auquel appartient la donnée du panneau')

  const saving = panel.button('Enregistrer').props.onClick()
  panel.flush()
  assert.equal(gatePostBody(api).repo, 'E:/work/demo', 'La sauvegarde doit écrire au repo auquel appartient la donnée du panneau')

  // Après une sauvegarde réussie, le load relit avec le repo courant (other), c’est là que la bascule a vraiment lieu.
  // Une fois le brouillon vidé, l’effet [dirty] relit encore une fois (ancien comportement), les deux reviennent avec la même donnée, seule la dernière compte.
  await panel.settle(2)
  const reloads = api.pending.filter((item) => gateUrlRepo(item.url) === 'E:/work/other')
  assert.ok(reloads.length >= 1, 'Après une sauvegarde réussie, relire avec le repo courant')
  for (const item of reloads) item.deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  await saving
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne')
})

test('Load de gate : après le démontage, les réponses ne changent plus l’état (U1-G6)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  assert.equal(api.pending.length, 1, 'Au montage, la lecture est en vol')
  panel.unmount()
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'Réponse tardive' })))
  await panel.settle()
  assert.deepEqual(panel.violations(), [], 'Après démontage, ne plus setState (l’annulation/la numérotation doivent bloquer)')
})

// ── U2 : contamination de brouillon inter-repos (Q2 F1) et cycle de vie (F2/F3) ──
// Forme de reproduction de Q2 : la portée project de demo éteint secret ; l’utilisateur ne touche qu’à abs-path.
const gateClone = (value) => JSON.parse(JSON.stringify(value))
const gateLayeredPayload = (repo, options = {}) => {
  const base = gatePayload(repo)
  const scopes = gateClone(base.scopes)
  const merged = gateClone(base.config.rules)
  if (options.projectRules) {
    const rules = gateClone(options.projectRules)
    for (const own of rules) {
      const index = merged.findIndex((rule) => rule.id === own.id)
      if (index >= 0) merged[index] = { ...merged[index], ...own }
      else merged.push(own)
    }
    scopes.project = { path: repo + '/.superagent/gates.json', exists: true, config: { version: 1, name: 'project', rules } }
  }
  if (options.userConfig) {
    scopes.user = { path: '/home/u/.dsh/state/session-superagent/gates.json', exists: true, config: gateClone(options.userConfig) }
  }
  return {
    ...base,
    config: { ...base.config, rules: merged, semantic: { ...base.config.semantic, ...(options.semantic || {}) } },
    scopes,
  }
}
const gateDemoProjectSecretOff = [{ ...GATE_SECRET_RULE, enabled: false }]

test('Gate contam2 (user) : brouillon modifié en vol pendant le changement de repo, la sauvegarde doit réécrire au repo d’origine du brouillon (U2-C1)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/demo', { projectRules: gateDemoProjectSecretOff })))
  await panel.settle()
  assert.equal(panel.control('gate-rule-secret-switch').props.checked, false, 'Préalable : la portée project de demo a éteint secret')

  // Changement de repo à propre : la lecture du nouveau repo est partie ; dans la fenêtre d’aller-retour, l’utilisateur ne modifie qu’abs-path.
  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Un changement de repo propre lit d’abord le nouveau repo')
  panel.control('gate-rule-abs-path-switch').props.onChange(false)
  panel.flush()
  assert.ok(panel.text().includes('Modifications non enregistrées'), 'Après modification, c’est non sauvegardé')

  api.pending[1].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  assert.ok(panel.text().includes('Le dépôt actif est maintenant « E:/work/other'), 'La barre de confirmation doit toujours être là : ' + panel.text().slice(0, 320))
  assert.ok(panel.text().includes('E:/work/demo'), 'Il doit être dit que le panneau/le brouillon sont toujours ceux de demo')
  assert.ok(panel.text().includes('Modifications non enregistrées'))

  // L’aperçu reste fixé au repo d’origine du brouillon (ne pas basculer vers other parce que les données du nouveau repo sont arrivées).
  await panel.button('Lancer l’aperçu').props.onClick()
  panel.flush()
  const preview = api.requests.find((item) => item.url.includes('/gates/preview'))
  assert.equal(JSON.parse(preview.init.body).repo, 'E:/work/demo', 'L’aperçu doit utiliser le repo d’origine du brouillon')

  const pendingBeforeSave = api.pending.length
  const saving = panel.button('Enregistrer').props.onClick()
  panel.flush()
  const body = gatePostBody(api)
  assert.equal(body.repo, 'E:/work/demo', 'La sauvegarde doit écrire au repo d’origine du brouillon, pas à other vers lequel on vient de basculer')
  assert.equal(body.scope, 'user')
  assert.deepEqual(body.config.rules.map((rule) => ({ id: rule.id, enabled: rule.enabled })),
    [{ id: 'abs-path', enabled: false }], 'N’écrire que celle que l’utilisateur a touchée, ne pas emporter l’état project de demo (secret:false)')
  assert.equal(body.config.semantic, undefined, 'Ne pas écrire l’invite/le modèle de demo dans la portée cible')

  // Après une sauvegarde réussie, relire avec le repo courant (other) : secret revient allumé.
  await panel.settle(1) // Laisser les microtasks suivantes du POST émettre la requête de relecture
  const reloads = api.pending.slice(pendingBeforeSave)
  assert.ok(reloads.length >= 1, 'Après une sauvegarde réussie, relire avec le repo courant')
  assert.deepEqual(reloads.map((item) => gateUrlRepo(item.url)), reloads.map(() => 'E:/work/other'))
  for (const item of reloads) item.deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  await saving
  assert.equal(panel.control('gate-rule-secret-switch').props.checked, true, 'Après la sauvegarde, bascule vers other : secret revient allumé')
})

test('Gate contam2 (project) : brouillon modifié en vol pendant le changement de repo, la sauvegarde ne doit pas écrire la portée project de demo dans other (U2-C2)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/demo', { projectRules: gateDemoProjectSecretOff })))
  await panel.settle()
  panel.control('gate-scope').props.onChange('project')
  panel.flush()
  assert.ok(panel.text().includes('E:/work/demo/.superagent/gates.json'), 'Préalable : le chemin de la portée project est celui de demo')

  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Un changement de repo propre lit d’abord le nouveau repo')
  panel.control('gate-rule-abs-path-switch').props.onChange(false)
  panel.flush()

  api.pending[1].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  assert.ok(panel.text().includes('Le dépôt actif est maintenant « E:/work/other'), 'La barre de confirmation doit toujours être là')
  assert.ok(panel.text().includes('E:/work/demo/.superagent/gates.json'), 'Le panneau affiche toujours le chemin de la portée project de demo')
  assert.equal(panel.text().includes('E:/work/other/.superagent/gates.json'), false, 'Le chemin de la portée project de other ne doit pas s’afficher')

  const pendingBeforeSave = api.pending.length
  const saving = panel.button('Enregistrer').props.onClick()
  panel.flush()
  const body = gatePostBody(api)
  assert.equal(body.repo, 'E:/work/demo', 'La sauvegarde de la portée project doit réécrire à demo')
  assert.equal(body.scope, 'project')
  // Le remplacement de la portée project de demo elle-même (secret:false) est conservé tel quel par « remplacement de toute la portée » ;
  // l’essentiel est qu’il tombe dans la portée project de demo, pas dans celle d’other (dans la reproduction Q2, body.repo était other).
  assert.equal(body.config.rules.find((rule) => rule.id === 'abs-path').enabled, false, 'La règle touchée par l’utilisateur est écrite sur disque')
  assert.equal(body.config.semantic, undefined)

  await panel.settle(1)
  const reloads = api.pending.slice(pendingBeforeSave)
  assert.deepEqual(reloads.map((item) => gateUrlRepo(item.url)), reloads.map(() => 'E:/work/other'))
  for (const item of reloads) item.deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  await saving
  assert.ok(panel.text().includes('E:/work/other/.superagent/gates.json'), 'Après la sauvegarde, bascule vers la portée project d’other')
})

test('Gate contam2 : l’annulation conserve le brouillon, ce n’est qu’après la confirmation d’abandon que le repo change (U2-C3)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/demo', { projectRules: gateDemoProjectSecretOff })))
  await panel.settle()
  panel.setRepo('E:/work/other')
  panel.control('gate-rule-abs-path-switch').props.onChange(false)
  panel.flush()
  api.pending[1].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  assert.ok(panel.text().includes('Le dépôt actif est maintenant « E:/work/other'), 'Préalable : la barre de confirmation est là')

  panel.button('Annuler').props.onClick()
  panel.flush()
  assert.ok(panel.text().includes('Brouillon conservé'), 'Après annulation, le brouillon est toujours là, les données sont toujours celles de demo')
  assert.equal(panel.control('gate-rule-abs-path-switch').props.checked, false, 'Le brouillon est conservé tel quel')
  assert.equal(api.pending.length, 2, 'L’annulation n’émet pas de requête')

  panel.button('Abandonner le brouillon et changer de dépôt').props.onClick()
  panel.flush()
  const switched = api.pending.slice(2)
  assert.ok(switched.length >= 1, 'Attendre la confirmation avant de lire le dépôt cible')
  assert.deepEqual(switched.map((item) => gateUrlRepo(item.url)), switched.map(() => 'E:/work/other'))
  for (const item of switched) item.deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  assert.equal(panel.text().includes('Brouillon conservé'), false, 'Ayant confirmé la bascule, l’invite de conservation du brouillon ne doit plus être accrochée')
  assert.equal(panel.control('gate-rule-secret-switch').props.checked, true, 'Other n’a pas de remplacement project : secret revient allumé')
})

test('Gate contam2 : dans les réponses en désordre, seul le « repo d’origine du brouillon » peut changer les données, la sauvegarde reste fixée sur demo (U2-C4)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/demo', { projectRules: gateDemoProjectSecretOff })))
  await panel.settle()

  panel.setRepo('E:/work/other')
  panel.setRepo('E:/work/third')
  assert.equal(api.pending.length, 3, 'Chaque changement de repo émet une lecture (deux au total)')
  panel.control('gate-rule-abs-path-switch').props.onChange(false)
  panel.flush()

  // La plus récente (third) revient la première : le brouillon vient de demo, ne doit pas être soumis ; l’ancienne (other) revient après : sa numérotation est expirée.
  api.pending[2].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/third')))
  await panel.settle()
  api.pending[1].deferred.resolve(gateResponse(gateLayeredPayload('E:/work/other')))
  await panel.settle()
  assert.ok(panel.text().includes('Le dépôt actif est maintenant « E:/work/third'), 'La barre de confirmation doit pointer vers le repo courant : ' + panel.text().slice(0, 320))
  assert.ok(panel.text().includes('Modifications non enregistrées'))

  const pendingBeforeSave = api.pending.length
  const saving = panel.button('Enregistrer').props.onClick()
  panel.flush()
  assert.equal(gatePostBody(api).repo, 'E:/work/demo', 'Après le désordre, la sauvegarde écrit toujours au repo d’origine du brouillon')
  await panel.settle(1)
  const reloads = api.pending.slice(pendingBeforeSave)
  assert.deepEqual(reloads.map((item) => gateUrlRepo(item.url)), reloads.map(() => 'E:/work/third'))
  for (const item of reloads) item.deferred.resolve(gateResponse(gateLayeredPayload('E:/work/third')))
  await panel.settle()
  await saving
})

test('Gate contam2 : un brouillon propre remis à l’identique ne doit pas bloquer les données du nouveau repo (U2-C5)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()

  // Modifier puis remettre à l’identique : le brouillon existe, mais n’est pas dirty (aucun changement utilisateur à préserver).
  panel.control('gate-rule-abs-path-switch').props.onChange(false)
  panel.flush()
  panel.control('gate-rule-abs-path-switch').props.onChange(true)
  panel.flush()
  assert.equal(panel.text().includes('Modifications non enregistrées'), false, 'Préalable : après remise à l’identique, pas dirty')

  panel.setRepo('E:/work/other')
  assert.equal(api.pending.length, 2, 'Sans dirty, le changement de repo lit directement le nouveau repo')
  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne', 'Le brouillon propre doit être lâché, les données du nouveau repo s’appliquent directement')
})

/** Les ids réellement sélectionnables dans la liste déroulante des modèles (valeur courante + liste des modèles du repo courant). */
const gateModelValues = (panel) => (panel.control('gate-semantic-model').props.children || [])
  .map((node) => node.props && node.props.value).filter(Boolean)

/** Le bouton « Charger la liste des modèles » (lire la liste des modèles) : le texte change pendant la lecture ; le chercher par les deux textes + onClick, pour que le changement d’étiquette ne masque pas la vraie affirmation. */
const gateModelsButton = (panel) => {
  const found = panel.nodes().find((node) => node.props && typeof node.props.onClick === 'function'
    && (node.props.children || []).some((child) => child === 'Charger la liste des modèles' || child === 'Chargement…'))
  assert.ok(found, 'Le bouton « Charger la liste des modèles » (lire la liste des modèles) est introuvable')
  return found
}

/** Met la portée courante en état « le brouillon vient du repo du panneau » : user change l’invite ; project ne peut basculer que les règles (modèle/invite verrouillés). */
const gateMarkDirty = (panel, scope) => {
  if (scope === 'project') panel.control('gate-rule-abs-path-switch').props.onChange(false)
  else panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Brouillon de consigne' } })
  panel.flush()
}

test('Liste déroulante des modèles de gate : la liste des modèles d’un autre repo que celui du panneau ne s’affiche pas (U5-M0)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, gateQueue({
    scope: 'user',
    models: { repo: 'E:/work/other', list: [{ id: 'm-other', label: 'other Modèle' }], loading: false, error: '' },
    draft: gateDraft(null, { enabled: true, model: 'old-model', prompt: 'p', off: false }),
  })))
  const select = nodes.find((n) => n.type === 'select' && n.props.id === 'gate-semantic-model')
  assert.deepEqual((select.props.children || []).map((option) => option.props.value), ['old-model'],
    'Les modèles d’un autre repo ne doivent pas apparaître dans la liste déroulante (les choisir et sauvegarder, c’est une contamination d’ids de modèles inter-repos)')
  assert.ok(gateText(nodes).includes('La liste a été ignorée. Rechargez-la.'), 'Il doit être dit que la liste est ignorée et qu’on peut la relire')
})

test('Gate : après l’annulation du changement de repo, models ne bascule pas vers le nouveau repo (U2-F2, v5 : ne lit plus le repo de la prop)', async () => {
  const api = gateRaceFetch({ deferModels: true })
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo')))
  assert.equal(api.models.length, 1, 'Au montage, lire la liste des modèles')
  assert.equal(api.models[0].repo, 'E:/work/demo')
  api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
  await panel.settle()
  assert.ok(gateModelValues(panel).includes('m-demo'), 'Préalable : le modèle de demo est dans la liste')

  panel.setRepo('E:/work/other')
  panel.flush()
  assert.equal(api.models.some((item) => item.repo === 'E:/work/other'), false,
    'Les données du panneau sont toujours celles de demo : le changement de repo ne doit pas lire les modèles du nouveau repo d’abord (R1)')
  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Saisie en cours' } })
  panel.flush()
  const beforeCancel = api.models.length
  panel.button('Annuler').props.onClick()
  panel.flush()
  assert.ok(panel.text().includes('Brouillon conservé'))

  // Après l’annulation : la liste des modèles du repo du panneau (demo) est relue une fois ; les modèles du nouveau repo n’ont aucune chance d’atterrir.
  const refetch = api.models.slice(beforeCancel)
  assert.equal(refetch.length, 1, 'Après l’annulation, la liste des modèles du repo du panneau (demo) doit être relue une fois')
  assert.equal(refetch[0].repo, 'E:/work/demo')
  refetch[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
  await panel.settle()
  assert.equal(gateModelValues(panel).includes('m-other'), false, 'Après l’annulation, les modèles du nouveau repo ne doivent pas apparaître dans la liste déroulante')
  assert.ok(gateModelValues(panel).includes('m-demo'), 'La liste des modèles de l’ancien repo doit rester')
  assert.equal(panel.text().includes('Chargement…'), false, 'Après l’annulation, ne pas rester éternellement en lecture')
})

// ── U5 (reste R1 de la v5) : la liste des modèles suit uniformément panelRepo (repo d’origine du brouillon) ──────
// R1 de la v4 : en cas de conservation du brouillon, le bouton « lire la liste des modèles » et la lecture automatique au changement de repo suivaient tous le repo de la prop ;
// et après que le verrou bloquait /gates, personne ne ramenait la liste des modèles au repo d’origine du brouillon. Les trois chemins doivent tous être unifiés sur panelRepo.

test('Gate models : en cas de conservation du brouillon, « lire la liste des modèles » lit avec le repo du panneau (U5-M1, project/user)', async () => {
  for (const scope of ['user', 'project']) {
    const api = gateRaceFetch({ deferModels: true })
    const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
    api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
    await panel.settle()
    api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
    await panel.settle()
    if (scope === 'project') {
      panel.control('gate-scope').props.onChange('project')
      panel.flush()
    }
    gateMarkDirty(panel, scope)
    assert.ok(panel.text().includes('Modifications non enregistrées'), scope + ' : le brouillon préalable doit être dirty')

    panel.setRepo('E:/work/other')
    panel.flush()
    assert.equal(api.pending.length, 1, scope + ' : avec un brouillon, ne doit pas aller lire le nouveau repo')

    const before = api.models.length
    gateModelsButton(panel).props.onClick()
    panel.flush()
    const fresh = api.models.slice(before)
    assert.equal(fresh.length, 1, scope + ' : le bouton n’émet qu’une seule requête models')
    assert.equal(fresh[0].repo, 'E:/work/demo', scope + ' : le bouton doit lire le repo du panneau (origine du brouillon), pas le repo de la prop')
    fresh[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
    await panel.settle()
    assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-demo'],
      scope + ' : la liste déroulante n’a que les modèles du repo du panneau')
    assert.equal(api.models.some((item) => item.repo === 'E:/work/other'), false, scope + ' : de tout le parcours, ne doit pas lire les models du nouveau repo')
  }
})

test('Gate models : quand le verrou bloque /gates, invalider les models en vol et restaurer la liste du repo d’origine du brouillon (U5-M2, project/user)', async () => {
  for (const scope of ['user', 'project']) {
    const api = gateRaceFetch({ deferModels: true })
    const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
    api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
    await panel.settle()
    api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
    await panel.settle()
    if (scope === 'project') {
      panel.control('gate-scope').props.onChange('project')
      panel.flush()
    }

    // Changement de repo à propre : le /gates du nouveau repo est en vol, mais les données du panneau / la liste des modèles sont toujours celles de demo.
    panel.setRepo('E:/work/other')
    panel.flush()
    assert.equal(api.pending.length, 2, scope + ' : un changement de repo propre lit d’abord le nouveau repo')
    assert.equal(api.models.filter((item) => item.repo === 'E:/work/other').length, 0,
      scope + ' : tant que les données du nouveau repo ne sont pas arrivées, ne doit pas lire les modèles du nouveau repo')

    // Créer un brouillon dans la fenêtre d’aller-retour : le repo d’origine est demo, le verrou bloquera le /gates du nouveau repo.
    gateMarkDirty(panel, scope)
    const beforeGate = api.models.length
    api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
    await panel.settle()
    assert.ok(panel.text().includes('Le dépôt actif est maintenant « E:/work/other'), scope + ' : la barre de confirmation doit toujours être là')
    assert.ok(panel.text().includes('Modifications non enregistrées'))
    assert.equal(panel.text().includes('other consigne'), false, scope + ' : les données du nouveau repo ne doivent pas s’afficher')

    // Chemin du verrou : invalider les models en vol, ramener la liste au repo d’origine du brouillon (demo).
    const restored = api.models.slice(beforeGate)
    assert.equal(restored.length, 1, scope + ' : après le blocage du verrou, la liste des modèles du repo du panneau doit être relue')
    assert.equal(restored[0].repo, 'E:/work/demo', scope + ' : la relecture porte sur le repo d’origine du brouillon')
    restored[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
    await panel.settle()
    assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-demo'],
      scope + ' : la liste déroulante des modèles revient au repo du panneau')
    assert.equal(panel.text().includes('Chargement…'), false, scope + ' : l’état de lecture doit se terminer')
  }
})

test('Gate models : la liste des modèles de l’ancien repo arrivée en retard ne doit pas écraser celle du repo du panneau (U5-M3)', async () => {
  const api = gateRaceFetch({ deferModels: true })
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()
  api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
  await panel.settle()

  // demo → other : après la réponse du /gates d’other, la liste des modèles bascule vers celle d’other (en vol).
  panel.setRepo('E:/work/other')
  panel.flush()
  api.pending[1].deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  const otherModels = api.models[api.models.length - 1]
  assert.equal(otherModels.repo, 'E:/work/other', 'Après la bascule vers other, les modèles d’other doivent être lus')

  // Retour vers demo : après la réponse du /gates de demo, la requête de modèles passe à celle de demo ; c’est à ce moment que les modèles d’other reviennent.
  panel.setRepo('E:/work/demo')
  panel.flush()
  api.pending[2].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()
  const demoModels = api.models[api.models.length - 1]
  assert.equal(demoModels.repo, 'E:/work/demo', 'Après le retour vers demo, les modèles de demo doivent être lus')
  otherModels.deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-other', label: 'other Modèle' }] }))
  await panel.settle()
  assert.equal(gateModelValues(panel).includes('m-other'), false, 'Les modèles d’other arrivés en retard ne doivent pas s’afficher')

  demoModels.deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
  await panel.settle()
  assert.ok(gateModelValues(panel).includes('m-demo'), 'Les modèles du repo du panneau doivent pouvoir atterrir')
})

test('Gate models : après la confirmation d’abandon du brouillon et la bascule, la liste des modèles bascule vers le nouveau repo (U5-M4)', async () => {
  const api = gateRaceFetch({ deferModels: true })
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo')))
  await panel.settle()
  api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-demo', label: 'demo Modèle' }] }))
  await panel.settle()

  panel.control('gate-semantic-prompt').props.onChange({ target: { value: 'Brouillon de consigne' } })
  panel.flush()
  panel.setRepo('E:/work/other')
  panel.flush()
  assert.equal(api.pending.length, 1, 'Avec un brouillon, ne pas lire le nouveau repo d’abord')
  panel.button('Abandonner le brouillon et changer de dépôt').props.onClick()
  panel.flush()
  // Après confirmation : au moins deux lectures du /gates du nouveau repo (une vient du chemin de confirmation qui load directement ; l’implémentation actuelle en ajoute une après le
  // vidage du brouillon, complétée par l’effet [dirty]). Ici, seulement la borne sémantique >= 2, sans fixer le nombre exact de loads redondants de l’implémentation actuelle :
  // fusionner les deux loads en un est une optimisation raisonnable, auquel cas 3 serait un faux rouge (revue panneau v5, Q2-L2).
  assert.ok(api.pending.length >= 2, 'Après confirmation, lire le nouveau repo (>=2 : load direct + relecture après vidage du brouillon)')
  assert.equal(api.models.some((item) => item.repo === 'E:/work/other'), false, 'Avant confirmation, ne pas lire les modèles du nouveau repo')

  const before = api.models.length
  for (const item of api.pending.slice(1)) item.deferred.resolve(gateResponse(gatePayload('E:/work/other', { prompt: 'other consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'other consigne')
  const switched = api.models.slice(before)
  assert.ok(switched.length >= 1, 'Après la bascule vers le nouveau repo, sa liste des modèles doit être lue')
  assert.deepEqual(switched.map((item) => item.repo), switched.map(() => 'E:/work/other'))
  for (const item of switched) item.deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-other', label: 'other Modèle' }] }))
  await panel.settle()
  assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-other'], 'La liste des modèles bascule vers le nouveau repo, celle de l’ancien ne doit pas rester')
})

// ── Correctif Q2 (v6) : critère indépendant pour modelsSeqRef ───────────────────
// Mesure de la revue Q2 : retirer les deux verrous `seq !== modelsSeqRef.current` de client.js:2520/2529 —
// **64/64 vert côté navigateur, 0 des 46 cas gate/modèles des tests unitaires ne deviennent rouges** — c’est-à-dire que ce verrou « invalider la liste des modèles en vol »
// n’a aucun critère dans tout le dépôt.
// La cause : dans la suite navigateur, deux /gates/models de même URL ne sont jamais en vol simultanément (Chromium regroupe les requêtes) ;
// seul le stub de test unitaire peut vraiment ordonner deux réponses en désordre. Ce qui suit est le critère de ce verrou.
test('Numérotation des models de gate : deux lectures du même repo en désordre, la première partie mais arrivée en retard ne doit pas écraser la liste la plus récente (Q2-1)', async () => {
  const api = gateRaceFetch({ deferModels: true })
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'demo consigne' })))
  await panel.settle()
  api.models[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-first', label: 'Première' }] }))
  await panel.settle()
  assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-first'], 'Préalable : la première liste a atterri')

  // Deux clics consécutifs sur « lire la liste des modèles » pour le même repo : deux requêtes en vol, le repo n’a pas changé, seule modelsSeqRef départage l’ancien du nouveau.
  const before = api.models.length
  // Deux appels avant le rendu du bouton en attente pour forcer la course.
  const launch = gateModelsButton(panel).props.onClick
  launch()
  launch()
  panel.flush()
  const inFlight = api.models.slice(before)
  assert.equal(inFlight.length, 2, 'Deux clics = deux requêtes models')
  assert.deepEqual(inFlight.map((item) => item.repo), ['E:/work/demo', 'E:/work/demo'],
    'Les deux portent sur le même repo (sinon c’est le verrou « inter-repos » qui agit, la numérotation ne serait pas testée)')

  // La partie en dernier revient la première : c’est la lecture la plus récente, elle doit atterrir.
  inFlight[1].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-second', label: 'Deuxième' }] }))
  await panel.settle()
  assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-second'], 'La lecture la plus récente doit atterrir')

  // La partie en premier revient après : sa numérotation est expirée, elle **doit être entièrement jetée** — la liste ne doit pas être remplacée par l’ancienne.
  inFlight[0].deferred.resolve(gateResponse({ ok: true, models: [{ id: 'm-first-late', label: 'Première lecture tardive' }] }))
  await panel.settle()
  assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'm-second'],
    'Une ancienne réponse models du même repo arrivée en retard ne doit pas écraser la liste la plus récente (retirer le verrou modelsSeqRef fait rougir ce test)')
  assert.equal(panel.text().includes('Chargement…'), false, 'Les deux sont revenues, ne pas rester éternellement en lecture')
})

// ── Correctif Q2 (v6) : invariant d’**inaccessibilité** du deuxième verrou (requestedRepo !== panelRepoOf()) ──
// Mutation M3 de la revue Q2 : remplacer les deux `if (requestedRepo !== panelRepoOf()) return` de client.js:2523/2530
// par `if (false) return` — 64/64 vert côté navigateur, 47/47 vert côté tests unitaires — aucun ne rougit.
// Conclusion : ce verrou est **inaccessible** dans l’implémentation actuelle, ce n’est pas un manque de test. Preuve :
//   panelRepoOf()        = panelRepoRef.current || gateDataRepo(dataRef.current) || repoRef.current
//   modelsPanelRepo      = panelRepo || repo
//   panelRepoRef.current = panelRepo                       (écrit à chaque rendu)
//   ① panelRepo truthy ⇒ les deux expressions valent panelRepo ;
//   ② panelRepo falsy (seulement si dataRepo est vide) ⇒ les deux expressions valent la prop repo.
//   donc panelRepoOf() === modelsPanelRepo est toujours vrai. Dès que panelRepoOf() change, l’effet
//   [modelsPanelRepo] appelle loadModels() qui pousse modelsSeqRef d’un cran — le « verrou de numérotation » revient toujours en premier —
//   le deuxième n’arrive jamais.
// Ce cas fixe cette **relation de dérivation** : si quelqu’un sépare plus tard les deux sources (par exemple panelRepoOf qui lit une autre ref),
// ce test rougira, pour dire « le deuxième verrou est maintenant accessible, ajoute-lui un critère indépendant ou supprime ce code mort ».
test('Gate models : panelRepoOf et modelsPanelRepo ont la même source (prémisse d’inaccessibilité du deuxième verrou) (Q2-3)', () => {
  const source = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const derived = [
    'const modelsPanelRepo = panelRepo || repo',
    'const panelRepoOf = () => panelRepoRef.current || gateDataRepo(dataRef.current) || repoRef.current',
    'panelRepoRef.current = panelRepo',
    'useEffect(() => { loadModels(modelsPanelRepo) }, [modelsPanelRepo])',
  ]
  for (const line of derived) {
    assert.ok(source.includes(line),
      'La dérivation « repo du panneau » de client.js a changé, le deuxième verrou (requestedRepo !== panelRepoOf()) est peut-être devenu accessible :\n'
      + '  Devait toujours contenir : ' + line + '\n'
      + '  Ajoute-lui un test unitaire indépendant (garde la numérotation à jour, résous seulement la réponse en retard, affirme que la réponse est jetée), ou supprime ce code mort')
  }
  // Le deuxième verrou lui-même est toujours là (non supprimé par erreur). Il est actuellement du pur code mort défensif : comportement correct, mais aucun critère.
  assert.ok(source.includes('if (requestedRepo !== panelRepoOf()) return'),
    'Le deuxième verrou a disparu : s’il a été supprimé volontairement, supprime ce cas en même temps et note-le dans le CHANGELOG')
})

test('Gate StrictMode double montage : après cleanup, la rejouaison de l’effet doit réinitialiser alive (U2-F3)', async () => {
  const api = gateRaceFetch()
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch, strictEffects: true })
  assert.ok(api.pending.length >= 1, 'Le double montage doit aussi émettre la lecture')
  for (const item of api.pending) item.deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'strict consigne' })))
  await panel.settle()
  assert.equal(panel.control('gate-semantic-prompt').props.value, 'strict consigne', 'Sous StrictMode, la réponse ne doit pas être bloquée définitivement par le verrou alive')
  assert.deepEqual(panel.violations(), [])
})

test('Portée des règles de validation : un segment à choix unique reste un groupe radio local (issue 157) ; flèches/Home/End et saut des éléments disabled conservés', () => {
  const options = [
    { value: 'default', label: 'Par défaut (lecture seule)' },
    { value: 'user', label: 'Mes règles', disabled: true },
    { value: 'project', label: 'Projet' },
  ]

  // issue 157 : le SegmentedControl de l'hôte expose des onglets (role=tab) avec aria-controls
  // vers un panneau absent du document. Un choix qui sélectionne une valeur de formulaire est
  // un choix unique — la primitive appropriée est un groupe radio nommé. La délégation est
  // donc supprimée : même avec primitives.SegmentedControl, la sémantique radio locale
  // (radiogroup/radio, arrêt Tab roving, focus suivant la sélection) s'applique.
  const host = loadFallbackA11y({ primitives: { SegmentedControl: 'host-segmented' } })
  const hostMounted = host.mount(host.internals.SegmentedControl, {
    id: 'gate-scope', options, value: 'default', label: 'Portée des règles de validation', disabled: true, onChange() {},
  })
  const hostNodes = hostMounted.render()
  assert.ok(hostNodes.every((node) => node.type !== 'host-segmented'),
    'issue 157 : la délégation au primitif hôte est supprimée')
  const hostGroup = hostNodes.find((node) => node.props && node.props.role === 'radiogroup')
  assert.ok(hostGroup, 'issue 157 : un choix unique de formulaire reste un groupe radio nommé')
  assert.equal(hostGroup.props.id, 'gate-scope')
  assert.equal(hostGroup.props['aria-label'], 'Portée des règles de validation')
  const hostRadios = hostNodes.filter((node) => node.props && node.props.role === 'radio')
  assert.deepEqual(hostRadios.map((node) => node.props['aria-checked']), [true, false, false])
  assert.deepEqual(hostRadios.map((node) => node.props.tabIndex), [0, -1, -1],
    'issue 157 : un seul arrêt Tab même avec un primitif hôte présent')

  // Sans export : le repli local doit avoir le même comportement clavier et la sémantique radios que l’officiel.
  const fallback = loadFallbackA11y()
  const render = (value, extra = {}) => {
    const changes = []
    const focused = []
    const mounted = fallback.mount(fallback.internals.SegmentedControl, {
      id: 'gate-scope', options, value, label: 'Portée des règles de validation', onChange: (next) => changes.push(next), ...extra,
    })
    const nodes = mounted.render()
    const group = nodes.find((n) => n.props && n.props.role === 'radiogroup')
    const radios = nodes.filter((n) => n.props && n.props.role === 'radio')
    for (const radio of radios) radio.props.ref({ focus: () => focused.push(radio.props['aria-checked'] === true ? 'selected' : 'other') })
    return { changes, focused, group, radios, nodes }
  }
  const state = render('default')
  assert.ok(state.group, 'Le repli doit conserver radiogroup')
  assert.equal(state.group.props.id, 'gate-scope')
  assert.deepEqual(state.radios.map((n) => n.props['aria-checked']), [true, false, false])
  assert.ok(state.radios.every((n) => !('aria-selected' in n.props)), 'role=radio ne doit pas porter aria-selected')
  assert.deepEqual(state.radios.map((n) => n.props.tabIndex), [0, -1, -1], 'Roving tab stop : seul l’élément sélectionné entre dans la séquence Tab')
  assert.equal(state.radios[1].props.disabled, true, 'L’option disabled conserve la sémantique disabled')
  const key = (group, name) => group.props.onKeyDown({ key: name, preventDefault() {} })
  key(state.group, 'ArrowRight')
  assert.deepEqual(state.changes, ['project'], 'Les flèches doivent sauter les éléments disabled')
  assert.deepEqual(state.focused, ['other'], 'Le focus doit suivre le nouvel élément sélectionné')
  assert.deepEqual(render('default').changes, [])
  const left = render('default')
  key(left.group, 'ArrowLeft')
  assert.deepEqual(left.changes, ['project'], 'La flèche gauche boucle du premier au dernier élément (en sautant les disabled)')
  const home = render('project')
  key(home.group, 'Home')
  assert.deepEqual(home.changes, ['default'])
  const end = render('default')
  key(end.group, 'End')
  assert.deepEqual(end.changes, ['project'])
  const noop = render('default')
  key(noop.group, 'Escape')
  assert.deepEqual(noop.changes, [], 'Les touches sans rapport ne changent pas la valeur')
  const blocked = render('default', { disabled: true })
  key(blocked.group, 'ArrowRight')
  assert.deepEqual(blocked.changes, [], 'Quand tout est disabled, le clavier n’agit pas')
  assert.ok(blocked.radios.every((n) => n.props.disabled === true), 'Quand tout est disabled, chaque élément est non cliquable')
  const clicked = render('default')
  clicked.radios[1].props.onClick()
  assert.deepEqual(clicked.changes, [], 'Cliquer un élément disabled ne rappelle pas')
})

// ── Issue 145 : faire tenir les deux types de suivi dans le formulaire français à 390 px ──
//
// Adaptation de la fusion : l'issue 157 (déjà sur main) a supprimé la délégation au
// primitif hôte — le SegmentedControl de l'hôte expose des onglets (role=tab) avec
// aria-controls vers un panneau absent, inadaptés à un choix de formulaire ; la
// sémantique radio locale s'applique donc toujours (voir le test issue 157 plus haut).
// Le repli local (seule implémentation depuis l'issue 157) gagne le clavier vertical
// (haut/bas) et un focus qui ne fait pas défiler la page — à 390 px les deux libellés
// passent à la ligne au lieu de déborder (voir preview-contract pour le conteneur
// adaptable et la règle 430 px).
test('Issue 145 : le repli SegmentedControl gère haut/bas sans faire défiler la page (délégation hôte supprimée par l’issue 157)', () => {
  const options = [
    { value: 'issue', label: 'Tickets et demandes de fusion reçus' },
    { value: 'pr', label: 'Mes demandes de fusion' },
  ]
  // Repli : haut/bas naviguent comme gauche/droite ; le focus suit sans faire défiler la page.
  const fallback = loadFallbackA11y()
  const renderKind = (value) => {
    const changes = []
    const focused = []
    const mounted = fallback.mount(fallback.internals.SegmentedControl, {
      id: 'watcher-new-watchKind', options, value, label: 'Type de suivi',
      onChange: (next) => changes.push(next),
    })
    const nodes = mounted.render()
    const group = nodes.find((n) => n.props && n.props.role === 'radiogroup')
    const radios = nodes.filter((n) => n.props && n.props.role === 'radio')
    // Le nœud vient du sandbox vm : on normalise l'argument (deepStrictEqual
    // comparerait sinon deux prototypages d'objet différents).
    for (const radio of radios) radio.props.ref({ focus: (opts) => focused.push({ preventScroll: Boolean(opts && opts.preventScroll) }) })
    return { changes, focused, group, radios }
  }
  const down = renderKind('issue')
  down.group.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  assert.deepEqual(down.changes, ['pr'], 'la flèche bas doit avancer comme la flèche droite')
  assert.deepEqual(down.focused, [{ preventScroll: true }], 'le focus suit sans faire défiler la page')
  const up = renderKind('pr')
  up.group.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
  assert.deepEqual(up.changes, ['issue'], 'la flèche haut doit reculer comme la flèche gauche')
  assert.deepEqual(up.focused, [{ preventScroll: true }])
  // Les flèches horizontales et Home/End sont conservées.
  const right = renderKind('issue')
  right.group.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  assert.deepEqual(right.changes, ['pr'], 'les flèches horizontales sont conservées')
  const home = renderKind('pr')
  home.group.props.onKeyDown({ key: 'Home', preventDefault() {} })
  assert.deepEqual(home.changes, ['issue'], 'Home reste disponible')
})

// ── Garde-fous d’entrée des preuves navigateur (v6 B1 ; réécriture structurée v6 Q2-2 ; finalisation v6 Q2R R1/R2) ──────
// Les scénarios gate/modèles de la v5 ne vivaient que dans un harness temporaire /tmp : les supprimer, les déplacer, ou revenir à « fixer le nombre exact de requêtes »,
// ne faisaient pas rougir la porte (voir rapport de revue du panneau v5, Q2-L2/L3).
// La première version du garde-fou v6 B1 ne faisait que `source.includes(nom du scénario)` ; la revue Q2 a mesuré que les trois modifications restaient vertes :
//   ① vider l’affirmation `check('<nom>', true)` ; ② envelopper le scénario dans `if (false)` ; ③ supprimer le bloc entier (seulement 8 des 17 nommés).
// Désormais, trois verrous **structurés** :
//   A. Déclaration → `scripts/gate-model-scenarios.mjs` est la seule source vraie, exactement 17 et sans doublon ;
//   B. Enregistrement → dry-run `--list-scenarios` du spawn de la suite (sans navigateur), en comparant par ensembles
//      « les scénarios réellement enregistrés dans le source » à la déclaration : un de trop (supprimé), un en plus/doublon (oublié) font rougir ;
//   C. Critère → le point d’enregistrement de chaque scénario ne doit pas être le littéral `true` (vidé), et `if (false)` ne doit pas apparaître dans la suite
//      (code mort) ; à l’exécution, `assertAllGateScenariosRan()` sert de filet.
// C’est scripts/verify-panel-chromium.mjs qui fait vraiment tourner le navigateur (vrai Chromium + React 18 installé).

/**
 * Retire les commentaires du source JS (commentaires `//` + blocs), **conserve** le contenu des chaînes, templates et regex.
 *
 * Pourquoi ne pas filtrer seulement par « `//` en début de ligne » (Q2R R2) : après avoir enveloppé le point d’enregistrement d’un scénario dans un bloc, le début de ligne n’est plus `//`,
 * et les trois verrous statiques laisseraient passer — c’est du **faux vert**, une direction bien plus dangereuse que le rouge honnête.
 * Pourquoi ne pas retirer brutalement avec une regex : la suite est pleine de chaînes et de templates (`'/__fixture/gate-delays'`,
 * `` `http://127.0.0.1:${address.port}` ``, `/\/tmp\//`), avec des `${ … }` imbriqués dans les templates ;
 * balayage toujours en huit états « code / commentaire de ligne / bloc / simple quote / double quote / template / interpolation / regex »,
 * les positions de commentaires deviennent des espaces (les sauts de ligne sont conservés) : numéros de ligne et sémantique `\s` inchangés.
 *
 * Le début et la fin d’une regex littérale utilisent l’heuristique standard « regarder le caractère significatif précédent » : quand il est opérateur / ponctuation /
 * mot-clé, `/` ouvre une regex ; sinon c’est une division. **Les deux directions ont un cas d’auto-contrôle** — traiter une division comme un début de regex
 * mangerait jusqu’au `/` suivant (vrai code mangé → faux vert), donc ceci doit être fixé.
 */
function stripComments(text) {
  const out = []
  // Niveau d’interpolation : « template » indique qu’après le `}` de ce niveau, il faut revenir à la chaîne template.
  const stack = []
  // Whitelist des « caractères significatifs précédents » pour les regex littérales ; après `)/]` et après identifiant/chiffre, tout est traité comme une division.
  const REGEX_PRECEDERS = '(,=:[!&|?{};+-*%^~<>'
  const REGEX_KEYWORDS = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/
  let mode = 'code'
  let inClass = false
  let i = 0
  const regexAllowed = () => {
    let k = out.length - 1
    while (k >= 0 && /\s/.test(out[k])) k -= 1
    if (k < 0) return true
    const last = out[k]
    if (REGEX_PRECEDERS.includes(last)) return true
    if (!/[\w$]/.test(last)) return false
    return REGEX_KEYWORDS.test(out.slice(Math.max(0, k - 12), k + 1).join(''))
  }
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (mode === 'code') {
      if (ch === '/' && next === '/') { mode = 'line'; i += 2; continue }
      if (ch === '/' && next === '*') { mode = 'block'; i += 2; continue }
      if (ch === '/' && regexAllowed()) { mode = 'regex'; inClass = false; out.push(ch); i += 1; continue }
      if (ch === "'" || ch === '"' || ch === '`') {
        mode = ch === "'" ? 'single' : ch === '"' ? 'double' : 'template'
        out.push(ch)
        i += 1
        continue
      }
      if (ch === '{') { stack.push('brace'); out.push(ch); i += 1; continue }
      if (ch === '}') {
        if (stack.pop() === 'template') { mode = 'template'; out.push(ch); i += 1; continue }
        out.push(ch)
        i += 1
        continue
      }
      out.push(ch)
      i += 1
      continue
    }
    if (mode === 'line') {
      if (ch === '\n') { mode = 'code'; out.push('\n'); i += 1; continue }
      out.push(' ')
      i += 1
      continue
    }
    if (mode === 'block') {
      if (ch === '*' && next === '/') { mode = 'code'; out.push(' '); i += 2; continue }
      out.push(ch === '\n' ? '\n' : ' ')
      i += 1
      continue
    }
    if (mode === 'regex') {
      // Dans le corps d’une regex, un commentaire n’est pas un commentaire : les échappements et les classes de caractères (`/` dans `[/]` ne clôturent pas) sont recopiés tels quels.
      if (ch === '\\') { out.push(ch, next === undefined ? '' : next); i += 2; continue }
      if (ch === '[') { inClass = true; out.push(ch); i += 1; continue }
      if (ch === ']') { inClass = false; out.push(ch); i += 1; continue }
      if (ch === '/' && !inClass) {
        out.push(ch)
        i += 1
        while (i < text.length && /[a-z]/i.test(text[i])) { out.push(text[i]); i += 1 }
        mode = 'code'
        continue
      }
      out.push(ch)
      i += 1
      continue
    }
    // Chaînes / templates : les échappements sont recopiés en bloc, le reste est copié tel quel.
    if (ch === '\\') { out.push(ch, next === undefined ? '' : next); i += 2; continue }
    if ((mode === 'single' && ch === "'") || (mode === 'double' && ch === '"') || (mode === 'template' && ch === '`')) {
      mode = 'code'
      out.push(ch)
      i += 1
      continue
    }
    if (mode === 'template' && ch === '$' && next === '{') {
      stack.push('template')
      mode = 'code'
      out.push('${')
      i += 2
      continue
    }
    out.push(ch)
    i += 1
  }
  return out.join('')
}

test('Auto-contrôle du garde-fou : stripComments ne retire que les commentaires, n’avale pas le contenu des chaînes/templates/regex (Q2R R2)', () => {
  // ① Les trois types de commentaires ont vraiment disparu.
  assert.equal(stripComments('a // b\nc').includes('b'), false, 'Le commentaire de ligne doit disparaître')
  assert.equal(stripComments('a /* b */ c').includes('b'), false, 'Le commentaire bloc doit disparaître')
  assert.equal(stripComments('a /* b\nc */ d').includes('b'), false, 'Le commentaire bloc sur plusieurs lignes doit disparaître')
  assert.equal(stripComments('a /* b\nc */ d').includes('c'), false, 'Le commentaire bloc sur plusieurs lignes doit disparaître')
  assert.equal(stripComments('/**\n * Commentaire avec /tmp/ et //\n */\nreal()').includes('/tmp/'), false,
    'Le /tmp/ dans un JSDoc n’est pas du code')
  assert.ok(stripComments('/** doc */\nreal()').includes('real()'), 'Le code après le bloc doit rester')

  // ② Rien du contenu des chaînes / templates / regex ne doit manquer (sinon c’est le faux vert du « trop retiré »).
  const untouched = [
    "const u = 'http://x//y'",
    'const u = "a/*b*/c"',
    'const t = `a//b`',
    'const r = /\\/tmp\\//',
    'const r = /a[/]b/g',
    "const s = 'a\\'b//c'",
  ]
  for (const raw of untouched) {
    assert.equal(stripComments(raw), raw, 'Contenu de chaîne/template/regex retiré par erreur : ' + JSON.stringify(raw))
  }

  // ②b À l’inverse : une **division** ne doit pas être prise pour un début de regex (elle mangerait jusqu’au `/` suivant, vrai code mangé → faux vert).
  for (const raw of ['const x = a / b // c', 'const x = (a) / 2 // c', 'const x = n[0] / 2 // c', 'const x = 10 / 2 // c']) {
    const stripped = stripComments(raw)
    assert.equal(stripped.trimEnd(), raw.slice(0, raw.indexOf('//')).trimEnd(),
      'La division doit rester, le commentaire de ligne doit être retiré : ' + JSON.stringify(raw) + ' → ' + JSON.stringify(stripped))
  }

  // ③ Les commentaires dans l’interpolation du template doivent être retirés, mais le template lui-même (avec les ${} imbriqués) doit rester.
  for (const raw of ['const t = `x${a // c\n}b`', 'const t = `x${ { k: 1 } // c\n}b`']) {
    const stripped = stripComments(raw)
    assert.equal(stripped.includes('// c'), false, 'Les commentaires dans l’interpolation du template doivent aussi être retirés : ' + JSON.stringify(raw))
    assert.ok(stripped.includes('`x${a') || stripped.includes('`x${ { k: 1 }'), 'Le début du template doit rester')
    assert.ok(stripped.includes('}b`'), 'La fin du template doit rester : ' + JSON.stringify(stripped))
  }

  // ④ Les numéros de ligne ne changent pas (positions de commentaires en espaces, sauts de ligne conservés), et c’est idempotent.
  const multi = 'a // x\nb /* y\nz */ c\n'
  assert.equal(stripComments(multi).split('\n').length, multi.split('\n').length, 'Les numéros de ligne ne doivent pas changer')
  assert.equal(stripComments(stripComments(multi)), stripComments(multi), 'stripComments doit être idempotent')
})

test('Entrée des preuves navigateur : les scénarios gate/modèles restent dans la suite Chromium officielle et ne dépendent pas des sondes /tmp', () => {
  const suitePath = join(ROOT, 'scripts', 'verify-panel-chromium.mjs')
  const source = readFileSync(suitePath, 'utf8')

  // A. Déclaration : 17, sans doublon, ids et textes dans la source unique.
  assert.equal(GATE_MODEL_SCENARIO_IDS.length, 17,
    'Les scénarios gate/modèles doivent être exactement 17 (U1-V0…V6 en tout 7 + U5-V0…V6b en tout 10), obtenu ' + GATE_MODEL_SCENARIO_IDS.length)
  assert.equal(new Set(GATE_MODEL_SCENARIO_IDS).size, 17, 'Les ids de scénario ne doivent pas se répéter')
  for (const id of GATE_MODEL_SCENARIO_IDS) {
    // Le nom lisible commence par l’id (un qualificatif comme « (M1 user) » peut suivre), le tout visible d’un coup dans le SUMMARY.
    // Une assertion négative exclut « U5-V2b avalé par le préfixe U5-V2 ».
    assert.match(GATE_MODEL_SCENARIOS[id] || '', new RegExp('^' + id + '(?![A-Za-z0-9])'),
      'Le nom lisible du scénario ' + id + ' doit commencer par l’id')
  }

  // B. Enregistrement : spawn dry-run pour obtenir « les scénarios réellement enregistrés dans le source ».
  const dry = spawnSync(process.execPath, [suitePath, '--list-scenarios'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
    // Le dry-run ne parse que la racine du dépôt : pas de navigateur, pas de connexion à l’installation DSH.
    env: { ...process.env, DSH_SUPERAGENT_REPO: ROOT },
  })
  assert.equal(dry.status, 0, 'Le dry-run --list-scenarios doit exit 0 : ' + (dry.stderr || dry.stdout))
  const listed = JSON.parse(dry.stdout)
  assert.deepEqual(listed.declared, GATE_MODEL_SCENARIO_IDS, 'Le declared du dry-run doit venir de scripts/gate-model-scenarios.mjs')
  assert.equal(listed.total, 17, 'Le nombre d’enregistrements annoncé par le dry-run doit être 17')
  assert.deepEqual([...listed.registered].sort(), [...GATE_MODEL_SCENARIO_IDS].sort(),
    'Les scénarios réellement enregistrés dans la suite doivent correspondre exactement à la déclaration : un de moins = scénario supprimé en bloc ; un en plus/doublon = oubli d’enregistrement ou enregistrement en double')

  // C. Critère : le point d’enregistrement de chaque scénario doit avoir un vrai critère, et pas de code mort.
  // Tous les contrôles structurels tournent sur le code **privé de ses commentaires** — envelopper le point d’enregistrement dans `/* … */` doit rougir (Q2R R2).
  const code = stripComments(source)
  for (const id of GATE_MODEL_SCENARIO_IDS) {
    const call = new RegExp(GATE_MODEL_REGISTRAR + "\\(\\s*'" + id + "'\\s*,")
    assert.equal(call.test(code), true, 'Le scénario ' + id + ' n’est pas enregistré via ' + GATE_MODEL_REGISTRAR)
    const gutted = new RegExp(GATE_MODEL_REGISTRAR + "\\(\\s*'" + id + "'\\s*,\\s*true\\b")
    assert.equal(gutted.test(code), false, 'Le critère du scénario ' + id + ' est le littéral true (affirmation vidée)')
  }
  assert.equal(/if\s*\(\s*false\s*\)/.test(code), false,
    'if (false) ne doit pas apparaître dans la suite officielle : cela transformerait le scénario en code mort jamais exécuté')

  // D. Le troisième verrou lui-même doit avoir un critère (Q2R R1) : `assertAllGateScenariosRan()` est le filet d’exécution,
  //    mais le garde-fou statique ne le **référençait pas** — supprimer cette ligne d’appel laissait `npm test` entièrement vert, le verrou était retiré silencieusement.
  //    Ici, « la définition est là » + « l’appel est là » sont fixés (toujours sur le code privé de commentaires).
  assert.match(code, /function\s+assertAllGateScenariosRan\s*\(/,
    'À la suite officielle, la définition de assertAllGateScenariosRan manque (le troisième verrou a-t-il été supprimé ?)')
  assert.match(code, /^[ \t]*assertAllGateScenariosRan\(\)[ \t]*$/m,
    'À la suite officielle, assertAllGateScenariosRan() n’est pas appelé : l’affirmation d’intégrité d’exécution a été retirée silencieusement, le troisième verrou est inopérant')

  assert.ok(source.includes("url.pathname === '/session-superagent/gates' && method === 'GET'"),
    'À la suite officielle, le fixture GET /gates manque')
  assert.ok(source.includes("url.pathname === '/session-superagent/gates/models' && method === 'GET'"),
    'À la suite officielle, le fixture GET /gates/models manque')
  assert.ok(source.includes("'/__fixture/gate-delays'") && source.includes("'/__fixture/model-delays'"),
    'À la suite officielle, l’interrupteur de fixture d’injection de délai par requête manque (retard/désordre impossibles à reproduire)')
  // Regroupement de requêtes : sans cache:'no-store', deux GET de même URL ne sont jamais en vol simultanément ; U1-V3 / U5-V2b tourneraient à vide.
  assert.ok(/nativeFetch\(input,\s*\{\s*\.\.\.\(init \|\| \{\}\),\s*cache:\s*'no-store'\s*\}\)/.test(code),
    'L’emballage window.fetch du harness doit porter cache:no-store (sinon les requêtes de même URL sont regroupées, les scénarios en désordre tournent à vide)')
  // Les chemins de sonde ne sont vérifiés que dans le code : le commentaire d’en-tête du fichier dit « ne dépend pas des sondes /tmp » — c’est justement l’explication à conserver.
  assert.equal(/\/tmp\//.test(code), false, 'Le code de la suite officielle ne doit pas dépendre des sondes /tmp')
  assert.ok(source.includes('hors de la WebView réelle de DSH'), 'Il doit être écrit que le fixture loopback n’est pas un vrai WebView')
})

// ── Nom des points d’entrée (titre du hub global à gauche / du volet droit de session) ─────────────
// Le renommage passe par subscribeTabName : libération puis réenregistrement du point d’entrée vivant. La source du nom a une seule sémantique de marque :
//   remplacement d’affichage local (localStorage de ce navigateur) > /state.brandName > défaut « SuperAgent ».
// Le remplacement ne change que le titre du volet gauche/droit, sans toucher à l’en-tête de réveil / à l’étiquette ack.

const TAB_NAME_KEY = 'dsh-session-superagent.tab-name'
const TAB_NAME_MAX_POINTS = 24

/** localStorage en mémoire : permet d’affirmer écritures/suppressions et de lever des erreurs à la demande (mode privé, quota plein). */
const memoryStorage = (initial = {}, options = {}) => {
  const map = new Map(Object.entries(initial))
  const calls = { get: [], set: [], remove: [] }
  return {
    calls,
    map,
    getItem(key) {
      calls.get.push(key)
      if (options.readError) throw options.readError
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      calls.set.push([key, String(value)])
      if (options.writeError) throw options.writeError
      map.set(key, String(value))
    },
    removeItem(key) {
      calls.remove.push(key)
      if (options.removeError) throw options.removeError
      if (options.writeError) throw options.writeError
      map.delete(key)
    },
  }
}

const liveSidebar = (client) => client.liveRegistrations().find((r) => r.opts.name === 'sidebar.panellist' && r.opts.id === 'session-superagent')
const globalPanel = (client) => client.liveRegistrations().find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
const nodeTextOf = (node) => (node && node.props
  ? (node.props.children || []).filter((child) => typeof child === 'string').join('')
  : '')
const buttonByText = (nodes, label) => nodes.find((n) => n.type === 'button' && nodeTextOf(n) === label)
const tabNameInput = (nodes) => nodes.find((n) => n.type === 'input' && n.props['aria-label'] === 'Nom de l’onglet')

const brandSnapshot = (brandName) => ({
  loading: false, error: null,
  body: {
    credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
    gh: { ok: true, version: '2.0' },
    defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3, batchLimit: 5 },
    brandName,
    watchers: [watcher('a/b')],
  },
})

/** Fausse réponse de /state : avec headers.get (call() lit l’etag). */
const stateResponse = (body) => ({
  ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body),
})

test('Le nom du point d’entrée reste par défaut « SuperAgent » : pas de remplacement local, pas de nom de marque dans /state', () => {
  const client = loadClient()
  const sidebar = liveSidebar(client)
  assert.ok(sidebar, 'sidebar.panellist doit avoir un enregistrement')
  assert.equal(sidebar.opts.label(), 'SuperAgent', 'La valeur par défaut doit être « SuperAgent »')
  assert.equal(sidebar.opts.order, 20, 'Le renommage ne doit pas toucher à l’order en passant')
})

test('L’onglet suit /state.brandName : redessiné dès que la réponse arrive, sans laisser un deuxième enregistrement', async () => {
  const client = loadClient({ fetch: async () => stateResponse({ brandName: 'Rossignol' }) })
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Au premier image, seule la valeur par défaut (/state n’est pas encore revenue)')
  const nodes = walk(client.render(globalPanel(client), deskQueue(brandSnapshot('Rossignol'))))
  const refresh = buttonByText(nodes, 'Actualiser')
  assert.ok(refresh, 'Le panneau doit pouvoir déclencher une lecture /state')
  await refresh.props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Rossignol', 'Quand /state arrive, l’onglet doit suivre')
  assert.equal(
    client.liveRegistrations().filter((r) => r.opts.name === 'sidebar.panellist' && r.opts.id === 'session-superagent').length,
    1, 'La réenregistrement ne doit pas laisser un deuxième enregistrement de même id',
  )
})

test('Le remplacement local prime sur /state.brandName (priorité : remplacement local > brandName > défaut)', async () => {
  const client = loadClient({
    localStorage: memoryStorage({ [TAB_NAME_KEY]: 'Nocturne' }),
    fetch: async () => stateResponse({ brandName: 'Rossignol' }),
  })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Après rafraîchissement, le remplacement local doit être relu')
  const nodes = walk(client.render(globalPanel(client), deskQueue(brandSnapshot('Rossignol'))))
  await buttonByText(nodes, 'Actualiser').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Même arrivée du nom de marque, le remplacement local ne doit pas être écrasé')
})

test('Réglages→sources change le nom de l’onglet : après sauvegarde, l’onglet se met à jour immédiatement et écrit dans ce stockage local', () => {
  const storage = memoryStorage()
  const client = loadClient({ localStorage: storage })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  assert.ok(input, 'Réglages→sources doit avoir le champ « Nom de l’onglet » (nom de l’onglet)')
  assert.equal(input.props.value, 'SuperAgent', 'Le champ doit porter le nom courant (pas vide)')
  input.props.onChange({ target: { value: 'Nocturne' } })
  queue[queue.length - 2] = 'Nocturne'
  const save = buttonByText(walk(client.render(globalPanel(client), queue)), 'Enregistrer le nom')
  assert.ok(save, 'Le bouton de sauvegarde doit exister')
  save.props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Après sauvegarde, l’onglet de la GUI courante doit changer immédiatement')
  assert.deepEqual(storage.calls.set.at(-1), [TAB_NAME_KEY, 'Nocturne'], 'Doit écrire dans le localStorage')
})

test('Sauvegarder le nom de l’onglet vide = restaurer le défaut : effacer le remplacement local (retour à brandName)', () => {
  const storage = memoryStorage({ [TAB_NAME_KEY]: 'Nocturne' })
  const client = loadClient({ localStorage: storage })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne')
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  input.props.onChange({ target: { value: '   ' } })
  queue[queue.length - 2] = '   '
  buttonByText(walk(client.render(globalPanel(client), queue)), 'Enregistrer le nom').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Une valeur vide (y compris que des espaces) doit restaurer le défaut')
  assert.deepEqual(storage.calls.remove, [TAB_NAME_KEY], 'Doit vraiment supprimer ce remplacement, pas écrire une chaîne vide')
  assert.equal(storage.map.size, 0)
})

test('Quand la lecture localStorage lève une erreur, repli sûr sur le défaut (sans casser l’apply du plugin)', () => {
  const client = loadClient({
    localStorage: memoryStorage({ [TAB_NAME_KEY]: 'Nocturne' }, { readError: new Error('SecurityError: Accès refusé') }),
  })
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Sans lecture, repli sur le défaut, ne doit pas lever')
})

test('Quand l’écriture localStorage échoue : effective quand même dans cette session, mais dire honnêtement « retour au défaut après rafraîchissement »', () => {
  const storage = memoryStorage({}, { writeError: new Error('QuotaExceededError') })
  const client = loadClient({ localStorage: storage })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  input.props.onChange({ target: { value: 'Nocturne' } })
  queue[queue.length - 2] = 'Nocturne'
  buttonByText(walk(client.render(globalPanel(client), queue)), 'Enregistrer le nom').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Même en cas d’échec d’écriture, doit être effective dans cette session')
  const toast = client.stateCalls().map((call) => call.next)
    .filter((next) => next && typeof next === 'object' && typeof next.text === 'string').pop()
  assert.ok(toast, 'La sauvegarde doit avoir un retour Toast')
  assert.equal(toast.tone, 'error', 'Ne pas réussir à conserver est un état d’erreur, ne pas rapporter le succès')
  assert.ok(toast.text.includes('Le nom par défaut sera rétabli après actualisation'), 'La portée doit être claire : ' + toast.text)
})

test('Le nom de l’onglet est tronqué par points de code, sans casser les paires d’agents (les emojis ne sont pas coupés en deux)', () => {
  const client = loadClient({ localStorage: memoryStorage() })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  input.props.onChange({ target: { value: '😀'.repeat(30) } })
  const clamped = client.stateCalls().map((call) => call.next).filter((next) => typeof next === 'string').pop()
  assert.equal([...clamped].length, TAB_NAME_MAX_POINTS, 'La troncature par points de code doit se faire dès la saisie : ' + JSON.stringify(clamped))
  assert.ok([...clamped].every((ch) => ch === '😀'), 'Après troncature, chaque point de code doit être un emoji complet')
  queue[queue.length - 2] = '😀'.repeat(30)
  buttonByText(walk(client.render(globalPanel(client), queue)), 'Enregistrer le nom').props.onClick()
  const label = liveSidebar(client).opts.label()
  assert.equal([...label].length, TAB_NAME_MAX_POINTS, 'La sauvegarde doit aussi tronquer par points de code')
  assert.equal(label, '😀'.repeat(TAB_NAME_MAX_POINTS))
})

test('Le nom de l’onglet réutilise les règles de normalizeBrandName (trim / aplatissement des sauts de ligne / repli des valeurs vides)', async () => {
  const { normalizeBrandName } = await import('../lib/watch.js')
  for (const raw of ['', '   ', 'Rossignol', ' a\nb ', '\n', 'x'.repeat(40)]) {
    const client = loadClient({ fetch: async () => stateResponse({ brandName: raw }) })
    const nodes = walk(client.render(globalPanel(client), deskQueue(brandSnapshot(raw))))
    await buttonByText(nodes, 'Actualiser').props.onClick()
    const expected = [...normalizeBrandName(raw)].slice(0, TAB_NAME_MAX_POINTS).join('')
    assert.equal(liveSidebar(client).opts.label(), expected, 'Même source que les règles de lib/watch.js : ' + JSON.stringify(raw))
  }
})

test('Le renommage ne réenregistre qu’une seule rangée gauche : même id / même order / même component, sans doublon ni changement de composant', () => {
  const client = loadClient({ localStorage: memoryStorage() })
  const first = liveSidebar(client)
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  tabNameInput(walk(client.render(globalPanel(client), queue))).props.onChange({ target: { value: 'Nocturne' } })
  queue[queue.length - 2] = 'Nocturne'
  buttonByText(walk(client.render(globalPanel(client), queue)), 'Enregistrer le nom').props.onClick()
  const second = liveSidebar(client)
  assert.equal(second.opts.id, 'session-superagent')
  assert.equal(second.opts.order, 20, 'L’order doit rester tel quel')
  assert.equal(second.Component, first.Component, 'Le component doit rester tel quel')
  assert.equal(client.liveRegistrations().filter((r) => r.opts.name === 'sidebar.panellist' && r.opts.id === 'session-superagent').length, 1)
  assert.equal(client.registrations.filter((r) => r.opts.name === 'sidebar.panellist' && r.opts.id === 'session-superagent').length, 2, 'Exactement deux dans l’historique : l’ancien a été libéré')
})

test('Quand la restauration du défaut ne parvient pas à supprimer le remplacement : l’onglet revient au défaut immédiatement, sans feindre la persistance (après rafraîchissement, l’ancien nom peut revenir)', async () => {
  const storage = memoryStorage(
    { [TAB_NAME_KEY]: 'Nocturne' },
    { removeError: new Error('SecurityError: Suppression refusée') },
  )
  const client = loadClient({ localStorage: storage, fetch: async () => stateResponse({ brandName: 'Rossignol' }) })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'D’abord relire l’ancien remplacement')
  const queue = deskQueue(brandSnapshot('Rossignol'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  input.props.onChange({ target: { value: '' } })
  queue[queue.length - 2] = ''
  buttonByText(walk(client.render(globalPanel(client), queue)), 'Rétablir le nom par défaut').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Même sans suppression, retour immédiat au défaut dans cette session')
  assert.deepEqual(storage.calls.remove, [TAB_NAME_KEY], 'Doit vraiment tenter la suppression, pas seulement changer la mémoire')
  assert.equal(storage.map.get(TAB_NAME_KEY), 'Nocturne', 'Dans le stub, la suppression échoue : l’ancienne valeur est toujours là (simulation d’une relecture après rafraîchissement)')
  const toast = client.stateCalls().map((call) => call.next)
    .filter((next) => next && typeof next === 'object' && typeof next.text === 'string').pop()
  assert.ok(toast, 'La restauration du défaut doit aussi avoir un retour')
  assert.equal(toast.tone, 'error', 'L’échec de suppression est un état d’erreur, ne pas rapporter le succès')
  assert.ok(toast.text.includes('il pourrait redevenir'), 'Il doit être dit que l’ancien nom peut revenir : ' + toast.text)
  assert.ok(!toast.text.includes('Le nom par défaut a été rétabli définitivement'), 'Ne pas utiliser la formulation persistante « Le nom par défaut a été rétabli définitivementX » (défaut restauré : X)')

  // Le remplacement en mémoire a bien été vidé : le nom de marque arrive, l’onglet suit brandName (si le remplacement était encore là, ce serait toujours « Nocturne »)
  await buttonByText(walk(client.render(globalPanel(client), queue)), 'Actualiser').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Rossignol', 'Remplacement vidé : le nom de marque doit pouvoir reprendre la main sur l’onglet')
})

test('Une autre page change le nom de l’onglet : l’événement storage suit le nouveau nom, la suppression revient au défaut (toujours un seul enregistrement)', () => {
  const storage = memoryStorage()
  const client = loadClient({ localStorage: storage })
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Enregistrement par défaut')
  const deskCount = () => client.liveRegistrations().filter((r) => r.opts.name === 'sidebar.panellist' && r.opts.id === 'session-superagent').length
  assert.equal(client.windowListenerCount('storage'), 1, 'apply doit accrocher un écouteur storage')

  // Un autre onglet a écrit un **nouveau nom personnalisé** : ne pas effacer le remplacement pour revenir au nom de marque, synchroniser sur le nouveau nom
  storage.setItem(TAB_NAME_KEY, 'Nocturne')
  assert.equal(
    client.dispatchWindowEvent('storage', { key: TAB_NAME_KEY, newValue: 'Nocturne' }),
    1, 'L’événement storage doit vraiment être appelé',
  )
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Un nouveau nom défini par une autre page doit être suivi, pas de retour au nom de marque')
  assert.equal(deskCount(), 1, 'Réenregistrement de même id, un seul')

  // Une écriture sans rapport avec cette clé ne doit pas toucher à l’onglet
  client.dispatchWindowEvent('storage', { key: 'dsh-session-superagent.other', newValue: 'Autre chose' })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'Une clé sans rapport ne doit pas changer l’onglet')

  // Une autre page restaure le défaut (suppression du remplacement) → retour au nom de marque / défaut
  storage.removeItem(TAB_NAME_KEY)
  client.dispatchWindowEvent('storage', { key: TAB_NAME_KEY, newValue: null })
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'L’événement de suppression revient au défaut')
  assert.equal(deskCount(), 1, 'La suppression est aussi un réenregistrement, toujours un seul')
})

// ── Revue finale M1 : quand le nom change de l’extérieur, le brouillon du panneau doit suivre, ne pas réécrire l’ancien nom ─────────
// `tabNameDraft` est le dernier slot de la file positionnelle ; le setter du stub de test évalue les mises à jour fonctionnelles selon le **brouillon courant** et les note,
// on peut donc affirmer directement « ce qu’a valu le brouillon après cette synchronisation ».

const draftSlot = () => deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings').length - 2
const lastDraftValue = (client) => {
  const calls = client.stateCalls().filter((call) => call.index === draftSlot())
  assert.ok(calls.length > 0, 'Après un renommage externe, le slot de brouillon doit recevoir une synchronisation')
  return calls[calls.length - 1].next
}

test('M1 : après un renommage externe, un brouillon propre suit le nouveau nom (ne réécrit pas l’ancien)', () => {
  const storage = memoryStorage()
  const client = loadClient({ localStorage: storage })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  const input = tabNameInput(walk(client.render(globalPanel(client), queue)))
  assert.equal(input.props.value, 'SuperAgent', 'Au premier image, le brouillon = le nom courant')
  client.runEffects()

  storage.setItem(TAB_NAME_KEY, 'Nocturne')
  client.dispatchWindowEvent('storage', { key: TAB_NAME_KEY, newValue: 'Nocturne' })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'L’onglet doit suivre le nouveau nom défini par une autre page')
  assert.equal(lastDraftValue(client), 'Nocturne', 'Le brouillon propre doit aussi devenir le nouveau nom')

  // Au clic sur sauvegarder, le brouillon est déjà le nouveau nom : ne pas réécrire l’ancien
  const rerendered = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  rerendered[draftSlot()] = lastDraftValue(client)
  buttonByText(walk(client.render(globalPanel(client), rerendered)), 'Enregistrer le nom').props.onClick()
  assert.equal(storage.map.get(TAB_NAME_KEY), 'Nocturne', 'La sauvegarde ne doit pas écraser le nouveau nom d’une autre page avec un ancien brouillon')
})

test('M1 : un brouillon sale n’est pas écrasé par un renommage externe (le choix de l’utilisateur prime)', () => {
  const storage = memoryStorage()
  const client = loadClient({ localStorage: storage })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  queue[draftSlot()] = 'Je suis en train de saisir'
  walk(client.render(globalPanel(client), queue))
  client.runEffects()
  storage.setItem(TAB_NAME_KEY, 'Nocturne')
  client.dispatchWindowEvent('storage', { key: TAB_NAME_KEY, newValue: 'Nocturne' })
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne', 'L’onglet suit toujours')
  assert.equal(lastDraftValue(client), 'Je suis en train de saisir', 'Un brouillon sale ne doit pas être écrasé par un événement externe')
})

test('M1 : un brandName qui arrive en retard synchronise aussi le brouillon propre', async () => {
  const client = loadClient({ fetch: async () => stateResponse({ brandName: 'Rossignol' }) })
  const queue = deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')
  walk(client.render(globalPanel(client), queue))
  client.runEffects()
  await buttonByText(walk(client.render(globalPanel(client), queue)), 'Actualiser').props.onClick()
  assert.equal(liveSidebar(client).opts.label(), 'Rossignol')
  assert.equal(lastDraftValue(client), 'Rossignol', 'brandName en retard : le brouillon propre suit')
})

test('M1 : localStorage.clear() (event.key === null) est traité comme une suppression du remplacement', () => {
  const storage = memoryStorage({ [TAB_NAME_KEY]: 'Nocturne' })
  const client = loadClient({ localStorage: storage })
  walk(client.render(globalPanel(client), deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')))
  client.runEffects()
  assert.equal(liveSidebar(client).opts.label(), 'Nocturne')
  storage.map.clear()
  assert.equal(client.dispatchWindowEvent('storage', { key: null, newValue: null }), 1, 'L’événement clear doit aussi être traité')
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Après clear, retour au défaut')
  assert.equal(lastDraftValue(client), 'SuperAgent', 'Le brouillon propre revient au défaut avec')
})

test('M1 : les événements storage d’une clé sans rapport sont toujours ignorés', () => {
  const storage = memoryStorage()
  const client = loadClient({ localStorage: storage })
  walk(client.render(globalPanel(client), deskQueue(brandSnapshot('SuperAgent'), null, {}, 'settings')))
  client.runEffects()
  client.dispatchWindowEvent('storage', { key: 'dsh-session-superagent.other', newValue: 'Autre chose' })
  assert.equal(liveSidebar(client).opts.label(), 'SuperAgent', 'Une clé sans rapport ne change pas l’onglet')
  assert.equal(client.stateCalls().filter((call) => call.index === draftSlot()).length, 0, 'Et ne touche pas au brouillon')
})

test('B5 : suivi issue et suivi PR cohabitant sur le même repo et la même session, le clic sur la rangée PR ne déplie que l’éditeur PR', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [
        watcher('o/r', { id: 'o/r#session-o/r', kind: 'issue', enabled: true }),
        watcher('o/r', { id: 'pr:o/r#session-o/r', kind: 'pr', audit: true, adversarialAudit: false, auditMode: 'inline', enabled: true }),
      ],
    },
  }
  // Clic sur la rangée PR (editing est la clé kind complète) : seul le formulaire PR rend « audit / audit adversarial / mode d’exécution ».
  // SaveBar ne se rend que si dirty : avec un draft différent du snapshot.
  const nodes = walk(render(desk, deskQueue(snapshot, 'pr:o/r#session-o/r', { audit: true, adversarialAudit: true })))
  const buttons = nodes.filter((n) => n.type === 'button')
    .map((b) => (b.props.children || []).filter((c) => typeof c === 'string').join(''))
  assert.ok(buttons.includes('Enregistrer'), 'Le clic sur la rangée PR doit déplier l’éditeur PR (avec bouton de sauvegarde) : ' + buttons.join('|'))
})

test('B7 : le formulaire du suivi PR n’a pas d’exécution isolée / répertoire de travail isolé, le suivi issue les a toujours', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = (kind, id) => ({
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      watchers: [watcher('o/r', { id, kind, enabled: true })],
    },
  })
  // Le label du contrôle est le #text du Field, pas le texte du button.
  const labelsOf = (nodes) => nodes.filter((n) => n.type === '#text').map((n) => n.text)
  const prNodes = walk(render(desk, deskQueue(snapshot('pr', 'pr:o/r#session-o/r'), 'pr:o/r#session-o/r')))
  const prLabels = labelsOf(prNodes)
  assert.ok(!prLabels.includes('Exécution isolée'), 'Le suivi PR ne doit pas avoir « Exécution isolée » (exécution isolée) : ' + prLabels.join('|'))
  assert.ok(!prLabels.includes('Répertoire de travail isolé'), 'Le suivi PR ne doit pas avoir « Répertoire de travail isolé » (répertoire de travail isolé)')
  // Le résumé quand les réglages avancés sont repliés ne passe qu’une fois par le filtre advanced+number, `when` n’est pas appliqué —
  // les inputs isolés sont masqués, mais le résumé imprime quand même ces deux nombres (revérifié sur le vrai Chromium le 2026-11-13).
  const prSummary = prLabels.join('\n')
  assert.ok(!prSummary.includes('Conservation des espaces isolés (jours)'), 'Le résumé replié du suivi PR ne doit pas contenir « Conservation des espaces isolés (jours) » (jours de rétention) : ' + prSummary)
  assert.ok(!prSummary.includes('Nombre maximal d’espaces isolés à conserver'), 'Le résumé replié du suivi PR ne doit pas contenir « Nombre maximal d’espaces isolés à conserver » (nombre maximal)')
  // Le titre replié lui-même doit être aiguillé par type — le corps du résumé est propre, le titre écrivait encore « Rétention des espaces isolés » (stratégie de rétention),
  // ce qui induit en erreur un suivi PR sans configuration d’isolation (deuxième point de la même review).
  assert.ok(!prSummary.includes('Exécution isolée'), 'Le titre replié du suivi PR ne doit pas contenir « Exécution isolée » (isolation) : ' + prSummary)
  assert.ok(prSummary.includes('Limites et priorités'), 'Le titre replié du suivi PR doit être « Limites et priorités » (limites et priorités) : ' + prSummary)
  // Le suivi issue doit être conservé tel quel : la stratégie de rétention dans le résumé n’apparaît que quand isolated est ouvert (les quatre specs ont cette condition).
  const issueLabels = labelsOf(walk(render(desk, deskQueue(
    snapshot('issue', 'o/r#session-o/r'), 'o/r#session-o/r', { isolated: true }),
  )))
  assert.ok(issueLabels.includes('Exécution isolée'), 'Les capacités d’isolation du suivi issue ne sont pas affectées')
  const issueSummary = issueLabels.join('\n')
  assert.ok(issueSummary.includes('Conservation des espaces isolés (jours)'), 'Le résumé replié du suivi issue a toujours la stratégie de rétention')
  assert.ok(issueSummary.includes('Limites, priorités et conservation des espaces isolés'), 'Le titre replié du suivi issue garde le texte d’origine : ' + issueSummary)
})

// ── Hub trois colonnes ──────────────────────────────────────────────────────
// Les trois colonnes (sessions à gauche / affectations au centre / sources à droite) sont le point d’ancrage de l’architecture de l’information du Hub.
// Deux contrats à fixer, tous deux issus de mesures réelles :
// 1. Doit être masqué quand un filtre est actif — les trois colonnes dessinent l’agrégat complet ; ne pas suivre le filtre équivaut à « la recherche n’a pas d’effet » ;
// 2. Ne pas mettre dans le volet droit de session — 314 px ne contiennent pas trois colonnes, il n’y doit y avoir que les affaires propres de la session.
test('Hub trois colonnes : apparaît dans le hub global sans filtre, avec les trois sections sessions/affectations/sources', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      unrouted: { count: 3, recent: [] },
      watchers: [
        watcher('a/b', { id: 'a/b#s1', sessionId: 's1' }),
        watcher('c/d', { id: 'c/d#s2', sessionId: 's2', ownerSessionId: 's1' }),
        watcher('e/f', { id: 'e/f#s3', sessionId: 's3', provider: 'gitee' }),
      ],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'overview')))
  const cls = nodes.map((n) => (n.props && n.props.className) || '').join(' ')
  assert.ok(cls.includes('dt-hub3'), 'Le hub global doit afficher le conteneur trois colonnes')
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  for (const label of ['Session', 'Centre de distribution', 'Sources']) {
    assert.ok(text.includes(label), 'Aux trois colonnes, il manque la colonne « ' + label + ' » : ' + text.slice(0, 200))
  }
  // Affectation : s1 est affectée à s2 (celle où ownerSessionId !== sessionId)
  assert.ok(text.includes('Associer'), 'L’affectation inter-sessions doit être marquée')
  // Le compteur non routé doit entrer dans la meta
  assert.ok(/Sans destination :\s*3/.test(text.replace(/\s+/g, ' ')), 'Le nombre non routé doit s’afficher : ' + text.slice(0, 200))
})

test('Hub trois colonnes : masqué en cas de recherche ou de filtre d’état (sinon le filtre semble sans effet)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      unrouted: { count: 0, recent: [] },
      watchers: [watcher('a/b', { id: 'a/b#s1', sessionId: 's1' }), watcher('c/d', { id: 'c/d#s2', sessionId: 's2' })],
    },
  }
  // Avec un terme de recherche
  const searched = walk(render(desk, deskQueue(snapshot, null, {}, 'overview', 'a/b')))
  const searchedCls = searched.map((n) => (n.props && n.props.className) || '').join(' ')
  assert.ok(!searchedCls.includes('dt-hub3'), 'En recherche, les trois colonnes doivent être masquées, sinon les sessions sans correspondance seraient encore listées')
})

test('Hub trois colonnes : pas dans le volet droit de session (314 px ne suffisent pas)', () => {
  const { registrations, render } = loadClient()
  // Le volet droit de session est un autre enregistrement (sidebar.right.pane.tab), pas le main global — tester cette ligne avec main passerait à tort.
  const desk = registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab')
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      unrouted: { count: 1, recent: [] },
      watchers: [watcher('a/b', { id: 'a/b#s1', sessionId: 's1' })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, 's1', {}, 'overview')))
  const cls = nodes.map((n) => (n.props && n.props.className) || '').join(' ')
  assert.ok(!cls.includes('dt-hub3'), 'Le volet droit de session ne doit pas afficher trois colonnes')
})

// ── Les deux points de rupture de dégradation des trois colonnes ─────────────────
// Les trois colonnes se dégradent par container query (900 px→deux colonnes, 560 px→une), **sans mesurer la largeur en JS**.
// Cette couche n’avait pas de test auparavant : casser un point de rupture ferait tenir trois colonnes sur écran étroit, pendant que tous les tests unitaires restent verts.
// Affirmation directement sur le texte CSS dans le source, sans dépendre du rendu.
test('Hub trois colonnes : trois colonnes par défaut, deux à 900 px, une à 560 px (container query, pas de JS)', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  const start = src.indexOf('/* Hub à trois colonnes')
  assert.ok(start > 0, 'Le segment CSS des trois colonnes est introuvable')
  const end = src.indexOf('/* Mise en page du panneau et commandes locales', start)
  const css = src.slice(start, end === -1 ? src.length : end)

  // Trois colonnes par défaut
  assert.match(css, /\.dt-hub3 \{ display: grid; grid-template-columns: repeat\(3/,
    'Par défaut, trois colonnes sont obligatoires ; obtenu : ' + css.slice(0, 200))

  // 900 px → deux colonnes
  assert.match(css, /@container \(max-width: 900px\) \{ \.dt-hub3 \{ grid-template-columns: repeat\(2/,
    'Le point de rupture 900 px doit dégrader en deux colonnes')

  // 560 px → une colonne
  assert.match(css, /@container \(max-width: 560px\) \{ \.dt-hub3 \{ grid-template-columns: minmax\(0, 1fr\)/,
    'Le point de rupture 560 px doit dégrader en une colonne')

  // Clé : ne pas mesurer la largeur en JS pour dégrader (ça tremble au resize, et le premier image est faux)
  assert.ok(!/innerWidth|clientWidth|ResizeObserver/.test(css),
    'La dégradation des trois colonnes ne peut reposer que sur la container query, pas sur une mesure JS de la largeur')
})

// ── Le Hub trois colonnes est fait pour les humains, pas pour le dépannage ─────────
// Exigence explicite de l’utilisateur le 2026-12-03 : une UI tournée vers l’utilisateur, simple et lisible.
// La colonne « sessions » listait d’abord les 20 premiers caractères du sessionId — l’id réel est
// `session-bdb66fbf-aefb-49e1-bfbc-d7244948d903`, tronqué, l’utilisateur ne reconnaissait pas la session
// et ne savait pas quoi en faire. Affichage désormais du nom du repo surveillé par cette session (`owner/repo`, identifiable d’un coup d’œil).
test('La colonne sessions du Hub affiche le nom du repo, pas le sessionId tronqué', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const SID = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const snapshot = {
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'none', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      unrouted: { count: 0, recent: [] },
      watchers: [watcher('MYCF711/dsh-go', { id: 'MYCF711/dsh-go#x', sessionId: SID })],
    },
  }
  const nodes = walk(render(desk, deskQueue(snapshot, null, {}, 'overview')))
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' ')
  assert.ok(!text.includes('session-aaaaaaaa'), 'La colonne sessions ne doit pas afficher le préfixe du sessionId (illisible pour l’utilisateur) : ' + text.slice(0, 300))
  assert.ok(text.includes('MYCF711/dsh-go'), 'La colonne sessions doit afficher le nom du repo qu’elle surveille : ' + text.slice(0, 300))
})

// Enseignement tiré du prototype superagent officiel de DeepSeek (000-philosophy) :
//   "A panel that shows only what needs a person. **A healthy state takes no space.**"
//
// En 2.0.61, j’ai affirmé avoir corrigé selon cette règle, mais c’était écrit `problems || hubRules || hubSources`,
// et hubSources est non vide dès qu’il y a un suivi — « pas de place quand tout est sain » ne tenait que quand il n’y avait **aucun suivi** ;
// à ce moment-là, l’utilisateur voit la carte d’accompagnement, ce bloc n’est pas besoin du tout. Les utilisateurs sains voyaient en permanence un bloc de surface et une phrase
// « rien à traiter ». Le groupe B en aveugle a immédiatement pointé « déclaration et comportement incohérents ».
test('Hub trois colonnes : ne pas rendre quand tout est sain (l’état sain n’occupe pas de surface)', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const healthy = (count) => ({
    loading: false, error: null,
    body: {
      sessionGoal: null, sessionTitle: 'Session',
      credentials: { token: 'configured', sshKeyPath: 'none' },
      gh: { ok: true, version: 'gh version 2.40.0' },
      unrouted: { count, recent: [] },
      // Vraiment sain : vient d’être sondé, a un niveau, aucune erreur. Le lastPoll du fixture par défaut date de 68 heures avant,
      // ce qui déclenche lui-même l’alerte « sondage arrêté » — impossible de tester « sain » avec.
      watchers: [watcher('a/b', {
        id: 'a/b#s1', sessionId: 's1',
        lastPoll: new Date().toISOString(),
        cursor: '2026-11-01T00:00:00.000Z',
      })],
    },
  })
  const hasHub = (snap) => walk(render(desk, deskQueue(snap, null, {}, 'overview')))
    .map((n) => (n.props && n.props.className) || '').join(' ').includes('dt-hub3')

  // Des suivis, aucun problème, aucun non routé — sain, le bloc entier ne doit pas apparaître.
  // C’est précisément ce que la 2.0.61 n’avait pas réussi : un seul suivi suffit, pas besoin de « zéro suivi » pour masquer.
  assert.equal(hasHub(healthy(0)), false, 'Quand tout est sain, les trois colonnes ne doivent pas être rendues du tout (avec 1 suivi aussi)')

  // Le non routé n’est pas sain : c’est « quelqu’un a parlé, mais aucune règle ne l’a revendiqué », ce qui demande le plus d’attention humaine.
  assert.equal(hasHub(healthy(2)), true, 'S’il y a des événements non routés, cela doit apparaître (ce n’est pas un état sain)')
})

// Adaptation française de la contribution amont nº 221 de MYCF711, avec cas GitLab et identité dédiée.
test('Un gh disponible évite une alerte de jeton, seul un suivi GitHub signale une CLI indisponible', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const textOf = (gh, provider = 'github', token = 'none') => {
    const snapshot = { loading: false, error: null, body: {
      sessionGoal: null, sessionTitle: 'Session', gh,
      credentials: { token, sshKeyPath: 'none' },
      watchers: [watcher('a/b', { provider, id: (provider === 'github' ? '' : provider + ':') + 'a/b#s1', enabled: true })],
    } }
    return walk(render(desk, deskQueue(snapshot))).filter(n => n.type === '#text').map(n => n.text).join(' ')
  }
  assert.doesNotMatch(textOf({ ok: true, version: 'gh version 2.101.0' }), /Aucun jeton configuré/)
  assert.match(textOf({ ok: false }), /Commande gh indisponible/)
  assert.doesNotMatch(textOf({ ok: true }, 'github', 'configured'), /Aucun jeton configuré/)
  for (const provider of ['gitlab', 'gitee']) {
    assert.doesNotMatch(textOf({ ok: false }, provider), /Aucun jeton configuré|Commande gh indisponible/)
    assert.doesNotMatch(textOf({ ok: null }, provider), /Aucun jeton configuré|Commande gh indisponible/)
  }
})

test('Relecture et aperçu ont des libellés associés et expliquent quand le modèle intervient', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, gateQueue({ scope: 'user' })))
  for (const id of ['gate-preview-trigger', 'gate-preview-text', 'gate-semantic-model', 'gate-semantic-prompt']) {
    assert.equal(nodes.filter(n => n.props?.id === id).length, 1)
    assert.equal(nodes.filter(n => n.type === 'label' && n.props.htmlFor === id && a11yText(n).trim()).length, 1, id)
  }
  assert.match(gateText(nodes), /uniquement les textes de fusion et de publication/)
  assert.match(gateText(nodes), /sans les envoyer au modèle/)
})

test('Le catalogue inaccessible explique la reprise et ne reproduit jamais une erreur brute', async () => {
  const api = gateRaceFetch({ deferModels: true })
  const panel = loadGatePanel({ repo: 'E:/work/demo', fetch: api.fetch })
  api.pending[0].deferred.resolve(gateResponse(gatePayload('E:/work/demo', { prompt: 'Ma consigne' })))
  await panel.settle()
  for (const mode of ['ancien serveur', 'réseau']) {
    const { deferred } = api.models.at(-1)
    if (mode === 'réseau') {
      deferred.reject(new Error('fetch failed sondage-confidentiel'))
      await panel.settle()
      // Après une coupure, le client redécouvre l’hôte et réessaie une fois.
      assert.notEqual(api.models.at(-1).deferred, deferred)
      api.models.at(-1).deferred.reject(new Error('fetch failed sondage-confidentiel'))
    } else deferred.resolve(gateResponse({ ok: false, models: [{ id: 'fantôme' }], error: 'fetch failed sondage-confidentiel' }))
    await panel.settle()
    const select = panel.nodes().find(n => n.props?.id === 'gate-semantic-model')
    assert.equal(select.props['aria-describedby'], 'gate-models-error')
    assert.ok(panel.nodes().some(n => n.props?.id === 'gate-models-error' && n.props.role === 'status'))
    assert.match(gateText(panel.nodes()), /Liste des modèles indisponible.*rechargez la liste/)
    assert.doesNotMatch(gateText(panel.nodes()), /fetch failed|sondage-confidentiel/)
    assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017'])
    gateModelsButton(panel).props.onClick()
    panel.flush()
    const busy = gateModelsButton(panel)
    assert.equal(busy.props['aria-disabled'], true)
    assert.equal(busy.props['aria-busy'], true)
    assert.ok(!busy.props.disabled)
    const count = api.models.length
    busy.props.onClick()
    assert.equal(api.models.length, count)
  }
  api.models.at(-1).deferred.resolve(gateResponse({ ok: true, models: [{ id: 'nouveau' }] }))
  await panel.settle()
  assert.deepEqual(gateModelValues(panel), ['group/deepseek-v4.1-flash-1017', 'nouveau'])
  assert.ok(!panel.nodes().some(n => n.props?.id === 'gate-models-error'))
  assert.equal(panel.nodes().find(n => n.props?.id === 'gate-semantic-model').props['aria-describedby'], undefined)
})

test('Le panneau distingue relecture automatique, optimisation manuelle et mode bloquant', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  for (const [enabled, mode, description] of [
    [false, 'block', /Relecture automatique désactivée/],
    [true, 'block', /un refus du modèle bloque/],
    [true, 'warn', /un refus du modèle déclenche un avertissement/],
  ]) {
    const data = gateApiPayload()
    Object.assign(data.config.semantic, { enabled, mode })
    const nodes = walk(render(desk, gateQueue({ scope: 'user', data })))
    assert.match(gateText(nodes), description)
    assert.match(gateText(nodes), /L’optimisation envoie la consigne au modèle/)
    const button = nodes.find(n => n.type === 'button' && a11yText(n) === 'Optimiser la consigne avec le modèle')
    assert.equal(button.props['aria-describedby'], 'gate-optimize-help')
    assert.equal(nodes.find(n => n.props?.id === 'gate-semantic-prompt').props.spellCheck, false)
    const retry = nodes.find(n => n.type === 'button' && a11yText(n) === 'Charger la liste des modèles')
    assert.match(retry.props.className, /dt-btn-outline/)
  }
})

function journalRendu(list, tab = 'overview', language = 'fr-CA') {
  const { registrations, render } = loadClient({ navigator: { language } })
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const root = render(desk, deskQueue(bulkSnapshot(list), null, {}, tab))
  const nodes = walk(root)
  return { nodes, text: nodes.filter(n => n.type === '#text').map(n => n.text).join('') }
}

test('Dernier réveil du dépôt · une remise en échec ne masque pas un succès de l’autre session', () => {
  const at = new Date(Date.now() - 60000).toISOString()
  const failure = watcher('a/b', { id: 's1', sessionId: 's1', lastWake: 'failed: 2020' })
  const success = watcher('a/b', { id: 's2', sessionId: 's2', lastWake: at })
  for (const list of [[failure, success], [success, failure]]) {
    assert.match(journalRendu(list).text, /Dernier réveil : 6\d.s plus tôt/)
  }
  assert.match(journalRendu([failure]).text, /Aucun réveil/)
  assert.match(journalRendu([{ ...failure, history: [{ at, ok: true, numbers: [1] }] }]).text, /Dernier réveil : 6\d.s plus tôt/)
})

test('Un réveil différé conserve le statut en attente, du journal au détail de la carte', () => {
  const at = new Date(Date.now() - 30000).toISOString()
  for (const reason of ['agent busy (running)', 'Session occupée. Position dans la file : 1.', 'Session dédiée occupée', 'busy']) {
    const row = watcher('a/b', { lastWake: 'failed: ' + reason, history: [{ at, numbers: [7], reason, ok: false }] })
    const { text } = journalRendu([row])
    assert.match(text, /En attente/)
    assert.doesNotMatch(text, /Réveil : Échec|Échec du dernier réveil|agent busy/)
    const journal = journalRendu([row], 'judge').text
    assert.match(journal, /En attente/)
    assert.match(journal, /Session (?:dédiée )?occupée/)
    assert.doesNotMatch(journal, /Ignoré|Échec du réveil|agent busy/)
  }
})

test('Une erreur de remise est distincte de l’interrogation, y compris avec l’ancien préfixe', () => {
  for (const prefix of ['wake: ', 'Échec du réveil : ', 'Échec du réveil : ']) {
    const lastError = prefix + 'La session est fermée.'
    const { text } = journalRendu([watcher('a/b', { lastError })])
    assert.match(text, /Échec du réveil/)
    assert.match(text, /a\/b · échec du réveil : La session est fermée/)
    assert.doesNotMatch(text, /Échec de l’interrogation|échec de la vérification|wake:/)
  }
  const both = journalRendu([watcher('a/b', { id: 's1', sessionId: 's1', lastError: 'wake: Session fermée' }),
    watcher('a/b', { id: 's2', sessionId: 's2', lastError: 'Échec de la lecture' })]).text
  assert.match(both, /Échec du réveil/)
  assert.match(both, /Échec de l’interrogation/)
})

test('Décisions · un seul motif, horloge régionale et date complète au survol', () => {
  const at = '2026-12-19T14:30:07Z'
  const reason = 'DSH n’a pas pu remettre le message à la session.'
  for (const language of ['fr-CA', 'fr-FR']) {
    const history = [{ at, numbers: [7], ok: false, reason }]
    const { nodes } = journalRendu([watcher('a/b', { history })], 'judge', language)
    const row = nodes.find(n => n.type === 'li' && n.props.className?.includes('dt-ticket'))
    const text = a11yText(row)
    assert.match(text, /Échec du réveil/)
    assert.doesNotMatch(text, /Ignoré/)
    assert.equal(text.split(reason).length, 2)
    const time = walk(row).find(n => n.type === 'time')
    const fmt = options => new Intl.DateTimeFormat(language, options).format(new Date(at))
    assert.equal(a11yText(time), fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }))
    assert.equal(time.props.dateTime, at)
    assert.equal(time.props.title, fmt({ day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }))
  }
})

test('Le journal traduit la file et les états historiques de l’hôte, sans perdre la cause', () => {
  for (const [reason, expected] of [['Session occupée (running). Le réveil est différé.', 'Session occupée. Le réveil est différé.'],
    ['queued', 'Demande dans la file d’attente'], ['pending', 'Demande dans la file d’attente'], ['admission', 'Demande dans la file d’attente'],
    ['Sous-tâches en cours', 'Sous-tâches en cours']]) {
    const history = [{ at: new Date().toISOString(), numbers: [7], reason, ok: false }]
    const { text } = journalRendu([watcher('a/b', { history })], 'judge')
    assert.match(text, /En attente/)
    assert.equal(text.split(expected).length, 2)
    assert.doesNotMatch(text, /running|queued|pending|admission|Échec du réveil/)
  }
})

test('Le journal et la trace serveur expliquent les mêmes décisions à partir du motif structuré', async () => {
  const { itemTrace, formatTraceText } = await import('../lib/watch.js')
  const at = new Date(Date.now() - 15000).toISOString()
  for (const reason of ['ratelimit', 'session not live', 'cap-session', 'cap-watcher', 'busy', 'queued', 'admission',
    'Session occupée (running). Le réveil est différé.', 'session-missing', 'agents-unavailable', 'active-hours', 'permission']) {
    const row = watcher('a/b', { history: [{ at, numbers: [7], reason, ok: false }] })
    const trace = itemTrace(row, 7)
    assert.equal(trace.wakes[0].reason, reason)
    const details = formatTraceText([trace]).split('\n').at(-1)
    const motif = details.split(/ · |Échec du réveil\s*:\s*/u).at(-1)
    assert.ok(motif && motif !== reason && motif !== details, details)
    const result = journalRendu([row], 'judge').text
    assert.ok(result.includes(motif), motif + ' absent pour ' + reason)
  }
})

test('Le journal indique la session et affiche le motif entier, le résumé distingue le report de la file active', () => {
  const at = new Date(Date.now() - 15000).toISOString()
  const reason = 'Session occupée. Position dans la file : 1. La demande sera livrée lorsque la session sera libre.'
  const row = watcher('a/b', { id: 'a/b#s1', sessionId: 's1', queuedWakes: 0, lastWake: 'failed: ' + reason,
    history: [{ at, numbers: [45], ok: false, reason }] })
  const journal = journalRendu([row], 'judge')
  const ticket = journal.nodes.find(n => n.type === 'li' && n.props.className?.includes('dt-ticket'))
  assert.match(a11yText(ticket), /Session s1/)
  const quote = walk(ticket).find(n => n.props?.className?.includes('dt-row-quote'))
  assert.ok(a11yText(quote).includes(reason))
  assert.doesNotMatch(quote.props.className, /\bdt-line\b/)
  const summary = journalRendu([row]).text
  assert.match(summary, /Dernière tentative reportée/)
  const legacy = { ...row, events: [{ kind: 'wake-failed', text: '', at }] }
  assert.match(journalRendu([legacy], 'judge').text, /Réveil reporté/)
  const failure = { ...row, events: [{ kind: 'wake-failed', text: 'Déconnexion', at }] }
  assert.match(journalRendu([failure], 'judge').text, /Échec du réveil/)
  assert.equal(legacy.events[0].kind, 'wake-failed', 'la projection ne réécrit pas le journal')
  assert.doesNotMatch(summary, /En attente : 1/)
  const success = new Date().toISOString()
  assert.doesNotMatch(journalRendu([{ ...row, lastWake: success }]).text, /Dernière tentative reportée/)
})

test('Sessions du même dépôt · les veilles d’activité et de contributions ne partagent pas une étiquette de tickets', () => {
  const { registrations, render } = loadClient()
  const desk = registrations.find(r => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  for (const kind of ['repository', 'pr']) {
    const row = watcher('demo/app', { id: 'suivi', sessionId: 'livraison', kind, otherSessions: ['support'] })
    const snapshot = { loading: false, error: null, body: { watchers: [row] } }
    const text = walk(render(desk, deskQueue(snapshot))).map(n => n.text).join(' ')
    assert.match(text, /Ce dépôt est aussi suivi par 1 autre session.*support/)
    assert.doesNotMatch(text, /étiquette d’acquittement est commune/)
  }
})

test('Homonymes · le message de suspension et de reprise situe la forge, le type et la session', async () => {
  const row = watcher('demo/app', { id: 'a', provider: 'gitlab', host: 'forge.example.org:8443',
    title: 'Support', sessionId: 'session-race', actionRevision: 'a'.repeat(64), createdAt: '2026-12-01T10:00:00Z' })
  const panel = loadStatefulPanel({
    queue: deskQueue({ loading: true, error: null, body: null }),
    fetch: async (url, init) => {
      if (init?.method === 'POST') row.enabled = JSON.parse(init.body).action === 'resume'
      return new URL(url, 'http://fixture.local').pathname.endsWith('/state')
        ? raceResponse({ watchers: [{ ...row }] }) : raceResponse({ ok: true })
    },
  })
  await panel.button('Actualiser').props.onClick()
  for (const [label, done] of [['Suspendre', 'Suspendu'], ['Reprendre', 'Repris']]) {
    assert.equal(await panel.button(label).props.onClick(), true)
    const toast = panel.nodes().find(n => n.props?.className === 'dt-toast')
    assert.ok(toast)
    const text = walk(toast).map(n => n.text).join('')
    assert.ok(text.includes(done) && text.includes('forge.example.org:8443/demo/app') &&
      text.includes('Tickets') && text.includes('Support') && text.includes('race'), text)
  }
})

test('Commentaire exclu · le journal indique le compte visé par la règle', async () => {
  const { load, box, panel } = notificationPanel()
  const decision = { id: 'd1', family: 'comments', type: 'comment', title: 'Commentaire 17', actor: 'robot-ci',
    at: '2026-12-12T10:00:00Z', reason: 'Auteur exclu.', action: 'created', matched: false }
  await load([box('b', { repositoryRule: { preset: 'custom', families: ['comments'], delivery: 'inbox' },
    repositoryStatus: { decisions: [decision] } })])
  const text = panel.nodes().map(n => n.text).join(' ')
  assert.match(text, /Commentaire 17 · @robot-ci · Auteur exclu/)
})

test('Commentaire reçu · seule la décision visible du même événement peut indiquer son auteur', async () => {
  const { load, box } = notificationPanel()
  const row = { id: 'd2', family: 'comments', type: 'comment', title: 'Commentaire 17', at: '2026-12-12T10:00:00Z', action: 'created' }
  for (const [change, linked] of [[{}, true], [{ id: 'd3' }, false], [{ at: '2026-12-12T11:00:00Z' }, false], [{ actor: 'courriel@example.org' }, false]]) {
    const [inbox] = await load([box('a', { repositoryStatus: {
      decisions: [{ ...row, actor: 'alice', ...change }], unread: 1, notifications: [{ ...row, notificationId: 'b'.repeat(64) }],
    } })])
    const text = walk(inbox).map(n => n.text).join(' ')
    assert.equal(text.includes('@alice'), linked, text)
    assert.doesNotMatch(text, /courriel/)
  }
})
