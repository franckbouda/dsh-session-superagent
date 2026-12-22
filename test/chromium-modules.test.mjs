import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { parse } from 'acorn'
import { tempDir } from './fixtures/tmpdir.mjs'
import { resolveUiModules } from '../scripts/lib-chromium-modules.mjs'

for (const name of ['panel-chromium', 'session-ui-chromium', 'ui-toast-responsive', 'ui-primitives', 'panel-button-contrast']) {
  test(`Chromium ${name} produit des scripts valides après interpolation`, () => {
    const dir = tempDir('dsh-script-')
    const asar = join(dir, 'resources', 'app.asar')
    mkdirSync(join(dir, 'resources'))
    writeFileSync(asar, '')
    const html = execFileSync(process.execPath, ['scripts/verify-' + name + '.mjs', '--print-harness'], {
      env: { ...process.env, DSH_ASAR: asar, DSH_ELECTRON: process.execPath },
      encoding: 'utf8',
    })
    const scripts = [...html.matchAll(/<script( type="module")?>([\s\S]*?)<\/script>/g)]
    assert.equal(scripts.length, 2)
    assert.match(scripts[1][2], /ReactDOM\.createRoot/)
    for (const [, module, source] of scripts) {
      parse(source, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script' })
    }
  })
}

test('la table de modules DSH historique reste disponible telle quelle', async () => {
  const modules = { react: {} }
  assert.equal(await resolveUiModules({}, modules, []), modules)
})

test('DSH avec des fournisseurs séparés utilise les fragments du bon paquet et une seule instance de React', async () => {
  const previous = () => assert.fail('Le plugin ne doit pas intercepter un fragment de DSH')
  const loader = { load: previous }
  const primitives = '@deepseek-ai/dsh-client-ui-primitives'
  let constructions = 0
  const files = {
    '/react': [
      { id: 'react-provider', chunk: 'runtime.js', factory: () => { constructions += 1; return { version: '19.0.0' } } },
      { id: 'react-provider', provides: {
        react: (read) => read('./runtime.js'), 'react/jsx-runtime': () => ({}),
        'react-dom': () => ({}), 'react-dom/client': () => ({}),
      } },
    ],
    '/primitives': [
      { id: primitives, chunk: 'runtime.js', factory: () => 'runtime des primitives' },
      { id: primitives, factory: (read) => ({ react: read('react'), runtime: read('./runtime.js'), store: read('store') }) },
    ],
  }
  const result = await resolveUiModules(loader, [{ id: 'store', factory: () => 'stockage' }],
    ['react', 'primitives'], (name) => files[name].forEach(loader.load))
  assert.equal(result.react, result[primitives].react)
  assert.equal(result[primitives].runtime, 'runtime des primitives')
  assert.equal(result[primitives].store, 'stockage')
  assert.equal(constructions, 1)
  assert.equal(loader.load, previous)
})

test('une importation incomplète échoue sans laisser le chargeur du plugin détourné', async () => {
  const loader = { load: () => {} }
  const previous = loader.load
  await assert.rejects(resolveUiModules(loader, [], ['missing'], () => { throw new Error('module absent') }), /module absent/)
  assert.equal(loader.load, previous)
  await assert.rejects(resolveUiModules(loader, [], []), /Module DSH indisponible.*react/)
})
