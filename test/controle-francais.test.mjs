import test from 'node:test'
import assert from 'node:assert/strict'
import { compareFiles, decodeText } from '../scripts/controle-francais.mjs'

// Les échantillons sont construits avec des points de code afin que la sonde
// elle-même puisse passer le mode strict à la fin de la migration.
const first = String.fromCodePoint(0x4e01)
const second = String.fromCodePoint(0x4e02)
const extended = String.fromCodePoint(0x20000)
const escape = String.fromCharCode(92)
const bytes = (value) => Buffer.from(value)
const file = (text, path = 'lib/demo.js') => new Map([[path, bytes(text)]])

test('inventaire du texte, des chemins, des plans Unicode supplémentaires et des formes décodées', () => {
  const values = [
    escape + 'u' + first.codePointAt(0).toString(16),
    escape + 'u{' + first.codePointAt(0).toString(16) + '}',
    escape + first.codePointAt(0).toString(16),
    '&#' + first.codePointAt(0) + ';',
    '&amp;#x' + first.codePointAt(0).toString(16) + ';',
    encodeURIComponent(encodeURIComponent(first)),
  ]
  for (const value of values) assert.equal(decodeText(value), first)
  const pair = [0, 1].map((i) => escape + 'u' + extended.charCodeAt(i).toString(16)).join('')
  assert.equal(decodeText(pair), extended)
  const check = compareFiles(file([extended, pair, ...values].join('\n'), first + '.md'), new Map())
  assert.equal(check.literal, 2)
  assert.equal(check.decoded, 7)
  assert.equal(check.added, 9)
  assert.equal(check.affected, 1)
  const punctuation = String.fromCodePoint(0xff08, 0xff0c, 0xff09, 0x3002)
  assert.equal(compareFiles(file(punctuation), new Map()).literal, 4)
  assert.equal(compareFiles(file('exemple', punctuation + '.js'), new Map()).added, 4)
  assert.equal(compareFiles(file('Échec (test), suite…'), new Map()).added, 0)
})

test('aucune compensation entre suppressions, substitutions, copies et déplacements de texte', () => {
  const base = file(first + '\n' + second)
  assert.equal(compareFiles(base, base).added, 0)
  assert.equal(compareFiles(file(first), base).added, 0)
  assert.equal(compareFiles(file(first + '\n' + first), base).added, 1)
  assert.equal(compareFiles(file(encodeURIComponent(first)), base).added, 1)
  assert.equal(compareFiles(file(first, 'nouveau.js'), base).added, 1)
  const equalLength = compareFiles(file(extended), base)
  assert.equal(equalLength.added, 1)
  assert.deepEqual(equalLength.details[0].lines, [1])
  assert.ok(!JSON.stringify(equalLength).includes(extended))
})

test('archive : comparaison de la dépendance embarquée et refus de publier un ancien document exclu', () => {
  const gate = 'node_modules/@mycf711/dsh-gate/lib/index.js'
  const baseline = new Map([
    ['package.json', bytes(JSON.stringify({ files: ['README.md'] }))],
    ['packages/dsh-gate/package.json', bytes(JSON.stringify({ files: ['lib/'] }))],
    ['packages/dsh-gate/lib/index.js', bytes(first)],
    ['HANDOFF.md', bytes(second)],
  ])
  assert.equal(compareFiles(file(first, gate), baseline, { archive: true }).added, 0)
  assert.equal(compareFiles(file(second, gate), baseline, { archive: true }).added, 1)
  assert.equal(compareFiles(file(second, 'HANDOFF.md'), baseline, { archive: true }).added, 1)
})

test('les images sont inventoriées à part et un fichier binaire inconnu ne passe pas silencieusement', () => {
  const files = new Map([
    ['image.png', Buffer.from('89504e470d0a1a0a', 'hex')],
    ['texte.txt', Buffer.from('\ufeff' + first, 'utf16le')],
  ])
  const report = compareFiles(files, new Map())
  assert.deepEqual(report.images, ['image.png'])
  assert.equal(report.literal, 1)
  assert.throws(() => compareFiles(file('x\0y'), new Map()), /encodage/)
})
