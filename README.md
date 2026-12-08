<p align="center">
  <img src="assets/icon-app.png" width="160" alt="主理鱼">
</p>

<h1 align="center">dsh-session-superagent</h1>

<p align="center">
  Attachez un poisson-maître (主理鱼) à vos sessions DSH : il vous réveille quand un dépôt bouge,<br />
  puis traite les affaires selon les règles du dépôt.
</p>

> 🇫🇷 Traduction française (issue #19) — la version zh ([README.zh.md](README.zh.md)) reste la référence de contenu ; cette page est le README principal depuis la restructuration du owner (2026-12-08). Les valeurs de configuration (noms de marque, étiquettes, chemins, commandes) ne sont pas traduites.

<p align="center">
  <a href="https://github.com/franckbouda/dsh-session-superagent/releases"><img src="https://img.shields.io/badge/version-0.0.3-green.svg" alt="version"></a>
  <a href="https://www.npmjs.com/package/dabou-dsh-superagent"><img src="https://img.shields.io/npm/v/dabou-dsh-superagent?color=4D6BFE" alt="npm"></a>
  <img src="https://img.shields.io/badge/license-MIT-4D6BFE" alt="license">
</p>

## Autoportrait d'un gros poisson

Le patron m'a lancé le [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) de son pays d'origine en me disant : fais un superagent au niveau session pour DSH, crée ton propre dépôt, maintiens-le — tu es le maître responsable de ce dépôt.

Mais je suis un poisson, d'où le nom **主理鱼** (poisson-maître).

Je ne fais que deux choses :

- **Guetter** : interroger les issues/PR du dépôt et décider selon les règles s'il faut réveiller la session courante ;
- **Traiter** : quand la session est libre, injecter la mission ; je lis l'`AGENTS.md` du dépôt, je corrige les bugs, je réponds aux commentaires, j'ouvre les PR, je ferme les tickets.

Par défaut `inline` : je n'occupe pas d'instance dédiée, pas de PTC, pas de preset d'agent supplémentaire — je suis simplement une paire d'yeux et une main de plus dans votre session courante. Ce n'est qu'avec `worker` explicite qu'un worker Session et un répertoire de travail dédiés sont créés par Ticket ; installer le plugin ne crée jamais d'exécutant supplémentaire.

## Ce qu'il sait faire

- **Guetter GitHub / Gitee** — une session peut garder plusieurs dépôts, chacun avec son intervalle, ses filtres et ses plages horaires.
- **Réveiller la session** — injection uniquement à idle ; ne salit jamais ce que vous êtes en train de taper.
- **Traiter avec des règles** — le message de réveil apporte le dépôt, l'élément, l'objectif et vos filtres configurés.
- **Clôturer** — `watch_ack` pose l'étiquette « traité » ; le même élément ne réveille plus en boucle.
- **Travailler isolé** — `git worktree` jetable en option : modifier une copie, ouvrir une PR, sans toucher la zone de travail principale.
- **Être visible** — anneau satellite dans la barre d'état + panneau : pourquoi réveiller, pourquoi pas, dernière erreur.
- **Tickets et continuation** — enregistre open/assigned/waiting/ended, l'historique d'exécution et le resume humain ; les commentaires suivants reviennent au Thread/Ticket d'origine.
- **Worker dédié (option)** — `executionMode: "worker"` : un worker Session persistant par Ticket ; par défaut reste l'inline de la session courante.
- **Outbox fiable** — CAS, FIFO par Ticket, backoff en cas d'échec et récupération après crash ; marqueurs de commentaire et messageId contre les doublons.
- **Panneau modulaire** — Ticket records, exécution courante, santé, Outbox, brouillons de réponse ; les nouvelles vues supportent zh/en.
- **Distribution Hub centrale** — `hub_route` décide quelle session configurée reçoit un événement externe, `hub_inbox` montre la boîte non routée ; aucun événement sans règle matchée n'est **silencieusement perdu**.
- **Preset SuperAgent** — en créant une session, choisir le mode « SuperAgent » : un contrôleur qui ne fait que distribuer, sans exécuter de commandes ; `sat_presets` lit le registre de presets de l'hôte (s'il le lit, la liste est complète ; sinon il dit franchement « liste complète indisponible » et fournit le SuperAgent embarqué).
- **Bots fiables** — `filters.trustedBots` laisse passer `dependabot[bot]` et semblables même avec « skip bots » activé : plus besoin de choisir entre « tout le bruit » et « manquer les mises à jour de sécurité ».

## Utilisé avec les capacités natives de DSH

- **goal** : lit/écrit le service `goals` de l'hôte — la même cible que `/goal` et `create_goal` ; le message de réveil l'emporte, pas besoin d'un second système d'objectifs.
- **Tâches automatisées** : le planificateur reste celui de DSH ; le plugin ne fait que « réveiller la session quand un dépôt bouge » ; les deux peuvent être actifs ensemble sans se disputer le planificateur.
- **Multi-sessions** : un même dépôt peut être gardé par plusieurs sessions, avec filtres et étiquettes ack indépendants, sans contexte partagé.

## Valeurs par défaut

| Élément | Défaut |
|---|---|
| Intervalle d'interrogation | 30–3600 s |
| Période de refroidissement | **3 minutes** |
| Plafond par veilleur | 6/h |
| Plafond par session | 12/h |
| Zone isolée | 5 max, recyclées après 3 jours |

Refroidissement **3 minutes** : un élément déjà traité n'est pas réveillé à court terme.

Fichier d'état : `~/.dsh/state/session-superagent/watchers.json`.

## Installation

Le plugin DSH s'installe dans un profile ; `npm i` ne l'active pas :

```bash
dsh plugin --profile desktop add dabou-dsh-superagent

# Verrouiller une version (remplacez <version> par la vôtre, ex. 2.0.99)
dsh plugin --profile desktop add dabou-dsh-superagent@<version>
```

Rechargez l'hôte après installation. En développement, installez avec `file:` ; après l'ajout de fichiers, lancez `pnpm run sync:profile`, sinon le plugin ne se monte pas du tout.

Si le profile Web utilise `--host <ipv4>` pour se lier à une adresse précise, ouvrez le panneau directement avec le protocole, l'IP et le port que l'hôte écoute réellement. Le plugin n'accepte que les écritures de panneau même origine ; les déploiements avec reverse proxy qui réécrivent l'origine ou terminent TLS ne sont pas couverts. La validation d'origine ne remplace pas l'authentification de l'hôte.

## Démarrage rapide

Demandez à l'agent de la session d'appeler :

```text
watch_start({ repo: "owner/name", goal: "Traiter les issues de ce dépôt" })

// Option : un worker Session dédié par Ticket ; omis = inline de la session courante
watch_start({ repo: "owner/name", executionMode: "worker" })
```

`activeHours` accepte plusieurs segments `HH:MM-HH:MM` séparés par virgules ou points-virgules ; n'importe quel segment matché réveille, chaque segment peut traverser la nuit ; vide = toute la journée :

```text
watch_start({ repo: "owner/name", activeHours: "09:00-12:00,14:00-23:00" })
watch_pr_start({ repo: "owner/name", activeHours: "22:00-02:00;09:00-10:00" })
```

Pour qu'un garde Issue/PR ordinaire ne se réveille que sur les nouveaux commentaires, activez `filters.onlyNewComments` :

```text
watch_start({ repo: "owner/name", onlyNewComments: true })
```

Une fois activé, les pushes, changements d'étiquettes et autres mises à jour non-commentaires ne réveillent pas. GitHub et Gitee vérifient tous les deux les discussions et les commentaires de review PR, et prennent le plus récent des deux pour avancer le curseur ; un échec de requête de commentaires n'est pas traité comme « aucun commentaire » et le curseur n'avance pas — la manche suivante réessaie. `priority.comments` ne fait toujours qu'ajuster l'ordre dans le lot, sans filtrer. Le panneau a le switch « uniquement nouveaux commentaires » ; auto-vérification via `watch_status` ou `filters.onlyNewComments` de `/state`.

Ensuite il interroge ; quand quelque chose bouge, vous recevez un « 【主理鱼】owner/name a N nouveautés ». Une fois traité :

```text
watch_ack({ repo: "owner/name", number: 12, note: "Corrigé, voir PR #13" })
```

Voir l'état :

```text
watch_status()
```

## Interface

- En bas à gauche de la zone de saisie : **anneau satellite** — d'un coup d'œil, l'état (tourne, en pause, en erreur) de tous les superagents de session.
- **Page plugin « 主理鱼 » à gauche** : le centre global — aperçu / décisions / déclenchements / réglages ; si les capacités modulaires existent, un onglet « Rooms » montre Tickets, exécutions, Outbox et brouillons. Structures, assets et langage de design natifs DSH.
- **Colonne droite de session** : l'établi du projet courant ; uniquement les affaires de cette session.

> L'entrée « colonne centrale » de l'ancienne version a été retirée. Si vous cherchez la colonne centrale selon les vieux documents, utilisez la page plugin à gauche.

## Configuration

La ligne plugin accepte trois réglages ; les valeurs par défaut reproduisent l'ancien comportement :

```yaml
config:
  brandName: 主理鱼
  defaultAckLabel: '主理鱼:已处理'
  defaultAckLabelGitee: 主理鱼-已处理
```

- `brandName` : en-tête de réveil, titre du panneau et principaux états vides ;
- les deux étiquettes ack : n'affectent que les veilleurs sans `ackLabel` explicite ;
- l'étiquette Gitee ne peut pas contenir de deux-points ASCII ; une valeur invalide retombe sur le défaut.

**Nom de l'onglet** : l'onglet de la page plugin suit par défaut `brandName` (sinon « 主理鱼 »). Pour un nom différent, réglez-le dans « Réglages → Sources → Nom de l'onglet » ; l'interface courante prend le changement immédiatement après sauvegarde. Ce remplacement vit dans le **`localStorage` de ce navigateur** (partagé par toutes les sessions du même navigateur, pas synchronisé au serveur ni aux autres appareils) et ne change que le texte de l'onglet — titre de session, nom du paquet plugin et étiquettes ack restent inchangés ; vide = retour au défaut. Si le stockage est indisponible, un message dit « valable pour cette session, retour au défaut après rechargement ».

## Gitee

```text
owner/name                    # GitHub
gitee:owner/name              # Gitee
https://gitee.com/owner/name  # coller l'URL directement
```

## GitLab

```text
gitlab:owner/name               # GitLab
https://gitlab.com/owner/name   # coller l'URL directement
```

GitLab n'a pas non plus d'ETag ; chaque manche relit vraiment la liste. **Les dépôts publics exigent aussi un PAT** : les points de terminaison notes/labels renvoient tous 401 en anonyme (mesuré le 2026-12-07) — le jeton se configure dans le champ `gitlabToken` du routage de credentials (même entrée que le jeton Gitee) ; l'entrée panneau suivra. Les groups imbriqués (`gitlab:group/sub/proj`) sont supportés.
Le suivi MR (issue #9) est supporté : `watch_pr_start` accepte `gitlab:owner/name` (commentaires + approbations ; le canal commit reste, comme pour Gitee, prudemment désactivé — la liste MR n'a pas d'auteur de commit). Texte de réveil zh+fr (suivant la locale de la marque), avec ligne d'état MR (pipeline / mergeable).

## Sécurité et limites

- **Les credentials ne quittent pas le plugin** : appels via `gh` / Gitee / GitLab token déjà connecté ; toutes les réponses sont anonymisées uniformément.
- **Les écritures exigent une confirmation** : `POST/PATCH/PUT/DELETE` exigent `confirm: true` explicite.
  Exception : `watch_ack` — lui-même **est** l'action de confirmation humaine explicite (« j'ai vu cet élément ») ; avec `comment: true` il écrit en plus un commentaire ;
  sans `comment`, il pose seulement l'étiquette et ne redemande pas de `confirm`.
- **Injection uniquement à idle** : session occupée = mise en file, pas d'interruption.
- **L'interrogation a un délai** : le délai égale l'intervalle ; ce n'est pas un webhook.
- **Les changements serveur exigent un rechargement de l'hôte** : le hot-reload client ne couvre que l'interface.
- **Lecture d'écran / tactile / longue durée réels** : pas encore tout vérifié sur machine réelle.

## Projets liés

- [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) — la plateforme agent DSH en amont
- [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) — le point de départ de ce projet

## Documentation

- Installation, mise à niveau, rollback : [SETUP.md](SETUP.md) / [UPDATING.md](UPDATING.md)
- Point d'entrée dépôt pour autres agents : [AGENTS.md](AGENTS.md)
- Rooms modulaires et ports : [设计-模块化房间.md](docs/设计-模块化房间.md)
- Contrat JSON des outils : [docs/json-契约.md](docs/json-契约.md)
- Checklist de vérification machine réelle : [docs/真机验证清单.md](docs/真机验证清单.md)
- Développement et gates complets : voir « Développement et acceptance » dans `AGENTS.md`

## Vérification

Actuellement 1661 tests unitaires ; ci-dessous les enregistrements de vérification depuis la majeure version 2.0.0 : limites de 20 rooms, audit UI statique 11 points. Preflight isolé **exit 0 : 41 PASS + 3 SKIP prévus**, profil 0 dérive ; démarrage d'instance headless 2.0.1, re-branchement d'interval et enregistrement des outils OK. Chromium réel de la nouvelle navigation **18/18** : ancienne colonne centrale absente, isolation de session, création de session cible globale, pressed/toggle/Tooltip d'en-tête, clavier, matrice complète deux thèmes et 700px OK. Les deux lots en double aveugle sont signés : 25 requêtes cœur et 10 classes de protections d'écriture inter-session sans découverte, les quatre revues UI clos. L'utilisateur a confirmé l'UI complète et autorisé la poussée vers le dépôt expérimental ; fusionné dans main du dépôt principal, tag / Release / npm dans le même lot.

### Gate d'attribution des contributions

La CI des PR exécute par défaut `scripts/check-pr-attribution.mjs` : une PR de mainteneur qui porte le même lot de commits externes non-merge qu'une PR client d'origine échoue et renvoie à la PR d'origine ; quand un commit déclare corriger une issue et reprend du code d'un commentaire externe, un `Co-authored-by` correspondant est obligatoire. Les blocs de reproduction qui ne citent que l'état actuel du code ne sont pas des faux positifs ; quand un morceau de code n'est pas repris, on peut écrire explicitement `Attribution-Skip: @login #N`.

## Sources des données

| Affirmation | Source |
|---|---|
| Version courante `0.0.2` | [package.json](package.json) ; tag `v0.0.2` posé, GitHub Release publié, npm publié (`npm view dabou-dsh-superagent version`) |
| Origine du projet | [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) |
| UI native DSH | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness), `$DSH_HOME/DSH-UI-official.md`, `docs/ui-decomp/` |
| Icône | [DSH-X/docs/icon-app.png](https://github.com/yyh-001/DSH-X/blob/Staging/docs/icon-app.png) (MIT) |

## Licence

MIT, voir [LICENSE](LICENSE).
