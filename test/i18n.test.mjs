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
  items: '#7 Réparer la connexion',
  goal: 'Corriger et répondre',
  numbers: '#7',
  note: 'Corrigé',
  ticketId: 'ticket:github:acme/widget#7',
  body: 'Un avis',
  reason: 'Reprise autorisée',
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
    assert.equal(error.message, 'Variables manquantes dans le modèle « wake » (repo, goal, extra).')
    return true
  })
  assert.throws(() => interpolate('{value}', { value: null }), MissingTemplateVariableError)
  assert.throws(() => interpolate('{value}', []), /valeurs du modèle doivent être fournies dans un objet/)
})

test('i18n : les quatre modèles par défaut résolvent toutes les variables et l’ancien code zh donne le français', () => {
  const translator = createI18n(createPromptConfig())
  for (const language of ['zh', 'en', 'fr']) {
    for (const key of PROMPT_KEYS) {
      const rendered = translator.t(key, VALUES, language)
      assert.ok(rendered.length > 0)
      assert.doesNotMatch(rendered, /\p{Script=Han}/u)
      if (language === 'zh') assert.equal(rendered, translator.t(key, VALUES, 'fr'))
      assert.doesNotMatch(rendered, /\{[A-Za-z][A-Za-z0-9_]*\}/, `${language}.${key}`)
      assert.ok(rendered.includes(VALUES.repo) || key === 'outbox' || key === 'resume')
    }
  }
  assert.equal(translator.t('wake', VALUES), translator.t('wake', VALUES, 'fr'))
  assert.match(translator.t('wake', VALUES, 'en'), /SuperAgent/)
  assert.match(translator.t('wake', VALUES, 'fr'), /SuperAgent/)
  assert.deepEqual(SUPPORTED_LANGUAGES, ['zh', 'en', 'fr'])
})

test('i18n : les anciennes langues se replient sur fr et indiquent la langue réelle', () => {
  const translator = createI18n({
    zh: { onlyZh: 'Historique {value}', shared: 'Historique' },
    fr: { fr: 'Français {value}' },
    en: { onlyEn: 'English {value}', shared: 'English' },
  })
  assert.equal(translator.t('fr', { value: 7 }, 'zh'), 'Français 7')
  assert.equal(translator.t('fr', { value: 8 }, 'en'), 'Français 8')
  assert.deepEqual(translator.resolve('fr', 'zh'), {
    key: 'fr', language: 'fr', fallback: true, text: 'Français {value}',
  })
  assert.equal(translator.resolve('shared', 'en').fallback, false)
  assert.equal(translator.t('onlyZh', { value: 0 }, 'zh-CN'), 'Historique 0')
})

test('i18n : normalisation des étiquettes de langue (fr compris), requête inconnue retombant sur fr, clé manquante et repli désactivé échouent explicitement', () => {
  assert.equal(DEFAULT_LANGUAGE, 'fr')
  assert.equal(normalizeLanguage('zh-Hans-CN'), 'zh')
  assert.equal(normalizeLanguage('EN_us'), 'en')
  assert.equal(normalizeLanguage('fr-FR'), 'fr')
  assert.equal(normalizeLanguage('fr_CA'), 'fr')
  assert.equal(normalizeLanguage('de-DE'), 'fr')

  const translator = createI18n({ zh: { hello: 'Ancien modèle' }, en: { hello: 'Hello' } })
  // demande fr mais catalogue sans fr : retombe sur en (otherLanguage(fr)=en), pas sur zh.
  assert.equal(translator.t('hello', {}, 'fr-FR'), 'Hello')
  // une langue inconnue suit le même repli que fr.
  assert.equal(translator.t('hello', {}, 'de-DE'), 'Hello')
  assert.throws(() => translator.t('absent'), TemplateNotFoundError)
  const strict = createI18n({ zh: { hello: 'Ancien modèle' }, en: {} }, { fallbackLanguage: false })
  assert.throws(() => strict.t('hello', {}, 'en'), (error) => {
    assert.ok(error instanceof TemplateNotFoundError)
    assert.deepEqual(error.languages, ['en'])
    assert.equal(error.message, 'Modèle « hello » introuvable après vérification (en).')
    return true
  })
})

test('i18n : withOverrides est immuable, modifier le catalogue de l’extérieur après coup ne pollue pas le translator', () => {
  const catalogs = { fr: { wake: 'Initial {value}' }, en: { wake: 'Original {value}' } }
  const base = createI18n(catalogs)
  const changed = base.withOverrides({ fr: { wake: 'Nouveau {value}', ack: 'Reçu {value}' } })
  catalogs.fr.wake = 'Modification externe {value}'

  assert.equal(base.t('wake', { value: 1 }), 'Initial 1')
  assert.equal(changed.t('wake', { value: 1 }), 'Nouveau 1')
  assert.equal(changed.t('wake', { value: 1 }, 'en'), 'Original 1')
  assert.equal(changed.t('ack', { value: 2 }, 'en'), 'Reçu 2')
  assert.notStrictEqual(changed, base)
  assert.ok(Object.isFrozen(base) && Object.isFrozen(base.catalogs) && Object.isFrozen(base.catalogs.fr))
  assert.equal(DEFAULT_PROMPTS.zh.ack.includes('{numbers}'), true)
})

test('i18n : les modèles remplacés subissent aussi la vérification stricte des paramètres manquants, sans laisser de placeholder au modèle', () => {
  const translator = createI18n(createPromptConfig({ fr: { wake: '{repo} - {items} - {goal}' } }))
  assert.throws(() => translator.t('wake', { repo: 'o/r', items: '#1' }), (error) => {
    assert.ok(error instanceof MissingTemplateVariableError)
    assert.deepEqual(error.missing, ['goal'])
    assert.equal(error.message, 'Variable manquante dans le modèle « wake » (goal).')
    assert.equal(error.key, 'wake')
    assert.equal(error.language, 'fr')
    return true
  })
})

test('i18n : fr avec clé manquante retombe sur en ; un modèle fr avec paramètre manquant lève une erreur avec language=fr', () => {
  const translator = createI18n({
    fr: { onlyFr: 'Bonjour {value}', shared: 'Français' },
    en: { onlyEn: 'English {value}', shared: 'English' },
    zh: { shared: 'Historique' },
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
    assert.equal(error.message, 'Modèle « absent » introuvable après vérification (fr, en).')
    return true
  })
})

test('i18n : catalogue invalide, texte vide et langue inconnue du catalogue sont tous refusés', () => {
  assert.throws(() => createI18n([]), /catalogues de traduction doivent être fournis dans un objet/)
  assert.throws(() => createI18n({ de: { hello: 'Hallo' } }), /langue « de » n’est pas prise en charge pour le catalogue\. Choisissez parmi zh, en, fr/)
  assert.equal(createI18n({ fr: { hello: 'bonjour' } }).t('hello', {}, 'fr'), 'bonjour')
  assert.throws(() => createI18n({ zh: [] }), /catalogs\.zh doit être un objet/)
  assert.throws(() => createI18n({ zh: { hello: '' } }), /modèle zh\.hello doit être une chaîne de caractères non vide/)
  assert.throws(() => createI18n({ zh: { '': 'bad' } }), /clé du modèle doit être une chaîne de caractères non vide/)
  assert.throws(() => createI18n({ fr: { hello: 'Bonjour' } }).t('hello', null), /valeurs du modèle doivent être fournies dans un objet/)
})
