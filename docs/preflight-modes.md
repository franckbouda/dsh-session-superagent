# Modes du preflight

Exécutez `node scripts/preflight.mjs --fast` pendant le développement. Lancez `node scripts/preflight.mjs` avant une publication ou après une modification des contrôles.

## Contrôles omis en mode rapide

| Contrôle | Raison | Risque |
|---|---|---|
| Autocontrôle | Exécute plusieurs injections de défauts et relance les contrôles. | Un contrôle peut rester vert malgré le défaut qu’il est censé détecter. |
| Essai `smoke:observe` | Demande un hôte DSH avec `DSH_SMOKE_HOST=1`. | Une défaillance du mode observation dans DSH peut passer inaperçue. |

Ce document est généré à partir de la liste utilisée par le preflight. Pour l’actualiser, exécutez `node scripts/render-preflight-modes.mjs --write`.
