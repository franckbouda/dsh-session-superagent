# Distinguer l’affectation observée et l’hypothèse de prise en charge

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/assignment-signal.md)

## Fonctionnement

Le tableau `assignees` donne l’affectation observée. La priorité d’un ticket sans responsable dépend de l’équipe.

## Application à SuperAgent

Rendre visible l’absence d’affectation connue. Activer explicitement la pondération facultative `unassigned` (+3).

## État de mise en œuvre

✅ 0.8.77 dans l’amont. Les tests distinguent valeur absente, liste vide et affectation, avec et sans pondération.
