# Contrat JSON des outils de SuperAgent

Les outils proposant `format: 'json'` renvoient un objet qui contient `schemaVersion`. Sa valeur actuelle est `1`.

Les outils `repo_here` et `github` renvoient du texte brut et ajoutent une ligne `[exit code: N]`. Pour obtenir directement les données JSON de GitHub, utilisez `gh api`.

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

## watch_doctor

**Racine**

| Champ | Stabilité |
|---|---|
| `schemaVersion` | Stable |
| `checks` | Stable |
| `repoScan` | Facultatif |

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

## Modification depuis le panneau

Dans `GET /state`, `sessionUsage` vaut `null` sans session ciblée ou si aucun suivi ne lui est associé. Avec `?sessionId=…`, les compteurs horaires et le plafond concernent uniquement cette session.

Sur `GET /state` et dans les veilles de `watch_status`, `nextPollAt` donne l'échéance estimée en UTC, au format ISO 8601. Elle tient compte du premier passage et d'un délai imposé par la forge. Sa valeur est `null` lorsqu'aucun passage automatique n'est prévu. Une collecte en cours ou la suspension de l'ordinateur peut retarder le passage effectif.

Lors de la modification d'une surveillance de dépôt, `POST /watch` accepte `expectedRepositoryRule`, la règle affichée à l'ouverture du formulaire, avec `repositoryRule`, la règle souhaitée. Le serveur compare les valeurs normalisées et renvoie HTTP 409 avec le code `watcher_changed` si la règle a changé. Il faut relire la surveillance avant d'enregistrer à nouveau. Une règle de comparaison invalide renvoie HTTP 400. La création peut imposer `createOnly: true` pour refuser tout remplacement.

---

Chaque nouveau champ doit être déclaré dans `test/fixtures/contract-stability.json`.
Pour actualiser ce document, exécutez `node scripts/render-contract.mjs --write`.
