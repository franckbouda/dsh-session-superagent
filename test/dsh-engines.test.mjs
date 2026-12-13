import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import semver from 'semver'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const range = pkg.engines.dsh
const oldRange = '>=0.2.1-rc.5'
const modes = [
  ['default', undefined],
  ['includePrerelease', { includePrerelease: true }],
]

test('engines.dsh ne déclare que les 0.2.x à partir de rc1, et exclut le 0.3.0 non vérifié', () => {
  // Référence semver officielle : en mode par défaut, seules les préversions partageant le même tuple de base que le comparator sont automatiquement acceptées.
  assert.equal(semver.satisfies('0.2.2-rc.1', oldRange), false)
  assert.equal(semver.satisfies('0.2.2-rc.1', oldRange, { includePrerelease: true }), true)

  for (const [mode, options] of modes) {
    for (const version of ['0.2.2-rc.1', '0.2.2', '0.2.99']) {
      assert.equal(semver.satisfies(version, range, options), true, `${mode} : devrait supporter ${version}`)
    }
    for (const version of ['0.2.1-rc.5', '0.2.1', '0.2.1-rc.4', '0.2.2-rc.0', '0.3.0-alpha.0', '0.3.0']) {
      assert.equal(semver.satisfies(version, range, options), false, `${mode} : ne devrait pas supporter ${version}`)
    }
  }

  assert.equal(semver.satisfies('0.2.99-rc.1', range, { includePrerelease: true }), true)
  const skippedBundles = semver.satisfies('0.2.2-rc.1', range) ? [] : [pkg.name]
  assert.deepEqual(skippedBundles, [], 'la porte semver par défaut non plus ne doit pas sauter le bundle rc1')
})
