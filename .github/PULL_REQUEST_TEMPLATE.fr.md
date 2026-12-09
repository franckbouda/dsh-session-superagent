## Changement proposé

<!-- Quel problème ce changement résout-il et pour qui ? -->

## Cause du défaut

<!-- Pour une correction, expliquez la cause et donnez les étapes de reproduction. -->

## Vérifications

```sh
npm test
node scripts/preflight.mjs --fast
```

- [ ] Pour un défaut, un test échoue avant la correction et passe après.
- [ ] Les modifications de texte ou de chiffres visibles sont couvertes par les instantanés appropriés.
- [ ] Pour une modification de `client.js`, les captures des deux thèmes sont jointes.
- [ ] Pour une livraison, les versions du paquet, du serveur, du client, du badge README et du journal concordent.

## Périmètre et effets

<!-- Précisez les modules concernés, si le chargement du serveur est nécessaire et les éventuelles incompatibilités. -->
