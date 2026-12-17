# Séparer les données Desktop et Web

Le script `scripts/migrer-etat.mjs` traite les installations qui partageaient le même répertoire DSH. Il laisse les données historiques à Desktop. Il crée un état vide pour Web si nécessaire et conserve un état Web existant. Il ne consulte ni les fichiers de connexion, ni les forges. Le script ne démarre et n’arrête aucun processus.

## Simuler avant de migrer

Préciser le chemin absolu de la racine DSH concernée. Le script travaille sur `state/session-superagent/watchers.json` et sur `profiles/web/watchers.json` dans ce même répertoire d’état. Les répertoires d’état personnalisés par `DSH_SUPERAGENT_STATE` ne sont pas déduits. Si les deux profils utilisent cette même variable avec la même valeur, corriger cette configuration avant de compter sur l’isolation des profils.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --gitlab-host gitlab.example.org
```

Omettre `--gitlab-host` pour GitLab.com seul. Répéter cette option pour chaque instance auto-hébergée déclarée dans le profil Desktop. Utiliser uniquement le nom normalisé, en minuscules, avec le port si nécessaire. Le script n’importe aucun jeton.

Sans `--apply`, la commande n’écrit aucun fichier. Son rapport JSON indique le nombre de veilles examinées (`watchers`), les nouvelles suspensions (`suspended`), les abonnements désactivés (`threads`), les envois retirés de la file active (`held`) et les envois déjà terminés (`preserved`). La valeur `backupId` est prévisionnelle en simulation. Relever celle de l’application effective.

## Appliquer et vérifier

L’opérateur doit d’abord arrêter les deux profils et garder les données sur un disque privé. Refaire la simulation après cet arrêt, puis ajouter `--apply` à la commande validée.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --gitlab-host gitlab.example.org --apply
```

Le script prend les deux verrous `watchers.json.lock` et conserve une archive privée `migration-<empreinte>.json` dans le répertoire Desktop. Elle contient les anciennes données Desktop et sa copie de secours, qui peuvent inclure des conversations privées. Pour Web, elle conserve uniquement l’empreinte de son état éventuel. Le script convertit les anciens curseurs, préserve les brouillons, les tickets et les reçus, et actualise la copie de secours Desktop avec l’état migré. Une nouvelle simulation identique doit indiquer `changed: false`.

- Une veille dont la cible, la session, le profil ou l’instance ne concorde pas reste suspendue. La même identité de veille déjà présente dans Web provoque une suspension côté Desktop.
- Un ancien fil GitLab sans hôte reste dans l’historique. Si aucun propriétaire ne peut être établi ou si une instance auto-hébergée peut correspondre, son abonnement est désactivé. Les veilles de tickets ou demandes de fusion correspondantes restent en pause. L’état conserve le motif dans `migrationReason`.
- Un envoi en cours au moment de la migration, associé à une cible ambiguë ou dépourvu de génération vérifiable passe à `gone`. Vérifier le reçu sur la forge ou dans la session avant de demander une nouvelle action. La migration ne rejoue aucun message et ne change aucune étiquette.

Avant de reprendre les surveillances, vérifier dans chaque profil la session, le dépôt, l’instance et le compte utilisés. La cohérence locale des identifiants ne prouve ni l’existence des sessions ni les droits sur la forge.

## Reprendre ou restaurer

En cas d’interruption, conserver `.migration-en-cours` et l’archive. Après vérification des verrous, relancer d’abord la simulation. La commande reprend le sens de l’opération interrompue, y compris pendant une restauration. Un verrou existant bloque toute écriture. Si un processus est mort, faire vérifier à l’opérateur son identité et l’absence d’autre écrivain avant toute intervention sur le verrou.

Pour revenir aux données originales, fournir l’empreinte de 64 caractères renvoyée par la migration. Garder les deux profils arrêtés.

```sh
node scripts/migrer-etat.mjs --home "$DSH_HOME" --restore "$BACKUP_ID"
node scripts/migrer-etat.mjs --home "$DSH_HOME" --restore "$BACKUP_ID" --apply
```

La restauration vérifie l’empreinte de l’archive et l’état des fichiers. Elle refuse d’effacer des modifications ultérieures. Un état Web initialement absent est retiré uniquement s’il est toujours vierge. Si un profil a déjà évolué ou si l’archive ne correspond plus, conserver toutes les versions et comparer des copies isolées. Les sauvegardes ne sont pas supprimées automatiquement.
