import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRooms, inspectRoomImports } from '../scripts/check-rooms.mjs'

test('Frontières des salles : vingt salles réelles sans arête de dépendance illégale', () => {
  const reports = checkRooms()
  assert.equal(reports.length, 20)
  assert.deepEqual(reports.filter((report) => !report.ok), [])
})

test('Frontières des salles : la salle de livraison qui pique dans l’implémentation des décisions doit être dénoncée', () => {
  const report = inspectRoomImports('delivery.js', "import { decideWatermark } from './watermark-decision.js'\n")
  assert.equal(report.ok, false)
  assert.deepEqual(report.violations, ['./watermark-decision.js'])
})
