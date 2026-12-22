// Le transport appartient à la connexion autorisée du profil. La sonde ne
// reçoit pas de jeton et ne construit jamais une URL à partir d’une réponse.
import { DEFAULT_GITLAB_HOST, normalizeGitlabHost } from './gitlab.js'
import { hasSecret } from './redact.js'
import { projectIdentity } from './repository-events.js'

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

// Un nom peut être modifié ou réattribué. Seul l’identifiant du compte
// authentifié sur la forge de la veille permet de reconnaître l’auteur.
export function isForgeAuthor(account, authorId) {
  const id = stableId(authorId)
  return account?.status === 'verified' && !!id && stableId(account.id) === id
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

// Le transport est lié à une connexion du profil pour les trois lectures.
// Ni le projet brut, ni les réponses d’erreur de la forge ne quittent la sonde.
export async function previewRepositoryAccess({ provider, host, repo, authenticated, request,
  existing, expectedProjectId, expectedAccountId }) {
  const failure = (status, code, error) => ({ status, body: { ok: false, code, error } })
  const denied = failure(403, 'access_denied', 'Accès refusé. Vérifiez le compte et ses droits sur le dépôt.')
  const limited = failure(429, 'rate_limited', 'Limite de requêtes atteinte. Réessayez plus tard.')
  const unavailable = failure(503, 'access_unknown', 'Accès au dépôt invérifiable. Vérifiez la connexion puis réessayez.')
  const accountChanged = failure(409, 'account_changed', 'Le compte a changé. Vérifiez la connexion et relancez le diagnostic.')
  const projectChanged = failure(409, 'project_changed', 'Le projet a changé. Vérifiez sa destination et relancez le diagnostic.')
  const name = instance(provider, host)
  if (!name || typeof repo !== 'string' || hasSecret(repo) || !repo.includes('/') ||
      repo.split('/').some(s => !/^[a-z0-9._-]+$/i.test(s) || s === '.' || s === '..') ||
      (provider === 'github' && repo.split('/').length !== 2)) {
    return failure(400, 'invalid_target', 'Sélectionnez un dépôt GitHub ou GitLab valide.')
  }
  const checked = expectedProjectId !== undefined || expectedAccountId !== undefined
  if (checked && (!stableId(expectedProjectId) || (!stableId(expectedAccountId) && expectedAccountId !== 'anonymous'))) {
    return failure(400, 'invalid_identity', 'Vérifiez le projet et le compte avant l’enregistrement.')
  }
  const accountKey = account => account.status === 'verified' ? account.id : account.status
  const throttled = reply => reply?.status === 429 || (reply?.status === 403 && quota(reply))
  let limitedAccount = false
  const identify = () => probeForgeAccount({ provider, host: name, authenticated, request: async path => {
    const reply = await request(path)
    if (throttled(reply)) limitedAccount = true
    return reply
  } })
  try {
    const account = await identify()
    if (limitedAccount) return limited
    if (account.status === 'denied') return denied
    if (account.status === 'unknown' && (existing?.forgeAccount || checked)) return unavailable
    if (forgeAccountError(existing?.forgeAccount, account) ||
        (checked && String(expectedAccountId) !== accountKey(account))) return accountChanged

    const gitlab = provider === 'gitlab'
    const reply = await request(gitlab ? 'projects/' + encodeURIComponent(repo) : 'repos/' + repo)
    if (throttled(reply)) return limited
    if ([401, 403].includes(reply?.status)) return denied
    if (reply?.status === 404) return failure(404, 'project_missing', 'Dépôt introuvable ou inaccessible avec cette connexion.')
    const project = reply?.data
    if (!reply?.ok || reply.status !== 200 || !stableId(project?.id) ||
        typeof (gitlab ? project.path_with_namespace : project.full_name) !== 'string') return unavailable
    const { projectId } = projectIdentity(project, provider, repo)
    const anchors = [existing?.projectId, existing?.repositoryJournal?.state?.projectId, expectedProjectId]
    if (!projectId || anchors.some(id => id != null && stableId(id) !== projectId)) return projectChanged
    const url = gitlab ? project.web_url : project.html_url
    if (url != null) {
      const link = new URL(url)
      if (link.host !== name || link.username || link.password) return projectChanged
    }

    // Un changement de compte gh entre deux commandes doit annuler la lecture.
    const last = await identify()
    if (limitedAccount) return limited
    if (last.status === 'denied') return denied
    if (last.status === 'unknown' && account.status !== 'unknown') return unavailable
    if (accountKey(last) !== accountKey(account)) return accountChanged
    const limits = ['La lecture du projet est confirmée. L’accès à chaque type d’événement reste à vérifier au premier relevé.',
      'La veille consulte la CI sans lancer ni annuler d’exécution. Aucun commentaire ni aucune étiquette n’a été envoyé.']
    if (account.status === 'unknown') limits.push('Compte non identifié. Vérifiez la connexion avant l’enregistrement.')
    if (account.status === 'anonymous') limits.push('Consultation anonyme limitée aux données publiques.')
    if (project.archived === true || project.disabled === true) limits.push('Ce dépôt est archivé ou désactivé.')
    if (project.issues_enabled === false || project.has_issues === false) limits.push('Les tickets sont désactivés pour ce dépôt.')
    return { status: 200, body: { ok: true, provider, host: name, repo, projectId, forgeAccount: account,
      forgeRights: forgeRights({ provider, account, project }), limits,
      expectedProjectId: projectId, expectedAccountId: accountKey(account) } }
  } catch {
    return unavailable
  }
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
