# Séparer les données Desktop et Web

Le script `scripts/migrer-etat.mjs` traite les installations qui partageaient le même répertoire DSH. Il laisse les données historiques à Desktop. Il crée un état vide pour Web si nécessaire et conserve un état Web existant. Il ne consulte ni les fichiers de connexion, ni les forges. Le script ne démarre et n’arrête aucun processus.

## Simuler avant de migrer

Préciser le chemin absolu de la racine DSH concernée. Le script travaille sur `state/session-superagent/watchers.json` et sur `profiles/web/watchers.json` dans ce même répertoire d’état. Les répertoires d’état personnalisés par `DSH_SUPERAGENT_STATE` ne sont pas déduits. Si les deux profils utilisent cette même variable avec la même valeur, corriger cette configuration avant de compter sur l’isolation des profils.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --gitlab-host gitlab.example.org
```

Omettre `--gitlab-host` pour GitLab.com seul. Répéter cette option pour chaque instance auto-hébergée déclarée dans le profil Desktop. Utiliser uniquement le nom normalisé, en minuscules, avec le port si nécessaire. Le script n’importe aucun jeton.

Une veille suspendue pour migration ne peut pas être reprise depuis le panneau. Le diagnostic indique quelle cible doit être vérifiée et ne teste pas ses droits. Un contrôle immédiat reste refusé avec le code `paused`, une reprise explicite avec `migration_pending`. Résolvez d’abord le conflit entre les profils puis relancez la simulation. Une pause ordinaire reste réversible avec « Reprendre ».

Sans `--apply`, la commande n’écrit aucun fichier. Son rapport JSON indique le nombre de veilles examinées (`watchers`), les nouvelles suspensions (`suspended`), les abonnements désactivés (`threads`), les envois retirés de la file active (`held`) et les envois déjà terminés (`preserved`). Les rubriques `before` et `after` indiquent le schéma, la révision, le total des veilles, les veilles actives et les volumes de tickets, affectations, abonnements, envois et brouillons de Desktop. Le compteur `duplicates` indique combien de veilles Desktop présentent un conflit. Si `webDuplicates` est positif, des veilles Web actives visent déjà la même destination et le script refuse d’appliquer la migration. Le total `backupConflicts` signale les veilles qui pourraient être réactivées par la copie de secours Web. Le total `reservedKeys` compte les empreintes des destinations encore réservées après retrait d’une veille en conflit. Un seul dépôt peut avoir deux empreintes, une par chemin et une par identifiant de projet. La valeur `backupId` est prévisionnelle en simulation. Relever celle de l’application effective.

## Appliquer et vérifier

L’opérateur doit d’abord arrêter les deux profils et garder les données sur un disque privé. Refaire la simulation après cet arrêt, puis ajouter `--apply` à la commande validée.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --gitlab-host gitlab.example.org --apply
```

Le script prend les deux verrous `watchers.json.lock` et conserve une archive privée `migration-<empreinte>.json` dans le répertoire Desktop. Elle contient les anciennes données Desktop et sa copie de secours, qui peuvent inclure des conversations privées. Pour Web, elle conserve uniquement l’empreinte de son état éventuel. Le script convertit les anciens curseurs, préserve les brouillons, les tickets et les reçus, et actualise la copie de secours Desktop avec l’état migré. Une nouvelle simulation identique doit indiquer `changed: false`.

Après redémarrage, le serveur peut modifier l’indentation du fichier JSON. Un changement de présentation ou d’ordre des propriétés ne déclenche aucune conversion. Le fichier Desktop garde ses octets et sa révision. La vérification du secours et la création d’un profil Web manquant restent indépendantes de cette comparaison. En cas d’interruption ou de restauration, les empreintes des fichiers restent vérifiées à l’octet près.

- Même si le fichier principal Desktop est à jour, la simulation examine son secours. Si sa restauration peut réactiver une veille réservée ou suspendue, la migration signale `changed: true`, archive aussi cet ancien secours et le remplace par la copie migrée. Un secours sans conflit reste intact si le principal ne change pas.
- Une veille dont la cible, la session, le profil ou l’instance ne concorde pas reste suspendue. La même identité de veille déjà présente dans Web provoque une suspension côté Desktop.
- Un ancien fil GitLab sans hôte reste dans l’historique. Si aucun propriétaire ne peut être établi ou si une instance auto-hébergée peut correspondre, son abonnement est désactivé. Les veilles de tickets ou demandes de fusion correspondantes restent en pause. L’état conserve le motif dans `migrationReason`.
- Un envoi en cours au moment de la migration, associé à une cible ambiguë ou dépourvu de génération vérifiable passe à `gone`. Vérifier le reçu sur la forge ou dans la session avant de demander une nouvelle action. La migration ne rejoue aucun message et ne change aucune étiquette.

Avant de reprendre les surveillances, vérifier dans chaque profil la session, le dépôt, l’instance et le compte utilisés. La cohérence locale des identifiants ne prouve ni l’existence des sessions ni les droits sur la forge.

## Résoudre une suspension de migration

La mention **Migration à vérifier** signale un suivi bloqué. Après réexamen, si les conflits ont disparu, « Reprendre » réapparaît. « Reprise discrète » revient aussi pour les veilles de dépôt compatibles. Si des pauses volontaires figurent aussi dans la liste, la commande groupée indique combien de suivis peuvent reprendre et laisse les autres en attente.

Le script rapproche les clés courtes et les clés GitLab qui précisent explicitement l’hôte. Deux chemins équivalents, y compris après un changement de casse, ou un même numéro de projet après renommage peuvent désigner la même veille. La forge, l’instance, la session et le type de suivi doivent également correspondre. Deux instances distinctes peuvent héberger des projets homonymes.

1. Relevez les identifiants complets avec `watch_status` dans les deux profils. Vérifiez le propriétaire, le type, l’instance, le projet et la session. Une veille bloquée conserve son motif même après une demande de reprise individuelle ou groupée. Le serveur refuse ces demandes avec le code HTTP 409.
2. Conservez une copie privée des deux états. Si l’un des suivis est superflu, suspendez ce suivi, vérifiez sa clé exacte, puis retirez-le depuis sa session propriétaire. La pause préalable évite que la copie de secours de Web ne rétablisse une veille active. La suppression d’une veille Desktop bloquée conserve localement les empreintes de sa destination pour empêcher une recréation prématurée. Pour afficher les mêmes données dans les deux profils, utilisez le [partage en lecture seule](#consulter-une-veille-depuis-lautre-profil). En cas de doute sur le propriétaire, gardez la suspension.
3. Fermez les deux profils. Refaites la simulation avec les hôtes autorisés, puis appliquez la migration si le résultat correspond à votre choix. Une seconde simulation doit indiquer `changed: false`. Si la copie de secours Web contient encore un jumeau actif, conservez la suspension et faites examiner les deux états. Si le conflit a disparu, la veille conservée reste en pause et le motif de migration disparaît. Ses réglages et ses reçus restent en place.
4. Redémarrez les profils, vérifiez la destination et reprenez seulement la veille souhaitée. Un envoi classé `gone` reste à examiner séparément.

## Reprendre ou restaurer

En cas d’interruption, conserver `.migration-en-cours` et l’archive. Après vérification des verrous, relancer d’abord la simulation. La commande reprend le sens de l’opération interrompue, y compris pendant une restauration. Un verrou existant bloque toute écriture. Si un processus est mort, faire vérifier à l’opérateur son identité et l’absence d’autre écrivain avant toute intervention sur le verrou.

Pour revenir aux données originales, fournir l’empreinte de 64 caractères renvoyée par la migration. Garder les deux profils arrêtés.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --restore "$BACKUP_ID"
node scripts/migrer-etat.mjs --home "$DSH_HOME" --restore "$BACKUP_ID" --apply
```

La restauration vérifie l’empreinte de l’archive et l’état des fichiers. Elle refuse d’effacer des modifications ultérieures. Un état Web initialement absent est retiré uniquement s’il est toujours vierge. Si un profil a déjà évolué ou si l’archive ne correspond plus, conserver toutes les versions et comparer des copies isolées. Les sauvegardes ne sont pas supprimées automatiquement. Un fichier UTF-8 incomplet interrompt la conversion pour préserver les octets d’origine. Conservez-le et examinez une copie saine. Les nouvelles archives contrôlent aussi l’empreinte du secours Web sans en copier le contenu.

La restauration restitue les messages dans l’état qu’ils avaient avant la migration, y compris les envois en cours. Avant de relancer le traitement, rapprochez chaque envoi incertain avec son reçu sur la forge ou dans la session pour éviter un doublon.

## Vérifier une notification de dépôt interrompue

SuperAgent réserve les changements avant de prévenir la session. Si DSH s’arrête entre cette réservation et l’enregistrement du reçu, la veille attend votre décision. La commande [rapprocher-envoi.mjs](../scripts/rapprocher-envoi.mjs) concerne uniquement ces notifications de dépôt. Elle ne modifie ni les commentaires sur les forges ni les autres envois.

1. Dans le profil concerné, relevez les champs `id` et `sessionId` de la veille avec `watch_status` au format JSON. Vérifiez que `repositoryStatus.uncertain` vaut `true`. Comparez le dernier message SuperAgent de la session au journal de la veille.
2. Arrêtez le profil et tous les processus susceptibles d’écrire dans cet état. Conservez une copie privée de `watchers.json` et de sa sauvegarde. La commande ne détecte pas les agents en cours. Elle accepte uniquement les emplacements habituels de Desktop et Web sous la racine DSH indiquée, indépendamment de `DSH_SUPERAGENT_STATE`.
3. Renseignez `VEILLE` et `SESSION` avec les identifiants complets, sans raccourcir le préfixe de forge. Remplacez `web` par `desktop` si nécessaire. Simulez `recu` si la session a reçu le lot entier, ou `rejouer` si vous avez établi qu’elle ne l’a pas reçu. **En cas de doute, gardez la réservation.**

```sh
node scripts/rapprocher-envoi.mjs --home "$DSH_HOME" --profil web \
  --veille "$VEILLE" --session "$SESSION" --decision recu
```

Cette simulation n’écrit rien. Vérifiez l’heure UTC de réservation, le nombre de changements, le jour du résumé éventuel et le nombre qui restera en attente. Pour les anciennes réservations sans jour enregistré ni fuseau explicite, utilisez le fuseau du Mac au moment de la remise. Recopiez les valeurs `creation` et `lot` du résultat dans `CREATION` et `LOT`. Conservez exactement le profil et la décision simulés.

```sh
node scripts/rapprocher-envoi.mjs --home "$DSH_HOME" --profil web \
  --veille "$VEILLE" --session "$SESSION" --decision recu \
  --creation "$CREATION" --lot "$LOT" --appliquer-hors-ligne
```

La commande vérifie l’empreinte sous verrou et refuse un état modifié depuis la simulation. Elle sauvegarde l’état précédent dans `watchers.json.bak` avant de remplacer le fichier principal. Avec `recu`, elle enregistre le reçu à l’heure de la réservation, comptabilise un seul réveil et retire uniquement le lot confirmé. Avec `rejouer`, elle conserve la file intacte pour la prochaine remise autorisée. Elle laisse les veilles suspendues en pause.

Au redémarrage, contrôlez que `repositoryStatus.uncertain` vaut `false`, puis vérifiez la file et le dernier message. Une commande déjà appliquée est refusée si vous la répétez. En cas d’interruption, relisez l’état et recommencez par une simulation avant toute autre intervention.

## Consulter une veille depuis l’autre profil

Seul le profil propriétaire interroge la forge. Pour consulter depuis l’autre profil l’état d’une veille GitHub ou GitLab, les deux profils doivent utiliser le même répertoire DSH et le projet doit être identifié. Un chemin d’état personnalisé via `DSH_SUPERAGENT_STATE` désactive le partage.

### Depuis le volet de session

1. Dans le profil lecteur, ouvrez le volet de la session qui doit recevoir l’état de la veille. Dans « Partage entre profils », choisissez « Copier mon identifiant de session ». Plusieurs sessions peuvent porter le même titre.
2. Revenez dans la session de la veille sur le profil propriétaire. Ouvrez « Partage entre profils », choisissez le dépôt et le type dans « Suivi de cette session », puis collez l’identifiant copié. Le panneau ne consulte pas la liste des sessions de l’autre profil.
3. Sélectionnez « Vérifier le partage ». Contrôlez le dépôt, le profil lecteur et la session avant de choisir « Autoriser la lecture ». En cas de doute, choisissez « Annuler ».
4. Dans la vue d’ensemble de la session lectrice, consultez « Suivis en lecture seule » ou demandez `watch_status`.

Pour retirer le droit à cette seule session, recommencez avec le même suivi et le même identifiant. Le panneau propose alors « Retirer l’accès ». Après confirmation, l’état partagé disparaît à la prochaine actualisation.

La rubrique facultative `shared` indique le profil propriétaire, la forge, le chemin du projet, le type, l’état et les dates de sondage. Elle exclut les contenus, les messages, le compte, les règles et les secrets. La lecture ne réveille aucun agent et ne permet pas de modifier la veille. DSH contrôle l’accès au panneau. Le fichier privé `partages-lecture.json` ne protège pas contre un programme disposant déjà des mêmes accès aux fichiers que l’utilisateur.

### Depuis la ligne de commande

La commande locale reste disponible. Relevez la clé exacte de la veille et les identifiants des deux sessions. Dans cet exemple, Desktop reste propriétaire et la session Web `lecture` reçoit le droit de consultation.

```sh
node scripts/partager-veille.mjs --home "$DSH_HOME" --profil desktop \
  --veille 'repo:demo/app#suivi' --session suivi --lecteur lecture
```

Vérifiez l’aperçu puis répétez la commande en ajoutant `--confirmer` suivi de la valeur du champ `confirmation`. Conservez la référence `partage` pour la révocation. Avec `--profil web`, le lecteur se trouve sur Desktop.

Pour retirer le droit, simulez d’abord la révocation avec la référence conservée. Remplacez `REFERENCE` par sa valeur.

```sh
node scripts/partager-veille.mjs --home "$DSH_HOME" --profil desktop --revoquer REFERENCE
```

Relisez le résultat et ajoutez `--confirmer` avec la nouvelle valeur de `confirmation`. La vue disparaît à la prochaine consultation. Les autres lecteurs conservent leurs droits. Si un droit a été retiré depuis un aperçu, refaites la simulation avant de confirmer.

### Après une perte de connexion ou un changement de compte

Quand le profil propriétaire enregistre une demande de reconnexion (`needsReauth`), il retire tous les partages de cette veille. Un compte refusé, non identifié ou incompatible avec la forge et l’hôte de la veille empêche aussi le partage. Les autres veilles ne sont pas affectées. Une simple erreur de collecte sans demande de reconnexion laisse la vue accessible, avec son état de santé.

Rétablissez le compte attendu et vérifiez le prochain relevé dans le profil propriétaire. Le retour du compte ne rétablit aucun droit retiré. Pour chaque lecteur à autoriser de nouveau, demandez un nouvel aperçu puis confirmez-le. Un changement de nom qui conserve le même numéro de compte sur la même instance préserve le partage.

Les anciennes veilles sans compte associé et les lectures publiques anonymes de GitLab restent partageables si le projet est identifié. Le premier rattachement d’un compte, la suppression ou la recréation de la veille et le changement de cible rendent la vue précédente caduque.
