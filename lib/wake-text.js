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

// Le builder MR (issue #9) réutilise buildPrWakeText (pr-watch.js) pour le zh — les chaînes zh
// sont verrouillées par les tests et les habitudes ; la délégation garantit l'identité byte à
// byte. Le fr est intégralement dans ce fichier.
import { buildPrWakeText } from './pr-watch.js'

/** Locale de réveil supportée : « fr » active le français ; tout le reste retombe sur zh. */
export function normalizeWakeLocale(locale) {
  const tag = String(locale || '').trim().toLowerCase().replaceAll('_', '-')
  return tag === 'fr' || tag.startsWith('fr-') ? 'fr' : 'zh'
}

/** Pluriel français simple : 1 → singulier, le reste → pluriel. */
const pl = (n, one, many) => (Number(n) === 1 ? one : many)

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
  isoDir: (dir, branch) => `【Espace de travail isolé】${dir} (branche ${branch}) — ne modifie que ici, pousse cette branche et ouvre une PR, ne touche pas au dépôt principal ; supprime-le avec git worktree remove une fois fini.`,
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
  headerFirstSync: (brand, repo, n) => `【${brand}】${repo} — première synchronisation : ${n} élément(s) en attente dans le dépôt (déjà là avant, pas tout juste survenus) :`,
  headerNew: (brand, repo, n) => `【${brand}】${repo} — ${n} nouvelle(s) activité(s) :`,
  nextBase: "Ensuite : lis d'abord l'AGENTS.md du dépôt pour trancher « réparer / répondre / en attente » ; sans résultat de test, rien n'est considéré comme terminé ; ",
  nextGitee: "dès qu'un élément est traité, fais le retour sur Gitee (via le web ou l'API) + pose l'étiquette watch_ack, sans élargir le périmètre.",
  nextGitlab: "dès qu'un élément est traité, fais le retour sur GitLab (via le web ou l'API) + pose l'étiquette watch_ack, sans élargir le périmètre.",
  nextGithub: "dès qu'un élément est traité, fais le retour sur GitHub + pose l'étiquette watch_ack, sans élargir le périmètre.",

  // --- wakeCriteria ---
  critWhat: "Ce qui a changé : liste des fichiers + une phrase sur pourquoi (ne pas écrire seulement « corrigé »)",
  critHow: "Comment c'est vérifié : tests/commandes exécutés + résultats ; s'ils ne peuvent pas l'être, explique clairement pourquoi",
  critWherePr: "Où faire le retour : pousse une branche et ouvre une PR, puis commente l'issue + pose l'étiquette watch_ack",
  critWhere: "Où faire le retour : commente l'issue + pose l'étiquette watch_ack",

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
  prReview: '·en attente de review',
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

// ---------------------------------------------------------------------------
// Texte de réveil MR GitLab (issue #9) — zh + fr intégralement dans ce fichier
// (couche i18n).
//
// Pourquoi ne pas réutiliser directement buildPrWakeText (lib/pr-watch.js) : ses
// chaînes sont codées en zh (existant, verrouillé par les tests et les habitudes
// client ; les critères d'achèvement de #9 exigent en même temps « chemins PR
// github/gitee inchangés »). Le réveil MR demande bilingue zh+fr + une ligne
// d'état spécifique GitLab (pipeline / fusionnable), donc un builder autonome.
// Le zh délègue à buildPrWakeText (identité byte à byte avec le format PR) ;
// le fr est tout ici. L'en-tête `【PR 响应】` est conservé à l'identique dans
// les deux langues — c'est l'ancre machine de wakeSourceFacts, et un MR est un
// PR dans le modèle de ce plugin.
// ---------------------------------------------------------------------------

const MR_STATE_LABELS = {
  zh: {
    pipeline: { running: '运行中', pending: '等待中', success: '通过', failed: '失败', canceled: '已取消', skipped: '已跳过', manual: '手动', created: '已创建', waiting_for_resource: '等待资源', prepared: '准备中', scheduled: '已计划' },
    merge: { can_be_merged: '可合并', cannot_be_merged: '不可合并', checking: '检查中', unchecked: '未检查', discussion_not_resolved: '讨论未解决', unresolved_changes: '改动未解决', requested_changes_not_resolved: '评审意见未解决', status_not_approved: '未批准', status_not_ready_to_merge: '未就绪', merge_request_blocked: '被阻止', draft_status: '草稿', ci_must_pass: 'CI 必须通过', ci_still_running: 'CI 运行中', approvals_not_approved: '审批未通过' },
  },
  fr: {
    pipeline: { running: 'en cours', pending: 'en attente', success: 'réussie', failed: 'en échec', canceled: 'annulée', skipped: 'ignorée', manual: 'manuelle', created: 'créée', waiting_for_resource: 'en attente de ressource', prepared: 'préparation', scheduled: 'planifiée' },
    merge: { can_be_merged: 'fusionnable', cannot_be_merged: 'non fusionnable', checking: 'vérification', unchecked: 'non vérifiée', discussion_not_resolved: 'discussion non résolue', unresolved_changes: 'modifications non résolues', requested_changes_not_resolved: 'commentaires de review non résolus', status_not_approved: 'non approuvée', status_not_ready_to_merge: 'non prête', merge_request_blocked: 'bloquée', draft_status: 'brouillon', ci_must_pass: 'CI doit passer', ci_still_running: 'CI en cours', approvals_not_approved: 'approbations non passées' },
  },
}

function mrStateLine(mrState, locale) {
  if (!mrState || typeof mrState !== 'object') return ''
  const labels = MR_STATE_LABELS[locale] || MR_STATE_LABELS.zh
  const parts = []
  if (mrState.pipelineStatus) {
    const key = String(mrState.pipelineStatus)
    parts.push((locale === 'fr' ? 'Pipeline : ' : '流水线：') + (labels.pipeline[key] || key))
  }
  if (mrState.mergeStatus) {
    const key = String(mrState.mergeStatus)
    parts.push((locale === 'fr' ? 'Fusion : ' : '合并：') + (labels.merge[key] || key))
  }
  if (parts.length === 0) return ''
  return (locale === 'fr' ? 'État du MR : ' : 'MR 状态：') + parts.join(' · ')
}

function shortOidFr(oid) {
  const s = String(oid || '')
  return s.length > 10 ? s.slice(0, 10) + '…' : s
}

function reviewStateTextFr(state) {
  const s = String(state || '')
  if (s === 'APPROVED') return 'approuvée'
  if (s === 'CHANGES_REQUESTED') return 'modifications demandées'
  return 'commentée'
}

/** Réveil MR en fr — structure identique à buildPrWakeText (zh), chaînes toutes ici. */
function buildMrWakeTextFr(opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const comments = Array.isArray(options.comments) ? options.comments : []
  const reviews = Array.isArray(options.reviews) ? options.reviews : []
  const commit = String(options.commit ?? '').trim()
  const base = String(options.base ?? '')
  const number = String(options.number ?? '')
  // Titre machine : mêmes ancres que le zh (`【PR 响应】`, jetons de cause) — wakeSourceFacts les reconnaît.
  const parts = []
  if (comments.length > 0) parts.push(comments.length + ' nouveau(x) commentaire(s)')
  if (reviews.length > 0) parts.push(reviews.length + ' nouvelle(s) review(s)')
  if (commit) parts.push('commit ' + shortOidFr(commit))
  const headline = parts.length === 0
    ? '【PR 响应】' + base + '#' + number + ' — nouvelle(s) activité(s)'
    : '【PR 响应】' + base + '#' + number + ' — ' + parts.join(', ')
  const lines = [headline, '', 'PR : ' + String(options.title ?? ''), 'Branche : ' + String(options.branch ?? '')]
  for (const review of reviews) {
    const item = review && typeof review === 'object' ? review : {}
    const inline = Number(item.inlineCount) || 0
    lines.push('Review : ' + String(item.author ?? '') + ' (pas vous) ' + reviewStateTextFr(item.state))
    // GitLab ne renvoie pas l'heure d'approbation : on saute la ligne plutôt que d'afficher « Date : » vide.
    if (item.submittedAt) lines.push('Date : ' + String(item.submittedAt))
    if (inline > 0) lines.push('Commentaires en ligne : ' + inline + ' (le texte est sur la page Files changed du MR, à consulter vous-même)')
    lines.push('')
  }
  for (const comment of comments) {
    const item = comment && typeof comment === 'object' ? comment : {}
    const body = String(item.body ?? '').trim()
    lines.push('Commenter : ' + String(item.author ?? '') + ' (pas vous)')
    if (item.createdAt) lines.push('Date : ' + String(item.createdAt))
    lines.push('')
    const bodyLines = body.length > 0 ? body.split(/\r\n|\n|\r/) : ['']
    for (const line of bodyLines) lines.push('> ' + line)
    lines.push('')
  }
  if (commit) {
    lines.push('Nouveau commit : ' + shortOidFr(commit) + " (l'auteur a poussé du code — synchronise avant de relire)")
    lines.push('')
  }
  const auditMode = String(options.auditMode === 'inline' ? 'inline' : 'subagent')
  const audits = []
  if (options.audit === true) audits.push('audit')
  if (options.adversarialAudit === true) audits.push('audit adversarial')
  const review = audits.length > 0
    ? 'auto-relise (' + auditMode + ' : ' + audits.join(' et ') + ')'
    : 'auto-relise'
  lines.push('Suite : lire les commentaires → synchroniser la branche distante → modifier le code → ' + review + ' → committer → répondre')
  if (options.goal) lines.push('Objectif : ' + String(options.goal))
  // Pied de page identique au zh (état MR + troncature) — voir buildMrWakeText.
  const stateLine = mrStateLine(options.mrState, 'fr')
  if (stateLine) { lines.push(stateLine) }
  const rest = Number(options.more) || 0
  if (rest > 0) {
    const shown = comments.length
    lines.push('Encore ' + rest + ' commentaire(s) non affichés (cette alerte n\'en montre que ' + shown + ', le reste au prochain tour ou sur la page du MR)')
  }
  return lines.join('\n')
}

/**
 * Texte de réveil MR GitLab (zh + fr).appelé uniquement par la branche gitlab de pollPrOnce.
 *
 * zh : délègue à buildPrWakeText (identique byte à byte au réveil github/gitee) puis
 * ajoute la ligne d'état MR et la ligne « N commentaires non dépliés » (le chemin
 * github/gitee fait cette ligne à l'extérieur ; ici le builder la gère en interne
 * pour que la branche fr partage la même entrée).
 */
export function buildMrWakeText(opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const locale = normalizeWakeLocale(options.locale)
  if (locale === 'fr') return buildMrWakeTextFr(options)
  let text = buildPrWakeText(options)
  const stateLine = mrStateLine(options.mrState, 'zh')
  if (stateLine) text += '\n' + stateLine
  const rest = Number(options.more) || 0
  if (rest > 0) {
    const shown = Array.isArray(options.comments) ? options.comments.length : 0
    text += '\n\n还有 ' + rest + ' 条评论没展开（本条唤醒只展开前 ' + shown + ' 条，其余下轮继续）'
  }
  return text
}
