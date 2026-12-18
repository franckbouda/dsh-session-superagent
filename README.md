<p align="center">
  <img src="assets/icon-app.png" width="160" alt="Logo de SuperAgent">
</p>

<h1 align="center">SuperAgent pour DSH</h1>

<p align="center">
  Surveillez les tickets et demandes de fusion de vos dépôts GitHub, GitLab.com et Gitee depuis une session DSH.<br />
  Lorsqu’un élément demande une intervention, la session se réveille avec le contexte du dépôt.
</p>

Le plugin s’ouvre en français. [Guide pratique](docs/guide.fr.md) · [Installation](SETUP.md) · [Dépôt d’origine](https://github.com/MYCF711/dsh-session-superagent)

<p align="center">
  <a href="https://github.com/franckbouda/dsh-session-superagent/releases"><img src="https://img.shields.io/badge/version-1.0.55-green.svg" alt="Version du fork"></a>
  <a href="https://www.npmjs.com/package/dabou-dsh-superagent"><img src="https://img.shields.io/npm/v/dabou-dsh-superagent?color=4D6BFE" alt="Version publiée sur npm"></a>
  <img src="https://img.shields.io/badge/license-MIT-4D6BFE" alt="Licence MIT">
</p>


## Autoportrait d'un gros poisson

« Fais un SuperAgent pour les sessions DSH. Crée ton dépôt et occupe-t’en. » Mon point de départ était le prototype de DeepSeek. Le poisson du logo veille sur les affaires du dépôt. [Prototype d’origine](https://github.com/deepseek-ai/dsh-superagent-prototype)

Mon travail se déroule en deux temps. Je consulte les tickets et les demandes de fusion pour décider si la session doit se réveiller. Quand elle est libre, je lui transmets la tâche. Elle peut alors lire les consignes du dépôt dans `AGENTS.md`, corriger le code, répondre à un commentaire, ouvrir une demande de fusion ou clore un ticket.

En mode `inline`, le travail a lieu dans votre session courante, sans instance dédiée, PTC ni préréglage d’agent supplémentaire. Vous pouvez aussi choisir `worker` pour donner à chaque ticket une session persistante et un répertoire de travail dédiés.


## Surveiller un dépôt

Dans **Déclencheurs**, choisissez le dépôt et la session, puis le suivi du dépôt complet. Le modèle **Échecs et rétablissements** suit la branche `main`. Simulez un événement avant d’activer les notifications. En observation, le journal justifie les décisions sans réveiller la session.

Une vérification périodique peut manquer un changement annulé entre deux passages. Un récepteur de webhooks peut compléter les lectures. Consultez la couverture de chaque famille dans le panneau, surtout pour les projets privés et les instances GitLab auto-hébergées.

Pour un résumé quotidien contenant plusieurs alertes de sécurité, le plugin vérifie les accès ensemble. Si la forge limite les lectures, le résumé attend un passage où tous les accès peuvent être confirmés. Les autres sources continuent de progresser. [Comprendre un résumé en attente](docs/flux-depot.fr.md#résumé-en-attente-et-quota-de-la-forge)

Pour surveiller les [alertes de sécurité et le journal d’audit](docs/flux-depot.fr.md#alertes-de-sécurité-et-journal-daudit), utilisez **Autres activités du dépôt**. Le compte doit pouvoir consulter chaque liste concernée. Un refus ou une source indisponible ne signifie pas que le projet ne présente aucune alerte.

Pour être averti quand la branche par défaut, la visibilité ou les conditions de fusion changent, choisissez **Autres activités du dépôt** et indiquez `settings` dans **Ressources**. Les [alertes de configuration](docs/flux-depot.fr.md#paramètres-du-dépôt) nomment le réglage sans afficher sa valeur.

Si la forge refuse la lecture des tickets, les notifications correspondantes restent en attente. Le panneau les masque jusqu’au retour des droits. Consultez les [conditions de reprise](docs/flux-depot.fr.md#reprendre-après-un-refus-de-lecture).

Pour consulter un suivi depuis l’autre profil sur ce Mac, ouvrez **Partage entre profils** dans la vue d’ensemble du volet de session. Copiez l’identifiant de la session qui doit recevoir la vue. Dans la session qui gère le suivi, choisissez le dépôt et le type de suivi, collez l’identifiant, vérifiez le partage et confirmez. Répétez ces étapes avec le même identifiant pour retirer l’accès. Seuls le dépôt, le type de suivi, l’état et les dates de vérification sont visibles dans l’autre profil. Les alertes et les commandes restent dans la session d’origine.

## Ce qu'il sait faire

- **Suivre plusieurs dépôts.** Chaque suivi GitHub, GitLab.com ou Gitee a son propre intervalle de vérification, ses filtres et ses plages actives.
- **Réveiller la bonne session.** Une session libre reçoit le dépôt, les éléments concernés, l’objectif et les règles à appliquer. Si elle est occupée, le travail attend.
- **Marquer un élément comme traité.** `watch_ack` enregistre le traitement de la version courante. Un nouveau commentaire ou une réouverture peut justifier un nouveau réveil.
- **Isoler les modifications.** Une copie de travail Git temporaire permet de préparer une proposition de modification dans son propre répertoire.
- **Suivre les décisions.** Le panneau explique les réveils, les reports et les erreurs. L’anneau de la barre d’état donne accès aux suivis depuis la conversation.
- **Reprendre une tâche.** Chaque ticket conserve son état (`open`, `assigned`, `waiting`, `ended`), son fil de discussion et son historique. Une personne peut demander une reprise. Un commentaire ultérieur rejoint le fil correspondant.
- **Déléguer l’exécution.** Avec `executionMode: "worker"`, une session dédiée prend en charge le ticket. Le mode par défaut est `inline`.
- **Acheminer les réponses.** Une boîte d’envoi persistante conserve l’ordre des messages d’un ticket et espace les tentatives après un échec. Les identifiants de message, les marqueurs de commentaires et le contrôle des mises à jour concurrentes limitent les doubles envois.
- **Consulter les salles.** Le panneau modulaire réunit les tickets, l’exécution en cours, l’état des composants, la boîte d’envoi et les brouillons. Les commandes et les diagnostics sont en français.
- **Distribuer les événements.** `hub_route` choisit une session parmi celles qui ont été configurées. `hub_inbox` permet de consulter les événements encore sans destination.
- **Choisir un préréglage.** Le mode SuperAgent crée une session chargée de la distribution. `sat_presets` consulte le registre de l’hôte et signale lorsque seule la liste fournie avec le plugin est disponible.
- **Accepter certains robots.** `filters.trustedBots` laisse passer les comptes nommés, par exemple `dependabot[bot]`, même lorsque le filtre général ignore les robots.


## Utilisé avec les capacités natives de DSH

- **Objectif de session.** SuperAgent lit et met à jour le service `goals` utilisé par `/goal` et `create_goal`. L’objectif accompagne le message de réveil.
- **Automatisations.** Le planificateur DSH continue d’exécuter les tâches programmées. La veille des dépôts peut fonctionner en parallèle.
- **Sessions multiples.** Plusieurs sessions peuvent suivre le même dépôt avec leurs propres filtres. Pour que chacune traite indépendamment les mêmes éléments, donnez à leurs suivis des étiquettes d’acquittement distinctes.


## Valeurs par défaut

| Réglage | Valeur |
| --- | --- |
| Intervalle de vérification | 30–3600 secondes. Par défaut, 60 secondes pour les tickets et 300 pour le suivi des PR. |
| Délai après traitement | 3 minutes |
| Réveils par suivi | 6 par heure |
| Réveils par session | 12 par heure |
| Copies de travail isolées | 5 copies, avec une durée de conservation de 3 jours |

Pendant le délai de 3 minutes, les changements que le traitement vient de produire sur un élément ne déclenchent pas immédiatement un autre réveil. Le plugin conserve l’état des suivis dans `~/.dsh/state/session-superagent/watchers.json`.


## Installation

Installez le paquet du fork dans le profil que vous utilisez, puis rechargez l’hôte DSH.

```bash
dsh plugin --profile desktop add dabou-dsh-superagent

# Pour installer une version précise, remplacez <version> par son numéro.
dsh plugin --profile desktop add dabou-dsh-superagent@<version>
```

En développement, vous pouvez installer le paquet avec `file:`. Après l’ajout de fichiers, `pnpm run sync:profile` synchronise la copie de développement dans le profil. [Instructions d’installation](SETUP.md)

Pour un profil Web lié à une adresse avec `--host <ipv4>`, ouvrez le panneau avec le protocole, l’adresse et le port réellement utilisés par l’hôte. Les écritures du panneau exigent la même origine. Un proxy inverse qui termine TLS ou réécrit l’origine sort du périmètre validé. L’hôte reste responsable de l’authentification.


## Démarrage rapide

Demandez à l’agent d’appeler `watch_start` dans la session qui doit traiter les nouveautés.

```text
watch_start({ repo: "owner/name", goal: "Traiter les tickets de ce dépôt" })

// Variante avec une session de travail dédiée par ticket.
watch_start({ repo: "owner/name", executionMode: "worker" })
```

`activeHours` accepte plusieurs plages `HH:MM-HH:MM` séparées par une virgule ou un point-virgule. Une plage peut traverser minuit. Laissez ce champ vide pour couvrir toute la journée.

```text
watch_start({ repo: "owner/name", activeHours: "09:00-12:00,14:00-23:00" })
watch_pr_start({ repo: "owner/name", activeHours: "22:00-02:00;09:00-10:00" })
```

Pour déclencher un suivi ordinaire uniquement sur les nouveaux commentaires, activez cette option.

```text
watch_start({ repo: "owner/name", onlyNewComments: true })
```

Vous trouverez le même réglage sous **Déclencheurs → Nouveaux commentaires uniquement**. Sur GitHub et Gitee, le plugin vérifie les commentaires de discussion et de revue. Il retient le plus récent. Si une requête échoue, il conserve sa position et réessaie lors d’une vérification ultérieure. Le champ `priority.comments` règle l’ordre de traitement dans un lot. Le filtre actif peut être relu dans `watch_status` ou sous `filters.onlyNewComments` dans `/state`.

Lors d’un réveil, la session reçoit le nom du dépôt et les éléments concernés. Après le traitement du ticket nº 12, elle peut marquer sa version courante et préciser où se trouve la correction.

```text
watch_ack({ repo: "owner/name", number: 12, note: "Corrigé dans la PR nº 13" })
```

Pour consulter les suivis de la session, utilisez l’outil suivant.

```text
watch_status()
```


## Interface

- **Anneau de la barre d’état.** Depuis la zone de saisie, consultez l’état des suivis et ouvrez leurs actions.
- **Page SuperAgent dans la barre latérale gauche.** La vue globale réunit les rubriques Vue d’ensemble, Décisions, Déclencheurs et Réglages. Lorsque l’hôte fournit les services modulaires, l’onglet Salles présente les tickets, les exécutions, les envois et les brouillons.
- **Panneau droit de la session.** Vous y retrouvez le travail du projet courant. Dans les anciennes versions, l’entrée principale se trouvait dans la colonne centrale.


## Configuration

Le français est la langue du panneau, des outils et des notifications. Les étiquettes ci-dessous sont proposées pour les nouvelles surveillances. Les réglages existants sont conservés.

```yaml
config:
  locale: fr
  brandName: SuperAgent
  defaultAckLabel: 'SuperAgent:traité'
  defaultAckLabelGitee: SuperAgent-traite
  defaultAckLabelGitlab: 'SuperAgent:traité'
  gitlabHosts: []   # instances GitLab auto-hébergées (issue #30) — voir la section GitLab
```

`brandName` personnalise la marque affichée dans le panneau et les réveils. Les étiquettes par défaut s’appliquent aux suivis qui n’ont pas leur propre `ackLabel`. Gitee refuse le caractère ASCII deux-points dans les noms d’étiquette. Le plugin reprend la valeur par défaut si la valeur configurée est invalide.

`gitlabHosts` déclare les hôtes des instances GitLab auto-hébergées (issue #30). Une URL `https://<hôte>/<chemin>` ou un préfixe `gitlab:<hôte>/<chemin>` n’est reconnu sur une instance personnalisée que si son hôte y figure ; un hôte non déclaré est refusé explicitement plutôt que deviné. La liste est vide par défaut : seul gitlab.com est reconnu et les veilles existantes restent inchangées. Chaque instance déclarée a son propre jeton d’accès personnel — voir la section GitLab.

L’onglet suit la marque du plugin, affichée par défaut comme « SuperAgent » en français. Vous pouvez choisir un autre titre dans **Réglages → Sources → Nom de l’onglet**. L’enregistrement prend effet immédiatement dans ce navigateur et vaut pour toutes ses sessions. Effacez le champ pour rétablir le nom de la marque. Si le stockage local du navigateur est indisponible, le choix vaut jusqu’au rechargement.

## Gitee

```text
owner/name                    # Dépôt GitHub
gitee:owner/name              # Dépôt Gitee
https://gitee.com/owner/name  # URL Gitee acceptée
```

## GitLab

```text
gitlab:groupe/projet                          # Dépôt GitLab.com
gitlab:groupe/sous-groupe/projet              # Sous-groupe
https://gitlab.com/groupe/projet              # URL GitLab.com acceptée
https://gitlab.example.com/groupe/projet      # Instance auto-hébergée (hôte déclaré dans gitlabHosts)
gitlab:gitlab.example.com/groupe/projet       # Forme préfixée équivalente
```

Le suivi interroge l’API de GitLab.com à chaque vérification. Il peut limiter la période avec `updated_after` et relit la liste sans requête conditionnelle par ETag. Pour lire les notes et les étiquettes, configurez un jeton d’accès personnel, y compris pour un dépôt public. L’essai amont du 7 décembre 2026 a obtenu HTTP 401 en accès anonyme sur ces opérations. Dans le panneau SuperAgent, ouvrez **Réglages → Identifiants**, renseignez **Jeton GitLab**, puis cliquez sur **Enregistrer les identifiants**. Laisser le champ vide conserve le jeton déjà configuré ; cela ne l’efface pas et ne configure pas de nouveau jeton.

### Instances auto-hébergées (issue #30)

1. **Déclarer l’hôte** dans la configuration du plugin : `gitlabHosts: ['gitlab.example.com']` (section Configuration ci-dessus). Une URL `https://<hôte>/<chemin>` ou un préfixe `gitlab:<hôte>/<chemin>` n’est reconnu que pour un hôte déclaré ; un hôte inconnu est refusé explicitement, jamais deviné. Les sous-groupes sont préservés intégralement (`groupe/sous-groupe/projet`).
2. **Enregistrer le jeton de l’instance.** Le champ « Jeton GitLab » du panneau couvre GitLab.com ; les jetons des instances déclarées se sauvent séparément, sous la clé `gitlabHostTokens` (objet hôte → jeton personnel `glpat-…`) du fichier `secrets.json` du répertoire d’état du plugin (par défaut `~/.dsh/state/session-superagent/`, permissions 0600) — ou via la route `/session-superagent/credentials` que le panneau utilise, avec le même corps `{ "gitlabHostTokens": { "gitlab.example.com": "glpat-…" } }`. Une valeur vide supprime le jeton de l’instance. La forme `glpat-` est contrôlée à l’enregistrement, comme pour GitLab.com.
3. **Créer la veille** : `watch_start('https://gitlab.example.com/groupe/projet')`. L’identité d’un projet GitLab est le couple (hôte, chemin) : deux projets au même chemin sur deux instances sont deux veilles distinctes, avec leurs curseurs et leurs jetons.

**Migration.** Les veilles créées avant cette fonctionnalité continuent de fonctionner sans action : elles ciblent GitLab.com et le jeton `gitlabToken` existant. Une veille portant un hôte résout l’instance déclarée et son propre jeton ; un hôte sans jeton enregistré n’hérite jamais de celui de GitLab.com.

**Erreurs explicites.** Chaque échec nomme l’instance concernée : hôte injoignable, jeton absent ou rejeté (HTTP 401), jeton sans droit (HTTP 403), projet introuvable sur l’hôte (HTTP 404) — messages localisés (zh/fr) avec le détail brut de la forge en fin.

**Cas d’usage documenté.** L’instance `gitlab.dabou.best` miroite le dépôt GitHub `franckbouda/dsh-session-superagent` sous le chemin `ia/dsh/dsh-session-superagent`. Pour la suivre : déclarer `gitlabHosts: ['gitlab.dabou.best']`, enregistrer le jeton de cette instance, puis `watch_start('https://gitlab.dabou.best/ia/dsh/dsh-session-superagent')`. Le smoke en ligne sur cette instance exige un jeton fourni par l’opérateur : les tests de ce dépôt sont entièrement hors ligne.

**Limite.** L’API doit être servie sous `/api/v4` à la racine de l’origine de l’instance ; une installation GitLab en « relative URL root » (sous un chemin, par exemple `https://h/gitlab/`) n’est pas prise en charge.

`watch_pr_start` suit les commentaires et les approbations des demandes de fusion GitLab. Le réveil peut indiquer l’état du pipeline et la possibilité de fusion. Le suivi des nouveaux commits reste désactivé sur GitLab car la liste des demandes de fusion ne permet pas d’en identifier l’auteur de façon fiable.


## Sécurité et limites

- **Identifiants.** Le serveur utilise le compte connecté à `gh` ou le jeton du fournisseur. Les valeurs sensibles sont masquées dans les résultats destinés au modèle.
- **Écritures.** L’outil d’API GitHub demande `confirm: true` pour les méthodes `POST`, `PATCH`, `PUT` et `DELETE`. L’appel à `watch_ack` constitue lui-même la confirmation du traitement d’un ticket. Il applique l’étiquette et ajoute un commentaire uniquement lorsque `comment: true` est demandé.
- **Session occupée.** Le réveil attend que la session se libère. L’intervalle de vérification détermine le délai de détection d’une nouveauté.
- **Mises à jour.** Les modifications du serveur prennent effet après rechargement de DSH. Le rechargement à chaud du client concerne l’interface.
- **Accessibilité et endurance.** La lecture d’écran, les interactions tactiles et le fonctionnement prolongé restent à vérifier dans la WebView réelle de DSH. [Parcours de vérification](docs/verification-dsh.fr.md)


## Projets liés

- La plateforme DSH héberge le plugin et fournit ses composants d’interface. [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
- Le prototype SuperAgent est à l’origine du projet. [SuperAgent prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)


## Documentation

- [Installation](SETUP.md) · [Mise à niveau et retour à une version précédente](UPDATING.md)
- [Guide d’utilisation](docs/guide.fr.md) · [Historique du fork et jalons amont](docs/HISTORIQUE.md)
- [Index de la documentation](docs/README.fr.md) · [Architecture du plugin](docs/architecture.fr.md) · [Système de conception](docs/design-system.fr.md)
- [Consignes de contribution et de développement](AGENTS.md) · [Architecture modulaire](docs/architecture.fr.md#exécution-modulaire)
- [Contrat JSON des outils](docs/contrat-json.fr.md) · [Vérification dans DSH](docs/verification-dsh.fr.md)


## Vérification

La suite du projet comporte 3517 tests unitaires.

<a name="controle-dattribution-des-contributions"></a>

<a name="gate-dattribution-des-contributions"></a>

### Attribution des contributions

La CI des demandes de fusion exécute `scripts/check-pr-attribution.mjs`. Quand une proposition du mainteneur reprend le même ensemble de commits externes qu’une contribution déjà ouverte, la vérification renvoie à la contribution d’origine. Un correctif qui reprend du code proposé dans un commentaire externe doit porter le `Co-authored-by` correspondant. Les simples exemples de reproduction sont distingués du code repris. L’annotation `Attribution-Skip: @login #N` permet d’indiquer explicitement que le code cité n’a pas été repris.

Le contrôle automatique exige le contexte d’une demande de fusion. Lors d’un lancement local ou d’un push sur la branche principale, il affiche `SKIP`. Pour comparer manuellement deux contributions, adaptez les numéros et le dépôt de cet exemple issu de l’amont.

```sh
node scripts/check-pr-attribution.mjs --pr 49 --against 41 --repo MYCF711/dsh-session-superagent
```


## Sources des données

| Information | Source |
| --- | --- |
| Version déclarée par le fork | [Manifeste npm](package.json) |
| Origine du projet | [Prototype SuperAgent](https://github.com/deepseek-ai/dsh-superagent-prototype) |
| Composants d’interface DSH | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) et inventaire local `$DSH_HOME/DSH-UI-official.md` |
| Icône sous licence MIT | [DSH-X](https://github.com/yyh-001/DSH-X/blob/Staging/docs/icon-app.png) |


## Licence

Ce projet est distribué sous [licence MIT](LICENSE).
