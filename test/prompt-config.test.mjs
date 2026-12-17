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
  assert.doesNotMatch(all, /orchestrator|worker pool|rôles d’équipe|rôles multi-agents/i)
})

test('Salle des consignes : le recouvrement partiel retombe sur le défaut ; modifier les overrides après coup n’affecte pas la config', () => {
  const overrides = { zh: { wake: 'Personnalisé {repo} : {items} et {goal}' } }
  const config = createPromptConfig(overrides)
  overrides.zh.wake = 'Modifié après copie {repo}'
  overrides.en = { ack: 'Ajout après copie {numbers}' }

  assert.equal(config.zh.wake, 'Personnalisé {repo} : {items} et {goal}')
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
  const first = setPromptOverride(createPromptConfig(), 'ack', 'zh', 'Traité {repo} {numbers} : {note}')
  const second = setPromptOverride(first, 'outbox', 'zh', 'Envoyer {ticketId} : {body}')
  const cleared = clearPromptOverride(second, 'ack', 'zh')

  assert.equal(second.zh.ack, 'Traité {repo} {numbers} : {note}')
  assert.equal(second.zh.outbox, 'Envoyer {ticketId} : {body}')
  assert.equal(cleared.zh.ack, DEFAULT_PROMPTS.zh.ack)
  assert.equal(cleared.zh.outbox, 'Envoyer {ticketId} : {body}')
  assert.equal(first.zh.outbox, DEFAULT_PROMPTS.zh.outbox)
  assert.deepEqual(clearPromptOverride(second, 'ack', 'zh'), cleared, 'La suppression répétée donne le même résultat')
})

test('Salle des consignes : l’objet par défaut est gelé ; une action de recouvrement ne peut pas polluer le défaut en retour', () => {
  assert.throws(() => { DEFAULT_PROMPTS.zh.wake = 'mutation' }, TypeError)
  assert.throws(() => { DEFAULT_PROMPTS.en.extra = 'mutation' }, TypeError)
  const custom = createPromptConfig({ en: { wake: 'Custom {repo} {items} {goal}' } })
  assert.throws(() => { custom.en.wake = 'mutation' }, TypeError)
  assert.equal(DEFAULT_PROMPTS.en.wake.includes('[SuperAgent]'), true)
})

test('Salle des consignes : clés inconnues, langues inconnues, modèles vides et entrées non-objets sont tous explicitement refusés', () => {
  const langueInconnue = /langue « de » n’est pas prise en charge pour les instructions\. Choisissez parmi zh, en, fr/
  assert.throws(() => createPromptConfig({ de: { wake: 'bonjour' } }), langueInconnue)
  assert.throws(() => createPromptConfig({ zh: { orchestrator: 'bad' } }), /Modèle d’instructions inconnu « orchestrator »/)
  assert.throws(() => createPromptConfig({ zh: { wake: '  ' } }), /modèle d’instructions zh\.wake doit être une chaîne de caractères non vide/)
  assert.throws(() => createPromptConfig([]), /modèles d’instructions personnalisés doivent être fournis dans un objet/)
  assert.throws(() => createPromptConfig({ zh: [] }), /overrides\.zh des modèles d’instructions doit être un objet/)
  assert.throws(() => setPromptOverride(createPromptConfig(), 'worker', 'zh', 'bad'), /Modèle d’instructions inconnu « worker »/)
  assert.throws(() => setPromptOverride(createPromptConfig(), 'wake', 'de', 'bad'), langueInconnue)
  assert.throws(() => clearPromptOverride(createPromptConfig(), 'wake', 'de'), langueInconnue)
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
  assert.equal(DEFAULT_PROMPTS.fr.wake.includes('[SuperAgent]'), true)
})
