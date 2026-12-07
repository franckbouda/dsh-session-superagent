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
