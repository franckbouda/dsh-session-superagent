# Liste de recette du preflight

Le preflight déclare **45** contrôles. Chaque ligne précise le défaut visé et sa référence.

| Nº | Contrôle | Défaut visé | Référence | Défaut injecté |
|---|---|---|---|---|
| 1 | Tests unitaires | Détecter les régressions du moteur, des routes et du panneau. | [fake-pass.md](kb/fake-pass.md) | ⛔ |
| 2 | Décompte des tests | Comparer le décompte du README au résultat du moteur de tests. | [prose-numbers-drift.md](kb/prose-numbers-drift.md) | ✅ |
| 3 | Tests ignorés visibles | Signaler les cas qui n’exécutent pas leurs assertions. | [fake-pass.md](kb/fake-pass.md) | — |
| 4 | Répertoires temporaires | Repérer les profils et fichiers temporaires qui échappent au nettoyage. | [temp-dir-leak.md](kb/temp-dir-leak.md) | ✅ |
| 5 | Conseils en cas d’erreur | Détecter les conseils absents ou trop longs. | [error-must-have-next-step.md](kb/error-must-have-next-step.md) | ✅ |
| 6 | Références à la base | Relier les règles métier aux fichiers qui les implémentent. | [attention-list-order-is-a-decision.md](kb/attention-list-order-is-a-decision.md) | — |
| 7 | Sémantique React | Éviter de lire `props.key` ou de modifier des propriétés gelées. | [test-harness-must-match-runtime.md](kb/test-harness-must-match-runtime.md) | — |
| 8 | Autocontrôle | Détecter un contrôle qui reste vert lorsqu’on introduit le défaut attendu. | [gate-mutation-check.md](kb/gate-mutation-check.md) | ⛔ |
| 9 | Syntaxe JavaScript | Détecter une erreur de syntaxe avant de charger le plugin. | CHANGELOG 0.9.44 | ✅ |
| 10 | Cohérence du profil | Repérer une copie de développement manquante ou obsolète. | [limits-must-track-code.md](kb/limits-must-track-code.md) | ✅ |
| 11 | Cohérence des versions | Détecter les écarts entre le paquet, le client, le badge et le journal. | [version-drift-inside.md](kb/version-drift-inside.md) | ✅ |
| 12 | Routes HTTP | Comparer les routes enregistrées à la surface attendue. | CHANGELOG 0.9.31 | ✅ |
| 13 | Contenu du paquet | Détecter un fichier requis absent ou un artefact de développement publié. | README.md | ✅ |
| 14 | Montage hors ligne | Détecter un échec de chargement ou d’enregistrement des routes. | [offline-mount-smoke.md](kb/offline-mount-smoke.md) | ✅ |
| 15 | Liens internes | Détecter les liens rompus et les écarts dans l’index de la base. | [identifier-drift.md](kb/identifier-drift.md) | ✅ |
| 16 | Frontières des modules | Prévenir les dépendances directes entre la décision, la planification et la livraison. | docs/architecture.fr.md | — |
| 17 | Isolation des sessions | Vérifier que deux sessions travaillant sur le même dépôt restent indépendantes. | [concurrent-isolation.md](kb/concurrent-isolation.md) | ⛔ |
| 18 | Cycle de vie de l’isolation | Vérifier le nettoyage des worktrees et l’intégrité de la copie principale. | [verify-isolation-chain.md](kb/verify-isolation-chain.md) | ⛔ |
| 19 | Textes du réveil | Détecter un changement involontaire dans le message de réveil. | [copy-snapshot.md](kb/copy-snapshot.md) | ✅ |
| 20 | Textes du panneau | Détecter un changement involontaire dans les libellés de l’interface. | [copy-snapshot.md](kb/copy-snapshot.md) | ✅ |
| 21 | Liste de recette | Exiger une explication pour chaque nouveau contrôle. | [explainable-gates.md](kb/explainable-gates.md) | ✅ |
| 22 | Contrat JSON | Vérifier la correspondance du document et des champs déclarés. | [field-stability-manifest.md](kb/field-stability-manifest.md) | ✅ |
| 23 | Références aux contrôles | Repérer les références à des numéros dont l’ordre peut changer. | [prose-numbers-drift.md](kb/prose-numbers-drift.md) | — |
| 24 | Contraste | Détecter une dégradation du contraste d’un texte ou d’un contrôle. | [contrast-baseline.md](kb/contrast-baseline.md) | — |
| 25 | Cohérence de la documentation | Détecter les noms d’outils, routes, versions et chemins devenus invalides. | [audit-false-positives.md](kb/audit-false-positives.md) | ✅ |
| 26 | Longueur des lignes | Détecter les lignes de réveil difficiles à parcourir. | [line-length-limit.md](kb/line-length-limit.md) | ✅ |
| 27 | Densité d’information | Garder accessibles les actions importantes dès le premier écran. | [information-density.md](kb/information-density.md) | ✅ |
| 28 | Identifiants documentés | Repérer des noms d’outils ou de routes périmés. | [identifier-drift.md](kb/identifier-drift.md) | ⛔ |
| 29 | Sources de la base | Vérifier les versions citées et l’existence des références techniques. | [audit-kb-claims.md](kb/audit-kb-claims.md) | ✅ |
| 30 | Codes de sortie | Détecter un script qui annonce un échec et retourne un statut de succès. | [found-problem-but-exit-zero.md](kb/found-problem-but-exit-zero.md) | — |
| 31 | Documentation des modes | Vérifier que les omissions du mode rapide sont documentées. | scripts/render-preflight-modes.mjs | — |
| 32 | Cas de régression | Vérifier qu’un défaut injecté fait échouer le contrôle correspondant. | [recurring-theme-means-missing-check.md](kb/recurring-theme-means-missing-check.md) · CHANGELOG 0.9.109 | — |
| 33 | Liste des régressions | Vérifier que la liste publiée correspond aux cas exécutés. | scripts/render-regression-doc.mjs | — |
| 34 | Textes dupliqués | Repérer un libellé complet recopié dans le code. | CHANGELOG 0.9.103 | — |
| 35 | README et comportement | Comparer les paramètres, chemins et outils présentés au code. | scripts/verify-readme-claims.mjs | — |
| 36 | Taille de la réponse du panneau | Surveiller le volume de l’état demandé régulièrement par le panneau. | scripts/measure-state.mjs | — |
| 37 | Croissance de l’état | Détecter un historique dont le volume ne reste pas borné. | [measure-before-trimming.md](kb/measure-before-trimming.md) · CHANGELOG 0.9.95 | — |
| 38 | Aperçu dans les deux thèmes | Vérifier le rendu du panneau en clair et en sombre. | [information-density.md](kb/information-density.md) | ✅ |
| 39 | Règles des outils | Détecter un écart entre les descriptions d’outils et les règles documentées. | [tool-panel-parity.md](kb/tool-panel-parity.md) | — |
| 40 | Glossaire | Repérer les termes visibles qui manquent d’explication. | [jargon-audit.md](kb/jargon-audit.md) | — |
| 41 | Audit de l’interface | Repérer les couleurs fixes et les contrôles sans nom accessible. | [information-density.md](kb/information-density.md) | ✅ |
| 42 | Observation dans DSH | Vérifier le filtrage et le réveil sur GitHub avec un hôte DSH simulé. | README.md | ⛔ |
| 43 | Attribution des contributions | Détecter l’intégration d’un travail repris sans l’attribution attendue. | PR nº 49 et nº 43 | ⛔ |
| 44 | Cohérence de la livraison | Vérifier la version, le journal, le badge et le tag attendus. | MAINTENANCE.md | — |
| 45 | Nombre de contrôles publié | Détecter un écart entre le nombre annoncé et les contrôles exécutés. | CHANGELOG 2.0.84 | — |

✅ Le défaut est injecté par le contrôle automatique. — Injection absente. ⚠️ Le résultat ne réagit pas à l’injection. ⛔ La raison de l’exemption figure dans `test/fixtures/gate-coverage.json`.
Les injections couvrent **20/45** contrôles.

---

Après un changement du preflight, actualisez la liste avec `node scripts/render-acceptance.mjs --write`. Ajoutez une explication et une référence pour chaque nouveau contrôle.
