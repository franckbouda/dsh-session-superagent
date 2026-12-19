# Utiliser l’outil de session GitLab

L’outil `gitlab` intervient sur le projet d’une veille GitLab de la session courante. Il utilise la connexion de cette instance. Il ne demande ni URL, ni jeton, ni commande `gh`. Une veille de tickets cible les tickets et une veille de demandes de fusion cible les demandes de fusion. Une veille du dépôt peut cibler les deux. Les consultations de CI concernent le projet.

## Choisir une action

Relever `watcherId` dans le champ `id` de la veille. Les outils de création `watch_start` et `watch_pr_start` renvoient cet identifiant au format JSON. Le préfixe et l’hôte éventuels font partie de l’identifiant. Le numéro local d’un ticket ou d’une demande de fusion est distinct de l’identifiant natif du projet.

| Valeur de `action` | Paramètres en plus de `watcherId` | Effet |
|---|---|---|
| `detail` | `kind` et `number` | Lire un [ticket](https://docs.gitlab.com/api/issues/) ou une [demande de fusion](https://docs.gitlab.com/api/merge_requests/), son auteur, ses étiquettes et sa description. |
| `comments` | `kind` et `number` | Consulter les [notes](https://docs.gitlab.com/api/notes/) en commençant par les plus récemment modifiées. |
| `pipelines` | Aucun | Lister les [pipelines du projet](https://docs.gitlab.com/api/pipelines/) avec leur référence, leur état et leur commit. |
| `jobs` | `pipelineId` | Consulter les [tâches d’un pipeline](https://docs.gitlab.com/api/jobs/). Les variables et journaux ne sont pas transmis. |
| `comment` | `kind`, `number`, `body`, confirmation et projet vérifié | Publier un commentaire général. La réponse contient le lien du commentaire si GitLab confirme son identité. |
| `label` | `kind`, `number`, `label`, confirmation et projet vérifié | Ajouter une [étiquette existante](https://docs.gitlab.com/api/labels/) sans remplacer la liste actuelle. Une étiquette déjà présente ne déclenche aucune écriture. |

Utiliser `kind: "issue"` pour un ticket ou `kind: "mr"` pour une demande de fusion. Les trois listes acceptent `page`, à partir de 1, avec au plus 20 résultats. En l’absence d’en-tête de pagination, une page pleine peut conduire à une dernière page vide.

Exemple de lecture d’une demande de fusion pour une veille fictive sur GitLab.com.

```json
{
  "action": "detail",
  "watcherId": "pr:gitlab:groupe/projet#session-demo",
  "kind": "mr",
  "number": 42,
  "format": "json"
}
```

Le texte est le format par défaut. Avec `format: "json"`, une réponse réussie contient `schemaVersion: 1`, `ok: true`, `action`, `data` et `nextPage`. Le projet est identifié dans `data.host`, `data.repo` et `data.projectId`. Les listes apparaissent dans `data.items`. Les descriptions et notes trop longues sont abrégées. Une erreur de l’action renvoie `schemaVersion: 1`, `ok: false` et `error` en français.

## Confirmer une écriture

Vérifier le compte, le projet, le type, le numéro et le contenu avec la personne qui demande l’action. Ajouter `confirm: true` uniquement après son accord. Fournir l’identifiant numérique du projet lu précédemment dans `projectId` si la veille ne possède pas encore cet identifiant. Le plugin vérifie le [projet GitLab](https://docs.gitlab.com/api/projects/) par son chemin puis utilise l’identifiant natif pour interroger la ressource et écrire. Un changement de cible, de génération de veille ou de connexion interrompt les étapes suivantes. Une veille suspendue ou en observation seule ne peut pas écrire.

Les commentaires acceptent au plus 10 000 caractères. Une ligne commençant par une barre oblique est refusée pour éviter les commandes rapides GitLab. Il s’agit d’un commentaire général, sans ancrage dans le diff. Pour une étiquette, choisir un nom unique, actif, sans virgule, barre oblique ni portée `::`. Le plugin vérifie que l’étiquette existe avant d’employer `add_labels`. Une suppression concurrente de cette étiquette entre les deux requêtes peut toutefois entraîner sa recréation par GitLab.

Un délai d’attente ou une réponse inattendue après l’envoi peut laisser son résultat incertain. Vérifier le commentaire ou l’étiquette sur GitLab avant toute nouvelle tentative. L’outil ne rejoue pas automatiquement une écriture et ne marque pas le ticket comme traité. L’acquittement de la veille reste une action distincte.

### Marquer un ticket comme traité

Pour `watch_ack`, laissez `comment` désactivé si la note doit rester privée. Avec `comment: true`, retirez les secrets et reformulez les lignes qui commencent par une barre oblique, même après des espaces. Choisissez une seule étiquette sans virgule. Ces protections s’appliquent aussi aux messages déjà en attente. En cas de refus, vérifiez l’état du ticket avant de renvoyer une demande corrigée.
