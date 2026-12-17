// Les modèles par défaut et les surcharges sont copiés puis figés.
// La clé de langue historique reste acceptée et utilise les modèles français du fork.

export const PROMPT_KEYS = Object.freeze(['wake', 'ack', 'outbox', 'resume'])
export const PROMPT_LANGUAGES = Object.freeze(['zh', 'en', 'fr'])

const DEFAULTS = {
  en: {
    wake: '[SuperAgent] Updates need attention in {repo}:\n{items}\nGoal: {goal}',
    ack: 'Handled in {repo}: {numbers}\nNote: {note}',
    outbox: 'Pending outbox delivery for {ticketId}:\n{body}',
    resume: 'Human resume requested for {ticketId}.\nReason: {reason}\nRead the current state before continuing unfinished work.',
  },
  fr: {
    wake: '[SuperAgent] Des mises à jour nécessitent un traitement dans {repo} :\n{items}\nObjectif de l’élément : {goal}',
    ack: 'Traité dans {repo} : {numbers}\nNote de traitement : {note}',
    outbox: 'En attente d’envoi vers {ticketId} :\n{body}',
    resume: 'Reprise manuelle demandée pour {ticketId}.\nRaison : {reason}\nLis d’abord l’état actuel avant de reprendre le travail inachevé.',
  },
}

function freezeCatalog(catalogs) {
  for (const language of PROMPT_LANGUAGES) Object.freeze(catalogs[language])
  return Object.freeze(catalogs)
}

export const DEFAULT_PROMPTS = freezeCatalog({
  zh: { ...DEFAULTS.fr },
  en: { ...DEFAULTS.en },
  fr: { ...DEFAULTS.fr },
})

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function assertLanguage(language) {
  if (!PROMPT_LANGUAGES.includes(language)) {
    throw new RangeError(`prompt language must be ${PROMPT_LANGUAGES.join(', ')}; received ${String(language)}`)
  }
  return language
}

function assertKey(key) {
  if (!PROMPT_KEYS.includes(key)) {
    throw new RangeError(`unknown prompt template: ${String(key)}`)
  }
  return key
}

function assertTemplate(template, key, language) {
  if (typeof template !== 'string' || !template.trim()) {
    throw new TypeError(`prompt template ${language}.${key} must be a non-empty string`)
  }
  return template
}

function copyOverrides(overrides) {
  if (!isRecord(overrides)) throw new TypeError('prompt overrides must be an object')
  for (const language of Object.keys(overrides)) assertLanguage(language)

  const copy = {}
  for (const language of PROMPT_LANGUAGES) {
    const localized = overrides[language] === undefined ? {} : overrides[language]
    if (!isRecord(localized)) throw new TypeError(`prompt overrides.${language} must be an object`)
    for (const key of Object.keys(localized)) assertKey(key)
    copy[language] = Object.fromEntries(PROMPT_KEYS
      .filter((key) => Object.hasOwn(localized, key))
      .map((key) => [key, assertTemplate(localized[key], key, language)]))
  }
  return copy
}

// Compléter les surcharges partielles avec les modèles intégrés.
export function createPromptConfig(overrides = {}) {
  const custom = copyOverrides(overrides)
  return freezeCatalog({
    zh: { ...DEFAULT_PROMPTS.zh, ...custom.zh },
    en: { ...DEFAULT_PROMPTS.en, ...custom.en },
    fr: { ...DEFAULT_PROMPTS.fr, ...custom.fr },
  })
}

// Remplacer un modèle pour une langue sans modifier les objets d’origine.
export function setPromptOverride(config, key, language, template) {
  assertKey(key)
  assertLanguage(language)
  assertTemplate(template, key, language)
  const current = createPromptConfig(config)
  return createPromptConfig({
    ...current,
    [language]: { ...current[language], [key]: template },
  })
}

// Supprimer une surcharge et retrouver le modèle intégré.
export function clearPromptOverride(config, key, language) {
  assertKey(key)
  assertLanguage(language)
  const current = createPromptConfig(config)
  return createPromptConfig({
    ...current,
    [language]: { ...current[language], [key]: DEFAULT_PROMPTS[language][key] },
  })
}
