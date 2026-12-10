// #128 : la config Dependabot doit suivre les dependances npm de la racine. Le
// commentaire d'origine « zero runtime dependencies » est perime : le manifeste declare
// desormais @deepseek-ai/schemastery + @mycf711/dsh-gate (runtime) et acorn + semver
// (dev), avec le workspace local packages/dsh-gate. La CI installe via npm ci
// (package-lock.json) — ce verrou doit couvrir ces dependances.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('#128 : Dependabot suit desormais les dependances npm de la racine (pas seulement github-actions)', () => {
  const dep = read('../.github/dependabot.yml')
  assert.ok(dep.includes('package-ecosystem: npm'), 'npm doit etre suivi par Dependabot')
  assert.ok(dep.includes('package-ecosystem: github-actions'), 'github-actions doit rester suivi')
  assert.ok(!dep.toLowerCase().includes('zero runtime dependencies'), 'le commentaire perime « zero runtime dependencies » est trompeur')
})

test('#128 : le verrou npm (package-lock.json, utilise par la CI npm ci) couvre les dependances racine et le workspace dsh-gate', () => {
  const pkg = JSON.parse(read('../package.json'))
  const lock = JSON.parse(read('../package-lock.json'))
  const root = (lock.packages && lock.packages['']) || {}
  const locked = new Set([
    ...Object.keys(root.dependencies || {}),
    ...Object.keys(root.devDependencies || {}),
  ])
  for (const name of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) {
    assert.ok(locked.has(name), 'dependance racine non verrouillee : ' + name)
  }
  assert.ok(lock.packages && lock.packages['packages/dsh-gate'], 'le workspace packages/dsh-gate doit figurer au verrou npm')
})
