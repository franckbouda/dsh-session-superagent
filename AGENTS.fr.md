# Guide des agents qui contribuent à SuperAgent

Pour découvrir le plugin ou l’installer, commencez par le [README en français](README.fr.md). Ce guide indique les sources à consulter pour chaque changement et les contrôles qui ont déjà permis de détecter des régressions. Il reprend la structure de `MYCF711/magpie-plugin-scaffold` avec les commandes et incidents propres à SuperAgent.

## 0. Interface utilisateur et composants natifs de DSH

Pour les pages, les sous-vues, les fenêtres, les états vides, les formulaires et la barre d’état, réutilisez la structure et les ressources visuelles officielles de DSH. Avant de modifier un composant, consultez ces références dans l’ordre.

1. `$DSH_HOME/DSH-UI-official.md` et `$DSH_HOME/dsh-ui-official/`, collection de référence des composants et ressources.
2. [Arbre de l’interface DSH](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/ui-decomp/01-dsh-ui-tree.md) et [écarts avec l’interface officielle](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/ui-decomp/03-gap-map.md).
3. Pour les composants communs à SuperAgent et à l’hôte, [inventaire des ressources](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/ui-decomp/02-superagent-assets.md).

Réutilisez d’abord le composant officiel. S’il nécessite une adaptation, limitez-la à une couche. La création d’un composant dérivé est réservée au cas où l’hôte n’offre aucun équivalent. Consignez sa source, sa justification, son empreinte ou sa version et les vérifications restantes dans la carte des écarts. Appuyez-vous sur l’arbre de référence pour le DOM, les icônes, les couleurs et les interactions des fenêtres. La documentation existante dispense de réextraire l’archive asar ou de déduire une hiérarchie depuis une capture.

Vérifiez la saisie et le clic réels, la navigation au clavier, la restitution du focus, les deux thèmes et l’affichage étroit. Distinguez les résultats du banc de test des interactions réellement vérifiées dans l’hôte.

Les vues retenues au niveau de la session couvrent les tickets, l’exécution, la boîte d’envoi, les brouillons et la santé. Comparez le DOM, le CSS, le style calculé, les icônes et les commandes clavier avec DSH. Les fonctions Feishu, multiutilisateur et rôles d’équipe sortent de ce périmètre. Chaque lot demande deux revues indépendantes à l’aveugle, l’une en boîte noire et l’autre face à l’interface officielle. Les personnes chargées de ces revues partent sans connaître les choix d’implémentation ni les défauts déjà identifiés. **Avant tout envoi d’une modification d’interface, l’utilisateur doit avoir vu les captures et confirmé les interactions.**

### Navigation par session et environnement d’exécution expérimental

La [conception de la navigation et du runtime](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/%E8%AE%BE%E8%AE%A1-%E4%BC%9A%E8%AF%9D%E7%BA%A7%E5%AF%BC%E8%88%AA%E4%B8%8E%E8%BF%90%E8%A1%8C%E6%97%B6.md) consigne les objectifs, les choix et les vérifications.

- La session du projet tient le rôle de Lead. Un runtime indépendant peut réutiliser le routeur existant.
- Le tableau global se trouve dans la page du plugin à gauche et le tableau de bord du projet dans le volet droit de la session. Pendant la migration, l’ancienne vue centrale redirige vers le nouvel emplacement. Elle peut être retirée après validation.
- Le serveur applique le filtrage par `sessionId` et les protections d’écriture entre sessions.
- Stabilisez d’abord l’assemblage principal, les transactions et le cycle de vie, puis affinez les modules internes.
- Utilisez `watch_pr_start` pour les revues et les demandes de reprise. `watch_ack` acquitte la version courante. Depuis la version amont 2.0.4, un commentaire ultérieur, une réouverture ou un nouveau commit sur la branche peut réveiller la session malgré l’étiquette déjà posée.

## 1. Choisir les documents adaptés à la tâche

| Tâche | Lecture, dans l’ordre | Vérification attendue |
| --- | --- | --- |
| Prendre le projet en main | [README](README.fr.md), puis [maintenance](MAINTENANCE.fr.md) | Pouvoir expliquer les rôles des outils et les conditions de prise en compte des changements serveur. La référence amont de cette grille recensait 15 outils. |
| Faire un état des lieux ou une passation | État du projet dans le [guide de maintenance](MAINTENANCE.fr.md) | Relever `git status`, relancer les tests avec le mode hors ligne du dépôt et comparer les résultats à la référence concernée. |
| Modifier l’interrogation périodique, les réveils ou le curseur de suivi | [Architecture](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/01-%E6%9E%B6%E6%9E%84.md), `lib/watch.js`, puis [liste de régression](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/%E5%9B%9E%E5%BD%92%E6%B8%85%E5%8D%95.md) | Suite complète réussie et au moins un contre-exemple couvrant le comportement inverse. |
| Modifier Ticket, Thread, Executor ou Outbox | [Conception modulaire](docs/设计-模块化房间.fr.md), `lib/rooms/modular-runtime.js`, puis `lib/rooms/modular-outbox-host.js` | Contrôles de séparation des 20 modules et tests worker, inline, acquittement et reprise. |
| Modifier le panneau, une fenêtre ou la barre d’état | Section 0, ressources officielles, [système de conception](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/design-system.md), puis [textes du panneau](docs/面板文案.fr.md) | Réemploi des ressources, audit UI à 100 points, capture dans chaque thème, instantanés de texte régénérés avec `--write`. |
| Modifier un texte visible | [Textes du panneau](docs/面板文案.fr.md) et cas similaires dans `docs/kb/` | Mettre à jour les instantanés de `render-panel-copy.mjs` et `first-run.mjs`, puis obtenir un preflight réussi. |
| Documenter ou enrichir la base de connaissances | [Convention en quatre parties](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/kb/README.md) | Vérifier les quatre contrôles de `check-docs`, y compris l’égalité entre le nombre total de fiches et la somme par rubrique. |
| Publier une version | [Procédure de publication](UPDATING.fr.md) | Les cinq emplacements de version concordent, le tag, la release GitHub titrée par version et le paquet npm sont publiés. |
| Diagnostiquer une fonction invisible ou inactive | [Vérifications dans l’hôte](docs/真机验证清单.fr.md), puis `watch_doctor` | Identifier si le processus attend un rechargement, si les styles sont absents ou si les données manquent. |
| Traiter une PR externe | Section 3 | Reproduire, tester, créditer l’auteur, puis répondre et clôturer si la contribution est intégrée. |

Après une modification d’interface ou une publication, vérifiez ce que recevra effectivement l’utilisateur. Le serveur doit avoir rechargé le code, la feuille de style doit être injectée et les instantanés de texte doivent correspondre à l’interface.

## 2. Régressions discrètes déjà rencontrées

Les numéros de version ci-dessous documentent des incidents historiques.

| Nº | Symptôme | Vérification ou correction | Référence |
| --- | --- | --- | --- |
| 1 | La barre indique une veille sur deux, mais le panneau reste vide en chargement. | Réutiliser la réponse HTTP 304 uniquement si un corps déjà reçu peut être affiché. Sinon, effacer l’ETag et recommencer. | 0.9.167 |
| 2 | Une issue créée pendant que la session travaille reste ignorée et `cursor` reste nul. | Avancer l’ETag une fois le cycle consommé, y compris si aucun élément n’est nouveau, si l’observation est enregistrée ou si le réveil est livré. | 0.9.168 |
| 3 | Chaque cycle signale du JSON invalide alors que `gh api` fonctionne manuellement. | Reconnaître la séparation CRLF des en-têtes et du corps avec `--include`. La ligne de statut peut employer LF et les autres en-têtes CRLF. | 0.9.167 |
| 4 | Le texte d’une fenêtre se superpose et le fond ou les arrondis manquent. | Injecter la feuille de style lors de `apply()`, puis vérifier sa présence à l’ouverture de la fenêtre. | 0.9.159–161 |
| 5 | Le texte d’âge répète le marqueur de temps relatif. | `ageText()` fournit déjà ce marqueur. L’appelant doit utiliser le résultat complet. | 0.9.166 |
| 6 | Les mesures de hauteur semblent augmenter après une correction. | `querySelector` renvoie la première correspondance. Identifier la ligne mesurée avec `nth-of-type` ou un indice. | 0.9.151 |
| 7 | Tous les contrôles réussissent malgré une fonction défaillante. | Comparer les résultats attendus ou leurs propriétés structurées, par exemple le nombre, l’ordre ou les champs. | 0.9.167 |
| 8 | Les couleurs ou les étiquettes sont illisibles dans un thème. | Utiliser les variables `--dsw-alias-*`. L’audit doit compter zéro couleur en dur et zéro variable inventée. | [Système de conception](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/design-system.md) |
| 9 | L’ajout d’un `useState` fait échouer plusieurs tests. | La file des hooks utilise leur position. Ajouter en fin de liste et synchroniser `deskQueue` et `deskHooks` dans l’aperçu. | 0.9.157 |
| 10 | `git push --tags` échoue avec `already exists`. | Envoyer le nouveau tag explicitement, par exemple `git push origin v0.9.x`. Un conflit sur un ancien tag peut faire rejeter tout le lot. | 0.9.168 |
| 11 | Un index annonce 158 fiches alors qu’il en contient 176. | Comparer les totaux affichés avec les entrées réelles à l’aide de `check-docs`. | 0.9.169 |
| 12 | Après fusion dans `main`, une installation reçoit l’ancienne interface. | Livrer ensemble tag, release GitHub, publication npm et documentation. Contrôler la release la plus récente et la version résolue par `dsh plugin add`. | 2.0.0 |

## 3. Traiter les pull requests externes

1. Reproduire localement la cause annoncée avant la fusion. Une petite sonde ciblée suffit souvent.
2. Conserver intégralement les tests de l’auteur et ajouter un cas indépendant pour une autre entrée.
3. Créditer l’auteur dans le changelog, adapter la numérotation et préciser les modifications apportées lors de l’intégration ainsi que leur motif.
4. Si des corrections restent à faire, proposer précisément le changement et laisser l’auteur le réaliser sur sa branche. Garder la PR ouverte le temps de la revue.

La CI des pull requests contrôle les attributions. Elle peut refuser une PR de mainteneur qui duplique une contribution ou une reprise de code publié dans un commentaire sans le `Co-authored-by` correspondant. Pour contrôler manuellement, exécuter `node scripts/check-pr-attribution.mjs --pr N --repo owner/name`.

## 4. Opérations autorisées et limites

L’agent peut lire le code, exécuter les tests et les contrôles du dépôt, modifier `lib/`, `test/`, `client.js` et `docs/`, et discuter de conception dans l’issue concernée lorsque cet échange est autorisé.

L’arrêt ou le redémarrage de DSH et les modifications de `bundles` dans le profil utilisateur restent à la charge de l’opérateur. Gardez les jetons, clés privées et chemins absolus locaux hors des commits. Attribuez la mention « vérifié » uniquement à une opération réellement exécutée. Les branches des autres contributeurs restent sous leur contrôle.

## 5. Périmètre des modifications

| Fichier ou dossier | Exigence |
| --- | --- |
| `lib/watch.js`, `lib/redact.js`, `lib/gh-format.js` | Accompagner les changements de fonctions pures de tests. |
| `lib/index.js` | Décrire l’effet sur l’assemblage du plugin, les interrogations périodiques et le rechargement de l’hôte. |
| `client.js` | Produire les captures du panneau, des fenêtres ou des styles concernés. |
| `cordis.patch.yml` | Changer l’identifiant d’une ligne existante relève d’une version majeure. |
| Documentation | Suivre les changements de code et actualiser les totaux des index concernés. |

## 6. Développement et validation

```sh
npm test
node scripts/preflight.mjs
node scripts/ui-audit.mjs
node scripts/render-preview.mjs preview.html
```

- `npm test` active les options hors ligne du dépôt. Un `node --test` lancé seul peut réellement invoquer `gh`. Fiez-vous au résumé du preflight exécuté. La référence historique comptait 42 contrôles rapides ou 43 complets, et 11 pour l’interface. Le mode rapide omet l’autocontrôle et l’essai de fonctionnement complet.
- Un changement de `client.js` nécessite les deux thèmes dans `render-preview.mjs`. Vérifiez les interactions dans Chromium avec `scripts/verify-panel-chromium.mjs` via l’outil prévu par le dépôt, `ego-browser nodejs`.
- Ajoutez les nouveaux `useState` à la fin de leur file, puis adaptez `deskQueue` et `deskHooks`.
- Consultez le guide et les ressources de `$DSH_HOME/dsh-ui-official/` avant de travailler sur l’interface. Utilisez les composants officiels disponibles.
- Après ajout ou suppression d’un document, lancez `node scripts/check-docs.mjs`. `audit-readme-tests.mjs` contrôle les décomptes de tests annoncés dans le README.

## 7. Outils et contrat JSON

- Les outils produisent du texte par défaut. Quand l’outil prend en charge `format: 'json'`, il renvoie un objet `{ schemaVersion: 1, ... }`.
- Les changements de champs doivent être répercutés dans le [contrat JSON](docs/json-契约.fr.md) et `test/fixtures/contract-stability.json`.
- Les écritures soumises à confirmation nécessitent `confirm: true`. `watch_ack` constitue lui-même l’action de confirmation. Les identifiants passent par l’intégration de forge configurée, notamment `gh` ou les jetons Gitee et GitLab. Le modèle ne reçoit pas les secrets.

## 8. Diagnostic pour les agents

- **Panneau vide, outils absents ou route en 404.** Vérifiez d’abord l’intégrité du profil avec `pnpm run sync:profile:check`. Pour une installation utilisateur, suivez la procédure `dsh plugin ... add` du [guide d’installation](SETUP.fr.md).
- **Changement invisible.** Dans une installation `file:`, les liens physiques peuvent s’être rompus. `sync:profile:repair` répare la copie concernée. Le rechargement du serveur relève de l’opérateur.
- **Erreur `inactive context`.** Vérifiez la libération de l’ancienne instance et le rechargement de l’hôte. Un minuteur ne doit pas lire directement `ctx.agents`.
- **Session supprimée.** Consultez `lastError` dans `watch_status` avant d’envisager la création d’une nouvelle veille.
- Pour les essais dans l’application, utilisez la [liste de vérification](docs/真机验证清单.fr.md).

## 9. Publication

Suivez la [procédure de publication du fork](UPDATING.fr.md) et exigez un preflight complet réussi. Quatre éléments font partie de la même livraison.

1. Synchroniser les cinq emplacements de version et la rubrique en tête de `CHANGELOG.md`.
2. Créer et pousser le tag `v<version>` correspondant au commit validé.
3. Créer la release GitHub dans `franckbouda/dsh-session-superagent`, avec le tag pour seul titre. Le script historique `scripts/release-gh.mjs --latest` cible le dépôt amont dans cette révision. Le guide de publication donne la commande `gh` du fork.
4. Publier `dabou-dsh-superagent` sur npm et vérifier le paquet que `dsh plugin add dabou-dsh-superagent` installera.

Pour l’authentification, utilisez les identifiants npm fournis par l’opérateur ou la CI. Le fork utilise notamment une clé `npm_token` dans un fichier privé `secrets.json`. Gardez son chemin dans une variable de l’environnement local et limitez l’accès au fichier de configuration npm temporaire. Cet exemple suppose que `NPM_CONFIG_USERCONFIG` désigne cette configuration temporaire.

```sh
npm publish --access public --userconfig "$NPM_CONFIG_USERCONFIG"
```

Supprimez la configuration temporaire après usage. Le jeton ne doit apparaître ni dans les journaux, ni dans l’historique des commandes, ni dans le dépôt. `npm publish` exécute `prepublishOnly`, qui lance `preflight --fast`. Un profil aux liens rompus ou un changement du code d’exécution dépourvu de nouvelle version peut bloquer cette étape.

La publication au registre est asynchrone. Contrôlez une réponse HTTP 200 pour `registry.npmjs.org/<pkg>/<version>`, puis la concordance de `dist-tags.latest` avec la version. Le délai observé historiquement était d’une à trois minutes. Sur certains comptes avec authentification renforcée, l’amont a observé `409 Cannot publish over previously staged version`. Contrôlez d’abord l’état de la version et de la publication en attente, puis suivez le parcours d’authentification demandé par npm.

Enfin, comparez le `tag_name` de `gh api repos/franckbouda/dsh-session-superagent/releases/latest` avec la version renvoyée par `npm view dabou-dsh-superagent version`, en tenant compte du préfixe `v` du tag.

## 10. Référence historique du fork

La référence de `dabou-dsh-superagent` enregistrée dans le guide source est **0.0.3** avec le tag et la release `v0.0.3` et, à cette date, `latest=0.0.3` sur npm. Elle comptait 1 646 tests, dont 1 645 réussis et un réservé à Windows, 20 sur 20 pour les frontières de modules, 42 contrôles rapides ou 43 complets et 11 contrôles d’interface sur 11. Le contrôle d’attribution s’exécutait en CI de PR et était ignoré en local et sur un push de `main`. Pour un état actuel, relancez les contrôles et comparez la [maintenance du fork](MAINTENANCE.fr.md).

La version amont `MYCF711/dsh-session-superagent` 2.0.113 et ses 1 548 tests situent le point de départ historique. Les essais suivants ont été consignés à cette époque.

- Sur un hôte sans `webServer`, `watch_start`, le nouvel import suivi de `apply` et la reprise de l’intervalle ont été vérifiés. D’autres tests couvraient l’échec isolé d’une veille et la persistance de `lastError`.
- Dans Chromium, les quatre opérations d’ajout, d’édition, de suppression et de sauvegarde multisegment de l’issue #58 ont réussi. L’issue #60 comptait quatre validations sur quatre pour la création d’une veille « nouveaux commentaires uniquement », sa modification et deux relectures.
- Trois échecs du banc complet rc.2 sur Orbit et Modal étaient reproductibles sur `main` sans modification. Les décomptes historiques étaient de 57/60 pour `main` et de 65/68 pour la branche comprenant #60. Ces trois échecs restent distincts des vérifications réussies.
- L’outil `github` a été utilisé de bout en bout avec `POST /markdown` pour vérifier la transmission du corps de requête sans modifier un dépôt.
- La lecture d’écran, les interactions tactiles et l’IME après rechargement de la WebView DSH, ainsi que l’écriture de contenu sur un dépôt réel ou sur Gitee, restaient à vérifier.

## 11. Répondre dans une issue ou une PR

Limitez le commentaire à l’élément concerné. Indiquez la reproduction, la cause, la correction, la vérification, les possibilités de mise à jour ou de retour arrière et les renseignements d’environnement qui manquent.

- Écartez la version en cours sur la machine du mainteneur, les tâches d’arrière-plan et les corrections ou publications sans rapport avec le sujet.
- Distinguez les observations du mainteneur de l’environnement de la personne qui signale le défaut. Laissez-lui les décisions qui lui reviennent et réservez les annonces de version aux publications effectives.
- Une modification de commentaire ne rappelle pas les courriels déjà envoyés. Avant l’envoi, vérifiez que chaque information concerne réellement cette issue ou cette PR.
