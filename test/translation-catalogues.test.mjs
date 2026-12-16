import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parse } from 'acorn'
import { serverCopy } from '../lib/server-copy.js'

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
      let parts
      if (node.type === 'TaggedTemplateExpression' && node.tag.name === 'say') {
        parts = node.quasi.quasis.map((piece) => piece.value.cooked)
      } else if (node.type === 'CallExpression' && node.callee.name === 'say' && typeof node.arguments[0]?.value === 'string') {
        parts = [node.arguments[0].value]
      } else continue
      if (!han.test(parts.join(''))) continue
      count++
      const values = Array.from({ length: parts.length - 1 }, (_, i) => '⟦valeur-' + i + '⟧')
      const result = translate(parts, ...values)
      const source = parts.join('…')
      if (result === serverCopy('zh')(parts, ...values)) {
        problems.push(path + ':' + node.loc.start.line + ' — texte manquant — ' + source)
      } else if (values.some((value) => !result.includes(value))) {
        problems.push(path + ':' + node.loc.start.line + ' — interpolation manquante — ' + source)
      }
    }
  }
  assert.ok(count > 100, 'aucun corpus de messages serveur significatif détecté')
  assert.deepEqual(problems, [])
})

function alternatives(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return [node.value]
  if (node?.type === 'TemplateLiteral') return [node.quasis.map((piece) => piece.value.cooked).join('…')]
  if (node?.type === 'ConditionalExpression') return [...alternatives(node.consequent), ...alternatives(node.alternate)]
  // Issue #52 : panelPlural(count, singulier, pluriel) est le pluriel sensible à la locale
  // résolue (Intl.PluralRules) — ses deux formes françaises sont les alternatives du libellé.
  if (node?.type === 'CallExpression' && node.callee.name === 'panelPlural') {
    return [...alternatives(node.arguments[1]), ...alternatives(node.arguments[2])]
  }
  return [null]
}

test('chaque libellé bilingue des composants comporte un texte français', () => {
  const problems = []
  let count = 0
  for (const path of ['client.js', 'ui-host-primitives.js', 'ui-orbit-popover.js']) {
    for (const node of syntax(path)) {
      if (node.type !== 'CallExpression' || !['uiText', 'localize'].includes(node.callee.name)) continue
      const [source, french] = node.arguments
      if (typeof source?.value !== 'string' || !han.test(source.value)) continue
      count++
      if (alternatives(french).some((value) => !value?.trim() || value === source.value)) {
        problems.push(path + ':' + node.loc.start.line + ' — ' + source.value)
      }
    }
  }
  assert.ok(count > 500, 'le contrôle doit parcourir le panneau complet')
  assert.deepEqual(problems, [])
})
