# Vérifier le plugin dans DSH

Ce parcours distingue ce que vous voyez dans la session, ce que le serveur déclare et ce que le dépôt a réellement reçu. Utilisez un profil de test pour expérimenter des écritures.

## Vérifier la version et la langue

1. Dans la déclaration de `session-superagent`, réglez `config.locale` sur `fr`. Rechargez le profil lorsque cela convient à ses utilisateurs.
2. Ouvrez la page du plugin et son panneau de session. Vérifiez les onglets, les infobulles et les réglages. Le titre peut conserver un nom de marque personnalisé.
3. Depuis le paquet installé, lancez `node bin/check.mjs --locale fr --port 65466` en remplaçant le port si nécessaire. Comparez les versions installée et chargée. Une instance headless peut exécuter des veilles même si elle ne sert aucune page Web.
4. Depuis le dépôt, comparez le profil sur disque et le serveur actif avec les contrôles ci-dessous. Le profil Desktop peut fonctionner sans port HTTP accessible.

### Comparer les profils installés

Lancez `npm ci` dans le dépôt si les dépendances de développement manquent. Remplacez la version de DSH ci-dessous par celle de l’hôte à qualifier. Si les deux hôtes utilisent des versions différentes, lancez le contrôle séparément avec `--profile desktop` puis `--profile web`.

```sh
node scripts/check-profile-version.mjs --dsh-version 0.3.0-rc.3 --require-current
```

Le script examine `$DSH_HOME/profiles`, par défaut `~/.dsh/profiles` puis l’ancien emplacement `~/DeepSeek Harness/home/profiles`. Il contrôle la déclaration npm de chaque profil, les dépendances du plugin, la version de Node utilisée pour le diagnostic et la plage de compatibilité DSH du paquet installé. Sans `--dsh-version` ou `DSH_VERSION`, il indique que cette dernière vérification reste à faire. Pour une dépendance résolue au niveau du profil, l’absence d’une seconde copie dans le plugin est normale.

Une installation `0.0.3` satisfait `^0.0.3` mais peut être incompatible avec l’hôte. L’écart par rapport au dépôt est informatif pour les versions npm, sauf avec `--require-current`. Une déclaration `file:` vers ce dépôt exige toujours une version identique. Le code de sortie vaut 0 si les contrôles exécutés réussissent, 1 si un écart bloquant subsiste, 2 si aucun profil n’est comparable. L’option `--fix`, réservée à l’opérateur, modifie uniquement les déclarations de version exacte en désaccord avec l’installation et dont les autres contrôles passent. Elle conserve les plages et les liens.

### Contrôler le serveur Web et le client chargé

Sur un profil de recette isolé, ouvrez le lien de démarrage généré par DSH et affichez le panneau. Le banc de test peut réutiliser sa page Playwright connectée et conserver les identifiants dans le navigateur.

```js
import { verifyLive, liveOptions } from './scripts/verify-live.mjs'
const result = await page.evaluate(verifyLive, liveOptions)
console.table(result.rows)
if (!result.ok) throw new Error('Contrôle Web incomplet ou en échec')
```

Pour la même vérification manuelle, `node scripts/verify-live.mjs --browser` imprime l’expression autonome à examiner et à exécuter dans la console de la page DSH connectée. Le contrôle vérifie la feuille de style active et la dernière annonce de version du client dans les mesures de chargement du navigateur. Si cette annonce n’est plus disponible, recommencez juste après le chargement de la page de recette.

Pour un serveur accessible sans session, `node scripts/verify-live.mjs http://127.0.0.1:65466` vérifie uniquement la partie HTTP. Utilisez l’adresse réelle sans lien de connexion ni identifiants. Le diagnostic effectue des lectures de `state`, `diagnose`, `update`, `tickets`, `outbox` et `draft`, puis compare le nombre de routes annoncé au contrat. Le contrôle de `state` attend 200 puis 304 avec le même ETag à état stable. Le rapport distingue versions sur disque et en mémoire. Les routes d’écriture et les outils nécessitent une recette séparée.

| Résultat | Prochaine vérification |
|---|---|
| 401 | Rouvrir le profil par le lien de démarrage et contrôler depuis la page connectée. |
| 403 | Vérifier les droits de la session et l’origine Web. |
| 404 | Contrôler le chemin, le profil, les routes montées et la compatibilité du paquet avec DSH. |
| Serveur inaccessible | Vérifier l’adresse, le port et le mode de l’hôte. |
| Versions différentes | Identifier le profil et l’installation réellement chargée. Si seul le serveur conserve une ancienne version, organiser le rechargement avec l’opérateur. |

## Contrôler la confidentialité du panneau

Sur un profil de test, ouvrez le panneau et la liste de la barre d’état. Simulez un refus de lecture de la route `/state` par DSH. Avec une réponse 401 ou 403, les noms et compteurs disparaissent. La confirmation de suppression se ferme. Une réponse 500 isolée conserve le dernier affichage valide avec un avertissement. Après un refus, même une panne temporaire ne doit pas faire revenir l’ancien contenu. Rétablissez les droits et cliquez sur **Réessayer**.

Ouvrez deux vues de la même session, puis actualisez-les dans un ordre différent de celui des réponses. Chaque vue conserve l’ETag de sa propre réponse acceptée. Une réponse 304 ne peut réutiliser que le contenu correspondant. En son absence, le panneau tente une seule lecture sans condition avant de proposer un nouvel essai. Les réponses aux requêtes obsolètes ne modifient pas la version de la vue.

### Vérifier la cible d’une commande

1. Dans le panneau et la barre d’état, ouvrez la confirmation de suppression d’un suivi de test. Faites échouer la prochaine lecture avec HTTP 500. Vérifiez que la suppression est indisponible et que vous pouvez annuler. Vérifiez aussi les commandes individuelles et groupées. Aucune commande ne doit partir pendant la panne.
2. Conservez une saisie en cours. Cliquez sur **Réessayer** et vérifiez que le focus reste dans le panneau. Une nouvelle lecture valide ou une réponse 304 correspondant à la copie affichée permet à nouveau l’enregistrement.
3. Depuis une autre fenêtre, modifiez la règle avant de confirmer la suppression. La confirmation ouverte sur l’ancienne règle doit être bloquée. Si le changement n’est pas encore visible, le serveur doit refuser la commande avec HTTP 409. Relisez la liste et vérifiez que la nouvelle règle existe toujours.

### Repérer une interruption de lecture

1. Sur un suivi avec affichage dans le panneau, comparez une réponse HTTP 403 avec délai de reprise et une réponse 403 pour manque de droits. La ligne repliée doit annoncer respectivement **Quota atteint** et **Accès refusé**. Une période à vérifier reste signalée dans les deux cas.
2. En présence d’un suivi interrompu, vérifiez l’avertissement de la rubrique **Notifications**, même si la liste est vide. Filtrez sur un autre dépôt en bon état. L’avertissement doit disparaître, comme après une reprise normale.
3. Dans les deux thèmes, utilisez **Avec incidents uniquement** à la souris puis au clavier. Vérifiez le contour, le focus et la sélection des suivis interrompus. Une restriction habituelle de couverture, comme une source accessible seulement par relais, ne constitue pas un incident à elle seule.

### Vérifier la réouverture des notifications

Sur deux suivis, ouvrez une seule boîte de notifications. Simulez un quota HTTP 429 sur sa liste. Les titres et compteurs masqués doivent quitter la page, même si le relais attend encore. Après reprise, vérifiez que seule la boîte ouverte retrouve son état. Inversez l’ordre des lignes, puis refaites l’essai au clavier. Une fermeture manuelle doit être respectée.

Recommencez en remplaçant le quota par un refus de lecture puis par une liste réellement vide. Après le retour des alertes, la boîte doit rester fermée. Changez ensuite le rôle ou la révision du suivi sans retirer la ligne. Le nouveau groupe doit être fermé. Aucun de ces parcours ne doit marquer une notification comme lue.

## Exercer la session en français

- Ouvrez la page globale dans les deux thèmes, puis la colonne de droite d’une session. Faites le même essai en fenêtre étroite.
- Ouvrez une fiche avec le clavier. Parcourez les champs, changez de section, fermez la fenêtre avec Échap et vérifiez le retour du focus.
- Dans une veille de test, vérifiez le texte de confirmation avant d’enregistrer, de suspendre ou de supprimer. Annulez puis rouvrez pour vérifier l’état.
- Lancez `watch_status()` et `watch_doctor()`. Comparez leurs résultats à `watch_status({format:"json"})`. Les explications se lisent en français et les clés du contrat restent exploitables.
- Vérifiez un réveil depuis une issue, puis depuis une PR GitHub ou une MR GitLab. Une approbation GitLab représente l’état exposé par la forge. Le titre, les commentaires et les étiquettes affichés sont les données du dépôt.
- Avec un compte de test autorisé, confirmez un élément et relisez son étiquette et son éventuel commentaire directement sur la forge. Relevez séparément le résultat de chaque service essayé.

### Rechercher une décision

1. Dans **Décisions**, utilisez deux suivis, dont un en observation seule. Cherchez un numéro seul, puis précédé de `#` ou de `!`. Ces préfixes sont facultatifs et ne limitent pas la recherche à une forge. Vérifiez le compteur, la conservation de tous les numéros d’une décision groupée et le message affiché pour un numéro absent. Essayez ensuite une adresse de dépôt complète.
2. Ouvrez **Suivre le parcours**. Une observation sans réveil ne doit pas compter comme un échec. Comparez au texte de `watch_trace`. Un élément reporté doit rester consultable même sans tentative de réveil.
3. Changez de numéro, puis effacez la recherche pendant le chargement. Vérifiez que le parcours précédent ne réapparaît pas après la réponse du serveur. Répétez après un refus de lecture.
4. Comparez deux décisions de part et d’autre de minuit avec l’horloge locale. L’heure à la seconde doit confirmer leur répartition entre les deux jours. Retrouvez le même instant dans le parcours et les événements. Au survol, consultez la valeur originale fournie par le serveur. Vérifiez l’aide au clavier et dans les deux thèmes.
5. Placez le focus dans « Rechercher » au clavier en haut de page. Vérifiez le contour sur ses quatre côtés dans la fenêtre complète. Parcourez les rubriques avec les flèches. Seul le nom de la rubrique active doit être souligné.
6. Dans **Décisions**, ouvrez l’aide du journal au clavier puis à la souris. Si l’espace le permet, elle doit laisser les onglets visibles. Appuyez sur Échap et vérifiez que le focus reste sur le bouton d’aide. Recommencez sur un panneau étroit, à 200 % et dans les deux thèmes.
7. Dans **Déclencheurs**, ajoutez une surveillance avec une étiquette accentuée après rechargement. Vérifiez le focus de la session lorsque le serveur répond immédiatement, puis après un délai. Recommencez en plaçant le focus hors du formulaire avant la réponse. Il doit rester sur la commande choisie.

### Vérifier la lecture sur plusieurs pages

Sur les profils de recette Desktop et Web, utilisez des veilles de test dont vous connaissez le nombre, les droits et les derniers événements. Répétez les contrôles avec `watch_status` et `watch_pr_status`.

1. Vérifiez qu’une réponse courte conserve son format, sans objet `page`. Pour une réponse longue en texte, lancez la commande de suite indiquée. Chaque page rendue par DSH doit respecter la limite par défaut de 8 192 caractères Unicode, y compris avec des accents et des emoji.
2. Appelez l’outil avec `{format:"json"}`. Vérifiez que chaque réponse se décode. Reprenez avec `{format:"json", cursor:page.nextCursor}` tant que le curseur est une chaîne. La dernière page indique `null`. Comparez les résultats à `page.totalWatchers` et `page.totalShared`. Suivez `page.offset` dans les veilles puis dans les vues partagées.
3. Pour une veille répartie sur plusieurs pages, repérez `page.detailOffset`. Comptez `watchers[0]` une seule fois. Contrôlez l’ordre et l’unicité des notifications puis des décisions, dans la limite de 12 de chaque par veille. Pour les demandes de fusion, réunissez les clés de `seenComments` et comparez leur nombre à `tracked`. Si une entrée donne des fragments, concaténez ses valeurs `page.fragment` dans l’ordre avant de décoder son JSON.
4. Essayez le curseur dans une autre session, avec l’autre outil ou dans l’autre format. Vérifiez le refus après retrait d’un droit ou changement de liste. Recommencez sans curseur et vérifiez que seules les veilles encore accessibles apparaissent. Un appel sans session identifiée ne doit révéler aucune veille.
5. Contrôlez que la lecture ne marque aucune notification comme lue, ne réveille aucune session et ne modifie pas la réponse HTTP du panneau. N’engagez aucune action sur une cible incomplète.

## Identifier l’installation utilisée par les bancs Chromium

Sans lancer de navigateur, vérifiez l’archive et l’exécutable choisis par chacun des deux bancs :

```sh
node scripts/verify-panel-chromium.mjs --print-paths
node scripts/verify-session-ui-chromium.mjs --print-paths
```

Pour imposer une installation, donnez à `DSH_INSTALL_ROOT` le chemin du dossier Windows ou du bundle `.app` macOS. Pour choisir les deux fichiers vous-même, renseignez ensemble `DSH_ASAR` et `DSH_ELECTRON` : ils priment sur le dossier. En recherche automatique, les bancs sélectionnent l’installation complète dont l’archive est la plus récente. Ce contrôle ne remplace pas l’essai interactif.

### Rejouer les contrôles visuels

Les cinq scripts de recette partagent le lecteur des ressources installées dans DSH. Il prend en charge les modules chargés par les extensions de l’interface et les feuilles de style séparées de DSH 0.3. Les composants React et les styles sont ceux de l’installation sélectionnée. L’API, les sessions et les dépôts sont simulés sur la boucle locale.

Depuis la racine du projet, un environnement équipé de `ego-browser` peut envoyer sur l’entrée standard la configuration des chemins suivie du script. Cette commande place les images dans `tmp-artifacts/` et conserve les références de la documentation.

```sh
for banc in panel-chromium session-ui-chromium ui-primitives ui-toast-responsive panel-button-contrast
do
  {
    node -e "console.log('process.env.DSH_SUPERAGENT_REPO = ' + JSON.stringify(process.cwd()))"
    echo "process.env.DSH_PANEL_ARTIFACTS = process.env.DSH_SUPERAGENT_REPO + '/tmp-artifacts/panneau'"
    cat "scripts/verify-$banc.mjs"
  } | ego-browser nodejs || exit 1
done
```

- `DSH_PANEL_ARTIFACTS` active la capture de dix vues en clair et en sombre, dont le formulaire de surveillance du dépôt et le menu Orbit. Sans cette variable, les contrôles du panneau et les captures de régression dédiées se poursuivent.
- `DSH_SESSION_UI_ARTIFACTS` reçoit les captures globales et de session, les journaux de requêtes et le bilan de navigation. Vérifier le repli de la section « Objectif de la session » et la relecture dans la seule session active.
- `DSH_UI_ARTIFACTS` reçoit les captures des composants, des notifications et du contrôle de contraste. Le protocole d’accessibilité de Chromium donne accès aux rôles et aux noms accessibles. Un essai avec VoiceOver reste nécessaire pour valider la restitution sonore.

Le contrôle hors ligne `node scripts/test.mjs test/chromium-modules.test.mjs test/chromium-install-paths.test.mjs` vérifie les chemins et la syntaxe des modules générés pour les cinq bancs. La commande `node scripts/audit-preview.mjs` valide séparément les deux thèmes de l’aperçu statique.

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

## Réponse partielle sur un ticket ou une demande de fusion

1. Dans un profil de recette, excluez une étiquette et les brouillons. Faites renvoyer par la forge simulée une demande de fusion qui porte l’étiquette exclue, puis la même demande sans le champ des étiquettes. Rétablissez le champ à l’identique, sans changer l’horodatage.
2. Rejouez le scénario avec un brouillon sans étiquette, en omettant cette fois le champ du brouillon. Dans les deux cas, vérifiez le journal et la file de notifications. Aucune notification ne doit partir.
3. Comme contrôle inverse, fournissez une liste explicitement vide pour confirmer le retrait de l’étiquette sur une demande publiable. Dans un second essai, confirmez explicitement la sortie du mode brouillon. Attendez une seule notification dans chaque cas, même si la réponse est relue.
4. Changez la révision de tête pendant que le champ indispensable à l’exclusion est absent. Vérifiez que la notification attend la confirmation, puis qu’elle part une seule fois si la nouvelle révision est admise. Une révision exclue doit rester silencieuse.
5. Conservez le dossier du profil sur la version précédente. Mettez le plugin à niveau après avoir programmé une réponse incomplète dès le premier relevé automatique. Rétablissez les mêmes données puis changez réellement le commit. Seul ce changement doit être annoncé.
6. Recommencez sur GitHub et GitLab, puis sur l’autre hôte. Conservez des mesures distinctes pour le filtrage, la mise en file et la remise effective.

## Deux personnes modifient un brouillon

1. Dans deux fenêtres de recette, ouvrez le même ticket de la même session et saisissez deux réponses différentes. Enregistrez la première. Dans la seconde fenêtre, attendez l’actualisation ou tentez d’enregistrer l’autre texte.
2. Contrôlez les deux versions dans le volet Brouillon. L’ancienne réponse locale reste lisible. Tant que vous n’avez pas choisi, l’enregistrement et l’effacement sont bloqués. Testez aussi le cas où le premier rédacteur a vidé le brouillon.
3. Choisissez « Garder le texte local ». Modifiez le texte, choisissez « Enregistrer ma version », puis annulez. Vérifiez que le serveur conserve le premier texte. Recommencez et confirmez « Remplacer ». Le serveur doit enregistrer le nouveau texte une seule fois.
4. Si le premier rédacteur a encore modifié sa version entre-temps, la comparaison doit présenter la nouvelle révision. La confirmation précédente ne l’autorise pas à être écrasée.
5. Dans un nouvel essai, choisissez « Adopter la version serveur ». Annulez puis confirmez. La saisie doit reprendre la version choisie sans nouvelle écriture. Vérifiez le focus au clavier et répétez le parcours sur les deux hôtes, dans les deux thèmes.
6. Après « Remplacer », vérifiez que le focus revient au champ dès sa réactivation, même si le dialogue disparaît avant. Si vous avez choisi une autre commande entre-temps, elle doit garder le focus.
