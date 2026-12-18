# Règles des outils et de l’interface

| Règle | Application |
|---|---|
| Idempotence | Un nouvel appel de `watch_start` pour le même dépôt et la même session met à jour la veille existante. |
| Lecture seule | Les consultations `watch_status`, `watch_trace`, `watch_doctor` et `repo_here` servent à observer l’état et le contexte. |
| Une version acquittée ne réveille plus la session | `watch_ack` enregistre la version traitée. Un nouveau commentaire, une réouverture ou une nouvelle révision peut produire un réveil. |
| Identifiants jamais affichés | Les réglages d’authentification exposent l’état de configuration. Le plugin utilise les jetons côté serveur. |
| Intervalle par défaut | `watch_start` sonde toutes les 60 secondes si aucun intervalle n’est fourni. Le minimum est de 30 secondes. |
| Écritures GitLab confirmées | L’outil `gitlab` exige une surveillance active dans la session courante, le projet exact et `confirm: true` pour commenter ou ajouter une étiquette. |
| État du projet | Avant chaque écriture, `watch_ack`, `gitlab` et les chemins de dépôt `repos/…` ou `repositories/…` de `github` relisent le projet. Un archivage, une désactivation GitHub ou un état non confirmé suspend l’écriture. Les lectures restent possibles selon les droits du compte. |
| Hôte GitHub | L’outil `github` utilise GitHub.com. Fournissez le chemin relatif de l’API REST ou son adresse sous `https://api.github.com/`. Les autres hôtes sont refusés. Les méthodes d’écriture exigent `confirm: true`. |

## Traiter un réveil

1. Lisez les consignes du dépôt et choisissez une action pour chaque élément signalé. Limitez les interventions aux éléments du message.
2. Vérifiez toute correction avec des résultats observables. En mode isolé, utilisez le worktree prévu pour la tâche et respectez sa politique de conservation.
3. Convenez des écritures à effectuer sur la forge. Confirmez le traitement avec `watch_ack`, en expliquant une décision de report ou de clôture si elle affecte la suite.

Quand une règle change, contrôlez la description de l’outil, les textes du panneau, le message de réveil et les tests associés. Les structures destinées aux intégrations sont détaillées dans le [contrat JSON](contrat-json.fr.md).
