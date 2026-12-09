# Vérifier que la somme des compteurs correspond au total

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/counters-must-partition.md)

## Fonctionnement

Des compteurs calculés séparément peuvent perdre un état ou compter deux fois une veille.

## Application à SuperAgent

Affecter chaque veille à une catégorie et comparer la somme au total, avec notamment le cas d’une plage horaire inactive.

## État de mise en œuvre

✅ 0.9.104 dans l’amont. Le test du client vérifie cette somme. Le cas inverse force le nombre de veilles hors plage à zéro.
