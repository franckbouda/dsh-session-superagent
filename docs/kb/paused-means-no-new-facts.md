# Dater les observations antérieures à la pause

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/paused-means-no-new-facts.md)

## Fonctionnement

Une veille suspendue ne sonde plus. Un ancien défaut stocké peut néanmoins rester affiché comme un état courant.

## Application à SuperAgent

Normaliser l’état à la lecture aussi bien qu’au changement d’activation. Dater l’information historique qu’il faut préserver.

## État de mise en œuvre

✅ 0.9.111 dans l’amont. Le correctif amont 0.9.130 complète celui de 0.9.111 pour les veilles déjà suspendues avant la mise à jour.
