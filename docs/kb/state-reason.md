# Interpréter la réouverture d’un élément précédemment écarté

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/state-reason.md)

## Fonctionnement

Le champ `state_reason` distingue une réouverture d’une clôture ordinaire.

## Application à SuperAgent

Émettre un signal de réouverture lorsque la forge le fournit. Laisser les clôtures terminées ou non planifiées suivre leurs règles habituelles.

## État de mise en œuvre

✅ 0.8.74 dans l’amont. Le rendu teste les raisons connues et la valeur absente.
