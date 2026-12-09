# Vérifier le cycle complet d’un worktree

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/verify-isolation-chain.md)

## Fonctionnement

Tester la création d’un worktree seul laisse les étapes de remise en état et de recyclage sans couverture.

## Application à SuperAgent

Vérifier création, affectation, traitement, acquittement et nettoyage, en conservant la copie de travail principale intacte.

## État de mise en œuvre

✅ 0.9.27 dans l’amont. Le preflight possède un scénario d’isolation de bout en bout.
