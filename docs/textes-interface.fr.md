# Textes du panneau

Cette référence est générée par `scripts/render-panel-copy.mjs` à partir du panneau français et de données de démonstration.

## Vue d’ensemble

60 libellés.

- SuperAgent
- Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet
- Actualiser
- Vue d’ensemble
- Décisions
- Déclencheurs
- Réglages
- À traiter
- Dépôt en lecture seule (écriture refusée avec un code 403)
- 1
- Réveil sans réponse
- Échec de l’interrogation
- Centre de distribution
- Aucune distribution entre sessions.
- Créez une session en mode SuperAgent pour lire les événements externes et les attribuer à une session configurée. Le Hub exécute uniquement la distribution.
- Suivis :
- Sessions :
- Sans destination :
- 0
- Sources
- GitHub
- acme/widgets
- suivi SuperAgent
- en cours
- suspendu
- en erreur
- Points à vérifier
- 3
- 3 incidents · 1 suivi concerné
- acme/widgets · échec de la vérification : Requête API GitHub : EOF
- acme/widgets : 2 réveils consécutifs sans action (aucun traitement confirmé). Vérifiez que la session suit les consignes du dépôt.
- Voir la règle suggérée
- Accès à acme/widgets en lecture seule : vous pouvez consulter le dépôt et recevoir les réveils, mais pas publier de commentaires ni d’étiquettes. Utilisez un jeton avec accès en écriture ou consignez le résultat localement ou dans la description de la PR.
- Suivis
- Tout suspendre
- En erreur
- github.com · Tickets
- Modifier
- En attente · Cette session a déjà reçu 12 réveils en une heure.
- Lecture seule
- Étiquette de traitement : traité
- Vérifier maintenant
- Suspendre
- Supprimer
- Maintenance des composants · acme/widgets · toutes les 30 s · dernière vérification : 68 h plus tôt
- Réveil : 47 h plus tôt
- Requête API GitHub : EOF
- Par dépôt
- Cliquez sur un dépôt pour le sélectionner, puis à nouveau pour désactiver le filtre.
- Avec incidents uniquement (1)
- 3 / 12
- réveils de cette session sur la dernière heure
- 1 suivi suspendu par la limite horaire
- Sur 3 jours : 9 réveils (moyenne par jour : 3)
- L’activité du jour dépasse la normale. La limite risque d’être insuffisante.
- github.com/acme/widgets
- 1 suivi (actif : 1)
- Dernier réveil : 47 h plus tôt
- Sans réponse : 2 fois
- 1 suivi en erreur

## Décisions

17 libellés.

- SuperAgent
- Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet
- Actualiser
- Vue d’ensemble
- Décisions
- Déclencheurs
- Réglages
- Journal des décisions
- 0
- Le journal affiche les 5 dernières décisions de chaque suivi, y compris les observations sans réveil. Après le réveil, la session suit AGENTS.md pour corriger, répondre ou différer. Elle rend compte du résultat et marque les éléments traités avec watch_ack, sans sortir de la liste.
- Historique d’un élément
- Dans le champ « Rechercher », saisissez son numéro pour retrouver la décision.
- Dernier résultat ·
- Limite de la session atteinte × 1
- Événements récents (20 derniers)
- Retrouvez les réveils, les mises en attente, les limites atteintes et les nettoyages. Le journal précédent présente uniquement les décisions.
- Aucun événement pour l’instant. Revenez après la prochaine vérification.

## Déclencheurs

106 libellés.

- SuperAgent
- Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet
- Actualiser
- Vue d’ensemble
- Décisions
- Déclencheurs
- Réglages
- Ajouter un suivi · SuperAgent
- Session cible
- Choisir la session cible
- Session de maintenance · s1
- Session A · session-a
- Ce choix concerne uniquement le nouveau suivi.
- Dépôt
- Sur GitHub, indiquez organisation/projet. Pour GitLab, collez l’adresse du projet. Les sous-groupes sont acceptés. Sur Gitee, indiquez gitee:organisation/projet.
- Type de suivi
- Tickets et demandes de fusion reçus
- Mes demandes de fusion
- Activité du dépôt
- Intervalle (secondes)
- Étiquettes à inclure
- Séparez les étiquettes par des virgules. Laissez vide pour tout inclure.
- Étiquettes à exclure
- Séparez les étiquettes par des virgules. Laissez vide pour ne rien exclure.
- Limiter le suivi à ces auteurs
- Identifiants séparés par des virgules. Laissez vide pour tous les auteurs.
- Plages horaires
- →
- Laissez vide pour couvrir toute la journée.
- Ajouter une plage horaire
- Objectif ou règles
- Facultatif. Ce texte sera joint au message de réveil.
- Étiquette des éléments traités
- traité
- Éléments attribués uniquement
- Nouveaux commentaires uniquement
- Observation seule
- Exécution isolée
- À chaque réveil, les modifications se font dans une copie de travail temporaire. Elle est supprimée automatiquement après utilisation.
- Réglages avancés
- Limites, priorités et conservation des espaces isolés
- Nombre maximal d’éléments par réveil 5 (1–20)
- Réveils par heure pour ce suivi (maximum) 6 (1–60)
- Réveils par heure pour cette session (maximum) 12 (1–60)
- Ajouter à la session sélectionnée
- Audit
- Audit contradictoire
- Mode d’exécution
- Session actuelle
- Sous-agent
- Limites et priorités
- Modifications non enregistrées
- Abandonner
- Vérifier mes accès
- Cette vérification consulte le compte et les droits sans créer de suivi ni écrire dans le dépôt.
- 1. Choisir les événements
- Disponible pour GitHub et GitLab, selon les droits d’accès au dépôt.
- Modèle de surveillance
- Toutes les familles
- Tickets et commentaires
- Demandes de fusion et revues
- Versions et déploiements
- Incidents des pipelines sur main
- Sélection personnalisée
- Tickets · Commentaires · Demandes de fusion et revues · Commits, branches et tags · Pipelines et tâches · Versions et déploiements · Autres activités du dépôt
- Après la première collecte, vérifiez la couverture dans la vue d’ensemble.
- 2. Affiner la sélection
- Séparez par des virgules. * remplace du texte. Un champ vide accepte tout.
- Branches
- Exemple · main, version/*
- Inclure les robots
- Inclure les brouillons
- Autres filtres
- 3. Choisir la réaction et la fréquence
- Pour chaque événement retenu
- Consigner dans le journal uniquement
- Afficher dans le panneau
- Réveiller la session
- Résumé quotidien
- Réaction choisie · Consigner dans le journal uniquement
- Collecte continue sans réveil. Vos horaires de notification sont conservés.
- Des vérifications fréquentes risquent d’épuiser le quota de la forge.
- Intervalle entre les vérifications (secondes)
- 4. Tester la règle
- Exemple fictif, sans enregistrement ni réveil de la session. Seuls les filtres de cette règle sont testés, sans accès à la forge ni contrôle des droits et horaires.
- Dépôt à préciser · Session de maintenance · Session s1 · Toutes les activités accessibles · Journal uniquement, sans réveil
- Ce modèle inclut toutes les familles. Ajoutez un filtre pour écarter certains événements.
- Famille à tester
- Tickets
- Commentaires
- Commits, branches et tags
- Pipelines et tâches
- Autres activités du dépôt
- Branche à tester
- Action à tester
- Échec
- Réussite après un échec
- Réussite sans échec préalable
- Annulation
- En cours
- En attente
- Intervention manuelle
- Ignoré
- Détails de l’événement
- Simuler cet événement
- Vérifier avant d’ajouter

## Réglages

29 libellés.

- SuperAgent
- Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet
- Actualiser
- Vue d’ensemble
- Décisions
- Déclencheurs
- Réglages
- Sources
- Identifiants
- Règles de validation
- Version et mises à jour
- Critères de tri
- Objectif de la session
- · Glossaire
- Dépôts
- 1 · github.com/acme/widgets
- Commande GitHub (gh)
- Vérification en cours…
- GitLab
- Aucun dépôt GitLab suivi
- Identifiants GitHub
- Jeton du panneau, sans connexion supplémentaire
- Autorisations du jeton
- Dossiers d’isolation
- L’exécution isolée n’est pas activée
- Nom de l’onglet
- Par défaut, l’onglet porte le nom de la marque : « SuperAgent ». Laissez le champ vide pour rétablir ce nom. Limite : 24 caractères. Ce nom est enregistré dans ce navigateur et partagé entre toutes ses sessions. Il n’est synchronisé ni avec le serveur ni avec d’autres appareils.
- Enregistrer le nom
- Rétablir le nom par défaut

## Premier démarrage

25 libellés.

- SuperAgent
- Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet
- Actualiser
- Vue d’ensemble
- Décisions
- Déclencheurs
- Réglages
- 0
- suivi SuperAgent
- en cours
- suspendu
- en erreur
- Suivis
- Suivre un dépôt depuis cette session en trois étapes
- 1
- Indiquez le dépôt à suivre
- GitHub : organisation/projet. GitLab : gitlab:groupe/projet.
- 2
- Choisissez l’intervalle entre les vérifications
- Pour commencer, choisissez 300 secondes (5 minutes). L’intervalle par défaut de 60 secondes permet un suivi plus rapproché, mais un dépôt public risque d’atteindre la limite de requêtes.
- 3
- Cliquez sur « Ajouter à la session actuelle »
- La session sera réveillée en cas d’activité sur ce dépôt.
- Ajouter mon premier suivi
- Pour faire un essai, cochez « Observation seule » dans l’onglet « Déclencheurs ». SuperAgent note les éléments qui auraient déclenché un réveil, sans réveiller la session.
