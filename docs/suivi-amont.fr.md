# Sélection des changements du dépôt d’origine

Le [workflow de suivi](../.github/workflows/sync-upstream.yml) examine chaque jour à 04 h 23 UTC la branche `main` de [MYCF711/dsh-session-superagent](https://github.com/MYCF711/dsh-session-superagent). Il peut aussi être lancé manuellement. Il ne modifie aucun fichier du fork et ne fusionne aucune branche.

## Lire un rapport

Le résumé du contrôle affiche les SHA et au plus 100 candidats. L’artefact `suivi-amont`, conservé 30 jours, contient le rapport complet en Markdown et JSON. Le fichier JSON donne les auteurs, les coauteurs, les liens des commits et des PR identifiées, les chemins concernés, les tests modifiés et les décisions déjà prises. Un sujet de commit ou une chaîne du code amont peut contenir des données sensibles. Le résumé utilise les liens et les catégories pour guider la lecture.

| Champ | Sens |
|---|---|
| `observedSha` | Tête obtenue pendant cette collecte. Une erreur de collecte peut laisser ce champ vide. |
| `previousSha` | Tête du dernier rapport réussi de la même branche. Si l’artefact est absent ou expiré, le contrôle se limite à l’historique examiné. |
| `reviewedSha` | Dernier commit examiné dans le [registre versionné](../scripts/suivi-amont.json). Seule une PR de maintenance peut l’avancer sur la branche principale. |
| `commits` | Liste exhaustive des changements à examiner depuis cette révision, fusions comprises. |
| `behindBy` et `aheadBy` | Divergence des historiques Git. Un commit écarté ou porté différemment peut rester propre à l’amont. |

Le code de sortie vaut zéro pour `changes` et `unchanged`. Un échec de collecte, une branche absente ou un registre invalide donne `collection-error`. Une rupture de filiation donne `rewritten`. Une lecture incomplète ou une incohérence entre l’historique et le registre donne `partial`. Ces trois états font échouer le contrôle. Conserver le registre intact, comparer les SHA à la source, rétablir l’accès ou l’historique complet et relancer. Après une réécriture confirmée, justifier la nouvelle base dans une PR de maintenance et revoir les changements affectés.

## Examiner les candidats

1. Traiter les risques de sécurité et de perte de données dès le rapport. Revoir chaque semaine les autres sujets. Le classement automatique par chemins est indicatif. Lire le diff du commit, les contributions associées et les dépendances avant de décider.
2. Examiner séparément la présence dans l’historique, l’équivalence d’un patch selon `git cherry`, l’identité actuelle des fichiers touchés et celle des fichiers de test. Un patch repris puis annulé peut encore être signalé comme équivalent. L’absence de tests modifiés donne une valeur inconnue. Rejouer le défaut sur le fork et vérifier le comportement inverse.
3. Compléter une entrée par SHA dans l’ordre topologique, y compris les fusions, avec la catégorie, les auteurs d’origine, le numéro de PR ou `null`, l’impact, les dépendances examinées, la justification et les tests. Choisir **reprendre**, **adapter**, **déjà couvert**, **différer** ou **écarter**. Une décision de reprise indique une tâche à réaliser. Le registre ne certifie pas son intégration.
4. Mettre à jour `reviewedSha` au dernier changement effectivement examiné et contrôler le registre. Le script compare les SHA et les attributions avec Git. Il ne réécrit jamais ce fichier.
5. Pour chaque reprise, conserver les tests d’origine et ajouter un contre-exemple propre au fork. Préserver la licence et les crédits, y compris les mentions de coautorat. Ouvrir une PR par sujet avec les preuves avant et après correction. Vérifier la CI du fork et respecter la validation humaine des changements d’interface.

Le premier examen couvre les 16 commits depuis `4dbfba7` jusqu’à [la 2.0.127](https://github.com/MYCF711/dsh-session-superagent/commit/e6e2b1b0fb84463c21cc93ced3804ed4ccd0d352). La correction de lecture des chemins figure dans la [PR nº 211](https://github.com/MYCF711/dsh-session-superagent/pull/211), la nº 212 prépare la publication. La [PR nº 205 du fork](https://github.com/franckbouda/dsh-session-superagent/pull/205) couvre déjà les hôtes GitLab personnalisés. Vérifier les différences de traitement des tickets et demandes de fusion avant toute adaptation de la nº 218.

## Adaptations dans la version locale 1.0.1

Les contributions nº 207, 215, 225 et 227 ont été adaptées ensemble. Le service de persistance du profil DSH donne la présence d’une session. Le repli par fichiers distingue un journal exploitable d’un dossier vide ou d’un simple verrou. Une base SQLite commune ne prouve pas l’existence de la session. La reprise attend une notification à livrer. Une veille en observation ne recharge aucun agent. Voir les [tests du stockage](../test/session-on-disk.test.mjs) et les [tests de reprise](../test/session-on-disk-recovery.test.mjs).

La contribution nº 221 a été adaptée pour que le tableau réserve les conseils de connexion GitHub aux veilles concernées. L’état de la commande locale et l’accès authentifié du compte sont vérifiés séparément. Les décisions initiales du registre restent consultables. La reprise de code ne prouve ni la qualification des comptes réels ni la publication.

## Reproduire et contrôler

Depuis un clone de maintenance complet, lancer le [script](../scripts/sync-upstream.mjs) pour collecter les objets Git dans ce clone. La récupération actualise `FETCH_HEAD`. Pour comparer une copie locale de l’amont, préciser `--upstream` et indiquer explicitement le registre. Sans registre avec une source locale, la base est le dernier ancêtre commun.

```sh
node scripts/sync-upstream.mjs --output-dir "$TMPDIR/rapport-amont"
node scripts/sync-upstream.mjs --previous "$TMPDIR/rapport-amont/rapport.json" --json
node scripts/test.mjs test/sync-upstream.test.mjs
```

Après déploiement, vérifier une première exécution manuelle puis le prochain passage planifié. Comparer les liens et les SHA, télécharger les deux fichiers et vérifier la reprise de la dernière observation. Les tests hors ligne simulent notamment une branche manquante, un historique réécrit, un objet illisible et un examen sans nouveauté.
