# Récupérer les veilles si le fichier d’état est endommagé

## Source

Le journal d’écriture anticipée de SQLite (WAL) garde les changements validés dans un fichier distinct jusqu’à leur transfert vers la base principale. Cette fiche reprend l’idée de conserver une seconde représentation utilisable pour la reprise. <https://www.sqlite.org/wal.html>

## Fonctionnement

En mode WAL, les transactions ajoutent des modifications au journal. Un point de contrôle les recopie ensuite dans le fichier principal. Le mode classique `journal_mode=DELETE` utilise quant à lui un journal de restauration. Les deux modes ont leurs propres garanties transactionnelles. Dans le plugin, la copie de secours protège uniquement le fichier d’état JSON.

## Application à SuperAgent

Les veilles se trouvent dans `<state>/watchers.json`. Le projet combinait déjà une écriture dans un fichier temporaire suivie d’un renommage, la fusion des écritures et le suivi des suppressions. Mais une coupure, un disque plein, une édition manuelle ou un fichier tronqué pouvait rendre l’unique copie illisible. Le bloc `catch` de `readState()` renvoyait alors `{ watchers: {} }`. Toutes les veilles semblaient avoir disparu.

1. Avant de remplacer un fichier principal dont le JSON est valide, conserver son contenu dans `watchers.json.bak`.
2. Si le principal devient illisible, relire la sauvegarde et rétablir son contenu dans le fichier principal.
3. Si aucune copie lisible ne subsiste, conserver l’état endommagé sous le nom `watchers.json.corrupt-<horodatage>` avant de repartir d’un état vide.
4. Fournir `stateSource` dans `/state` pour permettre au panneau de signaler la situation. Les valeurs sont `ok`, `backup`, `corrupt` et `new`.

## Mise en œuvre

Version 0.8.61. Dans `test/state-merge.test.mjs`, deux écritures produisent la sauvegarde. Le test rend ensuite le JSON principal illisible et vérifie que `readState()` retrouve la veille et répare le principal.

## Correction d’un test dans la même version

Le test de `/update` consultait réellement le registre npm. Sur une machine lente, un échec avait été observé après 5 010 ms. Son délai maximal a alors été porté à 60 secondes. Le comportement attendu était la présence de `current` dans la réponse, y compris si le registre était inaccessible.
