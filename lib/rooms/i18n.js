// Les catalogues sont immuables. Chaque modèle doit recevoir explicitement
// toutes ses variables. Les traductions personnalisées restent indépendantes.

export const SUPPORTED_LANGUAGES = Object.freeze(['zh', 'en', 'fr'])
export const DEFAULT_LANGUAGE = 'fr'

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g

export class MissingTemplateVariableError extends TypeError {
  constructor(missing, context = {}) {
    const model = context.key ? `le modèle « ${context.key} »` : 'le modèle'
    const label = missing.length === 1 ? 'Variable manquante' : 'Variables manquantes'
    super(`${label} dans ${model} (${missing.join(', ')}).`)
    this.name = 'MissingTemplateVariableError'
    this.code = 'I18N_VARIABLES_MISSING'
    this.missing = Object.freeze([...missing])
    this.key = context.key || null
    this.language = context.language || null
  }
}

export class TemplateNotFoundError extends Error {
  constructor(key, languages) {
    super(`Modèle « ${key} » introuvable après vérification (${languages.join(', ')}).`)
    this.name = 'TemplateNotFoundError'
    this.code = 'I18N_TEMPLATE_MISSING'
    this.key = key
    this.languages = Object.freeze([...languages])
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function assertLanguage(language) {
  if (!SUPPORTED_LANGUAGES.includes(language)) {
    throw new RangeError(`La langue « ${String(language)} » n’est pas prise en charge pour le catalogue. Choisissez parmi ${SUPPORTED_LANGUAGES.join(', ')}.`)
  }
}

function assertKey(key) {
  if (typeof key !== 'string' || !key.trim()) throw new TypeError('La clé du modèle doit être une chaîne de caractères non vide.')
  return key
}

function assertTemplate(template, key, language) {
  if (typeof template !== 'string' || !template.trim()) {
    throw new TypeError(`Le modèle ${language}.${key} doit être une chaîne de caractères non vide.`)
  }
  return template
}

export function normalizeLanguage(language) {
  const tag = String(language || '').trim().toLowerCase().replaceAll('_', '-')
  if (tag === 'en' || tag.startsWith('en-')) return 'en'
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh'
  if (tag === 'fr' || tag.startsWith('fr-')) return 'fr'
  return DEFAULT_LANGUAGE
}

export function templateVariables(template) {
  if (typeof template !== 'string') throw new TypeError('Le modèle doit être une chaîne de caractères.')
  return Object.freeze([...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1]))])
}

export function interpolate(template, values = {}, context = {}) {
  if (typeof template !== 'string') throw new TypeError('Le modèle doit être une chaîne de caractères.')
  if (!isRecord(values)) throw new TypeError('Les valeurs du modèle doivent être fournies dans un objet.')
  const variables = templateVariables(template)
  const missing = variables.filter((key) => !Object.hasOwn(values, key) || values[key] === undefined || values[key] === null)
  if (missing.length > 0) throw new MissingTemplateVariableError(missing, context)
  return template.replace(PLACEHOLDER, (_, key) => String(values[key]))
}

function copyCatalogs(catalogs) {
  if (!isRecord(catalogs)) throw new TypeError('Les catalogues de traduction doivent être fournis dans un objet.')
  for (const language of Object.keys(catalogs)) assertLanguage(language)
  const copy = {}
  for (const language of SUPPORTED_LANGUAGES) {
    if (catalogs[language] === undefined) continue
    const localized = catalogs[language]
    if (!isRecord(localized)) throw new TypeError(`Le catalogue de traduction catalogs.${language} doit être un objet.`)
    copy[language] = Object.fromEntries(Object.entries(localized).map(([key, template]) => {
      assertKey(key)
      return [key, assertTemplate(template, key, language)]
    }))
  }
  return copy
}

function mergeCatalogs(catalogs, overrides) {
  const base = copyCatalogs(catalogs)
  const extra = copyCatalogs(overrides)
  const merged = {}
  for (const language of SUPPORTED_LANGUAGES) {
    if (base[language] || extra[language]) merged[language] = { ...base[language], ...extra[language] }
  }
  return merged
}

function freezeCatalogs(catalogs) {
  for (const localized of Object.values(catalogs)) Object.freeze(localized)
  return Object.freeze(catalogs)
}

function otherLanguage(language) {
  return language === 'fr' ? 'en' : 'fr'
}

function resolutionChain(language, fallbackLanguage) {
  const primary = normalizeLanguage(language)
  if (fallbackLanguage === false || fallbackLanguage === null) return [primary]
  const fallback = fallbackLanguage === undefined ? otherLanguage(primary) : normalizeLanguage(fallbackLanguage)
  return primary === fallback ? [primary] : [primary, fallback]
}

export function createI18n(catalogs = {}, options = {}) {
  if (!isRecord(options)) throw new TypeError('Les options de traduction doivent être fournies dans un objet.')
  const frozen = freezeCatalogs(copyCatalogs(catalogs))
  const language = normalizeLanguage(options.language)
  const fallbackOption = options.fallbackLanguage
  const fallbackLanguage = fallbackOption === false || fallbackOption === null
    ? null
    : normalizeLanguage(fallbackOption === undefined ? otherLanguage(language) : fallbackOption)

  const api = {
    language,
    fallbackLanguage,
    catalogs: frozen,

    resolve(key, requestedLanguage = language) {
      assertKey(key)
      const chain = resolutionChain(requestedLanguage, fallbackOption)
      for (const candidate of chain) {
        const localized = frozen[candidate]
        if (localized && Object.hasOwn(localized, key)) {
          return Object.freeze({
            key,
            language: candidate,
            fallback: candidate !== normalizeLanguage(requestedLanguage),
            text: localized[key],
          })
        }
      }
      throw new TemplateNotFoundError(key, chain)
    },

    t(key, values = {}, requestedLanguage = language) {
      const resolved = api.resolve(key, requestedLanguage)
      return interpolate(resolved.text, values, { key, language: resolved.language })
    },

    withOverrides(overrides) {
      return createI18n(mergeCatalogs(frozen, overrides), {
        language,
        fallbackLanguage: fallbackOption,
      })
    },
  }
  return Object.freeze(api)
}

/** Les anciennes préférences sont migrées sans modifier les données de la forge. */
export function normalizeWakeLocale() {
  return 'fr'
}
