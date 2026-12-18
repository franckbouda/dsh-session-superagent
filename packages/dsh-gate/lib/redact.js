// Avant toute revue sémantique, masquer les secrets reconnaissables.
// Les empreintes et les jetons sans préfixe exigent un contexte explicite.
import { maskImportedTokens } from './imported.js'

/** Motifs exclus du texte transmis. */
export const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g, // GitLab PAT
  /xox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /sk_live_[A-Za-z0-9]{20,}/g, // Stripe
  /npm_[A-Za-z0-9]{30,}/g, // Jeton npm d’automatisation
  /AIza[0-9A-Za-z_-]{35}/g, // Clé d’API Google
  /AKIA[0-9A-Z]{16}/g, // AWS access key id
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWT
  // Dès la première ouverture, aller jusqu’à la fermeture du même type ou à la fin du texte.
  // Sans cette dernière possibilité, chaque ouverture tronquée relancerait la recherche de fin.
  /-----BEGIN ([A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END \1-----|$)/g,
  /Authorization:\s*(?:token|Bearer|Basic)\s+\S+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s]+@/gi,
  /[?&](?:access_token|api_key|apikey|private_token)=[^&\s"']+/gi,
  /\b(?:gitee|jeton privé|access[_ ]?token)[^\n]{0,20}?\b[0-9a-f]{32}\b/gi,
]

/** Remplacer chaque secret détecté par trois astérisques. */
export function redact(text) {
  let out = String(text ?? '')
  for (const re of SECRET_PATTERNS) out = out.replace(re, '***')
  return maskImportedTokens(out)
}

/** Vérifier si le texte contient un secret reconnaissable. */
export function hasSecret(text) {
  const value = String(text ?? '')
  return maskImportedTokens(value) !== value || SECRET_PATTERNS.some((re) => {
    re.lastIndex = 0
    const hit = re.test(value)
    re.lastIndex = 0
    return hit
  })
}
