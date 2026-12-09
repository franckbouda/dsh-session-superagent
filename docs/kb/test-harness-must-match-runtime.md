# Rendre l’hôte de test représentatif de l’exécution réelle

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/test-harness-must-match-runtime.md)

## Fonctionnement

Un double de React peut transmettre `key` comme propriété ordinaire ou autoriser une mutation que le vrai moteur refuse.

## Application à SuperAgent

Reproduire les contraintes de React dans le banc de test et confirmer les symptômes par une interaction réelle dans Chromium ou DSH.

## État de mise en œuvre

✅ 0.9.248 dans l’amont. La régression qui empêchait de changer de rubrique est consignée dans l’amont 0.9.248.
