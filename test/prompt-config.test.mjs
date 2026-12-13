import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROMPT_KEYS,
  PROMPT_LANGUAGES,
  DEFAULT_PROMPTS,
  createPromptConfig,
  setPromptOverride,
  clearPromptOverride,
} from '../lib/rooms/prompt-config.js'

function variables(template) {
  return [...new Set([...template.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((match) => match[1]))].sort()
}

test('Salle des consignes : uniquement quatre modèles mono-session wake/ack/outbox/resume, variables identiques en zh/en/fr', () => {
  assert.deepEqual(PROMPT_KEYS, ['wake', 'ack', 'outbox', 'resume'])
  assert.deepEqual(PROMPT_LANGUAGES, ['zh', 'en', 'fr'])
  for (const language of PROMPT_LANGUAGES) {
    assert.deepEqual(Object.keys(DEFAULT_PROMPTS[language]).sort(), [...PROMPT_KEYS].sort())
    assert.ok(Object.isFrozen(DEFAULT_PROMPTS[language]))
  }
  assert.ok(Object.isFrozen(DEFAULT_PROMPTS))
  for (const key of PROMPT_KEYS) {
    assert.deepEqual(variables(DEFAULT_PROMPTS.zh[key]), variables(DEFAULT_PROMPTS.en[key]), key)
    assert.deepEqual(variables(DEFAULT_PROMPTS.zh[key]), variables(DEFAULT_PROMPTS.fr[key]), key)
  }
  const all = PROMPT_LANGUAGES.flatMap((language) => PROMPT_KEYS.map((key) => DEFAULT_PROMPTS[language][key])).join('\n')
  assert.doesNotMatch(all, /orchestrator|worker pool|团队多角色|多智能体角色/i)
})

test('Salle des consignes : le recouvrement partiel retombe sur le défaut ; modifier les overrides après coup n’affecte pas la config', () => {
  const overrides = { zh: { wake: '自定义 {repo}：{items}；{goal}' } }
  const config = createPromptConfig(overrides)
  overrides.zh.wake = '事后篡改 {repo}'
  overrides.en = { ack: '事后新增 {numbers}' }

  assert.equal(config.zh.wake, '自定义 {repo}：{items}；{goal}')
  assert.equal(config.zh.ack, DEFAULT_PROMPTS.zh.ack)
  assert.equal(config.en.wake, DEFAULT_PROMPTS.en.wake)
  assert.equal(config.en.ack, DEFAULT_PROMPTS.en.ack)
  assert.notStrictEqual(config, DEFAULT_PROMPTS)
  assert.notStrictEqual(config.zh, DEFAULT_PROMPTS.zh)
  assert.ok(Object.isFrozen(config.zh))
})

test('Salle des consignes : setPromptOverride est immuable et ne modifie que la langue et la clé indiquées', () => {
  const original = createPromptConfig()
  const next = setPromptOverride(original, 'resume', 'en', 'Resume {ticketId}: {reason}')

  assert.equal(next.en.resume, 'Resume {ticketId}: {reason}')
  assert.equal(next.zh.resume, DEFAULT_PROMPTS.zh.resume)
  assert.equal(next.en.wake, DEFAULT_PROMPTS.en.wake)
  assert.equal(original.en.resume, DEFAULT_PROMPTS.en.resume)
  assert.equal(DEFAULT_PROMPTS.en.resume.includes('Human resume requested'), true)
  assert.notStrictEqual(next, original)
  assert.notStrictEqual(next.en, original.en)
  assert.ok(Object.isFrozen(next) && Object.isFrozen(next.en))
})

test('Salle des consignes : les recouvrements successifs n’effacent pas les autres clés ; après suppression, retour exact au défaut', () => {
  const first = setPromptOverride(createPromptConfig(), 'ack', 'zh', '完成 {repo} {numbers}：{note}')
  const second = setPromptOverride(first, 'outbox', 'zh', '发送 {ticketId}：{body}')
  const cleared = clearPromptOverride(second, 'ack', 'zh')

  assert.equal(second.zh.ack, '完成 {repo} {numbers}：{note}')
  assert.equal(second.zh.outbox, '发送 {ticketId}：{body}')
  assert.equal(cleared.zh.ack, DEFAULT_PROMPTS.zh.ack)
  assert.equal(cleared.zh.outbox, '发送 {ticketId}：{body}')
  assert.equal(first.zh.outbox, DEFAULT_PROMPTS.zh.outbox)
  assert.deepEqual(clearPromptOverride(second, 'ack', 'zh'), cleared, 'La suppression répétée donne le même résultat')
})

test('Salle des consignes : l’objet par défaut est gelé ; une action de recouvrement ne peut pas polluer le défaut en retour', () => {
  assert.throws(() => { DEFAULT_PROMPTS.zh.wake = '污染' }, TypeError)
  assert.throws(() => { DEFAULT_PROMPTS.en.extra = '污染' }, TypeError)
  const custom = createPromptConfig({ en: { wake: 'Custom {repo} {items} {goal}' } })
  assert.throws(() => { custom.en.wake = '污染' }, TypeError)
  assert.equal(DEFAULT_PROMPTS.en.wake.includes('[Superagent]'), true)
})

test('Salle des consignes : clés inconnues, langues inconnues, modèles vides et entrées non-objets sont tous explicitement refusés', () => {
  assert.throws(() => createPromptConfig({ de: { wake: 'bonjour' } }), /language/)
  assert.throws(() => createPromptConfig({ zh: { orchestrator: 'bad' } }), /unknown prompt/)
  assert.throws(() => createPromptConfig({ zh: { wake: '  ' } }), /non-empty/)
  assert.throws(() => createPromptConfig([]), /object/)
  assert.throws(() => createPromptConfig({ zh: [] }), /object/)
  assert.throws(() => setPromptOverride(createPromptConfig(), 'worker', 'zh', 'bad'), /unknown prompt/)
  assert.throws(() => setPromptOverride(createPromptConfig(), 'wake', 'de', 'bad'), /language/)
  assert.throws(() => clearPromptOverride(createPromptConfig(), 'wake', 'de'), /language/)
})

test('Salle des consignes : le répertoire fr est complet, avec recouvrement partiel, pose et suppression', () => {
  const base = createPromptConfig()
  assert.deepEqual(Object.keys(base.fr).sort(), [...PROMPT_KEYS].sort())
  assert.equal(base.fr.wake, DEFAULT_PROMPTS.fr.wake)
  const over = createPromptConfig({ fr: { wake: 'Salut {repo} : {items} ; {goal}' } })
  assert.equal(over.fr.wake, 'Salut {repo} : {items} ; {goal}')
  assert.equal(over.fr.ack, DEFAULT_PROMPTS.fr.ack)
  const set = setPromptOverride(base, 'ack', 'fr', 'Traité {repo} {numbers} : {note}')
  assert.equal(set.fr.ack, 'Traité {repo} {numbers} : {note}')
  assert.equal(set.fr.wake, DEFAULT_PROMPTS.fr.wake)
  const cleared = clearPromptOverride(set, 'ack', 'fr')
  assert.equal(cleared.fr.ack, DEFAULT_PROMPTS.fr.ack)
  assert.ok(Object.isFrozen(base.fr) && Object.isFrozen(base))
  assert.equal(DEFAULT_PROMPTS.fr.resume.includes('Reprise manuelle'), true)
  assert.equal(DEFAULT_PROMPTS.fr.wake.includes('[Superagent]'), true)
})
