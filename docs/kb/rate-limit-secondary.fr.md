# Respecter le délai Retry-After de GitHub

## Source

GitHub documente les limites principales et secondaires de l’API REST. Les mainteneurs ont également vu `Retry-After` dans la liste `Access-Control-Expose-Headers` de réponses renvoyées par `gh api --include`, y compris un `404`. Cette liste indique qu’un client peut lire l’en-tête lorsqu’il est présent. <https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api>

## Fonctionnement

- Le **quota principal** est mesuré sur une fenêtre donnée. Le quota `core` de l’environnement testé était de 5 000 appels par heure. Son solde et son renouvellement sont indiqués par `X-RateLimit-Remaining` et `X-RateLimit-Reset`.
- Une **limitation secondaire** peut se déclencher en cas de pic de trafic ou d’appels simultanés. GitHub répond alors `403` ou `429` et peut fournir `Retry-After: <secondes>`. Cet en-tête indique combien de temps attendre avant de réessayer.

## Application à SuperAgent

Le seuil de 500 appels restants annonçait l’approche du quota principal. Une limitation secondaire peut survenir sans avertissement. Le chemin de traitement des échecs examine donc la réponse avant de programmer une nouvelle tentative.

- Si `Retry-After` contient un délai positif exploitable, cette version attend la durée indiquée, plafonnée localement à une heure. `lastDeferred` permet au panneau d’afficher le motif et la durée. Ce plafond local peut écourter une attente demandée par GitHub au-delà d’une heure.
- En l’absence de valeur exploitable, cette version reprend son délai exponentiel. GitHub indique aussi de tenir compte du solde principal s’il est nul et, à défaut d’autre indication pour une limitation secondaire, d’attendre au moins une minute.

## Mise en œuvre

En 0.8.54, `parseGhInclude` a commencé à lire `retry-after`. `retryAfterMs` calcule la durée retenue par le traitement des erreurs dans `lib/index.js`. Les tests couvrent des en-têtes de réponse `403`, un délai ordinaire, zéro, du texte non numérique et une valeur supérieure à une heure.

## Note historique sur un échec intermittent des tests

L’équipe avait vu deux échecs de la suite concurrente. Dix exécutions supplémentaires ont réussi après deux séries de quatre et six passages réussis. Les deux échecs coïncidaient avec la réécriture des fichiers de version pendant leur lecture par les tests. Les mainteneurs ont attribué ces observations à cette modification simultanée et clos l’investigation.
