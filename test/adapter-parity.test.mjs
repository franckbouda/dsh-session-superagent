import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { auditAdapterParity, formatAdapterDifferences } from '../scripts/audit-adapter-parity.mjs'

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const hostSource = read('ui-host-primitives.js')
const orbitSource = read('ui-orbit-popover.js')
const clientSource = read('client.js')
const sources = { hostSource, orbitSource, clientSource }

test('Les 84 assertions sémantiques structurées entre adaptateur indépendant et UMD inline passent', () => {
  const result = auditAdapterParity(sources)
  assert.equal(result.checks, 84)
  assert.deepEqual(result.differences, [], formatAdapterDifferences(result))
  assert.equal(result.ok, true)
})

test('L’audit compare les champs sémantiques et tolère les commentaires UMD, les espaces et le style des guillemets', () => {
  const reformatted = clientSource
    .replace('holdMs: 3000,', 'holdMs /* UMD formatting only */ : 3000,')
    .replace("side: 'top',", 'side: "top",')
  assert.notEqual(reformatted, clientSource)
  const result = auditAdapterParity({ ...sources, clientSource: reformatted })
  assert.deepEqual(result.differences, [], formatAdapterDifferences(result))
  assert.equal(result.ok, true)
})

test('Quand une fausse source temporaire passe Toast holdMs à 4500, l’audit détecte la dérive réelle et donne les deux valeurs', () => {
  const drifted = clientSource.replace('holdMs: 3000,', 'holdMs: 4500,')
  assert.notEqual(drifted, clientSource, 'Seule la fausse source en mémoire du test est mutée')
  const result = auditAdapterParity({ ...sources, clientSource: drifted })
  assert.equal(result.ok, false)
  const difference = result.differences.find((item) => item.path === 'host.Toast.holdMs')
  assert.ok(difference, formatAdapterDifferences(result))
  assert.equal(difference.standalone, '3000')
  assert.equal(difference.inline, '4500')
  assert.equal(difference.expected, '3000')
  const report = formatAdapterDifferences(result)
  assert.match(report, /host\.Toast\.holdMs/)
  assert.match(report, /独立\/实际：3000/)
  assert.match(report, /UMD\/对照：4500/)
})

test('Quand une fausse source temporaire supprime Tooltip openOnClick, la différence marque explicitement le champ manquant', () => {
  const drifted = clientSource.replace('openOnClick: true,', '')
  assert.notEqual(drifted, clientSource, 'Seule la fausse source en mémoire du test est mutée')
  const result = auditAdapterParity({ ...sources, clientSource: drifted })
  assert.equal(result.ok, false)
  const difference = result.differences.find((item) => item.path === 'host.Tooltip.openOnClick')
  assert.ok(difference, formatAdapterDifferences(result))
  assert.equal(difference.standalone, 'true')
  assert.equal(difference.inline, undefined)
  assert.match(formatAdapterDifferences(result), /host\.Tooltip\.openOnClick[\s\S]*<缺失>/)
})

test('La parité Modal vérifie les deux libellés même si les adaptateurs embarqué et indépendant dérivent ensemble', () => {
  for (const labels of ["localize('退出', 'Fermer')", "localize('关闭', 'Close')"]) {
    const original = "localize('关闭', 'Fermer')"
    const result = auditAdapterParity({ ...sources,
      hostSource: hostSource.replace(original, labels),
      clientSource: clientSource.replace(original, labels),
    })
    assert.equal(result.ok, false)
    const difference = result.differences.find((item) => item.path === 'host.Modal.closeLabel')
    assert.ok(difference, formatAdapterDifferences(result))
    assert.equal(difference.standalone, difference.inline)
    assert.notEqual(difference.standalone, difference.expected)
  }
})
