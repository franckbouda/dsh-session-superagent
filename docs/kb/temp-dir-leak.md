# Nettoyer les répertoires temporaires des tests

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/temp-dir-leak.md)

## Fonctionnement

Les tests qui créent des copies et des profils temporaires peuvent accumuler des répertoires à chaque lancement.

## Application à SuperAgent

Utiliser une racine temporaire identifiée et libérer les ressources après succès comme après erreur.

## État de mise en œuvre

✅ 0.9.60 dans l’amont. Le contrôle de confinement des temporaires vérifie les scénarios du dépôt.
