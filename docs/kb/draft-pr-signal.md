# Interpréter une pull request en brouillon

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/draft-pr-signal.md)

## Fonctionnement

Une PR ouverte peut être en brouillon. Son existence seule ne suffit pas pour conclure qu’elle est prête.

## Application à SuperAgent

Afficher `isDraft` pour les PR ouvertes liées à un ticket. Laisser ce signal visible dans la décision de traitement.

## État de mise en œuvre

✅ 0.8.81 dans l’amont. Le rendu couvre le brouillon ouvert et ignore le drapeau pour une PR fusionnée.
