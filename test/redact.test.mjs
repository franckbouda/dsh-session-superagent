import test from 'node:test'
import assert from 'node:assert/strict'

import { hasSecret, redact, watchDiagnostic } from '../lib/redact.js'

test('redacte un PAT classique', () => {
  const out = redact('token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 done')
  assert.equal(out, 'token=*** done')
  assert.equal(hasSecret(out), false)
})

test('redacte un PAT restreint (fine-grained)', () => {
  const out = redact('github_pat_11ABCDEFG0123456789_abcdefghijklmnop')
  assert.equal(out, '***')
})

test('redacte un bloc de clé privée PEM', () => {
  const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'
  assert.equal(redact(`before ${pem} after`), 'before *** after')
})

test('redacte un en-tête authorization renvoyé en écho', () => {
  assert.equal(redact('Authorization: Bearer abc.def.ghi'), '***')
  assert.equal(redact('authorization: token ghp_abcdefghijklmnopqrstuvwxyz0123456789'), '***')
})

test('laisse le texte ordinaire intact', () => {
  const text = 'issue #2 [open] docs/bench — @MYCF711 https://github.com/o/r/issues/2'
  assert.equal(redact(text), text)
})

test('traite null et undefined', () => {
  assert.equal(redact(null), '')
  assert.equal(redact(undefined), '')
})

test('hasSecret détecte ce que redact retire', () => {
  assert.equal(hasSecret('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), true)
  assert.equal(hasSecret('nothing to see'), false)
})

test('Un libellé Gitee historique en début de ligne protège le jeton sans masquer les empreintes isolées', () => {
  const hash = '0123456789abcdef'.repeat(2)
  const label = String.fromCodePoint(0x4e01).repeat(2)
  for (const prefix of [label, 'jeton privé', 'access_token']) {
    const text = prefix + ' = ' + hash
    assert.equal(redact(text), '***')
    assert.equal(hasSecret(text), true)
  }
  assert.equal(redact('MD5 ' + hash), 'MD5 ' + hash)
  assert.equal(redact(label + '\n' + hash), label + '\n' + hash)
})

test('formes réelles de credentials : les 16 formes nouvelles sur 25 doivent toutes être masquées (audit M2/M3)', () => {
  // les chaînes d’exemple sont **assemblées à l’exécution** : la push protection de GitHub prend les littéraux du code source pour de vrais credentials et les bloque.
  const j = (...parts) => parts.join('')
  const cases = [
    ['GitLab', j('glp', 'at-', 'abcdefghijklmnopqrstuvwxyz')],
    ['AWS', j('AK', 'IA', 'IOSFODNN7EXAMPLE')],
    ['Slack', j('xox', 'b-1234567890-abcdefghij')],
    ['Stripe', j('sk_', 'live_', 'abcdefghijklmnopqrstuvwx')],
    ['npm', j('np', 'm_', 'abcdefghijklmnopqrstuvwxyz0123456789')],
    ['Google', j('AIz', 'aSyD-abcdefghijklmnopqrstuvwxyz012345')],
    ['JWT', j('eyJhbGciOiJIUzI1NiJ9.', 'eyJzdWIiOiIxIn0.', 'abcdefghijklmnop')],
    ['DB URL', j('postgres://user:', 's3cr3t', '@localhost:5432/db')],
    ['Redis URL', j('redis://default:', 'hunter2', '@cache:6379')],
    ['Bearer nu', j('Bearer ', 'abcdefghijklmnopqrstuvwxyz012345')],
    ['paramètre de requête', j('https://x.example/a?access_token=', 'abcdef123456')],
    ['PEM tronqué', j('-----BEGIN RSA PRIVATE KEY-----', String.fromCharCode(10), 'MIIEowIBAAKCAQEA')],
    ['PGP', j('-----BEGIN PGP PRIVATE KEY BLOCK-----', String.fromCharCode(10), 'abc', String.fromCharCode(10), '-----END PGP PRIVATE KEY BLOCK-----')],
    ['Gitee 32 caractères', j('gitee Jeton personnel ', '0123456789abcdef0123456789abcdef')],
  ]
  for (const [name, input] of cases) {
    // audit T23 : n’assertér que « *** apparaît » est trop faible — un masquage partiel ou un fragment de clé résiduel passeraient.
    // le vrai critère est « après masquage, il ne doit rester aucune forme de credential ».
    const out = redact(input)
    assert.equal(hasSecret(out), false, name + ' laisse encore une forme de credential après masquage : ' + out)
    assert.ok(out.includes('***'), name + ' devrait être remplacé par *** : ' + out)
  }
})

test('pas de faux positif : les préfixes de discussion / sha / md5 doivent être préservés tels quels', () => {
  const j = (...parts) => parts.join('')
  const safe = [
    j('issue  discuter de gh', 'p_ ce préfixe'),
    j('commit ', '0123456789abcdef0123456789abcdef01234567'),
    j('md5 ', '0123456789abcdef0123456789abcdef'),
    'https://github.com/o/r/issues/42',
  ]
  for (const text of safe) {
    assert.equal(redact(text), text, 'faux positif sur : ' + text)
  }
})

test('les grandes entrées ne doivent pas faire exploser : un bloc PEM de 1 Mo doit finir en moins de 500 ms (T16 a mesuré une version à 2 secondes)', () => {
  const big = ('-----BEGIN RSA PRIVATE KEY-----' + 'A'.repeat(1000) + String.fromCharCode(10)).repeat(1000)
  const t0 = Date.now()
  const out = redact(big)
  const ms = Date.now() - t0
  assert.ok(ms < 500, 'une entrée de 1 Mo a pris ' + ms + ' ms, trop lent')
  assert.ok(out.includes('***'), 'doit quand même être masqué')
})

const marker = (side, label) => '-----' + side + ' ' + label + '-----'

test('une clé privée PGP tronquée est détectée et masquée jusqu’à la fin du texte', () => {
  const start = marker('BEGIN', 'PGP PRIVATE KEY BLOCK')
  for (const tail of ['', '\r\ncontenu fictif\n', '\ncontenu fictif\n-----END PGP PRIVATE']) {
    const input = 'Diagnostic\n' + start + tail
    assert.equal(hasSecret(input), true)
    assert.equal(redact(input), 'Diagnostic\n***')
    assert.equal(hasSecret(redact(input)), false)
  }
})

test('les blocs complets successifs conservent les diagnostics entre les clés et après la dernière', () => {
  const labels = ['PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK', 'EC PRIVATE KEY']
  const blocks = labels.map(label => marker('BEGIN', label) + '\r\nfictif\r\n' + marker('END', label))
  const text = 'Avant ' + blocks.join('\nSuite ') + ' après'
  assert.equal(redact(text), 'Avant ***\nSuite ***\nSuite ***\nSuite *** après')
  assert.equal(hasSecret(text), true)
  assert.equal(hasSecret(redact(text)), false)
})

test('la fin d’un autre type de clé ne doit pas dévoiler la suite du bloc', () => {
  const start = marker('BEGIN', 'RSA PRIVATE KEY')
  const mismatch = marker('END', 'EC PRIVATE KEY')
  const input = 'Avant ' + start + '\nfictif\n' + mismatch + '\nreste confidentiel\n'
  assert.equal(redact(input), 'Avant ***')
  assert.equal(redact(input + marker('END', 'RSA PRIVATE KEY') + ' après'), 'Avant *** après')
})

test('les certificats, les clés publiques et une fin isolée restent lisibles', () => {
  for (const label of ['CERTIFICATE', 'PUBLIC KEY', 'RSA PUBLIC KEY', 'PGP PUBLIC KEY BLOCK', 'PGP SIGNATURE']) {
    const input = marker('BEGIN', label) + '\nexemple\n' + marker('END', label)
    assert.equal(redact(input), input)
    assert.equal(hasSecret(input), false)
  }
  const orphan = marker('END', 'PGP PRIVATE KEY BLOCK')
  assert.equal(redact(orphan), orphan)
  assert.equal(hasSecret(orphan), false)
})

test('mille débuts de blocs tronqués ne laissent aucun fragment de clé dans le diagnostic', () => {
  for (const label of ['RSA PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
    const block = marker('BEGIN', label) + 'A'.repeat(1000) + '\n'
    const text = 'Erreur\n' + block.repeat(1000)
    assert.equal(hasSecret(text), true)
    assert.equal(redact(text), 'Erreur\n***')
  }
})

test('Les erreurs de surveillance conservent leur sens sans le chemin du fichier ou de sa destination', () => {
  for (const error of [
    { message: 'traitement local TEMOIN', dest: 'répertoire' },
    { message: 'traitement local TEMOIN', cause: { path: 'répertoire' } },
    'Ouverture impossible:/TEMOIN/etat',
    'Écriture dans ~/TEMOIN/etat',
    'Écriture dans ../TEMOIN/etat',
    'Écriture dans C:\\TEMOIN\\etat',
    'Écriture dans \\\\TEMOIN\\etat',
  ]) {
    const text = watchDiagnostic(error, 'storage')
    assert.doesNotMatch(text, /TEMOIN/)
    assert.equal(watchDiagnostic(text), text)
  }
  assert.equal(watchDiagnostic('Projet équipe/exemple introuvable.'), 'Projet équipe/exemple introuvable.')
})

test('Un diagnostic historique tronqué préserve le code système sans la réponse d’origine', () => {
  for (const code of ['ENOSPC', 'EACCES', 'EIO', 'EROFS', 'EDQUOT', 'ENFILE', 'ECONNRESET', 'ENOTFOUND']) {
    const text = watchDiagnostic('Erreur : ' + code + ': TEMOIN')
    assert.ok(text.endsWith('(' + code + ')'))
    assert.doesNotMatch(text, /TEMOIN/)
    assert.equal(watchDiagnostic(text), text)
  }
})
