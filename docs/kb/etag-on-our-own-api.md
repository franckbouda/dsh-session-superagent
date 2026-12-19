# Réutiliser la réponse du panneau quand l’état est identique

## Source

La RFC 9110 définit le statut HTTP `304 Not Modified`. La réponse se termine après les en-têtes et le client peut réutiliser la représentation qu’il détient déjà. <https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5>

## Application à l’API du plugin

Le panneau consultait `/state` toutes les cinq secondes. En version 0.8.84, l’état d’une veille bien remplie était passé de 3,8 à 2,2 ko. Il restait néanmoins transmis en entier à chaque appel, alors que les mainteneurs estimaient à 99 % la proportion de lectures sans changement dans leur usage.

1. Le serveur calcule le SHA-1 de l’état pertinent et utilise les seize premiers caractères hexadécimaux comme `ETag`.
2. Le client transmet dans `If-None-Match` l’ETag de la réponse acceptée par le panneau. Une nouvelle vue peut utiliser le dernier identifiant connu pour la même route, mais doit redemander les données si elle reçoit une réponse 304 sans copie locale.
3. Si la représentation est identique, le serveur répond `304`, sans corps. Le client conserve son état affichable et évite un nouvel appel à `setState` ainsi qu’un rendu inutile.

## Un horodatage à exclure

Le corps contenait `updatedAt: new Date().toISOString()`. Comme cette valeur change à chaque lecture, l’inclure dans l’empreinte empêcherait toute correspondance. La version décrite calculait donc l’empreinte à partir de `JSON.stringify({ ...stateBody, updatedAt: undefined })`. La sérialisation omet la propriété dont la valeur est `undefined`.

## Mise en œuvre

Version 0.8.85. Le serveur combine `createHash('sha1')` et `If-None-Match` et le client garde `stateEtag`. Les tests exigent un ETag sur la réponse `200`, une réponse `304` sans corps pour un contenu inchangé et une réponse complète quand l’ETag diffère. Une correction ultérieure a précisé le cas du client qui a encore un ETag mais plus de corps affichable.

## Choix reportés à cette date

- Le projet utilisait déjà `no-store` et gérait lui-même l’ETag côté panneau. Il n’avait pas ajouté de directive telle que `Cache-Control: must-revalidate`.
- Une notification par SSE ou WebSocket aurait demandé davantage de travaux. Les mainteneurs ont d’abord mis en œuvre les requêtes conditionnelles pour obtenir l’essentiel du gain attendu.
