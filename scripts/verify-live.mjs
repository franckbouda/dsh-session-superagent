#!/usr/bin/env node
// En ligne de commande ou via page.evaluate(verifyLive, liveOptions) dans DSH.
// Le navigateur garde sa session. Seuls les résultats des contrôles en sortent.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))
export const liveOptions = {
  expected: readJson('../package.json').version,
  routeCount: readJson('../test/fixtures/contract.json').routes.length,
}

// Cette fonction doit rester autonome pour être évaluée dans la page connectée.
export async function verifyLive({ expected, routeCount, base = '' }) {
  const browser = typeof document !== 'undefined'
  const root = (browser ? location.origin : base) + '/session-superagent/'
  const rows = []
  const add = (name, ok, detail) => rows.push({ name, ok: Boolean(ok), detail })
  const result = () => ({ ok: rows.every((row) => row.ok), rows })
  const reason = {
    401: 'Authentification requise. Ouvrir DSH depuis son lien de démarrage et utiliser le contrôle dans la page connectée.',
    403: 'Accès refusé. Vérifier les droits de la session et l’origine Web.',
    404: 'Route absente. Vérifier le profil, le montage du plugin, son chemin et sa compatibilité avec DSH.',
  }
  async function get(path, etag) {
    const name = '/' + path + (etag ? ' conditionnel' : '')
    try {
      const response = await fetch(root + path, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
        headers: etag ? { 'If-None-Match': etag } : {},
        signal: AbortSignal.timeout(15000),
      })
      const status = response.status
      if (status !== (etag ? 304 : 200)) {
        const hint = reason[status] || (status === 0 || (status >= 300 && status < 400)
          ? 'Redirection refusée. Vérifier la connexion à DSH.'
          : etag && status === 200
            ? 'Réponse 304 attendue. Réessayer à état stable puis vérifier le proxy et les ETag.'
            : 'Réponse inattendue.')
        add(name, false, `HTTP ${status} · ${hint}`)
        return null
      }
      if (etag) {
        add(name, true, 'HTTP 304')
        return null
      }
      const body = await response.json()
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SyntaxError()
      add(name, true, 'HTTP 200')
      return { body, etag: response.headers.get('etag') }
    } catch (error) {
      const detail = error.name === 'SyntaxError' ? 'Réponse JSON invalide. Vérifier la page de connexion et le proxy.'
        : error.name === 'TimeoutError' ? 'Délai de réponse dépassé.'
          : 'Serveur inaccessible. Vérifier l’adresse, le port et la disponibilité de DSH.'
      add(name, false, detail)
      return null
    }
  }

  // Si /state est inaccessible, toute conclusion sur une version serait trompeuse.
  const state = await get('state')
  if (!state) return result()
  const { body, etag } = state
  const version = (label, value) => {
    const shown = typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(value) ? value : 'indéterminée'
    add(label, value === expected, `${shown} · dépôt ${expected}`)
  }
  version('Version installée', body.installedVersion)
  version('Version serveur', body.serverVersion)
  if (body.runningVersion !== undefined) version('Version en cours', body.runningVersion)
  if (body.locale !== undefined) add('Langue française', /^fr(?:[-_]|$)/i.test(body.locale), 'configuration serveur')
  const watchers = body.watchers
  add('Suivis', Array.isArray(watchers) && watchers.every((item) => item?.id && item.repo),
    Array.isArray(watchers) ? `${watchers.length} suivi(s)` : 'liste absente')
  add('ETag', etag, etag ? 'présent' : 'absent')
  if (etag) await get('state', etag)

  const diag = await get('diagnose')
  if (diag) {
    const count = String(diag.body.text || '').match(/(?:Routes chargées\s*:\s*|routes=)(\d+)(?:\s*·\s*Échecs\s*:\s*|\s+failed=)(\d+)/)
    add('Routes déclarées par DSH', count && Number(count[1]) === routeCount && Number(count[2]) === 0,
      count ? `${count[1]}/${routeCount}, ${count[2]} échec(s)` : 'nombre de routes indisponible')
  }
  const update = await get('update')
  if (update) version('Version indiquée par /update', update.body.current)
  for (const [path, keys] of [['tickets', ['records', 'execution']], ['outbox', ['outbox']], ['draft', ['draft']]]) {
    const value = await get(path)
    if (value) add('Contenu /' + path, keys.every((key) => Object.hasOwn(value.body, key)), keys.join(', '))
  }

  if (browser) {
    const style = document.getElementById('dsh-zhuli-ported-css')
    add('Styles du panneau', style?.sheet?.cssRules?.length > 0 && !style.sheet.disabled, 'feuille active attendue')
    // Le client annonce sa version au chargement. Aucune lecture des cookies,
    // des données de session ou des messages des utilisateurs.
    const note = performance.getEntriesByType('resource').findLast((entry) =>
      entry.name.startsWith(root + 'client-note?') && new URL(entry.name).searchParams.get('key') === 'client-version')
    version('Version client annoncée', style?.dataset?.superagentVersion || (note && new URL(note.name).searchParams.get('value')))
  }
  return result()
}

async function main(args) {
  if (args.length === 1 && args[0] === '--browser') {
    console.log(`(${verifyLive.toString()})(${JSON.stringify(liveOptions)})`)
    return
  }
  const base = URL.parse(args[0] || 'http://127.0.0.1:65466')
  if (args.length > 1 || !base || !['http:', 'https:'].includes(base.protocol)
    || base.username || base.password || base.search || base.hash) {
    console.error('Utiliser --browser ou une adresse HTTP(S) sans identifiants, paramètres ni fragment.')
    process.exitCode = 1
    return
  }
  const result = await verifyLive({ ...liveOptions, base: base.href.replace(/\/+$/, '') })
  for (const row of result.rows) console.log(`${row.ok ? 'PASS' : 'FAIL'} ${row.name} · ${row.detail}`)
  if (!result.ok) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
