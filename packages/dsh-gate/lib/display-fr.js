import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Les textes intégrés sont déjà français. Les champs d’affichage restent
// disponibles aux anciens clients, à l’exclusion des surcharges explicites.
function inheritedCopy(rules, defaults) {
  const result = Object.create(null)
  for (const rule of rules || []) {
    const source = defaults.get(rule.id)
    if (!source) continue
    const display = {}
    for (const key of ['label', 'description', 'message']) {
      if (rule[key] && rule[key] === source[key]) display[key] = rule[key]
    }
    if (Object.keys(display).length) result[rule.id] = display
  }
  return result
}

export function gateDisplayRules(config, scopes) {
  const original = scopes.default?.config?.rules || []
  const defaults = new Map(original.map((rule) => [rule.id, rule]))
  const builtin = inheritedCopy(original, defaults)
  let effective = inheritedCopy(config.rules, defaults)
  function removeOverrides(rules) {
    for (const rule of Array.isArray(rules) ? rules : []) {
      const record = rule && effective[rule.id]
      if (!record) continue
      for (const field of Object.keys(record)) {
        if (Object.hasOwn(rule, field)) delete record[field]
      }
      if (!Object.keys(record).length) delete effective[rule.id]
    }
  }
  // Appliquer les bases partagées avant les règles du niveau qui les référence.
  function visit(raw, filename, seen = new Set()) {
    if (!raw) return
    const base = raw.extends
    if (base === true || base === 'default') {
      effective = inheritedCopy(config.rules, defaults)
    } else if (base && typeof base === 'object') {
      removeOverrides(base.rules)
    } else if (typeof base === 'string' && base !== 'none') {
      const target = resolve(dirname(filename), base)
      if (seen.has(target) || seen.size >= 8) {
        effective = Object.create(null)
        return
      }
      try {
        const shared = JSON.parse(readFileSync(target, 'utf8'))
        if (target === scopes.default?.path) effective = inheritedCopy(config.rules, defaults)
        else visit(shared, target, new Set([...seen, target]))
      } catch {
        // En cas de doute, conserver les valeurs de la source.
        effective = Object.create(null)
      }
    }
    removeOverrides(raw.rules)
  }
  for (const scope of ['user', 'project', 'local']) {
    const layer = scopes[scope]
    if (layer?.config) visit(layer.config, layer.path)
  }
  return { builtin, effective }
}

export function gateDisplayHits(hits, displayRules) {
  return hits.map((hit) => {
    const copy = displayRules[hit.id]
    if (!copy) return hit
    return {
      ...hit,
      ...(copy.label ? { displayLabel: copy.label } : {}),
      ...(copy.message ? { displayMessage: copy.message } : {}),
    }
  })
}

// Conservé pour les clients qui appellent encore ce point d’entrée.
export function gateValidationError(error) {
  return error
}
