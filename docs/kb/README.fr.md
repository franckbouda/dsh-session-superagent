# Base de connaissances de SuperAgent

Ces 186 articles répartis en neuf rubriques décrivent les sources consultées, le fonctionnement étudié, son application au plugin et l’état de sa mise en œuvre. Les numéros de version renvoient à l’historique de l’amont. La colonne « Langue » indique dans quelle langue s’ouvre l’article.

Pour commencer :

1. [Un contrat commun aux personnes et aux agents](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/two-audiences-one-contract.md) explique la cohérence attendue entre les messages, le panneau et les guides.
2. [Vérifier qu’un contrôle détecte une anomalie](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/gate-mutation-check.md) explique comment interpréter une réussite.
3. [Choisir une action selon le type de défaillance](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/failure-classes-need-different-actions.md) décrit les catégories d’erreurs visibles.

| Rubrique | Articles | Sujet |
|---|---:|---|
| Planification, quotas et isolation | 17 | Choisir les horaires et partager les ressources entre les veilles. |
| Notifications et messages | 8 | Expliquer ce qui mérite l’attention de la session. |
| Décisions et priorités | 13 | Choisir les éléments à traiter lorsque le lot est limité. |
| Fiabilité et état | 33 | Reconnaître un état corrompu, un décalage de version ou une absence de réponse. |
| Performances | 12 | Retrouver les mesures qui ont motivé une optimisation. |
| Diagnostic et observabilité | 18 | Retrouver la raison d’un réveil ou de son absence. |
| Interface et utilisabilité | 45 | Donner à la personne qui lit un message les moyens d’agir. |
| Ingénierie et documentation | 38 | Vérifier les changements et garder les guides synchronisés avec le code. |
| Sécurité | 2 | Limiter l’accès aux identifiants et les autorisations accordées. |

## Planification, quotas et isolation

| Article | État dans l’amont | Langue |
|---|---|---|
| [Décaler les sondages avec une gigue](polling-jitter.fr.md) | ✅ 0.8.52 | Français |
| [Adapter la fréquence au quota restant](rate-limit-adaptive.fr.md) | ✅ 0.8.53 | Français |
| [Respecter Retry-After lors d’une limitation secondaire](rate-limit-secondary.fr.md) | ✅ 0.8.54 | Français |
| [Nettoyer les références Git des worktrees supprimés](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/worktree-prune.md) | ✅ 0.8.59 | Chinois |
| [Rendre la politique de conservation configurable et visible](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/retention-configurable.md) | ✅ 0.8.60 | Chinois |
| [Distinguer les différents quotas de l’API](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/rate-limit-pools.md) | Principe documenté. Mise en œuvre à reprendre. | Chinois |
| [Le quota des requêtes de recherche](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/search-rate-pool.md) | ✅ 0.8.69 | Chinois |
| [Vérifier la plage horaire avant de charger les données](active-hours-before-fetch.fr.md) | ✅ 0.8.98 | Français |
| [Indiquer le temps restant avant un nouveau réveil](wake-cap-wait-visibility.fr.md) | ✅ 0.8.99 | Français |
| [Limiter aussi le nombre de worktrees conservés](worktree-count-cap.fr.md) | ✅ 0.9.0 | Français |
| [Simuler une heure de fonctionnement hors ligne](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/offline-hour-simulation.md) | ✅ 0.9.19 | Chinois |
| [Vérifier le cycle complet d’un worktree](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/verify-isolation-chain.md) | ✅ 0.9.27 | Chinois |
| [Tester l’indépendance des exécutions concurrentes](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/concurrent-isolation.md) | ✅ 0.9.28 | Chinois |
| [Décomposer le délai de réveil en cinq étapes](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explain-latency.md) | ✅ 0.9.29 | Chinois |
| [Limiter le nombre de réveils à l’échelle de la session](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/session-level-quota.md) | ✅ 0.9.2 | Chinois |
| [Appliquer un lot de modifications de manière atomique](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/batch-input-atomicity.md) | ✅ 0.9.89 | Chinois |
| [Justifier la valeur de chaque limite](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/caps-need-a-reason-to-exist.md) | ✅ 0.9.92 | Chinois |

## Notifications et messages

| Article | État dans l’amont | Langue |
|---|---|---|
| [Expliquer pourquoi la session reçoit une notification](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/notification-rationale.md) | ✅ 0.8.57 | Chinois |
| [Définir des critères de réalisation observables](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/acceptance-criteria.md) | ✅ 0.8.58 | Chinois |
| [Indiquer qui a écrit le dernier commentaire](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/last-commenter.md) | ✅ 0.8.70 | Chinois |
| [Identifier son propre commentaire lors du tour précédent](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/viewer-self-comment.md) | ✅ 0.8.71 | Chinois |
| [Regrouper les réveils simultanés](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/coalesce-bursts.md) | ✅ 0.9.3 | Chinois |
| [Éliminer les doublons après regroupement](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/merge-dedupe.md) | ✅ 0.9.4 | Chinois |
| [Afficher les explications au moment où elles sont nécessaires](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explain-only-when-needed.md) | ✅ 0.9.76 | Chinois |
| [Transmettre l’historique pertinent dans le message](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/history-must-reach-the-message.md) | ✅ 0.9.90 | Chinois |

## Décisions et priorités

| Article | État dans l’amont | Langue |
|---|---|---|
| [Expliquer un élément écarté par les filtres](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/filter-explainability.md) | ✅ 0.8.55 | Chinois |
| [Interpréter la réouverture d’un élément précédemment écarté](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/state-reason.md) | ✅ 0.8.74 | Chinois |
| [Choisir les éléments prioritaires d’un lot](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/batch-priority.md) | ✅ 0.8.75 | Chinois |
| [Rendre les pondérations configurables](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/priority-configurable.md) | ✅ 0.8.76 | Chinois |
| [Distinguer l’affectation observée et l’hypothèse de prise en charge](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/assignment-signal.md) | ✅ 0.8.77 | Chinois |
| [Documenter les signaux de tri et leur interprétation](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/triage-signal-table.md) | ✅ 0.8.78 | Chinois |
| [Choisir le seuil d’ancienneté d’un élément](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/stale-threshold.md) | ✅ 0.8.79 | Chinois |
| [Consulter les pull requests liées au ticket](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/linked-pull-requests.md) | ✅ 0.8.80 | Chinois |
| [Interpréter une pull request en brouillon](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/draft-pr-signal.md) | ✅ 0.8.81 | Chinois |
| [Décrire ce qui bloque une pull request](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/pr-blocked-state.md) | ✅ 0.8.82 | Chinois |
| [Afficher l’état de CI d’une pull request liée](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/ci-status-on-linked-pr.md) | ✅ 0.8.83 | Chinois |
| [Donner le motif précis dans la trace d’un élément](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/trace-must-name-the-reason.md) | ✅ 0.9.78 | Chinois |
| [Évaluer le routage automatique en mode observation](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/observe-before-auto.md) | Étude réalisée. Essai cumulé à évaluer. | Chinois |

## Fiabilité et état

| Article | État dans l’amont | Langue |
|---|---|---|
| [Récupérer un fichier d’état endommagé](state-crash-safety.fr.md) | ✅ 0.8.61 | Français |
| [Vérifier les droits d’écriture du dépôt](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/repo-permissions.md) | ✅ 0.8.64 | Chinois |
| [Identifier les dépôts qui ne proposent pas d’issues](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/repo-structure.md) | ✅ 0.8.65 | Chinois |
| [Reconnaître les dépôts archivés et en lecture seule](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/archived-repo.md) | ✅ 0.8.66 | Chinois |
| [Tester le chargement du plugin hors ligne](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/offline-mount-smoke.md) | ✅ 0.8.87 | Chinois |
| [Vérifier la structure des réponses avec un instantané](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/contract-snapshot.md) | ✅ 0.8.88 | Chinois |
| [Détecter l’écart entre le serveur actif et le code sur disque](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/verify-live-gap.md) | ✅ 0.8.92 | Chinois |
| [Signaler les écarts de version dans le plugin](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/version-drift-inside.md) | ✅ 0.8.93 | Chinois |
| [Afficher les versions déclarée et effectivement chargée](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/generation-vs-observed.md) | ✅ 0.8.94 | Chinois |
| [Avancer le repère après un envoi effectivement réalisé](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/account-after-send.md) | 0.9.5, correction de la perte de messages apparue en 0.9.3. | Chinois |
| [Distinguer livraison du réveil et prise en charge](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/wake-without-ack.md) | ✅ 0.9.11 | Chinois |
| [Proposer une action même pour une erreur imprévue](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/error-must-have-next-step.md) | ✅ 0.9.62 | Chinois |
| [Vérifier que la veille continue à fonctionner](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/doctor-must-see-liveness.md) | ✅ 0.9.77 | Chinois |
| [Choisir une action selon le type de défaillance](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/failure-classes-need-different-actions.md) | ✅ 0.9.84 | Chinois |
| [Détecter un dépôt renommé](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/rename-is-a-silent-failure.md) | ✅ 0.9.94 | Chinois |
| [Éviter une fausse alerte au redémarrage](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/false-alarm-after-restart.md) | ✅ 0.9.96 | Chinois |
| [Créer la sauvegarde dès la première écriture](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/backup-must-exist-from-write-one.md) | ✅ 0.9.97 | Chinois |
| [Vérifier les deux marqueurs d’idempotence](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/idempotence-markers-need-both-halves.md) | ✅ 0.9.105 | Chinois |
| [Tenir compte du partage d’une étiquette entre sessions](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/shared-marker-is-shared-semantics.md) | ✅ 0.9.106 | Chinois |
| [Interpréter HTTP 304 comme une absence de changement](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/status-code-is-not-an-error.md) | ✅ 0.9.110 | Chinois |
| [Dater les observations antérieures à la pause](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/paused-means-no-new-facts.md) | ✅ 0.9.111 | Chinois |
| [Recenser les statuts HTTP qui ne constituent pas une erreur](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/benign-status-codes.md) | ✅ 0.9.113 | Chinois |
| [Respecter l’intervalle demandé par GitHub](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/respect-x-poll-interval.md) | ✅ 0.9.114 | Chinois |
| [Distinguer un dépôt introuvable et un accès insuffisant](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/404-is-not-always-missing.md) | ✅ 0.9.116 | Chinois |
| [Interpréter les observations en dehors de la plage active](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/outside-window-means-no-facts.md) | ✅ 0.9.117 | Chinois |
| [Demander une intervention lorsque les identifiants sont invalides](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/credential-failure-never-self-heals.md) | ✅ 0.9.119 | Chinois |
| [Limiter le coût des tentatives successives](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/retry-needs-a-budget.md) | ✅ 0.9.121 | Chinois |
| [Vérifier les identifiants face à une réponse vide](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/empty-response-check-credentials-first.md) | ✅ 0.9.124 | Chinois |
| [Suspendre les appels pendant l’ouverture du disjoncteur](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/breaker-skips-the-call.md) | ✅ 0.9.125 | Chinois |
| [Reconnaître une même erreur dans plusieurs environnements](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/same-failure-different-wording.md) | ✅ 0.9.129 | Chinois |
| [Distinguer limitation et droits insuffisants pour HTTP 403](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/403-means-two-things.md) | ✅ 0.9.131 | Chinois |
| [Reconnaître une réponse HTML produite par un proxy](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/proxy-returns-html.md) | ✅ 0.9.132 | Chinois |
| [Recueillir les formulations d’erreurs encore inconnues](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/collect-unknown-error-words.md) | ✅ 0.9.133 | Chinois |

## Performances

| Article | État dans l’amont | Langue |
|---|---|---|
| [Utiliser ETag et les réponses HTTP 304](github-conditional-requests.fr.md) | ✅ 0.8.51 | Français |
| [Regrouper plusieurs lectures dans une requête GraphQL](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/graphql-batch.md) | ✅ 0.8.72 | Chinois |
| [Comparer REST et GraphQL pour le sondage principal](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/list-path-decision.md) | Décision et script de mesure, 0.8.73. | Chinois |
| [Réduire le volume de la réponse /state](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/api-surface-diet.md) | ✅ 0.8.84 | Chinois |
| [Utiliser ETag sur les routes du plugin](etag-on-our-own-api.fr.md) | ✅ 0.8.85 | Français |
| [Évaluer le coût et le bénéfice des événements SSE](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/no-sse-decision.md) | Choix documenté, sans changement de code. | Chinois |
| [Exécuter les vérifications peu coûteuses en premier](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/skip-expensive-work-early.md) | ✅ 0.9.6 | Chinois |
| [Espacer les tâches de nettoyage exécutées pendant le sondage](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/throttle-cleanup.md) | ✅ 0.9.7 | Chinois |
| [Mesurer la taille de /state avant de retirer des données](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/measure-before-trimming.md) | ✅ 0.9.88 | Chinois |
| [Mesurer la croissance des listes sur trente jours](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/measure-growth-over-weeks.md) | ✅ 0.9.95 | Chinois |
| [Mesurer le nombre réel de réponses conditionnelles 304](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/etag-must-be-measured.md) | ✅ 0.9.100 | Chinois |
| [Chronométrer les contrôles individuellement](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/gate-speed-needs-per-item-timing.md) | ✅ 0.9.107 | Chinois |

## Diagnostic et observabilité

| Article | État dans l’amont | Langue |
|---|---|---|
| [Conserver un historique borné des décisions](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/bounded-event-timeline.md) | ✅ 0.9.8 | Chinois |
| [Fusionner les événements identiques qui se suivent](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/event-noise-reduction.md) | ✅ 0.9.9 | Chinois |
| [Conserver la durée des événements regroupés](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/event-duration.md) | ✅ 0.9.10 | Chinois |
| [Afficher la capacité de réveil restante](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/show-saturation.md) | ✅ 0.9.20 | Chinois |
| [Utiliser des codes de motif explicites](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explicit-reason-codes.md) | ✅ 0.9.21 | Chinois |
| [Retracer la décision sur un élément précis](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explain-item-trace.md) | ✅ 0.9.30 | Chinois |
| [Charger le détail des explications à la demande](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explain-on-demand.md) | ✅ 0.9.31 | Chinois |
| [Conserver un historique journalier pour les recommandations](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/daily-history.md) | ✅ 0.9.34 | Chinois |
| [Choisir des seuils prudents pour les suggestions](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/conservative-thresholds.md) | ✅ 0.9.35 | Chinois |
| [Permettre à l’agent d’établir son propre diagnostic](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/agent-self-diagnosis.md) | ✅ 0.9.42 | Chinois |
| [Fournir des réponses structurées aux intégrations](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/structured-tool-output.md) | ✅ 0.9.43 | Chinois |
| [Distinguer le tour courant et les totaux cumulés](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/this-round-vs-cumulative.md) | ✅ 0.9.52 | Chinois |
| [Afficher les causes particulières dans les textes d’état](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/status-text-shows-exceptions.md) | ✅ 0.9.86 | Chinois |
| [Limiter la trace normale et détailler les anomalies](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/trace-quiet-by-default.md) | ✅ 0.9.99 | Chinois |
| [Vérifier que la somme des compteurs correspond au total](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/counters-must-partition.md) | ✅ 0.9.104 | Chinois |
| [Indiquer l’ancienneté des informations](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/show-the-age-of-stale-info.md) | ✅ 0.9.112 | Chinois |
| [Éviter de répéter plusieurs fois la même instruction](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/actionable-does-not-mean-repeated.md) | ✅ 0.9.120 | Chinois |
| [Rendre visibles les tentatives restantes](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/expose-retry-progress.md) | ✅ 0.9.122 | Chinois |

## Interface et utilisabilité

| Article | État dans l’amont | Langue |
|---|---|---|
| [Vérifier les données à l’ajout d’une veille](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/add-time-precheck.md) | ✅ 0.8.68 | Chinois |
| [Conserver une référence pour les contrôles de contraste](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/contrast-baseline.md) | ✅ 0.9.191 | Chinois |
| [Expliquer l’attente dans un écran vide](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/waiting-state.md) | ✅ 0.8.89 | Chinois |
| [Rendre les messages d’erreur compréhensibles](humanize-errors.fr.md) | ✅ 0.8.97 | Français |
| [Associer une action à une suggestion](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/close-the-loop-with-action.md) | ✅ 0.9.12 | Chinois |
| [Repérer le dépôt concerné dans une vue multi-dépôts](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/repo-level-summary.md) | ✅ 0.9.13 | Chinois |
| [Utiliser une ligne de synthèse pour naviguer](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/summary-as-navigation.md) | ✅ 0.9.14 | Chinois |
| [Ajouter un compteur et un retour rapide aux filtres](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/filter-shortcut.md) | ✅ 0.9.15 | Chinois |
| [Filtrer les résultats par code de motif](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/filter-by-reason-code.md) | ✅ 0.9.22 | Chinois |
| [Chiffrer les recommandations](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/actionable-suggestion.md) | ✅ 0.9.33 | Chinois |
| [Limiter la densité du premier écran](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/information-density.md) | ✅ 0.9.36 | Chinois |
| [Mesurer la longueur des textes en caractères](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/line-length-limit.md) | ✅ 0.9.37 | Chinois |
| [Partager le même contrat entre les personnes et les agents](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/two-audiences-one-contract.md) | ✅ 0.9.39 | Chinois |
| [Maintenir une table de cohérence des textes](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/rule-matrix.md) | ✅ 0.9.40 | Chinois |
| [Relire les textes dans leur ensemble](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/ux-copy-audit-2026-11-02.md) | ✅ 0.9.57 | Chinois |
| [Adapter les limites de longueur au contexte](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/tiered-length-gate.md) | ✅ 0.9.58 | Chinois |
| [Expliquer les termes techniques du panneau](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/jargon-audit.md) | ✅ 0.9.61 | Chinois |
| [Relire le premier message de trois parcours d’échec](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/ux-copy-audit.md) | ✅ 0.9.16 | Chinois |
| [Citer les contrôles réellement disponibles dans l’accueil](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/onboarding-must-point-at-real-controls.md) | ✅ 0.9.83 | Chinois |
| [Ordonner la liste des points à vérifier](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/attention-list-order-is-a-decision.md) | ✅ 0.9.87 | Chinois |
| [Identifier les ambiguïtés de nommage](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/missing-feature-or-missing-name.md) | ✅ 0.9.91 | Chinois |
| [Placer l’action de récupération près de l’erreur](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/error-needs-a-button.md) | ✅ 0.9.98 | Chinois |
| [Transmettre l’action suivante avec l’échec](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/failures-must-carry-next-step.md) | ✅ 0.9.115 | Chinois |
| [Réserver la fenêtre contextuelle à une synthèse](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/popover-is-a-summary-screen.md) | ✅ 0.9.134 | Chinois |
| [Espacer les sections d’une page](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/screens-need-vertical-rhythm.md) | ✅ 0.9.136 | Chinois |
| [Comprendre l’effet des boîtes vides sur l’alignement à la ligne de base](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/baseline-alignment-with-empty-boxes.md) | ✅ 0.9.137 | Chinois |
| [Utiliser un sélecteur pour les horaires](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/time-inputs-over-free-text.md) | ✅ 0.9.138 | Chinois |
| [Associer un contrôle utilisable à l’état d’erreur](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/error-state-needs-an-action.md) | ✅ 0.9.139 | Chinois |
| [Illustrer une interface avec des données représentatives](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/screenshots-without-data-lie.md) | ✅ 0.9.140 | Chinois |
| [Adapter le rythme de lecture aux écrans étroits](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/narrow-screens-need-rhythm.md) | ✅ 0.9.142 | Chinois |
| [Limiter chaque entrée de chronologie à deux lignes](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/timeline-rows-two-lines.md) | ✅ 0.9.144 | Chinois |
| [Aérer les lignes du panneau](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/panel-row-density.md) | ✅ 0.9.147 | Chinois |
| [Mesurer avant de réorganiser la page](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/measure-before-restructure.md) | ✅ 0.9.148 | Chinois |
| [Effectuer une inspection visuelle systématique](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/visual-sweep-checklist.md) | ✅ 0.9.151 | Chinois |
| [Guider le premier usage dans un écran vide](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/empty-state-is-onboarding.md) | ✅ 0.9.152 | Chinois |
| [Reprendre les deux présentations statistiques de DSH](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/official-stats-pattern.md) | ✅ 0.9.154 | Chinois |
| [Utiliser les compteurs comme filtres](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/stats-as-filter.md) | ✅ 0.9.157 | Chinois |
| [Charger les styles depuis le composant qui les utilise](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/css-must-mount-where-used.md) | ✅ 0.9.159 | Chinois |
| [Rendre les phrases composées avec des données réelles](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/double-suffix-needs-a-render-probe.md) | ✅ 0.9.166 | Chinois |
| [Distinguer le nombre de téléchargements du nombre d’utilisateurs](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/download-stats-are-not-users.md) | ✅ 0.9.169 | Chinois |
| [Vérifier que les règles documentées sont effectivement utilisées](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/standards-suspended-in-air.md) | ✅ 0.9.170 | Chinois |
| [Prévoir un délai avant de déclarer une session disparue](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/missing-session-needs-a-grace-period.md) | ✅ 0.9.173 | Chinois |
| [Prendre en compte les particularités de Gitee](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/gitee-is-not-github.md) | ✅ 0.9.177 | Chinois |
| [Vérifier la compatibilité à la mise à niveau de DSH](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/dsh-022-rc1-compat-audit.md) | ✅ 0.9.179 | Chinois |
| [Comparer quatre présentations d’une barre latérale de tâches en attente](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/orca-waiting-on-you.md) | Étude réalisée. Deux propositions dépendent du coût accepté. | Chinois |

## Ingénierie et documentation

| Article | État dans l’amont | Langue |
|---|---|---|
| [Rendre l’hôte de test représentatif de l’exécution réelle](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/test-harness-must-match-runtime.md) | ✅ 0.9.249 | Chinois |
| [Rédiger des notes de version pour les utilisateurs](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/release-notes-for-humans.md) | ✅ 0.8.90 | Chinois |
| [Adapter la forme d’un document à son usage](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/docs-four-kinds.md) | ✅ 0.8.91 | Chinois |
| [Découper le code selon les raisons de changement](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/split-by-change-axis.md) | ✅ 0.8.95 | Chinois |
| [Évaluer la nécessité de scinder index.js](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/why-not-split-index.md) | Décision et outil de contrôle documentaire, 0.8.96. | Chinois |
| [Maintenir les limites documentées avec le code](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/limits-must-track-code.md) | ✅ 0.9.1 | Chinois |
| [Éviter la divergence entre deux copies d’un texte](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/two-copies-drift.md) | ✅ 0.9.17 | Chinois |
| [Classer les articles par sujet](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/index-by-theme.md) | ✅ 0.9.18 | Chinois |
| [Vérifier les déclarations de mise en œuvre de la base](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/audit-kb-claims.md) | ✅ 0.9.23 | Chinois |
| [Détecter les identifiants périmés dans les documents](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/identifier-drift.md) | ✅ 0.9.32 | Chinois |
| [Réduire les faux positifs des audits](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/audit-false-positives.md) | ✅ 0.9.38 | Chinois |
| [Vérifier la cohérence des possibilités du panneau et des outils](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/tool-panel-parity.md) | ✅ 0.9.41 | Chinois |
| [Tenir à jour les chiffres cités dans les documents](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/prose-numbers-drift.md) | ✅ 0.9.45 | Chinois |
| [Préciser la stabilité de chaque champ du contrat](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/field-stability-manifest.md) | ✅ 0.9.47 | Chinois |
| [Éviter les assertions qui peuvent être ignorées en silence](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/fake-pass.md) | ✅ 0.9.48 | Chinois |
| [Examiner les assertions conditionnelles recensées par un script](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/conditional-assertion-sweep.md) | ✅ 0.9.49 | Chinois |
| [Expliquer les contrôles bloquants](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/explainable-gates.md) | ✅ 0.9.50 | Chinois |
| [Éviter de tronquer un fichier avant de l’avoir lu](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/read-truncate-write.md) | ✅ 0.9.56 | Chinois |
| [Identifier les contrôles intermittents](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/flaky-gate.md) | ✅ 0.9.59 | Chinois |
| [Nettoyer les répertoires temporaires des tests](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/temp-dir-leak.md) | ✅ 0.9.60 | Chinois |
| [Introduire une anomalie pour vérifier qu’un contrôle la détecte](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/gate-mutation-check.md) | ✅ 0.9.65 | Chinois |
| [Exercer un premier usage avec un script de démonstration](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/dry-run-first-use.md) | ✅ 0.9.25 | Chinois |
| [Prendre un instantané des textes lus par les utilisateurs](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/copy-snapshot.md) | ✅ 0.9.26 | Chinois |
| [Vérifier les promesses des descriptions d’outils](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/promises-need-both-ends.md) | ✅ 0.9.79 | Chinois |
| [Indiquer le motif des tests ignorés](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/skip-must-say-why.md) | ✅ 0.9.82 | Chinois |
| [Proposer un premier parcours dans un index](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/index-needs-a-starting-point.md) | ✅ 0.9.85 | Chinois |
| [Préciser le sens d’un champ dans chaque contrat](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/contract-boundaries.md) | ✅ 0.9.93 | Chinois |
| [Vérifier les chiffres du README à partir du code](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/readme-numbers-come-from-code.md) | ✅ 0.9.101 | Chinois |
| [Contrôler les fichiers inclus et exclus du paquet](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/pack-check-both-directions.md) | ✅ 0.9.102 | Chinois |
| [Transformer les défauts répétés en contrôles automatiques](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/recurring-theme-means-missing-check.md) | ✅ 0.9.103 | Chinois |
| [Documenter les contrôles exécutés en mode rapide](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/cheap-mode-needs-a-contract.md) | ✅ 0.9.108 | Chinois |
| [Retourner un code d’échec après avoir détecté une anomalie](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/found-problem-but-exit-zero.md) | ✅ 0.9.109 | Chinois |
| [Rendre les tests indépendants de l’heure de la machine](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/tests-must-not-depend-on-clock.md) | ✅ 0.9.116 | Chinois |
| [Exécuter les tests sans identifiants réels](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/tests-must-not-need-credentials.md) | ✅ 0.9.118 | Chinois |
| [Définir chaque seuil à un seul endroit](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/policy-numbers-have-one-home.md) | ✅ 0.9.123 | Chinois |
| [Transmettre les valeurs par défaut comme données](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/defaults-are-data-not-copy.md) | ✅ 0.9.127 | Chinois |
| [Relier chaque nombre affiché à sa source](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/bind-panel-numbers-to-source.md) | ✅ 0.9.128 | Chinois |
| [Documenter les fonctionnalités écartées lors d’une comparaison](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/what-not-to-copy.md) | Étude réalisée. Deux propositions à discuter avec les utilisateurs. | Chinois |

## Sécurité

| Article | État dans l’amont | Langue |
|---|---|---|
| [Protéger les identifiants sous Windows avec les ACL](windows-secrets-perms.fr.md) | ✅ 0.8.62 | Français |
| [Afficher et limiter les autorisations du jeton](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/token-scopes.md) | ✅ 0.8.63 | Chinois |

## Lire un article

Chaque fiche donne sa source, décrit le fonctionnement étudié, présente son application possible au plugin et précise si elle a été mise en œuvre. Une décision peut être documentée avant toute modification du code.

## Vérifier l’index

Exécutez `node scripts/check-docs.mjs` pour contrôler les liens et la présence des articles dans les index. Le contrôle fait partie du parcours de vérification du projet.
