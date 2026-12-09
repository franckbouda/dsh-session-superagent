# Documenter les signaux de tri et leur interprétation

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/triage-signal-table.md)

## Fonctionnement

La réouverture, les commentaires et les étiquettes sont des faits. Les choix de pondération appartiennent au produit.

## Application à SuperAgent

Garder le tableau `TRIAGE_SIGNALS`, `priorityScore` et l’affichage cohérents. Les options sans affectation et ancienneté restent facultatives.

## État de mise en œuvre

✅ 0.8.78 dans l’amont. Les tests comparent le tableau au score réellement utilisé. L’ancienneté a ensuite reçu un poids facultatif de 2.
