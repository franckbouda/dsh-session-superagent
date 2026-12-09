# Vérifications avant livraison

## A. Avant de proposer le code

- [ ] Exécuter `npm test` et couvrir le nouveau comportement.
- [ ] Vérifier le masquage par `redact()` sur les nouvelles sorties texte.
- [ ] Conserver les confirmations exigées pour les écritures.
- [ ] Vérifier qu’une session reçoit un réveil uniquement lorsque `agent.status === 'idle'`.
- [ ] Après un échec d’envoi, vérifier que le repère `entry.seen` permet un nouvel essai.
- [ ] Vérifier le paquet construit, notamment les modules de `lib`, les guides et `cordis.patch.yml`.
- [ ] Relire les fichiers distribués pour repérer les chemins privés, les jetons et les noms de machines.

## B. Avant de publier la version

- [ ] Partir de la branche principale à jour.
- [ ] Ajouter l’entrée du journal et reporter le numéro de version dans le paquet, le serveur, le client et le badge de documentation.
- [ ] Valider la suite locale et les contrôles du projet.
- [ ] Intégrer la pull request dans `main`.
- [ ] Créer et pousser le tag annoté `vX.Y.Z`.
- [ ] Publier la GitHub Release, reprendre les notes du journal et vérifier le paquet sur npm selon la procédure du projet.
- [ ] Vérifier l’installation du fork dans un profil de test avec `dsh plugin --profile <p> add dabou-dsh-superagent`.

## Après publication

- [ ] Sur un dépôt de test, démarrer une veille avec `watch_start` et constater le réveil dans la bonne session.
- [ ] Consigner le résultat effectivement observé dans le suivi du fork.
