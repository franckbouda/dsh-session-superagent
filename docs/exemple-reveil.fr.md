# Exemple de réveil généré par SuperAgent

```text
===== 1. Repérer les nouveautés sur le dépôt =====
Sur les 3 éléments modifiés, 3 sont nouveaux et 0 sont encore dans le délai de répétition.

===== 2. Limiter le nombre d’éléments par réveil =====
Pour un lot de deux, 2 éléments sont retenus et 1 reste à traiter au prochain passage.
Sélection : #42 Écran blanc à la connexion avec Safari / #77 Corriger l’alignement de l’en-tête du tableau

===== 3. Message reçu dans la session =====
[SuperAgent] acme/widgets — 2 nouvelles activités.
#42 [ouvert] Écran blanc à la connexion avec Safari — @customer-a
  (ticket) Étiquettes : bug https://github.com/acme/widgets/issues/42 Non assigné
#77 [ouvert] Corriger l’alignement de l’en-tête du tableau — @contributor
  (PR) https://github.com/acme/widgets/pull/77 Non assigné
[Pourquoi ces éléments] 3 changements · 2 prioritaires
(1 autre : #43, à traiter après ce lot)
Objectif : Répondre aux utilisateurs dans la journée.
[Critères d'achèvement]
1. Indiquer les fichiers modifiés et le motif.
2. Préciser les tests exécutés et leurs résultats.
3. Commenter le ticket et appliquer l’étiquette avec watch_ack.

Ensuite : respecte AGENTS.md et le périmètre. Note les résultats des tests, réponds sur GitHub puis appelle watch_ack.

===== 3b. Motifs affichés lorsque certains éléments sont écartés =====
[Pourquoi ces éléments] 7 changements · 2 prioritaires · 4 ignorés (élément fermé × 2, robot × 1, déjà traité × 1)

===== 4. État visible dans le panneau =====
Par dépôt : acme/widgets (1 veille)
Badges : aucun

===== 5. Messages sur les capacités du dépôt =====
· Dépôt archivé
    acme/widgets est archivé et accessible en lecture seule. La veille peut le consulter, mais l’archivage bloque les
    commentaires et les étiquettes.
· Tickets désactivés
    Les issues sont désactivées dans acme/widgets. Cette veille ne recevra aucune issue de ce dépôt.
· Lecture seule
    acme/widgets est accessible en lecture seule. Utilise un compte autorisé pour commenter et appliquer des étiquettes,
    ou consigne le résultat localement.
· Suggestion pour acme/wid — aucun
· Ignorer un élément déjà traité — oui

===== 5b. Erreur de la forge ou session occupée =====
· Panneau (network)
    requête API GitHub: EOF
· Conseil
    (Connexion à GitHub interrompue. Nouvel essai automatique.)
· Panneau (ratelimit)
    HTTP 403: API rate limit exceeded for user ID 1
· Conseil
    (Limite de requêtes GitHub atteinte. Patientez.)
· Panneau (notfound)
    HTTP 404: Not Found
· Conseil
    (HTTP 404. Vérifiez owner/name et les droits du jeton.)

· Session occupée, réveil différé
    Session occupée (running). Le réveil est différé.
· Session disponible, réveil autorisé — oui
    Le panneau indique la raison du report. La veille reprend lorsque la session se libère.

===== 6. Filtres par défaut =====
{
  "labels": [],
  "ignoreLabels": [],
  "skipBots": true,
  "skipDrafts": true,
  "skipClosed": true,
  "onlyAssigned": false,
  "onlyNewComments": false,
  "assignee": null,
  "allowAuthors": [],
  "trustedBots": []
}

```
