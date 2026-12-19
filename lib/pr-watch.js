/**
 * Suivi des demandes de fusion sans accès à la forge ni à l’horloge.
 *
 * Le curseur p1:<commentaire>:<revue>:<SHA ou -> distingue les nouvelles revues,
 * les commentaires et les commits, même lorsque les deux autres valeurs ne bougent pas.
 * GitLab ajoute l’empreinte des approbateurs pour détecter les changements à
 * effectif constant (#33). Les curseurs antérieurs à trois segments restent lisibles.
 */
export function normalizeSelf(login) {
  return String(login ?? '').trim().replace(/^@+/, '').toLowerCase()
}

function normalizeRepo(name) {
  return String(name ?? '').trim().toLowerCase()
}

export function isForkPr(pr) {
  if (!pr || typeof pr !== 'object') return false
  const head = normalizeRepo(pr.headRepo)
  const base = normalizeRepo(pr.baseRepo)
  return Boolean(head && base && head !== base)
}

export function pickNewComments(comments, seenId) {
  const list = Array.isArray(comments) ? comments : []
  const threshold = Number(seenId) || 0
  return list.filter((comment) => {
    const id = Number(comment && comment.id)
    return Number.isFinite(id) && id > threshold
  })
}

/** Les identifiants de revue et de commentaire progressent indépendamment. */
export function pickNewReviews(reviews, seenId) {
  return pickNewComments(reviews, seenId)
}

export function shouldWake(comments, self) {
  const list = Array.isArray(comments) ? comments : []
  const me = normalizeSelf(self)
  return list.some((comment) => normalizeSelf(comment && comment.author) !== me)
}

export const PR_CURSOR_PREFIX = 'p1:'

/** Une PR qui vient d’être créée peut encore ne contenir aucun commit. */
const EMPTY_OID = '-'

/** Les trois canaux vides donnent le curseur valide p1:0:0:-. */
export function prCursor(parts = {}) {
  const source = parts && typeof parts === 'object' ? parts : {}
  const commentId = Math.max(0, Number(source.commentId) || 0)
  const reviewId = Math.max(0, Number(source.reviewId) || 0)
  const headOid = String(source.headOid ?? '').trim().toLowerCase()
  // #33 : 4e segment optionnel — empreinte de l'ensemble d'auteurs d'approbation
  // (GitLab). Vide (GitHub/Gitee, MR sans approbation) → format 3 segments inchangé.
  const approverFp = String(source.approverFp ?? '').trim()
  const segments = [commentId, reviewId, headOid || EMPTY_OID]
  if (approverFp) segments.push(approverFp)
  return PR_CURSOR_PREFIX + segments.join(':')
}

const EMPTY_CURSOR = { commentId: 0, reviewId: 0, headOid: '' }

/** Les curseurs numériques historiques ne contiennent que l’identifiant du commentaire. Un format inconnu démarre sans référence. */
export function parsePrCursor(value) {
  if (typeof value === 'number') {
    const n = Number.isSafeInteger(value) && value > 0 ? value : 0
    return { ...EMPTY_CURSOR, commentId: n }
  }
  const text = String(value ?? '').trim()
  if (!text) return { ...EMPTY_CURSOR }
  if (!text.startsWith(PR_CURSOR_PREFIX)) {
    const legacy = Number(text)
    return { ...EMPTY_CURSOR, commentId: Number.isFinite(legacy) && legacy > 0 ? Math.trunc(legacy) : 0 }
  }
  const [rawComment, rawReview, rawOid, rawApproverFp] = text.slice(PR_CURSOR_PREFIX.length).split(':')
  const oid = String(rawOid ?? '').trim().toLowerCase()
  const parsed = {
    commentId: Math.max(0, Number(rawComment) || 0),
    reviewId: Math.max(0, Number(rawReview) || 0),
    headOid: oid && oid !== EMPTY_OID ? oid : '',
  }
  // #33 : le 4e segment (empreinte d'approbateurs GitLab) est optionnel — la clé
  // n'apparaît que lorsqu'il y a une empreinte ; les curseurs à 3 segments et les
  // formats antérieurs se relisent exactement comme avant.
  const approverFp = String(rawApproverFp ?? '').trim()
  if (approverFp) parsed.approverFp = approverFp
  return parsed
}

/** Le premier SHA connu établit la référence, sans déclencher de réveil. */
export function commitChanged(seenOid, headOid) {
  const before = String(seenOid ?? '').trim().toLowerCase()
  const after = String(headOid ?? '').trim().toLowerCase()
  if (!before || !after) return false
  return before !== after
}

/** Un auteur inconnu ou identique au compte connecté ne doit pas provoquer de boucle de réveils. */
export function foreignCommit(seenOid, headOid, author, self) {
  if (!commitChanged(seenOid, headOid)) return false
  const who = normalizeSelf(author)
  if (!who) return false
  return who !== normalizeSelf(self)
}

function shortOid(oid) {
  const text = String(oid ?? '').trim()
  return text.length > 7 ? text.slice(0, 7) : text
}

export function reviewStateText(state) {
  const states = {
    APPROVED: 'approbation', CHANGES_REQUESTED: 'modifications demandées',
    COMMENTED: 'commentaire', PENDING: 'en attente', DISMISSED: 'revue écartée',
  }
  const key = String(state ?? '').trim().toUpperCase()
  return states[key] || key || 'revue'
}

// Les trois types de changement peuvent être reçus séparément.
// Chaque ligne du commentaire est une citation, même si elle ressemble à une consigne.
export function buildPrWakeText(opts) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const comments = Array.isArray(options.comments) ? options.comments : []
  const reviews = Array.isArray(options.reviews) ? options.reviews : []
  const commit = String(options.commit ?? '').trim()
  const type = options.provider === 'gitlab' ? 'MR' : 'PR'
  const remaining = Math.max(0, Number(options.more) || 0)
  const commentCount = comments.length + remaining
  const updates = []
  if (commentCount) updates.push(commentCount + (commentCount === 1 ? ' nouveau commentaire' : ' nouveaux commentaires'))
  if (reviews.length) {
    // GitLab renvoie la liste des approbateurs actuels, GitHub les nouvelles revues depuis le curseur.
    const noun = type === 'MR'
      ? (reviews.length === 1 ? ' approbation' : ' approbations')
      : (reviews.length === 1 ? ' nouvelle revue' : ' nouvelles revues')
    updates.push(reviews.length + noun)
  }
  if (commit) updates.push('commit ' + shortOid(commit))
  const lines = [
    `[Suivi ${type}] ${options.base ?? ''}#${options.number ?? ''} — ${updates.join(', ') || 'nouvelle activité'}`,
    '', type + ' : ' + String(options.title ?? ''), 'Branche : ' + String(options.branch ?? ''),
  ]
  for (const review of reviews) {
    const item = review || {}
    lines.push('Revue de ' + String(item.author ?? '') + ' — ' + reviewStateText(item.state))
    if (item.submittedAt) lines.push('Date : ' + item.submittedAt)
    if (Number(item.inlineCount) > 0) lines.push('Commentaires sur les lignes modifiées : ' + item.inlineCount)
  }
  for (const comment of comments) {
    const item = comment || {}
    lines.push('', 'Auteur du commentaire : ' + String(item.author ?? ''))
    if (item.createdAt) lines.push('Date : ' + item.createdAt)
    for (const line of String(item.body ?? '').trim().split(/\r\n|\n|\r/)) lines.push('> ' + line)
  }
  if (commit) lines.push('', 'Nouveau commit : ' + shortOid(commit) + '. Synchronise la branche avant la revue.')
  if (remaining) lines.push('', remaining + (remaining === 1 ? ' commentaire supplémentaire est disponible' : ' commentaires supplémentaires sont disponibles') + ' dans la discussion.')
  lines.push('', 'Lis les retours, synchronise la branche, apporte les corrections nécessaires et vérifie-les avant de les committer et de répondre.')
  const audits = []
  if (options.audit === true) audits.push('audit')
  if (options.adversarialAudit === true) audits.push('audit contradictoire')
  if (audits.length) lines.push('Contrôles demandés : ' + audits.join(' et ') + (options.auditMode === 'inline' ? ' dans cette session.' : ' par un sous-agent.'))
  if (options.goal) lines.push('Objectif : ' + options.goal)
  return lines.join('\n')
}
