# Plan de travail pour SuperAgent

**Proposition du 16 décembre 2026** · [Audit du Mac et preuves](audit-superagent.fr.md) · [Guide du plugin](guide.fr.md) · [Architecture](architecture.fr.md)

Le résultat attendu est qu’une personne puisse choisir un dépôt GitHub ou GitLab, sélectionner ce qui mérite son attention, vérifier la règle sur un exemple, puis comprendre chaque notification en français. Desktop et Web doivent donner la même réponse pour les mêmes règles et indiquer clairement toute interruption de couverture.

**Première livraison recommandée** — rendre Web compatible, empêcher tout acquittement ambigu et rendre le suivi amont fiable. Conserver les veilles existantes avec leurs réglages. Puis ajouter un premier parcours complet où un pipeline échoue sur `main`, la session est prévenue une fois et le retour au vert clôt l’incident. Ce parcours oblige à valider ensemble les deux forges, la reprise, les réglages et l’interface.

## Ordre de réalisation

Les lots sont des unités de travail à découper en petites propositions relisibles. Les numéros indiquent les dépendances, sans imposer de date de publication.

| Lot | Priorité et responsable proposé | Dépend de | Condition de sortie |
|---|---|---|---|
| 0. Référence commune | P0 · intégration DSH | Immédiat | Une même version compatible est identifiée côté disque, serveur et client des deux profils de recette. |
| 1. Identités et écritures | P0 · moteur et connecteurs | 0 pour la recette | Les collisions et les demandes ambiguës ne provoquent aucune écriture. Migration et retour arrière prouvés. |
| 2. Sélection amont | P0 · maintenance | Immédiat, en parallèle | Chaque changement a une décision motivée. Une panne de collecte est visible et fait échouer le contrôle. |
| 3. Collecte et reprise | P0 · moteur | 1 | Les rafales, les quotas, la suspension du Mac et les sessions occupées sont traités sans perte silencieuse. |
| 4. Forges et événements | P1 · GitHub et GitLab | 1 et 3, inventaire dès le départ | Parité vérifiée par événement, y compris les pipelines indépendants et les instances GitLab configurées. |
| 5. Règles et interface | P1 · produit et interface | Maquettes dès 0, intégration avec 3 et 4 | Création, modification, simulation et explication des décisions fonctionnent sur les deux profils. |
| 6. Français intégral | P1 · rédaction, interface et tests | Inventaire dès 0, contrôle à chaque lot | Aucun contenu chinois livré par le projet. Anciens réglages, protections et contrats préservés. |
| 7. Qualification et livraison | Bloque la publication · tests et opérateur | Tous les lots concernés | Preuves par profil et forge, validation humaine de l’interface, paquet vérifié et restauration répétée. |

## 0. Retrouver un environnement comparable

1. Relever à chaque campagne le commit, le paquet, les versions de macOS, DSH et Node, le profil, la langue, les versions client et serveur et la présence du style du panneau. Enregistrer séparément « installé », « chargé » et « testé ». Refaire l’état des branches et des contributions en cours avant de coder.
2. Corriger le [diagnostic des profils](../scripts/check-profile-version.mjs) pour reconnaître les plages de versions, le répertoire de données macOS et la compatibilité avec DSH. Distinguer une dépendance résolue au niveau du profil d’un module réellement absent. Réserver la réparation des liens aux montages de développement concernés.
3. Créer deux environnements de recette avec profils, états, sessions et identifiants distincts. Tester l’archive npm locale puis le paquet publié. Utiliser une version compatible sur les deux surfaces. Pour Web, sortir de `^0.0.3` qui ne sélectionne pas 0.0.29. Le profil Desktop se pilote depuis Electron. Les modifications de bundles des profils personnels et les arrêts ou redémarrages de DSH restent à l’opérateur.
4. Adapter [verify-live](../scripts/verify-live.mjs) au contexte authentifié fourni par l’hôte. Distinguer 401, 403, 404, serveur inaccessible et version différente. Vérifier 200 puis 304, l’injection de styles, la disponibilité des 16 outils et des 16 routes de référence, puis le cycle de déchargement et rechargement sans minuterie résiduelle.
5. Réparer les deux bancs Chromium. Tester la syntaxe du module **après** génération et l’accès aux composants React de la version de DSH installée. Rendre les assertions indépendantes d’une ancienne version fixe de Chromium et de textes chinois. Conserver un parcours dans l’hôte en complément.

## 1. Éviter les erreurs de cible

- **Connexion.** Lier une connexion à une forge, un hôte validé, une identité de compte et des droits détectés. Conserver GitHub.com et GitLab.com, ajouter GitLab auto-hébergé avec sous-groupes, hôte et port explicites. Qualifier GitHub Enterprise Server sur la même abstraction si une instance est disponible. Préserver Gitee en non-régression.
- **Identité.** Résoudre chaque URL en identifiant de projet stable propre à l’instance. Conserver le chemin lisible pour l’affichage et les renommages. Distinguer projet, type de ressource et identifiant natif. Séparer l’événement de sa destination, qui inclut profil, session, veille et génération. Un ticket GitLab et une MR de même numéro doivent coexister.
- **Résolution unique.** Réutiliser la même fonction pour le panneau, `watch_start`, `watch_ack`, `watch_pr_start`, `watch_pr_ack`, les arrêts, les outils de diagnostic, le routage et la boîte d’envoi. Préférer un identifiant de veille. Accepter les anciennes formes si la résolution est unique. Si plusieurs cibles restent possibles, afficher les choix et interrompre avant mise en file. Revalider la cible au moment de l’envoi.
- **Profils.** Isoler les états et les identifiants par défaut. Pour une veille voulue sur les deux profils, proposer un propriétaire d’exécution et un second affichage en lecture seule. Si deux sessions doivent être prévenues, exiger deux destinations explicites. Ne pas dupliquer automatiquement l’état historique commun.
- **Migration.** Sauvegarder localement l’ancien état, relever schéma et révision, proposer une simulation avec le nombre d’objets convertis, ambigus et laissés en attente. Migrer positions, reçus, brouillons, fils, affectations et messages en attente sous verrou, avec écriture atomique. Relancer deux fois la migration. Toute cible incertaine reste suspendue avec explication.
- **Droits.** Démarrer en lecture seule. Distinguer lecture, commentaire, gestion d’étiquettes et actions CI. Une veille de CI n’autorise ni relance ni annulation. Préserver les confirmations existantes. Afficher la forge et la cible avant toute écriture. Garder les secrets hors du modèle, des exports, captures et journaux. Refuser les redirections d’identifiants vers un autre hôte.

**Test bloquant** — même chemin sur GitHub, GitLab.com et deux instances GitLab, mêmes numéros, deux profils et deux sessions. Inverser les ordres de création, renommer le projet, supprimer puis recréer une veille pendant un envoi. Attendre zéro message mal adressé, zéro écriture ambiguë et un refus explicite entre sessions non autorisées.

<a id="suivi-amont"></a>

## 2. Suivre le dépôt d’origine et sélectionner les apports

Le [workflow existant](../.github/workflows/sync-upstream.yml) est prévu chaque jour à 04 h 23 UTC et sur demande, en lecture seule. Son exécution planifiée sur GitHub reste à confirmer. Le [script](../scripts/sync-upstream.mjs) compare les historiques et recense surtout des chaînes à traduire. Une source locale introuvable a reproduit une sortie **0 avec un JSON vide**. Corriger d’abord ce faux succès.

Comparaison Git du 16 décembre, sans fusion, entre [le fork](https://github.com/franckbouda/dsh-session-superagent/tree/33436f98c714b18aee17f782a8e66e09e1aecf40) et [l’amont 2.0.127](https://github.com/MYCF711/dsh-session-superagent/tree/e6e2b1b0fb84463c21cc93ced3804ed4ccd0d352). Ancêtre commun `4dbfba7`, 369 commits propres au fork, 16 propres à l’amont dont deux fusions, 57 fichiers modifiés côté amont depuis l’ancêtre. Les propositions ci-dessous sont un premier tri à vérifier sur la prochaine tête.

| Candidat amont | Décision proposée | Preuve exigée avant reprise |
|---|---|---|
| [GitLab auto-hébergé, nº 218](https://github.com/MYCF711/dsh-session-superagent/pull/218) | Adapter en priorité les éléments manquants de la gestion des hôtes. Comparer d’abord le chantier [nº 30 du fork](https://github.com/franckbouda/dsh-session-superagent/issues/30). | Deux instances homonymes, isolation des jetons, sous-groupes, notes, pagination des étiquettes, approbations et pipelines déjà couverts par le fork. |
| [Reprise de session, nº 215](https://github.com/MYCF711/dsh-session-superagent/pull/215), [compatibilité nº 225](https://github.com/MYCF711/dsh-session-superagent/pull/225) et [rectification nº 227](https://github.com/MYCF711/dsh-session-superagent/pull/227) | Examiner ensemble avec `ff733b4`. Reproduire sur la 0.3 du Mac avant de retenir un changement. | Session sur disque, non chargée, supprimée, occupée puis disponible. Aucune réactivation indue. Vérifier le stockage réellement utilisé. |
| [Écritures derrière un proxy, nº 224](https://github.com/MYCF711/dsh-session-superagent/pull/224) | Adapter si le défaut est reproduit sur une publication Web avec URL publique. | Origine légitime acceptée, origine étrangère refusée, contrôle de confiance de DSH conservé. |
| [Diagnostic GitHub, nº 221](https://github.com/MYCF711/dsh-session-superagent/pull/221), [services facultatifs, nº 214](https://github.com/MYCF711/dsh-session-superagent/pull/214) | Comparer au diagnostic et à [host-service.js](../lib/host-service.js). Porter uniquement les différences utiles. | Compte CLI valide sans jeton dédié, CLI déconnectée, GitLab seul, hôte sans service optionnel. |
| [Recherche de session, nº 211](https://github.com/MYCF711/dsh-session-superagent/pull/211) et `748bb1f` | Évaluer la recherche sur une longue liste. Isoler la correction d’analyse des dépôts des métadonnées de publication. | Deux sessions homonymes, clavier, sélection persistante et URL avec sous-groupes. |
| Métadonnées, traductions d’origine, fusions et documentation | Conserver les informations utiles en français et les attributions. Écarter les changements de nom, version, destination de publication ou langue par défaut contraires au fork. | Justification pour chaque commit, y compris ceux déjà couverts. |

**Fonctionnement quotidien proposé**

1. Conserver le rapport dans les artefacts de CI et le résumé du job. Enregistrer séparément le dernier SHA observé et le dernier SHA examiné. Versionner le registre de décisions dans le fork via les PR de maintenance, sans donner de droit d’écriture au workflow quotidien.
2. Distinguer absence de changement, erreur de collecte, historique réécrit et analyse partielle. Branche absente, lecture impossible ou JSON invalide doivent produire un diagnostic français et un code non nul. Ne jamais avancer le dernier SHA examiné sur erreur.
3. Comparer les changements depuis le dernier examen. Détecter les reprises équivalentes par différence de contenu, historique et tests. Classer sécurité, données, compatibilité DSH, forges, ergonomie et documentation. Une note par changement contient SHA, lien, impact, dépendances, décision, justification, tests, auteur et PR associée.
4. Choisir entre **reprendre**, **adapter**, **déjà couvert**, **différer** et **écarter**. Revoir les urgences dès le rapport et les autres éléments chaque semaine. Rejouer le défaut sur le fork, garder les tests amont et ajouter un contre-exemple propre au fork. Respecter les crédits et la licence.
5. Une branche ciblée par sujet, revue et CI du fork. Aucun remplacement global de `main`, aucune fusion automatique. Vérifier le premier lancement manuel puis un lancement programmé, y compris la visibilité du rapport vide et d’une panne simulée.

## 3. Collecter et reprendre sans perte silencieuse

**Deux modes complémentaires.** Sur le Mac seul, le plugin interroge périodiquement les API, avec une commande de vérification immédiate. Pour les transitions brèves ou survenues pendant une veille du Mac, proposer en complément un récepteur de webhooks persistant et accessible aux forges. Le Mac peut récupérer les événements par connexion sortante. Aucune exposition directe de l’interface DSH. Le mode local reste utilisable sans infrastructure supplémentaire.

Les limites doivent être visibles. Un sondage peut manquer une modification annulée entre deux lectures. GitLab peut omettre un envoi qui touche trop de références. GitHub recommande de traiter les livraisons manquées et d’identifier les doublons. Ces contraintes justifient un rapprochement périodique avec les API, même avec les notifications actives. Voir les [limites GitLab](https://docs.gitlab.com/user/project/integrations/webhooks/) et les [recommandations GitHub](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks).

1. **Acquisition.** Déclarer les capacités et les droits observés par connexion. Utiliser une position de lecture par projet et par flux, avec date de modification, identifiant stable pour départager les égalités, page de reprise et recouvrement. Pour les API sans historique suffisant, comparer des instantanés paginés. Un ETag ne vaut que pour la requête concernée.
2. **Réception.** Si un récepteur est configuré, vérifier l’authenticité selon la forge et sa version, limiter taille et débit, dédupliquer les livraisons et répondre après persistance durable. Refuser les signatures invalides. Garder les contenus distants comme des données non fiables, sans leur donner le pouvoir de modifier les consignes ou d’autoriser une action.
3. **Normalisation.** Une entrée contient instance, projet, ressource, événement, action, acteur, révision, horodatage de la forge, date de réception, lien et provenance. Utiliser l’identifiant natif de l’événement quand il existe. Rapprocher webhook et API sur la ressource et la révision. Préserver deux tentatives CI successives ou deux commentaires différents au même instant.
4. **Persistance.** Enregistrer ensemble le lot reçu et la progression sûre. Conserver séparément les décisions, la file à livrer et les reçus. Une page en panne ou une écriture disque ratée ne doit jamais valider le reste du lot. Rendre la reprise indépendante de la dernière tentative de sondage. Réutiliser les [positions de lecture](../lib/rooms/watermark-state.js), la [planification](../lib/rooms/scheduler.js) et la [boîte d’envoi](../lib/rooms/outbox.js).
5. **Décision et livraison.** Séparer collecte, notification et action. Une plage silencieuse peut conserver les événements pour un résumé. Une pause explicite arrête les nouveaux sondages et affiche au retour les options de rattrapage. Une session occupée conserve ses événements à livrer. Réessayer avec délai progressif, tenir compte des quotas et de `Retry-After`, borner le stockage et afficher les échecs persistants.
6. **Réconciliation.** Au réveil du Mac, après coupure et périodiquement, comparer les ressources connues à la forge. Montrer la dernière fenêtre complète, le retard, les flux indisponibles, les doublons écartés et les intervalles non récupérables. Ne jamais présenter une collecte incomplète comme « aucun changement ».

## 4. Couverture GitHub et GitLab

Maintenir un catalogue versionné par fournisseur à partir des [événements GitHub](https://docs.github.com/en/webhooks/webhook-events-and-payloads) et des [événements GitLab](https://docs.gitlab.com/user/project/integrations/webhook_events/). À chaque évolution de ces catalogues, toute nouvelle famille doit être classée. L’option **Tout surveiller** active toutes les familles accessibles et énumère les exceptions avec leur raison. Les noms ci-dessous désignent des objectifs de couverture à qualifier sur chaque instance.

| Famille | GitHub | GitLab | Cas décisif |
|---|---|---|---|
| Tickets | Issues, affectations, étiquettes, jalons, état | Issues, sous-groupes, affectations, étiquettes, jalons, état | Création, modification, fermeture, réouverture et suppression lorsqu’elle est observable. |
| Conversations | Commentaires de ticket, de PR, de revue et de commit, discussions | Notes de ticket, MR et commit, discussions et fils de revue | Distinguer ajout, édition, suppression et résolution. Ne pas dépendre du seul compteur. |
| Contributions | Toutes les PR du dépôt, internes ou issues d’un fork, revues, demandes de modification, fusion | Toutes les MR, brouillons, approbations, retraits, conflits et fusion | Une PR de collègue et une MR interne sont suivies même si le compte ne les a pas créées. Garder « Mes contributions » comme filtre. |
| Dépôt Git | Envois, commits, création et suppression de branches et de tags, réécriture | Envois de commits et de tags, branches et références | Repérer un envoi sans PR, un changement forcé et un envoi groupé. Filtrer par chemin modifié. |
| Intégration continue | Actions, exécutions, tâches, vérifications et statuts de commit | Pipelines, tâches, relances, pipelines enfants et planifiés | Échec, annulation, blocage manuel, nouvelle tentative, succès et retour au vert, avec ou sans PR/MR. |
| Livraison | Versions publiées, déploiements, statuts, environnements et paquets | Versions, déploiements, environnements et registre | Distinguer une version publiée d’un simple tag, signaler un déploiement échoué. |
| Activité et configuration | Wiki, forks, étoiles, membres, protections, changements du dépôt et alertes disponibles | Wiki, membres, paramètres, événements de groupe, d’audit ou de sécurité accessibles | Rendre explicites les droits, offres ou intégrations supplémentaires nécessaires. Respecter les restrictions de visibilité. |

Pour chaque ligne, documenter la source API, l’événement webhook, les actions disponibles, les droits minimaux, la pagination, la clé de déduplication, les filtres, le délai visé, la récupération après coupure et le test associé. Afficher l’un des états **actif**, **partiel**, **autorisation requise**, **indisponible sur cette instance** ou **désactivé**. Réévaluer les droits après changement de connexion. Aucune permission administrative implicite.

**Parité des outils de session.** Aujourd’hui, `repo_here` appelle `gh repo view` et l’outil `github` vise l’API GitHub. Étendre la découverte du dépôt aux URL GitLab HTTPS et SSH, aux sous-groupes et aux dépôts ayant plusieurs origines. Conserver les appels GitHub existants. Fournir l’équivalent GitLab pour les opérations utiles au suivi, avec des actions nommées pour lire les détails, consulter la CI, commenter et poser une étiquette. Appliquer les [règles de confirmation](regles-des-outils.fr.md) et les contrôles de portée à chaque action. Vérifier la parité entre les instructions de l’agent, les outils et le panneau, y compris sans installation de `gh` pour un usage GitLab seul.

**Premier parcours vertical à livrer.** Créer une veille « Échecs et rétablissements sur main » dans un dépôt de test de chaque forge. Déclencher un échec sans demande de fusion, relivrer la même notification, laisser passer un sondage puis réussir la tentative suivante. Attendre une alerte d’échec avec lien vers la tâche fautive et une information de rétablissement liée au même incident. Une autre branche et un succès sans incident préalable restent silencieux. Répéter hors ligne puis à la reconnexion.

## 5. Rendre les surveillances compréhensibles

### Créer une veille en quatre étapes

| Étape | Ce que voit la personne | Ce que vérifie le plugin |
|---|---|---|
| 1. Choisir le dépôt | Coller une URL ou choisir une connexion, puis sélectionner la session depuis la vue globale. Le volet propose la session courante. | Afficher forge, hôte, projet, session, compte, droits et limites. Lever les homonymies avant de continuer. |
| 2. Choisir les changements | Préréglages « Tout surveiller », « Tickets et commentaires », « Revues attendues », « Échecs de CI », « Versions et déploiements » ou sélection personnalisée. | Détailler les événements inclus et exclus, les besoins en droits et la couverture effective. |
| 3. Choisir la réaction | Observer, notifier, résumer à heure fixe ou réveiller la session. Choisir les heures actives, le fuseau, le délai, les plafonds et le regroupement. | Montrer l’effet sur le démarrage historique, les interruptions et la consommation de quota. L’observation ne provoque ni réveil ni écriture. |
| 4. Tester et activer | Résumé en une phrase et bouton « Tester ma règle » avec un événement admis et un événement ignoré. | Simulation sans effet de bord, explication de la première règle déterminante, confirmation, enregistrement et relecture depuis le serveur. |

**Exemple de résumé** — « Sur GitLab, préviens la session Livraison si un pipeline de la branche main échoue. Regroupe les échecs pendant dix minutes. Signale le retour au vert. N’écris rien sur le dépôt. »

Les options avancées couvrent branches, tags, chemins, fichiers, acteurs, robots autorisés, mentions, affectations, étiquettes incluses ou exclues, brouillons, priorités, états et types de tâches CI. Définir les exclusions avant les inclusions, le cumul des critères, les plages passant minuit et les changements d’heure. Proposer duplication, pause, reprise avec choix du rattrapage, suppression confirmée et export de règles sans secrets. En édition, garder le type en lecture seule ou proposer explicitement une nouvelle veille avec aperçu des conséquences.

### Lire et comprendre une décision

- **Page globale à gauche.** Priorité aux incidents et au dernier changement utile. Chaque ligne affiche forge, hôte, projet, type de veille, session, état, dernière vérification réussie, prochaine vérification et action recommandée. Les détails techniques et le routage avancé restent accessibles à la demande.
- **Volet de session à droite.** Afficher uniquement le projet et les tâches autorisés. Donner un accès clair aux tickets, exécutions, envois, brouillons et état du service. Dans les deux surfaces, centrer l’historique sur « Que s’est-il passé ? », « Pourquoi cette décision ? » et « Que puis-je faire ? ».
- **Réactions adaptées.** Sur une veille suspendue proposer « Reprendre ». Pour une autorisation insuffisante indiquer la forge, le droit manquant et l’action possible. Ne pas conseiller la connexion à GitHub à un utilisateur GitLab. Afficher le succès d’une vérification après son résultat, y compris si elle n’a produit aucun événement.
- **Un seul contrat de règles.** Partager schéma, validations et moteur de simulation entre le panneau, l’API et les outils. Ne proposer que les champs appliqués. Comparer les lectures après sauvegarde, le diagnostic et la trace. Maintenir le [contrat JSON](contrat-json.fr.md) et [ses tests de stabilité](../test/fixtures/contract-stability.json).

### Fidélité à DSH et essais humains

Retrouver les ressources officielles indiquées dans [AGENTS.md](../AGENTS.md) avant de modifier l’interface. Elles n’ont pas été trouvées à l’emplacement attendu sur ce Mac. Consulter ensuite le [système de conception](design-system.fr.md) et les [textes d’interface](textes-interface.fr.md). Réutiliser les composants de l’hôte, consigner toute adaptation et comparer DOM, styles calculés, icônes et comportements.

Tester les thèmes clair et sombre, le volet de 314, 320, 390 et 480 px, une fenêtre de 700 px et une grande fenêtre. Vérifier zoom à 200 %, saisie accentuée, collage, IME, clic, tabulation, flèches, Échap, restitution du focus, VoiceOver, absence de chevauchement et identifiants accessibles uniques. Viser zéro contraste bloquant et contrôler les couleurs dans DSH. Tester aussi le tactile lorsque le matériel le permet.

Faire réaliser sans aide trois tâches à des personnes qui découvrent le plugin, sur des données de test. Créer une alerte de CI, expliquer un commentaire ignoré et suspendre puis reprendre la bonne veille. Relever durée, erreurs de cible et demandes d’aide. La cible proposée est une première règle simple en moins de deux minutes et aucune erreur de dépôt. Pour **chaque lot d’interface**, deux revues indépendantes à l’aveugle, en boîte noire puis par comparaison à DSH. Présenter les captures et faire confirmer les interactions par l’utilisateur **avant tout envoi**.

## 6. Passer au français intégral

**Périmètre proposé** — tous les fichiers maintenus et distribués par le fork, y compris les commentaires de code, tests, données d’exemple, descriptions des outils, configurations, captures et archives npm. Préserver l’historique Git publié, les noms techniques stables et les données des utilisateurs et des forges. Pour les contenus externes comportant du chinois, proposer un affichage français ou un masquage par défaut avec indication de la source. Ne pas modifier le texte d’un tiers sur la forge ni le transmettre à un service de traduction sans accord.

1. **Mesurer dès le premier lot.** Remplacer le taux limité à deux paires par un inventaire de tous les chemins et textes suivis, des textes décodés et du paquet décompressé, dépendance embarquée comprise. Échouer immédiatement sur toute nouvelle occurrence. Réduire le stock mesuré à chaque lot jusqu’à zéro, puis supprimer la tolérance temporaire.
2. **Changer la langue de référence.** Utiliser le français au premier rendu, sans configuration, après migration d’une ancienne locale et en cas d’erreur. Employer des clés de messages stables et des paramètres nommés. Éliminer les replis vers la langue d’origine dans le client, le serveur, les outils texte et JSON, les réveils, le routeur, la ligne de commande et les deux préréglages. Conserver les identifiants Cordis.
3. **Réviser la rédaction.** Uniformiser « surveillance », « session », « notification » et « marquer comme traité ». Expliquer les termes techniques au premier usage. Vérifier dates, nombres, fuseaux, singulier, pluriel, accents et espaces avec `fr`, `fr-FR` et `fr-CA`. Évaluer la [PR du fork nº 204](https://github.com/franckbouda/dsh-session-superagent/pull/204) avant de refaire ces changements.
4. **Préserver le comportement.** Utiliser une étiquette française pour les nouvelles veilles. Reconnaître l’ancienne étiquette déjà enregistrée ou détectée, avec un nom d’affichage français. Ne pas réétiqueter les dépôts ni rejouer le passé durant la migration. Distinguer messages et motifs de contrôle dans `dsh-gate`. Conserver les détections avec des tests positifs et négatifs, y compris les textes importés.
5. **Achever le dépôt.** Traduire les scripts, journaux de diagnostic, erreurs, prompts, tests, commentaires, guides, modèles GitHub, CI et journal des versions. Remplacer les anciennes ancres et corriger leurs liens. Régénérer les visuels des deux thèmes avec des données fictives. Contrôler les images par reconnaissance de texte et relecture humaine. Vérifier la ponctuation, les textes anglais et le sens des phrases en plus du contrôle Unicode.
6. **Bloquer les régressions.** Adapter `first-run.mjs`, `render-panel-copy.mjs`, les injections de défauts et les tests ancrés sur d’anciens textes. Régénérer les instantanés avec `--write`, examiner le diff, puis les contrôler sans écriture. Tester le DOM, les textes accessibles, infobulles, notifications, diagnostics et champs textuels JSON au chargement, en erreur et hors ligne. Une chaîne volontairement réintroduite dans chaque surface doit faire échouer le contrôle correspondant.

## 7. Recette sur le Mac et livraison

### Matrice obligatoire pour les capacités annoncées

| Profil réel | GitHub.com | GitLab.com | GitLab auto-hébergé |
|---|---|---|---|
| Desktop, application Electron | D-GH | D-GL | D-GLH |
| Web, navigateur connecté à DSH | W-GH | W-GL | W-GLH |

Chaque case reçoit le même jeu de scénarios sur un dépôt public puis un dépôt privé de recette lorsque la visibilité existe. Prévoir un compte lecteur, un compte de test autorisé à écrire et un second acteur pour générer les changements. Sur GitLab, utiliser aussi un sous-groupe et deux projets homonymes sur des hôtes différents. Exécuter les deux profils d’abord séparément puis simultanément. Identifier le cas, la version, le profil, l’hôte, les droits, le résultat attendu, le résultat obtenu, la durée et les preuves expurgées. Distinguer **réussi**, **échoué**, **non exécuté** et **non disponible sur la forge**.

| Scénario | Manipulation et résultat attendu |
|---|---|
| A. Installation et mise à jour | Installation vierge, mise à niveau depuis les versions observées et restauration. Même version aux trois niveaux. Rechargement sans perte de configuration, minuterie doublée ni défaut de style. |
| B. Règles | Créer par l’écran, relire par outil et API, puis modifier en sens inverse. Pour chaque filtre, injecter un cas admis et un exclu. La simulation et la décision réelle concordent. |
| C. Tickets et conversations | Créer, affecter, commenter, éditer à compteur constant, changer les étiquettes, fermer et rouvrir. Tester un robot autorisé et un exclu, le propre commentaire du compte et une réponse tierce après acquittement. |
| D. Contributions et Git | PR ou MR interne et depuis un fork, brouillon, proposition de revue, approbation retirée, modification de tête, fusion, envoi sans PR, branche supprimée et tag. Une règle ciblée ignore les autres ressources. |
| E. CI et livraison | Pipeline planifié ou manuel, tâche en échec, répétition, annulation, relance, rétablissement, publication et déploiement. Valider la chronologie, les liens, le regroupement et les exclusions. |
| F. Actions et sessions | Observer sans réveiller, réveiller une session disponible puis occupée, exécuter dans la session et en session dédiée, tester routage, brouillons concurrents, boîte d’envoi, accusé tardif et reprise. Après autorisation, relire commentaire et étiquette sur la forge et vérifier l’absence de doublon. |
| G. Charge et pannes | 299/300/301 éléments GitHub, 199/200/201 GitLab, puis plusieurs milliers simulés. Couper la page 2, simuler 304 sans cache, 401, 403, 404, 429, 5xx, disque plein, événements en retard et livraison répétée. Vérifier progression sûre, ordre et reprise. |
| H. Endurance | Pendant au moins 24 h, inclure une session occupée plus de 30 min, sommeil et réveil du Mac, perte réseau, redémarrage de recette et expiration des droits. Vérifier la consommation API, la taille de l’état, les délais, la récupération et les intervalles non couverts. |
| I. Lisibilité | Exécuter les parcours du lot 5, contrôler le français du lot 6 et vérifier le panneau global, le volet de session, les fenêtres et la barre d’état dans les deux thèmes. |

Les tests en écriture se font uniquement sur les cibles de recette autorisées, avec une liste des objets créés et leur nettoyage. Les changements sur un dépôt réel ou les messages à des tiers demandent une autorisation explicite. Pour chaque famille, comparer le journal de la forge, le journal de collecte, la décision et la livraison. Une réponse HTTP seule ne suffit pas à valider un réveil.

### Critères pour publier

- **Fiabilité.** Sur le jeu contrôlé, chaque événement attendu est expliqué, chaque notification voulue est livrée une seule fois à chaque destination et aucune notification exclue n’est envoyée. Aucun envoi vers la mauvaise forge, session ou instance. Chaque intervalle impossible à reconstituer reste visible.
- **Délais proposés à mesurer.** En fonctionnement normal, 95 % des notifications par webhook en moins de 30 s après réception et 95 % par sondage dans l’intervalle configuré augmenté de 15 s. Séparer temps de collecte et attente volontaire de la session. Mesurer aussi les retards sous quota.
- **Qualité.** CI GitHub et GitLab avec Node 22 et 24, tests du module de contrôle séparés, preflight complet réussi, contrôles de documentation et de paquet, frontières des modules, contrat JSON, tests d’interface et absence de chinois dans le contenu du projet. Justifier chaque omission et exécuter les cas propres à Linux ou Windows sur la plateforme concernée.
- **Validation humaine.** Deux rapports indépendants par lot d’interface, captures et interactions validées avant envoi. Aucun défaut bloquant ouvert sur la confidentialité, l’intégrité des données, la couverture annoncée ou le parcours principal.
- **Publication.** Suivre [UPDATING.md](../UPDATING.md). Prévoir une version majeure pour le changement de langue par défaut. Aligner paquet, serveur, client, badge et journal. Vérifier le tag sur le bon commit, la release GitHub du fork et `dabou-dsh-superagent` sur npm, y compris `latest`. Réinstaller le paquet distribué et rejouer les parcours essentiels sur les deux profils.
- **Retour arrière.** Suspendre les nouvelles livraisons, préserver les reçus déjà émis, désactiver le nouveau flux si possible. Restaurer une version compatible et la sauvegarde de schéma correspondante, rapprocher les événements reçus pendant l’incident et vérifier l’absence de double écriture avant reprise. La version Web 0.0.3 ne constitue pas un repli viable sur DSH 0.3.

### Premières propositions de modification

1. Diagnostic des deux profils, détection des plages de versions et contrôle Web authentifié. En parallèle, fiabiliser le rapport quotidien et ses codes de sortie.
2. Tests de collision puis résolution commune de la forge pour les acquittements. Ajouter la prise en charge des hôtes GitLab et la migration isolée après comparaison des travaux existants.
3. Pagination durable et séparation entre collecte et livraison. Ajouter dès cette étape le contrôle de non-régression linguistique aux deux CI.
4. Premier parcours CI complet, de l’échec au rétablissement, en observation puis en notification. Présenter les captures des deux profils avant envoi.
5. Étendre famille par famille, achever la francisation du dépôt et du paquet, exécuter la matrice et la campagne d’endurance, puis décider de la livraison sur preuves.
