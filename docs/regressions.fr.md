# Cas de régression du preflight

Chaque cas injecte un défaut et vérifie que le contrôle correspondant échoue. Pour lancer ces cas seuls, exécutez `node scripts/regression-cases.mjs`.

| Contrôle | Défaut simulé | Référence |
|---|---|---|
| Décompte des tests | Fausser le nombre de tests dans le README. | [Fiche technique](kb/readme-numbers-come-from-code.md) |
| Textes dupliqués | Ajouter deux phrases françaises identiques au client. | [Fiche technique](kb/recurring-theme-means-missing-check.md) |
| Contenu du paquet | Retirer un fichier requis de la liste de publication. | [Fiche technique](kb/pack-check-both-directions.md) |
| Modes du preflight | Introduire un écart dans le document des modes. | [Fiche technique](kb/cheap-mode-needs-a-contract.md) |
| Compteurs d’état | Forcer le nombre de veilles hors plage à zéro. | [Fiche technique](kb/counters-must-partition.md) |

Pour régénérer ce document, exécutez `node scripts/render-regression-doc.mjs --write`.
