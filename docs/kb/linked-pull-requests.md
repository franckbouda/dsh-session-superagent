# Consulter les pull requests liées au ticket

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/linked-pull-requests.md)

## Fonctionnement

Les éléments de timeline `CrossReferencedEvent` peuvent référencer plusieurs types. GraphQL exige un fragment `... on PullRequest`.

## Application à SuperAgent

Extraire les PR de la requête groupée, dédupliquer et ordonner OPEN, MERGED puis CLOSED. Le relevé de timeline reste borné.

## État de mise en œuvre

✅ 0.8.80 dans l’amont. Les tests couvrent les doublons, les sources absentes et l’ordre des états.
