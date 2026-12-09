# Éviter les assertions qui peuvent être ignorées en silence

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/fake-pass.md)

## Fonctionnement

Une assertion dans une branche jamais exécutée peut produire une suite verte sans vérification réelle.

## Application à SuperAgent

Vérifier que le scénario atteint la branche et comparer des données observables, notamment le contenu, l’ordre ou le nombre.

## État de mise en œuvre

✅ 0.9.48 dans l’amont. Le preflight rend visibles les cas ignorés. Les mutations complètent la vérification des assertions.
