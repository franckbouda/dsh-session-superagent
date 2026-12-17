export const FAST_SKIPS = [
  {
    name: 'Autocontrôle',
    label: 'Autocontrôle',
    why: 'Exécute plusieurs injections de défauts et relance les contrôles.',
    risk: 'Un contrôle peut rester vert malgré le défaut qu’il est censé détecter.',
  },
  {
    name: 'Observation dans DSH',
    label: 'Essai `smoke:observe`',
    why: 'Utilise un hôte simulé et interroge GitHub avec `gh` lorsque `DSH_SMOKE_HOST=1`.',
    risk: 'Un écart de filtrage ou de réveil sur les données de GitHub peut passer inaperçu.',
  },
]

export const CHECKS = [
  // 40 contrôles enregistrés dans les deux modes (décompte compris).
  { name: 'Tests unitaires' },
  { name: 'Décompte des tests' },
  { name: 'Tests ignorés visibles' },
  { name: 'Répertoires temporaires' },
  { name: 'Conseils en cas d’erreur' },
  { name: 'Références à la base' },
  { name: 'Sémantique React' },
  { name: 'Syntaxe JavaScript' },
  { name: 'Cohérence des versions' },
  { name: 'Routes HTTP' },
  { name: 'Contenu du paquet' },
  { name: 'Montage hors ligne' },
  { name: 'Liens internes' },
  { name: 'Frontières des modules' },
  { name: 'Isolation des sessions' },
  { name: 'Cycle de vie de l’isolation' },
  { name: 'Textes du réveil' },
  { name: 'Textes du panneau' },
  { name: 'Liste de recette' },
  { name: 'Contrat JSON' },
  { name: 'Références aux contrôles' },
  { name: 'Contraste' },
  { name: 'Cohérence de la documentation' },
  { name: 'Longueur des lignes' },
  { name: 'Densité d’information' },
  { name: 'Identifiants documentés' },
  { name: 'Sources de la base' },
  { name: 'Codes de sortie' },
  { name: 'Documentation des modes' },
  { name: 'Cas de régression' },
  { name: 'Liste des régressions' },
  { name: 'Textes dupliqués' },
  { name: 'README et comportement' },
  { name: 'Taille de la réponse du panneau' },
  { name: 'Croissance de l’état' },
  { name: 'Aperçu dans les deux thèmes' },
  { name: 'Règles des outils' },
  { name: 'Glossaire' },
  { name: 'Audit de l’interface' },
  { name: 'Nombre de contrôles publié' },
  // 5 contrôles conditionnels — mode et omission d'environnement explicites.
  { name: 'Autocontrôle', fullOnly: true },
  { name: 'Cohérence du profil', env: 'profile' },
  { name: 'Observation dans DSH', fullOnly: true, env: 'smokeHost' },
  { name: 'Attribution des contributions', env: 'pr' },
  { name: 'Cohérence de la livraison', env: 'maintenance' },
]

/**
 * #68 : décompte attendu pour un mode + des faits d'environnement explicites.
 * Fonction pure — testée pour rapide / complet / PR / profil / maintenance / smoke.
 */
export function expectedCount({ fast = true, profile = false, smokeHost = false, pr = false, maintenance = false } = {}) {
  let n = 0
  for (const check of CHECKS) {
    if (check.fullOnly && fast) continue
    if (check.env === 'profile' && !profile) continue
    if (check.env === 'smokeHost' && !smokeHost) continue
    if (check.env === 'pr' && !pr) continue
    if (check.env === 'maintenance' && !maintenance) continue
    n += 1
  }
  return n
}

/**
 * Visibilité CI : transformer un contrôle en échec en annotation GitHub Actions
 * (commande de workflow `::error::`). Les annotations sont lisibles via l'API
 * (check-runs/{id}/annotations) sans parcourir les logs bruts — lesquels
 * contiennent des séquences d'échappement de terminal que les outils de lecture
 * refusent. Pure — testée.
 *
 * Format : `::error title=preflight <nom>::<détail>`. Le titre ne doit contenir
 * ni « : » ni « , » ; le détail est aplati sur une ligne et le « % » échappé.
 */
export function annotationFor(name, detail) {
  const flat = (s) => String(s == null ? '' : s).replace(/[%\r\n]+/g, (c) => (c === '%' ? '%25' : ' ')).replace(/[,=:]/g, ' ').trim().slice(0, 400)
  return '::error title=preflight ' + flat(name) + '::' + flat(detail)
}

export function checkDocClaims({ rel = '', text = '', expectedFast, expectedFull } = {}) {
  const bad = []
  const legal = new Set([expectedFast, expectedFull].filter((n) => Number.isFinite(n)))
  for (const line of String(text).split(String.fromCharCode(10))) {
    if (/historique|comptait|référence/i.test(line)) continue
    const claims = new Set()
    // Les anciennes références importées peuvent conserver un suffixe en idéogrammes.
    for (const m of line.matchAll(/pr[eé]flight[^\n]{0,24}?(?<![0-9])(\d{1,3})\s*(?:vérifications?|\p{Script=Han}+)/giu)) claims.add(Number(m[1]))
    for (const m of line.matchAll(/(?<![0-9])(\d{1,3})\s*contrôles?\s+(?:rapides|complets)/gi)) claims.add(Number(m[1]))
    for (const n of claims) {
      if (!legal.has(n)) {
        bad.push(rel + ' annonce « ' + n + ' » → totaux attendus ' + [...legal].sort((a, b) => a - b).join(' / '))
      }
    }
  }
  return bad
}
