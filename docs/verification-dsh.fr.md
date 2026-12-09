# Vérifier le plugin dans DSH

Ce parcours distingue ce que vous voyez dans la session, ce que le serveur déclare et ce que le dépôt a réellement reçu. Utilisez un profil de test pour expérimenter des écritures.

## Vérifier la version et la langue

1. Dans la déclaration de `session-superagent`, réglez `config.locale` sur `fr`. Rechargez le profil lorsque cela convient à ses utilisateurs.
2. Ouvrez la page du plugin et son panneau de session. Vérifiez les onglets, les infobulles et les réglages. Le titre peut conserver un nom de marque personnalisé.
3. Depuis le paquet installé, lancez `node bin/check.mjs --locale fr --port 65466` en remplaçant le port si nécessaire. Comparez les versions installée et chargée. Une instance headless peut exécuter des veilles même si elle ne sert aucune page Web.
4. Si vous avez le checkout du projet, `node scripts/verify-live.mjs http://127.0.0.1:65466` contrôle les routes du profil Web. Le premier accès peut retourner HTTP 200. Une requête ultérieure avec le même ETag peut retourner 304.

## Exercer la session en français

- Ouvrez la page globale dans les deux thèmes, puis la colonne de droite d’une session. Faites le même essai en fenêtre étroite.
- Ouvrez une fiche avec le clavier. Parcourez les champs, changez de section, fermez la fenêtre avec Échap et vérifiez le retour du focus.
- Dans une veille de test, vérifiez le texte de confirmation avant d’enregistrer, de suspendre ou de supprimer. Annulez puis rouvrez pour vérifier l’état.
- Lancez `watch_status()` et `watch_doctor()`. Comparez leurs résultats à `watch_status({format:"json"})`. Les explications se lisent en français et les clés du contrat restent exploitables.
- Vérifiez un réveil depuis une issue, puis depuis une PR GitHub ou une MR GitLab. Une approbation GitLab représente l’état exposé par la forge. Le titre, les commentaires et les étiquettes affichés sont les données du dépôt.
- Avec un compte de test autorisé, confirmez un élément et relisez son étiquette et son éventuel commentaire directement sur la forge. Relevez séparément le résultat de chaque service essayé.

## En cas d’écart

Si le panneau et la ligne de commande indiquent des versions différentes, identifiez le profil et l’instance qui servent réellement la page. Pour un réveil manquant, relevez la décision dans `watch_trace`, les heures actives, les limites, l’état de la session et la date du dernier sondage. Lors d’un signalement, donnez la langue, les versions et les étapes reproduites. [Guide d’installation](../SETUP.fr.md)
