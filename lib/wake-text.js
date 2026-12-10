/**
 * Textes de réveil en français (issue #3).
 *
 * Le chemin zh reste la source de vérité : `buildWakeSections`, `wakeCriteria`,
 * `mergeWakeTexts` et les notes de `gh-format.js` gardent leurs chaînes zh d'origine
 * (byte pour byte — le hash SHA-256 des échantillons de `wake-sections.test.mjs` ne
 * doit pas bouger). Cette table n'est consultée que quand la locale du réveil est « fr ».
 *
 * Les chaînes dynamiques sont des fonctions ; les fixes sont des chaînes. Le format
 * machine du réveil (`【marque】repo`, jetons de cause, `Étiquettes :`) est reconnu par
 * `wakeSourceFacts` dans les deux langues — voir les tests d'aller-retour.
 */

import { buildPrWakeText } from './pr-watch.js'
import { normalizeWakeLocale } from './rooms/i18n.js'
export { normalizeWakeLocale }

/** Pluriel français simple : 1 → singulier, le reste → pluriel. */
const pl = (n, one, many) => (Number(n) === 1 ? one : many)

const FILTER_REASON_FR = {
  '已关闭': 'élément fermé', '草稿 PR': 'PR en brouillon', '机器人': 'robot',
  '已 ack': 'déjà traité', '评论获取失败': 'lecture des commentaires en échec',
  '无新评论': 'aucun nouveau commentaire', '自评': 'commentaire du compte connecté',
  '没有指派给人': 'sans responsable', '其他': 'autres motifs',
}

export function frenchFilterReason(reason) {
  if (Object.hasOwn(FILTER_REASON_FR, reason)) return FILTER_REASON_FR[reason]
  return reason.replace(/^排除标签: /, 'étiquette exclue : ')
    .replace(/^不在标签白名单: /, 'étiquettes attendues : ')
    .replace(/^作者不在名单: /, 'auteur hors sélection : ')
    .replace(/^未指派给 @/, 'non attribué à @')
}

export const WAKE_FR = Object.freeze({
  // --- queue d'élément (buildWakeSections) ---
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
  isoDir: (dir, branch) => `【Espace de travail isolé】${dir} (branche ${branch}) — travaille dans ce répertoire, pousse cette branche et ouvre une demande de fusion. Retire le worktree avec git worktree remove une fois le travail terminé.`,
  isoError: (error) => `【Échec de l'isolation】${error} ; sois prudent cette fois et ne laisse rien de non commité après modification.`,
  goal: (goal) => `Objectif de cet élément : ${goal}`,
  identity: "【Identité de commit】Le gh de ce plugin est lié à un compte d'agent distinct. Pour une identité cohérente quand tu exécutes git / git push dans la session, demande à l'utilisateur le répertoire de config gh de ce compte et définis GH_CONFIG_DIR ; sinon les commits atterriront sur le compte de l'opérateur.",
  overflow: (more, rest) => `(${pl(more, 'autre', 'autres')} : ${rest}, à traiter après ce lot)`,
  whyHeader: '【Pourquoi ces éléments】',
  whyChanged: (n) => `${n} ${pl(n, 'changement', 'changements')} au total ce tour-ci`,
  whyBatchPriority: (n) => `${n} ${pl(n, 'premier', 'premiers')} par priorité (les réouverts en tête)`,
  whyBatch: (n) => `${n} ${pl(n, 'premier', 'premiers')} par priorité`,
  whySkipped: (total, reasons, etc) => `${total} ${pl(total, 'ignoré', 'ignorés')} ce tour-ci (${reasons}${etc})`,
  whyEtc: ' etc.',
  whySep: ' ; ',
  whyListSep: ', ',
  access: (note) => `【Note d'accès】${note}`,
  criteriaHeader: "【Critères d'achèvement】",
  headerFirstSync: (brand, repo, n) => `【${brand}】${repo} — première synchronisation. ${n} ${pl(n, 'élément en attente était déjà présent', 'éléments en attente étaient déjà présents')} dans le dépôt.`,
  headerNew: (brand, repo, n) => `【${brand}】${repo} — ${n} ${pl(n, 'nouvelle activité', 'nouvelles activités')}.`,
  nextBase: "Ensuite : lis le fichier AGENTS.md du dépôt pour décider de la suite à donner au ticket. Consigne les résultats de vérification. ",
  nextGitee: "Une fois le ticket traité, réponds sur Gitee puis appelle watch_ack.",
  nextGitlab: "Une fois le ticket traité, réponds sur GitLab puis appelle watch_ack.",
  nextGithub: "Une fois le ticket traité, réponds sur GitHub puis appelle watch_ack.",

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
  mergeHeader: (brand, n) => `【${brand}】${n} changements survenus pendant ce petit intervalle, fusionnés en un :`,
  mergeSeparator: (i) => `— Changement ${i} —`,
  mergeCriteriaMarker: "【Critères d'achèvement】",
  mergeGoalMarker: "Objectif de cet élément :",
  mergeTailMarker: 'Ensuite :',
})

const MR_STATE_LABELS = {
  zh: {
    pipeline: { running: '运行中', pending: '等待中', success: '通过', failed: '失败', canceled: '已取消', skipped: '已跳过', manual: '手动', created: '已创建', waiting_for_resource: '等待资源', prepared: '准备中', scheduled: '已计划' },
    merge: { can_be_merged: '可合并', cannot_be_merged: '不可合并', checking: '检查中', unchecked: '未检查', discussion_not_resolved: '讨论未解决', unresolved_changes: '改动未解决', requested_changes_not_resolved: '评审意见未解决', status_not_approved: '未批准', status_not_ready_to_merge: '未就绪', merge_request_blocked: '被阻止', draft_status: '草稿', ci_must_pass: 'CI 必须通过', ci_still_running: 'CI 运行中', approvals_not_approved: '审批未通过' },
  },
  fr: {
    pipeline: { running: 'en cours', pending: 'en attente', success: 'réussie', failed: 'en échec', canceled: 'annulée', skipped: 'ignorée', manual: 'manuelle', created: 'créée', waiting_for_resource: 'en attente de ressource', prepared: 'préparation', scheduled: 'planifiée' },
    merge: { can_be_merged: 'fusionnable', cannot_be_merged: 'non fusionnable', checking: 'vérification', unchecked: 'non vérifiée', discussion_not_resolved: 'discussion non résolue', unresolved_changes: 'modifications non résolues', requested_changes_not_resolved: 'commentaires de revue en attente', status_not_approved: 'non approuvée', status_not_ready_to_merge: 'non prête', merge_request_blocked: 'bloquée', draft_status: 'brouillon', ci_must_pass: 'CI doit passer', ci_still_running: 'CI en cours', approvals_not_approved: 'approbations non passées' },
  },
}

function mrStateLine(mrState, locale) {
  if (!mrState || typeof mrState !== 'object') return ''
  const labels = MR_STATE_LABELS[locale] || MR_STATE_LABELS.zh
  const parts = []
  // #40 : trois états distincts — état connu / sans pipeline / inconnu.
  // `pipelineNone === true` → absence confirmée (détail MR obtenu) ; sans
  // statut, l'omission de la liste ou un détail illisible rendent « inconnu »
  // (jamais confondu avec « sans pipeline »).
  const pipePrefix = locale === 'fr' ? 'Pipeline : ' : '流水线：'
  if (mrState.pipelineStatus) {
    const key = String(mrState.pipelineStatus)
    parts.push(pipePrefix + (labels.pipeline[key] || key))
  } else if (mrState.pipelineNone === true) {
    parts.push(pipePrefix + (locale === 'fr' ? 'sans pipeline' : '无流水线'))
  } else {
    parts.push(pipePrefix + (locale === 'fr' ? 'inconnu' : '未知'))
  }
  if (mrState.mergeStatus) {
    const key = String(mrState.mergeStatus)
    parts.push((locale === 'fr' ? 'Fusion : ' : '合并：') + (labels.merge[key] || key))
  }
  if (parts.length === 0) return ''
  return (locale === 'fr' ? 'État de la MR : ' : 'MR 状态：') + parts.join(' · ')
}

export function buildMrWakeText(opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const locale = normalizeWakeLocale(options.locale)
  let text = buildPrWakeText({ ...options, provider: 'gitlab' })
  const stateLine = mrStateLine(options.mrState, locale)
  if (stateLine) text += '\n' + stateLine
  const rest = Number(options.more) || 0
  if (locale !== 'fr' && rest > 0) {
    const shown = Array.isArray(options.comments) ? options.comments.length : 0
    text += '\n\n还有 ' + rest + ' 条评论没展开（本条唤醒只展开前 ' + shown + ' 条，其余下轮继续）'
  }
  return text
}
