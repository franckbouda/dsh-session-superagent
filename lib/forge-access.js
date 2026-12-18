// Le transport appartient à la connexion autorisée du profil. La sonde ne
// reçoit pas de jeton et ne construit jamais une URL à partir d’une réponse.
import { DEFAULT_GITLAB_HOST, normalizeGitlabHost } from './gitlab.js'
import { hasSecret } from './redact.js'

function instance(provider, host = '') {
  if (typeof host !== 'string' || host.length > 259 || hasSecret(host)) return ''
  const name = host.toLowerCase()
  if (provider === 'github') return !name || name === 'github.com' ? 'github.com' : ''
  if (provider !== 'gitlab') return ''
  if (!name) return DEFAULT_GITLAB_HOST
  // L’hôte doit déjà provenir des connexions déclarées. Une valeur erronée
  // ne doit surtout pas retomber sur la forge publique.
  if (normalizeGitlabHost(name) !== name || name.includes('..')) return ''
  const [, port] = name.split(':')
  if (port && (Number(port) < 1 || Number(port) > 65535)) return ''
  return name
}

function stableId(id) {
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0 ? String(id) : ''
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) ? id : ''
}

function quota(reply) {
  if (reply.retryAfter > 0) return true
  const headers = reply.headers
  if (!headers) return false
  const lookup = name => headers.get?.(name) ?? Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
  return Boolean(lookup('retry-after')) || String(lookup('x-ratelimit-remaining') ?? lookup('ratelimit-remaining')) === '0'
}

/** GET /user avec le même transport que l’opération à vérifier, sans cache.
 * authenticated:false ne s'utilise que si le transport est réellement anonyme.
 * gh peut notamment avoir une connexion sans jeton dans l’environnement. */
export async function probeForgeAccount({ provider, host, authenticated, request } = {}) {
  const name = instance(provider, host)
  if (!name) return { provider: '', host: '', status: 'denied' }
  const scope = { provider, host: name }
  if (authenticated === false) return { ...scope, status: 'anonymous' }
  const unknown = { ...scope, status: 'unknown' }
  if (typeof request !== 'function') return unknown
  try {
    const reply = await request('user')
    if (reply?.status === 401 || (reply?.status === 403 && !quota(reply))) return { ...scope, status: 'denied' }
    if (reply?.ok === false || (reply?.status == null ? reply?.ok !== true : reply.status !== 200)) return unknown
    const data = reply.data
    const id = stableId(data?.id)
    if (!id) return unknown
    // Seuls le numéro et, si possible, le nom public sont utiles. N’exposer
    // ni le profil complet, ni les en-têtes, ni le détail d’une erreur réseau.
    const login = provider === 'gitlab' ? data.username : data.login
    const safe = typeof login === 'string' && /^[a-z\d_.-]{1,100}(?:\[bot\])?$/i.test(login) && !hasSecret(login)
    return { ...scope, status: 'verified', id, ...(safe ? { login } : {}) }
  } catch {
    return unknown
  }
}

/** L’ancrage est propre à une veille. Un changement de nom conserve le même
 * compte. Une veille ancienne sans ancrage peut commencer par une lecture. */
export function forgeAccountError(expected, actual, { write = false } = {}) {
  const host = instance(actual?.provider, actual?.host)
  if (!host) return 'Forge ou instance invalide. Vérifiez la connexion.'
  const forge = actual.provider === 'github' ? 'GitHub' : 'GitLab'
  if (actual.status === 'denied') return 'Accès au compte ' + forge + ' refusé. Vérifiez la connexion et les droits.'
  const verified = actual.status === 'verified' && stableId(actual.id)
  const anonymous = actual.status === 'anonymous'
  if (expected != null) {
    if (expected.provider !== actual.provider || instance(expected.provider, expected.host) !== host) {
      return 'La forge ou l’instance de cette veille a changé. Vérifiez sa destination.'
    }
    if (verified || anonymous) {
      const same = anonymous ? expected.status === 'anonymous'
        : expected.status === 'verified' && stableId(expected.id) === verified
      if (!same) return 'Le compte ' + forge + ' de cette veille a changé. Vérifiez la connexion avant de reprendre.'
    }
  }
  if (write && anonymous) return 'Connexion anonyme à ' + forge + '. Seule la consultation est possible.'
  if (!verified && !anonymous && (write || expected != null || actual.status !== 'unknown')) {
    return 'Identité du compte ' + forge + ' invérifiable. Opération suspendue.'
  }
  return ''
}

// Les rôles indiquent des possibilités, jamais les droits effectifs d’un
// jeton ni ceux d’une ressource précise. L’application d’une étiquette
// existante ne garantit pas non plus le droit d’en créer une.
// https://docs.gitlab.com/api/projects/
// https://docs.gitlab.com/user/permissions/
// https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization
function roleHints(provider, project) {
  const permissions = project?.permissions
  if (provider === 'gitlab') {
    const levels = [permissions?.project_access?.access_level, permissions?.group_access?.access_level]
    const level = Math.max(0, ...levels.filter(n => [10, 15, 20, 25, 30, 40, 50].includes(n)))
    return { comment: level >= 10 || project?.push === true, label: level >= 15 || project?.push === true }
  }
  const label = project?.push === true || ['triage', 'maintain', 'push', 'admin'].some(key => permissions?.[key] === true)
  return { comment: label || permissions?.pull === true, label }
}

/** project est le résultat de la lecture du projet, pas une preuve d’accès à
 * toutes les familles. observed ne contient que les résultats d’opérations
 * sur la même cible avec le même compte (true = succès, false = refus avéré).
 * La CI est consultable en lecture, jamais pilotée par une veille. */
export function forgeRights({ provider, project, account, observed = {} } = {}) {
  const denied = { read: 'denied', comment: 'denied', label: 'denied', ci: 'denied' }
  if (!['github', 'gitlab'].includes(provider) || observed.read === false || account?.status === 'denied'
    || (account && (account.provider !== provider || !instance(provider, account.host)))) return denied
  const read = observed.read === true || stableId(project?.id) ? 'verified' : 'unknown'
  if (account?.status === 'anonymous' || project?.archived === true || project?.disabled === true) return { ...denied, read }
  const identified = account?.status === 'verified' && stableId(account.id)
  const hints = roleHints(provider, project)
  const permission = action => {
    if (observed[action] === false) return 'denied'
    if (!identified) return 'unknown'
    if (observed[action] === true) return 'verified'
    return hints[action] ? 'possible' : 'unknown'
  }
  return { read, comment: permission('comment'), label: permission('label'), ci: 'denied' }
}

// Une possibilité ou une information manquante n’est pas une autorisation.
// L’appelant reste chargé du contrôle de cible, de compte et de confirmation.
export function forgeActionError(rights, action) {
  if (action === 'ci') return 'Cette veille consulte la CI. Elle ne peut ni relancer ni annuler une exécution.'
  if (!['read', 'comment', 'label'].includes(action)) return 'Action de forge inconnue.'
  if (rights?.[action] !== 'denied') return ''
  if (action === 'read') return 'Lecture du projet refusée. Vérifiez les droits du compte.'
  if (action === 'comment') return 'Ajout de commentaire refusé. Vérifiez les droits du compte.'
  return 'Gestion des étiquettes refusée. Vérifiez les droits du compte.'
}

const accessLabels = { possible: 'possible', verified: 'vérifié', denied: 'refusé', unknown: 'à vérifier' }

// Projeter uniquement les valeurs prévues, même après import d’un ancien état.
export function forgeAccessView(w) {
  const view = {}
  const account = w.forgeAccount
  const host = instance(w.provider || 'github', w.host)
  if (!host) return view
  if (account && account.provider === (w.provider || 'github') && account.host === host) {
    if (account.status === 'anonymous') view.forgeAccount = { provider: account.provider, host, status: 'anonymous' }
    if (account.status === 'verified' && stableId(account.id)) {
      view.forgeAccount = { provider: account.provider, host, status: 'verified', id: stableId(account.id) }
      if (typeof account.login === 'string' && /^[a-z\d_.-]{1,100}(?:\[bot\])?$/i.test(account.login)
        && !hasSecret(account.login)) view.forgeAccount.login = account.login
    }
  }
  if (w.forgeRights) {
    const rights = w.forgeRights
    view.forgeRights = Object.fromEntries(['read', 'comment', 'label', 'ci'].map(k =>
      [k, Object.hasOwn(accessLabels, rights[k]) ? rights[k] : 'unknown']))
  }
  return view
}

export function forgeAccessText(w) {
  const { forgeAccount: account, forgeRights: rights } = forgeAccessView(w)
  const parts = []
  if (account) parts.push(account.status === 'anonymous' ? 'Consultation anonyme'
    : 'Compte associé ' + (account.login || account.host) + ' (nº ' + account.id + ')')
  if (rights) parts.push('Accès en lecture ' + accessLabels[rights.read], 'Ajout de commentaire ' + accessLabels[rights.comment],
    'Étiquetage ' + accessLabels[rights.label], 'CI en consultation uniquement')
  return parts.join(' · ')
}
