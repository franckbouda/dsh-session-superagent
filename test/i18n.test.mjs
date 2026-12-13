import assert from 'node:assert/strict'
import test from 'node:test'

import { createPromptConfig, DEFAULT_PROMPTS, PROMPT_KEYS } from '../lib/rooms/prompt-config.js'
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  MissingTemplateVariableError,
  TemplateNotFoundError,
  normalizeLanguage,
  templateVariables,
  interpolate,
  createI18n,
} from '../lib/rooms/i18n.js'

const VALUES = Object.freeze({
  repo: 'acme/widget',
  items: '#7 修复登录',
  goal: '完成修复并回写',
  numbers: '#7',
  note: '已修复',
  ticketId: 'ticket:github:acme/widget#7',
  body: '评论正文',
  reason: '人工确认继续',
})

test('i18n : l’interpolation stricte accepte les variables répétées et 0/false/chaîne vide, sans réécrire les paramètres', () => {
  const values = { name: 'Ada', zero: 0, disabled: false, empty: '' }
  const snapshot = { ...values }
  assert.equal(
    interpolate('{name}/{name}/{zero}/{disabled}/{empty}', values),
    'Ada/Ada/0/false/',
  )
  assert.deepEqual(values, snapshot)
  assert.deepEqual(templateVariables('{name}/{name}/{zero}'), ['name', 'zero'])
})

test('i18n : paramètres manquants, null/undefined et propriétés héritées lèvent tous une erreur structurée', () => {
  const inherited = Object.create({ repo: 'not-own' })
  inherited.items = 'item'
  inherited.goal = undefined
  assert.throws(() => interpolate('{repo}:{items}:{goal}:{extra}', inherited, {
    key: 'wake', language: 'zh',
  }), (error) => {
    assert.ok(error instanceof MissingTemplateVariableError)
    assert.equal(error.code, 'I18N_VARIABLES_MISSING')
    assert.deepEqual(error.missing, ['repo', 'goal', 'extra'])
    assert.equal(error.key, 'wake')
    assert.equal(error.language, 'zh')
    assert.match(error.message, /repo, goal, extra/)
    return true
  })
  assert.throws(() => interpolate('{value}', { value: null }), MissingTemplateVariableError)
  assert.throws(() => interpolate('{value}', []), /object/)
})

test('i18n : les quatre vrais modèles par défaut rendent complètement en zh/en/fr', () => {
  const translator = createI18n(createPromptConfig())
  for (const language of ['zh', 'en', 'fr']) {
    for (const key of PROMPT_KEYS) {
      const rendered = translator.t(key, VALUES, language)
      assert.ok(rendered.length > 0)
      assert.doesNotMatch(rendered, /\{[A-Za-z][A-Za-z0-9_]*\}/, `${language}.${key}`)
      assert.ok(rendered.includes(VALUES.repo) || key === 'outbox' || key === 'resume')
    }
  }
  assert.match(translator.t('wake', VALUES, 'zh'), /主理鱼/)
  assert.match(translator.t('wake', VALUES, 'en'), /Superagent/)
  assert.match(translator.t('wake', VALUES, 'fr'), /Superagent/)
  assert.deepEqual(SUPPORTED_LANGUAGES, ['zh', 'en', 'fr'])
})

test('i18n : zh avec clé manquante retombe sur en, en avec clé manquante retombe sur zh, et marque la langue réelle', () => {
  const translator = createI18n({
    zh: { onlyZh: '中文 {value}', shared: '中文' },
    en: { onlyEn: 'English {value}', shared: 'English' },
  })
  assert.equal(translator.t('onlyEn', { value: 7 }, 'zh'), 'English 7')
  assert.equal(translator.t('onlyZh', { value: 8 }, 'en'), '中文 8')
  assert.deepEqual(translator.resolve('onlyEn', 'zh'), {
    key: 'onlyEn', language: 'en', fallback: true, text: 'English {value}',
  })
  assert.equal(translator.resolve('shared', 'en').fallback, false)
  assert.equal(translator.t('onlyZh', { value: 0 }, 'zh-CN'), '中文 0')
})

test('i18n : normalisation des étiquettes de langue (fr compris), requête inconnue retombant sur zh, clé manquante et repli désactivé échouent explicitement', () => {
  assert.equal(DEFAULT_LANGUAGE, 'zh')
  assert.equal(normalizeLanguage('zh-Hans-CN'), 'zh')
  assert.equal(normalizeLanguage('EN_us'), 'en')
  assert.equal(normalizeLanguage('fr-FR'), 'fr')
  assert.equal(normalizeLanguage('fr_CA'), 'fr')
  assert.equal(normalizeLanguage('de-DE'), 'zh')

  const translator = createI18n({ zh: { hello: '你好' }, en: { hello: 'Hello' } })
  // demande fr mais catalogue sans fr : retombe sur en (otherLanguage(fr)=en), pas sur zh.
  assert.equal(translator.t('hello', {}, 'fr-FR'), 'Hello')
  // une langue vraiment inconnue retombe toujours sur zh.
  assert.equal(translator.t('hello', {}, 'de-DE'), '你好')
  assert.throws(() => translator.t('absent'), TemplateNotFoundError)
  const strict = createI18n({ zh: { hello: '你好' }, en: {} }, { fallbackLanguage: false })
  assert.throws(() => strict.t('hello', {}, 'en'), (error) => {
    assert.ok(error instanceof TemplateNotFoundError)
    assert.deepEqual(error.languages, ['en'])
    return true
  })
})

test('i18n : withOverrides est immuable, modifier le catalogue de l’extérieur après coup ne pollue pas le translator', () => {
  const catalogs = { zh: { wake: '原 {value}' }, en: { wake: 'Original {value}' } }
  const base = createI18n(catalogs)
  const changed = base.withOverrides({ zh: { wake: '新 {value}', ack: '回执 {value}' } })
  catalogs.zh.wake = '外部篡改 {value}'

  assert.equal(base.t('wake', { value: 1 }), '原 1')
  assert.equal(changed.t('wake', { value: 1 }), '新 1')
  assert.equal(changed.t('wake', { value: 1 }, 'en'), 'Original 1')
  assert.equal(changed.t('ack', { value: 2 }, 'en'), '回执 2')
  assert.notStrictEqual(changed, base)
  assert.ok(Object.isFrozen(base) && Object.isFrozen(base.catalogs) && Object.isFrozen(base.catalogs.zh))
  assert.equal(DEFAULT_PROMPTS.zh.ack.includes('{numbers}'), true)
})

test('i18n : les modèles remplacés subissent aussi la vérification stricte des paramètres manquants, sans laisser de placeholder au modèle', () => {
  const translator = createI18n(createPromptConfig({ zh: { wake: '{repo}：{items}：{goal}' } }))
  assert.throws(() => translator.t('wake', { repo: 'o/r', items: '#1' }), (error) => {
    assert.ok(error instanceof MissingTemplateVariableError)
    assert.deepEqual(error.missing, ['goal'])
    assert.equal(error.key, 'wake')
    assert.equal(error.language, 'zh')
    return true
  })
})

test('i18n : fr avec clé manquante retombe sur en ; un modèle fr avec paramètre manquant lève une erreur avec language=fr', () => {
  const translator = createI18n({
    fr: { onlyFr: 'Bonjour {value}', shared: 'Français' },
    en: { onlyEn: 'English {value}', shared: 'English' },
    zh: { shared: '中文' },
  })
  assert.equal(translator.t('onlyFr', { value: 7 }, 'fr'), 'Bonjour 7')
  assert.equal(translator.t('onlyEn', { value: 8 }, 'fr'), 'English 8')
  assert.equal(translator.t('shared', {}, 'fr'), 'Français')
  assert.deepEqual(translator.resolve('onlyEn', 'fr'), {
    key: 'onlyEn', language: 'en', fallback: true, text: 'English {value}',
  })
  assert.throws(() => translator.t('onlyFr', {}, 'fr'), (error) => {
    assert.ok(error instanceof MissingTemplateVariableError)
    assert.deepEqual(error.missing, ['value'])
    assert.equal(error.key, 'onlyFr')
    assert.equal(error.language, 'fr')
    return true
  })
  // clé manquante en fr comme en en → TemplateNotFoundError, la chaîne de résolution est [fr, en].
  assert.throws(() => translator.t('absent', {}, 'fr'), (error) => {
    assert.ok(error instanceof TemplateNotFoundError)
    assert.deepEqual(error.languages, ['fr', 'en'])
    return true
  })
})

test('i18n : catalogue invalide, texte vide et langue inconnue du catalogue sont tous refusés', () => {
  assert.throws(() => createI18n([]), /object/)
  assert.throws(() => createI18n({ de: { hello: 'Hallo' } }), /language/)
  assert.equal(createI18n({ fr: { hello: 'bonjour' } }).t('hello', {}, 'fr'), 'bonjour')
  assert.throws(() => createI18n({ zh: [] }), /object/)
  assert.throws(() => createI18n({ zh: { hello: '' } }), /non-empty/)
  assert.throws(() => createI18n({ zh: { '': 'bad' } }), /key/)
  assert.throws(() => createI18n({ zh: { hello: '你好' } }).t('hello', null), /object/)
})
