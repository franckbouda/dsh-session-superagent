# SuperAgent 0.9 — Les changements visibles dans le panneau et les réveils

> Plus de soixante versions se sont succédé entre 0.8.38 et 0.9.0. Cette note historique présente les changements que vous pouviez observer en ouvrant le panneau ou en recevant un réveil. Le journal détaille chaque version et la base de connaissances explique les choix techniques. [Journal des versions](../CHANGELOG.md) · [Base de connaissances](kb/README.fr.md)

## 1. Moins de requêtes et une reprise plus fiable

| Avant | À partir de la version 0.9 |
|---|---|
| Chaque interrogation téléchargeait toute la liste des issues. | Si la liste est identique, GitHub répond `304`. Avec une requête authentifiée, cette réponse préserve le quota principal. [Requêtes conditionnelles](kb/github-conditional-requests.fr.md) |
| Les veilles programmées au même moment interrogeaient l’API simultanément. | Le premier appel de chaque veille est légèrement décalé pour répartir la charge. [Décalage des interrogations](kb/polling-jitter.fr.md) |
| L’intervalle restait fixe quand le quota était presque épuisé. | S’il reste moins de 500 requêtes, la veille attend la remise à zéro du quota. Le panneau en indique la raison. [Adaptation au quota](kb/rate-limit-adaptive.fr.md) |
| Les tentatives se poursuivaient après une limitation par GitHub. | La veille utilise le délai fourni par `Retry-After`, avec un plafond local d’une heure. [Limitation secondaire](kb/rate-limit-secondary.fr.md) |
| Un fichier d’état endommagé faisait disparaître les veilles. | SuperAgent restaure automatiquement la sauvegarde `.bak` et garde le fichier endommagé pour le diagnostic. [Récupération de l’état](kb/state-crash-safety.fr.md) |
| Le panneau retéléchargeait tout l’état toutes les cinq secondes. | L’API du plugin utilise un `ETag` et peut répondre `304` si l’état est identique. [Requêtes du panneau](kb/etag-on-our-own-api.fr.md) |
| GitHub recevait des requêtes même en dehors des heures actives. | SuperAgent vérifie les plages horaires avant toute lecture. Les requêtes nocturnes deviennent exceptionnelles. [Plages actives](kb/active-hours-before-fetch.fr.md) |
| Une fois le plafond horaire atteint, seul le nombre d’éléments en attente était affiché. | Le panneau indique aussi le délai, par exemple « Prochain réveil possible dans environ 43 minutes ». [Temps d’attente](kb/wake-cap-wait-visibility.fr.md) |
| La rétention des copies de travail isolées dépendait uniquement de leur âge. Des centaines pouvaient s’accumuler. | En plus de la limite d’âge, SuperAgent conserve au maximum cinq copies par défaut. [Nombre de copies de travail](kb/worktree-count-cap.fr.md) |
| Une erreur apparaissait sous sa forme brute en anglais. | Le serveur classe les douze cas recensés et le panneau explique également l’erreur `Failed to fetch`. [Messages d’erreur](kb/humanize-errors.fr.md) |

## 2. Les réveils précisent le travail à faire

Le réveil, qui contenait auparavant une liste d’éléments, donne aussi les renseignements suivants.

- **Dernier commentaire.** Vous voyez son auteur. Le message indique si la session a elle-même commenté au passage précédent, ce qui aide à savoir si une autre personne a pris le relais.
- **PR déjà ouverte.** Son numéro et son état apparaissent pour éviter de refaire le travail. La PR peut être en cours, en brouillon, en conflit, en attente de revue ou en échec de CI.
- **Élément rouvert.** Le réveil signale la réouverture pour permettre de réexaminer une décision de classement.
- **Attribution et ancienneté.** Les mentions telles que « Sans responsable » ou « En attente depuis 62 jours » rendent les éléments délaissés visibles.
- **Critères de sélection.** Le réveil donne le nombre total de changements, explique comment les premiers éléments ont été choisis et précise lesquels ont été écartés.
- **Critères de fin.** Vous pouvez vérifier ce qui a changé, comment le résultat a été contrôlé et où publier le compte rendu.

## 3. Ce que vous pouvez consulter dans le panneau

- Ouvrez le détail du compteur des éléments écartés pour comprendre, par exemple, pourquoi l’ajout d’un label n’a déclenché aucun réveil.
- Filtrez les dépôts en cliquant sur les indicateurs de lecture seule, d’archivage, de désactivation des issues, de fork ou de dépôt privé.
- Consultez le nombre et la taille des copies de travail isolées. Vous pouvez ajuster leur durée de conservation.
- Le tableau de triage distingue les faits des appréciations de SuperAgent et précise quels critères sont activés par défaut.
- Dans **Réglages → Version et mises à jour**, utilisez **Copier le diagnostic** pour joindre à un signalement un résumé expurgé des données sensibles.
- À la première ouverture, un guide présente les trois étapes de démarrage. Si une veille existe déjà et attend son premier réveil, le panneau l’indique et propose de lancer une interrogation immédiate.

## 4. Sécurité

- Sous Windows, `chmod 0600` ne limitait pas effectivement l’accès au fichier de secrets. SuperAgent applique une liste de contrôle d’accès (ACL) réservée à l’utilisateur courant. [Permissions Windows](kb/windows-secrets-perms.fr.md)
- Le panneau affiche les permissions du jeton. Lorsqu’il détecte une permission étendue et inutile, par exemple `delete:packages`, il suggère un jeton à permissions fines.

## 5. Vérifier la mise à jour 0.9.0

Pour cette version, la mise à jour du serveur prenait effet après le redémarrage de l’hôte DSH. Ces deux requêtes locales permettent de lire les en-têtes HTTP et la version du serveur en cours.

```bash
curl --fail --silent --show-error --dump-header - --output /dev/null http://127.0.0.1:65466/session-superagent/state
curl --fail --silent --show-error http://127.0.0.1:65466/session-superagent/state | jq -r '.serverVersion'
# Pour cette publication historique, le résultat attendu était un en-tête ETag et la version 0.9.0.
```

Si `serverVersion` indiquait toujours la version précédente après l’installation de la mise à jour, le serveur chargeait encore l’ancien code. Un redémarrage de l’hôte suffisait.
