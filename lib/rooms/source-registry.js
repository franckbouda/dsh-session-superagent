// Le registre gère les fournisseurs et leurs capacités. Chaque fournisseur reste responsable du réseau et des identifiants.
import {
  CapabilityError,
  defineProvider,
  requireCapability as requireProviderCapability,
} from './data-provider.js'

export { CapabilityError }

export class SourceRegistryError extends Error {
  constructor(message, code, details = {}) {
    super(message)
    this.name = 'SourceRegistryError'
    this.code = code
    Object.assign(this, details)
  }
}

export class DuplicateProviderError extends SourceRegistryError {
  constructor(provider) {
    super(`Fournisseur déjà enregistré · ${provider}`, 'PROVIDER_DUPLICATE', { provider })
    this.name = 'DuplicateProviderError'
  }
}

export class ProviderNotFoundError extends SourceRegistryError {
  constructor(provider) {
    super(`Fournisseur non enregistré · ${provider}`, 'PROVIDER_NOT_FOUND', { provider })
    this.name = 'ProviderNotFoundError'
  }
}

function providerName(spec) {
  if (!spec || typeof spec !== 'object') throw new TypeError('Le fournisseur doit être un objet.')
  const name = typeof spec.name === 'string' ? spec.name.trim() : ''
  if (!name) throw new TypeError('Le nom du fournisseur est obligatoire.')
  return name
}

function normalizeProvider(spec) {
  const name = providerName(spec)
  // Conserver l’interface de capacités des fournisseurs déjà validés par defineProvider.
  if (typeof spec.capabilities === 'function') {
    const capabilities = spec.capabilities()
    if (!Array.isArray(capabilities)) {
      throw new TypeError(`La méthode capabilities() du fournisseur ${name} doit renvoyer un tableau.`)
    }
    defineProvider({ ...spec, name, capabilities })
    return spec
  }
  return defineProvider({ ...spec, name })
}

/** Registre déterministe des fournisseurs de données, propre à chaque instance. */
export class SourceRegistry {
  #providers = new Map()

  constructor(providers = []) {
    if (providers == null) providers = []
    if (typeof providers[Symbol.iterator] !== 'function') {
      throw new TypeError('SourceRegistry attend une collection itérable de fournisseurs.')
    }
    for (const provider of providers) this.register(provider)
  }

  register(spec) {
    const provider = normalizeProvider(spec)
    if (this.#providers.has(provider.name)) throw new DuplicateProviderError(provider.name)
    this.#providers.set(provider.name, provider)
    return provider
  }

  get(name, capability) {
    const key = typeof name === 'string' ? name.trim() : ''
    const provider = this.#providers.get(key)
    if (!provider) throw new ProviderNotFoundError(key || String(name || 'unknown'))
    if (capability !== undefined) requireProviderCapability(provider, capability)
    return provider
  }

  list() {
    const providers = [...this.#providers.values()]
    providers.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    return Object.freeze(providers)
  }

  requireCapability(name, capability) {
    return requireProviderCapability(this.get(name), capability)
  }
}

export function createSourceRegistry(providers = []) {
  return new SourceRegistry(providers)
}
