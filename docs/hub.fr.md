# Répartir les événements avec le Hub

Le Hub associe un événement à une session cible. Le plugin effectue la livraison à travers les veilles. Choisissez le préréglage français dans le sélecteur DSH pour créer une session de répartition. L’outil `sat_presets` décrit les préréglages détectés par l’hôte.

## Préparer une règle

1. Créez une session de travail pour le projet, puis testez une veille dans cette session. Relevez son identifiant et vérifiez qu’elle est disponible.
2. Dans la session Hub, définissez la règle et le périmètre des événements. Utilisez des sujets qui contiennent le dépôt et, si la règle les utilise, les étiquettes fournies par la forge.
3. Vérifiez le choix de destination avec un cas de test. Utilisez `record: false` pour faire le calcul sans créer d’entrée dans la boîte des événements non routés.

```text
hub_route({
  subject: "channel:github repo:organisation/projet cause:issue labels:bug",
  rules: [{kind: "default", sessionId: "<identifiant-de-session>"}],
  record: false,
  format: "json"
})
```

Le moteur examine les règles dans l’ordre `explicit`, `pattern`, `default`, puis `llm`. Une règle `pattern` nécessite un motif non vide. Le résultat indique les règles ignorées et la destination retenue ou le motif de l’absence de destination. Seule une session joignable peut recevoir une veille.

## Suivre les événements non routés

`hub_inbox` liste les entrées que le Hub a enregistrées, notamment lorsqu’une règle ne correspond pas ou que la session cible n’est plus joignable. Le reçu distingue ces cas et précise quand `record: false` ou un repli vers le modèle empêche l’enregistrement. La boîte conserve jusqu’à 50 entrées. Le reçu indique les évictions éventuelles dans `droppedByCap`.

Consultez `whyText` avant d’ajuster une règle ou de recréer une session cible. Supprimez une entrée traitée avec `drop` en utilisant son sujet. `clear: true` vide toute la boîte. Les statistiques `decisionStats` comptent les décisions depuis `since` et repartent de zéro au redémarrage du serveur.

La remise effective suit la disponibilité de la session et les limites de la veille. Vérifiez le réveil et l’acquittement depuis la session destinataire. [Architecture et livraison](architecture.fr.md) · [Contrat JSON](contrat-json.fr.md)
