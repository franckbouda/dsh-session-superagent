# Historique de SuperAgent et de son fork français

Le fork a repris sa propre numérotation le 8 décembre 2026 à partir de la version amont 2.0.118. Un paquet du fork numéroté 0.0.3 comprend donc déjà les acquis de la série 2.0 de SuperAgent. Les premières sections résument les versions du fork. La chronologie qui suit présente une sélection des changements amont. Pour retrouver les détails d’une correction, cherchez son numéro de version dans le [journal d’origine](../CHANGELOG.md).

## Fork 0.0.1 · 8 décembre 2026

À la demande du mainteneur dans le ticket nº 14, la première version indépendante adopte le nom npm `dabou-dsh-superagent` et repart à 0.0.1. La commande d’installation devient `dsh plugin --profile <profile> add dabou-dsh-superagent`. L’identifiant historique du plugin DSH, `dsh-session-superagent`, et la ligne de profil existante sont conservés. Une modification de l’identifiant d’une ligne relève d’une version majeure selon les règles de maintenance.

Cette livraison intègre les changements accumulés depuis la base amont 2.0.118. Les tickets nº 7 à 9 ajoutent la veille GitLab. Le nº 6 introduit l’action de synchronisation avec l’amont. Le nº 16 corrige l’injection du service hôte `sessionController`. Le chinois reste la langue source et le fork ajoute le français. [Guide d’installation](../SETUP.md)

## Fork 0.0.2 · 8 décembre 2026

Une installation neuve de la version 0.0.1 pouvait chercher l’ancien répertoire `node_modules/dsh-session-superagent`. DSH signalait alors un composant en panne et le panneau comme l’anneau de la barre d’état restaient absents.

Le correctif du ticket nº 14 ajuste le champ `name` de la ligne de bundle `session-superagent` dans `cordis.patch.yml` pour faire charger le nouveau paquet `dabou-dsh-superagent`. Les tests du préréglage Hub sont alignés sur ce nom. Les cinq références de version, le journal et le registre de maintenance passent à 0.0.2. [Manifeste du plugin](../cordis.patch.yml)

## Fork 0.0.3 · 8 décembre 2026

- **Panneau introuvable, ticket nº 20.** Le manifeste DSH charge le module navigateur par son nom de paquet. Le client s’enregistre désormais sous `dabou-dsh-superagent`, l’identifiant attendu par le manifeste. La correction 0.0.2 portait sur le chargement du bundle, celle-ci sur l’enregistrement du module à l’intérieur de ce bundle.
- **Changement de route, ticket nº 50.** La fonction pure `routeCandidates` inclut toujours la route canonique dans la liste des routes à sonder et élimine les doublons. Après le remplacement d’une instance, un ancien préfixe `/rN` ne masque plus la route de la nouvelle instance.
- **Écriture interrompue, ticket nº 51.** La fonction pure `isIdempotentMethod` réserve la relance automatique après une erreur de transport aux requêtes qui peuvent être répétées sans multiplier leurs effets. Si la réponse d’une écriture se perd, l’action a pu aboutir. Le client signale `resultUnknown` pour éviter de soumettre l’écriture une deuxième fois.
- **Interface modulaire, ticket nº 52.** `modularCopy` fournit un catalogue français pour `fr`, `fr-FR` et `fr_CA`. Un test compare les clés françaises aux clés chinoises de cette partie de l’interface.

Le fichier `test/client-issues.test.mjs` regroupe six cas de régression. Les cinq références de version, le journal et le registre de maintenance sont alignés sur 0.0.3. [Client du plugin](../client.js) · [Maintenance](../MAINTENANCE.md)

## Fork 0.0.4 · 9 décembre 2026

Le français devient disponible dans les catalogues et les guides d’utilisation. Les CI GitHub et GitLab vérifient la dérive des traductions. Le moteur respecte désormais les valeurs de `Retry-After` supérieures à une heure et distingue un quota inconnu d’un quota épuisé. Des essais GitLab fondés sur des réponses anonymisées et une mesure du coût des sondages complètent la validation. [Notes détaillées](../CHANGELOG.md#004---2026-12-09)

## Amont · jalons chronologiques

| Date et version amont | Évolution |
| --- | --- |
| 1er novembre 2026 · 0.1.0 à 0.3.1 | Les premiers outils appellent l’API GitHub, identifient le dépôt courant et suivent un dépôt depuis une session. Un échec de réveil conserve l’événement pour la suite. Un panneau de lecture, puis la création d’un suivi, l’objectif de session et un indicateur dans l’en-tête rendent la veille visible depuis DSH. |
| 1er novembre · 0.4.0 à 0.7.0 | Le projet adopte sa marque chinoise. Des filtres et des limites de fréquence régulent les réveils. L’outil `watch_ack` marque les éléments traités. L’exécution isolée peut préparer une copie de travail Git par réveil. Les plages actives et les reprises lorsque la session se libère permettent de différer le travail. |
| 1er et 2 novembre · 0.8.0 à 0.9.0 | Le panneau reprend les composants et les styles de DSH pour présenter les suivis, les déclencheurs et les réglages. La version 0.9.0 ajoute une limite au nombre de copies de travail isolées conservées, avec une valeur par défaut de cinq. |
| 4 au 6 novembre · 0.9.167 à 0.10.0 | Deux contributions de @Betsy20 corrigent la lecture des réponses de `gh api --include` et le premier chargement lorsque le serveur retourne HTTP 304. Gitee rejoint les fournisseurs pris en charge en 0.9.177. Les versions 0.9.286 et 0.10.0 protègent les formulaires modifiés lors d’un changement de vue et distinguent les données de chaque session. |
| 13 novembre · 0.11.0 | Les outils `watch_pr_start`, `watch_pr_status` et `watch_pr_stop` suivent les réponses aux pull requests envoyées sur GitHub et Gitee. Les contributions de @hZsFN ajoutent plusieurs plages actives par jour et le filtre qui limite les réveils aux nouveaux commentaires. |
| 21 novembre · 1.0.0 | La deuxième génération du suivi des événements enregistre l’observation, la livraison et le traitement pour chaque élément dans `obs`. Les états existants sont migrés. Plusieurs anciennes fonctions de `./watch` et `./pr-watch` disparaissent de l’API. [Gestion de l’état](../lib/rooms/watermark-state.js) |
| 22 novembre · 1.1.0 | La branche expérimentale introduit les tickets et leurs fils de discussion, l’exécution dans la session courante ou dans une session de travail dédiée, et une boîte d’envoi persistante. Cette dernière ordonne les messages d’un même ticket et prépare leur reprise en cas d’échec. [Architecture modulaire](architecture.fr.md#exécution-modulaire) |
| 23 novembre · 2.0.0 | La navigation présente une vue globale à gauche et le projet courant dans le panneau droit de sa session. Le serveur filtre les lectures et contrôle les écritures intersessions, qui reçoivent HTTP 403. L’ancienne vue centrale est retirée. [Guide d’utilisation](guide.fr.md) |
| 1er décembre · 2.0.4 | Marquer un ticket comme traité acquitte la version courante. Une réouverture ou un nouveau commentaire peut réveiller à nouveau la session. Le suivi des pull requests détecte également certains nouveaux commits de contributeurs externes. |
| 2 au 4 décembre · 2.0.15 à 2.0.90 | Le Hub répartit les événements entre sessions. Les versions suivantes contrôlent qu’une destination est joignable, suivent les événements sans destination et évitent de réinscrire un événement après un rechargement. La vue d’ensemble regroupe les problèmes qui demandent une intervention et les réglages accueillent le glossaire. |
| 6 et 7 décembre · 2.0.116 à 2.0.118 | Les corrections évitent des réveils déclenchés par ses propres commentaires et prennent en compte le traitement déjà enregistré sur disque avant de décider d’un nouveau réveil. En 2.0.118, `watch_doctor` signale aussi les dépôts GitHub accessibles avec des tickets ou PR ouverts et sans suivi. Il distingue les contributions externes des éléments ouverts par le compte connecté. [Diagnostic des dépôts](../lib/repo-scan.js) |

La série amont comporte des centaines de correctifs intermédiaires. Le journal d’origine conserve leurs descriptions, exemples et résultats d’essai, ainsi que l’attribution des contributions. Les dates et les constats de la chronologie décrivent les versions citées. Pour contrôler le comportement d’une installation du fork, utilisez le [parcours de vérification DSH](verification-dsh.fr.md).
