# Exemple de réveil généré par SuperAgent

```text
===== 1. Repérer les nouveautés sur le dépôt =====
Éléments modifiés sur le dépôt : 3 ; nouveaux : 3 ; dans le délai de répétition : 0.

===== 2. Limiter le nombre d’éléments par réveil =====
Pour un lot de deux, éléments retenus : 2 ; reportés au prochain passage : 1.
Sélection : #42 Écran blanc à la connexion avec Safari / #77 Corriger l’alignement de l’en-tête du tableau

===== 3. Message reçu dans la session =====
【SuperAgent】acme/widgets — 2 nouvelles activités.
#42 [ouvert] Écran blanc à la connexion avec Safari — @customer-a
  (ticket) Étiquettes : bug https://github.com/acme/widgets/issues/42 Non assigné
#77 [ouvert] Corriger l’alignement de l’en-tête du tableau — @contributor
  (PR) https://github.com/acme/widgets/pull/77 Non assigné
【Pourquoi ces éléments】3 changements au total ce tour-ci ; 2 premiers par priorité
(autre : #43, à traiter après ce lot)
Objectif de cet élément : Répondre aux utilisateurs dans la journée.
【Critères d'achèvement】
1. Indiquer les fichiers modifiés et le motif.
2. Préciser les tests exécutés et leurs résultats.
3. Commenter le ticket et appliquer l’étiquette avec watch_ack.

Ensuite : lis le fichier AGENTS.md du dépôt pour décider de la suite à donner au ticket. Consigne les résultats de vérification. Une fois le ticket traité, réponds sur GitHub puis appelle watch_ack.

===== 3b. Motifs affichés lorsque certains éléments sont écartés =====
【Pourquoi ces éléments】7 changements au total ce tour-ci ; 2 premiers par priorité ; 4 ignorés ce tour-ci (élément fermé × 2, robot × 1, déjà traité × 1)

===== 4. État visible dans le panneau =====
Par dépôt : acme/widgets (1 veille)
Badges : aucun

===== 5. Messages sur les capacités du dépôt =====
· Dépôt archivé — acme/widgets est archivé et accessible en lecture seule. La veille peut le consulter, mais l’archivage bloque les commentaires et les étiquettes.
· Tickets désactivés — Les issues sont désactivées dans acme/widgets. Cette veille ne recevra aucune issue de ce dépôt.
· Lecture seule — acme/widgets est accessible en lecture seule. Utilise un compte autorisé pour commenter et appliquer des étiquettes, ou consigne le résultat localement.
· Suggestion pour acme/wid — aucun
· Élément déjà marqué comme traité, à ignorer — true

===== 5b. Erreur de la forge ou session occupée =====
· Get "https://api.github.com/repos/a/b/issues?p…
    kind=network | Panneau : requête API GitHub: EOF | Conseil : (Connexion à GitHub interrompue. Une nouvelle tentative est programmée.)
· HTTP 403: API rate limit exceeded for user ID …
    kind=ratelimit | Panneau : HTTP 403: API rate limit exceeded for user ID 1 | Conseil : (Limite de requêtes GitHub atteinte. Attendez quelques minutes ou utilisez un jeton.)
· HTTP 404: Not Found…
    kind=notfound | Panneau : HTTP 404: Not Found | Conseil : (Dépôt inaccessible, HTTP 404. Vérifiez owner/name et les droits du jeton, notamment pour un dépôt privé.)

· Session occupée, réveil différé — {"ok":false,"busy":true,"reason":"Session occupée (running). Le réveil est différé."}
· Session disponible, réveil autorisé — {"ok":true}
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
