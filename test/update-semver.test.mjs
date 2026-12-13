import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

import { compareSemver, isStrictSemver } from '../lib/semver.js'

const SERVER_SOURCE = readFileSync(new URL('../lib/semver.js', import.meta.url), 'utf8')
const CLIENT_SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function comparatorBlock(source) {
  const match = /\/\/ SEMVER_COMPARATOR_SOURCE_START([\s\S]*?)\/\/ SEMVER_COMPARATOR_SOURCE_END/.exec(source)
  assert.ok(match, 'Le bloc de marquage du comparator (source unique) doit être préservé')
  const lines = match[1].split('\n')
  const indents = lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)[0].length)
  const indent = Math.min(...indents)
  return lines.map((line) => line.slice(indent)).join('\n').trim()
}

function sign(left, right) {
  return compareSemver(left, right)
}

test('La chaîne de precedence officielle SemVer et les règles prerelease numériques/non numériques tiennent intégralement', () => {
  const ordered = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
  ]
  for (let index = 1; index < ordered.length; index += 1) {
    assert.equal(sign(ordered[index - 1], ordered[index]), -1, ordered[index - 1] + ' < ' + ordered[index])
    assert.equal(sign(ordered[index], ordered[index - 1]), 1, ordered[index] + ' > ' + ordered[index - 1])
  }
  assert.equal(sign('1.0.0-alpha.999999999999999999999999', '1.0.0-alpha.1000000000000000000000000'), -1)
  assert.equal(sign('1.0.0-1', '1.0.0-alpha'), -1, 'Un identifiant numérique doit être inférieur à un identifiant non numérique')
  assert.equal(sign('1.0.0-2', '1.0.0-10'), -1, 'Les identifiants numériques se comparent par valeur, pas par ordre lexicographique')
  assert.equal(sign('1.0.0-alpha', '1.0.0-alpha.0'), -1, 'À préfixe égal, celui avec plus d’identifiants est plus élevé')
  assert.equal(sign('1.0.0--', '1.0.0-A'), -1, 'Les identifiants non numériques d’un prerelease suivent ASCII')
  assert.equal(sign('1.0.0-A', '1.0.0-a'), -1, 'En ASCII, la majuscule est inférieure à la minuscule ; pas de localeCompare')
})

test('major/minor/patch se comparent comme chaînes décimales, sans limite d’entier sûr ni de base fixe', () => {
  assert.equal(sign('999999999999999999999999999999.0.0', '2.0.0'), 1)
  assert.equal(sign('1.100000000000000000000000000000.0', '1.99999999999999999999999999999.0'), 1)
  assert.equal(sign('1.0.9007199254740993', '1.0.9007199254740992'), 1)
  // SemVer compare d’abord major : minor=1000 ne doit pas remonter en major=1, ni entrer en collision avec 1.0.0.
  assert.equal(sign('0.1000.0', '1.0.0'), -1)
  assert.equal(sign('1.0.0', '0.1000.0'), 1)
  assert.equal(sign('0.1001.0', '0.1000.999999999999999999'), 1)
})

test('Les build metadata sont entièrement ignorées ; release au-dessus de prerelease, un vieux prerelease ne déclenche pas la direction de mise à jour', () => {
  assert.equal(sign('0.9.273+build.5', '0.9.273'), 0)
  assert.equal(sign('0.9.273+build.5', '0.9.273+build.99'), 0)
  assert.equal(sign('0.9.273-rc.1+build.5', '0.9.273-rc.1+other'), 0)
  assert.equal(sign('0.9.273-rc.1', '0.9.273'), -1)
  assert.equal(sign('0.9.273-rc.1', '0.9.273+build.5'), -1)
  assert.equal(sign('0.9.272-rc.1', '0.9.273'), -1)
  // La direction du GET est figée sur compareSemver(latest, installed) : aucun de ces latest ne doit proposer de mise à jour.
  for (const latest of ['0.9.273-rc.1', '0.9.273+build.5', '0.9.272-rc.1']) {
    assert.equal(sign(latest, '0.9.273') === 1, false, latest + ' ne doit pas être considéré comme une mise à jour')
  }
})

test('La grammaire stricte rejette les zéros initiaux, les identifiants vides, les plages et les non-chaînes, sans coercion', () => {
  for (const version of [
    '0.0.0', '1.2.3-rc.1', '1.2.3+001', '1.2.3-rc.1+build.5',
    '999999999999999999999999999999999999999.0.0',
  ]) assert.equal(isStrictSemver(version), true, version)
  for (const version of [
    '', 'v1.2.3', '1.2', '01.2.3', '1.02.3', '1.2.03', '1.2.3-01',
    '1.2.3-', '1.2.3+', '1.2.3-alpha..1', '1.2.3+build..1', '1.2.3-alpha_1', '^1.2.3',
    '1.2.3.4', ' 1.2.3', '1.2.3 ', '1.2.3-α',
    null, undefined, 123, ['1.2.3'], { toString: () => '1.2.3' },
  ]) assert.equal(isStrictSemver(version), false, String(version))
  assert.equal(sign(['1.2.3'], '1.2.2'), null)
  assert.equal(sign('1.2.3', 'not-semver'), null)
})

test('Le comparator inliné du client UMD est verbatim identique à lib/semver.js et comportementalement cohérent', () => {
  assert.equal((CLIENT_SOURCE.match(/\/\/ SEMVER_COMPARATOR_SOURCE_START/g) || []).length, 1)
  assert.equal((CLIENT_SOURCE.match(/\/\/ SEMVER_COMPARATOR_SOURCE_END/g) || []).length, 1)
  const server = comparatorBlock(SERVER_SOURCE)
  const client = comparatorBlock(CLIENT_SOURCE)
  assert.equal(client, server, 'L’UMD ne doit pas maintenir un deuxième algorithme de comparaison divergent')

  const context = vm.createContext({})
  vm.runInContext(client + '\nthis.compareSemver = compareSemver; this.isStrictSemver = isStrictSemver', context)
  const pairs = [
    ['0.9.273-rc.1', '0.9.273'],
    ['0.9.273+build.5', '0.9.273'],
    ['0.1000.0', '1.0.0'],
    ['9007199254740993.0.0', '9007199254740992.999999999999.0'],
    ['1.0.0-beta.11', '1.0.0-rc.1'],
    ['bad', '1.0.0'],
  ]
  for (const [left, right] of pairs) assert.equal(context.compareSemver(left, right), sign(left, right), left + ' / ' + right)
  assert.equal(context.isStrictSemver(['1.2.3']), false)
})

function response(body, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

async function discoverWithVersions(versions) {
  const calls = []
  const fetch = async (url) => {
    calls.push(String(url))
    const parsed = new URL(String(url), 'http://fixture.local')
    if (parsed.pathname.endsWith('/state')) {
      const base = parsed.pathname.slice(0, -'/state'.length)
      if (Object.hasOwn(versions, base)) {
        return response({ routeBase: base, serverVersion: versions[base], watchers: [] })
      }
      return response({ error: 'not found' }, false, 404)
    }
    if (parsed.pathname.endsWith('/update')) return response({ current: '0.0.0', latest: null, hasUpdate: false })
    return response({ ok: true })
  }

  let definition = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { definition = value } },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      hidden: false,
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    queueMicrotask,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(CLIENT_SOURCE, sandbox)
  assert.ok(definition, 'client.js doit enregistrer le module UMD')

  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    isValidElement: () => false,
    memo: (fn) => fn,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: (fn) => { fn() },
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  }
  const registrations = []
  const services = {
    layout: { selectPanel() {} },
    sidebarRight: { openTab() {} },
    sidebarRightTabs: { register() { return () => {} } },
  }
  const ctx = {
    effect: (fn) => fn(),
    get: (name) => services[name],
    slots: {
      inject: (_name, fn) => fn(),
      register(options, Component) { registrations.push({ options, Component }); return () => {} },
    },
  }
  definition.factory((name) => {
    if (name === 'react') return React
    throw new Error('MODULE_NOT_FOUND: ' + name)
  }).apply(ctx)
  const desk = registrations.find((item) => item.options.name === 'main' && item.options.key === 'session-superagent')
  assert.ok(desk, 'Enregistrement réel de ZhuliPanel manquant')
  const root = desk.Component({})
  assert.ok(root && typeof root.type === 'function', 'L’entrée main doit retourner la vraie SuperagentPage')
  root.type(root.props || {})
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  return calls
}

test('Le vrai discoverBase choisit l’instance selon SemVer : release/prerelease, major et entiers arbitrairement grands', async () => {
  const scenarios = [
    {
      name: 'release au-dessus de rc, le build ne crée pas de priorité supplémentaire',
      versions: {
        '/session-superagent': '0.9.273-rc.1',
        '/session-superagent/r2': '0.9.273+build.5',
        '/session-superagent/r3': '0.9.272-rc.1',
      },
      expected: '/session-superagent/r2',
    },
    {
      name: 'major prioritaire sur minor=1000, collision de base fixe interdite',
      versions: {
        '/session-superagent': '0.1000.0',
        '/session-superagent/r2': '1.0.0',
      },
      expected: '/session-superagent/r2',
    },
    {
      name: 'encore exact au-delà de Number.MAX_SAFE_INTEGER',
      versions: {
        '/session-superagent': '9007199254740992.999999999999999999.0',
        '/session-superagent/r2': '9007199254740993.0.0',
      },
      expected: '/session-superagent/r2',
    },
    {
      name: 'prerelease choisi selon l’ordre SemVer complet, pas l’ordre lexicographique',
      versions: {
        '/session-superagent': '1.0.0-beta.2',
        '/session-superagent/r2': '1.0.0-beta.11',
        '/session-superagent/r3': '1.0.0-alpha.beta',
      },
      expected: '/session-superagent/r2',
    },
  ]
  for (const scenario of scenarios) {
    const calls = await discoverWithVersions(scenario.versions)
    const stateCalls = calls.filter((url) => new URL(url, 'http://fixture.local').pathname === scenario.expected + '/state')
    assert.ok(stateCalls.length >= 2, scenario.name + ' : après découverte, il faut continuer avec la base de precedence la plus élevée ; obtenu ' + calls.join(', '))
    const baseNote = calls.find((url) => url.includes('/client-note?key=client-base'))
    assert.ok(baseNote && baseNote.startsWith(scenario.expected + '/'), scenario.name + ' : client-base doit enregistrer le préfixe choisi')
  }
})

test('discoverBase saute les versions invalides ; un build de même precedence ne change pas d’instance sans raison', async () => {
  const calls = await discoverWithVersions({
    '/session-superagent': '0.9.273+build.1',
    '/session-superagent/r2': ['0.9.274'],
    '/session-superagent/r3': '0.9.273+build.5',
  })
  assert.equal(calls.filter((url) => new URL(url, 'http://fixture.local').pathname === '/session-superagent/state').length >= 2, true)
  assert.equal(calls.some((url) => url.includes('/client-note?key=client-base')), false)
})
