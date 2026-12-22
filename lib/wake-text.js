// Notifications de veille et éléments reconnus par wakeSourceFacts.
import { buildPrWakeText } from './pr-watch.js'
import { normalizeWakeLocale } from './rooms/i18n.js'
export { normalizeWakeLocale }

const frenchPlural = new Intl.PluralRules('fr')
const pl = (n, one, many) => (frenchPlural.select(Number(n)) === 'one' ? one : many)

export const WAKE_FR = Object.freeze({
  // Informations complémentaires de chaque élément.
  draft: ' brouillon',
  labels: (value) => `Étiquettes : ${value}`,
  assignees: (value) => `Assignés : ${value}`,
  seenBefore: (date) => `⏰ Déjà réveillé pour ceci le ${date}`,
  retryOf: (n) => `↻ Signalé au tour précédent, sans accusé de réception (essai ${n})`,
  acked: (date, note) => `↩ Traité la dernière fois (${date}) : ${note}`,
  lastComment: (summary) => `Dernier commentaire : ${summary}`,
  selfComment: ' (laissé par moi au tour précédent)',
  selfCommentInline: 'moi (laissé au tour précédent)',

  // --- sections (buildWakeSections) ---
  isoDir: (dir, branch) => `[Espace de travail isolé] ${dir} (branche ${branch}) — travaille dans ce répertoire, pousse cette branche et ouvre une demande de fusion. Retire le worktree avec git worktree remove une fois le travail terminé.`,
  isoError: (error) => `[Échec de l'isolation] ${error} ; sois prudent cette fois et ne laisse rien de non commité après modification.`,
  goal: (goal) => `Objectif : ${goal}`,
  identity: "[Identité de commit] Demande à l’utilisateur le dossier gh du compte d’agent et définis GH_CONFIG_DIR avant git push.",
  overflow: (more, rest) => `(${more} ${pl(more, 'autre', 'autres')} : ${rest}, à traiter après ce lot)`,
  whyHeader: '[Pourquoi ces éléments]',
  whyChanged: (n) => `${n} ${pl(n, 'changement', 'changements')}`,
  whyBatchPriority: (n) => `${n} ${pl(n, 'prioritaire', 'prioritaires')} (rouverts en tête)`,
  whyBatch: (n) => `${n} ${pl(n, 'prioritaire', 'prioritaires')}`,
  whySkipped: (total, reasons, etc) => `${total} ${pl(total, 'ignoré', 'ignorés')} (${reasons}${etc})`,
  whyEtc: ' etc.',
  whySep: ' · ',
  whyListSep: ', ',
  access: (note) => `[Note d'accès] ${note}`,
  criteriaHeader: "[Critères d'achèvement]",
  headerFirstSync: (brand, repo, n) => `[${brand}] ${repo} — première synchronisation. ${n} ${pl(n, 'élément en attente était déjà présent', 'éléments en attente étaient déjà présents')} dans le dépôt.`,
  headerNew: (brand, repo, n) => `[${brand}] ${repo} — ${n} ${pl(n, 'nouvelle activité', 'nouvelles activités')}.`,
  nextBase: "Ensuite : respecte AGENTS.md et le périmètre. Note les résultats des tests, ",
  nextGitee: "réponds sur Gitee puis appelle watch_ack.",
  nextGitlab: "réponds sur GitLab puis appelle watch_ack.",
  nextGithub: "réponds sur GitHub puis appelle watch_ack.",

  // --- wakeCriteria ---
  critWhat: "Ce qui a changé : liste des fichiers et raison de chaque modification",
  critHow: "Comment vérifier : indique les commandes ou tests exécutés et leurs résultats. Explique tout blocage.",
  critWherePr: "Pousse la branche, ouvre une demande de fusion, puis commente le ticket et confirme son traitement avec watch_ack",
  critWhere: "Commente le ticket et confirme son traitement avec watch_ack",

  // --- notes (gh-format.js) ---
  noteReopened: "Cet élément a été rouvert (il avait été fermé ; le juger « non prévu » est peut-être erroné)",
  noteNotPlanned: 'Raison de fermeture : non prévu (not planned)',
  noteCompleted: 'Raison de fermeture : terminé',
  noteUnassigned: 'Non assigné',
  noteStale: (days) => `Inactif depuis ${days} ${pl(days, 'jour', 'jours')}`,
  prHas: (n) => `Une PR existe : #${n}`,
  prOpen: 'en cours',
  prMerged: 'fusionnée',
  prClosed: 'fermée',
  prDraft: '·brouillon',
  prConflict: '·conflit',
  prReview: '·en attente de revue',
  prChanges: '·modifications demandées',
  prCiFailure: '·CI en échec',
  prCiPending: '·CI en cours',
  prEtAl: (n) => ` etc. ${n}`,

  // --- mergeWakeTexts ---
  mergeHeader: (brand, n) => `[${brand}] ${n} changements regroupés dans cette notification.`,
  mergeSeparator: (i) => `— Changement ${i} —`,
  mergeGoalMarker: "Objectif :",
  mergeTailMarker: 'Ensuite :',
})

const MR_STATE_LABELS = {
  pipeline: { running: 'en cours', pending: 'en attente', success: 'réussie', failed: 'en échec', canceled: 'annulée', skipped: 'ignorée', manual: 'manuelle', created: 'créée', waiting_for_resource: 'en attente de ressource', prepared: 'préparation', scheduled: 'planifiée' },
  merge: { can_be_merged: 'fusionnable', cannot_be_merged: 'non fusionnable', checking: 'vérification', unchecked: 'non vérifiée', discussion_not_resolved: 'discussion non résolue', unresolved_changes: 'modifications non résolues', requested_changes_not_resolved: 'commentaires de revue en attente', status_not_approved: 'non approuvée', status_not_ready_to_merge: 'non prête', merge_request_blocked: 'bloquée', draft_status: 'brouillon', ci_must_pass: 'CI doit passer', ci_still_running: 'CI en cours', approvals_not_approved: 'approbations non passées' },
}

function mrStateLine(mrState) {
  if (!mrState || typeof mrState !== 'object') return ''
  const labels = MR_STATE_LABELS
  const parts = []
  // #40 : trois états distincts — état connu / sans pipeline / inconnu.
  // `pipelineNone === true` → absence confirmée (détail MR obtenu) ; sans
  // statut, l'omission de la liste ou un détail illisible rendent « inconnu »
  // (jamais confondu avec « sans pipeline »).
  const pipePrefix = 'Pipeline : '
  if (mrState.pipelineStatus) {
    const key = String(mrState.pipelineStatus)
    parts.push(pipePrefix + (labels.pipeline[key] || key))
  } else if (mrState.pipelineNone === true) {
    parts.push(pipePrefix + 'sans pipeline')
  } else {
    parts.push(pipePrefix + 'inconnu')
  }
  if (mrState.mergeStatus) {
    const key = String(mrState.mergeStatus)
    parts.push('Fusion : ' + (labels.merge[key] || key))
  }
  if (parts.length === 0) return ''
  return 'État de la MR : ' + parts.join(' · ')
}

export function buildMrWakeText(opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  let text = buildPrWakeText({ ...options, provider: 'gitlab' })
  const stateLine = mrStateLine(options.mrState)
  if (stateLine) text += '\n' + stateLine
  return text
}
