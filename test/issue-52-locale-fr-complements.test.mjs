// Issue #52 — compléments de la locale française : dates localisées et pluriels.
//
// Audit de main 33436f9 (release 0.0.29) : le socle #52 est en place (selectPanelLocale /
// applyServerPanelLocale, modularCopy pour fr/fr-*, serverCopy, normalizeLanguage) et les
// critères « fr, fr-FR, fr_CA », « clavier » et « messages d'erreur » sont couverts. Deux
// écarts réels restaient :
//
//   1. Dates — les dates des tickets de la vue modulaire (createdAt / updatedAt /
//      endedAt) s'affichaient encore en ISO brut via modularValue : « Créé le
//      2026-12-10T14:30:00.000Z ». ageText et dayLabel suivaient déjà la locale du
//      panneau, mais aucune date absolue ne passait par Intl.DateTimeFormat.
//   2. Pluriels — deux comptes restaient au pluriel à 1, contre la règle française
//      (singulier pour 0 et 1) : « 1 réveils ont été suivis d'une action (ack) »
//      (qualité des réveils, onglet Décisions) et « Éléments sans destination : 1.
//      Ils ont reçu… » (événements non routés). Les autres compteurs (suivis,
//      incidents, plafond horaire, jours, groupes) étaient déjà conditionnels — ce
//      test les re-vérifie comme contre-exemple de non-régression.
//
// Les contre-exemples (zh via body.locale, de via navigator) pincent le repli documenté :
// une locale non française ne reçoit aucun texte français et les dates zh restent brutes.
//
// TZ est figé AVANT tout usage de Date (précédent : test/watch-active-hours-dst.test.mjs) :
// la sortie d'Intl.DateTimeFormat est déterministe et l'écart fr-CA (« 14 h 30 » contre
// « 14:30 ») devient observable — preuve que la locale résolue (fr, fr-FR, fr_CA) atteint
// bien Intl.DateTimeFormat.

process.env.TZ = 'UTC'

const { default: assert } = await import('node:assert/strict')
const { default: test } = await import('node:test')
const { deskQueue, loadClient, walk, watcher } = await import('./fixtures/panel-harness.mjs')

const AT = '2026-12-10T14:30:00.000Z'
const FILTER_SLOT = () => deskQueue().length // premier hook de ModularView : ticketFilter

const flatText = (nodes) => nodes.filter((node) => node.type === '#text').map((node) => node.text).join(' | ')

function ticketRow(id, status, extra = {}) {
  return {
    id,
    threadKey: 'thread:' + id,
    status,
    ownerSessionId: status === 'assigned' ? 'session-a' : null,
    workdir: status === 'assigned' ? '/work/demo' : null,
    assignmentId: status === 'assigned' ? 'assignment-1' : null,
    resumeCount: 0,
    createdAt: AT,
    updatedAt: AT,
    endedAt: null,
    endReason: null,
    history: [],
    historyCount: 0,
    ...extra,
  }
}

function modularProjection(locale, records = []) {
  const counts = { open: 0, assigned: 0, waiting: 0, ended: 0 }
  for (const row of records) if (counts[row.status] !== undefined) counts[row.status] += 1
  return {
    ...(locale === undefined ? {} : { locale }),
    staleTickets: [],
    records: { records, total: records.length, counts, outbox: { records: [], total: 0, counts: { pending: 0, sending: 0, sent: 0, failed: 0, gone: 0 } } },
    execution: { current: null, assignment: null, total: records.length, activeCount: 0, counts, running: 0, queued: 0, maxWorkers: 2, paused: false },
    deployment: { status: 'ready', stateDir: '/state', problem: null, health: [], counts: { total: 0, ready: 0, error: 0, starting: 0, paused: 0, unknown: 0 } },
    draft: null,
    actions: true,
  }
}

function renderTab(client, body, tab) {
  const registration = client.registrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent')
  const queue = deskQueue({ loading: false, error: null, body }, null, {}, tab)
  const nodes = walk(client.render(registration, queue, { sessionId: 'session-a' }))
  return { registration, queue, nodes }
}

/** Ouvre le détail du premier ticket (clic sur la ligne) et rend la vue détail. */
function renderTicketDetail(client, body) {
  const first = renderTab(client, body, 'modular')
  const open = first.nodes.find((node) => node.type === 'button' && String(node.props?.className || '').split(' ').includes('dt-open'))
  assert.ok(open, 'le bouton d\u2019ouverture du ticket doit exister')
  open.props.onClick()
  const selection = client.stateCalls().find((call) => call.index === FILTER_SLOT() + 1)
  assert.ok(selection, 'la sélection du ticket doit être enregistrée')
  const second = renderTab(client, body, 'modular')
  second.queue[FILTER_SLOT() + 1] = selection.next
  return walk(client.render(second.registration, second.queue, { sessionId: 'session-a' }))
}

test('#52 dates : les dates des tickets suivent la locale résolue du panneau (fr, fr-FR, fr_CA) — plus d\u2019ISO brut', () => {
  // fr et fr-FR partagent « 14:30 » ; fr_CA a sa propre forme (« 14 h 30 ») — la locale
  // résolue doit atteindre Intl.DateTimeFormat, pas un « fr-FR » codé en dur.
  const attendu = { fr: '14:30', 'fr-FR': '14:30', fr_CA: '14 h 30' }
  for (const [locale, heure] of Object.entries(attendu)) {
    const client = loadClient()
    const body = {
      sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], locale,
      modular: modularProjection(locale, [ticketRow('ticket:github:acme/widgets#42', 'open')]),
    }
    const text = flatText(renderTicketDetail(client, body))
    assert.ok(text.includes('Créé le'), 'libellé « Créé le » attendu (' + locale + ')')
    assert.ok(text.includes('10 décembre 2026 à ' + heure), 'date créée localisée (' + locale + ') : ' + text.slice(0, 500))
    assert.ok(text.includes('Mis à jour le'), 'libellé « Mis à jour le » attendu (' + locale + ')')
    assert.ok(text.includes('10 décembre 2026 à ' + heure), 'date mise à jour localisée (' + locale + ')')
    // flatText joint les nœuds par «  |  » : libellé (dt) et valeur (dd) sont séparés.
    // endedAt null → modularValue renvoie copy.unknown (« Inconnu ») — comportement historique.
    assert.ok(text.includes('Terminé le | Inconnu'), 'endedAt null reste « Inconnu » (' + locale + ')')
    assert.ok(!text.includes('2026-12-10T14:30'), 'l\u2019ISO brut ne doit plus être affiché (' + locale + ')')
  }
})

test('#52 dates : contre-exemple — une locale non-fr ne régresse pas (zh garde la valeur brute)', () => {
  const client = loadClient()
  const body = {
    sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], locale: 'zh',
    modular: modularProjection('zh', [ticketRow('ticket:github:acme/widgets#42', 'open')]),
  }
  const text = flatText(renderTicketDetail(client, body))
  assert.ok(text.includes('2026-12-10T14:30:00.000Z'), 'zh garde la valeur brute (comportement historique inchangé)')
  assert.ok(!text.includes('décembre'), 'aucun français ne doit fuiter dans la locale zh')
  // Navigateur allemand : la locale binaire reste « zh » (repli documenté #52).
  const deClient = loadClient({ navigator: { language: 'de-DE' } })
  const deText = flatText(renderTab(deClient, {
    sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], locale: 'zh',
    modular: modularProjection(undefined, [ticketRow('ticket:github:acme/widgets#42', 'open')]),
  }, 'overview').nodes)
  assert.ok(deText.includes('去添加第一条') || deText.includes('总览'), 'repli zh préservé sans navigateur français')
})

test('#52 pluriels : la qualité des réveils passe au singulier à 1 (règle française 0/1)', () => {
  const rendu = (woken, acked, locale = 'fr') => {
    const client = loadClient()
    const item = watcher('acme/widgets', { quality: { itemsWoken: woken, itemsAcked: acked } })
    const body = { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [item], locale }
    return flatText(renderTab(client, body, 'judge').nodes)
  }
  assert.ok(rendu(1, 1).includes('1 / 1 réveil a été suivi d’une action (ack)'), 'qualité des réveils : singulier à 1')
  // Le pluriel suit le nombre d’éléments réveillés (woken), pas le nombre d’acquittements.
  assert.ok(rendu(2, 1).includes('1 / 2 réveils ont été suivis d’une action (ack)'), 'qualité des réveils : pluriel à 2')
  assert.ok(rendu(0, 0).includes('Réveils utiles') === false, 'à 0 réveil, le bandeau de qualité ne s’affiche pas')
  assert.ok(rendu(1, 0).includes('0 / 1 réveil a été suivi d’une action (ack)'), 'qualité des réveils : singulier même sans acquittement')
  assert.ok(!rendu(1, 1).includes('réveils ont été suivis'), 'pas de pluriel fuité à 1')
  // Contre-exemple : la locale zh ne reçoit aucun français.
  const zh = rendu(1, 1, 'zh')
  assert.ok(zh.includes('条叫醒后有动作'), 'zh garde son texte (non-régression)')
  assert.ok(!zh.includes('réveil a été suivi'), 'aucun français ne fuit dans la locale zh')
})

test('#52 pluriels : les éléments sans destination passent au singulier à 1', () => {
  const rendu = (count, locale = 'fr') => {
    const client = loadClient()
    const body = { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [], locale, unrouted: { count, recent: [] } }
    return flatText(renderTab(client, body, 'overview').nodes)
  }
  assert.ok(rendu(1).includes('Éléments sans destination : 1'), 'le compte est affiché')
  assert.ok(rendu(1).includes('Il a reçu de l’activité mais aucune règle ne lui correspond'), 'singulier à 1 : « Il a reçu… ne lui correspond »')
  assert.ok(rendu(2).includes('Ils ont reçu de l’activité mais aucune règle ne leur correspond'), 'pluriel à 2')
  assert.ok(!rendu(1).includes('Ils ont reçu'), 'pas de pluriel fuité à 1')
  const zh = rendu(1, 'zh')
  assert.ok(zh.includes('它们有动静但没命中任何规则'), 'zh garde son texte (non-régression)')
  assert.ok(!zh.includes('Il a reçu'), 'aucun français ne fuit dans la locale zh')
})

test('#52 pluriels : les compteurs déjà conditionnels ne régressent pas (suivis, incidents)', () => {
  // Suivi unique : « 1 suivi (actif : 1) » — le pluriel ne doit pas apparaître à 1.
  const client = loadClient()
  const body = { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [watcher('acme/widgets')], locale: 'fr' }
  const text = flatText(renderTab(client, body, 'overview').nodes)
  assert.ok(text.includes('1 suivi (actif : 1)'), 'compteur de suivis au singulier à 1')
  // Les groupes comptent par dépôt : deux veilles du MÊME dépôt forment un groupe de 2.
  const deux = flatText(renderTab(client, { ...body, watchers: [watcher('acme/widgets'), watcher('acme/widgets', { sessionId: 's2' })] }, 'overview').nodes)
  assert.ok(deux.includes('2 suivis (actifs : 2)'), 'compteur de suivis au pluriel à 2')
  assert.ok(!deux.includes('2 suivi (actif'), 'pas de singulier fuité à 2')
})

test('#52 ageText : le temps relatif suit la locale du panneau (matrice fr/fr-FR/fr_CA + bornes)', () => {
  const ago = (ms) => new Date(Date.now() - ms).toISOString()
  const rendu = (options, lastWake) => {
    const client = loadClient(options)
    const item = watcher('acme/widgets', { lastWake, lastPoll: ago(68 * 3600 * 1000) })
    const body = { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [item], locale: 'fr' }
    return flatText(renderTab(client, body, 'overview').nodes)
  }
  // Les unités sont précédées d'une espace insécable (typographie française, U+00A0).
  const NBSP = '\u00a0'
  // Matrice : les trois variantes françaises produisent du temps relatif français.
  for (const options of [{}, { navigator: { language: 'fr' } }, { navigator: { language: 'fr-FR' } }, { navigator: { language: 'fr_CA' } }]) {
    const texte = rendu(options, ago(45 * 1000))
    assert.ok(texte.includes('45' + NBSP + 's plus tôt'), 'secondes en français : ' + JSON.stringify(options))
    assert.ok(texte.includes('68' + NBSP + 'h plus tôt'), 'heures en français : ' + JSON.stringify(options))
  }
  // Bornes : < 90 s en secondes, < 5400 s en minutes, au-delà en heures.
  assert.ok(rendu({}, ago(89 * 1000)).includes('89' + NBSP + 's plus tôt'), 'borne basse : 89 s restent en secondes')
  assert.ok(rendu({}, ago(90 * 1000)).includes('2' + NBSP + 'min plus tôt'), 'borne 90 s : passage aux minutes')
  assert.ok(rendu({}, ago(5399 * 1000)).includes('90' + NBSP + 'min plus tôt'), 'borne 5399 s : encore en minutes')
  assert.ok(rendu({}, ago(5400 * 1000)).includes('2' + NBSP + 'h plus tôt'), 'borne 5400 s : passage aux heures')
  // Contre-exemple : la locale zh ne reçoit aucun français (body.locale non-fr).
  const zhClient = loadClient()
  const zhItem = watcher('acme/widgets', { lastWake: ago(45 * 1000) })
  const zhText = flatText(renderTab(zhClient, { sessionGoal: null, sessionTitle: 'session', credentials: {}, watchers: [zhItem], locale: 'zh-CN' }, 'overview').nodes)
  assert.ok(zhText.includes('秒前'), 'zh garde le marqueur chinois')
  assert.ok(!zhText.includes('plus tôt'), 'aucun français ne fuit dans la locale zh')
})

