# Guide du système de conception repris du plugin officiel dsh-superagent

Le panneau SuperAgent réutilise la feuille de style officielle intégrée à `client.js` dans `PORTED_CSS`. L’inventaire d’origine décrivait environ 40 ko et 208 classes. Sur la révision examinée du fork, l’extraction hors commentaires donne 244 noms de classe `dt-*` distincts et 35 variables d’hôte référencées par `var(--dsw-…)`. Pour modifier un écran, partez des composants et des styles déjà présents.

## Références officielles

Ouvrez d’abord `$DSH_HOME/DSH-UI-official.md` et les ressources `$DSH_HOME/dsh-ui-official/`. Cherchez le composant officiel, puis vérifiez les adaptateurs existants. Pour chaque adaptation, consignez la source, la version ou l’empreinte, la raison et la vérification restante.

### Erreurs de connexion, DSH 0.3.0-rc.4

La 1.0.54 conserve les messages d’alerte de la barre d’enregistrement et de la simulation. La simulation place le résultat sous le bouton et reprend le liseré des erreurs de champ. Le choix actif de la commande de sélection de SuperAgent utilise le premier niveau de texte de DSH pour son trait intérieur. La taille des commandes et les composants DSH restent inchangés. Pour la simulation et la vérification des accès, le message précise que la saisie est conservée et nomme la commande à relancer. Le client traduit les pannes de connexion, les délais dépassés et les interruptions de requête. Si la réponse arrive incomplète après une écriture, actualisez le panneau pour vérifier si la modification a été enregistrée avant de la demander à nouveau. Une réponse HTTP 404 ne doit pas provoquer un second envoi de la commande. Les lectures peuvent toujours chercher l’adresse active du plugin et réessayer une fois.

En création, le refus invalide la confirmation précédente. « Vérifier avant d’ajouter » relance seulement le contrôle des accès. Le message occupe une ligne entière pour garder les deux actions côte à côte quand leur largeur le permet. En édition, « Vérifier mes accès » reste distinct de l’enregistrement.

Pour vérifier la récupération, interrompez la vérification des accès puis la simulation dans un profil de test. Vérifiez le message en français, les champs saisis et l’absence de création. Rétablissez la connexion et relancez chaque vérification. Le résultat doit remplacer l’erreur. Contrôlez les deux thèmes, le clavier et la restitution avec un lecteur d’écran.

### Aperçu et relecture, DSH 0.3.0-rc.4

La 1.0.50 réutilise le bouton de `dsh-client-ui-primitives/src/client/Button.tsx` et les sélecteurs et zones de texte du panneau. Le bouton de chargement reste dans l’ordre de tabulation durant la requête. Les attributs `aria-busy` et `aria-disabled` annoncent l’attente et le gestionnaire ignore toute activation supplémentaire. Désactiver le bouton par l’attribut HTML `disabled` faisait perdre le focus sur les deux hôtes.

Le bouton de relance reprend la variante avec bordure du bouton d’aperçu. La vérification orthographique est désactivée sur la seule consigne qui contient le schéma JSON. Le bouton d’optimisation indique que la consigne sera envoyée au modèle. À 620 px, le texte d’aide peut se trouver sous le bord de la fenêtre. La destination figure donc aussi dans le bouton « Optimiser la consigne avec le modèle ». Son aide et le mode de relecture automatique sont distincts.

Les quatre libellés utilisent `htmlFor`. Si le catalogue échoue, `aria-describedby` relie le sélecteur au message d’état tant que ce même dépôt reste visible. Une nouvelle lecture enlève le message. Vérifier la restitution avec VoiceOver et le maintien du choix au clavier en cas d’échec puis de rétablissement du service.

### Contours des commandes, DSH 0.3.0-rc.4

La 1.0.49 conserve les primitives de DSH et les dimensions de chaque commande. Sur le banc des deux thèmes, la couleur des bordures de repli donnait un rapport de 1,19 à 1,92 avec le fond. Le seuil est de 3. La couche d’adaptation utilise `--dsw-alias-label-tertiary` dans le panneau, les fenêtres et la barre d’état. Les commandes désactivées gardent leurs propres styles. Le bouton natif sans bordure reste sans bordure.

| Source dans `dsh-client-ui-primitives/src/client` | Adaptation et vérification |
|---|---|
| `Button.module.css` · SHA-256 `90183bb1a427e52cecbf08981e51177f12b3a97d61bb5f50446be49c1975ed3d` | La variante `outline` dessine un trait intérieur. Le bouton du plugin porte `data-sa-outline` afin de renseigner la couleur officielle `--dsh-button-outline-color`. Mesurer le trait intérieur et vérifier le survol et la navigation au clavier. |
| `Input.module.css` · SHA-256 `9e720c81ec2956e847d663656a78c882b72987bd001140e5656117bcd14a5727` | La bordure entoure le champ complet. Au clavier, un contour extérieur matérialise le focus. Vérifier la lisibilité simultanée de la bordure d’erreur et de ce contour. |
| `PORTED_CSS` et `DOCK_CSS` dans `client.js` · 1.0.49 | Les commandes locales et le repli sans primitives utilisent le même alias. Le contrôle automatique des deux thèmes exige zéro groupe hors seuil, sans dérogation pour le brouillon. Refaire la mesure sur les composants natifs de chaque nouvelle version de DSH. |

### Formulaire de surveillance, DSH 0.3.0-rc.3

Dans les bannières d’erreur et le pied du formulaire, les alias DSH `label-primary` et `state-error-primary` servent respectivement au texte et au liseré. Dans le thème clair, le rouge appliqué au texte descendait sous le rapport de contraste de 4,5 pour 1. Le formulaire porte un nom accessible. Après une modification concurrente, seule la barre d’enregistrement annonce le conflit, à côté de la commande de reprise.

La 1.0.4 reprend les champs, sélecteurs, pastilles et fenêtres de confirmation de DSH. La pastille d’un dépôt dont tous les suivis sont suspendus utilise l’état neutre `idle`. Le conflit de modification propose de recharger les données, puis rend le focus au modèle. Dans `.dt-form`, le titre `.dt-section-name` accepte les retours à la ligne. Le titre de la fréquence dépassait la largeur du formulaire à 314 px. Vérifier ce cas dans les deux thèmes, au zoom normal et à 200 %, ainsi que la lecture avec VoiceOver.

## 1. Couleurs et variables du thème

Les variables `--dsw-alias-*` et `--dsw-elevation-*` sont fournies par l’hôte. Le tableau regroupe les suffixes et leurs usages.

| Famille | Variables ou suffixes | Usage |
|---|---|---|
| Texte | `label-primary`, `label-secondary`, `label-tertiary`, `label-caption`, `label-dimmed` | Titres, corps de texte, informations secondaires, légendes, états désactivés |
| Fonds | `bg-base`, `bg-layer-1` à `bg-layer-3`, `bg-mask-1`, `bg-module-platform` | Fond de page, cartes, champs, masque |
| Contours | `border-l2`, `border-l3`, `border-l4` | Bords de cartes, séparateurs, champs |
| États | `state-success-primary`, `state-warn-primary`, `state-error-primary`, `state-idle-primary`, `state-business-primary` | Indicateurs d’état, tons des étiquettes, bordure de notification |
| Interactions | `interactive-bg-hover`, `interactive-bg-active`, `button-primary-fill`, `button-primary-hover`, `button-ghost-active-fill`, `button-ghost-active-border`, `link`, `brand-primary` | Boutons, liens, survol et sélection |

Les deux niveaux d’ombre sont `elevation-soft` pour une carte et `elevation-prominent` pour une fenêtre superposée. L’inventaire mentionne aussi `dsw-shadow-lv3` et `dsw-static-neutral-bluish-00` (blanc).

Un ancien défaut provenait du nom `--dsw-alias-success-500`, absent de l’hôte. L’étiquette apparaissait alors comme du texte sans fond. Pour un état de succès, la variable attendue est `--dsw-alias-state-success-primary`.

## 2. Classes de composants par usage

Les nouvelles pages peuvent reprendre les familles suivantes. Les valeurs chiffrées décrivent les styles relevés, à vérifier dans la version de DSH visée.

| Usage | Classes et propriétés |
|---|---|
| Structure de page | `dt-page` avec `height:100%`, `overflow:auto` et `padding:28px clamp(24px, 4vw, 48px) 0`, puis `dt-page-head`, `dt-page-title`, `dt-section` et `dt-section-title` |
| Onglets | `dt-tabs` avec `display:flex`, un espacement de 20 px et une bordure basse de 0,5 px. `dt-tab` utilise `padding:0 8px` et des caractères de 13 px. |
| Listes | `dt-rows`, `dt-row`, `dt-row-main`, `dt-row-title`, `dt-row-meta`, `dt-row-actions`, `dt-row-buttons` |
| Étiquettes | `dt-tag` avec l’attribut `data-tone`. Les valeurs comprennent `success`, `warning`, `error` et `outline`. |
| Boutons | `dt-btn` utilise un rayon de base de 18 px. Le format `dt-btn-md` mesure 36 px de haut. Le format `dt-btn-sm` mesure 28 px de haut, avec un rayon de 14 px et une police de 12 px. Les variantes portent les suffixes `-primary`, `-outline`, `-ghost`, `-icon` et `-busy`. |
| Formulaires | `dt-form`, `dt-field`, `dt-input`, `dt-textarea`, `dt-select`, `dt-switch`, `dt-switch-row`, `dt-input-icon` |
| Notifications et fenêtres | `dt-toast` utilise `position:fixed`, `top:40px` et `z-index:1100`. La modale associe `dt-modal-root`, en position fixe avec `inset:0`, et `dt-modal`. Autres classes : `dt-spinner` et `dt-error`. |
| Données | `dt-stats`, `dt-stat`, `dt-stat-value`, `dt-kv`, `dt-table`, `dt-timeline`, `dt-count` |
| Glossaire | `dt-glossary`, `dt-glossary-group`, `dt-glossary-modal`, `dt-legend` |
| États vides et aide | `dt-empty`, `dt-hint`, `dt-link`, `dt-more-link` |
| Aides et choix de formulaire | `dt-field-help` (consigne de saisie permanente, jeton `--dsw-alias-label-secondary`, reliée au contrôle par `aria-describedby`), `dt-switch-help` (aide dédiée d'un commutateur, sa propre ligne dans le conteneur étroit), `dt-choice-segment` (classe racine du groupe radio nommé local — hors de la liste masquée du périmètre session ; état sélectionné stylé par `aria-checked`) |

La feuille importée contient aussi les familles `dt-ticket*`, `dt-admission*`, `dt-changed-*`, `dt-prompt*` et `dt-rule*` du système officiel de tickets, de distribution et d’évaluation. La fiche initiale les recensait comme disponibles pour de futurs écrans. Leur présence dans la feuille ne suffit pas à déterminer si une vue de la version examinée les utilise.

### Saisie des listes dans les formulaires de surveillance

La 1.0.35 réutilise le champ de DSH 0.3.0-rc.4 et le contour d’erreur du formulaire des réglages. Le liseré utilise `state-error-primary` et le focus reste visible à l’extérieur du champ. Le texte en `label-primary` est placé sous le contrôle avec `role="alert"`. Le champ signale son état par `aria-invalid` et référence le message puis l’aide par `aria-describedby`.

L’adaptation du lien d’action de DSH sert à revenir au premier champ en erreur depuis la barre d’enregistrement ou l’exemple. La commande ouvre le groupe si nécessaire et centre le contrôle à la demande. Vérifier les deux thèmes, la largeur de 320 px, deux erreurs simultanées et l’annonce par VoiceOver. Le contrôle automatique des attributs ne vérifie pas cette annonce.

### Veilles suspendues pendant la migration

Pour DSH 0.3.0-rc.4, la vue globale et le volet de session réutilisent la ligne de suivi, son état suspendu et la zone de texte `dt-ticket-note`. La barre d’état conserve la ligne de détail DSH et son explication. Les commandes réutilisent `Button`, `IconPlayOutlineMedium` et `IconPauseOutlineMedium` des primitives DSH. Les hôtes dépourvus de ces icônes gardent les pictogrammes locaux. Les boutons et les étiquettes peuvent passer à la ligne ensemble. À 768 px, le conteneur DSH est parfois plus large que 640 px alors que les boutons dépassent encore de la ligne. Le volet de détail reprend la structure `details` des sources de collecte. La mention « Migration à vérifier » est lisible en dehors de l’infobulle. Le bouton de reprise groupée compte uniquement les suivis que la personne peut reprendre. Vérifier les deux thèmes, le clavier et le focus quand cette commande disparaît.

### Focus après ajout et vérification des accès

La version 1.0.30 conserve le composant de confirmation de DSH et le sélecteur de session existant. Dans DSH 0.3.0-rc.4, la confirmation en haut du panneau pouvait masquer le nom de la session. Après un ajout réussi, le formulaire centre uniquement le champ qui a effectivement repris le focus. Une modification, un abandon, une erreur ou un déplacement volontaire du focus ne déclenchent pas ce recentrage. La carte de résultat utilise son titre visible comme nom accessible grâce à `aria-labelledby`.

Vérifier sur Desktop et Web la visibilité du nom pendant la confirmation, le retour au clavier après une saisie composée et le nom du dépôt après une nouvelle vérification. Vérifier séparément l’annonce vocale avec VoiceOver.

### Périodes à vérifier dans la vue d’ensemble

La version 1.0.28 reprend le bouton de filtre `Stat`, le couple HTML `details` et `summary` et les lignes `KeyValues` déjà utilisés dans le panneau. Le compteur porte sur les suivis. Le détail sépare les plages historiques en heure locale du résultat courant. Le panneau ne crée aucun composant, style ou pictogramme supplémentaire. Contrôler le clic, Entrée, Espace, le focus et le retour à la ligne dans les deux thèmes, puis vérifier la restitution dans l’hôte et avec un lecteur d’écran.

### Décisions récentes dans le détail d’une veille

La version 1.0.69 réutilise la chronologie du panneau de session de DSH 0.3.0-rc.4. La liste ordonnée `dt-timeline` et les éléments `dt-event` séparent les décisions. Le libellé d’action précède le titre et la branche. La ligne `dt-row-meta` associe l’heure `dt-event-time`, la famille si plusieurs sont sélectionnées et le motif. La zone demeure dans le couple natif `details` et `summary`. Aucun nouveau composant, style ou gestionnaire de clavier.

Vérifier les deux thèmes, le repli, les titres identiques sur des décisions opposées, les longues branches à 330 px, le clic, Entrée, Espace et la conservation du focus dans les deux hôtes. La lecture par synthèse vocale reste à confirmer.

### Couverture par source dans la vue d’ensemble

La version 1.0.26 réutilise la zone dépliable de la veille et la liste de définitions `KeyValues` déjà employée dans les réglages. Chaque libellé est associé à son résultat dans `dt` et `dd`. Le panneau classe les sources inaccessibles en tête. Aucun nouveau composant, style ou raccourci. Contrôler le clic, Espace, Entrée, le focus et le retour à la ligne dans les deux thèmes, sur le banc puis dans les hôtes. La lecture par synthèse vocale reste à vérifier.

### Diagnostics dans Réglages → Sources

La version 1.0.25 conserve la liste de définitions de DSH et le composant `KeyValues` existant. Chaque instance GitLab dispose de sa propre ligne dans la valeur du champ. Cette séparation évite de confondre deux conseils sur écran étroit. Aucun style, pictogramme ou contrôle interactif supplémentaire. Vérifier l’habillage des noms d’hôtes et des conseils en clair, en sombre et avec un fort grossissement.

### Nom de l’onglet dans Réglages → Sources

Dans la navigation décrite à l’origine, le nom de l’onglet `conversation.view` de la seconde ligne d’en-tête était personnalisable. Le champ réutilisait `Field` (`dt-field` et `dt-field-head`), `Input` (`dt-input`), `Btn` (`dt-btn`, variantes `dt-btn-primary` ou `dt-btn-ghost`, avec `dt-btn-sm`) et `Hint` (`p.dt-hint`). Il n’a demandé aucun nouveau style.

L’audit de contraste regroupait les résultats par sélecteur et couleur. Une légende ajoutée avec `small` aurait créé un groupe supplémentaire pour `.dt-field small`. Le contraste mesuré de `label-caption` sur fond blanc était de 3,45 pour 1. Avec `p.dt-hint`, le nombre de groupes sous le seuil restait identique à la référence historique, soit 16 pour le thème clair et 13 pour le sombre. Pour une aide de champ, réutilisez `Hint`. Ces chiffres mesurent les écarts constatés lors de cet audit.

### Adaptations consignées (2026-12-12, revues de la PR #182 — boîte noire et interface officielle)

Conformément à AGENTS.md §0 : source, justification, empreinte et vérifications restantes pour chaque adaptation à une seule couche.

| Adaptation | Primitive réemployée | Justification | Vérifications restantes |
|---|---|---|---|
| Non-délégation au `SegmentedControl` hôte + composant radio local (issue #157) | Patron radiogroup/radio/roving déjà utilisé par l'hôte lui-même (`dsh-client-ui-settings-account` DesktopOnboarding, `dsh-client-ui-user-questions` QuestionComposer) ; l'hôte n'expose aucune primitive radio (`Checkbox` présent, `Radio`/`RadioGroup` absent) | Inspection de l'asar hôte (dsh-desktop 0.2.2-rc.5) : l'export `SegmentedControl` rend `role=tablist`/`role=tab` avec un `aria-controls` vers un panneau jamais rendu — un choix unique de formulaire doit employer un groupe radio nommé ; la délégation masquait en outre le contrôle dans le volet de session (liste masquée `dt-segmented`) | Clavier, focus et restitution réels dans la WebView DSH ; contraste et état sélectionné mesurés dans l'hôte |
| Classe racine dédiée `dt-choice-segment` (revue boîte noire, C1) | Mise en page reprise de `.dt-segmented` (règle de base + query de conteneur étroite), hors de la liste masquée `.dt-page[data-scope='session']` | Sans délégation, le contrôle local portait `dt-segmented` et devenait invisible dans le volet de session sur un chemin reachable (onboarding → onglet trigger) ; la règle masquée n'est pas touchée | Les aperçus sérialisent désormais `data-scope` (reprise du lot #129) ; reconfirmer la visibilité dans l'hôte |
| `dt-field-help` (issue #156) | Typographie `dt-field small` + jeton `--dsw-alias-label-secondary` ; association `aria-describedby` | Les consignes (virgules, sens d'un champ vide) vivaient dans les placeholders : disparues dès la saisie et mesurées à 1,26:1 en clair ; contraste relevé par la revue sur les captures du 11 décembre (6,11:1 / 8,98:1) | Mesure du contraste calculé dans DSH (deux thèmes) |
| `dt-switch-help` (issue #158) | `dt-hint` + règle de conteneur étroite (`flex-wrap` + `flex-basis:100%`) | À 320 px, libellé + commutateur + aide débordaient d'environ 20 px ; l'aide prend sa propre ligne sous le libellé et le commutateur, disposition large conservée | Mesure du débord dans DSH à 320 px ; focus du commutateur dans l'hôte |

Empreinte : relevés effectués le 12 décembre 2026 sur l'installation DSH de cette machine (dsh-desktop 0.2.2-rc.5, `app.asar`, bundle web-frontend `index-Ciz7DZxv.js`) ; l'empreinte 0.2.2-rc.5 citée par la revue coïncide avec celle relevée ici. Les références officielles `$DSH_HOME/dsh-ui-official/` et `DSH-UI-official.md` sont absentes de cette machine : la conformité au sens strict reste à confirmer dans l'hôte.

## 3. Animations

| Nom | Durée | Usage |
|---|---|---|
| `dt-spin` | 1 s, linéaire sur `.dt-btn-busy .dt-btn-icon svg` | Indicateur d’activité du bouton |
| `dt-toast-in` et `dt-toast-fade` | La variable `--dt-toast-hold` règle le temps d’affichage, historiquement 3 600 ms. | Apparition et disparition d’une notification |
| `dt-tooltip-in` | Définie par la feuille de style | Apparition de l’infobulle au survol |

La fiche initiale décrivait deux animations propres à l’anneau orbital, `sa-orbit-spin` (3 s) et `sa-orbit-breathe` (1,6 s). Elles étaient extérieures à `PORTED_CSS`. Ces deux noms n’apparaissent plus dans le `client.js` examiné pour cette traduction.

## 4. Vérifications pour une nouvelle page

1. Utiliser `dt-page` et `dt-page-head` pour la structure, puis `dt-page-title` pour le titre.
2. Organiser le contenu en sections `dt-section` avec des titres `dt-section-title`.
3. Construire les listes avec `dt-rows` et `dt-row`. Chaque ligne comprend un titre, des métadonnées et des actions. Les hauteurs mesurées historiquement allaient de 102 à 122 px.
4. Employer `var(--dsw-alias-*)` pour les couleurs afin que les deux thèmes les résolvent. Une valeur littérale telle que `#rrggbb` disparaît de cette gestion.
5. Pour signifier un état, utiliser `dt-tag[data-tone]` ou `dt-dot`.
6. Expliquer en une phrase dans `dt-empty` ce qu’une liste vide signifie pour l’utilisateur.
7. Lancer `pnpm run preview`, puis examiner le résultat dans un navigateur. Vérifier `scrollWidth === clientWidth` et les limites des éléments. Les masques en `position:fixed` ont leur propre géométrie.

## 5. Contrôles effectués sur la version de référence

- Dans Chromium, les mainteneurs ont relevé les styles calculés. La modale était centrée, large de 380 px, avec `position:fixed` et `inset:0` pour son conteneur. La notification mesurait 299 × 46 px, avec un fond sombre, du texte blanc et les valeurs `position:fixed`, `top:40px` et `z-index:1100`. Les états de succès et d’avertissement étaient respectivement vert et ambre.
- Six familles de scénarios ont été parcourues : vue d’ensemble, décisions, déclencheurs, réglages, notifications de deux types et glossaire. Le relevé n’avait constaté aucun débordement horizontal ni élément hors limites dans ces scénarios.
- La table de revue d’interface de la passation et `scripts/render-preview.mjs` situent les essais d’origine. Pour qualifier une autre version, reprendre la recette des deux thèmes dans l’hôte correspondant. [Passation d’origine (chinois)](https://github.com/franckbouda/dsh-session-superagent/blob/main/HANDOFF.md) · [Vérifications dans DSH](verification-dsh.fr.md)

### Dernier résultat du suivi

Depuis la 1.0.47, la cible de retour du focus est contrôlée après la réapparition des sections masquées par un filtre. Si son bord supérieur ou inférieur sort de la fenêtre, le panneau utilise le défilement natif au plus proche. La cible doit encore être montée et sélectionnée. Contrôler dans les deux hôtes à 620 × 560 px que le titre reste visible, y compris si plusieurs sections réapparaissent. Vérifier aussi qu’une tabulation vers une autre cible conserve sa position.

Depuis la 1.0.46, le libellé des boutons de suspension et de reprise indique le nombre de cibles quand un filtre est actif. Le texte visible et le nom accessible concordent. Dans Décisions, « Retirer le filtre » au clavier remet le focus sur le bouton `Pill` portant `aria-pressed="true"` dans la même rangée avant sa désactivation. Quand le résultat ou le motif disparaît après actualisation, le titre du journal de la même vue prend le relais. Dans la liste des suivis, la cible de retour est le titre de la liste. Les deux titres utilisent la référence existante du composant `Section`. La souris ne déplace pas un focus resté ailleurs. Vérifier le retour par Tabulation et Entrée, avec et sans résultat après actualisation.

Dans **Décisions**, la commande de filtrage conserve le composant `Pill` et le même code de sélection quand son libellé change. Une limite commune à plusieurs forges conserve un seul compteur et un libellé neutre. Lorsqu’une seule forge est concernée, le filtre et le rappel de sélection la nomment. La mention « Aucun changement » décrit un relevé de la forge et laisse le suivi actif. Le filtre porte sur les suivis. Les deux journaux montrent leur historique, y compris les événements antérieurs d’un autre type. Si le résultat disparaît après actualisation, la commande d’effacement reste disponible.

Référence contrôlée dans DSH 0.3.0-rc.4, `dsh-client-ui-primitives/src/client/Pill.tsx` (SHA-256 `851727b4f745755f8553a92bc5881e54d0479ea680d1686533ba210cb943ca2f`). Aucun composant ni style ajouté. Vérifier le nom du bouton, le nombre de résultats et l’effacement au clavier, dans les deux thèmes et en largeur réduite.

## Composants fournis par DSH et écarts de référence

### Journal des décisions en 1.0.80

Le journal conserve les lignes `dt-ticket`, l’indicateur `dt-stage`, les icônes de décision, d’horloge et d’alerte et la chronologie `dt-timeline`. Le résultat tient dans l’indicateur, le motif suit le numéro une seule fois. La date technique reste dans l’attribut `datetime`. Le texte et l’infobulle suivent la variante française choisie. La lecture chronologique et le filtre par numéro restent accessibles sans ouvrir un volet supplémentaire.

En l’absence de la collection de référence du profil, le paquet officiel de composants installé avec DSH 0.3.0-rc.4 a servi de référence. L’empreinte SHA-256 de son manifeste est `086cab3bf326e395d423565174cfadbbe536b1123f9b9252f6d7fd21df242a42`. Les lignes de décision identifient la session et autorisent le retour à la ligne du nom et du motif. Le résumé signale le dernier report sans déduire du journal le nombre de demandes encore en file. Aucun nouveau composant. Vérifier les lignes longues, l’affichage étroit, le contraste des deux thèmes et la lecture vocale des heures.

### Composants communs

Dans la révision hôte étudiée (DSH 0.2.1-rc.5), les primitives sont exportées au fournisseur de modules Web en tant que `@deepseek-ai/dsh-client-ui-primitives`. Les adaptateurs se trouvent dans [ui-host-primitives.js](../ui-host-primitives.js) et [ui-orbit-popover.js](../ui-orbit-popover.js). Relevez la version de DSH et l’empreinte du manifeste local lorsque vous vérifiez une adaptation.

| Surface | Réemploi et contrôle |
|---|---|
| Boutons, saisie et états | `Button`, `Input`, `Switch`, `Tag`, `Pill` et `StateDot`. Vérifier le nom accessible, le focus et les attributs utiles au rendu dans chaque thème. |
| Onglets et sections | `SegmentedTabs` pour les onglets, `DisclosureRow` pour les sections dépliables. Vérifier les touches fléchées et l’association entre commande et contenu. |
| Confirmation et modale | `Modal` et `RiskConfirmation`. Vérifier la superposition, le montage dans le portail, la fermeture avec Échap et le retour du focus. |
| Information et retour immédiat | `Tooltip` pour une explication, `Toast` pour un résultat. Une liste interactive utilise un popover avec gestion du clic extérieur et du focus. |
| Vue d’ensemble, trace et réglages | Réemployer les structures `dt-*` de SuperAgent pour les lignes, les sections, la chronologie et les états de chargement. Vérifier les actions et les états vide, chargé et en erreur. |
| Surfaces propres au plugin | L’anneau de la barre d’état et le formulaire de veille s’appuient sur les primitives de l’hôte. Vérifier leur géométrie, l’entrée clavier, la validation et la préservation des brouillons. |

### Compatibilité avec DSH Desktop 0.3.0-rc.3

La référence de la première recette sous rc.2 était `@deepseek-ai/dsh-client-ui-primitives`, dont le manifeste `package.json` a pour empreinte SHA-256 `a4674c925ad7d6a7791332f51b586a1db931c7743282d5e9d413877559322e85`.

La seconde recette utilise Desktop et Web 0.3.0-rc.3. L’empreinte SHA-256 du manifeste des primitives installées est `f4c6fb1572f50fe882165b45de516ca7c4f7f98474f05dfd3f38b38c3457e223`.

- **Incidents de lecture.** Le filtre utilise le composant `Pill` de DSH avec son état `aria-pressed`. La classe locale `sa-incident-filter` ajoute un contour pour distinguer la commande de la légende en thème clair et autorise le retour à la ligne sur écran étroit. Le contour de focus de DSH reste visible après un clic suivi de la touche Entrée, même lorsque le document indique encore une interaction au pointeur. La synthèse du dépôt associe le point d’avertissement de `StateDot` à un libellé explicite. Le texte rouge des erreurs reprend la couleur d’erreur de DSH mélangée à 20 % de la couleur du texte principal. Contrôler le contraste, le clic, le clavier et le focus dans les deux thèmes à chaque mise à jour des primitives.
- **Couverture du dépôt.** La zone de clic du titre `.dt-open::after` s’étend à toute la ligne. Le volet natif `details` et les boutons de correction passent au premier plan pour rester cliquables sans déclencher l’édition. Le résumé répond à Entrée et à Espace. Les détails utilisent la taille secondaire de DSH, comme `DisclosureRow`, avec une valeur de repli de 13 px. La colonne d’état suffit à indiquer le statut. Les étiquettes de métadonnées conservent la géométrie du composant `Tag` et un texte plus contrasté.
- **Dépôts homonymes.** Le filtre « Par dépôt » précise le nom d’hôte pour séparer les forges. La recherche d’un nom seul continue de retrouver les dépôts homonymes.
- **Cible des actions.** Le tableau et Orbit affichent le dépôt, son hôte et son type de suivi. Les boutons conservent leurs noms courts, avec la cible complète et la session dans `aria-description` et dans le titre. Dans le menu, les actions de `DisclosureRow` occupent une ligne à part pour laisser le nom du dépôt visible. La vérification manuelle et la relance sont indisponibles pendant une suspension. Vérifier la restitution des descriptions avec VoiceOver.
- **Navigation dans la session.** Les boutons `Pill` du sélecteur compact donnent leur nom au panneau actif. En l’absence de ce sélecteur, le panneau porte son propre libellé. Le banc de session contrôle la correspondance avec le bouton actif dans les six vues, au clavier.
- **Menu Orbit.** Cette version de DSH fournit `MenuSurface`, `useAnchoredMaxHeight` et `useDismissOnOutsidePointer`. Elle ne fournit plus `useAnchoredPosition`. L’adaptateur `anchorOrbit` de [client.js](../client.js) conserve la fonction de positionnement native quand elle existe. À défaut, il mesure le bouton et le menu au montage, au défilement et au redimensionnement. Le menu reste dans le portail de DSH. Le test `test/orbit-popover-integration.test.mjs` couvre le placement, le retour du focus et la suppression des écouteurs.
- **Formulaire de veille.** La création propose trois types de suivi. Le groupe de boutons radio `dt-choice-segment` conserve le choix unique et les flèches du clavier. Ses libellés passent à la ligne dans les volets étroits. Le formulaire de dépôt réutilise les champs, les interrupteurs et les sections dépliables du panneau pour choisir la cible, les événements, les filtres et la remise des notifications. Les tests de `test/repository-watcher-form.test.mjs` contrôlent le contenu des requêtes, dont la simulation sans enregistrement.
- **Objectif de session.** Dans la vue d’ensemble du volet de session, `SessionGoalEntry` réemploie le composant `DisclosureRow` du formulaire pour associer la commande à son contenu avec `aria-controls`. Le formulaire conserve le brouillon lors d’un repli. Seule la session ouverte fournit la cible de l’enregistrement. Si DSH réaffecte le volet à une autre session, React remonte la vue pour éviter de transférer le brouillon. Le panneau global explique où modifier l’objectif et garde le champ en lecture seule.

Le banc Chromium utilise les composants installés et des services simulés. Pour la validation dans DSH Desktop et Web, vérifier séparément les deux thèmes, le volet étroit, le clavier et le retour du focus après fermeture et après annulation. Valider aussi que la simulation ne crée aucune veille et ne réveille aucune session.

### Adaptations consignées (2026-12-11, revues à l'aveugle des PR #188)

Deux adaptations à une seule couche réutilisent des primitives officielles sans créer de composant dérivé ; elles sont consignées ici conformément à AGENTS.md §0 (source, justification, empreinte ou version, vérifications restantes).

| Adaptation | Primitive réemployée | Justification | Vérifications restantes |
|---|---|---|---|
| `sa-fit-segmented` (issue #145) | `SegmentedControl` officiel, enveloppé d'une règle CSS (`@container (max-width: 430px)`, flex-wrap) | Les deux libellés français du « Type de suivi » doivent tenir à 390 px sans défilement horizontal ; l'apparence large et la sélection sont inchangées | Mesurer la géométrie native dans un volet DSH étroit (390 px) ; valider les flèches Haut/Bas et le focus réel dans l'hôte |
| `sa-modular-search` (issue #146) | `Input` officiel (classe marqueur sans règle, marge en ligne) | La recherche du panneau doit s'appliquer aux tickets de l'onglet Salles y compris dans le volet de session, donc porter une classe hors de la liste masquée du périmètre session | Saisie clavier réelle et restitution du focus dans la WebView DSH ; confirmer la cohabitation recherche + filtres statut (la règle de périmètre masque les filtres en volet) |

### Adaptations consignées (2026-12-11, revues à l'aveugle des PR #184)

Deux adaptations réutilisent ou étendent minimalement des structures officielles, sans composant dérivé ; consignées ici conformément à AGENTS.md §0 (source, justification, empreinte ou version, vérifications restantes).

| Adaptation | Primitive réemployée | Justification | Vérifications restantes |
|---|---|---|---|
| `dt-tabs-arena` (issue #155) | Wrapper d'une seule couche autour de la primitive native `SegmentedTabs` (structure et props inchangées) | Les cinq onglets du panneau global doivent se répartir sur plusieurs lignes en conteneur ≤480 px sans chevauchement ; règle `@container (max-width: 480px)` placée après la règle 640 px à spécificité égale ; le volet de session n'est pas modifié | Mesurer les rectangles d'onglets à 320-480 px dans un moteur (banc Chromium du dépôt indisponible ici) ; valider le focus au clavier sur onglets repliés dans l'hôte |
| `.dt-modal-description { white-space: pre-line; }` (issue #151) | Classe officielle `.dt-modal-description` du dialogue de confirmation, style étendu d'une seule propriété | La confirmation nominative de suppression (dépôt + type + session) doit rendre les retours à la ligne du message ; le dialogue hôte natif est conservé avec le même message | Confirmer le rendu pre-line dans la WebView DSH (dialogue hôte et repli local) ; valider la restitution du focus au bouton « Supprimer » d'origine |

Empreinte : adaptations relevées sur l'hôte DSH Desktop 0.2.2-rc.5 (recette de l'issue #151) ; l'empreinte du manifeste local des primitives n'a pas été relevée sur cette machine — à relever lors de la première vérification hôte. Les références officielles `$DSH_HOME/dsh-ui-official/` sont absentes de cette machine : la conformité au sens strict reste à confirmer dans l'hôte.

Le prototype SuperAgent de référence était à la révision `8c32a9d`. Les relevés d’origine donnent les symboles exportés, l’arbre DOM et les écarts observés. [Arbre de l’hôte](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/ui-decomp/01-dsh-ui-tree.md) · [Inventaire des composants](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/ui-decomp/02-superagent-assets.md) · [Carte historique des écarts](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/ui-decomp/03-gap-map.md)

### Diagnostic de lecture et avertissements de la version 1.0.9

Le formulaire reprend le bouton de DSH, les classes de carte et de liste de valeurs `dt-card` et `dt-kv`, puis la barre `dt-savebar`. La carte réunit le projet, la session, le compte et les limites constatées. Son adaptation autorise le retour à la ligne des noms longs. Le résultat reçoit le focus tant que la personne n’a pas quitté le formulaire. Une erreur de lecture dans le menu précède les actions. Une indisponibilité du volet droit est indiquée séparément.

Les étiquettes conservent le fond de leur état. Leur texte utilise la couleur principale de DSH, celle des horodatages la couleur secondaire. Les teintes d’état seules rendaient de petits textes difficiles à lire sur fond clair. La référence de comparaison est le paquet de composants installé `@deepseek-ai/dsh-client-ui-primitives` 0.3.0-rc.4. Les ressources de référence du profil étaient absentes. Le banc Chromium contrôle le diagnostic et sa barre de confirmation entre 157 et 700 pixels CSS. Ces mesures ne couvrent pas la lecture d’écran ou la saisie tactile.

### Notifications de la version 1.0.11

La vue d’ensemble réutilise la section de SuperAgent, le compteur, les cartes, les liens et le bouton de DSH. La liste par dépôt reprend le volet dépliable natif du navigateur utilisé pour la couverture. L’adaptation se limite au retour à la ligne, à la séparation des alertes et au contraste des heures avec `--dsw-alias-label-primary`. La date de l’historique utilise le libellé secondaire, également appliqué au titre de la liste des éléments filtrés par surcharge locale du jeton tertiaire de DSH. La couleur d’origine de ces deux textes donnait un contraste de 3,71 pour 1 en thème clair. Le message d’ajout utilise la notification de DSH. Il rappelle le dépôt, la session et la réaction choisie. En cas de refus, la barre du formulaire conserve la cible. Les primitives et le thème de référence sont ceux de DSH 0.3.0-rc.4 installés sur le Mac. Contrôler le retour du focus après lecture, les deux thèmes, le zoom et la largeur du volet de session.

### Partage entre profils de la version 1.0.12

Le volet de session utilise une carte dépliable comme celle des notifications. Le sélecteur et son aide permanente rappellent le dépôt et le type de suivi même lorsque la largeur tronque le choix. Le champ, les boutons et la fenêtre de confirmation reprennent les composants de DSH 0.3.0-rc.4. Les phrases restent distinctes quand la fenêtre native réduit les sauts de ligne à des espaces. La liste en lecture seule forme une section indépendante, sans commande de modification.

Le banc de session contrôle la largeur de 314 px dans les deux thèmes, la vérification au clavier, la fermeture avec Échap, la restitution du focus, l’autorisation puis le retrait de l’accès. Dans les deux profils de DSH, vérifier également la session et le dépôt, la disparition après retrait et l’absence de second sondage.

### Journal des décisions en 1.0.61

La liste conserve les lignes `dt-ticket`, le champ de recherche et les commandes de DSH. L’heure locale inclut les secondes pour rendre compréhensible le changement de jour autour de minuit. L’aide ordinaire utilise `--dsw-alias-label-primary` car le point d’interrogation en couleur de légende se distinguait mal sur fond clair. La couleur d’avertissement reste réservée aux mises en garde. La commande « Suivre le parcours » garde son soulignement au repos pour être identifiable indépendamment de la couleur. Vérifier la lisibilité et le focus dans les deux thèmes.

### Recherche et onglets dans la version 1.0.62

Après un ajout, WebKit peut exécuter le rappel de focus avant que React réactive le formulaire. Dans ce cas, le panneau observe uniquement les changements de l’attribut `disabled` du formulaire concerné, pendant une seconde au maximum. Il vérifie de nouveau le focus avant de le restituer. Un déplacement volontaire vers une autre commande reste prioritaire.

Les adaptations utilisent les primitives de DSH 0.3.0-rc.4. Sur Desktop, lorsque la barre de fenêtre occupait déjà tout l’espace réservé, le cadre défilant coupait les 4 premiers pixels du contour de recherche. Le panneau global conserve au moins 6 px au-dessus de la barre d’outils. Le champ reste le composant `Input` de DSH.

- `SegmentedTabs.module.css` (SHA-256 `d9b29748c560ebc2222447a4324a9867c333467c5a8847478c401205730cb4c2`). Le soulignement suit `aria-selected` pour identifier la rubrique sans dépendre de la couleur du fond. Les dimensions et le comportement des flèches restent ceux de DSH.
- `Tooltip.tsx` (SHA-256 `307694298b234aaf661d2a81372cdb6a48c6444c69d6ed8b098dc3028ebe0556`). Le journal demande le côté inférieur par la propriété `side`. Les autres aides conservent le côté supérieur. DSH peut choisir un autre côté si la place manque. Contrôler à nouveau le placement, la fermeture avec Échap et le retour du focus dans les deux thèmes à chaque changement d’hôte.

### Captures de référence

| Vue | Thème clair | Thème sombre |
| --- | --- | --- |
| Surveillance du dépôt et simulation d’un incident de pipeline | [Formulaire](assets/panel-chromium-repository-light.png) | [Formulaire](assets/panel-chromium-repository.png) |
| Menu Orbit avec deux forges et un suivi suspendu | [Suivis](assets/panel-chromium-orbit-open-light.png) | [Suivis](assets/panel-chromium-orbit-open.png) |

Ces captures viennent du banc Chromium. La recette dans la WebView DSH vérifie le comportement dans l’hôte. [Fenêtre de confirmation](../docs/assets/ui-primitives-chromium-modal.png) · [Infobulle](../docs/assets/ui-primitives-chromium-tooltip.png) · [Anneau en largeur réduite](../docs/assets/ui-toast-responsive-narrow-orbit.png) · [Notification en thème clair](../docs/assets/ui-toast-responsive-light-toast.png) · [Notification en thème sombre](../docs/assets/ui-toast-responsive-dark-toast.png)

### Comparer deux réponses dans la version 1.0.64

Dans le volet de session, SuperAgent réutilise le bandeau d’alerte, la zone de texte et la barre d’enregistrement existants. La citation sur une seule ligne ne permettait pas de comparer deux réponses longues. La classe locale `sa-draft-comparison` préserve les paragraphes, coupe les mots trop longs et limite la hauteur à douze fois la taille de police. La zone est accessible au clavier. La saisie reste sélectionnable en lecture seule pendant le choix.

Les boutons et la confirmation passent par les adaptateurs existants de DSH 0.3.0-rc.4. Références contrôlées dans le paquet installé, sous `dsh-client-ui-primitives/src/client/`.

- `Button.tsx` · SHA-256 `b7fa58fb0b88be96d93144be9f2a25b3487d9ef49afe991d1f6073c8a814f46f`
- `Modal.tsx` · SHA-256 `93f81657161f56f789771552462dee152004ec70444566101f3988327891220b`

Vérifier l’annulation sans écriture, le retour du focus, une seconde modification pendant la confirmation, les deux thèmes, le volet étroit et la lecture d’écran. Le [parcours de conflit](verification-dsh.fr.md#deux-personnes-modifient-un-brouillon) détaille les essais.

### Explication des filtres incompatibles, DSH 0.3.0-rc.4

La 1.0.78 conserve le détail repliable, le bloc d’aide `dt-hint` et les paires clé-valeur du panneau de suivi. Elle modifie uniquement le texte de la ligne, le contenu de l’aide et le titre des sources. Les incidents de connexion, de droits et de quota restent prioritaires. Le manifeste local des primitives de DSH porte l’empreinte SHA-256 `086cab3bf326e395d423565174cfadbbe536b1123f9b9252f6d7fd21df242a42`. Contrôler dans chaque hôte la distinction entre la lecture réussie et le filtre incompatible, le passage par **Modifier**, le retour au suivi et la lecture à largeur réduite dans les deux thèmes.

### Périodes à vérifier après une interruption

Le volet de couverture conserve les éléments natifs `details`, `summary` et la liste de définitions de SuperAgent. La référence installée de DSH 0.3.0-rc.4 ne fournit pas de composant pour une paire d’horodatages. Chaque borne utilise un élément HTML `time` en bloc en ligne, limité à la largeur disponible. Cela garde ensemble la date et l’heure lorsque la colonne le permet, y compris au format français du Canada. Vérifier les deux thèmes à 320 et 1 340 pixels, le passage de minuit, le clavier et la restitution du focus. La lecture d’écran reste à éprouver sur le Mac.

### Reconnaissance du dépôt et de la session en 1.0.83

Le panneau conserve la notification et les boutons de DSH 0.3.0-rc.4. La notification reprend la même destination que la description accessible de la commande. Les comptes des commentaires sont affichés comme texte dans la ligne existante. Le résumé dépliable natif réserve six pixels de chaque côté pour séparer le triangle du contour de focus. La présentation de l’hôte ne change pas. Vérifier les thèmes clair et sombre en largeur étroite, le clavier et deux projets homonymes dans des sessions différentes. Les essais humains restent nécessaires pour apprécier la durée de lecture des confirmations.

### Confirmation de la session et lecture des onglets en 1.0.84

Les descriptions des commandes et les confirmations donnent l’identifiant complet de la session. Le dialogue de suppression sépare le nom de la forge et du dépôt de la ligne qui identifie la session. Dans les listes, deux sessions ne peuvent pas partager la même abréviation, même si elles ont le même titre. Les descriptions longues passent à la ligne dans les fenêtres de confirmation.

Un espace invisible pour les lecteurs d’écran suit la hauteur du message sous les onglets avec `ResizeObserver`. Seul le message natif annonce le résultat. Le démontage du message libère la place et déconnecte l’observateur. L’adaptation de `Toast` conserve le portail, l’annonce, la durée de lecture et les animations de DSH 0.3.0-rc.4. L’icône `IconInfoOutlineRegular` identifie les confirmations de SuperAgent dans le portail. Elle reprend la couleur du texte de la notification, `--dsw-alias-toast-label`. Le message suit le défilement de la barre d’onglets et se place en dessous ou, si l’espace manque, au-dessus. Le bas de la fenêtre sert de repli. Une fenêtre modale masque la confirmation précédente. Les avertissements d’erreur conservent leur emplacement et leur icône d’origine.

Les sources consultées sont `Toast.tsx`, `Toast.module.css`, `Modal.tsx`, `Modal.module.css` et les icônes du paquet officiel dont l’empreinte figure plus haut. Vérifier la lisibilité et le focus dans les deux thèmes, avant et après défilement, avec deux identifiants longs qui diffèrent au milieu. Contrôler le retour à la ligne au zoom et la lecture vocale dans l’hôte.
