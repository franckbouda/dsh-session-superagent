import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'

test('chaque module d’exécution sous lib/ doit entrer dans npm files (sinon l’import explose après publication)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const files = new Set(pkg.files || [])
  const lib = readdirSync(new URL('../lib', import.meta.url)).filter((name) => name.endsWith('.js'))
  assert.ok(lib.length > 0)
  for (const name of lib) {
    assert.ok(files.has('lib/' + name), 'package.json.files omet lib/' + name + ' : les tests passent en local, mais le paquet npm aura des modules en moins')
  }
})

test('les documents racines destinés aux utilisateurs doivent être publiés avec le paquet (SETUP n’est pas une note privée du dépôt)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const files = new Set(pkg.files || [])
  for (const name of ['README.md', 'SETUP.md', 'UPDATING.md', 'CHECKLIST.md', 'MAINTENANCE.md']) {
    assert.ok(files.has(name), 'package.json.files omet ' + name)
  }
})
