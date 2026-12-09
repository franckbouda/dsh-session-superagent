# Comparer quatre présentations d’une barre latérale de tâches en attente

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/orca-waiting-on-you.md)

## Fonctionnement

Une boîte des événements en attente doit expliquer le motif et permettre d’ouvrir ou de traiter le bon élément.

## Application à SuperAgent

Présenter la cause et l’action dès le premier message. Documenter les évictions liées à la capacité pour que l’opérateur comprenne les disparitions.

## État de mise en œuvre

Le Hub expose `why` et `whyText`, ainsi que les suppressions explicites. La fiche historique compare la conservation de SuperAgent à celle d’Orca.
