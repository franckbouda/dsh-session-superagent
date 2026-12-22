import test from 'node:test'
import assert from 'node:assert/strict'
import { displayExternal } from '../lib/redact.js'
import { repositoryRule, repositoryBatch, repositoryStatus, deliveryWindow, repositoryNotice } from '../lib/repository-rules.js'

test('Le texte importé est masqué uniquement pour la présentation, sans toucher à la cible', () => {
  const title = 'Nº 1 ' + String.fromCodePoint(0x4e00, 0x3001, 0x4e01) + ' · démonstration'
  const event = { title, id: '1', family: 'issues', type: 'issue', action: 'opened' }
  const journal = repositoryBatch({}, { events: [event], coverage: {} }, repositoryRule(), '2026-03-26')
  assert.equal(event.title, title)
  assert.equal(displayExternal(title), 'Nº 1 [Texte externe masqué, voir la source] · démonstration')
  assert.equal(journal.decisions[0].title, displayExternal(title))
  assert.equal(displayExternal('déjà en français · 😀'), 'déjà en français · 😀')
})

test('Un résumé par jour dans le fuseau choisi, y compris au changement d’heure', () => {
  const rule = repositoryRule({ preset: 'conversations', delivery: 'digest', timeZone: 'Europe/Paris', digestAt: '02:30' })
  assert.deepEqual(rule.families, ['issues', 'comments'])
  const check = (now, journal = {}) => deliveryWindow(rule, journal, now)
  assert.equal(check('2026-10-25T00:29Z').ready, false)
  const first = check('2026-10-25T00:30Z')
  assert.equal(first.ready, true)
  assert.equal(first.day, '2026-10-25')
  assert.equal(check('2026-10-25T01:30Z', { digestDay: first.day }).ready, false)
  assert.equal(check('2026-03-29T01:00Z').ready, true)
  assert.equal(check('2026-10-26T01:31Z', { digestDay: first.day }).ready, true)
  for (const invalid of [{ digestAt: '24:00' }, { timeZone: 'Paris/Europe' }, { delaySec: 86401 }, { delaySec: -1 }]) assert.throws(() => repositoryRule(invalid))
})

test('Le délai court depuis le premier événement retenu, sans report par les doublons', () => {
  const rule = repositoryRule({ delivery: 'notify', delaySec: 60, preset: 'deliveries' })
  const at = '2026-07-07T08:00:00Z'
  const result = { events: [{ title: 'Version 3', id: 'x', family: 'releases' }], state: {}, coverage: {} }
  const j = repositoryBatch({}, result, rule, at)
  const next = repositoryBatch(j, result, rule, '2026-07-07T08:00:50Z')
  assert.equal(deliveryWindow(rule, next, '2026-07-07T08:00:59Z').ready, false)
  assert.equal(deliveryWindow(rule, next, '2026-07-07T08:01:00Z').ready, true)
  const view = repositoryStatus({ repositoryJournal: next })
  assert.equal(view.duplicates, 1)
  assert.equal(view.pending, 1)
  assert.equal(view.lastReceivedAt, at)
  assert.match(repositoryNotice({ repo: 'demo/app', repositoryRule: { delivery: 'digest' } }, Array(70).fill(j.pending[0])), /Résumé.*70/)
})
