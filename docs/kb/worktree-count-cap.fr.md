# Limiter le nombre de copies de travail isolées

## Source

La commande `git worktree prune` retire les informations administratives périmées, par exemple celles d’une copie dont le répertoire a été supprimé. Pour maîtriser l’espace disque, le plugin applique aussi deux critères de rétention aux copies elles-mêmes, leur âge et leur nombre. <https://git-scm.com/docs/git-worktree#Documentation/git-worktree.txt-prune>

## Mesures de l’époque

| Scénario | Taille observée |
|---|---|
| Dépôt de test contenant un fichier de 3 Mo | Environ 2,9 Mo par copie de travail, hors `.git` |
| Dépôt du projet, arborescence de 1,3 Mo | Une copie occupait un espace du même ordre |

Avec six réveils par heure pendant trois jours, une conservation fondée uniquement sur l’âge peut accumuler 432 copies. À 10 Mo par copie, cela représente environ 4 Go. Même avec un petit dépôt de 1,3 Mo, on approche 560 Mo.

## Règles de rétention

`staleWorktrees(entries, { keepMs, keepCount })` produit la liste des copies à récupérer.

1. Toute copie dont l’âge dépasse `keepMs` est candidate au nettoyage. La durée par défaut est de trois jours.
2. Le code trie les copies par date de modification décroissante. Au-delà des `keepCount` plus récentes, les autres deviennent également candidates. La valeur par défaut est cinq.
3. Les deux ensembles sont réunis et dédoublonnés. La limite d’âge s’applique aussi aux cinq plus récentes si elles sont déjà trop anciennes. C’est le comportement spécifié par les tests de cette version.

La configuration `entry.maxIsolated` accepte de 1 à 50 copies, avec cinq par défaut. La fiche de version prévoyait son réglage dans la section d’isolation du panneau et sa restitution par `/state`.

## Mise en œuvre

Version 0.9.0. Pour huit copies de moins de trois jours et `keepCount=5`, les tests attendent les trois plus anciennes. Avec `keepCount=100`, seul l’âge intervient sur cet échantillon. Une copie de soixante jours reste candidate même sans dépassement du nombre maximal. Les entrées invalides sont ignorées.

## Choix reportés à cette date

- Un troisième seuil fondé sur la taille occupée en Mo aurait nécessité de parcourir les répertoires pour les mesurer.
- Au moment de cette fiche, `/state` fournissait déjà le résumé `isolation`. Son affichage dans le panneau, avec le nombre de copies et leur taille, restait à raccorder.
