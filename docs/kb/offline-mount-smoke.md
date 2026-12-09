# Tester le chargement du plugin hors ligne

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/offline-mount-smoke.md)

## Fonctionnement

Des fonctions pures peuvent réussir leurs tests alors que l’assemblage du plugin ne monte pas.

## Application à SuperAgent

Charger le plugin avec les services simulés et vérifier les routes enregistrées. Réserver la validation DSH à un essai dans l’hôte.

## État de mise en œuvre

✅ 0.8.87 dans l’amont. Le preflight exécute un montage hors ligne. Le guide DSH donne la suite de la recette.
