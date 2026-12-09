# Expliquer une erreur et indiquer comment agir

## Source

Nielsen Norman Group recommande d’expliquer le problème dans des termes compréhensibles, de proposer une action concrète et de s’adresser à l’utilisateur sans lui attribuer la faute. <https://www.nngroup.com/articles/error-message-guidelines/>

## Deux niveaux de traitement

### Erreurs GitHub classées par le serveur

La fonction `classifyGhError` associait déjà une catégorie et un conseil à chaque erreur connue. Lors d’un essai sur douze messages réellement observés, huit seulement étaient correctement classés. Ces quatre exemples restaient dans la catégorie `other`, sans conseil.

```text
error: unable to get local issuer certificate
HTTP 502 Bad Gateway
repository "o/r" not found
context deadline exceeded
```

Après correction, les douze cas ont obtenu une catégorie. La nouvelle catégorie `gateway` couvre notamment une panne temporaire de GitHub ou du proxy local. Elle évite d’orienter l’utilisateur vers sa configuration de dépôt pour ce type d’incident.

### Erreurs du panneau traitées par le client

Quand le panneau interroge sa propre API, l’échec arrive directement au client et ne passe pas par `classifyGhError`. Auparavant, le panneau pouvait afficher simplement `Failed to fetch`. La fonction `humanizeError` associe désormais le symptôme à une action.

| Erreur observée | Indication donnée à l’utilisateur |
|---|---|
| `Failed to fetch` | L’hôte DSH est momentanément inaccessible et peut être en cours de redémarrage. Attendre la nouvelle tentative automatique. Si l’échec persiste, copier le diagnostic depuis les réglages. |
| `HTTP 5xx` | L’hôte a rencontré une erreur interne. Copier le diagnostic avant de redémarrer l’hôte. |
| `HTTP 404` | L’interface demandée est absente. Une ancienne version du serveur peut encore être chargée. Recharger l’hôte. |
| Délai dépassé | L’hôte peut être occupé, par exemple par la création d’une copie de travail. Attendre la nouvelle tentative automatique. |

## Critères de rédaction

1. Décrire le problème avec des mots courants. Garder les détails tels que `EOF`, `fetch` ou `ECONNRESET` pour le diagnostic.
2. Donner une action immédiate ou indiquer quand la prochaine tentative sera automatique.
3. Orienter la vérification vers un élément précis, par exemple « Vérifiez la valeur owner/name ».

## Mise en œuvre

Version 0.8.97. Les douze messages devaient être classés et accompagnés d’un conseil. Le test négatif vérifiait que `command not found` ne soit pas classé comme un dépôt introuvable. Pour `Failed to fetch`, le test du panneau exigeait une mention de l’hôte inaccessible et du diagnostic.

## Limites de cette version

La traduction des codes et messages d’erreur dans plusieurs langues restait à faire à l’époque. Les conseils étaient du texte. Ils n’ouvraient pas directement la page de diagnostic.
