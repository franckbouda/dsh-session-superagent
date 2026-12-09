# Choisir le seuil d’ancienneté d’un élément

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/stale-threshold.md)

## Fonctionnement

L’ancienneté depuis la mise à jour sert à signaler une issue ouverte laissée en attente.

## Application à SuperAgent

Calculer la différence de temps avant de convertir en jours. Le seuil documenté est de 30 jours et le bonus facultatif vaut 2.

## État de mise en œuvre

✅ 0.8.79 dans l’amont. Le test injecte l’heure et couvre les tickets fermés, l’absence d’horodatage et le seuil configurable.
