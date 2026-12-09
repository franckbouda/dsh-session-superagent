# Détecter les identifiants périmés dans les documents

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/identifier-drift.md)

## Fonctionnement

Les noms d’outils, les routes et les chemins survivent parfois à leur renommage dans le code.

## Application à SuperAgent

Vérifier les références de la documentation à partir du serveur et des fichiers présents. Identifier clairement les références historiques.

## État de mise en œuvre

✅ 0.9.32 dans l’amont. L’audit de cohérence couvre les outils, les routes, les versions et les chemins.
