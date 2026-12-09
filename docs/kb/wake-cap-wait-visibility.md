# Indiquer quand un nouveau réveil sera possible

## Source et démarche

La documentation de `prHourlyLimit` dans Renovate décrit le report des pull requests au-delà d’un plafond horaire. Pour décider quoi afficher dans le cas des réveils, le projet a simulé sa propre fenêtre glissante. <https://docs.renovatebot.com/configuration-options/#prhourlylimit>

## Simulation du délai maximal

L’équipe a simulé six heures à l’aide de la fonction réelle `pruneWakeTimes`, avec une limite de six réveils par heure.

| Intervalle de la veille | Plus grand intervalle observé entre deux réveils |
|---|---|
| 30 secondes | 3 480 secondes, soit 58 minutes |
| 60 secondes | 3 360 secondes, soit 56 minutes |
| 120 secondes | 3 120 secondes, soit 52 minutes |
| 300 secondes | 2 400 secondes, soit 40 minutes |

Six réveils concentrés en début de période peuvent faire attendre presque une heure le réveil suivant. Avec seulement le nombre d’éléments en attente affiché, l’utilisateur ne pouvait pas distinguer ce délai normal d’une veille bloquée.

## Calcul et affichage

`nextWaketimeAt(wakeTimes, cap, now)` renvoie le premier instant auquel une place sera disponible.

- Sous le plafond, une place est disponible immédiatement.
- Si les six places sont occupées et que le plus ancien réveil date de trente minutes, il reste trente minutes à attendre.
- Les réveils sortis de la fenêtre d’une heure sont écartés.
- Un plafond nul, absent ou non numérique utilise la valeur de repli de six.

Le message donne désormais les deux informations. Exemple pour trois éléments en attente et un plafond de six réveils par heure : « Trois éléments en attente. Prochain réveil possible dans environ 43 minutes. »

## Mise en œuvre

Version 0.8.99. `lib/watch.js` calcule l’échéance et `lib/index.js` renseigne `lastDeferred`. Un test couvrait quatre cas et la suite de l’époque comptait 142 tests.

## Choix reportés à cette date

Le projet n’avait pas ajouté de préalerte au seuil de cinq réveils sur six. Il avait également écarté une tolérance de dépassement, par exemple 10 %, afin de conserver un plafond prévisible.
