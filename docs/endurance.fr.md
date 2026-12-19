# Tester l’endurance de la surveillance

Le [banc d’endurance](../scripts/endurance.mjs) appelle le [collecteur de dépôt](../lib/repository-events.js) et le [journal de décisions](../lib/repository-rules.js) avec deux dépôts fictifs, un par forge. Les réponses aux requêtes et la remise à la session sont simulées localement. Le processus ne charge aucun profil DSH, ne lit aucun identifiant et n’envoie rien sur le réseau.

## Lancer et suivre une campagne

Depuis la racine du dépôt avec Node.js, exécuter la commande suivante pour rejouer immédiatement 24 heures de scénario en mémoire. La sortie JSON décrit les deux forges et le temps réellement écoulé.

```sh
node scripts/endurance.mjs
```

Pour tester aussi la persistance, fournir un **nouveau dossier** dans un répertoire temporaire privé. Un dossier déjà présent est refusé pour préserver les preuves. L’exemple suivant fonctionne sur macOS avec un terminal disposant de la variable `TMPDIR`.

```sh
node scripts/endurance.mjs --dossier "${TMPDIR}/superagent-accelere-$$"
```

Pour espacer les cycles de deux minutes pendant au moins 24 heures, garder le processus suivant ouvert. Les réponses des deux forges restent simulées. Aucun service n’est installé et le programme laisse la machine se mettre en veille.

```sh
dossier="${TMPDIR}/superagent-duree-$$"
printf '%s\n' "$dossier/suivi.json"
node scripts/endurance.mjs --temps-reel --dossier "$dossier"
```

Consulter `suivi.json` depuis un autre terminal pendant l’exécution. Le rapport est remplacé après chaque pas en temps réel et à la fin de la campagne accélérée. Les fichiers `github-etat.json` et `gitlab-etat.json` conservent séparément le dernier journal validé de chaque forge. Les fichiers sont réservés au compte qui lance le banc.

- `mode`, `debut`, `actualisation`, `secondesEcoulees` et `minutesDuScenario` distinguent l’horloge de la machine et la durée simulée.
- `etat` vaut `en cours`, `terminé`, `terminé avec interruptions`, `interrompu` ou `échec`. Une campagne en cours dont l’horodatage ne progresse plus nécessite de vérifier le processus. Un arrêt brutal peut laisser un rapport ancien.
- `interruptionsHorloge` compte les retards réels d’au moins un intervalle. Le programme décale la suite pour éviter une rafale de cycles au réveil. Un décalage d’horloge ne permet pas à lui seul d’identifier la cause du retard.
- `Ctrl+C` demande l’arrêt et consigne une interruption. Une campagne interrompue ne prouve aucune continuité sur 24 heures. Relancer dans un dossier neuf pour une nouvelle mesure.

## Ce que le scénario mesure

Chaque heure simulée comporte dix changements attendus par forge. Ils surviennent à mi-chemin entre deux sondages. Un contrôle indépendant compare leur date, leur type, leur action et leur ordre de remise. Les tâches de CI et le pipeline de la branche d’essai apparaissent dans le flux mais sont exclus de la file de notification. Une copie de chaque événement avec un autre identifiant de transport et la même clé de rapprochement éprouve la déduplication.

| Minute dans l’heure | Situation reproduite | Vérification |
|---|---|---|
| 2 à 40 | Session occupée pendant 38 minutes, ticket modifié, commentaire ajouté puis édité | La collecte continue. Le consommateur simulé attend la libération de la session puis retire au plus deux éléments par cycle. |
| 8 à 18 | Pipeline en échec sur `main`, échec sur une autre branche, puis succès sur `main` | Un échec et un rétablissement du même incident sont retenus, sans PR ni MR. |
| 14 à 18 | Réponse HTTP 429 et `Retry-After` de 240 secondes | La position reste intacte, un cycle est omis et le succès de CI est récupéré à la reprise. |
| 20 | Reconstitution du journal depuis le JSON | La file conserve son contenu et son ordre. Avec `--dossier`, le programme relit la copie sur disque. |
| 22 à 30 | Perte de transport, réponse 503 puis refus 403 | La couverture signale les incidents. Les révisions encore accessibles sont reprises après rétablissement. |
| 32 à 34 | Interruption simulée entre calcul et écriture | L’ancien journal reste valide. La nouvelle lecture retrouve le même identifiant de modification. |
| 48 à 54 | Trois cycles sans interrogation pour simuler le sommeil | La modification persistante est récupérée au réveil. La durée simulée reste distincte des interruptions réelles. |

Les compteurs `recus` et `remisAuSimulateur` concernent les changements sélectionnés. Une campagne complète réussie impose 240 remises par forge, 24 échecs de pipeline, 24 rétablissements et une file vide. Les compteurs `appelsSimules` et `appelsMaxParCycle` mesurent uniquement le transport local du scénario horaire. Le budget du collecteur est de douze requêtes par cycle.

Un essai distinct soumet 2 105 tickets par forge pour vérifier le maintien de 2 000 références et le signalement de la couverture partielle. Il contrôle ensuite le refus d’une file dépassant 2 000 éléments sans perte de la position précédente, la reprise après libération d’une place, les 8 000 identifiants de déduplication et les 50 dernières décisions. La couverture des commentaires reste partielle, car une lecture périodique ne permet pas de constater toutes les suppressions.

`octetsJournalMax` mesure la taille maximale du journal JSON compact pendant le scénario horaire. `acquisitionNormaleP95Ms` mesure le 95e centile du délai simulé hors incidents. `acquisitionMaxMs` inclut les incidents, et `delaiTotalMaxMs` ajoute l’attente de disponibilité de la session. Ces délais découlent du calendrier d’injection et ne prédisent aucune latence réseau réelle.

## Ce qui reste à éprouver dans DSH

Pour chaque profil Desktop et Web, utiliser les [vérifications dans l’hôte](verification-dsh.fr.md) et les cibles de recette autorisées du [plan](plan-superagent.fr.md). Garder séparés les relevés des deux sessions et des deux forges.

1. Relever pendant 24 heures la chronologie de la forge, le journal des décisions et les confirmations réellement reçues par la session. Comparer les identifiants et les horodatages.
2. Maintenir une session occupée plus de 30 minutes. Vérifier la file en attente, le regroupement après libération et l’absence de remise sur une autre session.
3. Documenter le sommeil et le réveil effectifs du Mac, une indisponibilité réseau, une perte de droits et un redémarrage de l’hôte de recette. Mesurer chaque intervalle non couvert, y compris les événements impossibles à reconstituer.
4. Comparer la consommation réelle des API, le volume de l’état DSH et les délais de notification par sondage ou relais. Le banc local ne valide ni une panne matérielle d’écriture ni une livraison dans DSH.

Les [trois tests du banc](../test/endurance.test.mjs) contrôlent le scénario accéléré, un retard d’horloge et une interruption. Pour les exécuter hors ligne, utiliser `node scripts/test.mjs test/endurance.test.mjs`.
