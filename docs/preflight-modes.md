# Modes du preflight

Exécutez `node scripts/preflight.mjs --fast` pendant le développement. Lancez `node scripts/preflight.mjs` avant une publication ou après une modification des contrôles.

Le mode complet lance les injections. Le scénario connecté demande une activation explicite avec `DSH_SMOKE_HOST=1 node scripts/preflight.mjs`. Il simule les services de DSH et requiert une connexion GitHub via `gh`. La vérification interactive des profils Desktop et Web reste distincte.

## Contrôles omis en mode rapide

| Contrôle | Raison | Risque |
|---|---|---|
| Autocontrôle | Exécute plusieurs injections de défauts et relance les contrôles. | Un contrôle peut rester vert malgré le défaut qu’il est censé détecter. |
| Essai `smoke:observe` | Utilise un hôte simulé et interroge GitHub avec `gh` lorsque `DSH_SMOKE_HOST=1`. | Un écart de filtrage ou de réveil sur les données de GitHub peut passer inaperçu. |

Ce document est généré à partir de la liste utilisée par le preflight. Pour l’actualiser, exécutez `node scripts/render-preflight-modes.mjs --write`.
