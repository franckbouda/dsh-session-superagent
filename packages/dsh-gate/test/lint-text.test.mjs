import test from 'node:test'
import assert from 'node:assert/strict'
import { lintText } from '../lib/index.js'

const baseRule = (id, type, extra = {}) => ({
  id,
  label: id,
  type,
  triggers: ['issue.reply', 'pr.reply', 'pr.handle', 'merge', 'release'],
  message: id + ' 命中',
  ...extra,
})

test('Une réponse conforme passe sans déclencher de règle', () => {
  const result = lintText('已修复：更新 lib/gate.js 并补测试，0.10.2 可验证。', { rules: [] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
})

test('Une correspondance de sévérité warn figure dans hits sans bloquer la réponse', () => {
  const config = {
    rules: [baseRule('soft', 'contains', { value: '注意', severity: 'warn' })],
  }
  const result = lintText('这里需要注意事项。', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, true)
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].severity, 'warn')
  assert.equal(result.hits[0].message, 'soft 命中')
})

test('Une correspondance de sévérité error donne ok: false et conserve id, label et message', () => {
  const config = { rules: [baseRule('hard', 'contains', { value: '禁止' })] }
  const result = lintText('这是禁止项。', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.hits, [
    { id: 'hard', label: 'hard', severity: 'error', message: 'hard 命中' },
  ])
})

test('La règle contains est sensible à la casse', () => {
  const config = { rules: [baseRule('word', 'contains', { value: 'Token' })] }
  assert.equal(lintText('token 小写', config, { trigger: 'issue.reply' }).ok, true)
  assert.equal(lintText('Token 大写', config, { trigger: 'issue.reply' }).ok, false)
})

test('maxLength compte les caractères (chaque caractère chinois compte pour un)', () => {
  const config = { rules: [baseRule('limit', 'maxLength', { value: 4 })] }
  assert.equal(lintText('你好世界', config, { trigger: 'issue.reply' }).ok, true)
  assert.equal(lintText('你好世界啊', config, { trigger: 'issue.reply' }).ok, false)
})

test('nonEmpty ne s’applique qu’aux déclencheurs configurés', () => {
  const config = { rules: [baseRule('empty', 'nonEmpty', { triggers: ['issue.reply', 'pr.reply'] })] }
  assert.equal(lintText('   ', config, { trigger: 'issue.reply' }).ok, false)
  assert.equal(lintText('', config, { trigger: 'pr.reply' }).ok, false)
  assert.equal(lintText('', config, { trigger: 'merge' }).ok, true)
})

test('foreign-ref : une référence au numéro courant est acceptée, une référence à un autre numéro est rejetée', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  assert.equal(lintText('本 issue #15 已修复。', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('本 issue #15 已修复。', config, { trigger: 'issue.reply', current: '15' }).ok, true)
  assert.equal(lintText('本 issue #015 已修复。', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('另见 #13。', config, { trigger: 'issue.reply', current: 15 }).ok, false)
})

test('foreign-ref : une seule référence différente suffit à bloquer, et les doublons ne comptent qu’une fois', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  const result = lintText('见 #15、#15、#13。', config, { trigger: 'issue.reply', current: 15 })
  assert.equal(result.ok, false)
  assert.equal(result.hits.length, 1)
})

test('foreign-ref : sans current, la règle est ignorée pour éviter les faux positifs', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#(\\d+)' })] }
  assert.equal(lintText('另见 #13。', config, { trigger: 'issue.reply' }).ok, true)
})

test('foreign-ref : quand pattern n’a pas de groupe de capture, la comparaison porte sur le numéro correspondant au motif entier', () => {
  const config = { rules: [baseRule('foreign-ref', 'foreign-ref', { pattern: '#\\d+' })] }
  assert.equal(lintText('本 issue #15。', config, { trigger: 'issue.reply', current: 15 }).ok, true)
  assert.equal(lintText('另见 #13。', config, { trigger: 'issue.reply', current: 15 }).ok, false)
})

test('Les règles sont filtrées par triggers : merge ignore celles réservées à issue.reply', () => {
  const config = { rules: [baseRule('reply-only', 'contains', { value: 'x', triggers: ['issue.reply'] })] }
  assert.equal(lintText('x', config, { trigger: 'merge' }).ok, true)
  assert.equal(lintText('x', config, { trigger: 'issue.reply' }).ok, false)
})

test('Une valeur inconnue de trigger provoque une erreur au lieu de laisser passer la réponse en silence', () => {
  assert.throws(
    () => lintText('x', { rules: [] }, { trigger: 'push' }),
    /trigger 必须是/,
  )
})

test('Un texte vide est contrôlé avec issue.reply par défaut', () => {
  const config = { rules: [baseRule('empty', 'nonEmpty', { triggers: ['issue.reply'] })] }
  const result = lintText('', config)
  assert.equal(result.ok, false)
  assert.equal(result.hits[0].id, 'empty')
})
