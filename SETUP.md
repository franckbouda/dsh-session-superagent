# Installer et vérifier SuperAgent dans DSH

Ce guide s’adresse à la personne qui installe le plugin et à l’agent qui l’accompagne. Munissez-vous du nom du profil DSH, du dépôt et de la session qui doit recevoir les notifications.

## 1. Identifier le profil et le dépôt

Depuis le terminal où vous lancez DSH, relevez les versions et le profil actif.

```sh
dsh --version
gh --version
printf 'DSH_PROFILE=%s\nDSH_HOME=%s\n' "${DSH_PROFILE-}" "${DSH_HOME-}"
```

La commande `gh` concerne GitHub. Si `DSH_PROFILE` est vide, vérifiez que le profil visé est bien `desktop`. Dans une session où le plugin est déjà chargé, `repo_here()` permet de retrouver le dépôt GitHub courant. `watch_doctor({format:"json"})` permet de contrôler l’installation existante.

## 2. Choisir la veille

Si vous accompagnez une autre personne, posez une question à la fois et reprenez les réponses déjà connues.

1. Quel dépôt faut-il suivre ? Utilisez `organisation/projet` pour GitHub, `gitee:organisation/projet` pour Gitee ou `gitlab:groupe/sous-groupe/projet` pour GitLab.com.
2. Quelle session doit recevoir les réveils ? Ouvrez la session cible avant de créer la veille.
3. Quels événements et quels auteurs sont pertinents ? Pour un premier essai, laissez les étiquettes libres et donnez à `allowAuthors` votre identifiant sur la forge. Vous pouvez aussi régler `labels`, `ignoreLabels` ou `onlyAssigned`.
4. Faut-il un répertoire de travail distinct ? Une première veille avec `isolated: false` permet de vérifier la réception. Pour activer l’isolation, indiquez aussi le chemin absolu de votre copie locale dans `workdir`.
5. Quel objectif transmettre lors du réveil ? Par exemple, « Suivre les consignes du dépôt, traiter le ticket puis confirmer sa prise en charge avec watch_ack ».

Convenez du profil, de la fréquence et du mode de validation de l’essai. Un appel à `watch_ack` peut écrire sur la forge, même avec `comment:false`. Si vous accompagnez une personne, faites-lui confirmer ces actions avant de commencer.

## 3. Installer et choisir le français

Dans la commande générique `dsh plugin --profile <profile> add dabou-dsh-superagent`, remplacez `<profile>` par le nom relevé à la première étape. La commande suivante installe la version publiée sur npm.

```sh
dsh plugin --profile desktop add dabou-dsh-superagent
```

Pour essayer une version de développement, installez le paquet local dans un profil de test. Dans la déclaration de l’extension `session-superagent` du profil concerné, ajoutez la langue aux réglages existants.

```yaml
config:
  locale: fr
```

Rechargez l’hôte à votre convenance après une modification du serveur ou de sa configuration. Le français s’applique aux nouvelles réponses et aux prochains réveils. Les titres de tickets, les commentaires, les objectifs saisis et les étiquettes des dépôts conservent le texte de leurs auteurs. Vous pouvez régler `brandName` séparément si vous souhaitez un nom particulier dans la barre latérale.

Pour GitHub, connectez le compte voulu avec `gh auth login` dans votre terminal, ou utilisez la configuration des identifiants du plugin. Pour Gitee et GitLab, utilisez le jeton du service concerné. Pour GitLab.com, ouvrez **Réglages → Identifiants** dans le panneau SuperAgent. Saisissez votre jeton personnel dans **Jeton GitLab**, puis cliquez sur **Enregistrer les identifiants**. Laissez le champ vide pour conserver le jeton déjà configuré, sans le remplacer ni le supprimer. Conservez les secrets dans l’interface prévue ou le mécanisme de configuration de votre hôte.

## 4. Enregistrer la veille

Dans la session cible, demandez à l’agent d’appeler l’outil suivant en remplaçant le dépôt et l’auteur.

```text
watch_start({
  repo: "organisation/projet",
  intervalSec: 60,
  allowAuthors: ["votre-identifiant"],
  isolated: false,
  goal: "Trier les nouveaux tickets selon les consignes du dépôt."
})
```

Une nouvelle veille utilise par défaut un lot de cinq éléments, six réveils par heure pour la veille et douze pour la session. Un nouvel appel pour le même dépôt met à jour sa configuration.

## 5. Vérifier le premier réveil

| Étape | Vérification |
|---|---|
| 1 | Appelez `watch_status({format:"json"})`. Vérifiez le dépôt, la session et les filtres. |
| 2 | Exécutez `watch_doctor({repo:"organisation/projet",format:"json"})`. Lisez le résultat des contrôles d’accès et d’isolation. Sur GitHub, une étiquette de traitement manquante peut être créée au premier acquittement. Sur Gitee, créez-la auparavant si nécessaire. |
| 3 | Ouvrez la page du plugin dans la barre latérale gauche. Vérifiez le dépôt et ouvrez l’indicateur de la barre d’état. |
| 4 | Depuis un compte autorisé, créez ou actualisez l’élément prévu pour l’essai. Pendant une plage active, attendez que la session soit disponible et consultez la décision dans le panneau. |
| 5 | Après traitement, appelez `watch_ack` avec le numéro de l’élément. Vérifiez l’étiquette sur le dépôt et la progression locale avec `watch_status()`. |

```text
watch_ack({repo:"organisation/projet", number:123, note:"Premier réveil vérifié", comment:false})
```

Avec `comment:true`, la note est également publiée sur l’élément. Pour une pull request Gitee, indiquez `kind:"pull"`. Un nouveau commentaire ou une nouvelle révision peut ensuite provoquer un autre réveil.

## 6. Suspendre ou retirer la veille

Appelez `watch_stop({repo:"organisation/projet"})` pour mettre la veille en pause en conservant ses réglages. Pour supprimer sa configuration, appelez `watch_stop({repo,delete:true})` avec le même dépôt. Retrouvez les plages horaires, les étiquettes et les modes d’exécution dans le [guide du plugin](README.fr.md).
