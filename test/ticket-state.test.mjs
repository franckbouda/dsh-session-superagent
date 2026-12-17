import assert from 'node:assert/strict'
import test from 'node:test'

import { create, assign, wait, end, resume, history, setTitle } from '../lib/rooms/ticket-state.js'

const T0 = '2026-11-21T12:00:00.000Z'
const T1 = '2026-11-21T12:01:00.000Z'
const T2 = '2026-11-21T12:02:00.000Z'
const T3 = '2026-11-21T12:03:00.000Z'
const T4 = '2026-11-21T12:04:00.000Z'
const THREAD = 'github:o/r#1'
const ASSIGNMENT = {
  sessionId: 'worker-session',
  workdir: 'D:/worktrees/issue-1',
  assignmentId: 'assign:ticket:github:o/r#1:1',
}

function openTicket(fields = {}) {
  return create({ threadKey: THREAD, at: T0, ...fields })
}

function assignedTicket(fields = {}) {
  return assign(openTicket(), { ...ASSIGNMENT, at: T1, ...fields })
}

test('Ticket : create génère un DTO partagé, id dérivé par défaut, entrée non modifiée et sortie gelée en profondeur', () => {
  const input = { threadKey: THREAD, at: T0 }
  const ticket = create(input)
  assert.deepEqual(ticket, {
    id: `ticket:${THREAD}`,
    threadKey: THREAD,
    status: 'open',
    ownerSessionId: null,
    workdir: null,
    assignmentId: null,
    resumeCount: 0,
    createdAt: T0,
    updatedAt: T0,
    endedAt: null,
    endReason: null,
    // Issue 147 : le titre de la forge rejoint le DTO — null pour les données antérieures.
    title: null,
    history: [{ at: T0, type: 'created', detail: '' }],
  })
  assert.deepEqual(input, { threadKey: THREAD, at: T0 })
  assert.equal(Object.isFrozen(ticket), true)
  assert.equal(Object.isFrozen(ticket.history), true)
  assert.equal(Object.isFrozen(ticket.history[0]), true)
  assert.throws(() => { ticket.status = 'ended' }, TypeError)
  assert.throws(() => ticket.history.push({}), TypeError)
  assert.equal(create({ id: 'custom', threadKey: THREAD, at: T0 }).id, 'custom')
})

test('Ticket : open→assigned écrit l’affectation d’exécution ; l’ancien instantané et l’historique ne sont pas modifiés sur place', () => {
  const open = openTicket()
  const before = structuredClone(open)
  const assigned = assign(open, { ...ASSIGNMENT, at: T1, detail: 'claimed' })
  assert.notEqual(assigned, open)
  assert.deepEqual(open, before)
  assert.equal(assigned.status, 'assigned')
  assert.equal(assigned.ownerSessionId, ASSIGNMENT.sessionId)
  assert.equal(assigned.workdir, ASSIGNMENT.workdir)
  assert.equal(assigned.assignmentId, ASSIGNMENT.assignmentId)
  assert.equal(assigned.updatedAt, T1)
  assert.equal(assigned.createdAt, T0)
  assert.deepEqual(assigned.history.at(-1), { at: T1, type: 'assigned', detail: 'claimed' })
  assert.notEqual(assigned.history[0], open.history[0])
})

test('Ticket : assigned→waiting→ended conserve l’affectation d’exécution et journalise la raison de fin', () => {
  const assigned = assignedTicket()
  const waiting = wait(assigned, { at: T2, detail: 'waiting for input' })
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.ownerSessionId, ASSIGNMENT.sessionId)
  assert.equal(waiting.assignmentId, ASSIGNMENT.assignmentId)
  const ended = end(waiting, { at: T3, reason: 'done' })
  assert.equal(ended.status, 'ended')
  assert.equal(ended.endedAt, T3)
  assert.equal(ended.updatedAt, T3)
  assert.equal(ended.endReason, 'done')
  assert.equal(ended.ownerSessionId, ASSIGNMENT.sessionId)
  assert.deepEqual(ended.history.map((event) => event.type), ['created', 'assigned', 'waiting', 'ended'])
  assert.equal(assigned.status, 'assigned')
  assert.equal(waiting.status, 'waiting')
})

test('Ticket : open peut passer directement à end ; waiting peut être réaffecté', () => {
  const cancelled = end(openTicket(), { at: T1, reason: 'cancelled' })
  assert.equal(cancelled.status, 'ended')
  assert.equal(cancelled.endReason, 'cancelled')

  const waiting = wait(assignedTicket(), { at: T2 })
  const reassigned = assign(waiting, {
    sessionId: 'worker-session-2', workdir: null, assignmentId: 'assign:second', at: T3,
  })
  assert.equal(reassigned.status, 'assigned')
  assert.equal(reassigned.ownerSessionId, 'worker-session-2')
  assert.equal(reassigned.assignmentId, 'assign:second')
  assert.equal(reassigned.workdir, null)
  assert.deepEqual(reassigned.history.map((event) => event.type), ['created', 'assigned', 'waiting', 'assigned'])
})

test('Ticket : seul un resume humain explicite peut rouvrir ended, en vidant l’affectation et en conservant tout l’historique', () => {
  const ended = end(wait(assignedTicket(), { at: T2 }), { at: T3, reason: 'done' })
  assert.throws(() => resume(ended, { at: T4 }), /actor soit explicitement défini sur human/)
  assert.throws(() => resume(ended, { actor: 'system', at: T4 }), /actor soit explicitement défini sur human/)

  const resumed = resume(ended, { actor: 'human', at: T4, detail: 'continue manually' })
  assert.equal(resumed.status, 'open')
  assert.equal(resumed.ownerSessionId, null)
  assert.equal(resumed.workdir, null)
  assert.equal(resumed.assignmentId, null)
  assert.equal(resumed.endedAt, null)
  assert.equal(resumed.endReason, null)
  assert.equal(resumed.resumeCount, 1)
  assert.equal(resumed.createdAt, T0)
  assert.deepEqual(resumed.history.slice(0, -1), ended.history)
  assert.deepEqual(resumed.history.at(-1), { at: T4, type: 'resumed', detail: 'continue manually' })
  assert.equal(ended.status, 'ended')
  assert.equal(ended.history.length, 4)
  assert.throws(() => resume(resumed, { actor: 'human' }), /La reprise exige le statut ended\. Le ticket a le statut open/)
})

test('Ticket : les transitions invalides sont refusées ; un état terminal ne peut pas être rouvert en douce par assign/wait', () => {
  const open = openTicket()
  assert.throws(() => wait(open, { at: T1 }), /La mise en attente exige le statut assigned\. Le ticket a le statut open/)
  const ended = end(assignedTicket(), { at: T2 })
  assert.throws(() => assign(ended, { ...ASSIGNMENT, at: T3 }), /Une reprise manuelle est nécessaire/)
  assert.throws(() => wait(ended, { at: T3 }), /La mise en attente exige le statut assigned\. Le ticket a le statut ended/)
})

test('Ticket : la rejouaison d’un eventId n’ajoute pas deux fois l’historique ; un ancien événement tardif n’écrase pas le nouvel état', () => {
  const open = openTicket({ eventId: 'create-1' })
  const assigned = assign(open, { ...ASSIGNMENT, at: T1, eventId: 'assign-1' })
  const waiting = wait(assigned, { at: T2, eventId: 'wait-1' })
  const replayedAssign = assign(waiting, { ...ASSIGNMENT, at: T3, eventId: 'assign-1' })
  assert.equal(replayedAssign, waiting)
  assert.equal(replayedAssign.history.length, 3)
  assert.equal(wait(waiting, { at: T3, eventId: 'wait-1' }), waiting)
  assert.deepEqual(history(waiting).map((event) => event.eventId), ['create-1', 'assign-1', 'wait-1'])
  assert.throws(() => end(waiting, { at: T3, eventId: 'wait-1' }), /eventId « wait-1 » a déjà servi pour un événement de type waiting/)
})

test('Ticket : les commandes à contenu identique sans eventId et le end répété sont aussi idempotents', () => {
  const assigned = assignedTicket()
  assert.equal(assign(assigned, { ...ASSIGNMENT, at: T2 }), assigned)
  const waiting = wait(assigned, { at: T2 })
  assert.equal(wait(waiting, { at: T3 }), waiting)
  const ended = end(waiting, { at: T3, reason: 'done' })
  assert.equal(end(ended, { at: T4, reason: 'different late attempt' }), ended)
  assert.equal(ended.history.length, 4)
  assert.equal(ended.updatedAt, T3)
})

test('Ticket : history renvoie une copie gelée en profondeur ; l’appelant ne peut pas réécrire l’historique d’état', () => {
  const ticket = assignedTicket()
  const view = history(ticket)
  assert.deepEqual(view, ticket.history)
  assert.notEqual(view, ticket.history)
  assert.notEqual(view[0], ticket.history[0])
  assert.equal(Object.isFrozen(view), true)
  assert.equal(Object.isFrozen(view[0]), true)
  assert.throws(() => { view[0].type = 'ended' }, TypeError)
  assert.equal(ticket.history[0].type, 'created')
})

test('Ticket : l’instantané JSON de redémarrage préserve l’idempotence des eventIds ; les transitions suivantes ne modifient pas l’ancien instantané', () => {
  const assigned = assignedTicket({ eventId: 'assign-restart-1' })
  const restored = JSON.parse(JSON.stringify(assigned))
  const duplicate = assign(restored, { ...ASSIGNMENT, at: T2, eventId: 'assign-restart-1' })
  assert.deepEqual(duplicate, restored)
  assert.equal(Object.isFrozen(duplicate.history[0]), true)
  assert.equal(duplicate.history.length, 2)

  const waiting = wait(restored, { at: T2, eventId: 'wait-restart-1' })
  assert.equal(waiting.status, 'waiting')
  assert.equal(restored.status, 'assigned')
  assert.equal(restored.history.length, 2)
  assert.deepEqual(history(waiting).map((event) => event.eventId), [undefined, 'assign-restart-1', 'wait-restart-1'])
})

test('Ticket : l’heure par défaut n’est prise qu’une fois ; état de fin, heure de mise à jour et événements d’historique concordent', () => {
  const ended = end(openTicket(), { reason: 'done' })
  assert.equal(ended.endedAt, ended.updatedAt)
  assert.equal(ended.history.at(-1).at, ended.updatedAt)
  assert.equal(Number.isNaN(Date.parse(ended.updatedAt)), false)
})

test('Ticket : les identifiants requis et les paramètres de reprise sont validés explicitement', () => {
  assert.throws(() => create(), /threadKey/)
  assert.throws(() => create({ threadKey: THREAD, id: '' }), /id/)
  assert.throws(() => assign(openTicket(), { sessionId: 's' }), /assignmentId/)
  assert.throws(() => assign(openTicket(), { assignmentId: 'a' }), /sessionId/)
  assert.throws(() => history(null), /ticket/)
})

// ── waiting doit distinguer « exécuteur inactif » et « attente d’une entrée humaine » ──────────
// À l’origine, waiting avait une sémantique composite : executor-host.js:70 mappe l’idle de l’hôte
// en waiting (exécuteur inactif, en attente de travail), tandis que ticket-state.wait vient de
// assigned (attente d’une personne / d’une condition externe).
// L’amont ne pouvait pas distinguer — l’un ne doit pas alerter, l’autre doit alerter en timeout.
// Inspiré de requires_action d’OpenAI Assistants (état indépendant + required_action structuré).
test('waiting avec waitReason : les valeurs valides sont conservées, les invalides convergent vers needs-input', () => {
  const base = create({ ticketId: 't1', threadKey: 'tk', source: { eventId: 'e1' } })
  const a = assign(base, { eventId: 'e2', sessionId: 's1', assignmentId: 'a1' })

  for (const r of ['needs-human', 'executor-idle', 'needs-approval']) {
    const w = wait(a, { eventId: 'e-' + r, waitReason: r })
    assert.equal((w.state || w).waitReason, r, 'Un waitReason valide doit être conservé tel quel : ' + r)
    assert.equal((w.state || w).status, 'waiting', 'La valeur de statut elle-même ne change pas')
  }

  // Une valeur invalide ne doit pas lever (elle interromprait la boucle de polling) ; elle doit converger vers une valeur par défaut explicite
  const odd = wait(a, { eventId: 'e-odd', waitReason: 'whatever' })
  assert.equal((odd.state || odd).waitReason, 'needs-input')
})

test('waiting et executor-idle sont distinguables en aval (c’est tout l’intérêt de waitReason)', () => {
  const base = create({ ticketId: 't1', threadKey: 'tk', source: { eventId: 'e1' } })
  const a = assign(base, { eventId: 'e2', sessionId: 's1', assignmentId: 'a1' })
  const human = wait(a, { eventId: 'e3', waitReason: 'needs-human' })
  const idle = wait(a, { eventId: 'e4', waitReason: 'executor-idle' })
  const h = (human.state || human).waitReason
  const i = (idle.state || idle).waitReason
  assert.notEqual(h, i, 'Les deux attentes doivent être séparables, sinon la stratégie d’alerte n’a pas de prise')
  assert.equal(h, 'needs-human')
  assert.equal(i, 'executor-idle')
})

// ── A5 : ended ne peut être repris que par un humain, aucune voie système ne doit rebrousser chemin (doc A5) ──
// Pourquoi verrouiller en sens inverse : si le système « rouvre » lui-même un Ticket, il contourne le
// jugement humain pour le ré-affecter, alors qu’il avait déjà été jugé terminé — cela consommerait
// des ressources d’exécution en silence, sans que le panneau montre qui a déclenché.
// Une telle contrainte ne suffit pas en commentaire ; une assertion doit la fixer, sinon un prochain
// refactor la relâcherait trop facilement par inattention.
test('resume : tout actor système est refusé ; seul human peut rouvrir un Ticket ended', async () => {
  const { create, end, resume } = await import('../lib/rooms/ticket-state.js')
  const base = create({ id: 't1', source: 'github', threadKey: 'o/r#1', title: 'x' })
  const ended = end(base, { actor: 'system', at: '2026-12-04T00:00:00Z', reason: 'done' })
  assert.equal(ended.status, 'ended', 'Prérequis : le Ticket est terminé')
  // Cas négatif : tout actor non humain doit être refusé
  for (const actor of ['system', 'agent', 'executor', 'worker', 'automation', '']) {
    assert.throws(
      () => resume(ended, { actor, at: '2026-12-04T01:00:00Z' }),
      /actor soit explicitement défini sur human/,
      'L’actor non humain « ' + actor + ' » doit être refusé, sinon le système peut rouvrir un Ticket tout seul',
    )
  }
  // Cas négatif : un actor manquant doit aussi être refusé (pas de passage par défaut)
  assert.throws(() => resume(ended, { at: '2026-12-04T01:00:00Z' }), /actor soit explicitement défini sur human/,
    'Un actor manquant doit être refusé, on ne peut pas le prendre pour human par défaut')
  // Cas positif : human peut
  const back = resume(ended, { actor: 'human', at: '2026-12-04T01:00:00Z' })
  assert.equal(back.status, 'open', 'human peut rouvrir')
  assert.equal(back.resumeCount, 1, 'Le nombre de réouvertures doit être journalisé')
})

test('resume : un état non ended ne peut pas être repris (pas de saut par-dessus un état terminal)', async () => {
  const { create, end, resume } = await import('../lib/rooms/ticket-state.js')
  const base = create({ id: 't2', source: 'github', threadKey: 'o/r#2', title: 'y' })
  assert.throws(() => resume(base, { actor: 'human', at: '2026-12-04T01:00:00Z' }),
    /La reprise exige le statut ended\. Le ticket a le statut open/, 'Seul ended peut être repris')
  const ended = end(base, { actor: 'human', at: '2026-12-04T00:00:00Z', reason: 'done' })
  const back = resume(ended, { actor: 'human', at: '2026-12-04T01:00:00Z' })
  // Après la réouverture, un resume devrait encore exiger ended — pas deux réouvertures d’affilée
  assert.throws(() => resume(back, { actor: 'human', at: '2026-12-04T02:00:00Z' }),
    /La reprise exige le statut ended\. Le ticket a le statut open/, 'Un Ticket déjà rouvert ne peut pas être repris une seconde fois')
})

// Issue 147 : le titre de la forge voyage avec le ticket — transmis à la création,
// conservé par les transitions, rafraîchi sans événement d'histoire.
test('Issue 147 : create conserve le titre ; setTitle met à jour de façon idempotente', () => {
  const titled = create({ threadKey: THREAD, at: T0, title: 'Corriger le panneau' })
  assert.equal(titled.title, 'Corriger le panneau')
  // Les anciennes données sans titre restent valides (null, pas undefined).
  assert.equal(openTicket().title, null)
  // setTitle : même titre → même objet (aucune écriture inutile).
  assert.equal(setTitle(titled, { title: 'Corriger le panneau' }), titled)
  // Titre changé → nouveau ticket gelé ; historique et horodatages intacts.
  const changed = setTitle(titled, { title: 'Nouveau titre', at: T1 })
  assert.notEqual(changed, titled)
  assert.equal(changed.title, 'Nouveau titre')
  assert.equal(titled.title, 'Corriger le panneau', 'l’ancien ticket ne doit pas être muté')
  assert.deepEqual(changed.history, titled.history, 'un rafraîchissement de titre n’est pas un événement de cycle de vie')
  assert.equal(changed.updatedAt, titled.updatedAt)
  assert.equal(Object.isFrozen(changed), true)
  // Un titre non-texte est refusé (même contrat que les autres champs texte).
  assert.throws(() => create({ threadKey: THREAD, at: T0, title: 42 }), TypeError)
  // Les transitions conservent le titre.
  const assigned = assign(changed, { ...ASSIGNMENT, at: T2 })
  assert.equal(assigned.title, 'Nouveau titre')
})