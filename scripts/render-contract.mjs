// Produire la documentation du contrat public à partir des données de stabilité des champs utilisées dans les
// tests. Les utilisateurs doivent pouvoir consulter ces garanties sans lire les jeux de tests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'contract-stability.json'), 'utf8'))
const language = {
  file: 'contrat-json.fr.md',
  intro: [
    '# Contrat JSON des outils et du panneau de SuperAgent',
    "Les outils proposant `format: 'json'` renvoient un objet qui contient `schemaVersion`. Sa valeur actuelle est `1`.",
    'Les outils `repo_here` et `github` renvoient du texte brut et ajoutent une ligne `[exit code: N]`. Pour obtenir directement les données JSON de GitHub, utilisez `gh api`.',
    'Le [panneau HTTP](#modification-depuis-le-panneau) échange directement du JSON avec le serveur DSH. Ses réponses ne contiennent pas de `schemaVersion`.',
    '**Stabilité des champs.** Un champ stable conserve son nom et son rôle. Un champ expérimental peut changer ou disparaître. Un champ facultatif conserve son nom et apparaît dans certaines situations.',
  ],
  groups: { root: 'Racine', watcher: 'Chaque entrée de `watchers[]`', check: 'Chaque entrée de `checks[]`', result: 'Chaque entrée de `results[]`' },
  columns: '| Champ | Stabilité |',
  levels: { stable: 'Stable', experimental: 'Expérimental', optional: 'Facultatif' },
  footer: ['Chaque nouveau champ doit être déclaré dans `test/fixtures/contract-stability.json`.',
    'Pour actualiser ce document, exécutez `node scripts/render-contract.mjs --write`.'],
}

// Les groupes préfixés par « _ » restent en dehors de la liste des outils.
// Les noms techniques sont tirés du même manifeste que le reste du contrat.
function panelFields(operation) {
  const labels = { request: 'Requête', response: 'Réponse HTTP 200', failure: 'Refus de l’opération' }
  const groups = manifest._watchPanel[operation]
  const levels = ['stable', 'optional']
  if (Object.values(groups).some(group => Object.values(group).includes('experimental'))) levels.push('experimental')
  const table = ['| Emplacement | ' + levels.map(key => language.levels[key]).join(' | ') + ' |',
    '|' + '---|'.repeat(levels.length + 1)]
  for (const [group, fields] of Object.entries(groups)) {
    if (Object.values(fields).some(level => !levels.includes(level))) throw new Error('Stabilité inconnue pour ' + operation + '.' + group)
    const names = level => Object.keys(fields).filter(key => fields[key] === level).map(key => '`' + key + '`').join(', ') || '—'
    table.push('| ' + (labels[group] || '`' + group + '`') + ' | ' + levels.map(names).join(' | ') + ' |')
  }
  return [...table, '']
}

function render() {
  const lines = language.intro.flatMap((paragraph) => [paragraph, ''])
  for (const [tool, groups] of Object.entries(manifest)) {
    if (tool.startsWith('_')) continue
    lines.push('## ' + tool)
    lines.push('')
    for (const [group, fields] of Object.entries(groups)) {
      const where = language.groups[group] || '`' + group + '`'
      lines.push('**' + where + '**')
      lines.push('')
      lines.push(language.columns)
      lines.push('|---|---|')
      for (const [field, level] of Object.entries(fields)) {
        const description = tool === 'watch_doctor' && group === 'root' && field === 'repoScan' && level === 'optional'
          ? 'Inventaire GitHub, ou `null` pour une cible précise, une session absente ou une sélection de veilles exclusivement GitLab ou Gitee. Une session vide peut rechercher des dépôts GitHub sans veille.'
          : language.levels[level] || level
        lines.push('| `' + field + '` | ' + description + ' |')
      }
      lines.push('')
    }
  }
  lines.push(
    "## Suite d’un statut long",
    "",
    "Pour `watch_status` et `watch_pr_status`, l’absence de `page` indique une réponse complète. Si `page.nextCursor` est une chaîne, rappeler le même outil avec `format: 'json'` et cette valeur dans `cursor`. Une valeur nulle indique la dernière page. Les compteurs de session portent sur la sélection complète. Sans session identifiée, la réponse contient `ok: false`, une erreur et une liste vide.",
    "",
    "La position `page.offset` commence à zéro dans les `totalWatchers` veilles locales, suivies des `totalShared` consultations en lecture seule. La présence de `detailOffset` indique que la veille à cette position est répartie sur plusieurs pages. Cumuler ses `detailTotal` lignes, notifications puis décisions ou paires de `seenComments`. Le nombre de notifications non lues reste indépendant de cette projection.",
    "",
    "Si une entrée ne tient pas seule sur une page, `fragment` est un morceau du JSON de cette entrée. Concaténer les fragments de la même position dans `collection`, en suivant `fragmentOffset` jusqu’à `fragmentTotal` points de code Unicode, puis décoder le JSON. Ne jamais utiliser un identifiant incomplet. Si la reprise est refusée, abandonner les pages reçues et recommencer sans curseur.",
    "",
    "## Autres sessions du dépôt",
    "",
    "Dans `GET /session-superagent/state`, `otherSessions` contient les identifiants distincts des autres sessions du même dépôt. La forge, l’instance et le chemin doivent concorder. Si les deux identifiants de projet sont connus, ils doivent aussi correspondre. Une vue limitée à une session renvoie une liste vide.",
    "",
    "## Modification depuis le panneau",
    "",
    "Les chemins commencent par `/session-superagent`. Envoyez un corps JSON à `POST /session-superagent/watch` depuis le panneau DSH. Le tableau de chaque opération distingue la requête, le succès et le refus. Les contrôles communs de méthode, d’origine, de décodage et de portée peuvent renvoyer une erreur avant le traitement de l’action.",
    "",
    "Dans `GET /session-superagent/state`, `sessionUsage` vaut `null` sans session ciblée ou si aucun suivi ne lui est associé. Avec `?sessionId=…`, les compteurs horaires et le plafond concernent uniquement cette session.",
    "",
    "Dans les vues `watch_status` et `GET /session-superagent/state`, les deux anciens noms standard reconnus pour `ackLabel` sont présentés sous le nom « SuperAgent (ancienne étiquette) ». Le retour de ce nom à l’identique lors d’une modification conserve la valeur d’origine de la veille. Les étiquettes personnalisées gardent leur nom. Pour utiliser le réglage de la veille lors d’un acquittement, omettez `label`. La réponse JSON de l’acquittement conserve la valeur technique appliquée.",
    "",
    "L’outil `gitlab` traduit les états dans les réponses en texte. Les champs `state` et `status` du format JSON conservent les codes natifs.",
    "",
    "Sur `GET /session-superagent/state` et dans les veilles de `watch_status`, `nextPollAt` donne l'échéance estimée en UTC, au format ISO 8601. Elle tient compte du premier passage et d'un délai imposé par la forge. Sa valeur est `null` lorsqu'aucun passage automatique n'est prévu. Une collecte en cours ou la suspension de l'ordinateur peut retarder le passage effectif.",
    "",
    'Dans `GET /session-superagent/state`, un suivi suspendu par la migration porte le champ facultatif `migrationPending: true`. Ce champ est absent pour une pause ordinaire. Le panneau se fonde sur cet indicateur et conserve les commandes de modification et de retrait. La reprise reste refusée par le serveur avec HTTP 409 et `code: "migration_pending"` tant que le conflit persiste. Consultez la [résolution des conflits](migration-etat.fr.md#résoudre-une-suspension-de-migration).',
    '',
    '### Vérifier l’accès au dépôt',
    '',
    'Envoyez `action: "previewAccess"` avec la session et le dépôt GitHub ou GitLab. Une instance GitLab privée doit être déclarée dans DSH. En édition, reprenez `id` et `createdAt` de la veille ouverte. Si la session figure aussi dans l’URL, ses deux valeurs doivent correspondre.',
    '',
    '```json',
    '{',
    '  "action": "previewAccess",',
    '  "sessionId": "session-exemple",',
    '  "repo": "gitlab:groupe/projet",',
    '  "repositoryRule": {"families": ["issues", "ci"]}',
    '}',
    '```',
    '',
    ...panelFields('previewAccess'),
    'Le diagnostic consulte la forge sans enregistrer la veille. `provider` vaut `github` ou `gitlab`. `host` désigne l’instance, port compris si nécessaire. `repo` contient le chemin du projet. Conservez l’adresse d’origine pour l’enregistrement, car le chemin seul ne désigne pas la forge.',
    '',
    '- `forgeAccount.status` vaut `verified` si le compte est identifié, `anonymous` pour une lecture publique GitLab ou `unknown` si l’identité reste incertaine. Dans ce dernier cas, vérifiez la connexion puis recommencez. Un refus explicite donne HTTP 403.',
    '- `forgeRights.read` vaut `verified` pour les métadonnées du projet. Les valeurs `comment` et `label` indiquent une possibilité déduite du rôle (`possible`), une restriction connue (`denied`) ou des droits à vérifier (`unknown`). Le diagnostic ne teste aucune écriture.',
    '- `forgeRights.ci` vaut `denied` pour le pilotage des exécutions. La veille peut lire la CI. Le tableau de textes `limits` précise les vérifications restantes, notamment l’accès aux flux sélectionnés au premier relevé.',
    '',
    '| HTTP | Code | Suite à donner |',
    '|---|---|---|',
    '| 400 | `invalid_session`, `invalid_target`, `invalid_rule`, `invalid_identity` | Corriger la session, l’adresse, la règle ou les valeurs de comparaison. |',
    '| 403 | `cross_session_write`, `access_denied` | Ouvrir la session de la veille ou vérifier les droits du compte. |',
    '| 404 | `project_missing` | Vérifier le chemin et la visibilité du projet avec ce compte. |',
    '| 409 | `watcher_changed`, `project_changed`, `account_changed` | Relire la veille et contrôler la destination avant un nouveau diagnostic. |',
    '| 429 | `rate_limited` | Attendre le renouvellement du quota. |',
    '| 503 | `credentials_unavailable`, `access_unknown` | Vérifier le fichier de connexion, le profil et la disponibilité de la forge. |',
    '',
    '### Enregistrer une veille de dépôt',
    '',
    'Envoyez `watchKind: "repository"` sans champ `action`. La clé interne `save` désigne ce cas dans le manifeste. Le tableau présente les champs utiles au contrôle de la cible et de la règle.',
    '',
    ...panelFields('save'),
    'Renvoyez ensemble les trois valeurs reçues du diagnostic, sans les recalculer. `expectedProjectId` est le numéro du projet sous forme de chaîne. `expectedAccountId` est le numéro du compte sous forme de chaîne ou `anonymous`. La valeur `unknown` ne permet pas cet enregistrement. `expectedTarget` est une empreinte opaque qui distingue notamment deux instances attribuant les mêmes numéros.',
    '',
    'Les anciens clients peuvent omettre ces champs. Dès que l’un est fourni, les deux identifiants sont obligatoires et le serveur revérifie la connexion. L’empreinte est comparée si elle est fournie. Tout écart détecté interrompt l’enregistrement.',
    '',
    'À la création, `createOnly: true` empêche de remplacer une veille existante. En édition, transmettez `id`, `createdAt`, la règle ouverte dans `expectedRepositoryRule` et la nouvelle règle dans `repositoryRule`. Si les règles normalisées montrent une modification concurrente, le serveur renvoie HTTP 409 avec `watcher_changed`. Relisez la veille avant de réessayer. Une règle invalide donne HTTP 400.',
    '',
    '### Simuler une règle',
    '',
    'Envoyez `action: "simulate"` avec un événement d’exemple et, de préférence, la règle à tester. La simulation reste locale, sans lecture de la forge ni du journal réel. Elle ne modifie aucun suivi et ne réveille aucune session.',
    '',
    ...panelFields('simulate'),
    '```json',
    '{',
    '  "action": "simulate",',
    '  "repositoryRule": {"preset": "ci-incidents", "delivery": "notify"},',
    '  "event": {"family": "ci", "type": "pipeline", "workflow": "tests", "branch": "main", "status": "success"},',
    '  "previousFailure": true',
    '}',
    '```',
    '',
    'Ici, `decision.matched` vaut `true`, `decision.action` vaut `recovered` et `decision.delivery` vaut `notify`. Avec `previousFailure: false` ou sans ce champ, cette réussite isolée reste `success` et la règle l’écarte (`matched: false`, `delivery: "ignore"`).',
    '',
    'Pour un pipeline, `previousFailure: true` ajoute un échec antérieur sur la même cible. Un objet peut préciser les différences, par exemple `{"branch":"autre"}`. Un échec filtré ou concernant une autre cible ne suffit pas à établir un retour au vert. Une règle, un événement ou un antécédent de pipeline invalide donne HTTP 400.',
    '',
    'Seule la décision pour l’événement courant est renvoyée. `reason` explique le résultat en français. `delivery` indique l’exclusion (`ignore`), le journal seul (`observe`), le panneau sans réveil (`inbox`), le réveil de la session (`notify`) ou le résumé (`digest`). Le champ `action` est propre à la simulation d’un pipeline.',
    '',
    '### Partager l’état d’une veille entre Desktop et Web',
    '',
    '#### Agir sur la version affichée d’un suivi',
    '',
    'Pour les commandes `pause`, `resume`, `poll` et `delete` de `POST /session-superagent/watch`, le panneau recopie le champ opaque `actionRevision` reçu dans `watchers[]` de `GET /session-superagent/state` vers `expectedActionRevision`. Une modification du profil, de la cible, du rôle relevé sur le projet, de la règle, des filtres ou de l’état de pause invalide cette valeur. Le passage du minuteur seul la conserve.',
    '',
    ...panelFields('watcherAction'),
    'En cas de réponse HTTP 409 avec `code: "watcher_changed"`, relisez la liste et faites confirmer la nouvelle cible. Ne rejouez pas la commande automatiquement. Le serveur accepte les anciens clients sans ce champ. Ils ne bénéficient pas de ce contrôle entre affichage et commande.',
    '',
    '#### Consulter les états partagés',
    '',
    'Le tableau ci-dessous rassemble les champs de révision, de migration et de partage de `GET /session-superagent/state?sessionId=…`. Seuls les champs de partage sont absents de la page globale. Le serveur réserve le partage aux sessions vérifiées dans un profil Desktop ou Web compatible. DSH contrôle l’accès au panneau. L’identifiant de session sert à délimiter la vue et ne constitue pas un justificatif d’identité.',
    '',
    ...panelFields('state'),
    'Dans `sharing`, `ownerProfile` désigne le profil local et `readerProfile` l’autre profil du même répertoire DSH. Les valeurs sont `desktop` et `web`. L’objet indique que le panneau peut proposer le partage des veilles locales admissibles.',
    '',
    'Le tableau facultatif `shared` recense les états reçus de l’autre profil. Chaque entrée reprend les champs de la rubrique `shared[]` de [`watch_status`](#watch_status). Ici, `ownerProfile` désigne le profil distant qui surveille le dépôt. Ces entrées en lecture seule (`readOnly: true`) restent séparées de `watchers` et ne déclenchent aucun sondage ni réveil. Un retrait modifie l’ETag de la vue du lecteur. Après une réponse HTTP 200, remplacez la liste précédente, même si `shared` est désormais absent.',
    '',
    '#### Préparer un ajout ou un retrait',
    '',
    'Dans la session de la veille, envoyez les deux requêtes de partage à `POST /session-superagent/watch`, sans paramètre dans l’URL. Utilisez uniquement les champs du tableau correspondant. Commencez par `share-preview` en reprenant `id`, `createdAt` et `sessionId` de la veille. Pour `viewer`, saisissez l’identifiant exact de la session sur l’autre profil. Le panneau n’accède pas à la liste des sessions de cet autre profil.',
    '',
    'La clé `id` comprend au maximum 1 024 caractères et se termine par `#` suivi de `sessionId`. Recopiez la date `createdAt` sans la reformater. Elle permet de distinguer deux veilles successives qui portent la même clé.',
    '',
    'Les identifiants `sessionId` et `viewer` acceptent de 1 à 200 caractères ASCII parmi les lettres, les chiffres et les signes `_ . : @ -`. Le serveur refuse les valeurs `.` et `..`, les sessions internes préfixées par `worker-` et les valeurs ressemblant à des secrets.',
    '',
    '```json',
    '{',
    '  "action": "share-preview",',
    '  "sessionId": "suivi",',
    '  "id": "repo:demo/app#suivi",',
    '  "createdAt": "2026-12-18T07:00:00.000Z",',
    '  "viewer": "lecture"',
    '}',
    '```',
    '',
    ...panelFields('share-preview'),
    'L’aperçu laisse les droits intacts (`applied: false`). Le serveur propose `operation: "grant"` pour autoriser la lecture ou `operation: "revoke"` si cette session dispose déjà du droit. Vérifiez le dépôt, le profil, la session et le sens de l’opération avant de confirmer.',
    '',
    '#### Confirmer le partage ou son retrait',
    '',
    'Après accord, conservez la même cible, remplacez `action` par `share-apply`, ajoutez `confirm: true` et recopiez les champs `operation` et `confirmation` de l’aperçu. L’empreinte `confirmation` comporte 64 caractères hexadécimaux en minuscules. Utilisez celle du panneau, distincte de celle de la commande locale. Une réponse avec `applied: true` confirme le changement pour cette seule session. Les autres lecteurs conservent leurs droits.',
    '',
    ...panelFields('share-apply'),
    '| HTTP | Code | Suite à donner |',
    '|---|---|---|',
    '| 400 | `invalid_share` | Vérifiez les champs JSON et les identifiants de session. Retirez les paramètres de l’URL. |',
    '| 403 | `cross_session_write` | Ouvrez la session de la veille. |',
    '| 403 | `sharing_unavailable` | Vérifiez que Desktop et Web utilisent le même répertoire DSH et les chemins d’état standard. |',
    '| 409 | `share_changed` | Relisez la veille et vérifiez le compte, le projet et les droits. Si l’état est accessible, demandez un nouvel aperçu. |',
    '',
    'Le [guide du partage](migration-etat.fr.md#consulter-une-veille-depuis-lautre-profil) détaille les limites et la commande locale équivalente.',
    '',
    '### Vérifier la couverture par source',
    '',
    'Pour les veilles de dépôt, `watch_status` et la route `state` peuvent fournir `repositoryStatus.sources`. Chaque entrée associe un identifiant `key`, un libellé français `label`, les familles concernées et le résultat du dernier sondage. Le champ `reason` explique le résultat. Le code HTTP est facultatif. Aucun corps d’erreur distant ni identifiant de ressource ne figure dans ces lignes.',
    '',
    'Les valeurs possibles de `status` sont `active` (lecture réussie), `partial` (lecture limitée), `forbidden` (accès refusé), `unavailable` (source inaccessible), `deferred` (quota), `pending` (vérification attendue), `idle` (aucun élément à contrôler) et `relay` (relais uniquement). Une liste absente ne prouve aucun droit. La couverture globale de chaque famille reste dans `coverage`.',
    '',
    '### Retrouver les périodes à vérifier',
    '',
    'Le champ facultatif `repositoryStatus.coverageGaps` est indépendant de la couverture du dernier sondage. Chaque entrée donne le motif `code`, la source `source`, le début `from`, la fin `to` et une explication française `reason`. Les dates ISO en UTC bornent la période de contrôle. Un début inconnu vaut `null`. Les heures correspondent aux observations locales.',
    '',
    'Les motifs sont `delay` (sondage retardé sans relais continu), `interruption` (lecture du dépôt ou d’une source interrompue sans rattrapage confirmé), `retention` (événements expirés), `reset` (journal changé), `visibility` (anciens tickets GitLab de visibilité inconnue), `history` (historique limité), `undated` (dates absentes), `comparison` (comparaison abandonnée), `incident` (incident de CI sorti du suivi), `approvalOrder` (plusieurs approbations ou retraits GitLab peuvent correspondre à une même livraison), `chronology` (remise en ordre des pipelines incomplète) et `grouped` (périodes anciennes regroupées). La source vaut `relay`, une clé de collecte ou `all` pour un retard, une interruption du dépôt ou le regroupement. Une interruption propre à une source conserve sa clé de collecte. La liste contient au plus douze entrées, les plus récentes en premier.',
    '',
    '### Marquer des notifications comme lues',
    '',
    'Avec `delivery: "inbox"`, `watch_status` et la route `state` donnent le nombre de notifications non lues visibles dans `repositoryStatus.unread` et les douze plus anciennes au maximum dans `repositoryStatus.notifications`. Ces deux champs sont absents si la liste est vide. `lastNotifiedAt` indique la dernière remise au panneau. `at` date le changement sur la forge et `notifiedAt` son arrivée dans le panneau.',
    '',
    'En cas de refus de lecture, les listes de décisions et de notifications omettent les ressources concernées. Le compteur `unread` porte sur les entrées visibles. Une ancienne sélection désormais masquée renvoie HTTP 409. Les notifications qui restent sur disque retrouvent leur identifiant au retour des droits.',
    '',
    'Envoyez `action: "mark-read"` à `POST /session-superagent/watch` avec la session, l’identifiant et la date de création de la veille. Le tableau `notificationIds` contient de un à douze `notificationId` distincts issus de la vue. Le champ `id` de la ligne désigne l’événement sur la forge et ne convient pas à cette opération.',
    '',
    ...panelFields('mark-read'),
    'Le serveur renvoie le nombre de lignes retirées (`read`) et le total visible restant (`unread`). Il refuse toute la sélection si une ligne est déjà lue, si la veille a été remplacée ou si un envoi est réservé (409). Une sélection invalide reçoit 400, une session étrangère 403 et un échec de sauvegarde 500. Un clic ne modifie aucun ticket et ne déclenche aucun réveil.',
    '',
  )
  lines.push('---')
  lines.push('')
  lines.push(...language.footer)
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10)
}

const write = process.argv.includes('--write')
const check = process.argv.includes('--check')
const target = join(root, 'docs', language.file)
const text = render()
if (write) writeFileSync(target, text)
if (check) {
  if (!existsSync(target) || readFileSync(target, 'utf8') !== text) {
    console.error('FAIL ' + language.file + ' — node scripts/render-contract.mjs --write')
    process.exitCode = 1
  } else {
    console.log('PASS JSON — fr')
  }
}
if (!write && !check) console.log(text)
