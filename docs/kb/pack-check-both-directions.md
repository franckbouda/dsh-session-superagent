# Contrôler les fichiers inclus et exclus du paquet

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/pack-check-both-directions.md)

## Fonctionnement

Une archive peut manquer d’un fichier requis ou embarquer des fichiers de développement et des dépendances inattendues.

## Application à SuperAgent

Contrôler le contenu du paquet sec dans les deux sens et vérifier les liens du README publié.

## État de mise en œuvre

✅ 0.9.102 dans l’amont. L’audit de l’archive vérifie les chemins obligatoires et les entrées interdites.
