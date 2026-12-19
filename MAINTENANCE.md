# Reprendre la maintenance du fork

Consultez d’abord ce registre puis les instructions du dépôt. Actualisez l’état et la prochaine étape lorsque vous transmettez le travail. Les résultats décrits dans la partie historique correspondent aux essais amont aux dates indiquées.

## 1. Identifier le projet

| Élément | Valeur |
|---|---|
| Dépôt du fork | `franckbouda/dsh-session-superagent` |
| Projet amont | `MYCF711/dsh-session-superagent`, remote `upstream` |
| Ancien dépôt expérimental | `MYCF711/dsh-session-superagent-refactor`, photographie du travail modulaire à `95b5a72` |
| Paquet du fork | `dabou-dsh-superagent`. Le nom historique de l’amont est `dsh-session-superagent`. |
| Version de référence | 1.0.76 en préparation sur le fork. Cette version reste locale et non publiée. |
| Origine de la lignée | L’amont 0.11.0 constitue le point de départ du fork. |
| Distribution | Plugin DSH avec outils de session, routes HTTP, panneau et indicateur de barre d’état. |
| Hôte | DeepSeek Harness `>=0.2.2-rc.1 <0.3.0-0 \|\| >=0.3.0-rc.1 <0.4.0-0` (0.3.0-rc.1 vérifié), Node.js 22.19 ou supérieur. GitHub peut utiliser le compte connecté à `gh`. |

### Contrôles de la version en préparation

La reprise discrète des revues GitHub utilise la date de modification fournie par la forge ou, à défaut, la dernière lecture de la revue. Pour les règles de notification et les limites des sources, consultez le [guide du suivi de dépôt](docs/flux-depot.fr.md). Après une mise à niveau, rechargez le serveur de recette et, si vous l’utilisez, le relais.

Avant de créer un tag, exécutez `node scripts/check-maintenance.mjs --pending-release` pour comparer les versions du paquet, du journal, du badge, du serveur, du client et de ce registre. La [procédure de publication](UPDATING.md) prévoit un nouveau contrôle après création du tag.

## 2. État de la refonte au 23 novembre 2026

La version candidate amont 2.0.0 associait 20 modules à un orchestrateur et à une boîte d’envoi. La veille existante utilisait `inline` par défaut. Le réglage explicite `executionMode: worker` créait une session d’exécution dédiée. La navigation proposait un centre global à gauche et le projet courant à droite. Les écritures étaient limitées à la session concernée sur le serveur.

| Domaine | Résultat historique consigné |
|---|---|
| Tests et modules | 1 548 tests réussis, 20 frontières de modules validées et 11 contrôles d’interface réussis. Le contrôle préalable isolé signalait 41 réussites et trois contrôles ignorés. |
| Boîte d’envoi | Tests des appels concurrents, des baux entre processus, de la reprise à chaud, des files par ticket et du nombre de tentatives. |
| Exécution et brouillons | Essais des modes inline et worker, de l’acquittement et des générations de veille. Les modifications concurrentes d’un brouillon conservaient le texte local et renvoyaient HTTP 409 sur une révision obsolète. |
| Installation de test | Chargement des outils et reprise des minuteries dans une instance headless. Le contrôle du profil isolé ne signalait aucun fichier manquant ou obsolète. |
| CI amont | Le compte rendu Node 22.23.5 mentionne 1 415 tests, 39 contrôles et les vérifications de l’interface et des documents. Un contrôle complet a été exécuté avec Node 24.20.0. [PR expérimentale](https://github.com/MYCF711/dsh-session-superagent-refactor/pull/2) |
| Examens indépendants | Le premier groupe a vérifié 25 requêtes HTTP et dix catégories d’écritures entre sessions. Le second a revu les quatre observations d’interface. |
| Navigation | Le parcours Chromium historique comptait 18 réussites. Il couvrait navigation, clavier, thèmes et fenêtre de 700 px. L’accord donné à cette époque concernait cette version du dépôt expérimental. |

### Limites corrigées dans cette série

Un processus peut reprendre un message lorsque son bail expire. Les marqueurs de commentaires et les identifiants de messages facilitent la détection des envois déjà effectués. Le rechargement à chaud partage l’hôte dans le même contexte. Les accusés sont associés à leur opération, à leur périmètre et à la génération de veille.

Les événements système et les robots ne réactivent pas automatiquement un ticket terminé. Une reprise inline sans session renvoie 409. Un changement de mode met fin à l’affectation précédente et reconstruit l’abonnement. Une écriture réussie efface `lastWriteError`. La détection des marqueurs consulte les pages nécessaires et signale une réponse tronquée.

### Vérifications encore ouvertes dans le registre amont

L’interface expérimentale a été approuvée le 23 novembre sur une instance isolée (<http://127.0.0.1:8878/>). L’essai Chromium et la comparaison avec les composants officiels n’établissaient pas le fonctionnement du lecteur d’écran, du tactile ou de la saisie IME dans le WebView de DSH. Restent également distincts les essais d’écriture Gitee, les verrous sur NFS ou SMB, les rédacteurs externes et une exécution continue de 24 heures.

### Écritures de même origine depuis une adresse IPv4

Le registre décrit un défaut de l’amont 2.0.2 sur une instance écoutant hors de l’adresse de bouclage. L’adaptation proposée utilisait l’origine réellement servie par l’hôte. L’essai a couvert 118 vérifications des routes et de la mise à jour. La suite comptait 1 492 réussites et un cas ignoré. Dans l’instance DSH 0.2.2-rc.5 de test, une veille créée depuis le panneau a été relue puis supprimée. À cette étape, le contrôle du profil, le contraste sombre et la cohérence de livraison restaient à examiner.

## 3. Préparer la suite

Le registre amont prévoyait d’intégrer successivement l’isolation serveur, le point de montage officiel, l’interface partagée et l’ensemble des composants avant les revues indépendantes. Pour le fork, consignez les résultats sur la branche et l’environnement effectivement vérifiés. Avant d’envoyer un changement d’interface, présentez la version candidate et ses interactions à la personne chargée de la valider. Sur une forge de test autorisée, une vérification d’acquittement inclut la relecture du résultat à distance.
