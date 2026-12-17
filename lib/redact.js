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
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, // Bloc SSH ou PEM complet
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, // Bloc PEM tronqué. Masquer jusqu’à la fin du texte.
  /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?-----END PGP PRIVATE KEY BLOCK-----/g,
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
