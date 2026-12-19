# Passation de SuperAgent et du module de contrôle

Cette note reprend les décisions et les résultats de la [passation amont du 13 novembre 2026](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/HANDOFF.md). Pour la version en cours, lire le [guide de maintenance](MAINTENANCE.md), le [plan du fork](docs/plan-superagent.fr.md) et la [procédure de recette DSH](docs/verification-dsh.fr.md).

## Référence amont du 13 novembre

Le commit `8da9fd74991d0421f2a720f0d79f481bebb60041` intégrait les contributions 43 à 46. La dernière version publiée restait la 0.10.12 du 9 novembre. Les quatre demandes de fusion avaient réussi leurs contrôles Node 22 et 24. Le contrôle de maintenance de la branche principale signalait une version inchangée malgré les modifications du code livré.

| Contribution | Apport | Commit |
|---|---|---|
| 43 | Le repli REST lit toutes les pages avant de sélectionner le dernier commentaire du ticket nº 39. | `927bf70` |
| 44 | Correctif Gitee de @iJetLi repris de la PR nº 42 et test du corps de requête. | `6077e1a` |
| 45 | Le dialogue de suppression du menu Orbit passe par un portail extérieur à la page. | `9eb543d` |
| 46 | Nom de l’onglet, préservation des brouillons et contrôle de la remise à zéro du stockage local. | `8da9fd74` |

La PR nº 41 de @iJetLi restait ouverte à cette date. Le rapport demandait une révision du décompte et de la taille de la réponse d’état. L’invitation nº 19 était hors périmètre.

La référence comprenait 992 tests réussis, dont 180 du module, 191 du client et 22 de synchronisation. Les 11 contrôles d’interface et 72 essais Chromium avec les composants 0.2.2-rc.1 avaient réussi. Trois échecs du parcours de repli Orbit existaient déjà en rc.2. La WebView DSH, les lecteurs d’écran, la saisie après rechargement, les gestes tactiles et les écritures Gitee restaient à vérifier.

## Livraison du 9 novembre

La sixième révision du module de contrôle comprenait trois lots.

| Lot | Résultat historique |
|---|---|
| C1, `133a398` | L’âge d’un verrou récupéré part de son déplacement. La comparaison des chemins suit la casse du système de fichiers. Les 180 tests du module ont réussi. |
| S1, `dfe5a62` | L’installation dans le profil est atomique. Un répertoire de bibliothèques absent donne une erreur distincte. Les 22 tests de dérive ont réussi. |
| B1, `fc35b4b` | La provenance du modèle est vérifiée par le parcours Chromium. Les 64 contrôles du banc ont réussi. |

Les fusions `2b9bad4`, `f5dc66d` et `628a32a` précèdent la recette `b580681` et la préparation `33b107c`. La PR nº 31 a livré `ec36ddec`. Les PR nº 32, 33 et 34 ont complété les documents dans `d8359e5`, `2ba7ada` et `9df0fe2`. La revue des composants a conduit à une seconde vérification, puis à la correction de la détection des fichiers et de la lecture des commentaires. L’équipe temporaire a ensuite été archivée.

Après publication, la suite racine comptait 968 réussites et la suite client 171. Sur 42 contrôles préalables, 41 avaient réussi. Le scénario de connexion réelle avait été ignoré.

## Deux incidents à connaître

- La CI a extrait la branche avant que le tag soit disponible. Sa relance a réussi après l’arrivée de la référence. Vérifier la révision exacte et suivre la [procédure du fork](UPDATING.md).
- Le profil contenait la 0.10.12 sur disque tandis que l’hôte utilisait encore la 0.10.11. Le processus n’avait pas été rechargé. Contrôler séparément le paquet, le serveur, le client et les styles. Le port local peut changer à chaque démarrage.

La recette doit protéger les données des profils et préciser les scénarios omis. Ne jamais intégrer les journaux privés ou les identifiants dans un commit.
