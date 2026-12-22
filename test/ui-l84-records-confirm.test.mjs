import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deskQueue, loadClient, watcher } from './fixtures/panel-harness.mjs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function stateWith(watchers, extra = {}) {
  return {
    loading: false,
    error: null,
    body: {
      sessionGoal: null,
      sessionTitle: 'L84',
      credentials: { token: 'none', sshKeyPath: 'none', ghConfigDir: 'none', giteeToken: 'none' },
      gh: { ok: true, version: '2.0' },
      defaults: {},
      watchers,
      ...extra,
    },
  }
}

// panel-harness ne fournit qu’un tableau aplati après dépliage des composants de fonction ; ici on préserve les relations parent/enfant pour vérifier le DOM officiel, pas seulement le texte.
function materialize(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node), props: {}, children: [] }
  if (Array.isArray(node)) return { type: 'fragment', props: {}, children: node.map(materialize).filter(Boolean) }
  if (typeof node !== 'object') return null
  if (typeof node.type === 'function') return materialize(node.type(node.props || {}))
  return {
    type: node.type,
    props: node.props || {},
    children: (node.props?.children || []).map(materialize).filter(Boolean),
  }
}

function rendered(render, registration, queue) {
  const raw = render(registration, queue)
  const tree = materialize(raw)
  if (typeof raw.__panelVerify === 'function') raw.__panelVerify()
  return tree
}

function all(node, predicate, out = []) {
  if (!node) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) all(child, predicate, out)
  return out
}

function one(node, predicate, message) {
  const matches = all(node, predicate)
  assert.equal(matches.length, 1, message + ' ; obtenu ' + matches.length)
  return matches[0]
}

function text(node) {
  if (!node) return ''
  if (node.type === '#text') return node.text
  return (node.children || []).map(text).join('')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function button(node, label) {
  return one(node, (item) => item.type === 'button' && text(item) === label, 'bouton unique « ' + label + ' » introuvable')
}

function deleteTrigger(node) {
  return one(node, (item) => item.type === 'button' && item.props?.['aria-label'] === 'Supprimer'
    && item.props?.['aria-haspopup'] === 'dialog', 'bouton de déclenchement de suppression unique introuvable')
}

function modal(node) {
  return one(node, (item) => item.type === 'div' && item.props?.className === 'dt-modal', 'dt-modal unique introuvable')
}

function shape(node) {
  if (node.type === '#text') return node.text
  return [
    typeof node.type === 'symbol' ? String(node.type) : node.type,
    node.props?.className || '',
    node.props?.role || '',
    node.props?.['aria-label'] || '',
    node.props?.['aria-haspopup'] || '',
    ...(node.children || []).map(shape),
  ]
}

function response(body, ok = true, status = 200) {
  return { ok, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }
}

function deskOf(client) {
  return client.registrations.find((item) => item.opts.name === 'main' && item.opts.key === 'session-superagent')
}

function orbitOf(client) {
  return client.registrations.find((item) => item.opts.id === 'session-superagent-orbit')
}

const anchor = { x: 720, y: 860 }

test('L84 ConfirmButton : ni le panneau principal ni l’anneau satellite ne sont armed, et le DOM du bouton de déclenchement est exactement identique', () => {
  const list = [watcher('a/b', { id: 'a/b#s1' })]
  const client = loadClient()
  const base = deskQueue(stateWith(list))
  const main = rendered(client.render, deskOf(client), [...base, false, false])
  const satellite = rendered(client.render, orbitOf(client), [list, null, true, anchor, 'SuperAgent', false, false])
  const mainDelete = deleteTrigger(main)
  const satelliteDelete = deleteTrigger(satellite)

  assert.equal(text(mainDelete), 'Supprimer')
  assert.equal(text(satelliteDelete), 'Supprimer')
  assert.equal(mainDelete.props.onBlur, undefined, 'le déclencheur de suppression ne doit plus pouvoir désarmer via blur')
  assert.equal(satelliteDelete.props.onBlur, undefined, 'l’anneau satellite non plus ne doit pas avoir d’armed blur')
  assert.ok(!hasClass(mainDelete, 'dt-danger'), 'fermé, le bouton de déclenchement n’est pas un second état dangereux')
  assert.deepEqual(shape(mainDelete), shape(satelliteDelete), 'le panneau principal et l’anneau satellite doivent utiliser le même DOM de bouton de déclenchement')
  assert.equal(all(main, (node) => node.type === 'div' && node.props?.className === 'dt-modal').length, 0, 'sans clic, la Modal ne doit pas être rendue')
  assert.equal(all(satellite, (node) => node.type === 'div' && node.props?.className === 'dt-modal').length, 0, 'sans clic, l’anneau satellite ne doit pas rendre la Modal')
  assert.ok(!/\barmed\b/.test(SOURCE), 'client.js ne doit plus conserver l’état armed')
  assert.ok(!SOURCE.includes('window.confirm'), 'window.confirm ne doit pas être réintroduit')
})

test('L84 ConfirmButton : le clic n’ouvre que la Modal officielle ; annuler et le backdrop n’appellent pas l’action, le DOM des couches principal/satellite est identique', () => {
  const list = [watcher('a/b', { id: 'a/b#s1' })]
  const calls = []
  const client = loadClient({ fetch: async (...args) => { calls.push(args); return response({ watchers: list }) } })
  const base = deskQueue(stateWith(list))
  const openHook = base.length
  const closed = rendered(client.render, deskOf(client), [...base, false, false])

  client.resetStateCalls()
  deleteTrigger(closed).props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === true), 'le premier clic ne devrait faire que setOpen(true)')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 0, 'l’ouverture de la boîte de confirmation ne doit émettre aucune requête d’écriture')

  const main = rendered(client.render, deskOf(client), [...base, true, false])
  const satellite = rendered(client.render, orbitOf(client), [list, null, true, anchor, 'SuperAgent', true, false])
  assert.deepEqual(shape(deleteTrigger(main)), shape(deleteTrigger(satellite)), 'après l’ouverture, les deux boutons de déclenchement ont toujours le même DOM')
  assert.deepEqual(shape(modal(main)), shape(modal(satellite)), 'les deux endroits doivent réutiliser le même DOM de Modal')
  const dialog = modal(main)
  assert.equal(dialog.props.role, 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.equal(text(one(dialog, (node) => node.props?.className === 'dt-modal-title' || node.props?.className === 'dt-title', 'titre manquant')), 'Confirmer la suppression')
  assert.ok(text(one(dialog, (node) => node.props?.className === 'dt-modal-description', 'description manquante')).includes('Supprimer'))
  assert.ok(one(dialog, (node) => node.props?.className === 'dt-modal-footer', 'footer officiel manquant'))

  client.resetStateCalls()
  button(dialog, 'Annuler').props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === false), 'annuler ne fait que fermer la Modal')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 0, 'annuler ne doit pas appeler l’action de suppression')

  client.resetStateCalls()
  one(main, (node) => node.props?.className === 'dt-modal-mask', 'backdrop manquant').props.onClick()
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === false), 'le backdrop ne fait que fermer la Modal')
  assert.equal(calls.filter(([, init]) => init?.method === 'POST').length, 0, 'le backdrop ne doit pas appeler l’action de suppression')
})

test('L84 ConfirmButton : la confirmation du panneau principal ne ferme qu’en cas de succès et n’émet qu’un seul delete ; en cas d’échec, elle reste ouverte', async () => {
  const list = [watcher('a/b', { id: 'a/b#s1' })]
  const requests = []
  const client = loadClient({
    fetch: async (url, init) => {
      requests.push({ url, init })
      return response({ watchers: [] })
    },
  })
  const base = deskQueue(stateWith(list))
  const openHook = base.length
  const busyHook = openHook + 1
  const opened = rendered(client.render, deskOf(client), [...base, true, false])

  client.resetStateCalls()
  const done = await button(modal(opened), 'Confirmer la suppression').props.onClick()
  assert.equal(done, true, 'l’action réussie devrait renvoyer true à ConfirmButton')
  const writes = requests.filter(({ init }) => init?.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].init.body), { action: 'delete', id: 'a/b#s1' })
  assert.ok(client.stateCalls().some((call) => call.index === busyHook && call.next === true), 'au début de la confirmation, busy=true est requis')
  assert.ok(client.stateCalls().some((call) => call.index === busyHook && call.next === false), 'à la fin de la confirmation, busy=false est requis')
  assert.ok(client.stateCalls().some((call) => call.index === openHook && call.next === false), 'fermer la Modal après succès')

  const failing = loadClient({
    fetch: async (url, init) => init?.method === 'POST'
      ? response({ error: 'Conflit' }, false, 409)
      : response({ watchers: list }),
  })
  const failedTree = rendered(failing.render, deskOf(failing), [...base, true, false])
  failing.resetStateCalls()
  const failed = await button(modal(failedTree), 'Confirmer la suppression').props.onClick()
  assert.equal(failed, false)
  assert.ok(!failing.stateCalls().some((call) => call.index === openHook && call.next === false), 'en cas d’échec, ne pas faire semblant de réussir et fermer')
})

test('L84 ConfirmButton : busy interdit la soumission répétée, le second clic consécutif est bloqué par le verrou ref synchrone', async () => {
  const list = [watcher('a/b', { id: 'a/b#s1' })]
  const writes = []
  let release
  const client = loadClient({
    fetch: (url, init) => {
      if (init?.method === 'POST') {
        writes.push({ url, init })
        return new Promise((resolve) => { release = () => resolve(response({ ok: true })) })
      }
      return Promise.resolve(response({ watchers: [] }))
    },
  })
  const base = deskQueue(stateWith(list))
  const opened = rendered(client.render, deskOf(client), [...base, true, false])
  const confirm = button(modal(opened), 'Confirmer la suppression')

  const first = confirm.props.onClick()
  const second = await confirm.props.onClick()
  assert.equal(second, false, 'le second clic doit retourner directement false')
  assert.equal(writes.length, 1, 'il ne peut y avoir qu’un seul delete POST à la fois')
  release()
  assert.equal(await first, true)

  const busyTree = rendered(client.render, deskOf(client), [...base, true, true])
  const disabled = button(modal(busyTree), 'Confirmer la suppression')
  assert.equal(disabled.props.disabled, true)
  assert.equal(disabled.props['aria-busy'], 'true')
  assert.ok(hasClass(disabled, 'dt-btn-busy'))
})

test('L84 ConfirmButton : la confirmation de l’anneau satellite passe par la même action Modal, le succès n’émet qu’un seul delete', async () => {
  const list = [watcher('a/b', { id: 'a/b#s1' })]
  const writes = []
  const client = loadClient({
    fetch: async (url, init) => {
      if (init?.method === 'POST') writes.push({ url, init })
      return response({ watchers: [] })
    },
  })
  const tree = rendered(client.render, orbitOf(client), [list, null, true, anchor, 'SuperAgent', true, false])
  const done = await button(modal(tree), 'Confirmer la suppression').props.onClick()
  assert.equal(done, true)
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].init.body), { action: 'delete', id: 'a/b#s1' })
  // Slots de position : 0 watchers / 1 orbitError / 2 open / 3 anchor / 4 brandName (ajouté en 0.10.x)
  // / 5 ConfirmButton.open / 6 ConfirmDialog.busy
  assert.ok(client.stateCalls().some((call) => call.index === 5 && call.next === false), 'après le succès de l’anneau satellite, la même Modal ConfirmButton se ferme aussi')
})

test('L84 Modal : Escape et restauration du focus utilisent le close ref officiel stable (régression au niveau source du harness actuel)', () => {
  const start = SOURCE.indexOf('function Modal(')
  const end = SOURCE.indexOf('function ConfirmButton(', start)
  assert.ok(start >= 0 && end > start)
  const modalSource = SOURCE.slice(start, end)
  assert.ok(modalSource.includes('const close = useRef(onClose)'), 'onClose doit être mis dans la ref')
  assert.ok(modalSource.includes('close.current = onClose'), 'la close ref doit être mise à jour à chaque rendu')
  assert.ok(modalSource.includes("event.key === 'Escape'") && modalSource.includes('close.current()'), 'Escape doit passer par le onClose le plus récent')
  assert.ok(modalSource.includes('restoreTo.current = document.activeElement'), 'l’élément de déclenchement doit être enregistré à l’ouverture')
  assert.ok(modalSource.includes('back.focus()'), 'le focus doit être restauré au nettoyage de fermeture')
  assert.ok(modalSource.includes('}, [open])'), 'l’effect ne peut dépendre que de open, il ne doit pas reconstruire le focus à cause du polling')
})

// Issue #151 : la confirmation de suppression doit nommer le dépôt, le type et la
// session — avec l'identifiant quand le nom ne suffit pas — pour que deux suivis du
// même dépôt venant de deux sessions se distinguent. Annuler n'écrit rien ; Confirmer
// ne retire que la cible affichée.
function modalDescription(node) {
  return one(node, (item) => item.props?.className === 'dt-modal-description', 'description manquante')
}

test('#151 : la confirmation nomme le dépôt, le type et la session (panneau principal)', () => {
  const list = [watcher('MYCF711/dsh-go', { id: 'MYCF711/dsh-go#s1', sessionId: 'session-685dfadb-f641', title: 'Faire le point' })]
  const client = loadClient()
  const base = deskQueue(stateWith(list))
  const opened = rendered(client.render, deskOf(client), [...base, true, false])
  const description = text(modalDescription(modal(opened)))
  assert.ok(description.includes('MYCF711/dsh-go'), 'le dépôt doit être nommé : ' + description)
  assert.ok(description.includes('tickets') || description.includes('Issue'), 'le type de suivi doit être nommé : ' + description)
  assert.ok(description.includes('Faire le point'), 'la session doit être nommée par son titre : ' + description)
  assert.ok(description.includes('685dfadb'), 'la référence de session (identifiant) doit être présente : ' + description)
})

test('#151 : suivis homonymes — chaque confirmation ne nomme et ne retire que sa cible', async () => {
  const list = [
    watcher('a/b', { id: 'a/b#s1', sessionId: 'session-aaaaaaaa1111', title: 'Recette' }),
    watcher('a/b', { id: 'a/b#s2', sessionId: 'session-bbbbbbbb2222', title: 'Recette' }),
  ]
  const requests = []
  const client = loadClient({
    fetch: async (url, init) => {
      requests.push({ url, init })
      return response({ watchers: [] })
    },
  })
  const base = deskQueue(stateWith(list))
  // Rangée 1 : open=true sur le premier ConfirmButton (slots : open puis busy).
  const first = rendered(client.render, deskOf(client), [...base, true, false, false, false])
  const firstDescription = text(modalDescription(modal(first)))
  assert.ok(firstDescription.includes('aaaaaaaa'), 'la première confirmation nomme sa session : ' + firstDescription)
  assert.ok(!firstDescription.includes('bbbbbbbb'), 'la première confirmation ne cite pas l\'autre suivi')
  // Annuler n'écrit rien.
  const beforeCancel = requests.length
  button(modal(first), 'Annuler').props.onClick()
  assert.equal(requests.length, beforeCancel, 'Annuler n\'écrit rien')
  // Confirmer retire uniquement la cible affichée.
  const done = await button(modal(first), 'Confirmer la suppression').props.onClick()
  assert.equal(done, true)
  const deletes = requests.filter(({ init }) => init?.method === 'POST').map(({ init }) => JSON.parse(init.body))
  assert.deepEqual(deletes, [{ action: 'delete', id: 'a/b#s1' }], 'seule la cible affichée disparaît')
  // Rangée 2 : open sur le second ConfirmButton (slots : open1, busy1, open2, busy2).
  const second = rendered(client.render, deskOf(client), [...base, false, false, true, false])
  const secondDescription = text(modalDescription(modal(second)))
  assert.ok(secondDescription.includes('bbbbbbbb'), 'la seconde confirmation nomme sa session : ' + secondDescription)
  assert.ok(!secondDescription.includes('aaaaaaaa'), 'la seconde confirmation ne cite pas l\'autre suivi')
})

for (const sessions of [['agent-groupe-a-support', 'agent-groupe-b-support'], ['support', 'session-support']]) {
  test('Les cibles de même titre restent distinctes dans les commandes et fenêtres · ' + sessions.join(' et '), () => {
    const list = sessions.map(sessionId => watcher('a/b', { id: 'a/b#' + sessionId, sessionId, title: 'Recette' }))
    const client = loadClient()
    const base = deskQueue(stateWith(list))
    for (const [i, id] of sessions.entries()) {
      const tree = rendered(client.render, deskOf(client), [...base, i === 0, false, i === 1, false])
      const description = text(modalDescription(modal(tree)))
      assert.ok(description.includes('github.com/a/b'), description)
      assert.ok(description.includes('\nCible · session'), description)
      assert.ok(description.includes('(#' + id + ')'), description)
      for (const label of ['Suspendre', 'Supprimer']) {
        const controls = all(tree, node => node.type === 'button' && text(node) === label)
        assert.equal(controls.length, 2)
        const props = controls[i].props
        assert.ok(props['aria-description'].endsWith(' · ' + id), props['aria-description'])
        assert.ok(props.title.endsWith(' · ' + id), props.title)
      }
    }
  })
}

test('Une abréviation ne remplace pas l’identifiant intégral d’une troisième session', () => {
  const sessions = ['support', 'session-support', 'session-session-support']
  const list = sessions.map(sessionId => watcher('a/b', { id: 'a/b#' + sessionId, sessionId, title: 'Recette' }))
  const client = loadClient()
  const tree = rendered(client.render, deskOf(client), deskQueue(stateWith(list)))
  const labels = all(tree, node => node.props?.className === 'dt-ticket-note')
    .map(text).filter(label => label.startsWith('Recette · ')).map(label => label.split(' · ')[1])
  assert.deepEqual(labels, sessions)
})

test('#151 : session sans titre — la confirmation s\'appuie sur l\'identifiant', () => {
  const list = [watcher('a/b', { id: 'a/b#s2', sessionId: 'session-bbbbbbbb2222', title: null })]
  const client = loadClient()
  const base = deskQueue(stateWith(list))
  const opened = rendered(client.render, deskOf(client), [...base, true, false])
  const description = text(modalDescription(modal(opened)))
  assert.ok(description.includes('bbbbbbbb'), 'sans titre, l\'identifiant de session doit servir de référence : ' + description)
})

test('#151 : le dialogue local relie sa description au lecteur d\'écran et autorise les retours à la ligne', () => {
  const list = [watcher('a/b', { id: 'a/b#s1', sessionId: 'session-685dfadb-f641', title: 'Faire le point' })]
  const client = loadClient()
  const base = deskQueue(stateWith(list))
  const opened = rendered(client.render, deskOf(client), [...base, true, false])
  const dialog = modal(opened)
  const description = modalDescription(dialog)
  assert.ok(description.props.id, 'la description porte un identifiant')
  assert.equal(dialog.props['aria-describedby'], description.props.id, 'la description est associée au dialogue pour le lecteur d\'écran')
  // Les retours à la ligne du message doivent être rendus (pas avalés par le HTML).
  assert.ok(SOURCE.includes('.dt-modal-description') && /\.dt-modal-description\s*\{[^}]*white-space:\s*pre-line/.test(SOURCE),
    '.dt-modal-description doit autoriser les retours à la ligne (white-space: pre-line)')
  // Le chemin DSH de l'anneau doit aussi nommer sa cible (le banc n'a pas hostOrbit :
  // vérification au niveau source, même style que le test Modal ci-dessus).
  const orbitStart = SOURCE.indexOf('const confirmation = hostOrbit && anchor')
  assert.ok(orbitStart > 0, 'confirmation DSH de l\'anneau introuvable')
  const orbitBlock = SOURCE.slice(orbitStart, orbitStart + 900)
  assert.ok(orbitBlock.includes('message: deleteConfirmMessage(anchor)'), 'la confirmation DSH de l\'anneau doit nommer la cible')
})

test('L84 DecisionLine : ul.dt-list > li.dt-row.dt-ticket, champs complets, ordre inverse entre les gardes, Section de jour indépendante', () => {
  const today = new Date()
  today.setHours(12, 0, 0, 0)
  const newer = new Date(today.getTime() - 3600000).toISOString()
  const older = new Date(today.getTime() - 7200000).toISOString()
  const yesterday = new Date(today.getTime() - 86400000).toISOString()
  const list = [
    watcher('a/b', {
      id: 'a/b#s1',
      history: [
        { at: older, numbers: [12], ok: true, reason: null },
        { at: yesterday, numbers: [9], ok: false, reason: 'cap-session' },
      ],
    }),
    watcher('c/d', {
      id: 'c/d#s2',
      history: [{ at: newer, numbers: ['IKSQJH'], ok: false, reason: 'observe' }],
    }),
  ]
  const client = loadClient()
  const tree = rendered(client.render, deskOf(client), deskQueue(stateWith(list), null, {}, 'judge'))
  const isDecision = (node) => node.type === 'li' && hasClass(node, 'dt-row') && hasClass(node, 'dt-ticket')
  const rows = all(tree, isDecision)
  assert.equal(rows.length, 3)
  assert.ok(text(rows[0]).includes('#IKSQJH'), 'l’enregistrement le plus récent entre les gardes doit être premier')
  assert.ok(text(rows[1]).includes('#12'))
  assert.ok(text(rows[2]).includes('#9'), 'l’enregistrement le plus ancien entre les gardes doit être dernier')

  for (const row of rows) {
    assert.ok(hasClass(row, 'dt-link'))
    assert.ok(!hasClass(row, 'dt-event'), 'DecisionLine ne fait plus passer pour un événement de timeline')
    assert.ok(one(row, (node) => node.props?.className === 'dt-ticket-stage', 'StageMark de résultat manquant'))
    assert.ok(one(row, (node) => node.props?.className === 'dt-ticket-body', 'ticket body manquant'))
    assert.ok(one(row, (node) => node.props?.className === 'dt-row-title', 'titre du dépôt manquant'))
    assert.ok(one(row, (node) => hasClass(node, 'dt-row-quote'), 'ligne de numéro manquante'))
    assert.ok(one(row, (node) => hasClass(node, 'dt-row-meta'), 'ligne raison/heure manquante'))
    const [time] = all(row, node => node.type === 'time')
    assert.equal(all(row, (node) => node.type === 'time').length, 1, 'chaque ligne doit avoir son time')
    const date = new Date(time.props.dateTime)
    const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
    assert.equal(text(time), clock, 'l’heure locale distingue deux décisions autour de minuit')
  }
  assert.equal(text(rows[0]).split('Observation seule').length, 2, 'une seule mention par ligne')
  assert.ok(text(rows[0]).includes('c/d') && text(rows[0]).includes('Observation seule'), 'la ligne Gitee n’a ni dépôt ni résultat')
  assert.ok(text(rows[1]).includes('a/b') && text(rows[1]).includes('Réveil effectué') && text(rows[1]).split('Réveil effectué').length === 2)
  assert.match(text(rows[2]), /Ignoré/)
  assert.equal(text(rows[2]).split('Limite de la session atteinte').length, 2)
  assert.doesNotMatch(text(rows[2]), /cap-session/)

  const decisionLists = all(tree, (node) => node.type === 'ul' && node.props?.className === 'dt-list' && all(node, isDecision).length > 0)
  assert.equal(decisionLists.length, 2, 'aujourd’hui et hier doivent chacun avoir leur ul.dt-list')
  assert.deepEqual(decisionLists.map((listNode) => listNode.children.filter((child) => child.type === 'li').length), [2, 1])
  for (const listNode of decisionLists) {
    for (const child of listNode.children.filter((node) => node.type !== '#text')) {
      assert.ok(isDecision(child), 'les enfants directs de ul.dt-list ne peuvent être que les li DecisionLine correspondants')
    }
  }

  const dayTitles = all(tree, (node) => node.props?.className === 'dt-timeline-day')
  assert.equal(dayTitles.length, 2)
  assert.ok(dayTitles.every((node) => node.type !== 'li'), 'les titres de jour ne doivent pas être mélangés aux événements dans des li de même type')
  assert.deepEqual(dayTitles.map(text), ['Aujourd’hui', 'Hier'])
  const daySections = all(tree, (node) => {
    if (node.type !== 'section') return false
    const titleNode = node.children.find((child) => child.props?.className === 'dt-section-title')
    return titleNode && all(titleNode, (child) => child.props?.className === 'dt-timeline-day').length === 1
  })
  assert.equal(daySections.length, 2, 'chaque jour doit avoir sa Section indépendante')
  for (const section of daySections) {
    assert.ok(section.children.some((child) => child.type === 'ul' && child.props?.className === 'dt-list'), 'la Section de jour doit contenir directement son propre ul')
  }
  for (const timeline of all(tree, (node) => node.type === 'ol' && node.props?.className === 'dt-timeline')) {
    assert.equal(all(timeline, isDecision).length, 0, 'DecisionLine ne doit pas se mélanger dans ol.dt-timeline')
  }
})

test('L84 régression : les événements d’exécution restent dans ol.dt-timeline, un événement par li, sans titre de jour mélangé', () => {
  const at = new Date().toISOString()
  const list = [watcher('a/b', {
    history: [{ at, numbers: [42], ok: true, reason: null }],
    events: [
      { at, kind: 'poll', text: 'Première vérification' },
      { at, kind: 'wake', text: 'Deuxième réveil' },
    ],
  })]
  const client = loadClient()
  const tree = rendered(client.render, deskOf(client), deskQueue(stateWith(list), null, {}, 'judge'))
  const timeline = one(tree, (node) => node.type === 'ol' && node.props?.className === 'dt-timeline', 'les événements d’exécution doivent conserver leur unique ol.dt-timeline')
  const items = timeline.children.filter((node) => node.type === 'li')
  assert.equal(items.length, 2)
  assert.ok(items.every((node) => node.props?.className === 'dt-event'))
  assert.ok(text(items[0]).includes('Deuxième réveil'), 'les événements d’exécution restent en ordre inverse')
  assert.ok(text(items[1]).includes('Première vérification'))
  assert.equal(all(timeline, (node) => node.props?.className === 'dt-timeline-day').length, 0)
})

test('L84 régression : TraceTimeline reste un ol.dt-timeline avec un titre puis un li par événement', () => {
  const payload = {
    ok: true,
    traces: [{
      number: '42', repo: 'a/b', verdict: 'Filtré',
      seen: '2026-11-05T10:00:00Z', reported: null,
      filtered: [{ at: '2026-11-05T10:01:00Z', reason: 'Robot' }],
      absorbed: [{ at: '2026-11-05T10:02:00Z' }],
      wakes: [{ at: '2026-11-05T10:03:00Z', ok: true }],
    }],
  }
  const client = loadClient()
  const queue = deskQueue(stateWith([watcher('a/b')]), null, {}, 'judge', '42')
  queue[queue.length - 4] = payload // #29 : gitlabToken ajouté en fin de file — traceResult décale de 1
  const tree = rendered(client.render, deskOf(client), queue)
  const timeline = one(tree, (node) => node.type === 'ol' && node.props?.className === 'dt-timeline' && text(node).includes('#42 @ a/b'), 'TraceTimeline manquante')
  const items = timeline.children.filter((node) => node.type === 'li')
  assert.equal(items.length, 5, '1 titre + 4 événements, chacun dans son li indépendant')
  assert.ok(items.every((node) => node.props?.className === 'dt-event'))
  for (const expected of ['#42 @ a/b : Filtré', 'Écarté par le filtre : Robot', 'Aucun réveil : délai minimal entre deux réveils non écoulé', 'Réveil réussi']) {
    assert.equal(items.filter((item) => text(item).includes(expected)).length, 1, 'chaque élément Trace doit être un li par événement : ' + expected)
  }
  assert.equal(all(timeline, (node) => hasClass(node, 'dt-ticket')).length, 0, 'Trace ne doit pas être pollué par la refactorisation DecisionLine')
})

test('La chronologie distingue une observation silencieuse d’un échec réel', () => {
  const client = loadClient()
  const queue = deskQueue(stateWith([watcher('a/b')]), null, {}, 'judge', '42')
  queue[queue.length - 4] = { ok: true, number: '42', traces: [{
    number: '42', repo: 'a/b', verdict: 'Observé',
    wakes: [{ at: '2026-11-05T10:03:00Z', ok: false, reason: 'observe' },
      { at: '2026-11-05T10:04:00Z', ok: false, reason: 'indisponible' }],
  }] }
  const tree = rendered(client.render, deskOf(client), queue)
  const timeline = one(tree, node => node.type === 'ol' && node.props?.className === 'dt-timeline' && text(node).includes('#42 @ a/b'), 'Historique absent')
  assert.match(text(timeline), /Observation seule \(sans réveil\)/)
  assert.match(text(timeline), /Échec du réveil.?: indisponible/)
  assert.doesNotMatch(text(timeline), /: observe/)
})

test('Le parcours et les événements affichent le même jour local et conservent la référence du commentaire', () => {
  const client = loadClient()
  const at = new Date(2026, 11, 19, 0, 0, 1).toISOString()
  const followed = watcher('a/b', { events: [{ kind: 'wake', at, text: 'Réveil #42' }] })
  const queue = deskQueue(stateWith([followed]), null, {}, 'judge', '42')
  queue[queue.length - 4] = { ok: true, number: '42', traces: [{
    number: '42', repo: 'a/b', verdict: 'Élément signalé', seen: 175,
    wakes: [{ at, ok: true }],
  }] }
  const tree = rendered(client.render, deskOf(client), queue)
  const times = all(tree, node => node.type === 'time' && node.props.dateTime === at)
  assert.equal(times.length, 2)
  for (const time of times) {
    assert.equal(time.props.title, text(time))
    assert.match(text(time), /19 déc.*2026.*00:00:01/)
  }
  assert.match(text(tree), /175/)
  assert.doesNotMatch(text(tree), /1970/)
})

test('Les demandes GitLab ont un point d’exclamation et un parcours ambigu garde un numéro neutre', () => {
  const client = loadClient()
  const at = '2026-12-19T10:00:00Z'
  const follow = (provider, kind, id) => watcher('demo/app', {
    provider, kind, id, history: [{ at, numbers: [99], ok: true }],
  })
  const mr = follow('gitlab', 'pr', 'gitlab-pr')
  const ticket = follow('gitlab', 'issue', 'gitlab-ticket')
  const pr = follow('github', 'pr', 'github-pr')
  for (const [watchers, prefix] of [[[mr], '!'], [[ticket], '#'], [[pr], '#'], [[mr, ticket], 'nº '], [[pr, mr], 'nº ']]) {
    const queue = deskQueue(stateWith(watchers), null, {}, 'judge', '!99')
    queue[queue.length - 4] = { ok: true, number: '99', traces: [{
      number: '99', repo: 'demo/app', verdict: 'Élément signalé', wakes: [{ at, ok: true }],
    }] }
    const tree = rendered(client.render, deskOf(client), queue)
    const numbers = all(tree, node => node.props?.className === 'dt-event-nums').map(node => text(node))
    assert.deepEqual(numbers, watchers.map(w => w === mr ? '!99' : '#99'))
    assert.ok(text(tree).includes(prefix + '99 @ demo/app'), 'Préfixe de parcours attendu « ' + prefix + ' »')
  }
})

test('La trace de la décision distingue le report, le filtrage et la remise impossible', () => {
  const client = loadClient()
  const at = new Date().toISOString()
  const queue = deskQueue(stateWith([watcher('a/b')]), null, {}, 'judge', '42')
  queue[queue.length - 4] = { ok: true, number: '42', traces: [{
    number: '42', repo: 'a/b', verdict: 'Élément signalé',
    wakes: ['agent busy (running)', 'cap-session', 'indisponible'].map(reason => ({ at, ok: false, reason })),
  }] }
  const tree = rendered(client.render, deskOf(client), queue)
  const timeline = one(tree, node => node.type === 'ol' && node.props.className === 'dt-timeline' && text(node).includes('#42 @ a/b'), 'Historique absent')
  assert.match(text(timeline), /En attente.?: Session occupée/)
  assert.match(text(timeline), /Ignoré.?: Limite de la session atteinte/)
  assert.equal(text(timeline).split('Échec du réveil').length, 2)
  assert.doesNotMatch(text(timeline), /agent busy|cap-session/)
})
