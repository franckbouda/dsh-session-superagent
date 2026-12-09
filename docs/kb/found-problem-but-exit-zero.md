# Retourner un code d’échec après avoir détecté une anomalie

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/found-problem-but-exit-zero.md)

## Fonctionnement

Un script peut afficher `FAIL` et renvoyer un code de succès à la CI.

## Application à SuperAgent

Associer un statut de sortie non nul à chaque échec réel et vérifier le statut depuis le processus appelant.

## État de mise en œuvre

✅ 0.9.109 dans l’amont. Le contrôle dédié couvre les scripts du dépôt. Les messages d’information restent distincts des échecs.
