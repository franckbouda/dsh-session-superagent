# Vérifier les déclarations de mise en œuvre de la base

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/audit-kb-claims.md)

## Fonctionnement

Une affirmation de mise en œuvre peut citer une version inexistante ou un fichier retiré.

## Application à SuperAgent

Vérifier le numéro annoncé dans le journal et l’existence des chemins locaux avant de publier une fiche.

## État de mise en œuvre

✅ 0.9.23 dans l’amont. Le contrôle des affirmations s’accompagne d’un cas injectant une version inventée.
