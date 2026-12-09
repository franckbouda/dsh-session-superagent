# Rendre les pondérations configurables

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/priority-configurable.md)

## Fonctionnement

Les pondérations sont des décisions produit. Les forges recensent les faits qui leur servent de données.

## Application à SuperAgent

Permettre de désactiver les facteurs séparément. Conserver un ordre stable si deux éléments obtiennent le même score.

## État de mise en œuvre

✅ 0.8.76 dans l’amont. Les tests de priorité couvrent les options désactivées et la stabilité du tri.
