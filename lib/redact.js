// Une erreur de forge peut reproduire les en-têtes envoyés. Un outil peut aussi recopier l’environnement
// ou une configuration. Appliquer redact() aux sorties destinées au modèle, y compris les réveils.
// Utiliser les préfixes propres aux services et exiger un contexte pour les motifs génériques.

/** Motifs à retirer des transcriptions. */
export const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g, // Jetons GitHub classiques et OAuth
  /github_pat_[A-Za-z0-9_]{20,}/g, // Jeton GitHub à permissions fines
  /glpat-[A-Za-z0-9_-]{20,}/g, // Jeton personnel GitLab
  /xox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /sk_live_[A-Za-z0-9]{20,}/g, // Stripe
  /npm_[A-Za-z0-9]{30,}/g, // Jeton d’automatisation npm
  /AIza[0-9A-Za-z_-]{35}/g, // Clé d’API Google
  /AKIA[0-9A-Z]{16}/g, // Identifiant de clé d’accès AWS
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWT
  // Dès la première ouverture, aller jusqu’à la fermeture du même type ou à la fin du texte.
  // Sans cette dernière possibilité, chaque ouverture tronquée relancerait la recherche de fin.
  /-----BEGIN ([A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END \1-----|$)/g,
  /Authorization:\s*(?:token|Bearer|Basic)\s+\S+/gi, // En-tête reproduit dans la réponse
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g, // Jeton Bearer sans en-tête
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s]+@/gi, // Identifiants dans une URL de base de données
  /[?&](?:access_token|api_key|apikey|private_token)=[^&\s"']+/gi, // Identifiants dans les paramètres de requête
  // Le jeton Gitee historique se compose de 32 chiffres hexadécimaux sans préfixe.
  // Exiger un indice dans les 20 caractères précédents pour épargner les empreintes MD5 et Git.
  // Les entrées importées peuvent employer l’ancienne mention du jeton.
  // La frontière ASCII \b ne reconnaît pas un ancien libellé Unicode en début de ligne.
  /(?:\b(?:gitee|jeton privé|access[_ ]?token)|\p{Script=Han}{2,12})[^\n]{0,20}?\b[0-9a-f]{32}\b/giu,
]

/** Remplacer les identifiants détectés par `***`. */
export function redact(text) {
  let out = String(text ?? '')
  for (const re of SECRET_PATTERNS) out = out.replace(re, '***')
  return out
}

/** Présentation uniquement. Ne jamais utiliser ce texte pour un envoi à la forge. */
export function displayExternal(value) {
  if (typeof value !== 'string') return value
  return value.replace(/[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]+(?:[ \t]+[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]+)*/gu, '[Texte externe masqué, voir la source]')
}

/** Signaler la présence d’un identifiant encore visible. */
export function hasSecret(text) {
  const value = String(text ?? '')
  return SECRET_PATTERNS.some((re) => {
    re.lastIndex = 0
    const hit = re.test(value)
    re.lastIndex = 0
    return hit
  })
}

// N’exposer que la cause d’une erreur système. Son message peut inclure
// les chemins source et destination, l’hôte, voire le corps de la requête.
const systemHints = {
  ENOSPC: 'Espace disque insuffisant. Libérez de l’espace.',
  EDQUOT: 'Quota de stockage atteint. Libérez de l’espace.',
  EACCES: 'Accès refusé. Vérifiez les droits sur le dossier de stockage.',
  EPERM: 'Opération refusée. Vérifiez les droits sur le dossier de stockage.',
  EROFS: 'Le stockage est en lecture seule.',
  EIO: 'Le stockage a signalé une erreur de lecture ou d’écriture.',
  EMFILE: 'Trop de fichiers ouverts. Fermez les applications inutilisées.',
  ENFILE: 'Trop de fichiers ouverts sur le système.',
  ENOENT: 'Fichier ou dossier de stockage introuvable.',
  ENOTDIR: 'Le dossier de stockage est invalide.',
  EISDIR: 'Un dossier occupe la place du fichier de stockage.',
  ECONNRESET: 'Connexion interrompue. Vérifiez le réseau.',
  ECONNREFUSED: 'Connexion refusée. Vérifiez le réseau.',
  EPIPE: 'Connexion interrompue. Vérifiez le réseau.',
  ENOTFOUND: 'Serveur introuvable. Vérifiez le réseau.',
  EAI_AGAIN: 'Résolution du nom du serveur indisponible.',
  ETIMEDOUT: 'Délai de connexion dépassé. Vérifiez le réseau.',
}

export function watchDiagnostic(error, source = 'watch') {
  const text = String(error?.message ?? error ?? '')
  // Les anciennes versions ne conservaient que le texte, parfois tronqué.
  const legacy = /(?:^|:\s+|getaddrinfo |connect |read |write )(E[A-Z_]{2,30})(?=[:\s]|$)/.exec(text)?.[1]
  const code = error?.code || error?.cause?.code || legacy
  if (typeof code === 'string' && Object.hasOwn(systemHints, code)) return systemHints[code] + ' (' + code + ')'
  const raw = error?.path || error?.dest || error?.syscall || legacy ||
    error?.cause?.path || error?.cause?.dest || error?.cause?.syscall ||
    (error?.code && !['MODULAR_CAS_CONFLICT', 'lock_busy', 'watcher_changed'].includes(error.code)) ||
    /(?:^|[\s('"=:])(?:\/[^\s]|[A-Za-z]:[\\/]|\\\\|(?:~|\.{1,2})[\\/])|https?:\/\/|[\r\n]|(?:^|\s)(?:Error|TypeError|SyntaxError):|^fetch failed\b/i.test(text)
  if (source === 'collect') return 'La collecte a échoué. Vérifiez la connexion à la forge.'
  if (raw) return source === 'storage' ? 'Échec de l’enregistrement de la surveillance.' : 'Échec de la surveillance. Vérifiez le stockage et la connexion.'
  return displayExternal(redact(text))
}

// Une exception de l’hôte peut contenir le message entier. Les anciens journaux
// la préfixaient par « throw: ». Ne jamais renvoyer le contenu de l’exception.
export function wakeDiagnostic(reason) {
  const text = String(reason ?? '')
  if (/^throw:/i.test(text)) {
    if (/session occupée|agent busy|session busy/i.test(text)) return 'Session occupée. Le réveil est différé.'
    return 'DSH n’a pas pu remettre le message à la session.'
  }
  return watchDiagnostic(text)
}
