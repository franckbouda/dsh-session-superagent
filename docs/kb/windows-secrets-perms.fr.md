# Protéger le fichier de jetons sous Windows

## Source

La documentation de `fs.chmod` précise comment Node.js traite les permissions sous Windows. Seul l’attribut d’écriture est modifiable de cette façon. Les droits Unix distincts pour le propriétaire, le groupe et les autres utilisateurs n’y sont pas appliqués. La même documentation indique que `fs.access` ne vérifie pas les ACL Windows. <https://nodejs.org/api/fs.html>

## Fonctionnement

Le mode `0o600` concerne le propriétaire, le groupe et les autres comptes sur un système POSIX. Sous Windows, pour déterminer qui peut lire le fichier, le plugin intervient sur sa liste de contrôle d’accès (ACL).

Il accorde le contrôle total (`F`) au SID de l’utilisateur courant et supprime les entrées explicites d’autorisation et de refus de trois groupes. Il s’agit des utilisateurs authentifiés (`S-1-5-11`), du groupe intégré Utilisateurs (`S-1-5-32-545`) et de Tout le monde (`S-1-1-0`). L’option `/grant:r` remplace les droits du seul principal nommé. D’autres entrées explicites nécessitent donc un traitement distinct.

## Application à SuperAgent

Le jeton GitHub était conservé dans `<state>/secrets.json` avec l’option d’écriture `{ mode: 0o600 }`. Sous Windows, cette option laissait les droits de lecture dépendre de l’ACL existante.

- Sur un système POSIX, appliquer `chmod 0600` après l’écriture.
- Sous Windows, le mécanisme utilise `icacls <fichier> /inheritance:r /grant:r *<SID-utilisateur>:F /remove:g <SID-des-trois-groupes> /remove:d <SID-des-trois-groupes>`. Cette notation résume les opérations. L’implémentation fournit séparément les SID avec le préfixe numérique `*` et retire les autorisations et refus des groupes indiqués.

Le résultat est enregistré dans `secretsHardened`. La route `/diagnose` permet de connaître l’état de protection, `win32-acl`, `posix-0600` ou `failed`.

## Observation sur le poste de test Windows

```text
Avant      NT AUTHORITY\SYSTEM:(I)(F)
           BUILTIN\Administrators:(I)(F)
           OWNER RIGHTS:(I)(F)
Après      <utilisateur>:(F)
```

Dans cet essai, la suppression de l’héritage a retiré les entrées héritées SYSTEM et Administrators. Seul le compte de l’utilisateur restait dans l’ACL observée, avec contrôle total. Un second essai a d’abord ajouté des autorisations et des refus explicites pour les trois groupes. Après le traitement, seul ce compte subsistait également.

## Mise en œuvre et vérification

Le mécanisme initial date de la version 0.8.62. Une révision ultérieure de cette branche a ajouté la suppression des entrées explicites des trois groupes. Sous Windows, `test/secrets-acl.test.mjs` appelle `hardenSecretsFile`, relit les droits réels avec `icacls` et compare les identités sous forme de SID via `Get-Acl.Access`. Le test exige `FullControl` pour le compte courant et aucune autorisation ni aucun refus pour ces groupes. Un cas distinct ajoute ces entrées avant d’appliquer la protection. Sous POSIX, le test vérifie le mode `0600`.

## Limites de cette version

Le renouvellement d’un jeton exposé restait manuel. Les pistes évoquées étaient d’afficher la dernière utilisation et de faciliter le renouvellement dans le panneau. Les effets de la suppression de l’héritage sur les logiciels de sauvegarde n’avaient pas été mesurés.
