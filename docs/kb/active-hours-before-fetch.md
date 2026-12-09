# Vérifier les heures actives avant d’interroger GitHub

## Source

La configuration `schedule` de Renovate permet de réserver certaines opérations à des plages horaires. SuperAgent applique un principe comparable en vérifiant, dès le début du cycle, si l’interrogation doit avoir lieu. <https://docs.renovatebot.com/configuration-options/#schedule>

## Problème observé

Dans l’ancien `pollOnce`, le test de `activeHours` intervenait après l’appel à GitHub. Voici l’ordre des opérations sous forme simplifiée.

```js
const res = await run('gh', args)
// Traitement de la réponse…
if (entry.activeHours && !inActiveHours(entry.activeHours)) return
```

Même en dehors de la plage de travail, la veille lançait donc un processus `gh` et effectuait un aller-retour sur le réseau. Sur quatorze heures à raison d’un passage par minute, cela représente 840 appels. Pour la plage précise `09:00-18:00`, la fermeture jusqu’au lendemain dure quinze heures, soit 900 appels à cette cadence. La plupart pouvaient recevoir un `304`. À la réouverture, il fallait encore attendre le cycle suivant.

## Modification

1. Vérifier la plage horaire avant la lecture des données dans `pollOnce`.
2. Hors plage, calculer le délai jusqu’à l’ouverture avec `msUntilActiveWindow()` et programmer `nextAt` à cet instant.

Les cas de la fiche illustrent le calcul à l’heure locale.

| Plage | Heure de départ | Attente jusqu’à la prochaine ouverture |
|---|---|---|
| `09:00-18:00` | 23 h 30 | 9 h 30 |
| `09:00-18:00` | 7 h | 2 h |
| `22:00-06:00` | 15 h | 7 h |
| `09:00-12:00,14:00-23:00` | 12 h 30 | 90 minutes |
| `22:00-02:00;09:00-10:00` | 2 h 30 | 390 minutes |

Pour plusieurs plages, la fonction retient le plus court délai positif. Une plage vide ou illisible donne zéro, ce que le calcul interprète comme une activité possible immédiatement. Quand il faut réellement attendre, le délai minimal d’une seconde empêche une boucle sans pause.

## Mise en œuvre

Version 0.8.98, dans `lib/watch.js` et `pollOnce`. À l’époque, un test couvrait huit situations et la suite du projet comptait 141 tests.

## Points restés ouverts à cette date

- Le nombre exact d’appels économisés dans un hôte en fonctionnement sur une journée complète restait à mesurer.
- Si une veille subit déjà un délai de reprise après erreur, l’ouverture de sa plage horaire respecte l’échéance `nextAt` existante. Cela évite de relancer immédiatement un service encore en difficulté.
