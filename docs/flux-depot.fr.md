# Surveiller les changements d’un dépôt

Le [collecteur](../lib/repository-events.js) utilise des lectures REST dans le projet choisi. Les [règles](../lib/repository-rules.js) décident ensuite quels événements conserver dans le journal et lesquels transmettre à une session. Le [relais facultatif](../lib/repository-webhooks.js) complète ces lectures en recevant les notifications de la forge lorsque le Mac dort ou se déconnecte.

## Exemple de règle

Dans `watch_start`, le champ `repositoryRule` accepte notamment cette sélection.

```json
{
  "version": 1,
  "preset": "ci-incidents",
  "branches": ["main"],
  "delivery": "observe"
}
```

Le préréglage conserve les échecs de pipeline et le retour au vert sur la branche principale. Un succès isolé, une tâche du même pipeline et la branche de développement sont exclus. Le mode `observe` permet d’examiner les décisions. Avec `notify`, les événements retenus attendent la disponibilité de la session. Ces réglages n’autorisent aucune écriture sur la forge.

Une réussite peut arriver avant l’échec correspondant si le relais transmet l’historique en plusieurs pages. Pour les règles de rétablissement, SuperAgent attend la suite avant de rapprocher les transitions. Si le relais s’interrompt après avoir annoncé une autre page, la couverture reste partielle et le prochain sondage reprend la lecture. Si le relais identifie la génération de son journal, une page vide qui contredit cette annonce déclenche un avertissement. La lecture reprend à la dernière position reçue. Les tâches indépendantes continuent d’avancer. Les événements déjà reçus sont conservés dans la limite de la fenêtre chronologique. En cas de dépassement, vérifiez la période indiquée sur la forge.

### Vérifier le résultat avant l’ajout

1. Dans **Déclencheurs**, choisissez la session et renseignez le dépôt. Sélectionnez **Activité du dépôt**, puis le modèle des échecs et rétablissements.
2. Comparez une réussite sans échec préalable à une réussite après un échec. La simulation utilise un incident fictif correspondant au même pipeline. Le premier succès reste silencieux. Le second clôt l’incident si la règle retient cet échec. La simulation ne contacte aucune forge, n’enregistre rien et ne réveille personne.
3. Sélectionnez **Vérifier mes accès** ou **Vérifier avant d’ajouter**. Contrôlez l’hôte, le numéro du projet, la session et le compte affiché. La vérification lit le projet, sans publier de commentaire ni modifier d’étiquette. Les droits probables et les limites encore à vérifier sont indiqués séparément. La première collecte indiquera quelles sources sont effectivement accessibles.
4. Confirmez l’ajout. Changer la cible ou les familles à surveiller invalide la vérification. Si la connexion change entre la vérification et l’enregistrement, vérifiez à nouveau le compte et le projet avant de reprendre. Une identité inconnue empêche la confirmation. Une lecture anonyme autorisée est signalée comme telle.

Lors d’une modification, **Vérifier mes accès** est facultatif. Pour connaître les champs contrôlés par le serveur, consultez le [contrat des échanges](contrat-json.fr.md).

### Affiner une règle

Dans les champs de liste, séparez les valeurs par une virgule. Pour exclure deux étiquettes dont la première contient elle-même une virgule, saisissez `"confidentiel, projet", attente`. Doublez les guillemets intérieurs comme dans `"projet ""prioritaire"", à relire"`. Les listes enregistrées et exportées restent des tableaux. Si la saisie entre guillemets est incomplète, corrigez-la avant de simuler ou d’enregistrer.

En cas de guillemets incomplets, utilisez **Corriger** dans la barre d’enregistrement pour revenir au premier filtre concerné. Une fois la liste corrigée, la commande indique le filtre suivant à vérifier. **Corriger l’exemple** agit sur les détails de l’événement fictif. Vous pouvez enregistrer une règle valide même si l’exemple reste incomplet.

**Compte à l’origine du changement.** Pour un ticket, une contribution ou un commentaire, le créateur est connu à la création. Il peut s’agir d’une autre personne lors d’une modification. Si un filtre sur l’auteur ou une exclusion de robots exige son identité et que la lecture ne l’établit pas, le changement attend une éventuelle confirmation du relais. Une fermeture ou une fusion peut aussi indiquer le compte directement. Les actions `edited` et `updated` sont équivalentes dans les filtres de tickets et de demandes de fusion. Lors d’une relance GitHub Actions, le compte qui déclenche la nouvelle tentative prime sur celui de la première.

**Mentions et brouillons.** Pour trouver `@alice` dans le texte, indiquez `alice`. Un point final et les adresses électroniques sont écartés. Le filtre des brouillons concerne aussi les versions GitHub que le compte peut lire. La simulation des approbations tient compte de la forge choisie sans contacter le dépôt.

Ouvrez **Autres filtres**. Chaque critère supplémentaire réduit la sélection. Vérifiez le résultat avec un événement admis et un événement exclu.

| Réglage | Champ de la règle | Exemple et limite |
|---|---|---|
| Robots autorisés | `trustedBots` | Décochez **Inclure les robots** puis indiquez les identifiants exacts, par exemple `build[bot]`. Un auteur explicitement exclu reste exclu. Seuls les comptes identifiables comme robots sont concernés. |
| Priorités | `priorities` | `P1` accepte les étiquettes `P1`, `priorité::P1` et `priority:P1`. Une mention dans le titre ne suffit pas. |
| Noms de tâches | `jobNames` | `tests*` sélectionne les tâches dont le nom commence par « tests ». Les pipelines et les autres ressources sont exclus. |
| Étapes de CI | `stages` | `deploy` retient une tâche de l’étape GitLab correspondante. GitHub Actions n’indique pas cette étape. |
| Types d’envoi Git | `pushKinds` | `forced` ou `normal`. Le relais doit recevoir une indication explicite de la forge. Une référence vue uniquement dans le journal REST ne suffit pas. |

En l’absence d’un filtre, sa clé facultative peut être omise. Les choix relatifs aux tâches et aux envois Git ne peuvent pas être satisfaits par un même événement. Utilisez des règles distinctes dans ce cas. Une nouvelle règle du même type pour le même dépôt requiert une destination différente.

### Choisir une réaction

Les modèles disponibles sont `all` pour toutes les familles, `conversations` pour les tickets et commentaires, `reviews` pour les contributions et revues, `ci-incidents` pour les échecs et rétablissements, `deliveries` pour les versions et déploiements et `custom` pour choisir les familles. Un filtre qui exige une information absente exclut l’événement. Les exclusions sont prioritaires. Le caractère `*` remplace une suite de caractères.

- `observe` consigne uniquement la décision. Les champs de présentation masquent les passages externes en caractères Han sans réécrire les données sur la forge.
- `inbox` affiche les alertes dans le panneau. Le délai de regroupement et les plages actives s’appliquent sans réveiller la session, même si elle est disponible. Les limites de réveils ne s’appliquent pas à cette réaction.
- `notify` réveille la session quand elle est libre. L’option `delaySec` regroupe les notifications pendant 0 à 86 400 secondes après le premier changement en attente. Un doublon ne repousse pas l’envoi.
- `digest` regroupe les changements pour un résumé quotidien dès `digestAt` (par défaut `09:00`). La première vérification dans une plage active après cette heure le remet à la session disponible. Il comporte le nombre total de changements et le détail des vingt premiers. Un jour sans changement ne déclenche aucun réveil. Un résumé déjà livré ne sera pas rejoué pendant le passage à l’heure d’hiver.

À chaque relevé, le plugin vérifie la connexion et l’identité du dépôt avant de transmettre les alertes, y compris celles déjà en attente. En cas de refus, de remplacement du projet ou d’impossibilité de le vérifier, les alertes attendent le retour de la cible d’origine. Un incident sur un flux particulier, par exemple la liste des tickets, n’empêche pas la livraison d’une alerte déjà prête si le dépôt est confirmé.

Modifier uniquement l’horaire conserve les notifications en attente. Modifier les filtres, revenir à l’observation ou passer du panneau à la session et inversement annule la livraison de l’ancien lot en attente. Les notifications déjà dans le panneau restent à lire. Le journal conserve les décisions récentes, le motif et les identifiants des événements concernés. Une remise interrompue interdit la modification de la règle tant que son résultat est incertain. Le relais reste suspendu quand la forge ne confirme plus l’identité du projet.

Le début du sondage (`lastPoll`), la date de l’événement sur la forge (`at`), sa réception après la collecte (`lastReceivedAt`) et sa remise au panneau (`notifiedAt`) correspondent à des étapes différentes. Le délai de regroupement commence à la réception du premier changement en attente. Le temps de lecture de la forge ne réduit pas ce délai. Si le créneau se ferme pendant la collecte ou pendant la recherche de la session, les notifications attendent le prochain créneau autorisé. Le rafraîchissement de la vue peut ajouter un délai après la remise au panneau.

Définir `timeZone` sur un fuseau tel que `Europe/Paris` pour les heures actives et le résumé. Par défaut le plugin reprend le fuseau du Mac. L’heure de remise dépend également du prochain sondage, de la disponibilité de la session et de la limite horaire. Un envoi interrompu reste en attente de vérification. Vérifier la dernière notification dans DSH avant de rétablir les envois.

```json
{
  "preset": "conversations",
  "delivery": "digest",
  "digestAt": "17:45",
  "timeZone": "Europe/Paris",
  "excludeActors": ["robot-ci"]
}
```

### Lire les notifications sans réveiller la session

Dans **Déclencheurs**, choisissez **Activité du dépôt**, puis **Afficher dans le panneau**. Réglez le délai et les horaires, simulez la règle et enregistrez le suivi. La réaction apparaît dans le résumé. Un incident survenu dans ce mode ne peut pas réveiller la session au retour au vert après un changement de mode.

Dans **Vue d’ensemble**, la liste **Notifications à lire** regroupe les alertes par dépôt et par session. Ouvrez le groupe pour consulter les changements. Utilisez **Marquer comme lue** pour une alerte ou la commande de groupe pour les lignes affichées. Les autres alertes restent disponibles, y compris celles arrivées depuis l’ouverture de la liste. Une lecture ne pose pas d’étiquette et n’envoie pas de commentaire. Le journal des décisions reste consultable après la lecture.

La liste affiche les douze alertes les plus anciennes de chaque suivi. Elle est enregistrée dans le profil propriétaire et reste disponible après rechargement. À 2 000 alertes non lues, les suivantes attendent dans la file de livraison. Libérez de la place pour reprendre au prochain relevé. Une suppression du suivi retire aussi sa liste. Les [champs du panneau](contrat-json.fr.md#marquer-des-notifications-comme-lues) décrivent la lecture par API.

### Modifier une surveillance existante

Le type de suivi reste fixe. Créez une autre veille pour passer des tickets aux contributions ou à l’activité du dépôt. Si une autre fenêtre a modifié la règle entre son ouverture et son enregistrement, le panneau refuse de remplacer la version plus récente. **Actualiser la règle** permet de reprendre les valeurs du serveur après confirmation. Annulez pour conserver la saisie.

Le plafond d’une veille limite ses propres notifications. Le plafond de session tient aussi compte des réveils des autres veilles de cette session pendant la dernière heure. Une notification réservée à l'envoi occupe déjà une place. Une session occupée ou un plafond atteint laisse les changements dans la file. Le prochain passage affiché reste une estimation. Une coupure, la suspension du Mac ou un délai demandé par la forge peuvent le décaler.

### Réutiliser une règle et choisir le rattrapage

Dépliez la couverture de la veille. **Dupliquer la règle** préremplit le formulaire, sans choisir le nouveau dépôt ni la session globale. Vérifiez la destination et la réaction avant d’enregistrer. Si un suivi du dépôt entier existe déjà pour cette session, la création est refusée. Pour le changer, ouvrez ses réglages.

**Copier la règle en JSON** place uniquement la règle dans le presse-papiers. Les noms de branches et les autres filtres peuvent être privés. Vérifiez-les avant de partager le texte. Le serveur refuse les motifs reconnaissables de jetons. L’export exclut la connexion, la destination, le journal et les secrets du profil.

**Reprendre** traite aussi les changements que la forge permet de retrouver. **Reprise discrète** journalise sans les notifier les changements datés d’avant la reprise, y compris ceux récupérés plusieurs pages plus tard. Les messages déjà en attente restent prévus. Les changements datés à partir de la reprise suivent la règle normale. Sans date exacte, le suivi utilise les bornes connues pour les revues et les autres sources décrites ci-dessous. Si aucune borne fiable n’est disponible, la règle normale s’applique. Les événements absents de l’historique de la forge ne peuvent pas toujours être reconstitués.

Sur `POST /session-superagent/watch`, le panneau utilise `createOnly: true` pour la création, `action: "export-rule"` pour la copie et `action: "resume"` avec `catchUp: "journal"` pour la reprise discrète. La copie et la reprise précisent l’identifiant de la veille, sa date de création et la session. Ces opérations n’écrivent rien sur la forge.

## Ce que chaque flux observe

| Sélection | GitHub | GitLab | Limite importante |
|---|---|---|---|
| `ci` | [Exécutions Actions](https://docs.github.com/en/rest/actions/workflow-runs) et [tâches par tentative](https://docs.github.com/en/rest/actions/workflow-jobs) | [Pipelines](https://docs.gitlab.com/api/pipelines/) dont les enfants exposés par l’instance, [tâches](https://docs.gitlab.com/api/jobs/) et notifications `build` | Une tâche défaillante peut être connue avant la fin du pipeline ou figurer dans la notification GitLab. Sans tâche identifiée, le lien ouvre le pipeline. Le sondage des contrôles externes se limite aux têtes des branches sélectionnées. |
| `issues` | Tickets du dépôt, hors PR | Tickets du projet | L’empreinte couvre le texte, les affectations, les étiquettes, le jalon et l’état. |
| `comments` | [Commentaires](https://docs.github.com/en/rest/issues/comments) de ticket, PR, revue et commit | [Notes](https://docs.gitlab.com/api/notes/) de ticket et MR | Une modification à compteur constant est détectable. La lecture des fils dépend des droits. Les suppressions nécessitent un événement explicite. |
| `reviews` | PR de tous les auteurs et revues | MR de tous les auteurs et [approbations](https://docs.gitlab.com/api/merge_request_approvals/) | Les ajouts et retraits sont suivis par personne. Le statut global de la MR reste distinct. |
| `git` | [Journal du dépôt](https://docs.github.com/en/rest/activity/events), [branches](https://docs.github.com/en/rest/branches/branches) et [tags](https://docs.github.com/en/rest/repos/repos#list-repository-tags) | [Journal du projet](https://docs.gitlab.com/api/events/), [branches](https://docs.gitlab.com/api/branches/) et [tags](https://docs.gitlab.com/api/tags/) | Les envois groupés peuvent omettre des références. Les relevés retrouvent les changements persistants. Un envoi suivi de son annulation entre deux lectures peut leur échapper. |
| `releases` | Versions, déploiements, statuts, environnements et paquets par relais | Versions, déploiements, environnements et paquets | L’accès aux registres peut nécessiter un droit supplémentaire. |
| `activity` | Alertes de sécurité, paramètres, membres, wiki, protections de branches, ensembles de règles et autres événements | Audit du projet, vulnérabilités, paramètres, membres, wiki, protections de branches et de tags et autres événements | Les protections visibles dépendent du compte. Les journaux d’audit privés et certains réglages nécessitent d’autres intégrations. |

Les flux spécialisés restent responsables des tickets, contributions, commentaires, livraisons et tâches de CI. Le journal d’activité général écarte leurs copies même si le flux spécialisé est décoché ou inaccessible. Une note de commit GitLab peut être lue dans le journal si le projet, le commentaire, le commit et le texte de la note sont vérifiables. Les notes internes, confidentielles ou système n’empruntent pas ce chemin. Le relais d’envoi conserve au plus cent identifiants de commits valides transmis par la forge. Le journal de décision en affiche au plus trois sous forme abrégée.

Consulter les droits de lecture du compte sur chaque ressource. La visibilité des métadonnées du projet ne suffit pas à garantir l’accès aux tâches, aux approbations ou aux notes. Le premier relevé établit une référence silencieuse. Les lectures suivantes comparent les versions et enregistrent les changements sans déduire une suppression d’une page manquante.

À la création, le panneau et les outils enregistrent l’identifiant numérique renvoyé par GitHub ou GitLab. Une adresse réattribuée ne doit pas permettre au nouveau projet de devenir la référence du premier sondage. Avant de suivre une nouvelle adresse, vérifiez l’identité du projet et créez une veille distincte. Si l’identité n’était pas disponible à la création, la première vérification réussie sert de référence. Elle ne permet pas de reconstituer les changements d’identité antérieurs.

Les veilles de tickets, de PR et de MR effectuent une lecture supplémentaire du projet par sondage actif, y compris lors d’un contrôle manuel. Une erreur ou une identité différente empêche la lecture du contenu. En cas de quota, le serveur reporte la vérification. Pour appliquer ce changement au planificateur et au panneau, rechargez le serveur et le client ensemble.

Le collecteur utilise au plus douze requêtes par défaut, dont une pour vérifier l’identifiant natif et la cible du dépôt et, sur une connexion authentifiée, une pour [vérifier le compte](regles-des-outils.fr.md#reconnaître-la-connexion). Les listes paginées demandent jusqu’à cent lignes par page. Le wiki GitLab peut tenir dans une seule réponse plus longue. Chaque source conserve sa position, y compris si une autre source est en erreur. Une réponse de limitation reporte la suite selon la durée ou la date annoncée. Les flux chronologiques retiennent au plus 2 000 références récentes par source et 500 lectures de détail en attente. Les inventaires ont leurs propres limites. Un dépassement apparaît en couverture partielle. Les transitions annulées entre deux lectures, les éléments trop anciens et certaines révisions simultanées peuvent manquer. Le mode « Tout surveiller » doit être interprété en tenant compte des flux indiqués comme partiels, refusés ou indisponibles.

Si le quota de la forge ou le budget du sondage est épuisé, chaque liste restant à consulter est signalée. Une vérification du projet seul ne décale jamais la date de dernière collecte complète. La dernière page d’une liste reçue avec un quota restant de zéro valide cette liste.

Avec le modèle des échecs et rétablissements, une réussite peut arriver avant la lecture d’un échec plus ancien, par exemple si une page d’exécutions ou le détail d’une tentative manque. Tant que le relevé reste incomplet, la règle garde les échecs et réussites des branches sélectionnées pour la liste concernée. Les copies reçues par le relais attendent aussi la page correspondante pour éviter de masquer une transition. Les tâches et les autres listes restent indépendantes. À la reprise, le plugin replace ces événements dans l’ordre et associe chaque échec à la première réussite de la même branche et du même flux de travail. Un échec ultérieur ouvre un nouvel incident. Au-delà de 750 événements à remettre en ordre, il traite les éléments disponibles et signale la période à vérifier. Dans ce cas, l’ordre et le rapprochement des rétablissements restent incertains. Un changement de sélection ou de destination invalide le rapprochement. En observation, les décisions restent dans le journal.

Lorsque les lectures des tâches de CI consomment les dernières requêtes disponibles, le sondage suivant laisse passer une autre source en premier. Les tentatives précédentes encore en attente restent à lire même après une relance. Un pipeline devenu indisponible ne doit pas bloquer les autres listes. Sa couverture reste partielle et le suivi reprend si le pipeline redevient accessible. Un quota durablement insuffisant peut empêcher de terminer un inventaire.

Les notes GitLab signalées comme internes, confidentielles ou automatiques sont exclues des flux de dépôt et du relais. Une note de ticket ou de demande de fusion confidentielle est également exclue lorsque le parent porte cette indication. Le relais accuse réception du message filtré sans conserver son contenu. Ces précautions concernent les nouvelles collectes. Elles ne purgent pas les journaux antérieurs.

Une suppression explicite de ticket ou de version reste distincte d’une modification portant la même date. Pour une demande de fusion GitLab ouverte, le passage constaté à un conflit produit `conflict`, puis sa résolution `resolved`. L’absence de renseignement sur les conflits ne prouve aucune résolution.

Lorsqu’un filtre exige une action précise, le premier signal peut être incomplet. Par exemple, la liste GitHub signale une modification, puis le relais précise qu’une étiquette a été ajoutée (`labeled`). Sur GitLab, la liste peut préciser un conflit après une modification reçue par le relais. Pour la même révision et la même règle, les deux sources peuvent se compléter. La notification reste unique. Les exclusions d’auteurs et de robots s’appliquent toujours. Sans la seconde source, une modification générique ne prouve aucune action particulière.

Le suivi compare aussi les branches de départ et de destination, les relecteurs, les équipes de revue GitHub et la suite des titres longs, même si la date de modification reste identique. Un champ omis ne prouve aucun retrait. La première lecture après une mise à niveau complète les repères sans annoncer à nouveau les éléments inchangés. Si une valeur change puis revient à son état initial entre deux relevés, les seuls relevés peuvent manquer les étapes intermédiaires.

### Catalogue des événements livrés par webhook

Dans les sources du fork, les registres GitHub (`scripts/catalogue-github.json`) et GitLab (`scripts/catalogue-gitlab.json`) classent les événements du **relais partagé**, par fournisseur et par portée. Une livraison directe correspond à une ressource précise. Une activité générique donne un signal avec un libellé français et l’action, sans reprendre les données détaillées. Les autres catégories distinguent un filtrage volontaire, un échange de protocole, une portée hors projet et une absence de prise en charge. Ces registres ne garantissent ni les droits d’un compte ni la disponibilité de chaque action sur une instance particulière.

- **Tickets GitHub.** Les dépendances, les liens entre tickets et la hiérarchie des sous-tickets sont des événements de type `issue`. Le sens de la relation détermine le ticket local. L’alerte conserve l’action d’origine et omet les détails du ticket lié. Si aucun numéro local n’est disponible, le lien ouvre la liste des tickets. La suppression d’un lien ne ferme pas le ticket.
- **Intégration continue.** Une construction GitHub Pages fournit une vérification de type `check` liée à une révision. Le détail des erreurs de compilation reste sur la forge.
- **Activité du dépôt.** L’import, le retrait d’un webhook, les propriétés personnalisées et les changements de tableau, colonne ou carte exigent une cible de dépôt vérifiable. Les contenus des cartes, adresses de rappel et valeurs des propriétés restent sur la forge. Les analyses de sécurité et les rappels individuels de GitLab Duo sont exclus du relais commun. Les lectures des sources protégées gardent leurs propres contrôles de droits.
- **Jalons GitLab.** Le relais lit l’action dans les attributs ou, à défaut, à la racine du message. Il distingue la création, la fermeture, la réouverture et la suppression.

Depuis la racine du dépôt de développement, exécuter `node scripts/check-event-catalog.mjs` hors ligne ou ajouter `--online --output rapport.json` pour comparer les inventaires avec les sources publiques. Le contrôle hebdomadaire (`.github/workflows/event-catalog.yml`) est aussi disponible sur demande. Il ne modifie ni abonnement, ni branche, ni règle de surveillance.

L’extraction GitHub recoupe les portées et les identifiants d’opérations d’[OpenAPI](https://github.com/github/rest-api-description/tree/main/descriptions-next/api.github.com) avec le [guide des webhooks](https://docs.github.com/en/webhooks/webhook-events-and-payloads). Pour GitLab, les tableaux et les sections détaillées du [guide des événements](https://docs.gitlab.com/user/project/integrations/webhook_events/) donnent les portées, en-têtes et marqueurs d’exemple. Une section explicite permet notamment de reconnaître les jetons de déploiement même lorsque le tableau les omet. Les exemples GitLab ne dressent pas la liste exhaustive des actions.

Le code de sortie 0 indique un classement cohérent et, en ligne, des inventaires identiques. Le code 1 signale un ajout, retrait ou changement de portée ou d’opération. Le code 2 signale un catalogue invalide ou une source non vérifiable. Examiner le rapport, contrôler les droits et la visibilité, documenter le classement et tester la livraison et son rejeu avant de modifier la référence datée. Une erreur de téléchargement ne justifie jamais la suppression d’une famille.

### Reconnaître une réponse partielle

**Aucune ressource compatible** indique que le filtre empêche toute nouvelle correspondance. Une lecture réussie confirme seulement l’accès aux données. Dans **Modifier → Autres filtres → Ressources**, corrigez le type ou videz le champ pour inclure tous les types des familles sélectionnées. Vérifiez le résultat dans la simulation avant d’enregistrer.

Pour suivre les tickets GitLab, indiquez `issue`. Pour retenir uniquement les tickets qui portent une étiquette précise, renseignez aussi **Étiquettes**. Le type `label` concerne les changements de la liste des étiquettes du dépôt GitHub et exige le relais. Avec `pipeline,check` sur GitLab, les pipelines restent sélectionnés. Retirez `check` pour supprimer le critère incompatible.

Lors d’un sondage, une forge peut omettre une partie des informations d’un ticket ou d’une demande de fusion. À date inchangée, l’absence temporaire de la description, du jalon, des responsables, des étiquettes, du statut de brouillon ou de la révision de tête ne suffit pas à conclure que la fiche a changé. Le retour des mêmes valeurs ne crée pas non plus de notification. Une liste d’étiquettes explicitement vide ou une sortie confirmée du mode brouillon restent des changements à examiner.

À la première lecture après mise à niveau, le suivi dispose parfois d’une seule empreinte pour la fiche entière. Si la date et l’état sont inchangés et qu’aucune autre donnée comparable ne démontre une modification, le suivi garde ce repère le temps de recevoir la fiche complète. Si la forge ne la renvoie jamais, une modification simultanée à l’omission peut rester indéterminée.

Le curseur conserve des empreintes des valeurs pour pouvoir les comparer séparément. Il ne copie pas le texte de la description dans ces repères. Si une réponse incomplète révèle aussi une vraie modification, les critères de la règle restent applicables. Ainsi, omettre l’étiquette d’une demande jusque-là exclue ne suffit pas à autoriser une alerte.

Quand une modification arrive sans les étiquettes ou le statut de brouillon nécessaires pour vérifier une exclusion, le suivi attend une réponse complète ou une confirmation du relais. Le sondage ne peut confirmer que la dernière révision disponible. Une révision intermédiaire disparue avant confirmation peut donc lui échapper. Si vous modifiez la règle entre-temps, le suivi ne rejoue pas la décision en attente.

Le filtre d’action `failed` inclut les déploiements en échec, y compris si le premier statut reçu annonce déjà cet échec. La valeur native du statut reste disponible dans `status`. Une erreur de vérification de commit GitHub entre dans les échecs de vérification. Le modèle « Échecs de CI » reste limité aux pipelines.

### Vérifier quelles sources répondent

Dans la **Vue d’ensemble**, dépliez la couverture de la veille. **Sources du dernier sondage** présente d’abord les accès refusés et les sources indisponibles. Lisez le motif à côté de chaque source. Si les tickets sont accessibles et que la lecture des alertes échoue, le suivi des tickets continue. Un code 404 peut désigner une ressource absente ou un accès masqué par la forge. Vérifiez le compte et ses droits avant de conclure à une suppression.

Une lecture réussie décrit le dernier passage. Les limites de la famille restent visibles, par exemple si une partie des changements arrive uniquement par relais. Sans élément parent à contrôler, le plugin ne prétend pas avoir testé les droits de lecture des détails. Après modification des filtres, attendez le prochain sondage pour connaître la couverture de la nouvelle sélection.

### Retrouver les périodes à vérifier

Dans **Vue d’ensemble**, sélectionnez **suivi à vérifier** ou **suivis à vérifier**. Le compteur indique combien de suivis demandent un contrôle. Un même suivi peut avoir plusieurs sources limitées ou plusieurs périodes incomplètes. Ouvrez **Périodes à vérifier · voir le détail** pour consulter les dates en heure locale et les motifs. Comparez les changements de la forge sur ces périodes aux notifications reçues. La commande `watch_status` affiche les heures en UTC.

Une lecture réussie actualise le résultat sous **Dernière vérification**. Le signalement antérieur reste visible. Une période indique les bornes observées sur le Mac. Elle peut comprendre des événements correctement reçus. Si le début est inconnu, remontez jusqu’au dernier relevé fiable de la forge. Au-delà de douze entrées, les onze plus récentes restent détaillées et les autres sont regroupées. Le relevé conserve les dates, les sources et les motifs sans les titres des ressources. La mise à niveau reprend le dernier avertissement de visibilité encore présent. Elle ne reconstitue pas les alertes déjà effacées.

**Sondage retardé.** La période à vérifier peut aussi correspondre à un arrêt de DSH, à une pause ou à un retard du serveur. Sans relais continu, la surveillance signale un délai supérieur à l’intervalle prévu augmenté de 15 secondes entre la fin du dernier relevé et le début du suivant. Si vous modifiez la fréquence, elle retient le plus long des deux intervalles pour cette transition. Un ticket créé puis supprimé pendant ce temps peut rester invisible. Seul un relais qui a reçu sa création peut la restituer.

Si le relais est indisponible ou si certaines de ses pages restent à lire, le suivi conserve le début du retard. En retirant le relais avant la fin du rattrapage, vous verrez cette période dans les vérifications à faire. Une lecture complète avant le retrait évite ce signalement. Les éventuelles limites de rétention restent visibles.

Après une interruption de l’accès au dépôt, une veille sans relais peut retrouver les changements encore visibles. Une personne peut aussi modifier puis rétablir un avis sur GitHub, ou approuver puis retirer son approbation sur GitLab, avant le retour de la lecture. La liste paraît alors inchangée. À la reprise, **Périodes à vérifier** signale ce risque même si la lecture actuelle a réussi. Le signalement ne prouve aucune perte. Comparez les activités sur la forge. Pour recevoir ces étapes intermédiaires, configurez le relais et les événements de la forge avant la prochaine interruption.

Si seule la lecture des tickets est interrompue, par exemple, le détail précise « Lecture interrompue · tickets » à la prochaine lecture réussie. La période commence au dernier relevé fiable de cette source. Un premier refus sans relevé antérieur ne crée pas de période. L’ajout tardif d’un relais ne couvre pas le début de l’interruption.

Si le relais tarde à transmettre un échec de pipeline, le suivi conserve une réussite isolée le temps de retrouver l’ordre des événements. Vous pouvez toujours recevoir les échecs déjà visibles sur la forge et les retours au vert associés.

### Reprendre après un refus de lecture

Si le compte peut encore consulter le projet mais que la forge refuse un flux (HTTP 401 ou 403 sans indication de quota), SuperAgent suspend les alertes concernées et masque les décisions et notifications associées. Les éléments déjà enregistrés restent sur le disque. Les messages déjà envoyés aux sessions ne peuvent pas être retirés.

Un code 404 ou 410 sur une liste suspend également l’accès aux données correspondantes. Après un changement des droits du projet ou un quota signalé par HTTP 403 sur les tickets ou les demandes de fusion, leurs titres attendent une nouvelle lecture valide. Les sources de sécurité et d’audit reprennent à la première page après un refus ou une réponse invalide. Un simple quota préserve leur progression. Les notifications cachées restent en attente et les compteurs affichés excluent les lignes inaccessibles.

Un quota explicite du compte, du projet ou d’une liste peut temporairement cacher des alertes. Dans le même panneau, une boîte déjà ouverte se déplie de nouveau quand la forge permet de relire ces alertes. La préférence d’ouverture contient uniquement la révision opaque du suivi. Elle ne contient ni titre, ni message, ni nombre d’alertes. Elle disparaît avec le panneau, à la suppression du suivi, après une lecture normale sans alerte ou sur refus d’accès. Un autre profil, une autre session, une autre cible ou un changement du rôle relevé ne reprend pas l’ouverture précédente. Une boîte fermée par la personne reste fermée.

Après un refus, la lecture reprend à la première page, même si une version précédente du plugin avait gardé une page suivante. Pour un détail, le plugin relit la liste du même parent, par exemple les contrôles du même commit. Le retour des droits exige une lecture valide jusqu’à la dernière page. Un relevé du projet seul, une erreur temporaire et un tour sans budget ne lèvent pas ce refus.

Pendant cette vérification, la date du relevé précédent ne permet pas de s’arrêter avant la fin. Des totaux contradictoires ou la répétition d’une page déjà vue imposent une nouvelle lecture cohérente. Le plugin conserve les empreintes de la première page et des 1 999 plus récentes pendant la vérification. Si les droits du projet changent, les listes de tickets, de contributions et de données privées en cours de lecture sont vérifiées depuis le début avec le nouveau rôle. Un nouveau refus impose de recommencer, même si une autre notification a été marquée comme lue au même moment ou si le lot de changements n’a pas pu être enregistré.

Si une ancienne notification ne distingue pas plusieurs sources possibles, la restriction s’applique par précaution au type concerné. Les autres types autorisés continuent d’arriver. Un résumé quotidien contenant un élément suspendu attend le retour des droits.

Avec un relais qui identifie chaque génération de son journal, un refus de lecture des tickets laisse avancer les contributions autorisées, y compris sur les pages suivantes. SuperAgent retient la position de chaque type en attente sans conserver le titre ni l’identifiant des événements refusés. Une fois les droits rétablis, il parcourt les pages à rattraper et ignore les événements des autres types déjà traités. La reprise se fait au rythme des vérifications ordinaires, à raison de 25 événements au maximum par page.

Les anciens relais sans identifiant de génération conservent une position commune. Les pages suivantes attendent le retour des droits. Dans les deux cas, un refus prolongé peut dépasser la durée de conservation du relais. Consultez alors son état avant de conclure que la période a été couverte. Si le nombre de parents refusés par source dépasse 500, vérifiez les droits puis recréez la veille après avoir rapproché les événements encore en attente.

Le report annoncé pendant la lecture du compte vaut aussi pour les veilles de tickets et de demandes de fusion. Lorsqu’il reste zéro requête, le plugin diffère la lecture du projet, même si la dernière réponse du compte était valide. Le prochain passage automatique tient compte de l’échéance annoncée. Un contrôle manuel reste une demande de vérification immédiate.

### Rafales de tickets et de contributions

La limite de 2 000 révisions détaillées par liste reste visible dans la couverture. Le suivi des pages suivantes utilise aussi des repères compacts, jusqu’à 8 000 par liste. Ils distinguent un élément déjà lu d’une nouvelle ligne plus ancienne que la dernière révision conservée. La date et l’identifiant servent à départager les positions. Un repère compact ne permet pas de reconstituer tous les champs d’une ancienne révision, notamment si l’édition conserve la même date. Au-delà des deux fenêtres, une page en ordre instable peut laisser des changements impossibles à distinguer. Vérifiez la période indiquée sur la forge.

Ce plafond diffère de la capacité des notifications. Quand le panneau contient déjà 2 000 alertes, marquez celles que vous avez traitées comme lues pour libérer des places. Les suivantes attendent dans la file de livraison. Une mise à jour ne recrée pas les notifications déjà omises sur les anciennes versions.

### Quand le premier relevé dure plusieurs cycles

Sur les listes triées par date de modification, le collecteur garde séparément la date la plus récente de la première page et le numéro de la prochaine page à lire. À la reprise, il relit d’abord les premiers tickets, contributions ou commentaires GitHub de ticket et de revue. Les changements observés pendant la collecte initiale sont transmis sans attendre la fin de l’historique. Une interruption ou un quota ne valide pas la page manquante. Si le budget n’autorise qu’une lecture après la vérification d’identité, la consultation des nouveautés alterne avec la progression dans l’historique.

Après la première passe, une lecture supplémentaire des éléments récents est effectuée dès que le budget le permet. Pour les tickets GitHub et GitLab triés par modification, le collecteur peut s’arrêter à une date **strictement antérieure** à celle du dernier relevé terminé. Il continue à parcourir les résultats de même date. Les demandes de fusion et les tickets auxquels sont rattachées les notes GitLab restent parcourus pour vérifier les détails, qui peuvent changer indépendamment de leur parent. Sans date ou tri fiable, la lecture reste paginée. Les suppressions, un ordre instable et plusieurs changements entre deux requêtes peuvent toujours masquer une version intermédiaire.

Une arrivée de tickets sur plusieurs pages peut coïncider avec une suppression ou un changement d’ordre. Après l’initialisation, quand la date de tête progresse sur plusieurs pages, le collecteur conserve la borne précédente pour relire la période au passage suivant. Le panneau signale la couverture partielle pendant cette vérification. La relecture respecte le budget de requêtes et compare les versions déjà reçues. Elle permet de retrouver un ticket passé sur une page déjà parcourue si la liste se stabilise. Les API paginées ne garantissent pas une vue figée.

Un refus temporaire pour quota reporte la lecture automatique. Le délai minimal indiqué par la forge et le temps restant avant son expiration ne fixent pas la prochaine vérification. La date estimée tient aussi compte de l’intervalle du suivi. Ainsi, avec un suivi toutes les heures, la fin d’un délai de cinq secondes ne déclenche pas un sondage supplémentaire. **Vérifier maintenant** permet de demander une lecture sans attendre le passage programmé. La forge peut alors imposer un nouveau délai. Les notifications sensibles restent masquées tant que la lecture correspondante n’a pas abouti. Un refus sans indication de quota conserve son diagnostic d’accès.

Pendant le premier inventaire des commentaires de tickets et de demandes de fusion, une panne peut imposer de relire la première page. Le suivi conserve sa référence de départ pour reconnaître aussi les nouvelles réponses et les éditions qui ont déjà glissé en deuxième page. Sur GitHub, cette comparaison suppose des dates de mise à jour ordonnées. Elle ne s’applique pas aux commentaires de commit, triés par création. Une date manquante ou deux versions indiscernables dans la même seconde peuvent empêcher de reconstituer la chronologie.

Pour les tâches et les revues, une longue file avance en alternant les changements récents et les lectures les plus anciennes. Une liste inchangée déjà examinée attend le tour suivant. Le collecteur garde une place parmi les 500 listes pour les nouveautés et conserve jusqu’à 2 000 repères en attente. Un historique qui dépasse les limites reste signalé. Le nombre de listes en attente indique le travail restant, sans permettre de déduire le nombre de notifications manquées.

### Branches et tags

En sélectionnant la famille Git, vous surveillez aussi les branches sans demande de fusion. Le premier relevé complet de chaque liste enregistre les noms et les identifiants de commits. Les relevés suivants détectent une création, un déplacement ou une suppression. Le nom seul ne suffit pas pour confondre une branche et un tag. La date d’un changement déduit de deux relevés indique le moment de sa détection. La personne qui a écrit le commit peut être différente de celle qui l’a envoyé. Si le relevé, le journal d’activité ou le relais ne précise pas qui a envoyé la modification, une règle qui exclut des comptes ou des robots attend cette information. Sans confirmation, elle ne déclenche aucune alerte. Si la règle accepte tous les auteurs et tous les robots, l’absence de compte ne retarde pas la notification.

Chaque liste peut contenir jusqu’à 10 000 références. Le plugin traite jusqu’à 300 changements par liste complète, puis reprend les écarts restants au relevé suivant. Une page en panne, répétée ou incohérente ne valide aucune suppression. Les totaux de références et de pages annoncés par GitLab restent associés au relevé en cours, même après une interruption. Si ces chiffres changent ou contredisent la liste reçue, le suivi indique une couverture partielle et reprend à la première page en conservant le dernier relevé complet. Si la liste précédente ou actuelle tient sur plusieurs pages, deux relevés complets doivent confirmer une disparition. Le bilan précise les suppressions à confirmer et les changements en attente. Un journal ou un relais peut signaler la suppression avant cette confirmation.

Un filtre de chemin déclenche une comparaison des deux commits d’un déplacement sur [GitHub](https://docs.github.com/en/rest/commits/commits#compare-two-commits) ou [GitLab](https://docs.gitlab.com/api/repositories/#compare-branches-tags-or-commits). Le filtre examine les anciens et nouveaux noms en cas de renommage. La file accepte 500 comparaisons. Si elle est pleine, le relevé conserve les anciennes positions pour réessayer. Une création, une suppression, un historique divergent sur GitHub, une réponse GitHub contenant au moins 300 fichiers ou un délai dépassé sur GitLab ne suffisent pas à établir les chemins. La comparaison porte sur la différence finale. Seul un envoi détaillé peut révéler un fichier modifié puis rétabli dans l’intervalle.


Deux créations de la même branche au même commit peuvent être séparées par une suppression. Le journal garde ces transitions distinctes lorsqu’elles sont fournies par la forge. Le relais et le sondage peuvent signaler la même transition. Leur rapprochement tient compte du canal et de la succession des événements.

Si l’API signale un envoi sans fournir les chemins requis par la règle, le journal indique l’information manquante. À réception de la notification du même envoi avec les chemins, le plugin réévalue la règle inchangée et remplace la décision provisoire. Si la comparaison finale omet un fichier modifié puis rétabli, le détail des commits peut aussi confirmer que le chemin correspond à la règle. Une exclusion explicite sur l’auteur, la branche ou l’action reste acquise. Si le relais fournit les chemins en premier, le sondage suivant ne provoque aucun second envoi.

### Résumé en attente et quota de la forge

Un résumé quotidien est envoyé en une seule fois. À l’heure prévue, si plusieurs alertes protégées sont en attente, SuperAgent vérifie leurs accès pendant le même passage. Il ne réutilise pas une autorisation du passage précédent. Par exemple, pour trois listes protégées GitHub, le compte et le projet utilisent deux requêtes. Il en faut encore au moins trois pour vérifier ces listes, parfois davantage après un refus sur une liste paginée.

Si ces lectures consomment le dernier appel disponible, le prochain passage laisse d’abord avancer les autres sources. L’heure de reprise demandée par la forge reste prioritaire. La session ne reçoit qu’un résumé une fois les vérifications terminées. Un refus prolongé ou un quota toujours insuffisant peut donc retarder tout le résumé. Consultez la **couverture** de la surveillance et les droits du compte. Pour recevoir séparément les changements accessibles, choisissez la notification immédiate ou l’affichage dans le panneau.

### Alertes de sécurité et journal d’audit

**Compte à vérifier.** Les listes protégées nécessitent une identité vérifiée sur la forge. Une ancienne surveillance sans compte confirmé peut encore lire les tickets ordinaires. Le premier relevé des listes protégées après vérification établit une nouvelle référence silencieuse. Les anciennes alertes sans compte identifiable restent à l’écart des livraisons. La restauration d’une sauvegarde applique la même règle.

Dans **Autres activités du dépôt**, ouvrez **Autres filtres** et indiquez les types voulus dans **Ressources**. Par exemple, pour suivre les alertes GitHub dans le panneau sans réveiller la session, utilisez cette règle.

```json
{
  "families": ["activity"],
  "types": ["codeAlert", "dependencyAlert", "secretAlert"],
  "delivery": "inbox"
}
```

Sur GitLab, remplacez la liste des types par `["audit", "vulnerability"]`. Sans filtre de ressource, la famille inclut toutes les listes prises en charge sur la forge. Le plugin ne demande aucun droit supplémentaire automatiquement.

| Type | Source et périmètre |
|---|---|
| `codeAlert` | [Analyse du code GitHub](https://docs.github.com/en/rest/code-scanning/code-scanning#list-code-scanning-alerts-for-a-repository), droit de lecture des alertes d’analyse du code. |
| `dependencyAlert` | [Alertes Dependabot](https://docs.github.com/en/rest/dependabot/alerts#list-dependabot-alerts-for-a-repository), droit de lecture des alertes Dependabot du dépôt. |
| `secretAlert` | [Détection de secrets GitHub](https://docs.github.com/en/rest/secret-scanning/secret-scanning#list-secret-scanning-alerts-for-a-repository), droit de lecture des alertes de détection. Chaque demande inclut `hide_secret=true`. |
| `vulnerability` | [Vulnérabilités GitLab](https://docs.gitlab.com/api/project_vulnerabilities/#list-project-vulnerabilities), accès au tableau de sécurité du projet avec l’offre Ultimate. L’API REST est en cours de retrait. Sa disponibilité dépend de la version de GitLab. |
| `audit` | [Journal d’audit GitLab](https://docs.gitlab.com/api/audit_events/#project-audit-events), offres Premium et Ultimate. Les responsables de maintenance et les rôles supérieurs peuvent consulter les actions du projet. Pour les autres rôles, le plugin exige que l’action soit attribuée à l’identifiant du compte connecté. Les événements de groupe ou d’instance sont exclus. |

**Lecture des alertes.** Le premier relevé établit une référence silencieuse. Les notifications suivantes indiquent la catégorie et, pour une alerte, son état. Les actions possibles sont `created`, `updated`, `resolved`, `dismissed`, `confirmed` et `reopened`. Une nouvelle ligne du journal d’audit produit `created`. Les valeurs brutes, adresses, noms de dépendances, auteurs et descriptions ne figurent pas dans ces notifications. Ouvrez le projet avec votre compte pour consulter les détails. Un filtre qui exige d’identifier la personne ou d’exclure des robots peut donc empêcher la remise.

**Droits et erreurs.** Si une liste n’a pas pu être lue, ses notifications et ses décisions restent masquées. Elles peuvent réapparaître après rétablissement des droits. Un refus HTTP 403 peut signaler une permission insuffisante ou un quota. Un HTTP 404 peut correspondre à une fonction absente, désactivée ou inaccessible au compte. Aucun de ces codes ne permet de conclure que la liste est vide. En cas d’échec de pagination, une vérification ultérieure reprend le relevé.

**Coût et limites.** Comptez une lecture par tranche de 100 résultats en plus de la vérification du compte et du projet. Dependabot et l’audit utilisent un curseur. Les autres listes sont numérotées. La fenêtre de suivi conserve les 2 000 dernières empreintes de chaque source. Une omission ne confirme pas une suppression. Plusieurs transitions entre deux lectures peuvent rester invisibles. Le plugin ne demande pas le journal d’audit d’une organisation GitHub. Les alertes privées ne passent pas par le relais commun, même quand la règle inclut toutes les activités.

**Mise à jour.** Rechargez les serveurs et mettez à jour les relais séparés. Les anciennes alertes génériques du relais ne prouvent aucun accès spécialisé. Elles sont masquées puis écartées au prochain relevé validé. La mise à jour ne révoque pas les messages déjà reçus et ne supprime pas les copies d’anciens journaux ou sauvegardes. Une ancienne position du relais peut subsister pour préserver la suite des autres événements.

### Copies et étoiles sur GitHub

Dans « Autres activités du dépôt », le journal et le relais peuvent annoncer la même action. Une copie est reconnue par le numéro du dépôt créé. Deux copies du même auteur restent distinctes. Les filtres d’action `fork` et `ForkEvent` désignent la même copie.

Pour les étoiles, `created`, `started` et `WatchEvent` désignent l’ajout. Le retrait (`deleted`) est signalé par le relais. Pour chaque compte, la veille rapproche les ajouts datés de la même seconde et distingue un nouvel ajout après retrait. Un signal sans date native, par exemple `watch`, peut compléter l’ajout compatible le plus proche dans les quinze minutes. Si l’identité manque, l’activité reste visible et un doublon est possible. Les anciennes lignes du journal ne permettent pas toujours de retrouver les informations manquantes.

### Paramètres du dépôt

Dans **Autres activités du dépôt**, ouvrez **Autres filtres** et indiquez `settings` dans **Ressources**. Pour recevoir une notification dans le panneau sans réveiller la session, utilisez cette règle.

```json
{
  "families": ["activity"],
  "types": ["settings"],
  "delivery": "inbox"
}
```

**Ce que vous recevrez.** La première lecture de chaque réglage est silencieuse. Ensuite, une modification produit une alerte `updated` par réglage, même si plusieurs changent ensemble. Le titre indique par exemple « Branche par défaut ». La description, les thèmes, les adresses et les valeurs des réglages ne sont pas repris dans l’alerte. Le lien ouvre le projet vérifié.

| Source | Réglages suivis quand la réponse les fournit |
|---|---|
| Les deux forges | Description, branche par défaut, visibilité, archivage et thèmes du dépôt. Réordonner les thèmes ne déclenche rien. |
| [Dépôt GitHub](https://docs.github.com/en/rest/repos/repos#get-a-repository) | Site, tickets, wiki, projets, discussions, modèle, copies, modes de fusion, fusion automatique, suppression de la branche après fusion et attestation des commits sur le Web. |
| [Projet GitLab](https://docs.gitlab.com/api/projects/#retrieve-a-project) | Accès aux tickets, au wiki, aux pipelines, au code, aux demandes de fusion, aux copies et au registre de conteneurs. Activation des paquets, méthode de fusion, regroupement des commits, conditions de fusion, suppression de la branche source, exécuteurs partagés et automatisation des déploiements. |

**Droits et rythme.** Le compte doit pouvoir lire les métadonnées du projet. Les paramètres visibles dépendent du rôle, de l’offre et de l’instance. Les compteurs, les dates d’activité et les droits du compte ne sont pas des réglages. Le contrôle réutilise la lecture du projet à chaque sondage. Il n’ajoute ni appel ni page à parcourir. Avec cette seule règle, le journal général des événements n’est pas interrogé. La couverture reste partielle et indique le nombre de réglages reconnus lors du dernier relevé.

**Interruptions.** Un champ omis ou mal formé ne remplace pas sa dernière valeur connue. À son retour, une différence avec cette référence produit une alerte. Si la forge refuse le projet ou si son identité change, la vérification s’arrête. Une lecture ultérieure peut retrouver l’état final, mais un aller-retour entre deux relevés peut passer inaperçu. Une modification dont la date est incertaine pendant une pause reste dans le journal selon la politique de reprise. Le sondage ne désigne aucun auteur. Un filtre exigeant une personne connue ou excluant des auteurs ou des robots peut donc empêcher la notification.

**Relais facultatif.** Sur GitHub, les événements [repository](https://docs.github.com/en/webhooks/webhook-events-and-payloads#repository) et [public](https://docs.github.com/en/webhooks/webhook-events-and-payloads#public) complètent le suivi pour l’archivage, le passage en public ou privé et les éditions qui précisent le champ et sa valeur antérieure. Une opération sans détail exploitable peut rester une activité générale. Le journal GitHub peut aussi signaler une mise en visibilité publique. Sur GitLab, la comparaison repose sur la lecture du projet. Elle ne demande aucun accès au journal d’audit de l’instance.

Après mise à jour, rechargez le serveur de chaque profil et mettez à jour le relais séparé si vous l’utilisez. Un ancien relais peut encore présenter une activité générale à côté du changement détaillé.

### Protections des branches et des tags

Depuis la version 1.0.20, choisissez **Autres activités du dépôt**, ouvrez **Autres filtres** et indiquez les types voulus dans **Ressources**. Pour recevoir dans le panneau les changements de protection des branches de livraison, utilisez par exemple cette règle.

```json
{
  "version": 1,
  "families": ["activity"],
  "types": ["branchProtection"],
  "branches": ["release/*"],
  "delivery": "inbox"
}
```

| Ressource | Ce que le sondage compare | Filtre conseillé |
|---|---|---|
| `branchProtection` sur GitHub | Branches protégées visibles et contrôles obligatoires exposés dans la liste | `branches`, par exemple `release/*` |
| `ruleset` sur GitHub | Ensembles de règles applicables au dépôt, y compris les règles héritées | `statuses` avec `active`, `evaluate` ou `disabled` pour les règles visibles |
| `branchProtection` sur GitLab | Droits d’envoi et de fusion, options de protection visibles | `branches` sur le nom ou le motif renvoyé |
| `tagProtection` sur GitLab | Droits de création des tags protégés et héritage visible | `tags`, par exemple `v*` |

**Nom ou motif.** GitHub peut lister la branche `release/2` et signaler par le relais une règle portant sur `release/*`. GitLab peut renvoyer directement le motif `release/*`. Le filtre `release/*` accepte les deux libellés. Un filtre exact `release/2` écarte le motif. Le plugin ne développe pas la règle de la forge en une liste de branches. Pour suivre également les ensembles de règles GitHub, retirez le filtre de branche, car leur résumé ne désigne aucune branche précise. Pour suivre les commits, choisissez la famille Git avec un filtre qui accepte les changements de référence.

**Lire les alertes.** Le premier inventaire complet sert de référence silencieuse. `created` signale une protection nouvellement visible ou une création annoncée par GitHub. `edited` signale une modification observée. Après deux listes complètes consécutives où la protection manque, `unavailable` indique une perte de visibilité. `available` indique son retour. Seule une suppression explicite reçue du relais GitHub produit `deleted`. Une protection peut changer puis revenir à son état initial entre deux sondages sans laisser de trace dans les listes.

**GitHub.** Pour un jeton à permissions fines, accordez la lecture de `Contents` pour les [branches protégées](https://docs.github.com/en/rest/branches/branches#list-branches) et de `Metadata` ou `Rulesets` pour les [ensembles de règles](https://docs.github.com/en/rest/repos/rules#get-all-repository-rulesets). Certaines ressources publiques sont accessibles sans authentification. Le titre de la notification précise le nombre de contrôles configurés lorsque GitHub en fournit la liste. Deux modifications qui conservent le même nombre de contrôles peuvent avoir le même titre. La liste des branches ne détaille pas toutes les obligations de revue. Un changement interne à un ensemble peut aussi rester invisible si son résumé et sa date de modification restent identiques.

Pour compléter les listes, configurez le [relais](#configurer-le-relais-facultatif) avec [`branch_protection_rule`](https://docs.github.com/en/webhooks/webhook-events-and-payloads#branch_protection_rule) et [`repository_ruleset`](https://docs.github.com/en/webhooks/webhook-events-and-payloads#repository_ruleset). Une GitHub App qui s’abonne à ces événements doit disposer de la lecture de `Administration` sur le dépôt, ou sur l’organisation pour le second événement lorsque l’abonnement s’y applique. Le relais du plugin exige une cible de dépôt vérifiable.

**GitLab.** Utilisez un compte autorisé à consulter les [branches protégées](https://docs.gitlab.com/api/protected_branches/#list-protected-branches) et les [tags protégés](https://docs.gitlab.com/api/protected_tags/#list-protected-tags). La portée [`read_api`](https://docs.gitlab.com/security/tokens/access_token_scopes/) permet de lire l’API dans les limites des droits du compte. Selon les droits, la version et l’offre, GitLab peut masquer des groupes, des clés ou des options. L’héritage, les envois forcés, l’approbation des propriétaires du code et les droits de retrait de la protection ne sont comparés que si les deux relevés fournissent le champ. Une modification des droits d’envoi ou de fusion reste détectable dans une réponse réduite.

**Coût et refus.** Chaque liste sélectionnée ajoute une requête par page de 100 entrées au budget partagé. Avec les deux types de la forge, une seule page par liste et une connexion authentifiée, comptez normalement cinq lectures de la forge par passage, pour le compte, le projet, le journal et les deux listes. Un refus HTTP 403 sur une liste interrompt sa comparaison. Les autres sources peuvent continuer si le projet est vérifié et si le quota le permet. Un passage traite au plus 300 changements par liste complète. Au-delà de 5 000 entrées, la liste ne remplace pas la référence. La couverture reste partielle, même après lecture des protections visibles.

Les listes ne désignent pas l’auteur de la décision. Les filtres qui exigent un auteur identifiable ou excluent un compte ou les robots peuvent donc laisser la règle silencieuse. Le [fonctionnement des inventaires de protection](architecture.fr.md#inventaires-des-protections) précise la reprise, les informations conservées et le rapprochement des annonces. Rechargez le serveur du plugin et le relais éventuel pour appliquer la mise à jour.

### Membres et changements de droits

Dans **Autres activités du dépôt**, indiquez `member` dans **Ressources** pour ne suivre que les accès. Le premier relevé établit la liste de référence en silence. Par la suite, les changements apparaissent dans le journal selon votre règle. La personne dont l’accès change n’est pas nécessairement celle qui l’a changé.

| Action | Interprétation |
|---|---|
| `added` | Le compte apparaît dans la liste ou GitHub annonce son ajout. Un changement des droits de lecture peut rendre visible un membre déjà présent. |
| `edited` | Changement du rôle, du compte ou de l’expiration observée sur GitLab, ou modification annoncée par GitHub. |
| `unavailable` | Le compte n’est plus visible sur deux listes complètes consécutives. Sa suppression reste incertaine. |
| `available` | Un compte précédemment invisible figure à nouveau dans la liste. |
| `removed` | GitHub annonce explicitement le retrait. Il peut subsister un autre moyen d’accès au dépôt. |

**GitHub.** La [liste des collaborateurs](https://docs.github.com/en/rest/collaborators/collaborators#list-repository-collaborators) inclut les accès visibles du compte, y compris par équipe. Le niveau effectif peut résulter de plusieurs attributions. Vérifiez les droits sur le dépôt et l’organisation si la liste renvoie une erreur 403. Le journal du dépôt et le [webhook de membre](https://docs.github.com/en/webhooks/webhook-events-and-payloads#member) peuvent fournir l’auteur. Un même changement peut arriver par les trois sources. Pour le rapprocher, le plugin compare la forge, le projet, l’identifiant du membre, l’action, les droits et l’auteur disponibles dans une fenêtre de quinze minutes. Un retard supérieur ou des renseignements contradictoires peuvent entraîner deux alertes. Les changements intermédiaires entre deux sondages peuvent manquer.

**GitLab.** La [liste des membres du projet](https://docs.gitlab.com/api/project_members/#list-all-members-of-a-project) couvre les accès directs et hérités visibles par le compte. L’offre, la version de GitLab et la confidentialité des groupes peuvent en limiter le contenu. Un événement de groupe seul ne prouve aucune modification des accès au projet.

**Filtres.** Pour filtrer sur un niveau, utilisez le champ des états avec le rôle GitHub, par exemple `write`, ou le niveau numérique GitLab, par exemple `30`. Une liste seule ne fournit pas l’auteur de la décision. Une règle qui exige un auteur identifiable ou qui exclut un compte ou les robots reste alors silencieuse. Sur GitHub, une seconde source peut apporter le renseignement manquant pour le même changement et la même règle.

**Reprise.** Les listes sont lues par pages de 100. Quand le budget de requêtes est épuisé, la lecture continue au passage suivant. Une erreur de page, une identité invérifiable ou un changement des droits connus interrompt la confirmation d’absence. Le dernier inventaire complet reste disponible. Au-delà de 5 000 membres, la couverture reste partielle et le relevé ne remplace pas la référence. Un passage traite au plus 300 changements d’inventaire. Le profil conserve les identifiants, les pseudonymes et les informations d’accès utiles à la comparaison, sans recopier les noms civils, courriels ni avatars. Les cas de régression sont dans `test/repository-members.test.mjs` et `test/repository-member-hooks.test.mjs`.

### Pages du wiki

Dans **Autres activités du dépôt**, ouvrez **Autres filtres** et indiquez `wiki` dans **Ressources**. Pour recevoir les changements dans le panneau sans réveiller la session, choisissez **Afficher dans le panneau**. La règle équivalente pour `repositoryRule` est la suivante.

```json
{
  "version": 1,
  "families": ["activity"],
  "types": ["wiki"],
  "delivery": "inbox"
}
```

Le premier sondage prend l’historique visible comme référence silencieuse. Les notifications suivantes indiquent la page concernée et proposent un lien vers le wiki du projet. Deux pages modifiées par le même commit peuvent donc donner deux notifications. Pour suivre un auteur, renseignez **Auteurs**. Un inventaire sans auteur ne suffit pas à satisfaire ce filtre.

| Action | Interprétation |
|---|---|
| `created` | La forge annonce une création ou une page apparaît dans le wiki GitLab. Une extension des droits peut rendre visible une page ancienne. |
| `edited` | La forge annonce une modification ou la version observée change. Deux éditions de la même page peuvent survenir à la même seconde. |
| `unavailable` | Une page GitLab manque dans deux inventaires complets consécutifs. Elle peut encore exister. |
| `available` | Une page GitLab précédemment indisponible redevient visible. |
| `deleted` | GitLab signale explicitement la suppression au relais. |

**GitHub.** Le sondage lit les [événements du wiki dans le journal du dépôt](https://docs.github.com/en/rest/using-the-rest-api/github-event-types#gollumevent). Pour compléter cette source, abonnez le relais aux [notifications de création et de modification](https://docs.github.com/en/webhooks/webhook-events-and-payloads#gollum). Une application GitHub doit disposer au minimum du droit de lecture des contenus pour cet abonnement. La veille rapproche les deux sources par projet, page, action et révision, même si les pages arrivent dans un ordre différent. Ces sources ne fournissent pas de signal de suppression. Une ancienne notification sans liste de pages reste une activité générale et ne déclenche pas la règle limitée à `wiki`.

**GitLab.** Le compte doit pouvoir lire le wiki du projet. La [liste des pages](https://docs.gitlab.com/api/wikis/#list-all-wiki-pages) inclut leur contenu à la demande du plugin. Le plugin en calcule une empreinte pour détecter les éditions à titre inchangé. Le journal conserve les informations de comparaison, sans le corps de la page, le message d’édition ni le courriel de l’auteur. Le relais peut compléter le sondage grâce aux [événements des pages du wiki](https://docs.gitlab.com/user/project/integrations/webhook_events/#wiki-page-events). Le rapprochement entre les deux sources se limite à quinze minutes. Dans cette fenêtre, une absence constatée après une suppression explicite ne provoque pas de seconde alerte. Si l’absence est connue en premier, une suppression explicite ultérieure reste une information utile.

**Limites et reprise.** Le sondage GitLab ne voit pas un changement annulé entre deux relevés. Un inventaire peut contenir jusqu’à 5 000 pages de wiki. Il traite au plus 300 changements par passage et reporte les suivants. Si le budget de requêtes est épuisé, la lecture reprend au passage suivant. Un refus d’accès, une erreur de lecture ou une pagination incohérente interrompt la confirmation des absences. Le dernier inventaire validé reste la référence. Vérifiez la couverture du suivi avant de conclure à l’absence de changement.

Après la mise à jour, rechargez le plugin et, si vous l’utilisez, le relais. Les [contrats de collecte et de reprise du wiki](architecture.fr.md#pages-du-wiki) précisent les contrôles de cible et de confidentialité.

### Publications et notes de version

Choisissez « Versions et déploiements » et le type `release`. Pour une version publique, les actions `created` et `published` sont équivalentes dans les filtres. Un brouillon créé ne correspond pas au filtre `published`. Les éditions acceptent `edited` et `updated`. Le rapprochement des événements de l’API et du relais compare notamment une empreinte des notes. Le journal de suivi ne conserve pas le texte de ces notes. Une correction suivie d’un retour à la version initiale est détectable si la correction intermédiaire a été observée.

Pour recevoir uniquement les parutions, choisissez l’action `published`. Sur GitLab, une [version programmée](https://docs.gitlab.com/api/releases/#upcoming-releases) correspond à l’état `upcoming`. La création et les modifications restent consultables avant la date prévue. Le suivi signale la parution dès que la liste la confirme, même si sa date a été avancée. Un [événement de modification du relais GitLab](https://docs.gitlab.com/user/project/integrations/webhook_events/#release-events) ne garantit pas à lui seul la sortie de l’état programmé. Si vous excluez certaines personnes ou les robots et que la livraison n’identifie pas l’auteur, le suivi attend de pouvoir vérifier cette exclusion.

Un retour en brouillon sur [GitHub](https://docs.github.com/en/rest/releases/releases#list-releases) est signalé par l’action `unpublished` si la veille admet les brouillons et si le compte peut les consulter. Les modifications et une nouvelle publication restent détectables même quand la date de création est antérieure à la première publication.

Le titre affiché est limité à 200 caractères. La 1.0.52 mémorise une empreinte des titres longs, y compris leur fin. La première lecture après mise à jour établit ce repère sans réannoncer les versions connues. Une correction qui rétablit le texte antérieur peut être repérée même si un seul canal a vu la modification intermédiaire. Sans événement distinct ni différence observable dans les listes, une répétition identique reste indiscernable d’une copie.

Si une page suivante reste inaccessible, le suivi relit aussi les publications en tête de liste. La date de publication d’une version peut être postérieure à la création de son brouillon. Une édition sans date de modification se situe entre deux relevés lorsqu’ils sont disponibles. En reprise discrète, un intervalle qui chevauche la reprise reste incertain. Le sondage ne permet pas de reconstituer les éditions intermédiaires absentes des relevés.

Sur GitLab, deux tags dont seuls les derniers caractères diffèrent restent distincts, même si leurs noms sont abrégés à l’écran. Si une version supprimée est recréée sous le même tag, la veille distingue les deux parutions lorsque GitLab fournit deux dates de création comparables. Un changement de notes ou de date de parution ne suffit pas à prouver une recréation. Une ancienne veille apprend la date de création à la prochaine lecture sans rejouer la version.

### Paquets du dépôt

Choisissez « Versions et déploiements » et filtrez le type de ressource sur `package` pour surveiller uniquement les paquets. Le journal indique le nom et la version, ou le numéro de la ressource si la forge ne fournit pas de version. Les filtres d’auteur ou de robot peuvent exclure une publication sans auteur vérifiable. Les noms et les numéros viennent de la forge.

- **GitHub.** Activez les événements [package](https://docs.github.com/en/webhooks/webhook-events-and-payloads#package) ou [registry_package](https://docs.github.com/en/webhooks/webhook-events-and-payloads#registry_package) sur le relais du dépôt. Le sondage vérifie l’identité du projet. Il ne consulte pas le registre de tout le compte. La couverture reste partielle et le relais est indispensable pour ces publications. Deux canaux peuvent annoncer la même version. Le rapprochement utilise l’instance, le projet, le paquet, l’action et l’identifiant natif de version, à défaut son numéro. Une republication avec un nouvel identifiant est distincte. Sans ces deux renseignements, deux annonces identiques au même instant peuvent rester indiscernables.
- **GitLab.** Le sondage consulte la [liste des paquets du projet](https://docs.gitlab.com/api/packages/) accessible au compte, par pages de 100 et par date de création décroissante. Le premier relevé établit une référence silencieuse. Lors de la migration, la lecture repart en tête en conservant les révisions connues. Les anciens paquets sans version ajoutés à la liste ne déclenchent pas de rattrapage. Une indisponibilité ou la disparition d’une ligne ne prouve pas sa suppression. Les étiquettes du registre de conteneurs ne sont pas incluses dans cette liste.

Le traitement des nouvelles livraisons GitHub nécessite la mise à jour du relais et le rechargement du plugin. Les anciens enregistrements du relais ne contiennent pas tous les identifiants de version. Le dépôt du fork contient les cas de régression dans `test/repository-packages.test.mjs`.

### Environnements et déploiements

La famille **Versions et déploiements** et le modèle **Tout surveiller** incluent les environnements. Pour limiter la surveillance aux environnements, choisir le type `environment`. Les actions sont `created`, `updated` et `deleted`. Une modification du nom, de la protection communiquée par GitHub ou de l’état GitLab peut suffire. Pour les environnements arrêtés sur GitLab, sélectionner l’état `stopped` et l’action `updated`. La liste ne fournit pas toujours un auteur. Si la règle exige de pouvoir exclure un compte ou les robots, les événements sans auteur sont écartés avec une explication.

Le premier relevé établit la référence sans envoyer l’historique. Chaque inventaire compare les identifiants natifs du projet et des environnements. Toutes les pages doivent être acquises avant de valider les changements. Le plugin demande une confirmation de disparition lors du relevé complet suivant. Un refus d’accès ne constitue jamais une suppression. Le suivi indique les disparitions à confirmer, les pages en attente et les refus. Il traite au plus 300 changements par passage et conserve la dernière référence validée si la liste dépasse 2 000 environnements.

Les [environnements GitHub](https://docs.github.com/en/rest/deployments/environments#list-environments) demandent la lecture des actions pour les ressources privées. Les [statuts GitHub](https://docs.github.com/en/rest/deployments/statuses#list-deployment-statuses) demandent celle des déploiements. Les [environnements GitLab](https://docs.gitlab.com/api/environments/) et les [déploiements GitLab](https://docs.gitlab.com/api/deployments/) sont lus par projet, avec au moins le [rôle Reporter dans un projet privé](https://docs.gitlab.com/ci/environments/#view-environments). L’inventaire utilise des pages de 100 éléments. Les descriptions, les liens d’applications externes et les listes de personnes autorisées ne sont pas copiés dans la veille. Un environnement créé puis supprimé entre deux inventaires peut échapper au sondage.

Pour viser un échec avec le filtre de branche, choisir `deploymentStatus` sur GitHub ou `deployment` sur GitLab et l’action `failed`. Sur GitHub, le statut reprend la branche et le commit du déploiement. Sur GitLab, le lien vers la tâche est construit dans le projet suivi quand son numéro est disponible. Les notifications [GitHub](https://docs.github.com/en/webhooks/webhook-events-and-payloads#deployment_status) et [GitLab](https://docs.gitlab.com/user/project/integrations/webhook_events/#deployment-events) sont rapprochées des relevés par forge, projet, type, numéro natif et état. La répétition du même échec est écartée. Un redémarrage du déploiement suivi d’un autre échec reste visible. Une décision individuelle d’approbation conserve son auteur.

Les cas de régression se trouvent dans `test/repository-environments.test.mjs`, `test/repository-deployments.test.mjs` et `test/repository-webhooks.test.mjs`.

Sur GitLab, une reprise observée entre deux échecs du même déploiement permet de recevoir les deux alertes, même si une seule source a vu la reprise. Une date explicite de modification ou de fin reste utilisable dès la première lecture, même si celle-ci est tardive. Dans un même relevé, la veille rétablit l’ordre des états quand toutes leurs dates sont fiables. Elle conserve l’ordre d’arrivée si une date manque ou correspond seulement à la réception. Une reprise découverte après la validation du relevé ne sépare pas rétroactivement deux échecs déjà regroupés.

### Vérifications externes des commits GitHub

Pour recevoir les vérifications et les statuts sans suivre les tâches Actions, choisissez la famille de CI et le type de ressource `check`. Avec la famille entière ou le modèle « Tout surveiller », les deux sources sont incluses. Le modèle « Échecs et rétablissements » concerne les pipelines. Un succès isolé d’un contrôle externe ne signifie pas que le pipeline est rétabli.

Le plugin lit les [branches](https://docs.github.com/en/rest/branches/branches#list-branches) puis les [vérifications](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference) avec `filter=all` et les [statuts](https://docs.github.com/en/rest/commits/statuses#list-commit-statuses-for-a-reference) de chaque commit en tête. Les permissions de lecture concernent respectivement le contenu, les vérifications et les statuts. Les pages de 100 éléments reprennent dans le budget habituel. Une même révision présente sur plusieurs branches sélectionnées est lue une seule fois par passage. Le filtre reste applicable et le nom de branche reste vide si plusieurs branches conviennent.

La couverture indique **partiel**. Une branche peut avancer entre deux passages et GitHub limite les vérifications aux 1 000 suites les plus récentes d’une référence. Pour compléter la collecte, abonnez le relais aux événements `check_run`, `check_suite` et `status`. Les suites ne sont reçues que par le relais. Les tâches de GitHub Actions sont déjà suivies par la liste des tâches et `workflow_job`. Le relais et le sondage rapprochent l’instance, le projet, le type natif, le numéro du contrôle, le commit et l’état. Le numéro seul ne distingue pas un statut d’une vérification.

À la première lecture d’un commit, les anciennes erreurs restent silencieuses. Une seconde page indisponible ne bloque pas la relecture des changements en première page. Dans le dépôt source, `test/repository-checks.test.mjs` couvre notamment les quotas, les refus, les changements de branche et les exclusions. Les tests de `test/repository-webhooks.test.mjs` vérifient le rapprochement dans les deux sens.

### Revues et demandes de fusion

Sur GitHub, sélectionnez la famille des contributions et le type `review` pour surveiller les avis déposés sur une PR. Le type `comment` désigne les commentaires. Pour suivre les résolutions et réouvertures de fils GitHub, activez le relais et utilisez `reviewThread` dans les commentaires.

Le filtre d’action `edited` retient les modifications de texte observées. Une sélection par état de revue, par exemple `commented` ou `approved`, conserve aussi les modifications de la revue dans cet état. La personne qui a déposé la revue ne l’a pas forcément modifiée ou révoquée. Quand un filtre exige l’identité de cette personne, le sondage attend que le relais la confirme.

Les étiquettes, la branche source, les responsables et le statut de brouillon sont ceux de la demande de fusion, sur GitHub comme sur GitLab. Une modification de ces critères ne produit pas à elle seule une nouvelle revue. Si les étiquettes ou le statut de brouillon nécessaires pour vérifier une exclusion manquent, le plugin n’envoie pas la notification sur cette seule base.

Pour les approbations individuelles GitLab, l’exclusion des robots attend une indication explicite du type de compte ou un compte de confiance. La liste des approbations peut confirmer cette information lors du rapprochement avec le relais. Le retrait reprend le dernier type de compte connu pour cette approbation.

Le relais GitLab peut livrer un retrait après une nouvelle approbation. Une fois les deux sources rapprochées pour la même personne et la même demande, la veille reconnaît la copie du retrait déjà relevé. Un nouveau retrait peut donc attendre la confirmation du sondage.

Si deux décisions opposées arrivent par le relais et que la liste des approbations reste inchangée, la veille compare cette liste lors de deux lectures ultérieures distinctes. Si les deux confirment un état différent de la dernière décision, la veille applique les filtres à cet état. La date affichée pour cette confirmation est celle du second relevé. Une panne de la source interrompt la confirmation. Un changement de règle ou une reprise discrète empêche le rappel d’une ancienne décision.

La date de modification d’une demande de fusion ne donne pas l’heure du vote. Si deux messages identiques représentent des gestes distincts et que le sondage ne voit aucun état intermédiaire, leur ordre exact peut rester inconnu.

**Lire une décision.** Dans la vue d’ensemble, l’action précède le titre de la dernière décision. Dépliez la veille pour voir les décisions récentes, de la plus récente à la plus ancienne. Chaque entrée précise le changement et son motif. « Approbation » et « Retrait d’approbation » désignent les votes individuels sur GitLab. « Approbation globale » et « Retrait de l’approbation globale » concernent l’état de la demande de fusion.

**Période à vérifier sur GitLab.** Plusieurs retraits ou approbations de la même personne sur la même demande peuvent correspondre à un message tardif. Si les changements constatés au même passage ne suffisent pas à expliquer les messages, le panneau indique la période à vérifier dans la demande de fusion. Consultez son activité sur GitLab avant de déduire le nombre de votes des notifications. Le dernier relevé peut être actif alors que l’historique reste incertain.

La période commence au premier relevé concerné et se termine au passage qui constate l’ambiguïté. Pour un ancien relevé sans date, le panneau indique le début du suivi par relais s’il est connu. L’avertissement ne crée pas de notification et n’identifie aucune personne.

Une édition peut conserver la date de soumission de la revue. Le suivi en compare les empreintes sans conserver le corps. Quand aucune date d’édition n’est disponible, le sondage situe la modification entre la dernière observation et la lecture actuelle. Une reprise discrète qui coupe cette période garde le changement dans le journal.

Si la page des revues est différée, la première édition ou révocation reçue sans date propre par le relais est rapprochée de la dernière lecture de cette revue. Si cette lecture précède la reprise discrète, le changement reste dans le journal. Une copie de la même révision peut ensuite apporter une date exacte. Si elle confirme une modification à partir de la reprise et que la règle reste identique, la veille peut notifier cette révision une seule fois.

Si les deux copies arrivent ensemble, la date d’édition exacte prime sur la date de réception. Ce rapprochement suppose une seule occurrence de la même révision par source. Un texte rétabli après plusieurs modifications peut rendre l’ordre ambigu.

Une nouvelle lecture après la reprise ou une autre édition reçue depuis la reprise ferme cette période d’incertitude. Une autre demande ou un autre projet ne fournit jamais cette borne. Si le sondage et le relais n’ont pas encore vu la revue, sa date de soumission ne permet pas de dater une édition ultérieure.

Un sondage isolé ne peut pas retrouver une édition remplacée entre deux lectures. Un ancien relais n’identifie pas les différentes versions du texte. Mettez-le à jour avec le plugin. Si un canal omet plusieurs versions et que l’autre les restitue sans date propre dans le désordre, leur chronologie exacte peut rester indéterminée.

### Approbations et pipelines

**Exclusions en CI.** Si vous excluez un compte ou les robots, une tâche ou un pipeline sans auteur identifié reste dans le journal sans déclencher de notification. Une autre source peut apporter l’identité manquante pour la même tentative et le même état, tant que la règle reste identique. Par exemple, la liste des pipelines GitLab peut omettre le compte fourni par le relais. Sans cette information, la vérification reste en attente. Le plugin ne déduit pas le compte qui a lancé un pipeline du nom de la personne qui a créé le commit.

Si la source identifie un compte autorisé, la notification est émise une seule fois. La reconnaissance des robots dépend des informations fournies par la forge. Sans exclusion de compte ou de robot, les règles qui ne demandent pas d’auteur continuent à fonctionner dès le premier relevé.

Dans une MR GitLab, la veille rapproche les listes d’approbation successives et les [notifications individuelles](https://docs.gitlab.com/user/project/integrations/webhook_events/) grâce au projet, au numéro de MR et au nom de compte. Les filtres acceptent les deux libellés de chaque action, `approved` et `approval` pour un ajout, `withdrawn` et `unapproval` pour un retrait. Un retrait automatique sans auteur identifiable reste distinct. Une approbation retirée entre deux sondages peut passer inaperçue sans relais.

Sur GitLab, le suivi conserve séparément la progression des pipelines principaux et celle des pipelines enfants. Une liste vide ne fait pas recommencer la lecture des tâches de l’autre liste. Si une liste est indisponible, la collecte continue sur l’autre. La couverture reste partielle si le budget ne permet pas de terminer toutes les vérifications nécessaires au même passage.

L’heure d’une tâche tient compte de son démarrage et de sa fin quand la forge les fournit. Si une ancienne tâche vient d’échouer, sa date de création ne suffit donc plus à l’écarter de la fenêtre des 2 000 tâches. À la mise à niveau, une tâche déjà sortie de l’ancien historique et terminée avant la reprise ne provoque pas de nouvelle alerte.

Sur GitHub, après la première lecture, si la liste des exécutions passe de la tentative 1 à la tentative 3, le plugin demande aussi le résultat de la tentative 2. Il vérifie le dernier résultat de la tentative 1 si elle était encore en cours. La lecture reste partielle si le résultat intermédiaire est inaccessible ou incohérent. Le lien vers une tâche en échec peut provenir d’un sondage antérieur, dans la limite des 2 000 tâches conservées. Il doit correspondre au pipeline et à la tentative.

Une notification de retour au vert nécessite un incident retenu pour notification ou résumé. Un échec exclu, antérieur à la veille, enregistré en observation seule ou repris discrètement ne suffit pas. Le journal d’observation permet de suivre le rétablissement sans réveil.

Un échec de pipeline signalé par le relais et une réussite relevée par sondage peuvent former le même incident, et inversement. Le journal rapproche la forge, l’instance, le projet, la référence native et le processus de CI. Il traite les pipelines datés du lot dans l’ordre chronologique. Une réussite sur une autre branche ou pour un autre processus ne clôt pas l’incident. Si les deux sources ne fournissent pas les mêmes identifiants, le rapprochement reste incertain.

Sur GitLab, deux pipelines nommés « build » sur la même branche peuvent dépendre l’un d’un envoi, l’autre d’une planification ou d’un pipeline parent. Depuis la 1.0.84, la réussite du second ne clôt plus l’incident du premier. Mettez aussi à jour le relais. Pour un ancien incident nommé, le plugin vérifie le numéro du pipeline précédemment en échec avant de lui attribuer sa source. Si le pipeline n’est plus lisible, contrôlez son état sur GitLab. Une correspondance de nom seule ne permet pas de confirmer sa résolution.

Sur GitLab, un pipeline de demande de fusion peut utiliser une référence telle que `refs/merge-requests/12/head`. Le filtre accepte également le nom de la branche source lorsque la demande, le projet et le commit concordent. La référence native reste la clé de l’incident. En l’absence de preuve, par exemple pour une branche externe ou en cas de quota insuffisant, seule la référence native est utilisée. Une branche de même nom sur un autre projet ne suffit pas.

Pendant l’initialisation, les lectures de tête alternent avec la suite de l’historique. Une panne persistante de la deuxième page ne bloque donc pas toutes les nouvelles entrées. Les détails d’une contribution ou d’un pipeline modifié sont prioritaires, en alternance avec les listes les plus anciennes. Un détail non daté peut laisser une lacune de couverture au premier passage. La collecte le signale.

### Commentaires, discussions et suppressions

Choisissez **Tickets et commentaires** puis sélectionnez la famille des commentaires pour suivre les conversations. Dans une sélection personnalisée, le type `comment` couvre les commentaires, `discussion` les sujets GitHub et `reviewThread` les fils de revue GitHub. Les deux derniers types nécessitent le [relais](#configurer-le-relais-facultatif). La première lecture sert de référence. Affinez le suivi avec le filtre des actions.

| Action | Interprétation |
|---|---|
| `created`, `edited` | Ajout ou modification, même si le nombre de réponses reste constant. |
| `resolved`, `reopened` | Résolution ou réouverture d’un fil lorsque la forge fournit cette information. La disparition du champ de résolution ne rouvre pas le fil. |
| `unavailable` | Le commentaire a disparu de deux listes complètes successives. Les droits de lecture peuvent avoir changé. |
| `available` | Le même commentaire est de nouveau accessible. En cas de changement, le suivi indique directement la modification ou la résolution observée. |
| `deleted` | La forge a confirmé la suppression par une notification explicite. Choisissez cette action seule pour écarter les simples indisponibilités. |

Le plugin parcourt les listes paginées des commentaires de ticket, de revue et de commit sur GitHub. Sur GitLab, il vérifie les [notes](https://docs.gitlab.com/api/notes/) par ticket et par demande de fusion. Une note interne, confidentielle ou automatique est ignorée. L’identifiant du projet, le type de ressource et les identifiants locaux et globaux du parent doivent concorder lorsqu’ils sont fournis. Le journal des commits GitLab ne permet pas de confirmer une disparition.

Un échec de lecture annule la première absence constatée sur la liste concernée. Si le serveur ne peut plus vérifier le projet, il annule les confirmations en cours et conserve les positions de lecture. Une passe de plusieurs pages peut demander plusieurs sondages. Chaque flux conserve au plus 2 000 repères. En cas de dépassement, les modifications restent suivies dans cette fenêtre et le plugin suspend la déduction des absences. Il traite jusqu’à 300 indisponibilités par liste complète, puis reprend les suivantes. Une création suivie d’une suppression entre deux relevés peut échapper au sondage.

Une indisponibilité ne permet pas d’identifier la personne à l’origine du changement. Les exclusions d’auteurs ou de robots empêchent alors une notification. Une suppression confirmée peut apporter la précision manquante. À règle inchangée, un commentaire déjà signalé comme inaccessible ne produit pas une deuxième notification pour la même disparition.

Pour une suppression de commentaire GitHub, le suivi utilise la date de suppression fournie ou, à défaut, la date de réception par le relais. Une ancienne date d’édition ne doit pas masquer une suppression reçue après une reprise discrète. Une livraison retardée peut donc être signalée après la reprise si la date de suppression est inconnue.

### Commentaires modifiés plusieurs fois

Chaque version reçue par le relais peut correspondre à une seule lecture dans l’API. Le rapprochement compare l’instance, le projet, le canal, l’identifiant du commentaire, l’empreinte du contenu et la date native si elle est fournie. Une édition qui rétablit le texte antérieur reste visible si la version intermédiaire a été observée. La date de réception locale ne remplace pas une date native manquante pour cette comparaison.

Une édition de note GitLab peut arriver sans préciser si le fil est résolu. Si l’API montre la même édition sur un fil déjà résolu, elle complète l’information sans provoquer de seconde alerte. Deux états explicites opposés restent distincts. La correction ne déduit aucune résolution de l’identité de la personne qui a modifié la note.

À partir de la 1.0.51, rechargez DSH et le relais pour rapprocher les éditions et les publications. Un ancien relais ne distinguait pas une information de résolution absente d’un état ouvert. Les anciens journaux ne permettent pas toujours de rétablir cette distinction.

Le journal conserve jusqu’à 2 000 rapprochements en attente et les dernières empreintes de 2 000 commentaires par veille. Une édition non observée, des notifications identiques sans révision distincte ou la sortie de cette fenêtre peuvent rendre le rapprochement incertain.

### Première lecture des tâches de CI

Le nombre de listes en attente inclut les listes déjà connues à vérifier de nouveau. Pendant le premier parcours, le panneau précise combien restent à découvrir. Un échec de tâche intervenu depuis le premier sondage peut être signalé à la première lecture de la tâche, même si le pipeline n’a pas changé. Une ancienne réussite antérieure au démarrage reste silencieuse. Si la forge ne fournit aucune date permettant de départager ces cas, le diagnostic indique une couverture partielle. La lecture ultérieure de l’état courant ne permet pas de retrouver toutes les transitions intermédiaires.

### Notifications prises en charge

Les [événements GitHub](https://docs.github.com/en/webhooks/webhook-events-and-payloads) incluent les fils de revue résolus ou rouverts, les jalons, les étiquettes, les paquets et plusieurs alertes de sécurité. Les [événements GitLab](https://docs.gitlab.com/user/project/integrations/webhook_events/) incluent aussi les jalons, les notes sur extraits de code, les paramètres de fonctionnalité, les vulnérabilités et les avertissements d’expiration de jetons. Le relais authentifie les demandes, vérifie le projet, puis ignore les [alertes de sécurité et les événements d’audit](#alertes-de-sécurité-et-journal-daudit) avant toute écriture. Les listes spécialisées assurent leur suivi. Le relais exige dans tous les cas une cible de projet vérifiable. Les événements limités à un groupe ou une organisation ne garantissent pas cette identité et ne sont pas couverts.

Pour une [tâche GitLab](https://docs.gitlab.com/user/project/integrations/webhook_events/#job-events), sélectionner les événements de tâche en plus de ceux des pipelines. Le format `object_kind: build` peut omettre l’objet `project`. Le relais vérifie alors l’identifiant `project_id`, l’hôte HTTPS et le chemin canonique fournis par `repository`. La clé commune au sondage et au webhook comprend la forge, l’instance, le projet, le pipeline, la tâche et son statut. Deux tentatives d’identifiants distincts restent séparées. La date de changement de statut est prioritaire lorsqu’elle existe. Les livraisons peuvent arriver dans le désordre, et certaines tâches de déclenchement ne donnent lieu à aucune notification de tâche.

### Tickets GitLab et confidentialité du relais

Le relais est partagé au niveau du projet. Après vérification de la signature ou du jeton et du projet, il accepte un ticket ou un élément de travail uniquement si `object_attributes.confidential` vaut explicitement `false` et qu’aucun autre indicateur ne signale une restriction. Un type ou un en-tête confidentiel est prioritaire. Une livraison restreinte ou ambiguë reçoit HTTP 200 sans écriture de titre, d’empreinte ou de position. Le sondage de l’API conserve les droits du compte de la veille. Il peut donc présenter des tickets autorisés pour ce compte qui ne sont jamais passés par le relais partagé.

**Mise à niveau.** Mettez à jour le processus du relais et le plugin de chaque profil. Pour un ancien ticket normalisé sans preuve de visibilité, le relais garde la position et remplace les données par un repère neutre dans sa réponse. Le lecteur écarte aussi ces tickets s’il communique encore avec un ancien serveur. La couverture des tickets signale la lacune au passage concerné. Vérifiez la période sur GitLab, en particulier les transitions entre deux sondages. Les événements voisins restent lisibles.

La correction ne supprime pas les fichiers d’historique, les copies antérieures dans les profils et les messages déjà remis. Si un ancien relais a reçu des tickets confidentiels, vérifiez qui a accès à son journal, aux sauvegardes et aux sessions destinataires avant de rétablir leur partage.

### Vérifier la couverture d’un filtre de type

Le filtre `types` sélectionne les ressources qui doivent donner lieu à une notification. Une lecture réussie des tickets ne garantit pas la réception d’un changement apporté à une étiquette ou à un jalon du dépôt.

- Pour suivre les tickets portant une étiquette, utilisez le filtre `labels` dans la famille « Tickets ». Pour suivre les changements de l’étiquette elle-même sur GitHub, choisissez le type `label` et activez le relais. Ce type autonome n’est pas pris en charge sur GitLab.
- Le type `milestone` exige le relais sur les deux forges. Sur GitHub, les types `discussion` et `reviewThread` exigent aussi le relais dans la famille « Commentaires ». Les limites propres à cette famille restent visibles.
- Pour les demandes de fusion et les revues, utilisez `pr` ou `review` sur GitHub et `mr` ou `approvals` sur GitLab. Une approbation individuelle GitLab répond aussi au filtre `mr`. En CI, `check` concerne GitHub. Les types `pipeline` et `job` existent sur les deux forges.

Quand un type explicitement demandé exige un relais absent, la couverture reste partielle. Vérifiez la source indiquée et les événements activés sur la forge. Le relais doit être configuré pour le projet vérifié et sa lecture doit aboutir. Si la sélection mélange des types disponibles et indisponibles, les ressources compatibles continuent d’être suivies. Si aucun type demandé ne correspond, vérifiez la forge, les familles choisies et l’orthographe des filtres. Un motif comme `lab*` sélectionne l’étiquette autonome. Sans filtre ou avec `*`, les indications générales de la famille s’appliquent.

## Configurer le relais facultatif

Prévoir un processus autonome par cible sur un hôte disponible pendant le sommeil du Mac. Le [programme](../scripts/webhooks.mjs) écoute exclusivement sur `127.0.0.1`. Une passerelle HTTPS administrée par l’opérateur peut relayer les deux chemins ci-dessous. Conserver l’interface et les routes de DSH à l’écart. Ne pas enregistrer les corps ou en-têtes d’authentification dans les journaux de la passerelle.

La première lecture envoie `after=0` et la date de création de la veille dans `since`. Les livraisons reçues par le relais avant cette date restent silencieuses. La réponse rappelle `since`, la position de départ `from` et la position suivante `after`. Pour un relais plus ancien, le plugin vérifie lui-même les dates de réception de chaque page. Synchroniser les horloges du Mac et du relais. Une fois la lecture engagée, seule la position enregistrée sert à reprendre le flux. Si la rétention ne permet plus de prouver que le début est couvert, la lecture signale une lacune.

| Variable du processus | Valeur |
|---|---|
| `SUPERAGENT_HOOK_PROVIDER` | `github` ou `gitlab` |
| `SUPERAGENT_HOOK_HOST` | Nom d’hôte de la forge. Par défaut `github.com` ou `gitlab.com`. |
| `SUPERAGENT_HOOK_REPO` | Chemin canonique du dépôt, sous-groupes compris. |
| `SUPERAGENT_HOOK_PROJECT_ID` | Identifiant numérique natif du projet. |
| `SUPERAGENT_HOOK_FILE` | Fichier JSON dédié dans un répertoire privé existant sur disque local. |
| `SUPERAGENT_HOOK_SECRET` | Secret de signature de la forge, distinct des identifiants de lecture. |
| `SUPERAGENT_HOOK_TOKEN` | Jeton de lecture réservé au Mac, indépendant du secret précédent. |
| `SUPERAGENT_HOOK_PORT` | Port local, 8789 par défaut. |
| `SUPERAGENT_HOOK_CAPACITY` | Nombre d’événements conservés, 500 par défaut, de 1 à 5 000. Une livraison GitHub peut compter pour plusieurs pages de wiki. |

Dans le fichier de secrets du profil, ajouter à `repositoryRelays` une entrée par projet. La clé suit le format `forge:hôte:identifiant`, par exemple `gitlab:git.exemple.fr:123` ou `github:github.com:456`. La valeur est un objet avec `endpoint` (URL HTTPS de base, sans le suffixe /events) et `token` (jeton de lecture réservé au Mac). Ne pas y copier la clé de signature. Le panneau affiche la progression du relais dans les détails de la couverture, sans exposer l’URL ni le jeton.

Injecter les deux secrets avec le gestionnaire de secrets du processus. Chaque secret doit comporter au moins 16 caractères. Lancer `node scripts/webhooks.mjs` uniquement sur le serveur de relais prévu. Le programme n’installe aucun service.

1. Configurer la forge pour envoyer du JSON en `POST /hooks`. GitHub utilise sa [signature HMAC SHA-256](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries). Sur GitLab, privilégier la [clé de signature](https://docs.gitlab.com/user/project/integrations/webhooks/) commençant par `whsec_`. Le relais vérifie aussi l’horodatage à cinq minutes près. Une configuration GitLab historique utilise un jeton de webhook partagé et un identifiant de livraison. Avec une clé de signature configurée, le jeton historique seul ne suffit pas.
2. Restreindre `GET /events` et `HEAD /events` aux clients autorisés. Le Mac interroge le relais avec son jeton de lecture, la forge, son hôte, le chemin du dépôt, son identifiant et la position `after`. Chaque réponse fournit jusqu’à 25 événements. Enregistrer la nouvelle position avec les décisions et les notifications en attente. Une même révision peut être reçue aussi par sondage. Les deux voies fournissent une clé de rapprochement.
3. Vérifier la réaction sur un dépôt de recette. Une livraison acceptée renvoie 202 après écriture du journal, une répétition 200. Une signature invalide renvoie 401, une autre cible 403, un type non reconnu 422. La taille maximale du corps est de 1 Mio et celle de l’événement normalisé de 32 Kio. Chaque route est limitée à 300 demandes par minute. La reprise après une panne d’écriture demande une nouvelle livraison.
4. Si des événements ont expiré, le relais renvoie 410. Le plugin vérifie la cible, la position demandée, la cohérence des bornes et le nombre d’événements conservés. Il tente une seule relecture à partir du premier élément disponible. Une page vide, une position incohérente ou un ancien relais sans bornes ne permettent aucune avance. Comparez la période signalée avec les journaux de la forge.
5. Le relais attribue un identifiant à chaque journal au premier ajout. Une fois cet identifiant connu, sa disparition ou son remplacement bloque la reprise, même à position égale. Vérifiez le relais et son journal avant de rétablir le suivi. Un ancien journal sans identifiant reste vulnérable à un remplacement à compteur égal jusqu’au prochain ajout. Un verrou résiduel après arrêt brutal doit être examiné hors service avant récupération.

### Reprendre le journal après un arrêt du relais

Utilisez un dossier privé sur un disque local, avec un nom d’hôte stable et le même espace d’identifiants de processus pour tous les relais qui écrivent dans ce journal. Évitez les volumes réseau et le partage entre conteneurs isolés. Mettez à jour le relais séparément du plugin. Avant de changer de version ou de revenir à une version précédente, arrêtez les processus qui écrivent dans le journal et sauvegardez le dossier.

Depuis la version 1.0.44, chaque écriture réserve un dossier `.lock` à côté du journal. Après un arrêt brutal, la prochaine livraison valide peut reprendre le verrou si le système confirme la disparition du processus local. Le relais écarte uniquement sa copie provisoire et relit le journal publié. Renvoyez la livraison avec son identifiant et son contenu d’origine. Une réponse 202 confirme son ajout, 200 signale une répétition encore connue et 409 un identifiant réutilisé avec un autre contenu. Contrôlez les livraisons en échec sur la forge et relancez-les si nécessaire.

Un processus encore actif, un identifiant réattribué, un autre hôte, un verrou inconnu ou un ancien fichier `.lock` anonyme peut maintenir la réponse 503. Si elle persiste, arrêtez tous les processus concernés, vérifiez l’absence d’écriture et sauvegardez le dossier. Contrôlez la cible, la génération et les positions du journal. Une fois le verrou identifié comme abandonné, déplacez-le à part et redémarrez un seul relais. Gardez le journal en place. Ne restaurez jamais une copie temporaire à sa place.

### Reprendre une lecture après limitation du relais

Une réponse HTTP 429 à la lecture du journal reporte la prochaine demande de cette veille au relais. Le plugin suit le délai `Retry-After` en secondes ou sous forme de date HTTP. Sans indication exploitable, il attend une minute. Une réponse HTTP 503 avec un délai valide demande également de patienter. L’attente indiquée par le relais est plafonnée à un jour.

Le panneau indique que la lecture du relais est reportée. Le journal conserve sa position, même après rechargement du plugin. Les sondes du relais sont suspendues. Pendant ce temps, la vérification manuelle et les relevés périodiques continuent de consulter la forge si celle-ci le permet. La première vérification après l’échéance peut de nouveau récupérer les événements du relais.

### Réduire le délai de réception avec le relais

Après mise à jour du plugin et du relais à partir de la 1.0.31, autoriser aussi la méthode `HEAD` sur `/events` dans le proxy HTTPS. Conserver les en-têtes `Authorization`, `X-Superagent-Probe`, `X-Superagent-Generation` et `X-Superagent-Events`. Désactiver la mise en cache de ces réponses. Le serveur autonome conserve son écoute locale et ses clés existantes.

Un `GET` réussi annonce `X-Superagent-Probe: 1`. Le Mac peut ensuite demander si des événements attendent, avec la même cible, la dernière position enregistrée et la génération connue. Le relais authentifie la requête et répond sans corps. Seule la valeur `pending` de `X-Superagent-Events` sur une réponse 200 déclenche une collecte anticipée. La valeur `idle` ne provoque aucune lecture de la forge. Le relais réserve un quota distinct de 300 sondes par minute. Les délais de reprise annoncés pour une sonde en 429 ou 503 sont bornés entre une minute et un jour.

Le rythme du relevé habituel reste valable si le relais est ancien, inaccessible, si une permission manque ou si le journal doit être réconcilié. Une sonde ne modifie aucun curseur. L’intervalle entre deux sondes est habituellement de quinze secondes. Le délai jusqu’à l’affichage dépend également de la forge, des limites de débit, de la taille des lots, du regroupement et de la disponibilité de DSH.

Les tests de collecte dans `test/repository-events.test.mjs` utilisent des réponses simulées. Les tests du relais dans `test/repository-webhooks.test.mjs` couvrent aussi une boucle HTTP locale sur port éphémère. Ces contrôles ne valident ni la passerelle HTTPS ni les droits d’un compte réel.
