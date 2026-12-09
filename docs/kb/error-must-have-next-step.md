# Proposer une action même pour une erreur imprévue

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/error-must-have-next-step.md)

## Fonctionnement

Le texte des erreurs inconnues et des réponses illisibles doit donner un point de départ au diagnostic.

## Application à SuperAgent

Séparer le constat de l’action. Préserver le conseil si le constat est tronqué. Pour une erreur inconnue persistante, orienter vers `watch_doctor`.

## État de mise en œuvre

✅ 0.9.62 dans l’amont. L’audit des conseils vérifie leur présence et leur caractère exploitable par famille d’erreur.
