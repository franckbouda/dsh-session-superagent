# Introduire une anomalie pour vérifier qu’un contrôle la détecte

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/gate-mutation-check.md)

## Fonctionnement

Un contrôle peut rester vert après avoir perdu le signal qu’il doit surveiller.

## Application à SuperAgent

Introduire un défaut ciblé, vérifier le symptôme attendu et le code de sortie, puis restaurer le fichier même en cas d’erreur.

## État de mise en œuvre

✅ 0.9.65 dans l’amont. L’autocontrôle des vérifications injecte des écarts de liens, de versions, de textes et de contrat.
