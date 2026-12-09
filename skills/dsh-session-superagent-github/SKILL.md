---
name: dsh-session-superagent-github
description: Consulter et traiter les issues, les pull requests, les revues GitHub et l’état de leurs surveillances avec les outils SuperAgent.
---

[English version](./SKILL.en.md)

Identifie le dépôt courant avec `repo_here` si sa référence manque. Consulte les surveillances avec `watch_status` avant d’en créer ou d’en modifier une. Pour expliquer l’absence de notification, appelle `watch_trace` avec le dépôt et le numéro de l’issue ou de la pull request.

Utilise `github` pour lire l’API REST GitHub. Consulte d’abord le signalement d’origine, puis les ressources pertinentes.

| Ressource | Chemin |
| --- | --- |
| Description de l’issue ou de la pull request | `repos/OWNER/REPO/issues/NUMBER` |
| Discussion générale | `repos/OWNER/REPO/issues/NUMBER/comments` |
| Commentaires de revue sur le code | `repos/OWNER/REPO/pulls/NUMBER/comments` |
| Revues | `repos/OWNER/REPO/pulls/NUMBER/reviews` |
| Vérifications CI | `repos/OWNER/REPO/commits/SHA/check-runs` |

Parcours les pages nécessaires pour retrouver le contexte. Dans le compte rendu, conserve les identifiants des commentaires et des racines de discussion, les chemins, les lignes et les URL. Une lecture conserve le point de suivi actuel.

Pour répondre à une URL terminée par `#discussion_rID`, retrouve le commentaire racine. Utilise `github` avec la méthode `POST`, le chemin `repos/OWNER/REPO/pulls/NUMBER/comments/ROOT_ID/replies`, le texte de la réponse dans le champ JSON `body` et `confirm: true`. La réponse reste ainsi dans le fil de revue. Lorsque le point a été traité et expliqué dans ce fil, sa résolution peut être enregistrée avec la mutation GraphQL `resolveReviewThread` via `github`.

Après traitement d’une issue ou d’une pull request, `watch_ack` applique l’étiquette de traitement et avance le point de suivi local de la surveillance d’issues. Indique `number` sans dièse. Le champ `note` consigne le résultat. Avec `comment: true`, cette note doit être renseignée car elle sera également publiée. Pour la surveillance des commentaires de pull request, `watch_pr_ack` avance uniquement le point de suivi local. Réponds dans le fil d’origine et réalise les modifications et vérifications demandées avant d’accuser réception.

Toute écriture par `github` exige `confirm: true`. Précise la cible et le contenu prévus avant l’envoi, puis relis le résultat pour vérifier une opération importante. Les identifiants restent gérés par le plugin. Garde les jetons hors des chemins, des corps de requête, des notes, des commentaires et des sorties.
