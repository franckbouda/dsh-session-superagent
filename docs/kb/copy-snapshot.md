# Prendre un instantané des textes lus par les utilisateurs

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/copy-snapshot.md)

## Fonctionnement

Un changement de concaténation ou de catalogue peut altérer un texte sans casser la logique métier.

## Application à SuperAgent

Produire les instantanés en passant par les rendus réels des messages et du panneau. Examiner leur différence à chaque modification voulue.

## État de mise en œuvre

✅ 0.9.26 dans l’amont. Les générateurs vérifient les deux langues prises en charge. La mutation d’un libellé visible doit échouer.
