# Contrat JSON des outils et du panneau de SuperAgent

Les outils proposant `format: 'json'` renvoient un objet qui contient `schemaVersion`. Sa valeur actuelle est `1`.

Les outils `repo_here` et `github` renvoient du texte brut et ajoutent une ligne `[exit code: N]`. Pour obtenir directement les données JSON de GitHub, utilisez `gh api`.

Le [panneau HTTP](#modification-depuis-le-panneau) échange directement du JSON avec le serveur DSH. Ses réponses ne contiennent pas de `schemaVersion`.

**Stabilité des champs.** Un champ stable conserve son nom et son rôle. Un champ expérimental peut changer ou disparaître. Un champ facultatif conserve son nom et apparaît dans certaines situations.

## watch_status

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `session` | Stable |
| `watchers` | Stable |
| `shared` | Facultatif |
| `prWatchersOnly` | Facultatif |
| `hint` | Facultatif |
| `page` | Facultatif |
| `ok` | Facultatif |
| `error` | Facultatif |

**`page`**

| Champ | Stabilité |
|---|---|
| `offset` | Stable |
| `totalWatchers` | Stable |
| `totalShared` | Stable |
| `nextCursor` | Stable |
| `detailOffset` | Facultatif |
| `detailTotal` | Facultatif |
| `collection` | Facultatif |
| `fragmentOffset` | Facultatif |
| `fragmentTotal` | Facultatif |
| `fragment` | Facultatif |

**`shared[]`**

| Champ | Stabilité |
|---|---|
| `ownerProfile` | Stable |
| `readOnly` | Stable |
| `provider` | Stable |
| `host` | Stable |
| `repo` | Stable |
| `kind` | Stable |
| `status` | Stable |
| `lastPoll` | Stable |
| `lastCompleteAt` | Stable |

**`session`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `used` | Stable |
| `cap` | Stable |
| `capped` | Stable |
| `suggest` | Stable |

**Chaque entrée de `watchers[]`**

| Champ | Stabilité |
|---|---|
| `repo` | Stable |
| `provider` | Stable |
| `host` | Facultatif |
| `executionMode` | Stable |
| `sessionId` | Stable |
| `enabled` | Stable |
| `intervalSec` | Stable |
| `nextPollAt` | Facultatif |
| `observe` | Stable |
| `isolated` | Stable |
| `activeHours` | Stable |
| `labels` | Stable |
| `onlyAssigned` | Stable |
| `onlyNewComments` | Stable |
| `batchLimit` | Stable |
| `maxWakesPerHour` | Stable |
| `sessionMaxWakes` | Stable |
| `isolateKeepDays` | Stable |
| `maxIsolated` | Stable |
| `ackLabel` | Stable |
| `workdir` | Stable |
| `priority` | Stable |
| `ignoreLabels` | Stable |
| `assignee` | Stable |
| `allowAuthors` | Stable |
| `deferReason` | Stable |
| `lastDeferred` | Expérimental |
| `silentWakes` | Stable |
| `cursor` | Expérimental |
| `lastPoll` | Stable |
| `poll` | Facultatif |
| `lastWake` | Stable |
| `lastError` | Stable |
| `lastErrorKind` | Stable |
| `id` | Facultatif |
| `kind` | Facultatif |
| `repositoryRule` | Facultatif |
| `repositoryStatus` | Facultatif |
| `forgeAccount` | Facultatif |
| `forgeRights` | Facultatif |

**`repositoryRule`**

| Champ | Stabilité |
|---|---|
| `trustedBots` | Facultatif |
| `priorities` | Facultatif |
| `jobNames` | Facultatif |
| `stages` | Facultatif |
| `pushKinds` | Facultatif |

**`repositoryStatus.decisions[]`**

| Champ | Stabilité |
|---|---|
| `pushKind` | Facultatif |
| `commits` | Facultatif |

**`repositoryStatus`**

| Champ | Stabilité |
|---|---|
| `unread` | Facultatif |
| `notifications` | Facultatif |
| `lastNotifiedAt` | Facultatif |
| `sources` | Facultatif |
| `coverageGaps` | Facultatif |

**`repositoryStatus.coverageGaps[]`**

| Champ | Stabilité |
|---|---|
| `code` | Stable |
| `source` | Stable |
| `from` | Stable |
| `to` | Stable |
| `reason` | Stable |

**`repositoryStatus.sources[]`**

| Champ | Stabilité |
|---|---|
| `key` | Stable |
| `label` | Stable |
| `families` | Stable |
| `status` | Stable |
| `reason` | Stable |
| `httpStatus` | Facultatif |

**`repositoryStatus.notifications[]`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `notificationId` | Stable |
| `at` | Stable |
| `notifiedAt` | Stable |
| `title` | Stable |
| `action` | Stable |
| `family` | Stable |
| `type` | Stable |
| `branch` | Facultatif |
| `url` | Facultatif |

## watch_doctor

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `checks` | Stable |
| `repoScan` | Inventaire GitHub, ou `null` pour une cible précise, une session absente ou une sélection de veilles exclusivement GitLab ou Gitee. Une session vide peut rechercher des dépôts GitHub sans veille. |

**Chaque entrée de `checks[]`**

| Champ | Stabilité |
|---|---|
| `status` | Stable |
| `text` | Stable |

## watch_trace

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `number` | Stable |
| `results` | Stable |

**Chaque entrée de `results[]`**

| Champ | Stabilité |
|---|---|
| `number` | Stable |
| `repo` | Stable |
| `seen` | Stable |
| `reported` | Stable |
| `filtered` | Stable |
| `wakes` | Stable |
| `verdict` | Stable |
| `absorbed` | Stable |

**`filteredItem`**

| Champ | Stabilité |
|---|---|
| `at` | Stable |
| `reason` | Stable |
| `title` | Expérimental |

**`wakeItem`**

| Champ | Stabilité |
|---|---|
| `at` | Stable |
| `ok` | Stable |
| `reason` | Stable |

**`absorbedItem`**

| Champ | Stabilité |
|---|---|
| `at` | Stable |
| `title` | Expérimental |

## watch_start

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `repo` | Stable |
| `sessionId` | Stable |
| `id` | Stable |
| `intervalSec` | Stable |
| `flags` | Stable |
| `filters` | Stable |
| `updated` | Stable |
| `observe` | Stable |
| `isolated` | Stable |
| `activeHours` | Stable |
| `repos` | Stable |
| `repositoryRule` | Facultatif |

**`reposItem`**

| Champ | Stabilité |
|---|---|
| `repo` | Stable |
| `id` | Stable |
| `updated` | Stable |

## watch_stop

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `id` | Stable |
| `repo` | Stable |

## watch_ack

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `repo` | Stable |
| `label` | Stable |
| `acked` | Stable |
| `at` | Stable |
| `labelNote` | Stable |
| `commented` | Facultatif |
| `failed` | Facultatif |

**`failed`**

| Champ | Stabilité |
|---|---|
| `number` | Stable |
| `text` | Stable |
| `kind` | Stable |
| `retryable` | Stable |
| `advice` | Stable |
| `phase` | Stable |

## hub_route

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `targetSessionId` | Stable |
| `ruleId` | Stable |
| `reason` | Stable |
| `candidates` | Stable |
| `skipped` | Stable |
| `recorded` | Stable |
| `rejectedTarget` | Facultatif |
| `why` | Facultatif |
| `whyText` | Facultatif |
| `pool` | Facultatif |
| `droppedByCap` | Facultatif |
| `recordSkippedReason` | Facultatif |

**`skipped`**

| Champ | Stabilité |
|---|---|
| `ruleId` | Stable |
| `reason` | Stable |

## hub_inbox

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `count` | Stable |
| `entries` | Stable |
| `decisionStats` | Facultatif |

**`entries`**

| Champ | Stabilité |
|---|---|
| `subject` | Stable |
| `reason` | Stable |
| `at` | Stable |
| `why` | Facultatif |
| `whyText` | Facultatif |
| `ruleId` | Facultatif |
| `candidates` | Facultatif |
| `pool` | Facultatif |
| `seenCount` | Facultatif |

## sat_presets

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `source` | Stable |
| `sources` | Stable |
| `presets` | Stable |
| `partial` | Stable |
| `note` | Facultatif |
| `unnamed` | Facultatif |
| `unnamedNote` | Facultatif |
| `reason` | Facultatif |

**`presets`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `name` | Expérimental |
| `description` | Expérimental |
| `source` | Expérimental |
| `hasName` | Stable |
| `hasDescription` | Stable |

## watch_pr_status

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `session` | Stable |
| `watchers` | Stable |
| `page` | Facultatif |
| `ok` | Facultatif |
| `error` | Facultatif |

**`page`**

| Champ | Stabilité |
|---|---|
| `offset` | Stable |
| `totalWatchers` | Stable |
| `totalShared` | Stable |
| `nextCursor` | Stable |
| `detailOffset` | Facultatif |
| `detailTotal` | Facultatif |
| `collection` | Facultatif |
| `fragmentOffset` | Facultatif |
| `fragmentTotal` | Facultatif |
| `fragment` | Facultatif |

**`session`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `used` | Stable |
| `cap` | Stable |
| `capped` | Stable |

**Chaque entrée de `watchers[]`**

| Champ | Stabilité |
|---|---|
| `receipt` | Stable |
| `id` | Stable |
| `repo` | Stable |
| `provider` | Stable |
| `sessionId` | Stable |
| `kind` | Stable |
| `enabled` | Stable |
| `intervalSec` | Stable |
| `seenComments` | Stable |
| `tracked` | Stable |
| `observe` | Stable |
| `activeHours` | Stable |
| `audit` | Stable |
| `adversarialAudit` | Stable |
| `auditMode` | Stable |
| `goal` | Stable |
| `deferReason` | Facultatif |
| `lastDeferred` | Facultatif |
| `lastPoll` | Facultatif |
| `lastWake` | Facultatif |
| `lastWakeCount` | Stable |
| `consecutiveFailures` | Stable |
| `nextAt` | Facultatif |
| `lastError` | Facultatif |
| `forgeAccount` | Facultatif |
| `forgeRights` | Facultatif |
| `host` | Facultatif |

## watch_pr_start

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `repo` | Stable |
| `provider` | Stable |
| `sessionId` | Stable |
| `id` | Stable |
| `kind` | Stable |
| `intervalSec` | Stable |
| `seenComments` | Stable |
| `updated` | Facultatif |
| `audit` | Facultatif |
| `adversarialAudit` | Facultatif |
| `auditMode` | Facultatif |
| `observe` | Facultatif |
| `activeHours` | Facultatif |
| `flags` | Facultatif |
| `repos` | Facultatif |

## watch_pr_stop

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `id` | Stable |
| `repo` | Stable |

## watch_pr_ack

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `id` | Stable |
| `repo` | Stable |
| `provider` | Stable |
| `pr` | Stable |
| `before` | Stable |
| `seenCommentId` | Stable |
| `moved` | Stable |
| `error` | Facultatif |

## modular_records

**`record`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `threadKey` | Stable |
| `status` | Stable |
| `ownerSessionId` | Stable |
| `workdir` | Stable |
| `assignmentId` | Stable |
| `resumeCount` | Stable |
| `createdAt` | Stable |
| `updatedAt` | Stable |
| `endedAt` | Stable |
| `endReason` | Stable |
| `title` | Stable |
| `history` | Stable |
| `historyCount` | Stable |

**`assignment`**

| Champ | Stabilité |
|---|---|
| `id` | Stable |
| `ticketId` | Stable |
| `sessionId` | Stable |
| `workdir` | Stable |
| `status` | Stable |
| `attempts` | Stable |

**`ackChannel`**

| Champ | Stabilité |
|---|---|
| `assignmentId` | Facultatif |

**`ackReceipt`**

| Champ | Stabilité |
|---|---|
| `cursor` | Stable |

**`handled`**

| Champ | Stabilité |
|---|---|
| `cursor` | Stable |
| `round` | Stable |
| `at` | Stable |
| `ackSource` | Facultatif |

**`workerResumeFailure`**

| Champ | Stabilité |
|---|---|
| `error` | Stable |

## gitlab

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `ok` | Stable |
| `action` | Facultatif |
| `data` | Facultatif |
| `nextPage` | Facultatif |
| `error` | Facultatif |

## Suite d’un statut long

Pour `watch_status` et `watch_pr_status`, l’absence de `page` indique une réponse complète. Si `page.nextCursor` est une chaîne, rappeler le même outil avec `format: 'json'` et cette valeur dans `cursor`. Une valeur nulle indique la dernière page. Les compteurs de session portent sur la sélection complète. Sans session identifiée, la réponse contient `ok: false`, une erreur et une liste vide.

La position `page.offset` commence à zéro dans les `totalWatchers` veilles locales, suivies des `totalShared` consultations en lecture seule. La présence de `detailOffset` indique que la veille à cette position est répartie sur plusieurs pages. Cumuler ses `detailTotal` lignes, notifications puis décisions ou paires de `seenComments`. Le nombre de notifications non lues reste indépendant de cette projection.

Si une entrée ne tient pas seule sur une page, `fragment` est un morceau du JSON de cette entrée. Concaténer les fragments de la même position dans `collection`, en suivant `fragmentOffset` jusqu’à `fragmentTotal` points de code Unicode, puis décoder le JSON. Ne jamais utiliser un identifiant incomplet. Si la reprise est refusée, abandonner les pages reçues et recommencer sans curseur.

## Autres sessions du dépôt

Dans `GET /session-superagent/state`, `otherSessions` contient les identifiants distincts des autres sessions du même dépôt. La forge, l’instance et le chemin doivent concorder. Si les deux identifiants de projet sont connus, ils doivent aussi correspondre. Une vue limitée à une session renvoie une liste vide.

## Modification depuis le panneau

Les chemins commencent par `/session-superagent`. Envoyez un corps JSON à `POST /session-superagent/watch` depuis le panneau DSH. Le tableau de chaque opération distingue la requête, le succès et le refus. Les contrôles communs de méthode, d’origine, de décodage et de portée peuvent renvoyer une erreur avant le traitement de l’action.

Dans `GET /session-superagent/state`, `sessionUsage` vaut `null` sans session ciblée ou si aucun suivi ne lui est associé. Avec `?sessionId=…`, les compteurs horaires et le plafond concernent uniquement cette session.

Dans les vues `watch_status` et `GET /session-superagent/state`, les deux anciens noms standard reconnus pour `ackLabel` sont présentés sous le nom « SuperAgent (ancienne étiquette) ». Le retour de ce nom à l’identique lors d’une modification conserve la valeur d’origine de la veille. Les étiquettes personnalisées gardent leur nom. Pour utiliser le réglage de la veille lors d’un acquittement, omettez `label`. La réponse JSON de l’acquittement conserve la valeur technique appliquée.

L’outil `gitlab` traduit les états dans les réponses en texte. Les champs `state` et `status` du format JSON conservent les codes natifs.

Sur `GET /session-superagent/state` et dans les veilles de `watch_status`, `nextPollAt` donne l'échéance estimée en UTC, au format ISO 8601. Elle tient compte du premier passage et d'un délai imposé par la forge. Sa valeur est `null` lorsqu'aucun passage automatique n'est prévu. Une collecte en cours ou la suspension de l'ordinateur peut retarder le passage effectif.

Dans `GET /session-superagent/state`, un suivi suspendu par la migration porte le champ facultatif `migrationPending: true`. Ce champ est absent pour une pause ordinaire. Le panneau se fonde sur cet indicateur et conserve les commandes de modification et de retrait. La reprise reste refusée par le serveur avec HTTP 409 et `code: "migration_pending"` tant que le conflit persiste. Consultez la [résolution des conflits](migration-etat.fr.md#résoudre-une-suspension-de-migration).

### Vérifier l’accès au dépôt

Envoyez `action: "previewAccess"` avec la session et le dépôt GitHub ou GitLab. Une instance GitLab privée doit être déclarée dans DSH. En édition, reprenez `id` et `createdAt` de la veille ouverte. Si la session figure aussi dans l’URL, ses deux valeurs doivent correspondre.

```json
{
  "action": "previewAccess",
  "sessionId": "session-exemple",
  "repo": "gitlab:groupe/projet",
  "repositoryRule": {"families": ["issues", "ci"]}
}
```

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `sessionId`, `repo` | `watchKind`, `repositoryRule`, `id`, `createdAt`, `expectedProjectId`, `expectedAccountId`, `expectedTarget` |
| Réponse HTTP 200 | `ok`, `provider`, `host`, `repo`, `projectId`, `forgeAccount`, `forgeRights`, `limits`, `expectedProjectId`, `expectedAccountId`, `expectedTarget` | — |
| `forgeAccount` | `provider`, `host`, `status` | `id`, `login` |
| `forgeRights` | `read`, `comment`, `label`, `ci` | — |
| Refus de l’opération | `ok`, `code`, `error` | — |

Le diagnostic consulte la forge sans enregistrer la veille. `provider` vaut `github` ou `gitlab`. `host` désigne l’instance, port compris si nécessaire. `repo` contient le chemin du projet. Conservez l’adresse d’origine pour l’enregistrement, car le chemin seul ne désigne pas la forge.

- `forgeAccount.status` vaut `verified` si le compte est identifié, `anonymous` pour une lecture publique GitLab ou `unknown` si l’identité reste incertaine. Dans ce dernier cas, vérifiez la connexion puis recommencez. Un refus explicite donne HTTP 403.
- `forgeRights.read` vaut `verified` pour les métadonnées du projet. Les valeurs `comment` et `label` indiquent une possibilité déduite du rôle (`possible`), une restriction connue (`denied`) ou des droits à vérifier (`unknown`). Le diagnostic ne teste aucune écriture.
- `forgeRights.ci` vaut `denied` pour le pilotage des exécutions. La veille peut lire la CI. Le tableau de textes `limits` précise les vérifications restantes, notamment l’accès aux flux sélectionnés au premier relevé.

| HTTP | Code | Suite à donner |
|---|---|---|
| 400 | `invalid_session`, `invalid_target`, `invalid_rule`, `invalid_identity` | Corriger la session, l’adresse, la règle ou les valeurs de comparaison. |
| 403 | `cross_session_write`, `access_denied` | Ouvrir la session de la veille ou vérifier les droits du compte. |
| 404 | `project_missing` | Vérifier le chemin et la visibilité du projet avec ce compte. |
| 409 | `watcher_changed`, `project_changed`, `account_changed` | Relire la veille et contrôler la destination avant un nouveau diagnostic. |
| 429 | `rate_limited` | Attendre le renouvellement du quota. |
| 503 | `credentials_unavailable`, `access_unknown` | Vérifier le fichier de connexion, le profil et la disponibilité de la forge. |

### Enregistrer une veille de dépôt

Envoyez `watchKind: "repository"` sans champ `action`. La clé interne `save` désigne ce cas dans le manifeste. Le tableau présente les champs utiles au contrôle de la cible et de la règle.

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `sessionId`, `repo`, `watchKind` | `createOnly`, `id`, `createdAt`, `repositoryRule`, `expectedRepositoryRule`, `expectedProjectId`, `expectedAccountId`, `expectedTarget`, `enabled`, `intervalSec` |
| Réponse HTTP 200 | `ok`, `id`, `repo`, `intervalSec`, `enabled`, `warnings` | — |
| Refus de l’opération | `error` | `ok`, `code`, `id` |

Renvoyez ensemble les trois valeurs reçues du diagnostic, sans les recalculer. `expectedProjectId` est le numéro du projet sous forme de chaîne. `expectedAccountId` est le numéro du compte sous forme de chaîne ou `anonymous`. La valeur `unknown` ne permet pas cet enregistrement. `expectedTarget` est une empreinte opaque qui distingue notamment deux instances attribuant les mêmes numéros.

Les anciens clients peuvent omettre ces champs. Dès que l’un est fourni, les deux identifiants sont obligatoires et le serveur revérifie la connexion. L’empreinte est comparée si elle est fournie. Tout écart détecté interrompt l’enregistrement.

À la création, `createOnly: true` empêche de remplacer une veille existante. En édition, transmettez `id`, `createdAt`, la règle ouverte dans `expectedRepositoryRule` et la nouvelle règle dans `repositoryRule`. Si les règles normalisées montrent une modification concurrente, le serveur renvoie HTTP 409 avec `watcher_changed`. Relisez la veille avant de réessayer. Une règle invalide donne HTTP 400.

### Simuler une règle

Envoyez `action: "simulate"` avec un événement d’exemple et, de préférence, la règle à tester. La simulation reste locale, sans lecture de la forge ni du journal réel. Elle ne modifie aucun suivi et ne réveille aucune session.

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `event` | `repositoryRule`, `previousFailure`, `sessionId` |
| Réponse HTTP 200 | `ok`, `decision` | — |
| `decision` | `matched`, `delivery`, `reason` | `action` |
| Refus de l’opération | `ok`, `error` | — |

```json
{
  "action": "simulate",
  "repositoryRule": {"preset": "ci-incidents", "delivery": "notify"},
  "event": {"family": "ci", "type": "pipeline", "workflow": "tests", "branch": "main", "status": "success"},
  "previousFailure": true
}
```

Ici, `decision.matched` vaut `true`, `decision.action` vaut `recovered` et `decision.delivery` vaut `notify`. Avec `previousFailure: false` ou sans ce champ, cette réussite isolée reste `success` et la règle l’écarte (`matched: false`, `delivery: "ignore"`).

Pour un pipeline, `previousFailure: true` ajoute un échec antérieur sur la même cible. Un objet peut préciser les différences, par exemple `{"branch":"autre"}`. Un échec filtré ou concernant une autre cible ne suffit pas à établir un retour au vert. Une règle, un événement ou un antécédent de pipeline invalide donne HTTP 400.

Seule la décision pour l’événement courant est renvoyée. `reason` explique le résultat en français. `delivery` indique l’exclusion (`ignore`), le journal seul (`observe`), le panneau sans réveil (`inbox`), le réveil de la session (`notify`) ou le résumé (`digest`). Le champ `action` est propre à la simulation d’un pipeline.

### Partager l’état d’une veille entre Desktop et Web

#### Agir sur la version affichée d’un suivi

Pour les commandes `pause`, `resume`, `poll` et `delete` de `POST /session-superagent/watch`, le panneau recopie le champ opaque `actionRevision` reçu dans `watchers[]` de `GET /session-superagent/state` vers `expectedActionRevision`. Une modification du profil, de la cible, du rôle relevé sur le projet, de la règle, des filtres ou de l’état de pause invalide cette valeur. Le passage du minuteur seul la conserve.

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `id` | `sessionId`, `createdAt`, `expectedActionRevision`, `catchUp` |

En cas de réponse HTTP 409 avec `code: "watcher_changed"`, relisez la liste et faites confirmer la nouvelle cible. Ne rejouez pas la commande automatiquement. Le serveur accepte les anciens clients sans ce champ. Ils ne bénéficient pas de ce contrôle entre affichage et commande.

#### Consulter les états partagés

Le tableau ci-dessous rassemble les champs de révision, de migration et de partage de `GET /session-superagent/state?sessionId=…`. Seuls les champs de partage sont absents de la page globale. Le serveur réserve le partage aux sessions vérifiées dans un profil Desktop ou Web compatible. DSH contrôle l’accès au panneau. L’identifiant de session sert à délimiter la vue et ne constitue pas un justificatif d’identité.

| Emplacement | Stable | Facultatif |
|---|---|---|
| `watchers[]` | — | `actionRevision`, `migrationPending` |
| Réponse HTTP 200 | — | `sharing`, `shared` |
| `sharing` | `ownerProfile`, `readerProfile` | — |

Dans `sharing`, `ownerProfile` désigne le profil local et `readerProfile` l’autre profil du même répertoire DSH. Les valeurs sont `desktop` et `web`. L’objet indique que le panneau peut proposer le partage des veilles locales admissibles.

Le tableau facultatif `shared` recense les états reçus de l’autre profil. Chaque entrée reprend les champs de la rubrique `shared[]` de [`watch_status`](#watch_status). Ici, `ownerProfile` désigne le profil distant qui surveille le dépôt. Ces entrées en lecture seule (`readOnly: true`) restent séparées de `watchers` et ne déclenchent aucun sondage ni réveil. Un retrait modifie l’ETag de la vue du lecteur. Après une réponse HTTP 200, remplacez la liste précédente, même si `shared` est désormais absent.

#### Préparer un ajout ou un retrait

Dans la session de la veille, envoyez les deux requêtes de partage à `POST /session-superagent/watch`, sans paramètre dans l’URL. Utilisez uniquement les champs du tableau correspondant. Commencez par `share-preview` en reprenant `id`, `createdAt` et `sessionId` de la veille. Pour `viewer`, saisissez l’identifiant exact de la session sur l’autre profil. Le panneau n’accède pas à la liste des sessions de cet autre profil.

La clé `id` comprend au maximum 1 024 caractères et se termine par `#` suivi de `sessionId`. Recopiez la date `createdAt` sans la reformater. Elle permet de distinguer deux veilles successives qui portent la même clé.

Les identifiants `sessionId` et `viewer` acceptent de 1 à 200 caractères ASCII parmi les lettres, les chiffres et les signes `_ . : @ -`. Le serveur refuse les valeurs `.` et `..`, les sessions internes préfixées par `worker-` et les valeurs ressemblant à des secrets.

```json
{
  "action": "share-preview",
  "sessionId": "suivi",
  "id": "repo:demo/app#suivi",
  "createdAt": "2026-12-18T07:00:00.000Z",
  "viewer": "lecture"
}
```

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `sessionId`, `id`, `createdAt`, `viewer` | — |
| Réponse HTTP 200 | `ok`, `operation`, `ownerProfile`, `readerProfile`, `applied`, `confirmation` | — |
| Refus de l’opération | `ok`, `code`, `error` | — |

L’aperçu laisse les droits intacts (`applied: false`). Le serveur propose `operation: "grant"` pour autoriser la lecture ou `operation: "revoke"` si cette session dispose déjà du droit. Vérifiez le dépôt, le profil, la session et le sens de l’opération avant de confirmer.

#### Confirmer le partage ou son retrait

Après accord, conservez la même cible, remplacez `action` par `share-apply`, ajoutez `confirm: true` et recopiez les champs `operation` et `confirmation` de l’aperçu. L’empreinte `confirmation` comporte 64 caractères hexadécimaux en minuscules. Utilisez celle du panneau, distincte de celle de la commande locale. Une réponse avec `applied: true` confirme le changement pour cette seule session. Les autres lecteurs conservent leurs droits.

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `sessionId`, `id`, `createdAt`, `viewer`, `operation`, `confirmation`, `confirm` | — |
| Réponse HTTP 200 | `ok`, `operation`, `ownerProfile`, `readerProfile`, `applied` | — |
| Refus de l’opération | `ok`, `code`, `error` | — |

| HTTP | Code | Suite à donner |
|---|---|---|
| 400 | `invalid_share` | Vérifiez les champs JSON et les identifiants de session. Retirez les paramètres de l’URL. |
| 403 | `cross_session_write` | Ouvrez la session de la veille. |
| 403 | `sharing_unavailable` | Vérifiez que Desktop et Web utilisent le même répertoire DSH et les chemins d’état standard. |
| 409 | `share_changed` | Relisez la veille et vérifiez le compte, le projet et les droits. Si l’état est accessible, demandez un nouvel aperçu. |

Le [guide du partage](migration-etat.fr.md#consulter-une-veille-depuis-lautre-profil) détaille les limites et la commande locale équivalente.

### Vérifier la couverture par source

Pour les veilles de dépôt, `watch_status` et la route `state` peuvent fournir `repositoryStatus.sources`. Chaque entrée associe un identifiant `key`, un libellé français `label`, les familles concernées et le résultat du dernier sondage. Le champ `reason` explique le résultat. Le code HTTP est facultatif. Aucun corps d’erreur distant ni identifiant de ressource ne figure dans ces lignes.

Les valeurs possibles de `status` sont `active` (lecture réussie), `partial` (lecture limitée), `forbidden` (accès refusé), `unavailable` (source inaccessible), `deferred` (quota), `pending` (vérification attendue), `idle` (aucun élément à contrôler) et `relay` (relais uniquement). Une liste absente ne prouve aucun droit. La couverture globale de chaque famille reste dans `coverage`.

### Retrouver les périodes à vérifier

Le champ facultatif `repositoryStatus.coverageGaps` est indépendant de la couverture du dernier sondage. Chaque entrée donne le motif `code`, la source `source`, le début `from`, la fin `to` et une explication française `reason`. Les dates ISO en UTC bornent la période de contrôle. Un début inconnu vaut `null`. Les heures correspondent aux observations locales.

Les motifs sont `delay` (sondage retardé sans relais continu), `interruption` (lecture du dépôt ou d’une source interrompue sans rattrapage confirmé), `retention` (événements expirés), `reset` (journal changé), `visibility` (anciens tickets GitLab de visibilité inconnue), `history` (historique limité), `undated` (dates absentes), `comparison` (comparaison abandonnée), `incident` (incident de CI sorti du suivi), `approvalOrder` (plusieurs approbations ou retraits GitLab peuvent correspondre à une même livraison), `chronology` (remise en ordre des pipelines incomplète) et `grouped` (périodes anciennes regroupées). La source vaut `relay`, une clé de collecte ou `all` pour un retard, une interruption du dépôt ou le regroupement. Une interruption propre à une source conserve sa clé de collecte. La liste contient au plus douze entrées, les plus récentes en premier.

### Marquer des notifications comme lues

Avec `delivery: "inbox"`, `watch_status` et la route `state` donnent le nombre de notifications non lues visibles dans `repositoryStatus.unread` et les douze plus anciennes au maximum dans `repositoryStatus.notifications`. Ces deux champs sont absents si la liste est vide. `lastNotifiedAt` indique la dernière remise au panneau. `at` date le changement sur la forge et `notifiedAt` son arrivée dans le panneau.

En cas de refus de lecture, les listes de décisions et de notifications omettent les ressources concernées. Le compteur `unread` porte sur les entrées visibles. Une ancienne sélection désormais masquée renvoie HTTP 409. Les notifications qui restent sur disque retrouvent leur identifiant au retour des droits.

Envoyez `action: "mark-read"` à `POST /session-superagent/watch` avec la session, l’identifiant et la date de création de la veille. Le tableau `notificationIds` contient de un à douze `notificationId` distincts issus de la vue. Le champ `id` de la ligne désigne l’événement sur la forge et ne convient pas à cette opération.

| Emplacement | Stable | Facultatif |
|---|---|---|
| Requête | `action`, `sessionId`, `id`, `createdAt`, `notificationIds` | — |
| Réponse HTTP 200 | `ok`, `read`, `unread` | — |
| Refus de l’opération | `ok`, `code`, `error` | — |

Le serveur renvoie le nombre de lignes retirées (`read`) et le total visible restant (`unread`). Il refuse toute la sélection si une ligne est déjà lue, si la veille a été remplacée ou si un envoi est réservé (409). Une sélection invalide reçoit 400, une session étrangère 403 et un échec de sauvegarde 500. Un clic ne modifie aucun ticket et ne déclenche aucun réveil.

---

Chaque nouveau champ doit être déclaré dans `test/fixtures/contract-stability.json`.
Pour actualiser ce document, exécutez `node scripts/render-contract.mjs --write`.
