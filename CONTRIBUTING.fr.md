# Contribuer à SuperAgent

## Rôle du plugin

SuperAgent donne à une session DSH la capacité de suivre un dépôt et de se réveiller lorsqu’une activité correspond à ses filtres. La page du plugin centralise les veilles et le panneau de session affiche le projet courant.

## Principes de contribution

1. Distinguez les résultats observés des points qui restent à vérifier.
2. Faites passer chaque nouvelle sortie contenant des données externes par `redact()` et couvrez-la avec un test.
3. Limitez chaque pull request à un changement cohérent, accompagné de ses tests.

## Avant de proposer un changement

1. Exécutez `npm test` pour lancer les tests avec les variables de fonctionnement hors ligne.
2. Couvrez le nouveau comportement. Les fonctions de décision et de masquage se trouvent notamment dans `lib/watch.js` et `lib/redact.js`.
3. Décrivez le changement dans `CHANGELOG.md` lorsque vous préparez une livraison.
4. Relisez le diff pour retirer les identifiants privés, les chemins locaux et les données personnelles.

## Licence

Les contributions sont distribuées sous licence MIT.
