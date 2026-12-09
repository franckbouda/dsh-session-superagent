# Évaluer le routage automatique en mode observation

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/observe-before-auto.md)

## Fonctionnement

L’observation permet d’évaluer une règle sans déclencher le travail associé.

## Application à SuperAgent

Séparer décision et livraison. Exposer les compteurs d’observation avec le début de la fenêtre pour expliquer leur remise à zéro.

## État de mise en œuvre

La version amont 2.0.104 ajoute `decisionStats` à `hub_inbox`. Les compteurs restent en mémoire et ne consomment pas la capacité de la boîte.
