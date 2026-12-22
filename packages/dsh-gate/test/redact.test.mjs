import test from 'node:test'
import assert from 'node:assert/strict'
import { hasSecret, redact } from '@mycf711/dsh-gate/redact'
import { semanticReview } from '@mycf711/dsh-gate/semantic'

const marker = (side, label) => '-----' + side + ' ' + label + '-----'
const pgp = 'PGP PRIVATE KEY BLOCK'
const rsa = 'RSA PRIVATE KEY'
const truncated = marker('BEGIN', pgp) + '\ncontenu fictif\n'
const config = {
  semantic: { enabled: true, model: 'simulation', baseURL: 'https://modele.invalid', maxInputChars: 200 },
}

test('mille ouvertures de clé privée PEM ou PGP sans fermeture ne laissent aucun fragment', () => {
  for (const label of [rsa, pgp]) {
    const input = 'Avant ' + (marker('BEGIN', label) + 'A'.repeat(1000) + '\n').repeat(1000)
    assert.equal(hasSecret(input), true)
    assert.equal(redact(input), 'Avant ***')
    assert.equal(hasSecret(redact(input)), false)
  }
})

test('seule une fermeture du même type rend la suite du diagnostic visible', () => {
  const block = marker('BEGIN', rsa) + '\n' + marker('END', 'EC PRIVATE KEY') + '\ncontenu fictif\n'
  assert.equal(redact(block), '***')
  const complete = block + marker('END', rsa) + ' suite ' + truncated + marker('END', pgp)
  assert.equal(redact(complete + ' fin'), '*** suite *** fin')
})

test('les certificats et les clés publiques restent lisibles', () => {
  for (const label of ['CERTIFICATE', 'PUBLIC KEY', 'PGP PUBLIC KEY BLOCK']) {
    const text = marker('BEGIN', label) + '\ncontenu public\n' + marker('END', label)
    assert.equal(redact(text), text)
    assert.equal(hasSecret(text), false)
  }
})

test('la revue masque le texte avant la limite de taille et les motifs renvoyés par le modèle', async () => {
  const sent = []
  const result = await semanticReview('Avant ' + truncated + 'A'.repeat(500), config, {
    trigger: 'merge',
    fetchImpl: async (url, options) => {
      sent.push(JSON.parse(options.body).messages.find(message => message.role === 'user').content)
      const content = JSON.stringify({ pass: false, issues: [{ rule: 'scope', reason: 'Retour ' + truncated }] })
      return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) }
    },
  })
  assert.deepEqual(sent, ['Avant ***'])
  assert.deepEqual(result.hits.map(hit => hit.message), ['Retour ***'])
})

test('un échec du modèle ne divulgue pas un bloc PGP tronqué dans les deux avertissements', async () => {
  const result = await semanticReview('Texte ordinaire', config, {
    trigger: 'release',
    locale: 'fr',
    fetchImpl: async () => { throw new Error('Retour ' + truncated) },
  })
  assert.equal(result.warning, 'Revue indisponible. Le contrôle a laissé passer le texte. Le service de modèles est injoignable.')
  assert.doesNotMatch(result.warning, /Retour|PGP/)
  assert.equal(result.displayWarning, result.warning)
})
