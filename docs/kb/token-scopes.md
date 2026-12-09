# Afficher et limiter les autorisations du jeton

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/token-scopes.md)

## Fonctionnement

Une autorisation large accroît les effets d’une fuite. GitHub peut exposer les scopes OAuth dans les en-têtes.

## Application à SuperAgent

Montrer les autorisations détectées sans afficher le jeton et inviter à limiter les dépôts et opérations aux besoins de la veille.

## État de mise en œuvre

✅ 0.8.63 dans l’amont. Le panneau présente `tokenScopes` dès que l’information est disponible.
