# Éviter de répéter plusieurs fois la même instruction

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/actionable-does-not-mean-repeated.md)

## Fonctionnement

Les réveils fusionnés répétaient les mêmes consignes après chaque élément.

## Application à SuperAgent

Extraire la consigne commune une seule fois à la fin. Conserver les critères de réalisation propres à chaque ticket.

## État de mise en œuvre

✅ 0.9.120 dans l’amont. Le test de `mergeWakeTexts` couvre trois éléments, une seule consigne et la présence de tous les critères.
