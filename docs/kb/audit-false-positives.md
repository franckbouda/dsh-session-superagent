# Réduire les faux positifs des audits

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/audit-false-positives.md)

## Fonctionnement

Un contrôle fondé sur le vocabulaire peut signaler des écarts légitimes entre journal public et identifiants internes.

## Application à SuperAgent

Rendre bloquants les faits vérifiables, comme une version absente. Présenter les différences lexicales comme des indices à examiner.

## État de mise en œuvre

✅ 0.9.38 dans l’amont. Le contrôle des affirmations de la base applique des niveaux distincts selon les preuves disponibles.
