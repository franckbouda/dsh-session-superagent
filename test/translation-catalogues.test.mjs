import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parse } from 'acorn'
import { MISSING_FRENCH, serverCopy } from '../lib/server-copy.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const han = /\p{Script=Han}/u

function* walk(node) {
  if (!node || typeof node !== 'object') return
  if (node.type) yield node
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) yield* walk(item)
    } else if (child && child.type) {
      yield* walk(child)
    }
  }
}

function* modules(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* modules(path)
    else if (/\.(m?js)$/.test(entry.name)) yield path
  }
}

function syntax(path) {
  return walk(parse(readFileSync(join(root, path), 'utf8'), {
    ecmaVersion: 'latest', sourceType: 'module', locations: true,
  }))
}

test('chaque message serveur marqué a une traduction française et conserve ses valeurs interpolées', () => {
  const translate = serverCopy('fr')
  const problems = []
  const keys = new Set()
  for (const node of syntax('lib/server-copy.js')) {
    if (node.type !== 'VariableDeclarator' || node.id.name !== 'french') continue
    for (const entry of node.init.arguments[0].elements) {
      const key = entry.elements[0].value
      if (keys.has(key)) problems.push('Clé serveur en double — ' + key)
      keys.add(key)
    }
  }
  assert.ok(keys.size > 100, 'le catalogue serveur doit être lu')
  let count = 0
  for (const path of [...modules('lib'), ...modules('bin')]) {
    for (const node of syntax(path)) {
      if (node.type !== 'CallExpression' || node.callee.name !== 'say') continue
      const key = node.arguments[0]?.value
      if (typeof key !== 'string' || !key.startsWith('fr.')) continue
      count++
      const values = node.arguments.slice(1).map((_, i) => '⟦valeur-' + i + '⟧')
      const result = translate(key, ...values)
      const location = path + ':' + node.loc.start.line + ' — ' + key
      if (!keys.has(key) || result === MISSING_FRENCH || han.test(result)) {
        problems.push(location + ' — traduction manquante')
      } else if (values.some(value => !result.includes(value)) || result.includes('undefined')) {
        problems.push(location + ' — interpolation incorrecte')
      }
    }
  }
  assert.ok(count > 100, 'aucun corpus de messages serveur significatif détecté')
  assert.deepEqual(problems, [])
})

test('les composants emploient leurs textes français dès le premier affichage', () => {
  const problems = []
  let count = 0
  for (const path of ['client.js', 'ui-host-primitives.js', 'ui-orbit-popover.js']) {
    for (const node of syntax(path)) {
      if (node.type === 'Literal' && typeof node.value === 'string') {
        count++
        if (han.test(node.value)) problems.push(path + ':' + node.loc.start.line)
      }
      if (node.type === 'TemplateElement' && han.test(node.value.cooked)) problems.push(path + ':' + node.loc.start.line)
      if (node.type === 'CallExpression' && ['uiText', 'localize'].includes(node.callee.name)) problems.push(path + ':' + node.loc.start.line)
    }
  }
  assert.ok(count > 500, 'le contrôle doit parcourir le panneau complet')
  assert.deepEqual(problems, [])
})
