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

## Identifier l’installation utilisée par les bancs Chromium

Sans lancer de navigateur, vérifiez l’archive et l’exécutable choisis par chacun des deux bancs :

```sh
node scripts/verify-panel-chromium.mjs --print-paths
node scripts/verify-session-ui-chromium.mjs --print-paths
```

Pour imposer une installation, donnez à `DSH_INSTALL_ROOT` le chemin du dossier Windows ou du bundle `.app` macOS. Pour choisir les deux fichiers vous-même, renseignez ensemble `DSH_ASAR` et `DSH_ELECTRON` : ils priment sur le dossier. En recherche automatique, les bancs sélectionnent l’installation complète dont l’archive est la plus récente. Ce contrôle ne remplace pas l’essai interactif.

## En cas d’écart

Si le panneau et la ligne de commande indiquent des versions différentes, identifiez le profil et l’instance qui servent réellement la page. Pour un réveil manquant, relevez la décision dans `watch_trace`, les heures actives, les limites, l’état de la session et la date du dernier sondage. Lors d’un signalement, donnez la langue, les versions et les étapes reproduites. [Guide d’installation](../SETUP.md)

## Vérifications complémentaires

| Action | Résultat attendu |
|---|---|
| Ouvrir les réglages du diagnostic et copier le rapport. | Le presse-papiers contient la date, la version du plugin et le résultat du chargement des routes. |
| Ouvrir les réglages des sources et consulter les droits GitHub. | Les autorisations détectées apparaissent après la vérification. |
| Ouvrir les paramètres d’une veille isolée dans la vue d’ensemble. | La durée de conservation des worktrees est modifiable et la valeur enregistrée persiste après actualisation. |

Si la requête conditionnelle retourne 200, vérifiez l’ETag envoyé dans la réponse précédente et l’en-tête `If-None-Match`. Contrôlez aussi le port, la route et les transformations du proxy. Si un montage de développement échoue, exécutez `pnpm run sync:profile:check`.

Pour tester Gitee dans l’hôte, utilisez une veille et un dépôt de test `gitee:organisation/projet`. Contrôlez séparément la lecture publique ou privée, la remontée d’un commentaire externe et l’acquittement. Pour un identifiant alphanumérique, passez-le comme chaîne dans `numbers`. Vérifiez que l’étiquette existe, puis relisez le résultat sur Gitee.
