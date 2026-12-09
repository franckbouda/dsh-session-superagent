# Tester l’indépendance des exécutions concurrentes

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/concurrent-isolation.md)

## Fonctionnement

Deux worktrees séparent les modifications et les commits. Leurs fusions obéissent toujours aux règles de Git.

## Application à SuperAgent

Exclure localement le répertoire de travail dans `.git/info/exclude`. Pour l’état du plugin, verrouiller l’ensemble lecture, fusion et remplacement.

## État de mise en œuvre

✅ 0.9.28 dans l’amont. Le contrôle de concurrence vérifie les commits indépendants, le conflit sur la même zone et l’annulation de la fusion.
