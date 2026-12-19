import { serverCopy } from '../server-copy.js'

// Préparer et vérifier la création d’une session par les services de l’hôte.
// Distinguer une session existante, une création confirmée et une session introuvable après création.
// La présence des services s’évalue au moment de l’opération, notamment après un rechargement.

// Le préréglage standard permet l’exécution et l’écriture.
export const DEFAULT_CREATE_PRESET = 'standard'

// L’identifiant est intégré à un chemin. Les séparateurs sont interdits.
const ID_SAFE = /^[a-z0-9][a-z0-9-]{0,62}$/

// Le dépôt détermine un identifiant lisible et stable lors des nouvelles tentatives.
export function sessionIdForRepo(repo, prefix = 'agent', say = serverCopy()) {
  const raw = String(repo || '').trim()
  if (!raw) throw new TypeError(say`repo is required`)
  const slug = raw
    .toLowerCase()
    .replace(/[:#/\\]+/g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  if (!slug) throw new TypeError(say('fr.depot_contient_aucun_caractere_utilisable_pour', raw))
  const head = String(prefix).toLowerCase().replace(/[^a-z0-9-]/g, '')
  const id = (head ? head + '-' : '') + slug
  // Conserver la fin du chemin où se trouve généralement le nom du projet.
  const bounded = id.length > 63 ? id.slice(id.length - 63).replace(/^-/, '') : id
  if (!ID_SAFE.test(bounded)) throw new TypeError(say('fr.identifiant_session_genere_invalide', bounded))
  return bounded
}

// Un chemin absolu évite de placer le travail par erreur dans le répertoire du processus DSH.
export function planCreateSession({ repo, workdir, sessionId, preset, title } = {}, say = serverCopy()) {
  const dir = String(workdir || '').trim()
  if (!dir) throw new TypeError(say('fr.indiquez_chemin_absolu_repertoire_travail_dans'))
  // Accepter les lettres de lecteur, les chemins UNC et les chemins POSIX.
  const absolute = /^[a-zA-Z]:[\\/]/.test(dir) || /^\\\\/.test(dir) || /^\//.test(dir)
  if (!absolute) {
    throw new TypeError(say('fr.workdir_doit_etre_chemin_absolu_chemin', dir))
  }
  const id = sessionId ? String(sessionId).trim() : sessionIdForRepo(repo, 'agent', say)
  if (!ID_SAFE.test(id)) {
    throw new TypeError(say('fr.identifiant_session_invalide_utilisez_des_minuscules', id))
  }
  const chosen = String(preset || DEFAULT_CREATE_PRESET).trim()
  if (!chosen) throw new TypeError(say('fr.indiquez_prereglage_dans_preset'))
  return {
    sessionId: id,
    workdir: dir,
    preset: chosen,
    title: String(title || repo || id).trim(),
    repo: String(repo || '').trim(),
  }
}

// Les exceptions de l’hôte peuvent inclure des chemins privés ou du texte non traduit.
function hostReason(error, say) {
  switch (error?.code || error?.cause?.code || error?.name) {
    case 'auth/denied':
    case 'EACCES':
    case 'EPERM': return say('fr.session_acces_refuse')
    case 'session/quota': return say('fr.session_quota_atteint')
    case 'ENOENT': return say('fr.session_dossier_introuvable')
    case 'ETIMEDOUT':
    case 'TimeoutError': return say('fr.session_delai_depasse')
    default: return say('fr.session_erreur_hote')
  }
}

// Seuls les diagnostics produits ici sont prêts à afficher. Le résultat de
// l’hôte peut contenir ses propres propriétés et doit conserver son sens.
const LOCAL_FAILURE = Symbol('localFailure')
function localFailure(code, message) {
  return { createResult: { [LOCAL_FAILURE]: true, error: { code, message } } }
}

// Traduire le résultat de l’hôte en une décision accompagnée d’une action possible.
export function interpretCreateResult({ sessionId, createResult, resolveResult } = {}, say = serverCopy()) {
  const id = String(sessionId || '').trim()
  if (!id) return { ok: false, code: 'bad-input', reason: say('fr.indiquez_sessionid_pour_creer_session') }

  // Une session déjà présente reste intacte.
  if (createResult && createResult.exists) {
    return { ok: true, sessionId: id, reused: true, reason: say('fr.cette_session_existe_deja_ete_conservee') }
  }

  const error = createResult && createResult.error
  if (error) {
    const code = String(error.code || '')
    if (code === 'session/exists') {
      return { ok: true, sessionId: id, reused: true, reason: say('fr.cette_session_existe_deja_ete_conservee') }
    }
    return {
      ok: false,
      code: code || 'create-failed',
      reason: say('fr.creation_refusee_par_hote', createResult[LOCAL_FAILURE] ? error.message : hostReason(error, say)),
    }
  }

  // Un retour positif de création ne suffit pas. Vérifier que le nouvel agent peut être retrouvé.
  const resolved = resolveResult && resolveResult.agent
  if (!resolved) {
    const err = resolveResult && resolveResult.error
    return {
      ok: false,
      code: 'created-but-unresolvable',
      detail: err && err.code ? String(err.code) : undefined,
      reason: say('fr.hote_signale_creation_mais_session_reste'),
    }
  }

  return {
    ok: true,
    sessionId: id,
    reused: false,
    status: String(resolved.status || ''),
    reason: say('fr.session_creee_disponible_pour_une_veille'),
  }
}

// Nommer les services manquants pour faciliter le diagnostic.
export function missingServiceReason(missing, say = serverCopy()) {
  const list = Array.isArray(missing) ? missing.filter(Boolean) : []
  if (list.length === 0) return ''
  return say('fr.services_absents_hote_creez_session_dans', list.join(' / '))
}

// Consulter directement les services à chaque étape pour éviter de conserver un contexte DSH devenu inactif.
export function createSessionCreator(ctx = {}, say = serverCopy()) {
  function service(name) {
    if (typeof ctx.get === 'function') {
      try {
        const viaGet = ctx.get(name)
        if (viaGet) return viaGet
      } catch { /* Repli sur la propriété du contexte. */ }
    }
    return ctx[name]
  }

  return Object.freeze({
    // Examiner les capacités sans modifier l’hôte.
    capability() {
      const registry = service('workspaceRegistry')
      const controller = service('sessionController')
      const missing = []
      if (!registry || typeof registry.create !== 'function') missing.push('workspaceRegistry.create')
      if (!controller || typeof controller.create !== 'function') missing.push('sessionController.create')
      if (!controller || typeof controller.resolveAgent !== 'function') missing.push('sessionController.resolveAgent')
      return { ready: missing.length === 0, missing }
    },

    // Vérifier la session avant de créer l’espace de travail pour éviter les doublons.
    // Les échecs sont transmis sous forme de résultats interprétables.
    async create(plan) {
      const capability = this.capability()
      if (!capability.ready) {
        return localFailure('host-capability-missing', missingServiceReason(capability.missing, say))
      }
      const registry = service('workspaceRegistry')
      const controller = service('sessionController')

      // Distinguer une session introuvable des autres erreurs de résolution.
      let existing = null
      try {
        existing = await controller.resolveAgent(plan.sessionId)
      } catch (error) {
        return localFailure('resolve-threw', say('fr.echec_recherche_session', hostReason(error, say)))
      }
      if (existing && existing.agent) {
        return { createResult: { exists: true }, resolveResult: existing }
      }
      const existingCode = String(existing && existing.error && existing.error.code || '')
      // Une erreur de droits ou de service ne doit pas déclencher une nouvelle création.
      if (existingCode && existingCode !== 'session/not-found') {
        return localFailure(existingCode, say('fr.echec_recherche_session', hostReason(existing.error, say)))
      }

      // Créer l’espace de travail qui déterminera le répertoire de la session.
      let workspace = null
      try {
        workspace = await registry.create(plan.workdir)
      } catch (error) {
        return localFailure('workspace-create-failed', say('fr.creation_espace_travail_impossible', plan.workdir, hostReason(error, say)))
      }
      const workspaceId = workspace && (workspace.id || workspace.workspaceId)
      if (!workspaceId) {
        return localFailure('workspace-no-id', say('fr.hote_cree_espace_travail_sans_renvoyer'))
      }

      // Créer la session.
      try {
        const created = await controller.create({ sessionId: plan.sessionId, workspaceId, agentPreset: plan.preset })
        if (created && created.error) return { createResult: created }
      } catch (error) {
        return localFailure('session-create-threw', say('fr.echec_creation_session_2', hostReason(error, say)))
      }

      // Vérifier immédiatement la disponibilité de l’agent.
      let after = null
      try {
        after = await controller.resolveAgent(plan.sessionId)
      } catch {
        after = { error: { code: 'resolve-threw' } }
      }
      return { createResult: { ok: true, workspaceId }, resolveResult: after }
    },
  })
}
