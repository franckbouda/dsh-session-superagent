# Base de connaissances

Les **58 fiches** décrivent les décisions encore utiles pour intervenir sur SuperAgent et les contrôles qui les documentent. Les versions indiquées correspondent à l’amont.

Pour commencer, lire [la cohérence entre outils et panneau](tool-panel-parity.md), [les tests par injection de défauts](gate-mutation-check.md) et [le diagnostic des erreurs](error-must-have-next-step.md).

Chaque fiche indique sa source, le fonctionnement étudié, son application au plugin et l’état de sa mise en œuvre.

| Rubrique | Fiches |
|---|---:|
| Planification, quotas et isolation | 8 |
| Décisions et priorités | 11 |
| Fiabilité et état | 5 |
| Performances | 3 |
| Diagnostic et observabilité | 2 |
| Interface et utilisabilité | 9 |
| Ingénierie et documentation | 18 |
| Sécurité | 2 |

## Planification, quotas et isolation

- [Décaler les sondages avec une gigue](polling-jitter.md)
- [Adapter la fréquence au quota restant](rate-limit-adaptive.md)
- [Respecter Retry-After lors d’une limitation secondaire](rate-limit-secondary.md)
- [Vérifier la plage horaire avant de charger les données](active-hours-before-fetch.md)
- [Indiquer le temps restant avant un nouveau réveil](wake-cap-wait-visibility.md)
- [Limiter aussi le nombre de worktrees conservés](worktree-count-cap.md)
- [Vérifier le cycle complet d’un worktree](verify-isolation-chain.md)
- [Tester l’indépendance des exécutions concurrentes](concurrent-isolation.md)

## Décisions et priorités

- [Expliquer un élément écarté par les filtres](filter-explainability.md)
- [Interpréter la réouverture d’un élément précédemment écarté](state-reason.md)
- [Rendre les pondérations configurables](priority-configurable.md)
- [Distinguer l’affectation observée et l’hypothèse de prise en charge](assignment-signal.md)
- [Documenter les signaux de tri et leur interprétation](triage-signal-table.md)
- [Choisir le seuil d’ancienneté d’un élément](stale-threshold.md)
- [Consulter les pull requests liées au ticket](linked-pull-requests.md)
- [Interpréter une pull request en brouillon](draft-pr-signal.md)
- [Décrire ce qui bloque une pull request](pr-blocked-state.md)
- [Afficher l’état de CI d’une pull request liée](ci-status-on-linked-pr.md)
- [Évaluer le routage automatique en mode observation](observe-before-auto.md)

## Fiabilité et état

- [Récupérer un fichier d’état endommagé](state-crash-safety.md)
- [Tester le chargement du plugin hors ligne](offline-mount-smoke.md)
- [Signaler les écarts de version dans le plugin](version-drift-inside.md)
- [Proposer une action même pour une erreur imprévue](error-must-have-next-step.md)
- [Dater les observations antérieures à la pause](paused-means-no-new-facts.md)

## Performances

- [Utiliser ETag et les réponses HTTP 304](github-conditional-requests.md)
- [Utiliser ETag sur les routes du plugin](etag-on-our-own-api.md)
- [Mesurer la taille de /state avant de retirer des données](measure-before-trimming.md)

## Diagnostic et observabilité

- [Vérifier que la somme des compteurs correspond au total](counters-must-partition.md)
- [Éviter de répéter plusieurs fois la même instruction](actionable-does-not-mean-repeated.md)

## Interface et utilisabilité

- [Conserver une référence pour les contrôles de contraste](contrast-baseline.md)
- [Rendre les messages d’erreur compréhensibles](humanize-errors.md)
- [Chiffrer les recommandations](actionable-suggestion.md)
- [Limiter la densité du premier écran](information-density.md)
- [Mesurer la longueur des textes en caractères](line-length-limit.md)
- [Expliquer les termes techniques du panneau](jargon-audit.md)
- [Ordonner la liste des points à vérifier](attention-list-order-is-a-decision.md)
- [Placer l’action de récupération près de l’erreur](error-needs-a-button.md)
- [Comparer quatre présentations d’une barre latérale de tâches en attente](orca-waiting-on-you.md)

## Ingénierie et documentation

- [Rendre l’hôte de test représentatif de l’exécution réelle](test-harness-must-match-runtime.md)
- [Maintenir les limites documentées avec le code](limits-must-track-code.md)
- [Vérifier les déclarations de mise en œuvre de la base](audit-kb-claims.md)
- [Détecter les identifiants périmés dans les documents](identifier-drift.md)
- [Réduire les faux positifs des audits](audit-false-positives.md)
- [Vérifier la cohérence des possibilités du panneau et des outils](tool-panel-parity.md)
- [Tenir à jour les chiffres cités dans les documents](prose-numbers-drift.md)
- [Préciser la stabilité de chaque champ du contrat](field-stability-manifest.md)
- [Éviter les assertions qui peuvent être ignorées en silence](fake-pass.md)
- [Expliquer les contrôles bloquants](explainable-gates.md)
- [Nettoyer les répertoires temporaires des tests](temp-dir-leak.md)
- [Introduire une anomalie pour vérifier qu’un contrôle la détecte](gate-mutation-check.md)
- [Prendre un instantané des textes lus par les utilisateurs](copy-snapshot.md)
- [Vérifier les chiffres du README à partir du code](readme-numbers-come-from-code.md)
- [Contrôler les fichiers inclus et exclus du paquet](pack-check-both-directions.md)
- [Transformer les défauts répétés en contrôles automatiques](recurring-theme-means-missing-check.md)
- [Documenter les contrôles exécutés en mode rapide](cheap-mode-needs-a-contract.md)
- [Retourner un code d’échec après avoir détecté une anomalie](found-problem-but-exit-zero.md)

## Sécurité

- [Protéger les identifiants sous Windows avec les ACL](windows-secrets-perms.md)
- [Afficher et limiter les autorisations du jeton](token-scopes.md)
