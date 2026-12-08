# Audit du fork et qualification GitHub/GitLab

Audit du 8 décembre 2026. La version npm examinée est `dabou-dsh-superagent@0.0.2`. La comparaison initiale porte sur `f0a4aca`, qui contient les 20 commits propres au fork depuis l’amont `4dbfba7`. Pendant l’audit, le README français a été intégré par la PR #41. La branche de travail a été rebasée sur `81a9d55` (22 commits propres, aucun commit de retard). [Référence initiale](https://github.com/franckbouda/dsh-session-superagent/tree/f0a4aca79e6d21a25e79517ab15457a507d62db4) · [README français](https://github.com/franckbouda/dsh-session-superagent/pull/41)

## Priorités de livraison

1. **Rendre l’interface de la version publiée accessible.** L’archive npm contient un client qui s’enregistre sous le nom du paquet amont. L’import échoue avec le chargeur réel de DSH macOS 0.2.2-rc.5. Changer cet identifiant en mémoire a permis au même chargeur de retrouver `apply`. Le parcours complet dans une WebView installée reste à qualifier. [Diagnostic dans #20](https://github.com/franckbouda/dsh-session-superagent/issues/20#issuecomment-7528900178)
2. **Garantir l’identité du fork lors de l’installation et de la publication.** L’updater interroge le bon registre puis construit la commande du paquet amont. Le script de publication choisit des cibles différentes pour les tags et les releases. [Mise à jour #21](https://github.com/franckbouda/dsh-session-superagent/issues/21) · [Publication #22](https://github.com/franckbouda/dsh-session-superagent/issues/22)
3. **Fiabiliser la collecte et l’acquittement.** Sur GitLab, la forme réelle d’une MR de fork diffère de la fixture historique. Sur GitHub, une rafale dépasse la première page des issues. La branche d’audit corrige ces chemins, l’API de label GitLab, le quota GitHub absent et la forge citée dans le réveil. [MR GitLab #25](https://github.com/franckbouda/dsh-session-superagent/issues/25) · [Label GitLab #26](https://github.com/franckbouda/dsh-session-superagent/issues/26) · [Pagination GitHub #27](https://github.com/franckbouda/dsh-session-superagent/issues/27)
4. **Préserver les mutations déjà confirmées.** La recréation d’un watcher, les écritures concurrentes et l’expiration d’un bail Outbox peuvent laisser l’état durable en contradiction avec la réponse du service. Les issues ci-dessous détaillent le scénario et la preuve pour chaque opération.
5. **Livrer le français par parcours.** La demande documentaire couvre les 387 sources du point de départ. Le plan publié dans #19 prévoit aussi le client, le serveur, les outils, les prompts, la distribution et le maintien après une synchronisation amont. [Plan de traduction](plan-traduction-fr.md) · [Suivi documentaire #19](https://github.com/franckbouda/dsh-session-superagent/issues/19)

## Vérifications effectuées

| Périmètre | Exécution | Résultat et portée |
|---|---|---|
| Référence du plugin | `npm test`, clone isolé de `f0a4aca`, Node 26.14.0, macOS | 1 641 réussis, 0 échec, 1 ignoré (ACL Windows), soit 1 642 tests découverts. |
| Sous-paquet | `npm test --workspace @mycf711/dsh-gate` | 180/180. Suite indépendante du total du plugin. |
| Préflight complet de référence | `node scripts/preflight.mjs`, clone sans profil installé | Un échec dans l’autocontrôle d’import cassé. Le contrôle direct du profil, le smoke authentifié de l’hôte et l’attribution de PR ont été omis dans ce contexte. Les 20 frontières entre modules ont passé. |
| UI et documentation de référence | `node scripts/ui-audit.mjs`, `node scripts/check-docs.mjs` | 11/11 contrôles UI statiques. 387 Markdown analysés, 260 cibles internes, index KB cohérent (186 articles). |
| Dépendances verrouillées | `npm audit --json` | 0 avis signalé par npm au moment de la consultation. |
| Intégration continue GitHub | CI sur le SHA initial | Les jobs distants sont passés sur cette référence. [Exécution de référence](https://github.com/franckbouda/dsh-session-superagent/actions/runs/48114782022) |
| Correctifs GitLab | Tests du connecteur et du provider, plus lectures publiques | 49/49 tests ciblés. Avec les entrées réelles de GitLab.com, la MR !279263 est identifiée comme externe et !279271 comme interne. Le test d’écriture vérifie la requête HTTP sur un transport simulé. |
| Correctifs GitHub et réveils | Suite ciblée sur la collecte, la livraison et la persistance | 286/286. Cas de page 2 après redémarrage, 304, erreur de page, quota, première installation, collecte en cours et acquittement tardif. |
| Version corrigée | Suite hors ligne du plugin dans le préflight complet, clone propre de `0e0e9d0` | 1 655 réussis, 0 échec, 1 ignoré (ACL Windows), soit 1 656 tests découverts. |
| CI GitLab proposée | Lint GitLab en simulation avec les jobs développés | Configuration valide, zéro avertissement, deux jobs Node 22 et 24. Aucun projet miroir du fork identifié sur l’instance consultée. L’exécution sur runner reste à réaliser. |

Les 45 contrôles du préflight complet de cette branche se répartissent entre 41 succès, 3 omissions liées au contexte local et 1 échec. La cohérence de maintenance exige une nouvelle version du runtime depuis le tag 0.0.2. Ce point de livraison est suivi dans [#70](https://github.com/franckbouda/dsh-session-superagent/issues/70).

La branche corrige aussi la vérification des totaux documentés et crée un profil temporaire explicite pour l’autocontrôle. Ce dernier est passé de 20/21 à 21/21 dans un clone sans profil utilisateur. La restauration du manifeste d’injection reste suivie dans [#62](https://github.com/franckbouda/dsh-session-superagent/issues/62).

## Matrice de qualification des forges

| Parcours | GitHub | GitLab | Critère avant livraison |
|---|---|---|---|
| Lister et distinguer issues et PR/MR | REST publique du fork, HTTP 200 avec ETag et lien de page suivante | REST GitLab.com, lecture des issues et de deux types de MR | Passer par le watcher sur des dépôts témoins, avec sous-groupes pour GitLab. |
| Rattraper une rafale et reprendre après panne | Simulation du poll de production, 20 éléments par page, une requête de liste par tick. La tête reste interrogée pendant un rattrapage long. | Cas d’erreur et de troncature documentés dans le backlog | Vérifier démarrage, interruption, activité pendant le parcours, reprise, absence de doublons et progression. |
| Contrôler le coût au repos | Chemin 304 et distinction entre quota absent et épuisé vérifiés par tests | Dernières notes et labels peuvent encore nécessiter plusieurs pages | Relever appels de liste, de notes et de détail par cycle au repos et après une rafale. Relever les limites et temporisations annoncées par la forge. [Conseils de GitHub](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) |
| Réveiller et acquitter | Tests isolés de livraison et d’état | `PUT /issues/:iid` avec `add_labels` vérifié sur transport simulé. Accès anonyme refusé pour les notes/labels du projet témoin | Sur deux projets dédiés avec autorisation d’écriture, vérifier commentaires, labels préexistants, lecture après écriture, arrêt et redémarrage avec le profil de test. [GitLab Issues API](https://docs.gitlab.com/api/issues/#edit-an-issue) |
| Fonctionner dans DSH | Défaut du chargeur reproduit dans l’archive publiée | Même client partagé. L’hôte GitLab auto-hébergé reste à implémenter dans le connecteur | Ouvrir les deux entrées UI sur DSH, exécuter le parcours français et conserver des reçus anonymisés. |

La pagination par numéro de page ne fige pas l’état de GitHub pendant un transfert ou une suppression. À l’amorçage sans borne fiable, la première page fournit une référence ; le rattrapage reste limité aux mises à jour couvertes par cette borne. Les tests isolés ne qualifient pas un profil DSH client, les écritures authentifiées sur projet témoin ni une charge soutenue en production.

## Registre des issues

47 issues ont été ouvertes sur le fork. Deux tickets préexistants, #19 et #20, ont reçu respectivement la feuille de route et la reproduction du défaut de chargement.

La priorité P1 signale un parcours bloqué, un risque de perte d’événement ou une écriture incorrecte. P2 couvre un défaut fonctionnel ou de qualification. P3 concerne la maintenance et les améliorations de moindre impact. Chaque ticket contient son constat et ses critères d’acceptation.

| Priorité | Domaine | Constat et critères |
|---|---|---|
| P1 | Mise à jour intégrée | [#21 — Installer le paquet du fork depuis la mise à jour intégrée](https://github.com/franckbouda/dsh-session-superagent/issues/21) |
| P1 | Publication | [#22 — Publier les tags et les releases dans le même dépôt](https://github.com/franckbouda/dsh-session-superagent/issues/22) |
| P2 | Publication | [#23 — Faire échouer la commande de release si GitHub refuse la création](https://github.com/franckbouda/dsh-session-superagent/issues/23) |
| P3 | Distribution | [#24 — Diriger les liens d’assistance du paquet npm vers le fork](https://github.com/franckbouda/dsh-session-superagent/issues/24) |
| P1 | GitLab | [#25 — Reconnaître les MR de fork à partir des identifiants de projet GitLab](https://github.com/franckbouda/dsh-session-superagent/issues/25) |
| P1 | GitLab | [#26 — Acquitter une issue avec l’API GitLab de mise à jour des labels](https://github.com/franckbouda/dsh-session-superagent/issues/26) |
| P1 | GitHub | [#27 — Parcourir les pages d’issues GitHub avant de valider le cycle de veille](https://github.com/franckbouda/dsh-session-superagent/issues/27) |
| P1 | Panneau | [#28 — Conserver le fournisseur lors de l’édition d’un watcher GitLab](https://github.com/franckbouda/dsh-session-superagent/issues/28) |
| P1 | Panneau | [#29 — Permettre de configurer le jeton GitLab depuis le panneau des identifiants](https://github.com/franckbouda/dsh-session-superagent/issues/29) |
| P2 | GitLab | [#30 — Prendre en charge une instance GitLab auto-hébergée](https://github.com/franckbouda/dsh-session-superagent/issues/30) |
| P1 | GitLab | [#31 — Reprendre le polling GitLab depuis le dernier cycle consommé](https://github.com/franckbouda/dsh-session-superagent/issues/31) |
| P1 | GitLab | [#32 — Récupérer les dernières notes sur les longs fils GitLab](https://github.com/franckbouda/dsh-session-superagent/issues/32) |
| P2 | GitLab | [#33 — Détecter les changements d’approbateurs par identité](https://github.com/franckbouda/dsh-session-superagent/issues/33) |
| P1 | Forges | [#34 — Ne retirer que le watcher du fournisseur explicitement demandé](https://github.com/franckbouda/dsh-session-superagent/issues/34) |
| P2 | GitHub | [#35 — Paginer les PR GitHub et leurs événements GraphQL](https://github.com/franckbouda/dsh-session-superagent/issues/35) |
| P2 | Forges | [#36 — Afficher l’état et le badge de la forge effectivement surveillée](https://github.com/franckbouda/dsh-session-superagent/issues/36) |
| P2 | GitLab | [#37 — Vérifier le label GitLab par nom au-delà de la première page](https://github.com/franckbouda/dsh-session-superagent/issues/37) |
| P1 | Forges | [#38 — Citer la bonne forge dans le message transmis au worker et à la session](https://github.com/franckbouda/dsh-session-superagent/issues/38) |
| P3 | Forges | [#39 — Déduire la forge du dépôt de travail quand watch_start omet repo](https://github.com/franckbouda/dsh-session-superagent/issues/39) |
| P2 | GitLab | [#40 — Compléter le statut de pipeline à partir du détail des MR utiles](https://github.com/franckbouda/dsh-session-superagent/issues/40) |
| P1 | Persistance | [#43 — Permettre de recréer un watcher supprimé depuis le panneau](https://github.com/franckbouda/dsh-session-superagent/issues/43) |
| P1 | Persistance | [#44 — Signaler l’échec des mutations de watcher lorsque l’état ne peut pas être écrit](https://github.com/franckbouda/dsh-session-superagent/issues/44) |
| P2 | Persistance | [#45 — Signaler l’échec de sauvegarde des réglages d’authentification](https://github.com/franckbouda/dsh-session-superagent/issues/45) |
| P2 | Persistance | [#46 — Restaurer la sauvegarde si le fichier principal des watchers manque](https://github.com/franckbouda/dsh-session-superagent/issues/46) |
| P1 | Persistance | [#47 — Préserver une pause lors d’une écriture concurrente sur un autre watcher](https://github.com/franckbouda/dsh-session-superagent/issues/47) |
| P1 | Outbox | [#48 — Reprendre automatiquement les envois dont le bail expire après redémarrage](https://github.com/franckbouda/dsh-session-superagent/issues/48) |
| P3 | Planification | [#49 — Respecter la reprise manuelle avec un délai de démarrage nul](https://github.com/franckbouda/dsh-session-superagent/issues/49) |
| P2 | Panneau | [#50 — Retrouver la route canonique après un changement de préfixe](https://github.com/franckbouda/dsh-session-superagent/issues/50) |
| P2 | Panneau | [#51 — Éviter de rejouer une mutation après la perte de sa réponse](https://github.com/franckbouda/dsh-session-superagent/issues/51) |
| P2 | Traduction | [#52 — Distribuer la locale française à toutes les vues et aux libellés accessibles](https://github.com/franckbouda/dsh-session-superagent/issues/52) |
| P2 | Traduction | [#53 — Localiser les outils, les diagnostics, la CLI et les instructions de l’agent](https://github.com/franckbouda/dsh-session-superagent/issues/53) |
| P2 | Traduction | [#54 — Traduire les réveils de pull requests GitHub en français](https://github.com/franckbouda/dsh-session-superagent/issues/54) |
| P2 | Traduction | [#55 — Mesurer la couverture française et détecter la dérive lors des PR](https://github.com/franckbouda/dsh-session-superagent/issues/55) |
| P2 | Synchronisation | [#56 — Inclure les chemins Unicode dans le rapport de synchronisation amont](https://github.com/franckbouda/dsh-session-superagent/issues/56) |
| P3 | Distribution | [#57 — Réparer les liens internes des guides livrés dans le paquet npm](https://github.com/franckbouda/dsh-session-superagent/issues/57) |
| P2 | GitHub | [#58 — Préserver les curseurs de PR après une réponse GraphQL partielle](https://github.com/franckbouda/dsh-session-superagent/issues/58) |
| P2 | Qualification | [#59 — Qualifier les parcours réels GitHub et GitLab et mesurer le coût des polls](https://github.com/franckbouda/dsh-session-superagent/issues/59) |
| P2 | GitHub | [#60 — Distinguer un quota absent d’un quota GitHub épuisé](https://github.com/franckbouda/dsh-session-superagent/issues/60) |
| P2 | Validation | [#61 — Rendre l’autocontrôle du préflight indépendant d’un profil DSH installé](https://github.com/franckbouda/dsh-session-superagent/issues/61) |
| P2 | Validation | [#62 — Fiabiliser la sauvegarde et la récupération des fichiers de l’autocontrôle](https://github.com/franckbouda/dsh-session-superagent/issues/62) |
| P2 | Validation | [#63 — Exécuter les tests du workspace dsh-gate dans la CI du fork](https://github.com/franckbouda/dsh-session-superagent/issues/63) |
| P1 | Installation | [#64 — Vérifier et réparer le profil du paquet réellement installé](https://github.com/franckbouda/dsh-session-superagent/issues/64) |
| P2 | Maintenance | [#65 — Actualiser les consignes d’installation et de maintenance pour la lignée du fork](https://github.com/franckbouda/dsh-session-superagent/issues/65) |
| P2 | CI GitLab | [#66 — Valider le fork sur GitLab avec la même matrice Node que sur GitHub](https://github.com/franckbouda/dsh-session-superagent/issues/66) |
| P3 | Maintenance | [#67 — Trier les scripts de modification ponctuelle suivis à la racine](https://github.com/franckbouda/dsh-session-superagent/issues/67) |
| P2 | Validation | [#68 — Calculer le décompte des contrôles documentés indépendamment du contexte de PR](https://github.com/franckbouda/dsh-session-superagent/issues/68) |
| P2 | Livraison | [#70 — Préparer la version du fork qui distribuera les correctifs de l’audit](https://github.com/franckbouda/dsh-session-superagent/issues/70) |
