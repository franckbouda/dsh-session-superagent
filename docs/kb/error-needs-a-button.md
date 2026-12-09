# Placer l’action de récupération près de l’erreur

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/error-needs-a-button.md)

## Fonctionnement

Les erreurs d’authentification, de dépôt et de transport appellent des actions différentes.

## Application à SuperAgent

Rendre les actions d’après `lastErrorKind`. Ouvrir les réglages, éditer le dépôt ou relancer selon le motif connu. Donner un nom accessible au bouton.

## État de mise en œuvre

✅ 0.9.98 dans l’amont. Le test de rendu vérifie les actions selon la catégorie et le cas générique.
