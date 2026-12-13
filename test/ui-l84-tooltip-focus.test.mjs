import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('const HostTooltip =')
const end = source.indexOf('const createToastState', start)
const tooltip = source.slice(start, end)

test('la Tooltip du panneau principal préserve le focus du trigger comme la couche d’adaptation', () => {
  assert.ok(start > 0 && end > start, 'HostTooltip introuvable')
  for (const expected of [
    'triggerNodeRef', 'restoreFocusRef', 'document.activeElement',
    'triggerNode.contains(activeElement)', 'focus({ preventScroll: true })',
    'triggerRef: triggerNodeRef',
  ]) {
    assert.ok(tooltip.includes(expected), 'le panneau principal n’a pas la logique de préservation du focus : ' + expected)
  }
  assert.ok(tooltip.includes('[remountKey]'), 'l’effect de restauration du focus doit suivre remountKey')
})

test('TooltipTrigger fusionne la ref DSH et la ref d’adaptation sans avaler l’une ni l’autre', () => {
  assert.ok(source.includes('const setTriggerRefs = (node) =>'))
  assert.ok(source.includes('if (triggerRef) triggerRef.current = node'))
  assert.ok(source.includes("typeof ref === 'function'"), 'doit être compatible avec la callback ref')
  assert.ok(source.includes("typeof ref === 'object'"), 'doit être compatible avec la ref objet')
})
