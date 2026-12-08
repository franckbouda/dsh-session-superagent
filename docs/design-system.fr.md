# Guide du système de conception repris du plugin officiel dsh-superagent

Le panneau SuperAgent réutilise la feuille de style officielle intégrée à `client.js` dans `PORTED_CSS`. L’inventaire d’origine décrivait environ 40 ko et 208 classes. Sur la révision examinée du fork, l’extraction hors commentaires donne 244 noms de classe `dt-*` distincts et 35 variables d’hôte référencées par `var(--dsw-…)`. Pour modifier un écran, partez des composants et des styles déjà présents.

## 0. Consulter les références officielles avant un changement d’interface

- Pour la structure et les ressources visuelles, ouvrir `$DSH_HOME/DSH-UI-official.md`, puis `$DSH_HOME/dsh-ui-official/`. La variable `DSH_HOME` désigne ici le répertoire de ressources de l’installation DSH de référence.
- Pour les composants SuperAgent et leurs styles, consulter les inventaires du panneau et des ressources. [Arbre du panneau officiel (chinois)](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/official-decomp/04-panel-tree.md) · [Ressources SuperAgent (chinois)](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/ui-decomp/02-superagent-assets.md)
- Pour les différences déjà identifiées page par page, consulter la carte des écarts. [Carte des écarts (chinois)](https://github.com/franckbouda/dsh-session-superagent/blob/main/docs/ui-decomp/03-gap-map.md)

Examinez d’abord l’arbre et les ressources officielles, puis modifiez `client.js`, complétez les tests et consignez l’adaptation. Réutilisez directement le SVG, le modèle ou la structure fournis. Si le référentiel n’a pas d’équivalent, documentez la source du composant dérivé. L’inventaire officiel permet de retrouver la hiérarchie sans la déduire d’une capture ni réextraire l’archive asar.

Les nombres de référence proviennent de la feuille elle-même. Pour refaire le comptage avec Node, extrayez la chaîne `PORTED_CSS` de `client.js`, décodez ses échappements, puis relevez les noms distincts correspondant à `.dt-*`, `var(--dsw-*)` et `@keyframes`.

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

La feuille importée contient aussi les familles `dt-ticket*`, `dt-admission*`, `dt-changed-*`, `dt-prompt*` et `dt-rule*` du système officiel de tickets, de distribution et d’évaluation. La fiche initiale les recensait comme disponibles pour de futurs écrans. Leur présence dans la feuille ne suffit pas à déterminer si une vue de la version examinée les utilise.

### Nom de l’onglet dans Réglages → Sources

Dans la navigation décrite à l’origine, le nom de l’onglet `conversation.view` de la seconde ligne d’en-tête était personnalisable. Le champ réutilisait `Field` (`dt-field` et `dt-field-head`), `Input` (`dt-input`), `Btn` (`dt-btn`, variantes `dt-btn-primary` ou `dt-btn-ghost`, avec `dt-btn-sm`) et `Hint` (`p.dt-hint`). Il n’a demandé aucun nouveau style.

L’audit de contraste regroupait les résultats par sélecteur et couleur. Une légende ajoutée avec `small` aurait créé un groupe supplémentaire pour `.dt-field small`. Le contraste mesuré de `label-caption` sur fond blanc était de 3,45 pour 1. Avec `p.dt-hint`, le nombre de groupes sous le seuil restait identique à la référence historique, soit 16 pour le thème clair et 13 pour le sombre. Pour une aide de champ, réutilisez `Hint`. Ces chiffres mesurent les écarts constatés lors de cet audit.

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
