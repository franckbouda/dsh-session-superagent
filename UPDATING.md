# Mettre à jour et publier SuperAgent

## Règles de publication

1. La branche `main` doit rester installable. Faites passer les contrôles à la pull request avant sa fusion.
2. Une publication complète associe le paquet npm `dabou-dsh-superagent`, le tag Git `v<version>` et une release dans `franckbouda/dsh-session-superagent`. Avant la version amont 0.9.168, des publications npm avaient laissé la page des releases à v0.8.11.
3. Donnez à la release le titre exact du tag, par exemple `v0.9.168`. Placez les changements et les consignes de mise à jour dans sa description.

## Publier une version

Depuis la racine du fork, placez les notes de cette version extraites de `CHANGELOG.md` dans un fichier et affectez son chemin à la variable `RELEASE_NOTES_FILE`. Ce texte servira de description à la release. Les commandes de publication supposent que le compte dispose des droits sur le dépôt GitHub et sur le paquet npm du fork.

```sh
# 1. Modifier le code, ajouter les tests concernés et les exécuter.
npm test

# 2. Incrémenter la version et placer sa rubrique en tête de CHANGELOG.md.
#    Incrémenter le correctif pour un bug, la mineure pour une capacité, la majeure pour un changement de comportement par défaut ou d’identifiant de ligne Cordis.
#    Aligner package.json, SERVER_VERSION dans lib/index.js, CLIENT_VERSION dans client.js, le badge du README et le changelog.
#    Le tag n'existe pas encore à cette étape : --pending-release détente ③④ (tag manquant =
#    état intermédiaire normal, pas un échec). Le contrôle COMPLET (tag requis) suit à l'étape 4.
node scripts/check-maintenance.mjs --pending-release

# 3. Exécuter tous les contrôles sur le candidat. Une PR utilise --no-maintenance jusqu’à la création du tag local.
node scripts/preflight.mjs --no-maintenance

# 4. Faire valider et fusionner la PR. Se placer sur le commit approuvé de main avant de le taguer.
#    Vérifier la destination et le commit, puis publier uniquement le nouveau tag. Un tag local permet de faire le contrôle complet avant son envoi.
git remote get-url origin
git fetch origin main --tags
version=$(node -p "require('./package.json').version")
tag="v$version"
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" || exit 1
git tag "$tag" || exit 1
node scripts/preflight.mjs || exit 1
git push origin "$tag" || exit 1

# 5. Créer la release du fork. Le titre v<version> correspond au tag distant vérifié.
gh release create "$tag" --repo franckbouda/dsh-session-superagent --verify-tag --title "$tag" --notes-file "$RELEASE_NOTES_FILE" --latest

# 6. Publier via Actions → Publication npm (voir ci-dessous).
# Alternative manuelle si nécessaire, avec des droits npm appropriés :
# npm publish

# 7. Pour une installation locale de développement associée au dépôt, synchroniser la copie choisie.
node scripts/sync-profile.mjs --dir "$PLUGIN_INSTALL_DIR"

# 7 bis. Contrôler la déclaration de version du profil après la mise à jour de la copie.
#    Si la version déclarée diverge, --fix la réaligne. Une ancienne déclaration pourrait réinstaller une ancienne version au prochain pnpm install.
node scripts/check-profile-version.mjs
node scripts/check-profile-version.mjs --fix

# 8. Vérifier la CI du commit publié sur main.
gh run list --repo franckbouda/dsh-session-superagent --workflow ci --branch main --commit "$(git rev-parse HEAD)" --limit 3
```

Avant l’étape 4, un tag manquant dans le contrôle de maintenance local est attendu. Si le tag existe déjà, vérifiez le commit qu’il désigne avant de reprendre une publication interrompue. Pour l’étape 7, définissez `PLUGIN_INSTALL_DIR` sur le répertoire du paquet dans le profil que vous administrez. La synchronisation simple ajoute les fichiers manquants. L’option `--check` diagnostique les liens périmés et `--repair` les reconstruit. Le contrôle `check-profile-version.mjs` examine les profils déclarés sous `DSH_HOME` et son option `--fix` applique les corrections qu’il prend en charge.

Le script historique `scripts/release-gh.mjs` a été conçu pour compléter les releases à partir de `CHANGELOG.md`. Sans option il parcourt l’historique, avec `--latest` il se limite à la dernière rubrique et avec `--dry-run` il simule les écritures. Depuis #70, son dépôt cible par défaut est le **fork** `franckbouda/dsh-session-superagent` — ce n'est plus le dépôt amont `MYCF711/dsh-session-superagent`. Pour un clone hors fork, surchargez la cible avec `SUPERAGENT_RELEASE_REPO=propriétaire/dépôt`. Le mode `--dry-run` affiche explicitement le dépôt et le tag choisis : vérifiez-y la cibleeffective avant toute écriture. Pour compléter une release du fork, sélectionnez son tag dans `git tag`, préparez ses notes et reprenez la commande `gh release create` ci-dessus en utilisant `--latest=false` pour une ancienne version.

## Publier le paquet avec GitHub Actions

Après fusion du workflow, ouvrez **Actions → Publication npm → Run workflow** sur `main`. Laissez le champ **version** vide pour une simulation : le workflow vérifie puis met le tarball à disposition, sans droit de publication. Les PR qui modifient le workflow exercent elles aussi le parcours de simulation uniquement.

Avant une première publication, configurez le [Trusted Publisher npm](https://docs.npmjs.com/trusted-publishers/) du paquet `dabou-dsh-superagent` : GitHub Actions, organisation ou utilisateur `franckbouda`, dépôt `dsh-session-superagent`, fichier `publish-npm.yml`, environnement `npm-release`. Dans GitHub, créez cet environnement, limitez-le à `main` et protégez-le par approbation si votre offre le permet. Le workflow n’utilise aucun jeton npm permanent.

Une fois le tag et la release GitHub créés (étapes 4 et 5), saisissez la version exacte du paquet **sans** `v` pour publier. Le workflow refuse si le commit préparé n’est plus la tête de `main`, si `v<version>` ne pointe pas sur ce commit ou si la dernière release stable ne porte pas ce titre et ce tag. Il revérifie l’empreinte du tarball avant d’écrire sur npm. Si `main` a avancé, n’essayez pas de déplacer le tag : annoncez une nouvelle version. Après la publication, comparez le tag GitHub et `dist-tags.latest` comme indiqué ci-dessous.

## Vérifier la publication

Vérifiez que le tag, la release marquée la plus récente, le paquet npm et la copie installée correspondent à la version attendue. Pour le tag `v<version>`, comparez son commit avec celui de la PR fusionnée.

```sh
node scripts/check-maintenance.mjs
gh release view "$tag" --repo franckbouda/dsh-session-superagent --json name,tagName,url
gh api repos/franckbouda/dsh-session-superagent/releases/latest --jq .tag_name
npm view "dabou-dsh-superagent@$version" version
npm view dabou-dsh-superagent dist-tags.latest
node -p "require('<installation>/package.json').version"
```

## Mettre à jour le plugin dans son profil

Dans le panneau, ouvrez **Réglages → Version et mises à jour → Installer la mise à jour**. Confirmez la version proposée. Le panneau affiche la copie installée, la version en cours d’exécution et la nécessité d’un rechargement. L’opérateur choisit le moment de recharger l’hôte. L’interface permet également de copier la commande.

Dans un terminal, remplacez l’argument de profil par le nom souhaité.

```sh
dsh plugin --profile <p> update dabou-dsh-superagent
```

DSH reprend la source de l’installation. Pour npm, il résout le tag `latest`. Pour une installation `file:` ou depuis GitHub, il résout de nouveau la référence enregistrée. Pour sélectionner explicitement le paquet npm du fork, réinstallez-le dans le profil concerné.

```sh
dsh plugin --profile <p> add dabou-dsh-superagent@latest
```

Si une installation du profil est déjà en cours, la commande peut afficher `atomic-write: timed out waiting for the writer lock` sur `package.json.lock`. Laissez l’opération en cours se terminer, puis réessayez. Vous pouvez aussi sélectionner une version précise.

**Les modifications de `lib/` prennent effet après le redémarrage de l’hôte. Un rafraîchissement suffit pour `client.js`.** Un écart affiché entre la copie installée et le processus en cours indique qu’un rechargement reste à faire. [Guide d’installation](SETUP.md)

## Compatibilité

Le plugin utilise les services internes de DSH, notamment `ctx.tools` et `ctx.agents`. Le projet classe en version majeure toute migration vers une nouvelle API interne qui change les services attendus d’un ancien hôte.

## Mettre à jour les quatre occurrences de version dans MAINTENANCE.md

La documentation amont utilisait cette ligne pour la version 2.0.101. L’exemple décrit une publication historique de l’amont.

```text
| Version courante | `2.0.101` (tag `v2.0.101` / GitHub Release `v2.0.101` / npm `latest=2.0.101`, CI de main réussie sur les deux versions de Node) |
```

Utiliser `str.replace(old, new)` en JavaScript peut laisser trois références sur l’ancienne version. Par exemple, après un remplacement partiel de 2.0.100 par 2.0.101, le tableau peut annoncer `2.0.101` tout en citant le tag `v2.0.100` et `latest=2.0.100`. Cette erreur a bloqué les publications amont 2.0.100 et 2.0.101 pendant `prepublishOnly`.

Sur la ligne concernée, utilisez `replaceAll` ou un remplacement global `s/old/new/g`. Vérifiez séparément les quatre références et conservez les versions citées dans l’historique. Contrôlez ensuite le résultat.

```sh
node scripts/check-maintenance.mjs
```

Le contrôle de la cohérence de cette ligne a été introduit en amont en 2.0.100 à la suite du signalement M9.
