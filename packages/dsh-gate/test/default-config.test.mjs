import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_GATE_PATH,
  TRIGGERS,
  lintText,
  loadGateConfig,
  normalizeConfig,
  validateConfig,
} from '../lib/index.js'
import { tempDir } from '../test-support/helpers.mjs'

const raw = JSON.parse(readFileSync(new URL('../gates/default.json', import.meta.url), 'utf8'))
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('Le JSON des règles par défaut est valide ; le nom, la version et le champ bin du paquet concordent', () => {
  assert.equal(raw.version, 1)
  assert.equal(raw.name, 'default')
  assert.equal(pkg.name, '@mycf711/dsh-gate')
  assert.equal(pkg.version, '0.1.5')
  assert.equal(pkg.bin['dsh-gate'], 'bin/gate.mjs')
  assert.ok(pkg.files.includes('gates/'), 'files doit inclure gates/')
  assert.ok(pkg.files.includes('lib/'), 'files doit inclure lib/')
  assert.ok(pkg.files.includes('bin/'), 'files doit inclure bin/')
})

test('Les règles par défaut sont au nombre de 10, ont des id uniques et passent toutes validateConfig', () => {
  assert.equal(raw.rules.length, 10)
  assert.equal(new Set(raw.rules.map((rule) => rule.id)).size, 10)
  const checked = validateConfig(raw)
  assert.equal(checked.ok, true)
  assert.equal(checked.config.rules.length, 10)
})

test('Les règles par défaut couvrent les cinq déclencheurs', () => {
  const triggers = new Set(raw.rules.flatMap((rule) => rule.triggers))
  assert.deepEqual([...triggers].sort(), [...TRIGGERS].sort())
})

test('La relecture sémantique est désactivée par défaut, en mode warn', () => {
  assert.equal(raw.semantic.enabled, false)
  assert.equal(raw.semantic.mode, 'warn')
  assert.ok(raw.semantic.baseURL.startsWith('http://'))
  assert.ok(raw.semantic.model.length > 0)
})

test('Chacune des 10 règles par défaut détecte effectivement un cas à bloquer', () => {
  const samples = {
    secret: 'ghp_' + 'a'.repeat(30),
    'abs-path': '见 D:\\主工作区\\x.js',
    'runtime-version': 'runningVersion: 0.10.2',
    'local-machine': '本机已复现',
    'background-job': '后台任务 bash-12345678 还在跑',
    'internal-id': '见 n9641',
    'foreign-ref': '另见 #13',
    'unpublished-promise': '计划 0.10.5 修复',
    destructive: '建议直接删除分支',
    empty: '   ',
  }
  for (const [id, text] of Object.entries(samples)) {
    const result = lintText(text, raw, { trigger: 'issue.reply', current: 15 })
    assert.ok(result.hits.some((hit) => hit.id === id), id + ' : aucune détection pour le texte suivant : ' + text)
    assert.equal(result.ok, false, id + ' : la règle aurait dû bloquer ce texte : ' + text)
  }
})

test('Les URL ordinaires ne sont pas prises pour des chemins locaux ni des identifiants internes', () => {
  const text = '参考 https://example.com/a/b 与 http://127.0.0.1:3425/v1/models。'
  const result = lintText(text, raw, { trigger: 'issue.reply', current: 15 })
  assert.deepEqual(result.hits, [])
  assert.equal(result.ok, true)
})

test('Seule la couche par défaut est chargée lorsque le dépôt et le répertoire utilisateur sont vides', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.sources.map((source) => source.name), ['default'])
  assert.equal(loaded.config.rules.length, 10)
  assert.deepEqual(loaded.errors, [])
  assert.equal(loaded.sources[0].path, DEFAULT_GATE_PATH)
})

test('normalizeConfig écarte silencieusement les règles invalides et conserve les règles valides', () => {
  const config = normalizeConfig({
    name: ' custom ',
    rules: [
      { id: 'ok', type: 'contains', value: 'x', triggers: ['issue.reply'], message: 'ok' },
      { id: 'Bad', type: 'contains', value: 'x' },
      { id: 'bad-regex', type: 'regex', pattern: '(' },
      { id: 'bad-type', type: 'nope' },
      { id: 'bad-trigger', type: 'contains', value: 'x', triggers: ['nope'] },
      null,
    ],
  })
  assert.equal(config.name, 'custom')
  assert.deepEqual(config.rules.map((rule) => rule.id), ['ok'])
  assert.equal(config.semantic, undefined)
})

test('Une règle sans triggers ne s’applique par défaut qu’aux déclencheurs de réponse', () => {
  const config = {
    version: 1,
    rules: [{ id: 'custom', label: '自定义', type: 'contains', value: '禁止词', message: '命中' }],
  }
  assert.equal(lintText('这里有禁止词', config, { trigger: 'issue.reply' }).ok, false)
  assert.equal(lintText('这里有禁止词', config, { trigger: 'merge' }).ok, true)
})

test('Des règles invalides ne provoquent pas un blocage systématique', () => {
  const config = normalizeConfig({
    rules: [
      { id: 'empty-contains', type: 'contains', value: '', triggers: ['issue.reply'] },
      { id: 'bad-max', type: 'maxLength', value: 0, triggers: ['issue.reply'] },
      { id: 'ok-rule', type: 'contains', value: 'x', triggers: ['issue.reply'], message: 'ok' },
    ],
  })
  assert.deepEqual(config.rules.map((rule) => rule.id), ['ok-rule'])
  assert.equal(lintText('随便写点什么', config, { trigger: 'issue.reply' }).ok, true)
})

test('Le chemin des règles par défaut pointe vers gates/default.json dans le paquet', () => {
  assert.ok(DEFAULT_GATE_PATH.endsWith(join('gates', 'default.json')))
})
