# SuperAgent pour DeepSeek Harness

SuperAgent surveille les tickets et demandes de fusion d’un dépôt et réveille la session DSH chargée de les traiter. Chaque veille a ses propres filtres, horaires et limites. Le paquet de ce fork s’appelle `dabou-dsh-superagent`.

## Démarrer en français

Installez la version publiée dans le profil que vous utilisez.

```sh
dsh plugin --profile desktop add dabou-dsh-superagent
```

SuperAgent utilise le français au premier chargement, y compris si un ancien profil déclarait une autre langue. Le guide d’installation détaille le premier réveil et sa vérification. [Installer le plugin](../SETUP.md)

```yaml
config:
  locale: fr
```

Depuis la session qui doit recevoir les notifications, vous pouvez demander les appels suivants. Remplacez les exemples de dépôt et d’auteur.

```text
watch_start({repo:"organisation/projet", allowAuthors:["mon-identifiant"], goal:"Trier les nouveaux tickets."})
watch_status()
watch_doctor({repo:"organisation/projet"})
```

## Choisir une forge et un type de veille

| Forge | Référence du dépôt | Éléments suivis |
|---|---|---|
| GitHub | `organisation/projet` | Issues et pull requests. `watch_pr_start` suit aussi les échanges de revue. |
| GitLab.com | `gitlab:groupe/sous-groupe/projet` | Issues et merge requests, notes, approbations et informations de pipeline lorsqu’elles sont disponibles. |
| Gitee | `gitee:organisation/projet` | Issues, pull requests et commentaires de revue. |

La veille ordinaire se crée avec `watch_start`. Pour recevoir uniquement les nouveaux commentaires, ajoutez `onlyNewComments:true`. Pour suivre spécifiquement les échanges d’une PR ou d’une MR, utilisez `watch_pr_start` et consultez `watch_pr_status`. Le suivi des nouveaux commits de PR est disponible sur GitHub. Les objectifs, les titres et les commentaires enregistrés gardent leur langue d’origine.

GitHub peut utiliser le compte connecté à `gh`. Les références GitLab ci-dessus utilisent l’API de GitLab.com. Pour configurer une veille GitLab, ouvrez **Réglages → Identifiants** dans le panneau, renseignez **Jeton GitLab**, puis cliquez sur **Enregistrer les identifiants**. Un champ vide conserve le jeton déjà configuré, même si vous enregistrez un autre identifiant.

Si un groupe GitLab.com porte le nom d’une instance configurée, collez l’adresse HTTPS complète. Par exemple, `https://gitlab.com/git.exemple.fr/equipe/projet` et `https://git.exemple.fr/equipe/projet` désignent deux projets distincts. En cas d’homonymie, le plugin précise l’hôte dans la référence, par exemple `gitlab://gitlab.com/git.exemple.fr/equipe/projet`. Les veilles existantes gardent leur identifiant.

Pour les tickets, `watch_ack` vérifie le projet GitHub ou GitLab avant l’écriture. Une ancienne veille dont le numéro de projet est inconnu le mémorise lors du premier acquittement vérifié. Si vous avez transféré ou remplacé un projet, contrôlez d’abord son adresse et son numéro. Une veille suspendue ou en observation seule refuse les nouveaux acquittements.

## Suivre tout un dépôt

Choisissez les événements et les conditions du suivi dans le formulaire, puis utilisez la simulation pour vérifier un cas qui doit passer et un cas à exclure. Le mode observation consigne le résultat sans appeler la session. Le mode notification attend la disponibilité de la session.

- [Couverture par forge, limites et relais](flux-depot.fr.md)
- [Consulter les pipelines, les tâches et les commentaires dans GitLab](actions-gitlab.fr.md)
- [Séparer les états de Desktop et Web lors d’une mise à niveau](migration-etat.fr.md)

## Régler les réveils

| Réglage | Valeur ou comportement |
|---|---|
| `intervalSec` | 60 secondes par défaut, réglable de 30 à 3 600 secondes |
| `activeHours` | Heure locale. Plusieurs plages acceptées, par exemple `09:00-12:00,14:00-18:00` ou `22:00-02:00` |
| `batchLimit` | Cinq éléments par lot par défaut |
| Limites de réveil | Six réveils par heure par veille et douze par session par défaut |
| Délai de répétition | Trois minutes par défaut |
| `executionMode` | `inline` utilise la session courante. `worker` associe une session d’exécution au ticket. |
| `isolated` et `workdir` | Active un worktree Git distinct. La limite par défaut est de cinq worktrees, avec recyclage après trois jours. |

Les filtres portent notamment sur les étiquettes, les auteurs et les personnes assignées. `trustedBots` permet d’autoriser certains comptes automatisés. Les demandes de réveil attendent que la session soit disponible. `watch_trace` indique comment un élément a été filtré, différé ou signalé.

## Confirmer le traitement

```text
watch_ack({repo:"organisation/projet", number:12, note:"Corrigé dans la PR #13", comment:false})
```

Cet appel marque la version traitée de l’élément et peut écrire l’étiquette sur le dépôt. Avec `comment:true`, il publie également la note. Une réouverture, un commentaire ultérieur ou une nouvelle révision peut générer un autre réveil. Pour une veille de revue, `watch_pr_ack` avance le repère du dernier commentaire traité.

Pour un lot (`numbers:"12,13,14"`), chaque acquittement est enregistré localement avant de passer au suivant. Si un numéro échoue, le lot s’arrête : en JSON, `acked` liste les succès complets et `failed.number` identifie le premier échec. Corrigez la cause, puis relancez uniquement les numéros absents de `acked`, y compris ceux qui n’ont pas encore été tentés. Avec `failed.phase: "local"`, l’envoi distant a déjà été confirmé mais la finalisation locale n’a pas abouti.

Pour suspendre la veille ordinaire, appelez `watch_stop`. Ajoutez `delete:true` si vous souhaitez supprimer sa configuration. Utilisez `watch_pr_stop` pour la veille de revue.

## Se repérer dans DSH

- La page du plugin dans la barre latérale gauche regroupe les veilles, les décisions, l’historique et les réglages. L’anneau de la barre d’état donne accès à l’état des veilles depuis la conversation.
- Le panneau de droite suit le projet de la session courante. Les vues modulaires exposent les tickets, l’exécution, la santé, la boîte d’envoi et les brouillons.
- La boîte d’envoi conserve l’ordre par ticket et réessaie les envois après un échec. La boîte de réception du Hub conserve les événements qui attendent une décision de routage.
- Le Hub répartit les événements entre les sessions configurées. `hub_route` détermine la destination, `hub_inbox` affiche les événements en attente et `sat_presets` décrit les préréglages visibles dans l’hôte. Pour une nouvelle session de répartition en français, choisissez le préréglage français dans le sélecteur de DSH.

Le nom affiché peut être réglé avec `brandName`, ou localement dans les réglages de l’onglet. Les valeurs d’acquittement `defaultAckLabel`, `defaultAckLabelGitee` et `defaultAckLabelGitlab` désignent des étiquettes réelles sur les dépôts. Choisir le français conserve ces identifiants. Gitee accepte un tiret à la place du deux-points ASCII.

## Diagnostic et intégration

`repo_here` et la création sans adresse explicite utilisent les origines Git du projet de la session. Le port SSH 22 ne détermine pas le port de l’API. Si plusieurs connexions utilisent le même nom d’hôte ou si le port SSH est personnalisé, indiquez l’adresse HTTPS complète à la création. Une origine ambiguë empêche de sélectionner une autre forge par erreur.

`watch_doctor` vérifie les accès au dépôt, l’acquittement et l’isolation. Dans un dossier d’isolation, il crée et supprime un fichier temporaire de nom unique. Il ne modifie ni les documents existants ni les dépôts distants.

Un diagnostic limité à GitLab ou Gitee utilise leurs propres connexions. Sans filtre, l’inventaire des dépôts GitHub reste disponible dans une session vide ou qui comporte une veille GitHub. Les veilles des autres sessions restent hors du diagnostic.

Depuis un checkout ou un paquet extrait, la commande suivante vérifie les composants installés et essaie de joindre le port du plugin. Adaptez le port à votre profil.

```sh
node bin/check.mjs --locale fr --port 65466
```

`watch_status({format:"json"})` fournit des données structurées. La langue modifie les explications destinées à être lues. Les noms d’outils, les clés JSON, les valeurs techniques et les étiquettes configurées restent utilisables par les intégrations. [Contrat des outils](contrat-json.fr.md)

La route GitHub accepte les opérations d’écriture avec `confirm:true`. Les identifiants sont gérés par le plugin. Lors d’une intervention au nom d’un utilisateur, convenez avec lui des actions à publier sur le dépôt et du texte du commentaire.

### Lire toutes les veilles d’une session

Depuis une session identifiée par DSH, utilisez `watch_status()` pour les tickets et les dépôts, puis `watch_pr_status()` pour les demandes de fusion. Les réponses courtes gardent leur présentation habituelle. Si le texte dépasse la limite de rendu de DSH, par défaut 8 192 caractères Unicode, reprenez la commande proposée en fin de réponse.

Pour une intégration, commencez par `watch_status({format:"json"})` ou `watch_pr_status({format:"json"})`. Sans objet `page`, la lecture est terminée. Si `page.nextCursor` contient une chaîne, transmettez-la telle quelle au même outil. Par exemple, pour les tickets et les dépôts, si `page` désigne l’objet de la dernière réponse, appelez `watch_status({format:"json", cursor:page.nextCursor})`. Continuez jusqu’à ce que `page.nextCursor` vaille `null`.

- `page.offset` indique la position dans la liste des veilles, suivies des vues partagées en lecture seule. `page.totalWatchers` et `page.totalShared` donnent les deux effectifs.
- Lorsque `page.detailOffset` est présent, même à zéro, `watchers[0]` décrit une partie de la même veille. Regroupez les notifications puis les décisions dans l’ordre des pages. Une veille de dépôt montre au plus les 12 notifications non lues les plus anciennes et les 12 décisions les plus récentes. Pour une demande de fusion, réunissez les entrées de `seenComments` par numéro.
- Si une entrée est trop longue pour une page, concaténez les valeurs de `page.fragment` dans l’ordre, puis décodez le JSON obtenu.

Le curseur appartient à la session, à l’outil et au format choisis. Si les droits ou la liste changent et que la reprise est refusée, abandonnez les résultats partiels et recommencez sans curseur. Sans session identifiée, aucune veille n’est communiquée. Attendez d’avoir identifié la cible complète avant toute intervention. La route HTTP du panneau garde son fonctionnement habituel.

## Recevoir un premier réveil

### Vérifier le chargement du plugin

Dans les réglages de la page du plugin, consultez la source GitHub et ses droits. Pour un compte utilisé par l’intermédiaire de `gh`, vérifiez la disponibilité du binaire et la connexion de ce compte. Si la détection reste en attente, actualisez la vue puis consultez le diagnostic.

### Ajouter une veille

Dans la page des déclencheurs, saisissez `owner/name`, choisissez un intervalle de 300 secondes pour cet essai et activez le mode observation. Ajoutez la veille à la session souhaitée. Un avertissement sur les droits d’écriture permet encore de tester la lecture. Vérifiez le nom du dépôt et ses fonctionnalités s’il est archivé ou si ses issues sont désactivées.

### Observer la première vérification

Dans la vue d’ensemble, repérez le titre de la session, l’intervalle et la date du dernier sondage. Les indications de lecture seule et de fork précisent le contexte du dépôt. Après l’intervalle suivant, la date du dernier sondage doit progresser. Si elle reste bloquée, consultez le diagnostic.

### Produire une nouvelle activité

Utilisez un dépôt de test. Faites ajouter un commentaire à une issue ou ouvrez une issue depuis un compte accepté par les filtres. En mode observation, le plugin enregistre la décision et laisse la conversation au repos.

### Lire la décision

Dans l’onglet des décisions, retrouvez le dépôt, le numéro du ticket, son titre, la session et le résultat d’observation. Les compteurs de motifs indiquent, par exemple, une étiquette absente, un robot exclu, une demande en brouillon ou un élément fermé. Cliquez sur un motif pour filtrer les résultats, puis cliquez à nouveau pour revenir à la liste. Une vue encore vide peut simplement signifier que le prochain sondage est à venir.

### Autoriser un réveil

Ouvrez les paramètres de la veille, désactivez le mode observation et enregistrez. Provoquez un nouvel événement correspondant aux filtres puis laissez la session devenir disponible. Le message indique le dépôt, l’élément concerné, la raison de sa sélection et le résultat attendu. Le commentaire le plus récent, une demande de fusion liée ou un avertissement de lecture seule peuvent aider à décider de la suite.

### Confirmer le traitement

Quand le travail est terminé, marquez l’élément traité.

```text
watch_ack({ repo: "owner/name", number: 123 })
```

Vérifiez l’étiquette dans la forge. Le repère enregistré correspond à la version traitée. Une nouvelle intervention sur cet élément peut réveiller la session ultérieurement.

## Documentation

- [Installation guidée et premier réveil](../SETUP.md)
- [Exemple de message de réveil](exemple-reveil.fr.md)
- [Contrôles à effectuer dans DSH](verification-dsh.fr.md)
- [Contrat JSON et stabilité des champs](contrat-json.fr.md)
- [Instructions de l’agent GitHub](../skills/dsh-session-superagent-github/SKILL.md)
- [Base de connaissances par sujet](kb/README.md)
- [Historique des versions du fork](HISTORIQUE.md)
- [Dépôt du fork](https://github.com/franckbouda/dsh-session-superagent) et [projet d’origine](https://github.com/MYCF711/dsh-session-superagent)

Le projet est distribué sous [licence MIT](../LICENSE).
