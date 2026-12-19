import test from 'node:test'
import assert from 'node:assert/strict'
import { lintText } from '../lib/index.js'

const baseRule = (id, type, extra = {}) => ({
  id,
  label: id,
  type,
  triggers: ['issue.reply', 'pr.reply', 'pr.handle', 'merge', 'release'],
  message: id + ' détecté',
  ...extra,
})

test('Une réponse conforme passe sans déclencher de règle', () => {
  const result = lintText('Correction de lib/gate.js couverte par un test. À vérifier en 0.10.2.', { rules: [] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
})

test('Une correspondance de sévérité warn figure dans hits sans bloquer la réponse', () => {
  const config = {
    rules: [baseRule('soft', 'contains', { value: 'attention', severity: 'warn' })],
  }
  const result = lintText('Ce point demande votre attention.', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, true)
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].severity, 'warn')
  assert.equal(result.hits[0].message, 'soft détecté')
})

test('Une correspondance de sévérité error donne ok: false et conserve id, label et message', () => {
  const config = { rules: [baseRule('hard', 'contains', { value: 'interdit' })] }
  const result = lintText('Ceci est interdit.', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.hits, [
    { id: 'hard', label: 'hard', severity: 'error', message: 'hard détecté' },
  ])
})

test('La règle contains est sensible à la casse', () => {
  const config = { rules: [baseRule('word', 'contains', { value: 'Token' })] }
  assert.equal(lintText('token en minuscules', config, { trigger: 'issue.reply' }).ok, true)
  assert.equal(lintText('Token avec majuscule', config, { trigger: 'issue.reply' }).ok, false)
})

test('maxLength compte les caractères (chaque caractère chinois compte pour un)', () => {
  const config = { rules: [baseRule('limit', 'maxLength', { value: 4 })] }
  assert.equal(lintText('ravi', config, { trigger: 'issue.reply' }).ok, true)
  assert.equal(lintText('salut', config, { trigger: 'issue.reply' }).ok, false)
})

test('nonEmpty ne s’applique qu’aux déclencheurs configurés', () => {
  const config = { rules: [baseRule('empty', 'nonEmpty', { triggers: ['issue.reply', 'pr.reply'] })] }
  assert.equal(lintText('   ', config, { trigger: 'issue.reply' }).ok, false)
  assert.equal(lintText('', config, { trigger: 'pr.reply' }).ok, false)
  assert.equal(lintText('', config, { trigger: 'merge' }).ok, true)
})

test('foreign-ref : une référence au numéro courant est acceptée, une référence à un autre numéro est rejetée', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  assert.equal(lintText('Le ticket #15 est corrigé.', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('Le ticket #15 est corrigé.', config, { trigger: 'issue.reply', current: '15' }).ok, true)
  assert.equal(lintText('Le ticket #015 est corrigé.', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('Voir aussi #13.', config, { trigger: 'issue.reply', current: 15 }).ok, false)
})

test('foreign-ref : une seule référence différente suffit à bloquer, et les doublons ne comptent qu’une fois', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  const result = lintText('Voir #15, #15, #13.', config, { trigger: 'issue.reply', current: 15 })
  assert.equal(result.ok, false)
  assert.equal(result.hits.length, 1)
})

test('foreign-ref : sans current, la règle est ignorée pour éviter les faux positifs', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  assert.equal(lintText('Voir aussi #13.', config, { trigger: 'issue.reply' }).ok, true)
})

test('foreign-ref : quand pattern n’a pas de groupe de capture, la comparaison porte sur le numéro correspondant au motif entier', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#\\d+' })] }
  assert.equal(lintText('Le ticket #15.', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('Voir aussi #13.', config, { trigger: 'issue.reply', current: 15 }).ok, false)
})

test('Les règles sont filtrées par triggers : merge ignore celles réservées à issue.reply', () => {
  const config = { rules: [baseRule('reply-only', 'contains', { value: 'x', triggers: ['issue.reply'] })] }
  assert.equal(lintText('x', config, { trigger: 'merge' }).ok, true)
  assert.equal(lintText('x', config, { trigger: 'issue.reply' }).ok, false)
})

test('Une valeur inconnue de trigger provoque une erreur au lieu de laisser passer la réponse en silence', () => {
  assert.throws(
    () => lintText('x', { rules: [] }, { trigger: 'push' }),
    /Le déclencheur doit appartenir/,
  )
})

test('Un texte vide est contrôlé avec issue.reply par défaut', () => {
  const config = { rules: [baseRule('empty', 'nonEmpty', { triggers: ['issue.reply'] })] }
  const result = lintText('', config)
  assert.equal(result.ok, false)
  assert.equal(result.hits[0].id, 'empty')
})
