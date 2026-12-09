# Limiter la densité du premier écran

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/information-density.md)

## Fonctionnement

Des blocs concurrents repoussent les alertes et les actions hors de la première zone visible.

## Application à SuperAgent

Donner la priorité aux actions, condenser les statistiques et contrôler la géométrie avec des données réalistes dans les deux thèmes.

## État de mise en œuvre

✅ 0.9.36 dans l’amont. Le rendu et la recette visuelle décèlent les débordements horizontaux et les états difficiles à atteindre.
