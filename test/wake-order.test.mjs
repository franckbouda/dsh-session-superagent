// L’ordre fait aussi partie du contrat : quand la session est occupée, il faut **d’abord**
// trancher, puis seulement ensuite envisager d’ouvrir un espace isolé.
//
// Mesures de ce tour : `git worktree add` prend 0,19 s sur cette machine, plus quelques
// appels git pour récupérer les copies périmées — un tour à vide coûte de l’ordre de la
// seconde ; or decideWake finit toujours par rejeter.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { serverCopy } from '../lib/server-copy.js'

const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

test('Dans le corps du polling, vérifier d’abord que la session est libre, puis préparer l’espace isolé', () => {
  // Depuis 0.9.177, cette logique a été déplacée dans pollWithItems (partagée par GitHub / Gitee) ; les assertions ont emménagé avec elle
  const pollStart = src.indexOf('async function pollWithItems')
  assert.ok(pollStart > 0, 'pollOnce introuvable')
  const body = src.slice(pollStart, src.indexOf('\n}\n', pollStart))

  const precheckAt = body.indexOf('const pre = decideWake(')
  const isolationAt = body.indexOf('await prepareIsolation(')
  assert.ok(precheckAt > 0, 'Il manque le test préalable « si occupée, pas d’espace isolé »')
  assert.ok(isolationAt > 0, 'Appel prepareIsolation introuvable')
  assert.ok(precheckAt < isolationAt, 'Le test préalable doit apparaître avant prepareIsolation')
  // Vérifier la clé effectivement utilisée et le texte du prochain passage.
  const key = body.slice(precheckAt, isolationAt).match(/entry\.lastDeferred = say\('([^']+)'/)
  assert.ok(key)
  assert.match(serverCopy()(key[1], 'occupée'), /reportée au prochain sondage/)
})
