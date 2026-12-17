# Audit de SuperAgent sur Mac

**16 décembre 2026 · [fork 0.0.29, commit 33436f9](https://github.com/franckbouda/dsh-session-superagent/commit/33436f98c714b18aee17f782a8e66e09e1aecf40) · [Plan de travail](plan-superagent.fr.md)**

**Décision recommandée — commencer par la fiabilité des suivis.** En présence de deux dépôts homonymes, un acquittement peut viser la mauvaise forge. Le paquet installé dans le profil Web est incompatible avec la version de DeepSeek Harness (DSH) du Mac. L’interface française affiche encore des étiquettes en chinois. Une extension des déclencheurs doit aussi résoudre la pagination et la reprise.

## 1. Ce qui a été testé

Mac Apple Silicon, macOS 27.2.1, DSH 0.3.0-rc.2, Node.js 26.14.0. Le dépôt local et la branche distante `main` du fork pointaient sur le même commit. Le tag local était `v0.0.29`. Seul le dossier non suivi `.idea/` était présent avant le travail. Les dépendances ont été installées hors ligne dans un clone temporaire du commit, sans scripts d’installation. Les versions et résultats ci-dessous datent de cette campagne.

| Épreuve | Résultat et portée |
|---|---|
| Suite principale, `npm test` | 1 970 cas, 1 968 réussites, 0 échec, 2 ignorés sur Mac. Les deux cas concernent la réutilisation d’un PID sous Linux et les droits des fichiers sous Windows. |
| Module de contrôle de contenu, `npm test --workspace @mycf711/dsh-gate` | 185 réussites sur 185, décompte séparé. |
| [Preflight complet](../scripts/preflight.mjs) | **42 réussites, 1 échec, 2 contrôles ignorés** sur 45. La comparaison de la copie Desktop avec le dépôt échoue. L’observation GitHub a été ignorée faute de connexion de `gh` dans le terminal, l’attribution faute de contexte de PR. Les premiers échecs de sockets locales ont disparu après relance avec l’accès local nécessaire. |
| Montage et robustesse | Hôte simulé avec 16 outils et 16 routes. Frontières des 20 modules validées, 21 injections de défauts détectées sur 21, 5 contre-exemples sur 5, deux parcours d’isolation de 9 étapes. L’audit des adaptateurs valide 84 assertions structurelles. |
| Interface | `ui-audit.mjs` donne 11/11 et 100/100. Dans Chrome, `audit-contrast.mjs` mesure 2 842 nœuds par thème. **16 groupes** sous les seuils en clair, dont 8 de texte, et **14 en sombre**, dont 3 de texte. Le preflight accepte la référence existante. Les couleurs de cet aperçu sont approximées. |
| Livraison locale | Archive produite avec `npm pack --ignore-scripts --offline`, 164 fichiers avec le module de contrôle embarqué. Aucun envoi au registre. |
| Forges réelles | Lecture Git de la branche du fork et de l’amont réussie. Appels publics GitHub REST en HTTP 403, sans connexion `gh` utilisable dans ce terminal. Sur GitLab.com, l’adaptateur a lu le projet public `gitlab-org/cli` en HTTP 200 puis 30 tickets mis à jour sur 24 h, par pages de 20, sans troncature. |

Le [contrôle statique de documentation](../scripts/audit-docs-all.mjs) compte 15 outils car son expression de recherche omet `session_create`. Le [montage simulé](../scripts/smoke-mount.mjs) en enregistre bien 16. Aligner le contrôle sur la liste réellement enregistrée.

### Desktop et Web

| Environnement | Observation | Limite de la preuve |
|---|---|---|
| Desktop personnel | Paquet déclaré et installé en **0.0.28**, configuration française. Dans Electron en thème sombre, le volet de session affichait une veille active, la fréquence de 60 s, le report lié à une sous-tâche et le dernier réveil. L’indicateur général signalait une veille en cours sur deux. | La navigation vers le panneau complet n’a pas pu être confirmée par l’automatisation native. La version serveur chargée n’a pas été établie indépendamment. Aucun suivi personnel modifié. |
| Web personnel | Dépendance `^0.0.3`, version sur disque **0.0.3**, paquet présent dans la liste des extensions. | Aucun lancement ni changement du profil personnel. |
| DSH Web isolé avec la copie de 0.0.3 | DSH écarte explicitement ce paquet, dont la plage de compatibilité se termine avant la série 0.3. Les six routes consultées répondent 404, même dans le navigateur connecté à l’hôte. | Reproduction avec le paquet du Mac et un état vierge. Les autres extensions et données personnelles ne sont pas reproduites. |
| DSH Web isolé avec le code de 0.0.29 | Profil Web réel, état temporaire distinct, langue `fr`, Chrome en français. SuperAgent est présent dans la barre latérale. Ouverture de la vue globale, clic sur un dépôt, affichage à 1 350 puis 700 px. Les quatre veilles suspendues apparaissent. | La source du clone était montée localement. Pas de modèle connecté, de compte de forge ni de réveil réel dans cet hôte. |

**Distinction importante pour le diagnostic.** Sur le Web isolé en 0.0.29, [verify-live](../scripts/verify-live.mjs) sans session reçoit 401. Après ouverture par le lien de démarrage normal de DSH, les routes `state`, `diagnose`, `update`, `tickets`, `outbox` et `draft` répondent 200. Une seconde lecture de `state` avec son ETag retourne 304. L’absence d’authentification peut donc être confondue avec un module absent ou une version périmée.

Le [contrôle de version des profils](../scripts/check-profile-version.mjs) avec le bon `DSH_HOME` ne recensait que Desktop. Il ignore la plage `^0.0.3` de Web. Le [contrôle de synchronisation](../scripts/sync-profile.mjs) signale 10 différences sur Desktop et 5 cibles absentes et 30 différences sur Web, par rapport aux cibles de développement de 0.0.29. Il attend notamment une dépendance imbriquée alors qu’elle est résolue au niveau du profil Web. Ne pas lancer une réparation de liens sur cette seule base.

### Scénario Web reproductible

1. Utiliser un profil Web temporaire, une adresse de bouclage, un répertoire `DSH_SUPERAGENT_STATE` vierge et le mode hors ligne. Vérifier la version, la langue et l’absence de suivis. Garder les informations de connexion dans le navigateur. Isoler les transports pour les simulations. Le mode hors ligne seul ne neutralise pas tous les appels GitLab et `DSH_SUPERAGENT_NO_POLL` laisse le minuteur récurrent enregistré.
2. Dans une session de test A, créer par la route `watch` quatre veilles **désactivées**, à 130 s, pour le même chemin fictif. Croiser GitHub et GitLab avec les types ticket et contribution. Les quatre créations ont renvoyé 200 avec quatre identifiants distincts.
3. Relire A puis B. A voit quatre veilles, B aucune. La tentative de B de suspendre une veille de A renvoie 403. La modification de l’objectif sans renvoyer l’intervalle retourne 200 et conserve les 130 s. Un sondage manuel d’une veille en pause renvoie 409.
4. Soumettre une URL GitLab sur un domaine réservé aux exemples. La réponse 400 limite les hôtes acceptés aux domaines publics. Dans la vue globale en français, les quatre étiquettes par défaut contiennent encore des caractères Han. Les quatre suppressions de test ont renvoyé 200 et la liste finale était vide.

L’écran suggère de vérifier maintenant alors que les quatre suivis sont suspendus. Une mention de lecture seule apparaît également dans cette simulation hors ligne. Elle ne prouve aucun refus de la part d’une forge. La prochaine version doit distinguer accès inconnu, accès refusé et veille en pause.

Les scripts Chromium n’ont pas fourni de validation indépendante. Faute de `ego-browser`, un adaptateur Playwright temporaire a tenté les deux bancs avec les ressources de DSH installé. Le [banc de session](../scripts/verify-session-ui-chromium.mjs) produit une erreur de syntaxe dans le module généré. L’analyse du texte généré situe une parenthèse manquante dans la construction de la navigation autour de `nav-host-right`. Le [banc du panneau](../scripts/verify-panel-chromium.mjs) ne retrouve pas React dans les modules capturés. Reproduire avec l’outil prévu et corriger les bancs avant d’attribuer ces échecs au plugin.

## 2. Fonctionnement et risques

Le [serveur](../lib/index.js) assemble outils, routes, minuteries et stockage. Le [moteur de règles](../lib/watch.js) filtre et classe les éléments. Les [modules](architecture.fr.md) gèrent les positions de lecture, tickets, fils, exécutions, brouillons et envois. Le [client](../client.js) réunit panneau global, volet de session et barre d’état. Les deux points d’entrée dépassent respectivement 8 700 et 6 800 lignes. Les nouveaux flux devraient utiliser les modules existants et laisser l’assemblage à ces deux points d’entrée.

| Priorité | Preuve | Conséquence |
|---|---|---|
| P0, reproduit hors ligne | Dans une même session, créer `gitlab:acme/demo` et `acme/demo` avec `watch_start`, puis inverser l’ordre dans un état vierge. Avec `watch_ack`, le préfixe GitLab ne trouve aucune veille. Le chemin nu place le ticket dans la boîte d’envoi de la **première forge créée**. Transport neutralisé, étiquette de test invalide et aucun commentaire. Voir [serveur](../lib/index.js), lignes 6597–6604, et la résolution différente de `watch_pr_ack`, lignes 8161–8167. | Une action peut préparer une écriture sur la mauvaise forge. Interdire toute mise en file ambiguë. |
| P0, observé dans le code | Le [fil de travail](../lib/rooms/modular-runtime.js) utilise forge, chemin et numéro. Le répertoire [d’état](../lib/index.js), lignes 411–416, est commun par défaut aux profils et aux identifiants. | Tester un ticket et une MR GitLab de même numéro, deux instances homonymes, deux profils simultanés et les reçus tardifs. Le test Web entre deux sessions ne couvre pas ces collisions. |
| P0, limites reproduites | Avec des pages synthétiques, [GitHub](../lib/gh-format.js) lit 299 et 300 éléments intégralement, puis 300 sur 301. [GitLab](../lib/gitlab.js) en lit 199 et 200 intégralement, puis 200 sur 201 avec le réglage de 20 par page. Les deux signalent la troncature. | Le [serveur](../lib/index.js), lignes 3389–3558, diffère le lot GitHub sans poursuivre au-delà de la troisième page. Un gros dépôt peut rester bloqué. Sur GitLab, tester le repli sur la dernière tentative, le recouvrement de 30 min et le mode commentaires seuls. La perte en production reste à démontrer. |
| P1, couverture | Les tickets entrants couvrent aussi des PR GitHub. La veille dédiée aux réponses recherche les contributions ouvertes du compte depuis un fork. [GitLab](../lib/gitlab.js) lit les notes et approbations, mais la tête de branche ne déclenche pas la même détection que sur GitHub. Le serveur lit le pipeline pour enrichir un réveil de MR déjà décidé. | Une nouvelle exécution CI, un échec isolé ou un envoi sur une branche sans PR ne déclenche pas de veille générale. |
| P1, règles | L’[empreinte du ticket](../lib/rooms/data-provider.js) utilise le nombre de commentaires. L’édition d’un commentaire à nombre constant demande un suivi propre. La voie des contributions sortantes ne réutilise pas tous les filtres et priorités de la voie des tickets. | Une option enregistrée ne garantit pas son effet. Exiger un cas accepté et un exclu par règle. |
| P1, interface à confirmer | [client.js](../client.js), lignes 1546–1579, 1803–1829 et 4698–4759. Le type est proposé par le schéma commun en édition alors que l’enregistrement reprend le type initial. Le volet masque des onglets dont certaines références de focus et de nom accessible subsistent. | Tester la relecture après modification, les identifiants accessibles, le clavier et le focus avec les deux panneaux ouverts. |

## 3. Français et contenu effectivement distribué

Inventaire au commit de référence, avant ces documents. Lecture des chemins de `git ls-files -z`, exclusion des binaires contenant un octet nul, comptage Unicode avec `\p{Script=Han}`. Même mesure sur les fichiers extraits de l’archive locale. Ces nombres incluent les commentaires, les données de test et l’historique écrit.

| Périmètre | Mesure |
|---|---|
| Dépôt | 436 fichiers suivis, 418 textes. **246 textes concernés, 336 606 caractères Han, 22 722 lignes.** |
| Paquet local | **54 textes concernés sur 146, 278 409 caractères Han**. Les images font l’objet d’un contrôle séparé. |
| Principaux postes du dépôt | Journal des versions 160 363, serveur et modules de `lib/` 76 464, scripts 40 753, client 23 361, tests 18 594, sous-paquets 12 964. |
| Contrôle actuel | [Couverture i18n](../scripts/i18n-coverage.mjs) à 100 % sur **deux paires de documents**. Les 73 textes sous `docs/` ne contenaient pas de Han littéral. Au moins deux captures existantes contenaient du chinois. |
| Effet visible | En Web français, 24 caractères Han dans le texte de la page avec quatre veilles, 30 après ouverture d’une fiche. Avec un hôte simulé en français, présence détectée dans le diagnostic texte et JSON et dans le statut JSON. |

La langue par défaut du serveur reste `zh`. Des chemins JSON la forcent aussi. Le [catalogue](../lib/server-copy.js) peut renvoyer la chaîne d’origine lorsqu’une traduction manque. Les étiquettes de traitement, le schéma de configuration, les [préréglages](../cordis.patch.yml), les règles de contenu et les instantanés ont des dépendances distinctes. La [proposition nº 204](https://github.com/franckbouda/dsh-session-superagent/pull/204), examinée au commit `b76c267`, traite notamment les dates et pluriels avec `Intl`. Elle ne fait pas partie du commit audité.

## 4. Limites et suite

La [comparaison avec l’amont](plan-superagent.fr.md#suivi-amont) et les actions proposées figurent dans le plan. Les contrôles réalisés ne permettent pas de déclarer les deux profils opérationnels de bout en bout. Restent notamment une version commune chargée sur les deux profils personnels, la navigation et la saisie complètes, les réveils réels avec modèle, les comptes privés, l’écriture puis la relecture sur des dépôts d’essai, la veille prolongée et la reprise après mise en sommeil du Mac.

Aucun profil personnel, dépôt distant, abonnement ou réglage de sécurité n’a été modifié. Aucun message, acquittement, tag ou paquet n’a été publié.
