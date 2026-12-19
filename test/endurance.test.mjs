import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runEndurance } from '../scripts/endurance.mjs'
import { tempDir } from './fixtures/tmpdir.mjs'

const read = (directory, name) => JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'))

test('Endurance accélérée des deux forges pendant 24 heures simulées avec reprise, plafonds et exclusion des doublons', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Réseau interdit dans le banc') })
  const report = await runEndurance()
  assert.equal(network.mock.callCount(), 0)
  assert.equal(report.mode, 'accéléré')
  assert.equal(report.etat, 'terminé')
  assert.equal(report.minutesDuScenario, 1440)
  assert.deepEqual(Object.keys(report.forges), ['github', 'gitlab'])
  for (const metrics of Object.values(report.forges)) {
    assert.equal(metrics.cycles, 625)
    assert.equal(metrics.recus, 240)
    assert.equal(metrics.remisAuSimulateur, 240)
    assert.equal(metrics.enAttente, 0)
    assert.equal(metrics.fileMax, 8)
    assert.equal(metrics.absencesEcartees, 23)
    assert.equal(metrics.doublonsInjectes - metrics.absencesEcartees, 336)
    assert.equal(metrics.doublonsInjectes, 359)
    assert.ok(metrics.appelsMaxParCycle <= 12)
    assert.ok(metrics.appelsSimules >= metrics.cycles)
    for (const key of ['echecsCI', 'retoursAuVert', 'quotas', 'cyclesSousQuota', 'pannesReseau',
      'erreursServeur', 'refusAcces', 'ecrituresInterrompues', 'relecturesEtat']) assert.equal(metrics[key], 24, key)
    assert.equal(metrics.cyclesDeSommeilSimules, 72)
    assert.equal(metrics.acquisitionNormaleP95Ms, 60_000)
    assert.equal(metrics.acquisitionMaxMs, 7 * 60_000)
    assert.equal(metrics.delaiTotalMaxMs, 39 * 60_000)
    assert.equal(metrics.couverture.comments.status, 'partial')
    assert.deepEqual(metrics.limites, {
      ticketsSimules: 2105, historique: 2000, file: 2000, repriseApresSaturation: true, identifiants: 8000, decisions: 50,
    })
  }
})

test('Un réveil tardif allonge la campagne et reste visible dans les rapports et les journaux séparés', async () => {
  const directory = join(tempDir('superagent-endurance-'), 'simulation')
  let now = Date.parse('2026-01-01T10:00:00Z')
  let pauses = 0
  const report = await runEndurance({
    directory, hours: 1, realTime: true, clock: () => now,
    pause: async ms => { now += ms + (pauses++ === 0 ? 180_000 : 0) },
  })
  assert.equal(report.etat, 'terminé avec interruptions')
  assert.equal(report.interruptionsHorloge, 1)
  assert.equal(report.secondesEcoulees, 3780)
  assert.equal(report.minutesDuScenario, 60)
  assert.equal(pauses, 30)
  assert.deepEqual(read(directory, 'suivi'), report)
  for (const [provider, id] of [['github', '11'], ['gitlab', '22']]) {
    const journal = read(directory, provider + '-etat')
    assert.equal(journal.state.projectId, id)
    assert.equal(journal.state.provider, provider)
    assert.deepEqual(journal.pending, [])
    assert.equal(report.forges[provider].relecturesEtat, 1)
    assert.ok(!JSON.stringify(journal).includes('Révision simulée'), 'Le journal doit exclure les corps privés')
  }
})

test('Un arrêt de campagne conserve le dernier cycle et interdit la réutilisation accidentelle du répertoire', async () => {
  const directory = join(tempDir('superagent-endurance-arret-'), 'simulation')
  const controller = new AbortController()
  await assert.rejects(runEndurance({
    realTime: true, directory, signal: controller.signal, pause: async () => controller.abort(),
  }), { name: 'AbortError' })
  const evidence = read(directory, 'suivi')
  assert.equal(evidence.etat, 'interrompu')
  assert.equal(evidence.minutesDuScenario, 0)
  assert.equal(evidence.forges.github.cycles, 1)
  await assert.rejects(runEndurance({ directory }), { code: 'EEXIST' })
  await assert.rejects(runEndurance({ realTime: true }), /dossier/)
  assert.deepEqual(read(directory, 'suivi'), evidence)
})
