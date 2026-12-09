# Signaler les écarts de version dans le plugin

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/version-drift-inside.md)

## Fonctionnement

Pendant une mise à jour, les fichiers installés peuvent avancer tandis que le processus en mémoire sert encore une ancienne version.

## Application à SuperAgent

Comparer version chargée et version installée, relever le port et identifier le profil avant de demander son rechargement.

## État de mise en œuvre

✅ 0.8.93 dans l’amont. L’autocontrôle du paquet et le parcours DSH exposent ces signaux séparément.
