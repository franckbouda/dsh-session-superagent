# Vérifier la cohérence des possibilités du panneau et des outils

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/tool-panel-parity.md)

## Fonctionnement

Les limites de session et la conservation des worktrees doivent produire le même résultat depuis le panneau et les outils.

## Application à SuperAgent

Comparer les paramètres de `tool.parameters.properties`, les valeurs normalisées et l’état réellement enregistré.

## État de mise en œuvre

✅ 0.9.41 dans l’amont. Les tests vérifient `sessionMaxWakes`, `isolateKeepDays` et `maxIsolated`. La projection commune évite deux interprétations de l’état.
