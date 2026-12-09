# Décrire ce qui bloque une pull request

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/pr-blocked-state.md)

## Fonctionnement

GitHub expose séparément `reviewDecision` et `mergeable`. Plusieurs motifs peuvent s’appliquer à une PR.

## Application à SuperAgent

Cumuler les indications pertinentes pour les PR ouvertes, notamment conflit, revue attendue et changements demandés.

## État de mise en œuvre

✅ 0.8.82 dans l’amont. Les tests du rendu couvrent un motif isolé, le cumul et le cas fusionné.
