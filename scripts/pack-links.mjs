// #57 : vérification des liens relatifs des fichiers packagés.
//
// Pourquoi : un guide qui pointe vers un fichier non packagé donne un lien mort
// à l'installation (npm pack ne prend que les fichiers du champ `files`).
// La sonde #57 en a trouvé un : packages/dsh-gate/README.fr.md → gates/default.json
// (à l’époque, seul lib/display-fr.js était publié depuis ce sous-dossier).
//
// `findBrokenLinks` est pur : on lui donne les fichiers packagés (chemin + texte),
// il résout chaque lien relatif par rapport à l'arbre du TARBALL (pas du dépôt) —
// une cible n'existe que si elle est elle-même packagée (ou si un fichier packagé
// commence par `cible/`, pour les liens vers un dossier).
import { dirname, join, normalize } from 'node:path'

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g

export function findBrokenLinks(fileReports, packedPaths = null) {
  // `packedPaths` : l'ensemble COMPLET des fichiers packagés (toutes extensions) —
  // sans lui, un lien vers un .js/.png « packagé mais absent de la liste scannée »
  // serait déclaré cassé à tort. Défaut : les chemins de `fileReports` eux-mêmes.
  const packed = new Set(packedPaths || fileReports.map((f) => f.path))
  const packedList = [...packed]
  const broken = []
  for (const f of fileReports) {
    const dir = dirname(f.path)
    for (const m of String(f.text || '').matchAll(LINK_RE)) {
      const raw = m[1]
      if (/^(?:https?:|mailto:|#)/i.test(raw)) continue
      // Ancre (#section) : on ne résout que la partie fichier — l'ancre ne
      // change pas l'existence du fichier cible.
      const target = raw.split('#')[0]
      if (!target) continue
      let decoded = target
      try { decoded = decodeURI(target) } catch { /* cible mal encodée : brute */ }
      const resolved = normalize(join(dir, decoded))
      if (packed.has(resolved)) continue
      // Lien vers un dossier : valide si des fichiers packagés vivent dessous
      // (le slash final du cible est déjà dans `resolved` — pas de double slash).
      const dirPrefix = resolved.endsWith('/') ? resolved : resolved + '/'
      if (packedList.some((p) => p.startsWith(dirPrefix))) continue
      broken.push({ file: f.path, target })
    }
  }
  return broken
}
