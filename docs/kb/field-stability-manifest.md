# Préciser la stabilité de chaque champ du contrat

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/field-stability-manifest.md)

## Fonctionnement

Des clients lisent les champs par nom et doivent savoir lesquels peuvent évoluer.

## Application à SuperAgent

Déclarer les champs stables, expérimentaux ou facultatifs dans `test/fixtures/contract-stability.json`. Régénérer le contrat après une modification voulue.

## État de mise en œuvre

✅ 0.9.47 dans l’amont. Les tests contrôlent la forme des réponses et le générateur la correspondance avec le document.
