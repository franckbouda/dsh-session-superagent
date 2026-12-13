// Les chiffres écrits en dur dans le panneau doivent correspondre aux seuils réels du code.
//
// Pourquoi c’est nécessaire : dès qu’une valeur par défaut ou un seuil est ajusté, les
// textes du panneau (« 最小 30 秒 », « 最近 5 次 ») se mettent à mentir, sans qu’aucune
// porte ne rougisse (0.9.123 / 0.9.127 ont déjà chacun glissé une fois). Ici, chaque
// occurrence est reliée à sa source réelle.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(join(root, 'client.js'), 'utf8')
const index = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
const watchLib = readFileSync(join(root, 'lib', 'watch.js'), 'utf8')

const num = (pattern, source, label) => {
  const found = String(source).match(pattern)
  assert.ok(found, 'Introuvable : ' + label + ' (garde défaillante, corriger ici d’abord)')
  return Number(found[1])
}

test('Le « 最小 30 秒 » du panneau = la borne basse de l’intervalle côté serveur', () => {
  const shown = num(/最小 (\d+) 秒/, client, 'valeur minimale du texte du panneau')
  const code = num(/Math\.max\((\d+), Math\.min\(3600, Math\.round\(args\.intervalSec\)\)\)/, index, 'borne basse de intervalSec (clamp de watch_start)')
  assert.equal(shown, code, 'Le panneau affiche ' + shown + ', le code indique ' + code)
})

test('Le « 最近 5 次唤醒 » du panneau = la tranche de filteredLog dans /state', () => {
  const shown = num(/判定日志（最近 (\d+) 次唤醒）/, client, 'nombre d’entrées du journal de décision')
  // Regex assouplie : un garde Array.isArray s’est ajouté devant la tranche (T37 M2), ne plus matcher les détails d’implémentation à la virgule près
  const code = num(/filteredLog:.*?slice\(-(\d+)\)/, index, 'tranche de filteredLog')
  assert.equal(shown, code, 'Le panneau affiche ' + shown + ', tranche côté serveur ' + code)
})

test('Le « 最近 20 条 » du panneau = la limite de push de history', () => {
  const shown = num(/运行时事件（最近 (\d+) 条）/, client, 'nombre d’événements d’exécution')
  const code = num(/export function pushHistory\(history, record, max = (\d+)\)/, watchLib, 'limite de pushHistory')
  assert.equal(shown, code, 'Le panneau affiche ' + shown + ', limite de pushHistory ' + code)
})

test('Le « 连续 2 次 » du panneau = le seuil d’alerte des réveils silencieux', () => {
  const shown = num(/连续 (\d+) 次就会在「需要关注」里提示/, client, 'seuil du panneau')
  const code = num(/Number\(watcher\.silentWakes\) >= (\d+)\) \{/, client, 'seuil de comparaison du panneau')
  assert.equal(shown, code, 'Le texte indique ' + shown + ', la comparaison utilise ' + code)
})
