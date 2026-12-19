import test from 'node:test'
import assert from 'node:assert/strict'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

function snapshot(extra = {}) {
  return {
    loading: false, error: null,
    body: {
      credentials: {}, gh: { ok: true }, defaults: {},
      watchers: [watcher('a/b')], ...extra,
    },
  }
}

test('la suppression n’ouvre que la Modal : annuler n’émet aucune requête, confirmer émet delete', async () => {
  const calls = []
  const snap = snapshot()
  const { registrations, render, stateCalls } = loadClient({
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), method: String(init.method || 'GET'), body: init.body || '' })
      const text = String(url).includes('/state') ? JSON.stringify(snap.body) : '{}'
      return { ok: true, status: 200, text: async () => text }
    },
  })
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const base = deskQueue(snap)
  const closed = walk(render(desk, base))
  const trigger = closed.find((n) => n.type === 'button' && n.props['aria-label'] === 'Supprimer')
  assert.ok(trigger, 'le bouton de déclenchement de suppression doit exister')
  await trigger.props.onClick()
  assert.ok(!calls.some((call) => call.method === 'POST'), 'l’ouverture de la boîte de confirmation ne doit émettre aucune requête d’écriture')

  const openQueue = [...base, true, false]
  const modalNodes = walk(render(desk, openQueue))
  const dialog = modalNodes.find((n) => n.props && n.props.role === 'dialog')
  assert.ok(dialog, 'la Modal dialog doit être rendue après le clic')
  const cancel = modalNodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')) === 'Annuler')
  assert.ok(cancel, 'le bouton d’annulation est requis')
  await cancel.props.onClick()
  assert.ok(!calls.some((call) => call.method === 'POST'), 'l’annulation ne doit émettre aucune requête d’écriture')
  assert.ok(stateCalls().some((call) => call.next === false), 'l’annulation doit fermer la couche surgissante')

  const confirm = modalNodes.find((n) => n.type === 'button' && String((n.props.children || []).join('')) === 'Confirmer la suppression')
  assert.ok(confirm, 'le bouton de confirmation de suppression est requis')
  await confirm.props.onClick()
  assert.ok(calls.some((call) => call.method === 'POST' && call.body.includes('"action":"delete"')), 'seule la confirmation émet delete : ' + JSON.stringify(calls))
})

test('le journal des décisions utilise DecisionLine : un groupe ul.dt-list par jour, chaque li.dt-ticket', () => {
  const snap = snapshot({
    watchers: [watcher('a/b', {
      history: [
        { at: '2026-11-05T10:00:00Z', ok: true, numbers: [42] },
        { at: '2026-11-04T10:00:00Z', ok: false, reason: 'ratelimit', numbers: [] },
      ],
    })],
  })
  const { registrations, render } = loadClient()
  const desk = registrations.find((r) => r.opts.name === 'main' && r.opts.key === 'session-superagent')
  const nodes = walk(render(desk, deskQueue(snap, null, {}, 'judge')))
  assert.ok(nodes.some((n) => n.type === 'ul' && n.props.className === 'dt-list'), 'le journal des décisions doit utiliser ul.dt-list')
  assert.equal(nodes.filter((n) => n.type === 'li' && n.props.className === 'dt-row dt-link dt-ticket').length, 2)
  assert.equal(nodes.filter((n) => n.type === 'li' && n.props.className === 'dt-timeline-day').length, 0, 'les titres de jour ne doivent pas être confondus avec les li d’événement')
  assert.ok(nodes.some((n) => n.type === 'time' && n.props.dateTime === '2026-11-05T10:00:00Z'), 'l’heure doit être time[dateTime]')
  const text = nodes.filter((n) => n.type === '#text').map((n) => n.text).join(' | ')
  assert.ok(text.includes('#42') && text.includes('Limite de requêtes atteinte'), 'le numéro et la raison doivent être visibles')
  assert.doesNotMatch(text, /ratelimit/)
})
