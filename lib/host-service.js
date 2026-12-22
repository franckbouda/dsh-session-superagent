/** Accéder aux services facultatifs et obligatoires de l’hôte via le proxy du contexte Cordis.
 *
 * Dans DSH, `ctx` est un proxy Cordis. Si le plugin n’a pas déclaré le service
 * dans `inject`, lire sa propriété déclenche l’erreur
 * `cannot get property "X" without inject` (#15). Pour un service facultatif,
 * utiliser `ctx.get(name)`. Les hôtes de test ou sans interface qui utilisent
 * un objet simple autorisent aussi la lecture directe. Regrouper ces deux accès
 * évite qu’une exception du proxy interrompe l’enregistrement ou la projection.
 */

/** Pour un service facultatif, essayer d’abord `ctx.get(name)`, puis la lecture
 *  directe sur un objet simple. Si le proxy la refuse, considérer le service comme absent. */
export function optionalHostService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const service = ctx.get(name)
      if (service) return service
    }
  } catch { /* En cas d’échec de get, essayer la lecture directe. */ }
  try { return (ctx && ctx[name]) ?? undefined } catch { return undefined }
}

/** Pour un service obligatoire, appeler optionalHostService et lever une TypeError
 *  qui nomme la fonctionnalité manquante si le service est absent. */
export function requireHostService(ctx, name) {
  const service = optionalHostService(ctx, name)
  if (!service) throw new TypeError(`Service DSH indisponible · ${name}`)
  return service
}
