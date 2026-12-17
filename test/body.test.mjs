// décodage et troncature du corps de requête : sous Windows, argv est en GBK et la limite de 64 Ko coupe au milieu d’un caractère à trois octets.
import assert from 'node:assert/strict'
import test from 'node:test'

import { decodeBody, truncateUtf8 } from '../lib/body.js'

test('truncateUtf8 ne doit pas couper au milieu d’un caractère à trois octets (sinon tout le bloc est re-décodé comme du GBK)', () => {
  const text = '€€€€'.repeat(5000) // 3 octets par caractère
  const buf = Buffer.from(text, 'utf8')
  const cut = truncateUtf8(buf, 20000)
  assert.ok(cut.length <= 20000)
  const decoded = decodeBody(cut)
  assert.ok(!decoded.includes('\ufffd'), 'aucun caractère de substitution ne doit apparaître après la troncature')
  assert.ok(decoded.startsWith('€€€€'), 'les premiers caractères doivent être intacts')
  // la coupe tombe sur une frontière de caractère : la longueur est divisible par 3 (dans cet exemple)
  assert.equal(cut.length % 3, 0, 'doit tomber sur la frontière d’un caractère de 3 octets')
})

test('truncateUtf8 : sous la limite, renvoie tel quel (sans copie, sans casse)', () => {
  const buf = Buffer.from('court', 'utf8')
  assert.equal(truncateUtf8(buf, 1024).toString('utf8'), 'court')
})

test('truncateUtf8 : limites invalides (0 / négatif / NaN) renvoyées telles quelles, sans vider le corps de la requête', () => {
  const buf = Buffer.from('abc', 'utf8')
  for (const bad of [0, -1, Number.NaN, 'x']) {
    assert.equal(truncateUtf8(buf, bad).toString('utf8'), 'abc')
  }
})

// ⚠️ certaines builds Node sont en small-icu et ne prennent pas du tout l’encodage TextDecoder 'gbk' —
// dans ce cas la branche de repli de decodeBody lève et retombe sur UTF-8 comme prévu. Ce cas est donc sauté sans gbk,
// plutôt que de laisser la CI (Linux + small-icu) rouge.
const hasGbk = (() => { try { new TextDecoder('gbk'); return true } catch { return false } })()


test('decodeBody : UTF-8 passe directement, le repli GBK reste actif', { skip: !hasGbk ? 'le Node local ne prend pas gbk (build small-icu) : decodeBody retombe sur UTF-8 comme prévu' : false }, () => {
  assert.equal(decodeBody(Buffer.from('étude', 'utf8')), 'étude')
  // les octets GBK de « étude »
  const gbk = Buffer.from([0xa8, 0xa6, 0x74, 0x75, 0x64, 0x65])
  assert.equal(decodeBody(gbk), 'étude')
})
