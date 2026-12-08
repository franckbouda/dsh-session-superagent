# Éviter de retélécharger les issues inchangées

## Source

GitHub recommande les webhooks lorsque l’intégration le permet. Pour une interrogation périodique, GitHub conseille une cadence régulière, des requêtes conditionnelles authentifiées et le respect de l’intervalle minimal annoncé dans `x-poll-interval`, si cet en-tête est fourni. Référence consultée par les mainteneurs le 2 novembre 2026. <https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api>

## Fonctionnement

La première réponse `200` contient les données et un `ETag`. Le client transmet cet identifiant dans l’en-tête `If-None-Match` de la requête suivante. Si les données sont identiques, le serveur répond `304 Not Modified`, sans corps. Chez GitHub, une requête conditionnelle correctement authentifiée qui reçoit ce statut préserve le quota principal.

## Application à SuperAgent

Une veille interroge un dépôt toutes les N secondes. Dans la version étudiée, elle pouvait retélécharger vingt issues à chaque passage, même quand aucune n’avait changé.

- Enregistrer l’`etag` de chaque veille.
- Ajouter `-H 'If-None-Match: <etag>'` à la requête du cycle suivant.
- Traiter `304` comme un passage sans changement. Aucune analyse JSON ni erreur à enregistrer, et le délai de reprise reste inchangé.

## Mise en œuvre

La version 0.8.51 a introduit `parseGhInclude` pour séparer la ligne de statut, les en-têtes et le corps renvoyés par `gh api --include`. Le parseur, alors associé à `lib/watch.js`, se trouve dans `lib/gh-format.js`. Les tests couvrent une réponse `200`, une réponse `304` et une sortie contenant seulement le corps. La boucle de `lib/index.js` utilise également `x-poll-interval` pour espacer les requêtes.
