/** Optional/required host-service access, safe against the Cordis Context proxy.
 *
 * Why this module exists (issue #15): on a real DSH host `ctx` is a Cordis
 * proxy — reading a property of a service the plugin did not declare in
 * `inject` throws `cannot get property "X" without inject`. The optional
 * entry point is `ctx.get(name)`. Plain-object hosts (tests, headless) still
 * allow direct reads. Centralising both paths keeps every optional lookup
 * alike and stops registration/projection from crashing on a proxy throw.
 */

/** Optional service: `ctx.get(name)` first (never throws), then a direct
 *  read (plain-object hosts); a Cordis proxy throw counts as "not provided". */
export function optionalHostService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const service = ctx.get(name)
      if (service) return service
    }
  } catch { /* host get threw: fall through to the direct read */ }
  try { return (ctx && ctx[name]) ?? undefined } catch { return undefined }
}

/** Required service: optionalHostService, else an explicit TypeError naming
 *  the missing capability — never a bare proxy throw. */
export function requireHostService(ctx, name) {
  const service = optionalHostService(ctx, name)
  if (!service) throw new TypeError(`DSH host capability missing: ${name}`)
  return service
}
