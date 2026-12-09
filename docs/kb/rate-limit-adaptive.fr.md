# Ralentir les interrogations quand le quota GitHub diminue

## Source

La documentation GitHub décrit les ressources soumises à quota et les en-têtes REST correspondants. <https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api>

Le 2 novembre 2026, les mainteneurs ont relevé cet exemple sur le dépôt amont. L’heure de remise à zéro est exprimée en secondes Unix.

```text
gh api --include "repos/MYCF711/dsh-session-superagent/issues?state=all&per_page=1"
X-Ratelimit-Limit: 5000
X-Ratelimit-Remaining: 4771
X-Ratelimit-Reset: 1793608466
X-Ratelimit-Resource: core
```

## Fonctionnement

`X-RateLimit-Limit` indique le plafond de la fenêtre, `X-RateLimit-Remaining` son solde et `X-RateLimit-Reset` l’instant absolu de la remise à zéro. `X-RateLimit-Resource` identifie le quota concerné.

## Application à SuperAgent

Dix veilles qui font chacune un appel par minute produisent 600 appels par heure, soit 14 400 par jour. Pour comparer à l’exemple de 5 000 appels par heure, il faut compter le trafic facturé au même quota sur **une heure**. Les dix veilles seules restent en dessous de ce plafond, mais plusieurs appels par cycle ou d’autres clients du compte peuvent consommer le solde. Sans adaptation, les veilles continuaient à la même cadence jusqu’aux réponses `403`.

À chaque réponse, la veille vérifie le solde. Sous 500 appels restants, elle décale le prochain passage jusqu’à `Reset`, avec une seconde de marge et un délai plafonné à une heure. `lastDeferred` indique le nombre d’appels restants et l’heure de reprise dans le panneau.

## Mise en œuvre

La version 0.8.53 a intégré la lecture des en-têtes et `throttleDelayMs` à la boucle de `lib/index.js`. Ces fonctions, référencées initialement dans `lib/watch.js`, sont définies dans `lib/gh-format.js`. Les tests couvrent le format réel des en-têtes, un solde suffisant, le report jusqu’à la remise à zéro, le plafond d’une heure et une remise à zéro déjà passée.

## Limites de cette version

- La version étudiée ne conservait pas encore de compteurs séparés pour `core`, `search` et `graphql`. Une intégration utilisant plusieurs ressources doit tenir compte de leurs quotas distincts.
- À cette étape, les limitations secondaires suivaient le délai de reprise ordinaire. La prise en compte de leur en-tête est décrite dans la [fiche sur Retry-After](rate-limit-secondary.fr.md).
