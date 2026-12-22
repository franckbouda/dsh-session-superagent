# Architecture de SuperAgent

## Couches et responsabilités

| Fichier | Responsabilité |
|---|---|
| `lib/index.js` | Assemble le plugin, obtient les services `tools`, `agents` et `webServer`, enregistre les outils et routes HTTP et gère les minuteurs, les fichiers d’état et le cycle de vie des worktrees isolés. |
| `lib/forge-access.js` | Identifie le compte, vérifie le projet et distingue les droits constatés des possibilités déduites du rôle. |
| `lib/repository-events.js` | Répartit le budget de requêtes entre les flux sélectionnés et reprend les pages interrompues. |
| `lib/git-references.js` | Compare des listes complètes de branches et de tags. Conserve les positions antérieures tant que le relevé est incomplet. |
| `lib/repository-inventory.js` | Compare les listes complètes des membres, des pages du wiki GitLab et des protections. |
| `lib/repository-protections.js` | Compare les protections et rapproche les annonces GitHub des relevés. |
| `lib/repository-webhooks.js` | Vérifie la signature et la cible des livraisons, puis prépare les événements du relais. |
| `lib/repository-members.js` | Identifie les membres et rapproche les changements de droits. |
| `lib/repository-wiki.js` | Identifie les pages et rapproche les révisions du wiki signalées par les deux sources. |
| `lib/repository-deliveries.js` | Compare les inventaires complets des environnements et rattache chaque statut de déploiement à sa cible. |
| `lib/repository-ci.js` | Rattrape les tentatives GitHub intermédiaires et retrouve une tâche en échec dans les derniers relevés des deux forges. |
| `lib/repository-rules.js` | Rapproche le journal de la forge, le relais et les relevés. Applique une règle commune à la simulation et aux alertes. |
| `lib/watch.js` | Regroupe les fonctions de décision sur la nouveauté, les filtres, les réveils, le texte à transmettre, la progression des curseurs, la journalisation des exclusions et les quotas. |
| `lib/rooms/watermark-state.js` | Maintient `obs` et le numéro de cycle par élément. Assure la fusion ligne par ligne et la migration depuis la v1 au moyen de fonctions pures. |
| `lib/rooms/watermark-decision.js` | Classe les observations en `fresh`, `retry`, `unchanged`, `handled` ou `capped` et prépare les lots à traiter. |
| `lib/rooms/data-provider.js` | Définit les capacités obligatoires et facultatives des sources de données et le contrat de cohérence des adaptateurs. Le document amont citait GitHub et Gitee. Le fork intègre également GitLab. |
| `lib/rooms/delivery.js` | Valide `delivered` ou `handled` après un accusé de réception positif. Un accusé peut couvrir une partie du lot. |
| `lib/rooms/scheduler.js` | Gère les délais de reprise, la remise en route, les déclenchements manuels et les interrogations déjà en cours (`inFlight`). Ses minuteurs peuvent être injectés pour les tests. |
| `lib/rooms/projection.js` | Produit les vues figées, en lecture seule, que partagent le panneau, les outils et le diagnostic. |
| `lib/redact.js` | Masque les informations d’authentification. |
| `lib/body.js` | Décode le corps des requêtes. Le repli sur GBK permet notamment au serveur de lire certains chemins écrits en chinois. |

Lors d’un sondage de dépôt, `lib/index.js` transmet la règle active au collecteur. Seul un filtre de chemin active les comparaisons de commits. Sur GitHub, une règle de CI qui accepte les contrôles de commit réutilise le relevé des branches et conserve deux files paginées par révision pour les vérifications et les statuts. La CI seule ne produit aucun événement Git. Le serveur DSH et le relais doivent charger la même version pour rapprocher les trois types de contrôle GitHub et les statuts de déploiement. La lecture des environnements se fait dans le budget de la veille. Elle ne crée aucun minuteur supplémentaire. Les anciennes veilles de livraison démarrent avec un inventaire silencieux à la première lecture. Les nouvelles lectures partagent le budget existant, sans nouveau minuteur. La progression et les décisions sont validées ensemble. Recharger le serveur DSH après installation pour que les veilles existantes utilisent ces modules. Leur premier relevé de références reste silencieux. Voir les [limites de la collecte par dépôt](flux-depot.fr.md).

`watch.js`, `redact.js` et `body.js` ne dépendent d’aucun paquet `@deepseek-ai/*`. Le moteur de tests de Node peut les exercer sans hôte DSH. Les autres contrôles vérifient les routes, le rendu du client, le rechargement entre instances et les métadonnées. Utilisez `npm test` pour activer le mode hors ligne du dépôt.

### Inventaires des accès, du wiki et des protections

Le serveur de `lib/index.js` utilise le même compte pour identifier le projet et lire ses ressources. Le collecteur de `lib/repository-events.js` répartit le budget existant entre les sources demandées, sans ajouter de minuteur. Les lectures du wiki GitLab sont réservées aux règles qui incluent la famille `activity` et acceptent le type `wiki`.

`lib/repository-inventory.js` prépare chaque inventaire séparément. La comparaison porte sur des listes complètes, avec une limite de 5 000 entrées et de 300 changements traités par passage. L’épuisement du budget de requêtes permet de reprendre une lecture paginée. Une erreur de page, une identité invérifiable ou des droits modifiés interrompent la confirmation des absences sans remplacer le dernier relevé validé. Le journal, la position du relais et l’état de collecte sont enregistrés dans la même transaction.

### Inventaires des protections

En 1.0.20, `lib/repository-events.js` ouvre les inventaires de la famille `activity` acceptés par le filtre `types`. Un filtre absent ou vide accepte tous les types de la forge. Le journal `/events` reste commun aux activités. Une règle limitée à `branchProtection` ajoute une seule liste, indépendamment des lectures des références Git et des vérifications de CI.

| Source | Requête de liste | Identité dans le projet |
|---|---|---|
| GitHub `branchProtection` | `GET /repos/{owner}/{repo}/branches?protected=true` | Nom exact de branche |
| GitHub `ruleset` | `GET /repos/{owner}/{repo}/rulesets?includes_parents=true` | Identifiant numérique de l’ensemble |
| GitLab `branchProtection` | `GET /projects/:id/protected_branches` | Nom ou motif de branche |
| GitLab `tagProtection` | `GET /projects/:id/protected_tags` | Nom ou motif de tag |

**Comparaison.** `lib/repository-protections.js` sépare les identités par forge, instance, projet et type. Pour une branche GitHub, il compare les contrôles requis visibles, leur niveau d’application, les associations aux applications et l’option stricte. Un nouveau commit ou un changement d’ordre des contrôles laisse l’empreinte intacte. Pour un ensemble de règles, le résumé comprend le nom, le mode d’application, la cible, la source et la date de modification lorsqu’elle existe. Le mode `enabled` est normalisé en `active`. Le collecteur ne demande aucun détail par règle.

Sur GitLab, les droits d’envoi, de fusion et de création de tags sont convertis en ensembles d’empreintes triées. La comparaison tient compte du niveau et des bénéficiaires visibles, y compris les comptes, groupes, clés de déploiement et rôles personnalisés. Les numéros des lignes d’attribution et leurs descriptions sont ignorés. Les options absentes servent de référence inconnue au relevé suivant. Une variation de visibilité des bénéficiaires peut modifier l’empreinte sans prouver une décision d’administration.

**Données conservées.** Le relevé conserve le nom ou le motif, les empreintes, les indicateurs observables et, pour les ensembles, leur identifiant, leur état et leur date. Les listes de bénéficiaires, leurs identifiants en clair, leurs courriels et les exceptions de contournement restent hors du journal. Un relais GitHub peut fournir le pseudonyme de l’auteur. Les [filtres et limites par forge](flux-depot.fr.md#protections-des-branches-et-des-tags) précisent quand cette information peut manquer.

**Rapprochement.** `lib/repository-webhooks.js` vérifie la livraison GitHub et sa cible. Une livraison sans objet `rule` ou `repository_ruleset` reste une activité générique. `lib/repository-rules.js` appelle `pairProtection` pour rapprocher une annonce et un relevé de même identité reçus à quinze minutes d’intervalle au plus. Les actions doivent être compatibles. Le nom et le mode d’un ensemble, sa date et les contrôles requis lorsqu’ils sont comparables permettent de distinguer des modifications proches. Une suppression explicite peut absorber l’absence confirmée ensuite. Un motif et une branche de noms différents restent distincts. Des signaux incomplets ou trop éloignés peuvent donc produire deux alertes pour une seule opération.

**Lectures protégées.** Depuis la version 1.0.23, `lib/repository-private.js` réduit les réponses aux identifiants, dates et états nécessaires avant le calcul des révisions. Les clés d’historique distinguent la source et le projet. Un compteur de révision distingue les retours à un état connu. Les données brutes des alertes ne sont pas incluses dans les empreintes des pages. La liste des [sources protégées](flux-depot.fr.md#alertes-de-sécurité-et-journal-daudit) ne peut pas être remplacée par un événement du relais partagé. Les curseurs ne modifient jamais la cible de la requête.

Dans `lib/index.js`, la vérification de l’identité précède les lectures. Le serveur fournit au collecteur le numéro du compte vérifié pour limiter le journal d’audit. Chaque cycle invalide les anciens droits de lecture des sources protégées. Pour les veilles couvrant de nombreuses familles, les tickets et la vérification des flux protégés déjà en attente disposent de créneaux dans le budget existant. Les restrictions sont conservées même si la validation du lot échoue lors d’une lecture concurrente. Le rechargement du serveur prend en compte ces changements sans nouveau minuteur. La recette couvre les cas de refus, de reprise et de pagination dans `test/repository-private.test.mjs`, `test/repository-private-relay.test.mjs` et `test/repository-connection-cycle.test.mjs`.

**Paramètres du dépôt.** Depuis la version 1.0.22, `lib/repository-settings.js` lit une liste fermée de champs dans la réponse du projet après vérification de son identité. Le collecteur conserve dans `state.settings` l’empreinte par forge, hôte, projet et champ, le compteur de changements et la dernière observation valide. La validation du lot avance cet état en même temps que la file. Le compteur distingue deux passages à la même valeur. Les relevés, les livraisons signées GitHub et les événements de mise en visibilité publique sont rapprochés par champ et empreinte de destination dans la fenêtre bornée des transitions. Une date native dans la fenêtre du relevé permet de rapprocher une livraison tardive. Sans cette date, seule la dernière transition est candidate. Une lecture stable plus récente écarte les anciennes livraisons. Une séquence incomplète ou retardée sans date fiable peut rester ambiguë. Voir les [limites de couverture](flux-depot.fr.md#paramètres-du-dépôt), puis, dans le dépôt source, les tests de sondage `test/repository-settings.test.mjs` et du relais `test/repository-settings-hooks.test.mjs`. Le rechargement du serveur applique le nouveau collecteur sans ajouter de minuteur.

**Vérification du compte et remise groupée en 1.0.24.** Au chargement de l’état principal ou de sa sauvegarde, `lib/index.js` écarte les listes privées sans compte vérifié et isole les anciennes lignes dans `repositoryJournal.unboundAlerts` sur disque. Elles ne servent ni à la remise, ni à l’affichage, ni au premier relevé associé à un compte. Le collecteur refuse d’interroger ces listes sans identifiant de compte. Les lectures ordinaires d’une ancienne veille restent possibles si le contrôle du compte est temporairement indisponible.

Pour un résumé arrivé à échéance, le serveur distingue les sources privées des éléments à envoyer de celles utilisées uniquement pour afficher l’historique. Il demande au collecteur de vérifier les premières ensemble avant les créneaux réservés. Si le quota s’épuise pendant ces vérifications, `state.resumeRotation` donne la priorité au tour interrompu au prochain appel de contenu sans avancer son curseur. Le plafond commun reste de douze requêtes. Les droits de passages différents ne s’additionnent pas. Hors CI, les alertes affichées ont également leur créneau lorsque le budget le permet. Le rechargement du serveur applique cette logique aux minuteurs existants. Voir les tests du dépôt dans `test/repository-private-account.test.mjs` et `test/repository-connection-cycle.test.mjs`.

**Partage des lectures.** Quand le budget transmis au collecteur atteint au moins neuf requêtes et que le nombre de sources atteint ce budget, les pipelines, les pipelines enfants GitLab et les tâches ont chacun un tour prioritaire s’ils sont sélectionnés et prêts. Le curseur commun continue d’avancer entre les autres sources. Si une lecture prioritaire épuise le quota de la forge, une source du tour commun passe avant la reprise de la CI. Au plus un quart du budget finance des lectures de détail supplémentaires. Les longues files de détail hors des créneaux de CI se partagent également une lecture prioritaire, à tour de rôle. Les revues peuvent ainsi progresser même si le contrôle préalable du compte ramène le budget de douze à onze appels. Une limite de budget conserve la page suivante de chaque inventaire. Une erreur de page, une cible invérifiable ou un changement des droits détecté par `lib/index.js` ou le collecteur impose une reprise en tête sans effacer la dernière liste complète.

Les tests hors ligne du dépôt se trouvent dans `test/repository-protections-github.test.mjs`, `test/repository-protections-gitlab.test.mjs` et `test/repository-quota-progress.test.mjs`.

### Inventaire des membres

`lib/repository-members.js` distingue le compte concerné de la personne qui modifie ses accès et rapproche les annonces d’une même transition. Voir les [limites de la surveillance des accès](flux-depot.fr.md#membres-et-changements-de-droits). Recharger le serveur et le relais après la mise à jour des modules.

### Pages du wiki

`lib/repository-wiki.js` prépare les métadonnées des pages pour la famille `activity` et rapproche les révisions d’un même projet. Le titre et le lien servent à identifier la page dans la décision. Les résumés, les corps de page, les messages d’édition et les courriels des auteurs restent hors du journal. Les [sources et limites par forge](flux-depot.fr.md#pages-du-wiki) distinguent les changements explicites des variations de visibilité.

**GitHub.** Le journal du dépôt fournit `GollumEvent.payload.pages` et le relais reçoit `pages` dans le corps signé de `gollum`. Une livraison peut contenir plusieurs pages. Le collecteur vérifie le dépôt et le lien HTTPS de chaque page avant d’accepter le lot. Si une page est invalide, le lot entier doit être refusé avant enregistrement. L’identité d’un changement tient compte de la page, de l’action et de la révision du wiki. Ni la position dans le tableau ni le seul identifiant du commit ne suffisent.

Le relais conserve une position par événement. Une livraison de 26 pages produit deux lectures de `GET /events`, la première pour 25 événements et la seconde pour le dernier. Le consommateur reprend à la position `after` enregistrée. Une répétition de la livraison d’origine ne doit ajouter aucune position. Réutiliser son identifiant pour un corps différent provoque un conflit. Les tests de régression GitHub du fichier `test/repository-wiki-github.test.mjs` couvrent ces cas, l’inversion des deux sources et le maintien de la notification générique en l’absence du champ `pages`.

**GitLab.** La lecture de `GET /projects/:id/wikis?with_content=1` permet de comparer le contenu sans le conserver en clair. En l’absence d’en-têtes de pagination, le tableau reçu constitue la liste, même s’il contient 100 éléments ou davantage. Si l’instance indique une suite, le collecteur construit la requête sur l’hôte du projet. Un total variable ou un chevauchement de pages invalide le relevé.

Le chemin de la page (`slug`) distingue les pages homonymes dans des dossiers différents. Le lien se construit à partir de la cible vérifiée et de ce chemin. Le sondage ne déduit aucun auteur de la liste. Une notification `wiki_page` peut fournir son identifiant de connexion et signaler une suppression explicite. Le rapprochement accepte au plus une copie de l’autre source dans les quinze minutes. Pour les créations et modifications, il compare l’empreinte du titre, du format et du contenu. Deux textes identiques observés de part et d’autre d’une édition restent des transitions distinctes. Un changement de chemin peut apparaître comme l’apparition d’une nouvelle page et la perte de visibilité de l’ancienne.

Les tests de régression GitLab du fichier `test/repository-wiki-gitlab.test.mjs` distinguent notamment les éditions du seul contenu, le retour au texte précédent, les interruptions en cours de collecte et le rapprochement des deux sources.

## Compte et profil propriétaire

Après mise à jour, recharger le serveur DSH de chaque profil pour utiliser les contrôles de `lib/index.js`. Le serveur interroge le compte effectif sur `/user` avant la collecte authentifiée. La connexion GitLab anonyme ne fait pas cet appel. Le serveur compare le numéro de compte et l’hôte à l’identité de la veille, indépendamment du contrôle du numéro de projet. Le premier rattachement se fait sous verrou. Une réponse ancienne ne remplace jamais l’identité déjà associée. Le contrôle s’applique aussi à la reprise des envois et aux mutations après lecture du projet. Les points de contrôle ne rendent pas atomiques deux appels réseau distincts.

Le propriétaire peut publier une [vue limitée en lecture seule](migration-etat.fr.md#consulter-une-veille-depuis-lautre-profil). Après chaque enregistrement, `lib/watch-sharing.js` renouvelle les vues autorisées sous le même verrou. Leur écriture est indépendante de la réussite de la sauvegarde principale. Une révision obsolète est ignorée. La consultation via `watch_status` ou le volet de session n’ajoute ni minuterie ni destination de réveil.

Le [partage depuis le panneau](contrat-json.fr.md#partager-létat-dune-veille-entre-desktop-et-web) réutilise les routes `state` et `watch`. L’hôte DSH authentifie l’accès au panneau. Si DSH indique une session initiatrice, le serveur vérifie qu’elle correspond à la session demandée. Sinon, il vérifie que cette session est active ou enregistrée dans le profil local. La page globale et les sessions d’exécution internes ne reçoivent aucune vue partagée. Les états reçus restent séparés de `watchers` et participent au calcul de l’ETag. Une révocation est ainsi visible dès la prochaine lecture conditionnelle.

Pour modifier un droit, le serveur déduit les profils du contexte DSH. Il ne consulte pas le catalogue de sessions de l’autre profil. L’aperçu `share-preview` indique si la session lectrice recevra ou perdra l’accès. Lors de `share-apply`, le serveur revérifie sous verrou la session de la veille, sa date de création, le projet, le compte, le lecteur et l’opération confirmée. Un aperçu périmé ne peut pas rétablir un droit révoqué. La commande locale conserve sa propre procédure de confirmation.

### Diagnostics de stockage et de collecte

Après rechargement du serveur DSH, `lib/index.js` traite les erreurs de stockage avant de limiter la longueur des messages. Le panneau, les outils et le journal utilisent des indications françaises. Un code système connu permet de distinguer, par exemple, le manque d’espace sur le disque (`ENOSPC`) d’un refus d’écriture (`EACCES`) ou d’une connexion interrompue (`ECONNRESET`). Une erreur de collecte non identifiée ne doit pas transmettre le corps de la réponse du serveur.

Le journal des décisions conserve les 20 dernières entrées. Le sondage regroupe les répétitions consécutives, puis applique uniquement les nouvelles entrées à la liste relue sous verrou. Le lot reste en mémoire sur la veille courante jusqu’à la réussite de l’écriture. Une panne persistante suivie de la fermeture du processus peut donc faire perdre ces diagnostics non enregistrés. La position de collecte et les reçus restent gérés par leur propre transaction.

La lecture de l’état principal et de sa sauvegarde traite aussi les anciens diagnostics reconnaissables. Cette mesure ne réécrit pas les sauvegardes déjà conservées. Un ancien message libre dépourvu de code ou de marqueur reconnaissable peut subsister. Les titres des tickets et les chemins configurés par l’utilisateur ne sont pas des diagnostics. Les délais de sondage, les codes de reprise et les positions enregistrées restent inchangés.

Le serveur 1.0.79 filtre les motifs de réveil avant de les raccourcir. La lecture des états principal et de secours protège également les diagnostics conservés dans le journal et le dernier réveil. L’outil de trace applique la même règle à une lecture directe. La session occupée conserve ses éléments en attente. L’observation, les compteurs et les dates de réussite gardent leur signification.

Après rechargement du serveur, `watch_doctor` vérifie uniquement les connexions concernées. L’inventaire initial de GitHub demeure disponible pour une session sans veille. Le test d’écriture crée son propre fichier de façon exclusive et le retire même en cas d’erreur d’écriture. Ces contrôles ne changent ni les routes ni les intervalles de sondage.

### Vérifications du panneau avant activation

Le panneau envoie les actions `previewAccess` et `simulate` à `POST /session-superagent/watch`. Le serveur les traite avant toute opération sur une veille. Les [champs et exemples du panneau](contrat-json.fr.md#modification-depuis-le-panneau) figurent dans le groupe `_watchPanel` du manifeste. Les outils conservent leur propre contrat avec `schemaVersion`.

**Diagnostic de la cible.** Dans `lib/index.js`, `diagnosticForWatch` vérifie la session, l’adresse et la règle. Si DSH fournit une session initiatrice, son identifiant doit correspondre. Sinon, le serveur recherche une session active ou enregistrée. En édition, il contrôle aussi la veille ouverte et sa date de création. Il lit le fichier d’état sans lancer la restauration d’une sauvegarde. Un fichier de connexion absent permet le recours à `gh` ou à la lecture publique GitLab. Un fichier présent mais illisible ou invalide bloque le diagnostic et l’enregistrement avec vérification.

`previewRepositoryAccess` utilise la connexion du profil pour lire successivement le compte, le projet puis le compte. La consultation anonyme de GitLab lit seulement le projet. Le contrôle compare les identifiants, le chemin annoncé et l’instance. À la fin, le serveur vérifie de nouveau la session, la connexion et les identités enregistrées. Il renvoie uniquement les informations prévues par le contrat. La lecture des métadonnées laisse à confirmer la couverture des différents flux lors du premier relevé. Aucun essai d’écriture sur la forge n’est effectué.

**Enregistrement.** Pour une création ou une modification vérifiée, le panneau renvoie les identifiants attendus du compte et du projet avec `expectedTarget`. Cette empreinte lie le profil, la session, la forge, l’instance, le chemin et, en édition, la génération de la veille. Elle permet de détecter un changement de sélection et ne confère aucun droit. Le serveur répète le diagnostic, compare la règle ouverte si elle est fournie et contrôle sous verrou que la veille n’a pas changé avant d’écrire. Seule la sauvegarde réussie d’une veille active permet de lancer sa minuterie. Ces contrôles ne remplacent pas ceux des interrogations périodiques.

**Simulation.** Dans `lib/repository-rules.js`, `simulateRepositoryEvent` applique les filtres à l’événement fourni. Pour un pipeline, il exécute `repositoryBatch` avec un journal temporaire vide. Le paramètre `previousFailure` peut introduire un échec juste avant la réussite. Le moteur rapproche les deux événements selon la forge, l’instance, le numéro de projet, la branche native et le flux de CI. Il ne conclut à un retour au vert que si la règle a retenu cet échec sur la même cible. La réponse contient la décision sur le dernier événement. La simulation ne consulte ni la forge ni l’historique de la veille. Elle ne modifie aucun curseur, quota ou minuteur et ne livre aucun message.

**Contrôle à la remise.** Dans `lib/index.js`, `pollRepository` conserve une même connexion pour la lecture du compte et du projet. Sans jeton GitHub explicite, il compare aussi les métadonnées de la configuration de compte de `gh`. Une nouvelle configuration observée pendant la collecte empêche de valider les positions de ce lot. Seule une réponse du collecteur confirmant le projet permet de transmettre les anciennes alertes. Le journal est relu après leur remise avant de traiter les nouvelles, pour libérer de la place même si la file était pleine. La réservation contrôle de nouveau la connexion sous verrou après la reprise éventuelle de la session sur disque. Un besoin de reconnexion est enregistré en même temps que le journal et invalide le partage de la veille.

Après installation de la version 1.0.10, rechargez le serveur de chaque profil DSH pour activer ces actions, puis rouvrez le panneau. Le diagnostic et la simulation ne changent pas la fréquence des relevés.

### Diagnostics de connexion

Dans Réglages → Sources, la sonde de chaque instance GitLab vérifie le compte avec une lecture de `/user`. Le serveur conserve le diagnostic pendant cinq minutes au maximum. Il vérifie l’empreinte du jeton avant de réutiliser le résultat et écarte une réponse qui arrive après le remplacement du jeton. L’empreinte reste en mémoire et ne fait pas partie de la réponse. Le changement de connexion GitHub invalide aussi les autorisations OAuth et le résultat de la vérification de connexion.

Pour les échecs HTTP, GitLab annule le flux sans lire son contenu. Les erreurs de la commande GitHub sont classées localement. Un statut HTTP explicite et un conseil en français remplacent le texte distant dans le diagnostic. Les lectures réussies conservent le contenu des tickets et commentaires. Le changement prend effet au rechargement du serveur et du panneau. Il ne modifie ni la cadence des sondages ni les anciens journaux sur disque.

### Refus de lecture et remise différée

Dans la version 1.0.21, le collecteur associe chaque refus de lecture au flux et, pour les détails, à une empreinte de la référence du parent. Le serveur inscrit les nouveaux refus sous verrou avant de remettre les notifications ou de valider le reste du lot. Une file pleine ne peut ainsi effacer un refus ni avancer la position de lecture. En cas de conflit de révision sur la même veille, seules les restrictions supplémentaires peuvent être reportées sur le journal actuel. Le sondage périmé s’arrête. Un refus ne disparaît qu’à la validation du lot de reprise.

La sélection des entrées autorisées est commune au relais, aux réactions et aux projections de statut. Dans un lot mixte, les alertes autorisées précèdent les alertes suspendues dans la file réservée, de manière à préserver le contrôle des reçus après redémarrage. Le [suivi par type](#pages-du-relais-pendant-un-refus-de-lecture) permet de lire les pages suivantes du relais. Seules les installations sans identifiant de génération restent sur la page qui contient un élément interdit. Dans ce cas, le journal garde au plus les identifiants autorisés de cette page de 25 événements pour éviter leur réémission pendant cette attente.

Après rechargement du serveur et du client, les diagnostics du quota distinguent le délai minimal et le passage planifié. Dans `lib/index.js`, `nextAt` est une borne du minuteur automatique. `nextPollAt` estime la première échéance à partir de cette borne et de la cadence configurée. Dans la 1.0.33, les textes du serveur changent sans déplacer ces échéances. La fiche et l’infobulle utilisent la même estimation. Un minuteur local actualise chaque seconde le délai restant, y compris si le serveur renvoie 304. Il s’arrête au dernier délai actif ou à la fermeture de la vue, sans demande réseau supplémentaire. Les anciens messages de quota sont adaptés à l’affichage sans réécriture du journal. Un clic sur **Vérifier maintenant** conserve la lecture manuelle immédiate.

La vérification du compte partage le budget du sondage. Elle transmet le délai de reprise séparément de l’identité. Après un contrôle manuel, le minuteur de la même génération reprend l’état du sondage manuel. Il retient la plus tardive des échéances du quota et de l’intervalle minimal. Le nombre de requêtes par passage reste inchangé. Rechargez le serveur de chaque profil pour appliquer ces contrôles. Les [conditions de reprise](flux-depot.fr.md#reprendre-après-un-refus-de-lecture) précisent les limites.

## Cycle d’interrogation d’une veille d’issues

Ces onze étapes décrivent les décisions prises à chaque période `intervalSec`. Certains contrôles interviennent également avant la requête pour économiser un appel, notamment la plage horaire.

1. **Vérifier si une interrogation peut démarrer.** La veille doit être activée, le délai de reprise doit être écoulé et aucun cycle ne doit être en cours pour cette veille (`inFlight`).
2. **Interroger la forge.** Dans l’exemple GitHub, la requête est `gh api repos/<repo>/issues?sort=updated`. Le plugin garde les identifiants en interne.
3. **Trier les éléments.** Les motifs d’exclusion sont lisibles dans `filteredLog`, limité à cinq entrées. Une étiquette d’acquittement (`ack`) sur un élément sans état local permet d’établir une première référence après un changement de machine. Si l’état existe déjà, l’élément passe à la décision suivante. Un commentaire ultérieur, une réouverture ou une modification de contenu peut changer son empreinte et réveiller la session. `filterReason(item, filters)` vérifie notamment la fermeture, les brouillons, les robots et les listes de sélection. Avec `filters.onlyNewComments`, la veille recherche les derniers commentaires de discussion et de revue de PR. Chaque élément utilise l’heure de son propre dernier commentaire comme curseur. L’absence de nouveauté écarte l’élément. Un échec de lecture est enregistré séparément, sans réveil ni déplacement du curseur, pour permettre une nouvelle tentative. Pour les lignes dont la position diffère de la dernière connue, la veille peut aussi vérifier par lots l’auteur du dernier commentaire. Si c’est la session elle-même, elle marque `__v2SelfEcho` et ajuste le curseur en mémoire pour ce cycle.
4. **Comparer l’observation avec l’état persistant.** `mergeWatermarkStates` fusionne d’abord `obs` et `round` depuis le disque, en conservant la mise à jour la plus récente de chaque ligne. Les lignes héritées sont ensuite alignées et `decideWatermark` compare le curseur de chaque élément à sa propre observation. Le résultat est `fresh`, `retry`, `unchanged`, `handled` ou `capped`. L’observation ordinaire laisse intacte la référence des éléments non livrés. Cette fusion est nécessaire parce que `watch_ack` relit puis écrit l’état sur disque, tandis que le minuteur conserve une autre instance d’`entry`. Le 6 décembre 2026 à 1 h 07 puis à 1 h 26, l’hôte amont a réveillé deux fois la session pour les mêmes éléments. Une ancienne observation masquait l’acquittement. En épuisant les `retries`, ce défaut pouvait ensuite rendre l’élément silencieux. Le suivi des PR fusionnait déjà l’état dans `pollPrOnce` via `afterFlush`. Le chemin des issues a reçu cette correction en 2.0.117. Si l’unique changement depuis la dernière livraison ou prise en charge est notre propre commentaire, `record.selfEcho` le classe `unchanged` indépendamment de l’étiquette. Les éléments encore non livrés suivent leur traitement habituel.
5. **Terminer si la liste des candidats est vide.** Effacer le `lastDeferred` périmé. Aucun appel au modèle n’est nécessaire.
6. **En mode observation seule, consigner le résultat.** Écrire dans `history`, avec `reason=observe`, les éléments qui auraient déclenché un réveil.
7. **Respecter les heures actives.** Garder les éléments en attente hors plage et conserver les curseurs. [Vérification avant l’appel réseau](kb/active-hours-before-fetch.md)
8. **Respecter le plafond horaire.** Si le quota est atteint, renseigner `lastDeferred`. Au cycle suivant, un élément encore non livré reste candidat.
9. **Vérifier la session.** Une session absente produit une erreur. Une session occupée peut différer le réveil. Aucun espace isolé n’est créé pendant cette attente.
10. **Préparer l’exécution isolée si elle est demandée.** Créer le worktree et insérer son chemin dans le message.
11. **Remettre le message à l’agent.** `Agent.followup()` reçoit la liste des éléments, le chemin du worktree éventuel, l’objectif de la veille et les critères de fin. Après un accusé positif, le module de livraison valide uniquement les éléments effectivement énumérés dans le corps du message (`listed`). Les autres (`rest`) restent candidats. Les champs de compatibilité v1 gardent leur ancienne représentation. La v2 décide de la nouveauté à partir de chaque élément, sans curseur global. En cas d’échec ou d’occupation, la valeur `delivered` reste inchangée et le plugin applique `bumpFailure` ou remet le travail en file.

### Pagination et interruption de la veille de tickets

Chaque cycle lit au plus trois pages GitHub de 100 éléments ou dix pages GitLab de 20 éléments. Si la forge indique une suite, une tranche entièrement traitée enregistre sa prochaine page dans `issueScan`, avec la source et la date de départ du parcours. Seules les références de versions observées ou livrées progressent. L’état ne contient aucune copie des pages brutes. Une page en panne, un quota, une session indisponible ou des commentaires illisibles entraînent une nouvelle lecture de la tranche concernée. Les lectures simultanées des notes GitLab sont limitées à quatre.

Après le rechargement du serveur, `lib/index.js` conserve une borne de contrôle supplémentaire pour les tickets GitLab. Une liste sur plusieurs pages peut avoir changé en cours de lecture. `issueRecheck` associe la borne précédente à la source et au dernier parcours terminé. Le passage suivant repart de cette borne, avec le même recouvrement, y compris si la dernière page était vide. Les positions de reprise sont conservées lors de la fusion dans `lib/watch.js`. Les tickets déjà traités gardent leurs propres repères.

En dehors de cette relecture, GitLab reprend depuis `lastConsumedAt` moins trente minutes. Cette date ne progresse qu’après la dernière tranche et reprend l’heure de début du parcours. Sans référence ou en mode commentaires seuls, la lecture est intégrale. Sur GitHub, une réponse de plusieurs pages invalide l’ETag de première page. Ces parcours par numéro de page décrivent l’état visible sur la forge. Ils ne constituent pas une photographie atomique et ne garantissent pas la détection des modifications annulées ou des suppressions intervenues entre deux lectures.

## Suivi des réponses à une PR avec watch_pr_start

1. **Rechercher les contributions ouvertes de l’utilisateur** dans le dépôt de destination. L’implémentation historique utilise GitHub GraphQL Search ou l’API REST de Gitee. Le fork gère aussi les merge requests avec l’API REST GitLab.
2. **Identifier les contributions issues d’un fork.** Sur GitHub, on compare les dépôts `headRepository` et `baseRepository`. Sur GitLab, l’adaptateur utilise les identifiants de projet source et cible lorsqu’ils sont présents.
3. **Suivre trois voies distinctes.** Le curseur `p1:<id commentaire>:<id revue>:<sha de tête>` conserve la dernière position de chacune. Pour un commentaire tiers, son `databaseId` est comparé au dernier commentaire. Pour une revue, son `databaseId` est comparé au dernier identifiant de revue. Les deux espaces d’identifiants sont distincts. Pour un commit, le SHA de tête doit changer et l’auteur du nouveau commit doit être différent de l’utilisateur. Le canal des commits dépend des données de la forge. Dans le fork, il est actif sur GitHub. Les listes GitLab et Gitee ne fournissent pas l’auteur nécessaire pour ce contrôle.
4. **Décider si la session doit être réveillée.** Une mise à jour sur l’une de ces voies passe à `decideWatermark` avec `cooldownMs=0`. La limite horaire et la déduplication en file encadrent les réveils.
5. **Valider uniquement la partie effectivement livrée.** Pour les commentaires, le curseur avance jusqu’au dernier commentaire développé dans le message. Les suivants pourront déclencher un autre réveil. Une revue ou un changement de commit présenté intégralement peut être validé à sa position courante.

Les listes de contributions GitHub et GitLab avancent par tranches de trois pages de cent. La position `prScan` est associée à la forge, au dépôt et au compte. Sur GitHub, si la recherche indique au moins mille résultats, une requête supplémentaire permet de passer à la liste du dépôt et de retenir les contributions du compte courant. Les lectures des discussions, des projets sources et des approbations sont distinctes de ce budget. Une liste tronquée ou instable ne confirme pas une fermeture. Seule une liste complète en une page permet de retirer les anciens repères des contributions absentes. Sur un grand projet, des repères de contributions fermées peuvent donc rester enregistrés.

Si le dernier commentaire traité ne figure plus dans la fenêtre récente, la veille reprend la discussion par ordre croissant, au plus dix pages de cent à la fois par contribution. Un repère de reprise sans texte indique la dernière page déjà lue sans réponse à livrer. Le serveur vérifie la fin de cette page avant de continuer. Ce repère ne remplace pas le reçu de livraison. Un quota lors de la reprise suspend les lectures suivantes. Il faut recharger le serveur de chaque profil pour appliquer ces contrôles.

Dans `p1:0:<review>:<sha>`, le caractère `-` à la place du SHA signifie que la forge ne l’a pas fourni. À la migration, `observe(force)` aligne une fois les anciens curseurs numériques de commentaires et les lignes v1. Le curseur des commentaires reprend la valeur précédente pour préserver une réponse arrivée pendant la mise à jour. Celui des revues part vide, quitte à représenter une fois une revue récente. Le canal des commits est initialisé avec le SHA courant lorsqu’il est disponible.

## Choix de followup pour livrer le message

`Inbox.append` place un message en file. Lors des essais décrits, une session inactive ne le consommait pas spontanément et le client le présentait comme un brouillon en attente. `Agent.followup()` démarre l’exécution de la session et inscrit le message comme un nouveau tour utilisateur.

## Attendre que la session soit disponible

Lorsqu’un tour est en cours, une entrée peut apparaître dans la zone de saisie en attente du client. L’équipe a retenu le risque qu’une synchronisation ultérieure remette cette saisie dans les brouillons et entraîne un nouvel envoi. Attendre une session `idle` peut reporter la remise au cycle suivant.

### Reprise du journal après limitation des lectures

À partir de la 1.0.76, `lib/index.js` indique au collecteur si la veille dispose d’un relais pour le projet vérifié. Le collecteur ne reçoit ni les coordonnées ni les identifiants du relais. Le serveur vérifie séparément le résultat de la lecture avant de valider la couverture et le lot.

Si le relais reporte la lecture du journal, la veille enregistre le code HTTP, l’échéance et une empreinte de la destination avec ses autres repères. L’empreinte porte sur l’adresse du journal et le projet, sans le jeton. Un autre projet ou une autre adresse ne reprend pas ce délai. Un changement de position dans le même journal le conserve. Les sondes anticipées sont suspendues. Les requêtes directes à la forge restent possibles. Après rechargement du plugin, la veille retrouve l’échéance enregistrée sans ajouter de minuterie.

### Rapprochement des activités et des livraisons

En 1.0.75, `lib/repository-social.js` normalise les copies et les étoiles GitHub pour la lecture et le relais. Les règles utilisent la même identité de projet et la même action pour les deux sources. Le journal de rapprochement conserve au plus 2 000 entrées. Pour les déploiements GitLab, le tri des transitions datées reste limité aux positions du déploiement concerné dans le lot.

Les versions GitLab conservent une empreinte du tag complet quand le texte affiché est abrégé. Si la clé de lecture était elle-même tronquée, la veille transfère l’ancien repère uniquement quand la révision correspond exactement. La date de création permet de distinguer deux générations du même tag.

La version déclarée dans `lib/index.js` accompagne le nouveau module livré dans le paquet. Mettre à jour le relais et recharger le plugin pour utiliser la même normalisation. La période de collecte et le nombre de minuteurs restent inchangés.

### Décisions de remise et historique

Une remise différée conserve les éléments dans la file et produit un événement `wake-deferred`. Une erreur de remise produit `wake-failed`. Lorsqu’une nouvelle tentative réussit, le dernier réveil du dépôt est la date de remise réussie la plus récente, même si une autre session a rencontré une erreur. La synthèse compare les instants en tenant compte des décalages horaires et ignore les marqueurs d’échec.

L’outil, la route de trace et la commande de diagnostic traduisent les motifs en français. L’historique structuré conserve ses codes pour les intégrations. Le rechargement du serveur applique cette présentation et la distinction des événements aux prochaines remises. Il ne modifie ni les intervalles ni la fréquence des réveils.

### Priorité des modes de livraison et observation d’une session occupée

Les essais amont du 2 décembre 2026 ont distingué le fonctionnement vérifié de l’hypothèse concernant les brouillons.

- **Priorité.** `wake()` privilégie `followup`, puis `steer`, puis `inbox.append`. Lorsque les deux premiers étaient disponibles, le reçu indiquait `via: "followup"`.
- **Session occupée.** `wake()` consulte `decideWake` avant la remise. Le résultat observé contenait `ok: false`, `busy: true` et un `reason` indiquant que la session en cours serait réessayée après sa libération. La liste des appels effectués était vide. Même si la branche `steer` existe, elle n’était pas atteinte dans ce scénario.
- **Risque de double envoi.** L’équipe n’a pas pu vérifier le comportement du client dans l’archive `app.asar` de 198 Mo. Il s’agit d’une hypothèse conservée pour justifier l’attente.
- **Échantillon local.** Sur quatorze veilles examinées, la fiche détaille neuf valeurs `unchanged` et trois `etag-stale` de `deferReason` et ne rapporte aucune valeur `busy`. Elle ne précise pas les deux autres valeurs. Le délai observé sur cette machine s’expliquait principalement par la période d’interrogation et l’absence de changement.

## Horaires de collecte et de remise

Le sondage de dépôt dans `lib/index.js` conserve sa date de départ pour le contrôle des sources et la reprise du relais. Cette borne inclut la durée du dernier sondage si la lecture suivante révèle une lacune. La fin de la collecte date les nouveaux éléments du lot et lance le délai de regroupement. La remise recalcule le créneau après les lectures réseau et après la recherche de la session et de ses sous-agents. La réservation utilise alors le créneau courant. Une remise confirmée utilise la date de réservation du réveil pour le reçu et pour le compteur horaire. Une reprise après interruption retrouve ainsi la même heure.

Les intervalles et les routes ne changent pas. Le rechargement du serveur DSH active ces contrôles pour les veilles existantes. Les anciennes dates déjà enregistrées sont conservées.

## Vérification de présence entre deux relevés

Depuis la 1.0.31, `lib/index.js` utilise le minuteur de cinq secondes du serveur pour les suivis de dépôt dont le dernier relevé a validé un relais compatible. Le premier relevé et les relevés périodiques gardent leur calendrier. Le serveur doit être rechargé pour activer le changement. Aucune route supplémentaire n’est montée dans DSH. Le redémarrage du relais autonome avec la nouvelle version active la vérification facultative.

Dans `lib/repository-probes.js`, les suivis éligibles d’une même cible, avec la même connexion et la même position, partagent une sonde. À chaque passage, le serveur traite au plus douze groupes. Il limite les collectes anticipées à huit simultanées par hôte. Les suivis différés ont la priorité au passage suivant. Les sondes s’espacent normalement de quinze secondes. Le minuteur évite les quatre secondes voisines d’un relevé et tient compte du délai de reprise. Une pause, un retrait ou un rechargement invalide la sonde. Le départ du dernier lecteur annule la requête.

Une réponse positive n’acquitte rien. Le serveur vérifie de nouveau le plan, la connexion, la règle, le compte, les droits, la position et les paramètres de livraison, puis emprunte le même chemin que le minuteur ordinaire. Chaque lecture ainsi anticipée peut solliciter les API des forges, avec le même budget par collecte. Une échéance ordinaire qui survient durant cette lecture est rattrapée à sa fin, sauf si un délai de reprise s’applique. Un lot bloqué par les droits ou une page suivante sans progression du curseur désarme l’accélération. La réservation de session et la remise au panneau contrôlent les paramètres de livraison sous verrou.

### Première lecture des réponses et des tâches de CI

Pour les tickets et demandes de fusion, `noteStart` conserve la tête datée de la première liste GitHub triée ou le début du relevé de détail GitLab. Une reprise en première page peut déplacer `scanHead` sans effacer cette référence. Sur GitLab elle suit le parent dans la file et le dernier contrôle de ses notes. La vérification des absences reste indépendante de cette date.

Depuis la 1.0.73, le premier relevé de tickets ou de contributions conserve la date de tête initiale dans `initialHead` pendant la pagination. Une reprise après refus peut ainsi avancer `scanHead` sans assimiler les nouveautés des pages suivantes à l’historique. Une permutation à date égale antérieure au démarrage reste silencieuse. Pour les commentaires de commit GitHub, classés par création croissante, `noteStart` conserve le début du relevé. La date de création permet de distinguer un ajout d’une modification lors de la reprise. Un ancien relevé terminé ne repart pas de zéro.

Quand une source de CI annonce ses totaux, `ciTotals` les conserve pendant la lecture des pages suivantes. Une contradiction interrompt la page avant de valider les lignes, puis la lecture reprend en première page. L’indicateur `ciInterrupted` permet au préréglage des incidents de maintenir le retour au vert en attente pendant cette reprise. Les lecteurs sans décompte continuent d’utiliser les indications de pagination habituelles.

Pour une tâche, le collecteur calcule la révision avant de corriger la date avec `started_at`, `completed_at` ou `finished_at`. Une empreinte connue reste donc valable et sa position chronologique peut avancer sans alerte. Si la fenêtre était déjà réduite lors du changement de version, `legacyJobFloor` conserve le seuil précédent et `jobClockFrom` la première lecture avec la nouvelle horloge. Une fin postérieure peut réintégrer la fenêtre même si la création en est sortie.

Sur GitLab, `rounds.pipeline` et `rounds.child` indiquent le dernier tour terminé pour chaque liste de pipelines. Le collecteur utilise l’ancien champ `round` jusqu’à ce que la liste concernée se termine. Lorsque les tâches en attente ont été lues, `drainedParents` conserve le résultat des deux listes entre les tours. La réception des deux résultats autorise la reprise des détails stables pour chaque liste dont la lecture a abouti. Une panne ne valide aucune page du flux concerné. Les tâches actives ou modifiées restent prioritaires. Le diagnostic de couverture continue de signaler les erreurs et les pages inachevées du passage en cours.

## Pages du relais pendant un refus de lecture

Depuis la 1.0.48, `pollRepository` dans `lib/index.js` laisse avancer la lecture des autres sources quand un type est suspendu. Le contrôle de la cible et des permissions précède chaque lecture. Pour un journal identifié par `hookGeneration`, `hookAfter` reste la dernière position commune sûre. En cas de retard, `hookBacklog.through` indique la position atteinte et `waiting` retient uniquement la famille, le type normalisé et la position précédant la première ligne différée de chaque source. Le calcul utilise les positions d’origine, y compris après un décalage initial ou une ligne masquée. Les curseurs, les décisions et les reçus restent dans la même transaction.

La prochaine lecture part de la plus ancienne position redevenue accessible. En l’absence de reprise possible, elle part de la position atteinte. Une réponse qui annonce la fin avant cette position ne confirme rien. Une reprise à zéro filtre les dates localement pour détecter une purge même si des livraisons sont arrivées dans le désordre. Un type inconnu invalide la page du relais et laisse les lectures directes se poursuivre. Une expiration attestée et suivie d’une page valide borne la reprise et laisse une trace de la période manquante. Sans identifiant de génération, le serveur conserve le mécanisme de page commune et ses reçus. Les sondes anticipées sont désactivées tant qu’une reprise est en cours. Aucun minuteur ni point d’entrée supplémentaire. Recharger le serveur de chaque profil après la mise à jour. Le format HTTP du relais est inchangé.

## Identification des incidents GitLab

Depuis la 1.0.84, la normalisation commune au relais et à l’API conserve la source GitLab dans `pipelineSource` et une empreinte du nom complet dans `pipelineNameKey`. Ces champs internes s’ajoutent après le calcul de la révision pour conserver les reçus de la version précédente. La clé de l’incident distingue l’instance, le projet, la référence native et le couple source et nom. Le pipeline sans nom conserve sa clé historique. Un ancien incident nommé peut être rattaché à la nouvelle clé si le numéro natif du pipeline relu correspond à celui du dernier échec. La réception par deux canaux ne crée pas de deuxième notification.

## Reprise après une lacune de collecte

Depuis la 1.0.85, `pollWindow.pendingDelay` garde la date du premier relevé précédant un retard quand le relais configuré aux deux passages n’a pas fini sa lecture. Les sondages suivants et un redémarrage conservent cette borne. Une lecture complète la libère. Un retrait avant rattrapage inscrit une seule période `delay` dans le journal, même après plusieurs passages retardés. Aucun contenu du relais n’est conservé dans cette borne.

En 1.0.84, `pollRepository` transmet la cadence au journal. Chaque relevé validé conserve ses deux bornes et la présence du relais dans `pollWindow`. Un intervalle sans relevé supérieur à la cadence augmentée de quinze secondes laisse une période `delay` si le relais manque à l’un des deux passages. Les erreurs et les expirations du relais conservent leurs diagnostics propres. Le serveur compare les deux cadences et tient compte du minimum imposé entre deux passages. Cette décision n’ajoute ni minuterie ni requête. Le panneau et les outils réutilisent les périodes existantes. Rechargez le serveur, le panneau et le relais après la mise à jour.

En 1.0.81, les flux de tickets et de contributions gardent jusqu’à 2 000 révisions détaillées et 8 000 positions complémentaires par flux. Les positions associent une empreinte de la ressource à sa date et son identifiant. La borne historique des versions antérieures reste acquise. Une page de fond peut apporter des positions inédites sous cette borne avancée au cours de la passe. Lorsque les deux fenêtres sont saturées, le collecteur vérifie que la position est strictement comprise entre le stock antérieur et la plus petite position observée depuis le début de la passe. Une relecture de tête ne décale pas cette limite. Une reprise après refus ne prend pas les premières pages de la rafale pour une nouvelle référence. La réduction de l’historique reste signalée.

Après une suspension de la vérification du projet déjà connu, `pollRepository` dans `lib/index.js` indique l’absence de relais à la préparation du lot. Si la lecture a repris, le journal ajoute une période à vérifier à partir des dates de lecture connues. Le premier refus avant toute référence ne crée pas de période artificielle. Les relais suivent leurs propres positions et contrôles de rétention. Les dates, le diagnostic et les notifications sont enregistrés avec le lot. Aucun nouvel outil, aucune nouvelle route et aucun changement de minuterie. Rechargez le serveur DSH pour appliquer cette évolution.

En 1.0.83, la route `state` de `lib/index.js` énumère une seule fois les autres sessions du même projet. Le rapprochement compare la forge, l’instance, le chemin et, lorsque les deux veilles le connaissent, l’identifiant du projet. Une vue limitée à la session courante garde une liste vide. Le panneau ne joint l’auteur d’une décision à une notification de commentaire que pour le même suivi, le même événement et la même date. Les droits et la visibilité continuent à être contrôlés sur le serveur. L’assemblage du plugin, les intervalles et les routes restent inchangés. Rechargez le serveur et le panneau de chaque profil.

En 1.0.82, `pollRepository` conserve aussi le début d’une interruption par source et la présence du relais pendant la coupure. La lecture complète du relais couvre une interruption seulement s’il était configuré depuis son début. Une page en attente ou un quota explicite ne marque pas une source comme interrompue. Le relais conserve la dernière position annoncée après une réponse 410, y compris si la seconde lecture échoue. La fenêtre des pipelines attend les événements manquants avant de classer une réussite isolée. L’assemblage de ces contrôles réutilise les routes, les outils et la minuterie existants. Rechargez les serveurs Desktop et Web.

Le sondage du dépôt dans `lib/index.js` réutilise la connexion vérifiée et la minuterie existante. Une réponse 410 avec des bornes cohérentes autorise une seule relecture dans ce cycle. Les restrictions de visibilité restent applicables à cette page. La position et le relevé des périodes à vérifier suivent la transaction du lot. Les dates observées par source et la génération du relais restent internes. Les décisions et les reçus conservent leurs protections contre les doublons.

Le panneau et `watch_status` distinguent la couverture courante des périodes antérieures. Le curseur des pages de statut tient compte de ces périodes. Aucun nouveau point d’entrée ni minuteur ne s’ajoute à l’assemblage. Déployer la nouvelle version du relais et recharger le serveur DSH de chaque profil pour appliquer le changement.

## Relais des tickets GitLab

Le récepteur valide la cible puis la visibilité avant le verrou du journal. La normalisation d’un ticket visible conserve la preuve `projectVisible`. Elle ne change ni l’identifiant ni le rapprochement avec l’API. Les lignes historiques ambiguës restent comptabilisées dans la pagination du relais, puis le client les écarte après validation de la page entière. Dans `lib/index.js`, le cycle concerné signale la lacune sur les tickets sans interrompre les autres familles. Aucun changement de route ni de cadence. Rechargez le serveur de chaque profil et mettez à jour le processus autonome du relais.

## Lecture du panneau pendant un sondage

Dans `lib/index.js`, la route `state` commence par les sondes des forges et la vérification du partage. Elle relit ensuite l’état, applique le périmètre de la session et calcule la réponse sans nouvelle attente réseau. Un refus ou une suppression survenus pendant une sonde prennent ainsi effet sur la réponse en cours. Les refus des listes de tickets et de contributions survivent à un conflit de révision sans avancer le curseur du lot abandonné.

Le journal conserve les résultats par source du dernier sondage. Un changement de sélection invalide leur affichage. Les refus restent applicables aux lignes enregistrées. Aucun minuteur supplémentaire ni nouvelle route ne sont nécessaires. Rechargez le serveur de chaque profil DSH pour activer le traitement et actualisez le panneau pour afficher le détail.

## Notifications de dépôt dans le panneau

En 1.0.34, le serveur, le relais et le client doivent être rechargés pour utiliser les nouveaux filtres. La version d’assemblage change dans `lib/index.js`. Les minuteurs et les routes restent identiques. Pour ne pas réannoncer une ancienne révision, le collecteur calcule son empreinte avant de préciser les mentions et l’identité à utiliser pour la décision. Les exclusions liées au compte restent en attente si le sondage identifie uniquement le créateur d’une ressource modifiée. Une preuve reçue par l’autre canal peut compléter la décision sur la même révision, avec la même règle. Elle ne révoque jamais une exclusion déjà établie.

Après installation de la 1.0.11, rechargez le serveur de chaque profil et rouvrez le panneau. Aucune minuterie supplémentaire ne démarre. Les anciennes règles conservent leur destination. Pour la réaction `inbox`, `deliverRepositoryBatch` déplace les changements prêts de `pending` vers `repositoryJournal.inbox` sous le verrou du journal. Cette branche précède la recherche de session et le calcul des plafonds. Elle ne sollicite ni le modèle, ni le canal de messages de DSH, ni la forge pour écrire.

Une notification a son propre identifiant lié à la génération, à la révision du journal et à l’événement. La lecture cible une liste précise de notifications dans une seule veille. Le serveur compare la session et la génération puis relit la liste sous verrou. La révision change après lecture afin qu’un ancien sondage ne rétablisse pas des éléments déjà lus. En cas de conflit, actualisez la vue. La lecture ne vaut pas `watch_ack`. La limite de la boîte est distincte de celle des décisions récentes.

## Fichier d’état

**Récupération du fichier d’état.** Depuis la 1.0.71, une première lecture absente avec sauvegarde disponible ou une lecture invalide provoque une nouvelle lecture sous le verrou d’écriture. Si un autre processus a déjà publié un état valide, le serveur le conserve. Si ce processus détient encore le verrou, le lecteur peut utiliser la sauvegarde en mémoire sans renommer ni réécrire de fichier. Quand une restauration reste nécessaire, le propriétaire du verrou prépare une copie temporaire avant de la déplacer vers le chemin principal. Les écritures déjà sous verrou réutilisent cette protection. Ce changement de serveur nécessite un rechargement et ne modifie ni le format de stockage ni la fréquence de sondage.

**Lecture de la boîte sans destinataire.** Depuis la 1.0.72, la réponse globale de `/state` utilise les entrées du même état que les veilles. En lecture, `hub_inbox` consulte le fichier principal ou la sauvegarde en mémoire sans déclencher de réparation. Les deux lectures se limitent aux 50 dernières entrées. Le panneau affiche les cinq dernières, sans exposer la boîte globale aux vues de session. Après une écriture, seul le fichier principal sert à confirmer le reçu.

Le chemin par défaut présenté dans la fiche est `~/.dsh/state/session-superagent/watchers.json`. Cet exemple illustre les champs. Les dates conservées dans les anciens champs `cursor` et `seen` restent au format ISO.

```json
{
  "watchers": {
    "<repo>#<sessionId>": {
      "repo": "o/r", "sessionId": "session-…", "intervalSec": 60,
      "enabled": true, "observe": false, "isolated": false, "workdir": "E:/repo",
      "filters": {
        "labels": ["ai-fix"], "ignoreLabels": [], "skipClosed": true, "skipBots": true,
        "skipDrafts": true, "onlyAssigned": false, "onlyNewComments": false, "assignee": null
      },
      "batchLimit": 5, "maxWakesPerHour": 6, "activeHours": null, "goal": "",
      "watermarkVersion": 2, "round": 137,
      "obs": {
        "issue:2": {
          "cursor": "h:…", "delivered": { "cursor": "h:…", "round": 136, "at": "…" },
          "handled": null, "retries": 1, "round": 136
        }
      },
      "cursor": "2026-11-01T09:41:15Z",
      "seen": { "2": "2026-11-01T09:41:15Z" },
      "lastReported": { "2": "2026-11-01T09:41:15Z" },
      "lastPoll": "…", "lastWake": "…", "lastError": null,
      "filteredLog": [ { "number": 7, "title": "…", "reason": "robot" } ],
      "history": [ { "at": "…", "numbers": [12], "ok": true, "reason": null } ]
    }
  }
}
```

**Persistance.** Pour `obs` et `round`, le module d’état v2 fusionne les lignes en fonction du numéro de cycle. Une ancienne interrogation ne peut donc pas annuler un acquittement plus récent. `mergePollResult()` ne réécrit que les champs de résultats autorisés, dont `lastPoll`, `seen`, `cursor`, `filteredLog` et `history`. Les champs de configuration, tels que `enabled`, `filters` et `intervalSec`, proviennent du disque. Ainsi, l’achèvement d’un cycle ne peut pas réactiver une veille qui vient d’être suspendue. La v2 conserve `seen`, `cursor` et `pending` comme miroirs de compatibilité pour les migrations et les anciennes vues. La décision de nouveauté s’appuie sur `obs`.

## Exécution modulaire

### Contraintes générales

- Chaque module contient son implémentation et ses tests. L’intégration du point d’entrée, des routes, du panneau et des dépendances relève du responsable de l’ensemble.
- Les modules de calcul reçoivent leurs interfaces d’entrée-sortie en paramètres. Ils peuvent ainsi être utilisés sans réseau, sans accès direct à `process.env` et sans écriture sur l’hôte.
- Une transition renvoie un nouvel objet. Les projections sont destinées à la lecture et sont figées.
- Distinguer un travail en cours, une information inconnue et une collection dont on sait qu’elle est vide. Un nombre inconnu vaut `null`.
- Le ticket décrit le cycle d’exécution. Le champ `obs` du suivi v2 continue de décrire la livraison et le traitement de l’élément externe.

### Objets partagés

#### Ticket

```jsonc
{
  "id": "ticket:github:o/r#1",
  "threadKey": "github:o/r#1",
  "status": "open | assigned | waiting | ended",
  "ownerSessionId": null,
  "workdir": null,
  "assignmentId": null,
  "resumeCount": 0,
  "createdAt": "ISO",
  "updatedAt": "ISO",
  "endedAt": null,
  "endReason": null,
  "title": null,
  "history": [{ "at": "ISO", "type": "created|assigned|waiting|ended|resumed", "detail": "" }]
}
```

Le titre de la forge (`title`) voyage avec le ticket : il est masqué à l'entrée (secrets
reconnus), conservé par les transitions et rafraîchi au poll quand la forge le change —
sans événement d'histoire. Les tickets antérieurs à ce champ ont `title: null` : le
panneau leur garde un repère lisible (dépôt#numéro, puis repère ordinal) et l'identifiant
interne reste disponible pour le diagnostic.

La reprise demande un événement humain explicite. L’attribution d’un commentaire à un fil et la reprise de son exécution résultent de deux décisions distinctes.

#### Réponses simultanées et changements de titre

Après rechargement du serveur, les veilles classiques GitHub et GitLab comparent la position traitée à la dernière remise, en privilégiant la plus récente. Le sondage de `lib/index.js` compare le compteur et les autres champs du ticket. Le mode « nouveaux commentaires uniquement » conserve ses positions par canal. Le serveur ne crée pas de minuteur supplémentaire.

Une note personnelle isolée ne demande aucune intervention. Si plusieurs notes se suivent, le sondage peut relire la fin de la conversation sur deux pages au maximum. Il vérifie l’ordre, la taille et la dernière réponse avant d’identifier une intervention tierce. Une page incomplète retarde la décision sans avancer la position. La vérification des ajouts couvre jusqu’à 100 notes récentes. Au-delà ou quand l’origine ne peut pas être reconstituée, un changement indépendant peut être signalé sans attribution. Un compteur seul ne prouve pas une intervention humaine. L’auteur du ticket ne désigne pas nécessairement celui du dernier changement.

Dans le mode dédié, la session du projet reçoit les changements sans auteur confirmé sur un ticket terminé. Elle est contrôlée avant l’envoi. Un titre modifié ne relance pas à lui seul un agent. Le reçu de cette information empêche un rappel après le délai normal. L’acquittement d’un nouveau travail reste distinct. Il faut relire la liste des commentaires et retrouver une réponse humaine pour corriger une ancienne décision sans remise pour le même ticket, le même abonnement et la même affectation. Un changement de session ou un arrêt manuel bloque la reprise.

#### ThreadSubscription

```jsonc
{ "threadKey": "github:o/r#1", "ticketId": "ticket:github:o/r#1", "sessionId": "session-a", "active": true, "createdAt": "ISO" }
```

`routeThreadEvent` désigne la cible et renvoie `deliver`, `resume`, `eval` ou `ignore`. La couche d’intégration applique la décision. L’abonnement conserve `ticketStatus` et `endReason`, synchronisés par `syncTicketState`. Un commentaire humain peut rouvrir le travail sur un ticket terminé. Un arrêt explicite `human-stop` est respecté.

#### Assignment

```jsonc
{ "id": "assign:<ticket>:1", "ticketId": "ticket:github:o/r#1", "sessionId": "worker-session", "workdir": "absolute path", "status": "assigned|waiting|ended", "attempts": 1 }
```

L’hôte fournit les opérations de l’exécuteur, `start`, `prompt`, `status` et `stop`. C’est lui qui gère les agents d’exécution.

#### OutboxMessage

```jsonc
{ "id": "deterministic-id", "ticketId": "ticket:github:o/r#1", "channel": {}, "body": "", "status": "pending|sending|sent|failed|gone", "attempts": 0, "nextAt": "ISO", "createdAt": "ISO", "updatedAt": "ISO" }
```

Le port `commit(nextState, expectedState)` utilise en production la transaction à un seul rédacteur. Un identifiant de message stable prévient les doubles envois. L’opération de prise en charge inscrit l’identifiant de l’hôte et l’échéance `leaseUntil`. Un autre processus peut reprendre le travail après expiration du bail. Les commentaires GitHub, GitLab et Gitee portent un marqueur invisible. Le message envoyé à une session d’exécution réutilise le même `messageId`.

Deux sessions peuvent suivre le même ticket. Pour une relance depuis le volet, `lib/index.js` vérifie chaque message sur l’état courant. La récupération des baux expirés, l’ordre de traitement et le calcul de la prochaine échéance ne concernent que les messages autorisés. Le rapport d’une autre relance ne peut être réutilisé que si les critères de sélection sont identiques. Une relance globale explicite de la boîte garde accès aux deux files. La reprise du traitement des sessions dédiées concerne uniquement leurs messages.

Un acquittement ne relance que les envois de la veille sélectionnée. Le champ `assignmentId` du canal d’acquittement identifie l’affectation en cours au moment de la demande, ou vaut `null` en son absence. Un ancien message dépourvu de ce champ ne permet pas de clôturer une nouvelle affectation. Le serveur vérifie la destination à chaque nouvelle tentative de clôture et juste avant l’annulation de l’agent. Une pause ou le passage en observation pendant la relecture ou la recherche de la session dédiée empêche son annulation. Le reçu reste disponible pour la reprise. Une veille supprimée ou remplacée ne permet plus d’envoyer ses anciens messages. Après réattribution du bail, le numéro de tentative permet d’ignorer une réponse tardive même si le nouvel envoi est déjà terminé.

La nouvelle affectation d’une session dédiée conserve en interne la session du projet (`originSessionId`), même si le mode de la veille change ensuite. Si cette information manque dans un état ancien, le serveur recherche une session unique parmi les veilles du même fil qui existaient déjà à la création du ticket. En cas d’ambiguïté, aucune de ces sessions ne peut arrêter le travail en cours par acquittement. Les réponses publiques de `POST /tickets` exposent uniquement les champs de l’affectation documentés dans le [contrat JSON](contrat-json.fr.md#modular_records). Le refus de reprise d’une session dédiée (HTTP 409) renvoie l’erreur sans joindre la file.

Le serveur contrôle les commentaires GitLab avant de les mettre en file, lors de la reprise d’une ancienne commande et dans le connecteur avant la pose de l’étiquette. Une ligne commençant par une barre oblique pourrait déclencher une commande rapide. Une note conservée localement peut en citer une. La demande d’une étiquette ne permet pas de transmettre plusieurs noms séparés par des virgules.

Pour valider la relecture du ticket, le connecteur contrôle son numéro sur les deux forges et l’identifiant du projet résolu sur GitLab. Il vérifie aussi la cohérence du dépôt GitHub lorsque la réponse le précise. Une réponse vide ou discordante ne fournit pas de curseur. Après une écriture, vérifier sur la forge les opérations déjà effectuées avant de reprendre.

Depuis la 1.0.85, pour un ticket GitHub ou GitLab, `lib/index.js` transmet au connecteur la position livrée ou traitée qui précède l’acquittement. Le connecteur compare la relecture du ticket à cette position en écartant l’étiquette de suivi et, le cas échéant, le seul commentaire publié par la session. Si un autre changement est déjà visible, le reçu reste à la position antérieure. La prochaine collecte peut ainsi remettre le changement à la session. Cette comparaison repose sur les champs du ticket et le compteur de commentaires. La modification du texte d’un commentaire à compteur constant relève du flux de commentaires du dépôt.

Une première commande manuelle peut précéder toute livraison. Dans ce cas, le serveur borne le compteur à partir des commentaires lus avant publication. Si la réponse à la publication est perdue, une nouvelle tentative cherche le marqueur de l’envoi. Elle reprend sans publier un second commentaire. Les commentaires dont l’antériorité au marqueur est incertaine peuvent rester à examiner. La pose de la même étiquette peut être répétée si aucun marqueur ne subsiste après une lecture complète.

Depuis la 1.0.87, la reprise sur GitHub et GitLab compare l’identifiant numérique de l’auteur du commentaire marqué à celui du compte authentifié de la veille. Une citation du marqueur par un tiers ne suffit pas. Si le serveur trouve uniquement des copies d’origine incertaine, il signale un échec sans écrire sur la forge. S’il retrouve l’original, la pose de l’étiquette a déjà précédé la publication. Le connecteur vérifie à nouveau le compte, le projet et le ticket en lecture seule. La reprise respecte ainsi une étiquette retirée depuis et fonctionne si le compte a perdu le droit d’écriture tout en conservant la lecture.

Lors d’un `watch_ack`, la boîte d’envoi conserve la position acquittée dans `receipt.cursor`. Si l’étape locale échoue, la reprise vérifie encore la cible sur la forge mais réutilise cette position. Un autre commentaire reçu depuis reste visible au prochain sondage. Si l’hôte a déjà livré une nouvelle version pendant l’envoi, la commande signale le conflit et conserve la livraison en attente.

Un ancien reçu d’envoi sans position ne permet pas de déduire la version traitée à partir de la version actuelle du ticket. Si la clôture locale ne peut pas être prouvée, `watch_ack` signale un échec local, sans réessai automatique, sans nouvelle écriture distante et sans arrêter l’agent. Vérifiez l’étiquette, le commentaire et les réponses sur le ticket. Toute nouvelle réponse reste à livrer et peut être acquittée après sa livraison. Un ancien acquittement déjà finalisé reste reconnu selon les critères ci-dessous.

Après la clôture locale, `handled.ackSource` conserve la position qui identifiait la commande initiale. La date de compatibilité dans `seen` change à chaque acquittement. L’outil réutilise le reçu seulement pour la même veille, la même affectation et une commande identique, y compris le texte complet et l’étiquette. Une commande répétée renvoie la date de traitement initiale. Pour les anciens états sans source enregistrée, le rapprochement exige un envoi confirmé avant la finalisation et un identifiant reconstituable. Si une ancienne position a disparu, cette correspondance peut rester impossible.

Ces contrôles s’appliquent après rechargement du serveur DSH. La fréquence des interrogations périodiques et le format des identifiants de messages restent inchangés.

#### Admission

Les contrôles déterministes s’exécutent en premier. Leur accord autorise une évaluation complémentaire par le modèle. Un refus déterministe s’impose au résultat final. La réponse communique `stage`, `disposition` et `reason`.

### Fichiers et responsabilités

| Module | Implémentation | Tests | Dépendances autorisées entre modules |
|---|---|---|---|
| Cycle du ticket | `lib/rooms/ticket-state.js` | `test/ticket-state.test.mjs` | Aucune |
| Abonnements aux fils | `lib/rooms/thread-subscription.js` | `test/thread-subscription.test.mjs` | Aucune |
| Affectation individuelle | `lib/rooms/execution-assignment.js` | `test/execution-assignment.test.mjs` | `ticket-state` |
| Adaptation à l’exécuteur DSH | `lib/rooms/executor-host.js` | `test/executor-host.test.mjs` | Services de l’hôte et masquage commun |
| Boîte d’envoi persistante | `lib/rooms/outbox.js` | `test/outbox.test.mjs` | Aucune |
| Évaluation en deux temps | `lib/rooms/admission-eval.js` | `test/admission-eval.test.mjs` | Aucune |
| Sources et instructions | `lib/rooms/source-registry.js`, `lib/rooms/skill-pack.js` | `test/source-registry.test.mjs`, `test/skill-pack.test.mjs` | `data-provider` |
| Projections et brouillons | `lib/rooms/ticket-projection.js`, `lib/rooms/draft.js` | Tests du même nom | Aucune |
| Instructions et langues | `lib/rooms/prompt-config.js`, `lib/rooms/i18n.js` | Tests du même nom | Aucune |
| Coordination de l’exécution | `lib/rooms/modular-runtime.js` | `test/modular-runtime.test.mjs` | Tickets, abonnements, affectations, admission, projections, brouillons et instructions |
| Adaptation de la boîte d’envoi à l’hôte | `lib/rooms/modular-outbox-host.js` | `test/modular-outbox-host.test.mjs` | `outbox` |

### Recette

1. Vérifier les cas courants, les erreurs, l’idempotence et, lorsque pertinent, les redémarrages et accès concurrents de chaque module.
2. Contrôler les frontières avec `scripts/check-rooms.mjs`. Un module utilise l’interface publique de ses voisins.
3. Intégrer les modules avant d’adapter `lib/index.js`, `client.js`, les exports, les routes et la documentation.
4. Dans ce processus expérimental, effectuer les tests complets, vérifier un profil isolé et une instance distincte, puis faire relire avant l’envoi au dépôt expérimental.
5. Pour l’interface, présenter localement les captures comparées à DSH et les interactions à valider. L’envoi attend la confirmation de la personne responsable.
6. Prévoir deux examens indépendants, l’un en boîte noire et l’autre face à l’interface officielle. Chaque groupe établit ses constats avant de recevoir ceux de l’autre.

## Navigation et séparation des sessions

La page du plugin à gauche donne une vue globale. Le volet droit suit le projet de la session active et affiche les tickets, l’exécution, la santé, la boîte d’envoi et les brouillons. La session du projet porte la responsabilité du ticket. Le mode `worker` associe une session d’exécution au ticket, tandis que le mode `inline` exécute dans la session courante.

Le serveur filtre la vue par `sessionId` et contrôle le périmètre des écritures. Une écriture intersession interdite reçoit HTTP 403. La destination de réveil et le propriétaire du suivi répondent à deux responsabilités distinctes. [Routage par le Hub](hub.fr.md)

Les routes `state`, `trace` et `diagnose` filtrent les veilles par propriétaire ou destination quand le volet précise la session. Les éléments sans destination restent dans la page globale. Un identifiant de session vide ou répété dans la requête est refusé avec HTTP 400. La page globale peut utiliser `scope=global` ou l’ancienne lecture sans sélecteur. Ce filtre sert à délimiter le contenu de la vue. L’accès aux routes reste sous le contrôle de l’hôte DSH.

Pour une modification du moteur, vérifiez l’assemblage, l’idempotence de la livraison, la reprise après rechargement et l’isolement des écritures avant d’étendre un module. [Vérifications dans DSH](verification-dsh.fr.md)

### Contrat HTTP des brouillons

- `GET /session-superagent/draft` renvoie `{ draft }` et `GET /session-superagent/state` expose le même objet dans `modular.draft`. Avec `sessionId`, il s’agit du dernier brouillon écrit parmi les tickets de la session ; avec `scope=global`, du dernier brouillon écrit toutes sessions confondues. Sans portée explicite ou sans brouillon correspondant, la valeur est `null`.
- `POST /session-superagent/draft` cible uniquement le `ticketId` fourni. Un nouveau brouillon démarre à la révision `0`. Chaque écriture réussie l’incrémente et renvoie `{ draft }` ; `clear: true` conserve le ticket et la nouvelle révision avec un contenu vide. Une révision obsolète renvoie HTTP 409 avec `currentRevision` et `expectedRevision`, sans modifier le brouillon.
- Un POST ciblé par `sessionId` exige un ticket appartenant à cette session (404 si absent, 403 `cross_session_write` s’il est hors périmètre). Les écritures globales existantes, explicites ou sans `sessionId`, restent disponibles au panneau global.
- Au chargement, l’ancien `state.draft` reste lisible pour son ticket avec sa révision. Sa prochaine écriture le remplace dans le nouveau stockage par ticket, sans affecter les autres brouillons. La projection publique reste un seul objet (`base`, `value`, `revision`, `phase`, `dirty`) ou `null` ; elle n’expose pas la collection interne.
