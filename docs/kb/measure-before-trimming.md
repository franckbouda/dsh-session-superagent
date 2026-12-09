# Mesurer la taille de /state avant de retirer des données

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/measure-before-trimming.md)

## Fonctionnement

Une réponse d’état fréquente peut coûter cher même si chaque champ semble petit.

## Application à SuperAgent

Mesurer avec plusieurs veilles et distinguer le poids des historiques du coût des appels. Garder les détails à la demande lorsque le panneau n’en a pas besoin immédiatement.

## État de mise en œuvre

✅ 0.9.88 dans l’amont. Le benchmark d’état et le contrôle de croissance fournissent deux mesures complémentaires.
