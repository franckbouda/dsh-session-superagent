# Chiffrer les recommandations

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/actionable-suggestion.md)

## Fonctionnement

Au plafond de réveils, une suggestion vague laissait l’opérateur choisir un nombre sans repère.

## Application à SuperAgent

Proposer une valeur seulement lorsque le plafond est atteint. La règle historique proposait ×1,5, ou ×2 si des veilles étaient effectivement bloquées, avec un plafond de 60.

## État de mise en œuvre

✅ 0.9.33 dans l’amont. Les tests de `suggestSessionCap` distinguent la saturation, le blocage et le plafond.
