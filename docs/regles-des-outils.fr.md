# Règles des outils et de l’interface

| Règle | Application |
|---|---|
| Idempotence | Un nouvel appel de `watch_start` pour le même dépôt et la même session met à jour la veille existante. |
| Lecture seule | Les consultations `watch_status`, `watch_trace`, `watch_doctor` et `repo_here` servent à observer l’état et le contexte. |
| Une version acquittée ne réveille plus la session | `watch_ack` enregistre la version traitée. Un nouveau commentaire, une réouverture ou une nouvelle révision peut produire un réveil. |
| Identifiants jamais affichés | Les secrets de connexion restent côté serveur. Seuls le nom public et le numéro du compte peuvent apparaître dans l’état d’une veille. |
| Intervalle par défaut | `watch_start` sonde toutes les 60 secondes si aucun intervalle n’est fourni. Le minimum est de 30 secondes. |
| Écritures GitLab confirmées | L’outil `gitlab` exige une surveillance active dans la session courante, le projet exact et `confirm: true` pour commenter ou ajouter une étiquette. |
| État du projet | Avant chaque écriture, `watch_ack`, `gitlab` et les chemins de dépôt `repos/…` ou `repositories/…` de `github` relisent le projet. Un archivage, une désactivation GitHub ou un état non confirmé suspend l’écriture. Les lectures restent possibles selon les droits du compte. |
| Hôte GitHub | L’outil `github` utilise GitHub.com. Fournissez le chemin relatif de l’API REST ou son adresse sous `https://api.github.com/`. Les autres hôtes sont refusés. Les méthodes d’écriture exigent `confirm: true`. |

Pour `watch_status`, `watch_pr_status`, `watch_trace` et `watch_doctor`, DSH détermine la session appelante. Un paramètre fourni par le modèle ne peut pas la remplacer. Les résultats incluent les veilles de cette session et celles qu’elle a déléguées. Sans session, les outils ne montrent aucune veille et ne demandent pas d’inventaire à GitHub. Avec une session et sans dépôt indiqué, `watch_doctor` peut aussi proposer des dépôts accessibles au compte du profil. Ces suggestions ne donnent pas accès aux diagnostics des autres sessions.

## Reconnaître la connexion

Dans `watch_status` et `watch_pr_status`, `forgeAccount` indique le compte associé à la veille. Le numéro identifie ce compte sur la forge et l’hôte indiqués. Un changement de nom conserve le suivi. En cas de changement de numéro, de passage à un accès anonyme ou de perte de la preuve d’identité, vérifiez la connexion dans le profil propriétaire. Rétablissez le compte d’origine et relancez un sondage. Pour changer volontairement de compte, suspendez l’ancienne veille, vérifiez sa boîte d’envoi et créez une veille distincte dans une autre session. Les positions et les messages en attente ne sont pas transférés.

Les indications de `forgeRights` distinguent la lecture du projet (`read`), le commentaire (`comment`), les étiquettes (`label`) et le pilotage des pipelines (`ci`). Une lecture réussie du projet ne prouve pas l’accès à tous ses flux. Un rôle compatible rend une action possible (`possible`). Seule l’opération concernée peut la confirmer (`verified`). Un refus connu vaut `denied` et une information manquante vaut `unknown`. La surveillance de CI reste en consultation. Le dernier état connu ne dispense jamais de vérifier la cible et de confirmer une écriture.

Les veilles anciennes peuvent tenter une première lecture si l’identité reste inconnue. Un refus explicite suspend la tentative. Une connexion GitLab sans jeton autorise les lectures publiques accessibles. Les écritures de dépôt nécessitent une identité vérifiable. Les connexions techniques pour lesquelles la forge ne fournit aucun identifiant de compte ne permettent donc pas ces écritures. L’outil REST GitHub indépendant conserve les opérations hors dépôt, dont le rendu Markdown.

## Traiter un réveil

1. Lisez les consignes du dépôt et choisissez une action pour chaque élément signalé. Limitez les interventions aux éléments du message.
2. Vérifiez toute correction avec des résultats observables. En mode isolé, utilisez le worktree prévu pour la tâche et respectez sa politique de conservation.
3. Convenez des écritures à effectuer sur la forge. Confirmez le traitement avec `watch_ack`, en expliquant une décision de report ou de clôture si elle affecte la suite.

Quand une règle change, contrôlez la description de l’outil, les textes du panneau, le message de réveil et les tests associés. Les structures destinées aux intégrations sont détaillées dans le [contrat JSON](contrat-json.fr.md).
