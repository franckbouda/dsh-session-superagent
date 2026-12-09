# Politique de sécurité

## Versions prises en charge

Le suivi porte sur la dernière version publiée du fork. Vérifiez la version du paquet et celle chargée par DSH lorsque vous signalez un problème. [Versions publiées](https://github.com/franckbouda/dsh-session-superagent/releases)

## Signaler une vulnérabilité

Utilisez un canal privé. Sur la page GitHub du fork, ouvrez **Security** puis **Report a vulnerability** si l’option est disponible. À défaut, utilisez un moyen de contact privé publié par le mainteneur. Le champ `author` du paquet indique l’auteur historique.

Précisez la version de DSH, celle du plugin, les conditions où le problème apparaît et l’impact constaté. Retirez les secrets des pièces jointes. Le projet amont indiquait un objectif de premier accusé de réception sous 48 heures.

## Fonctionnement du plugin

| Domaine | Comportement |
|---|---|
| Identifiants | Le plugin utilise les identifiants locaux du service concerné. Les sorties qui remontent à l’utilisateur passent par le mécanisme de masquage. |
| Chemins | Le panneau et les réveils évitent de révéler des chemins privés. |
| Communications | Le plugin appelle les forges configurées pour consulter ou traiter les éléments suivis. |
| Écritures | Les opérations d’écriture disposent de confirmations selon leur outil. L’exécution isolée peut utiliser un worktree temporaire. |
| Réveils | L’envoi attend que la session soit disponible. |

Le plugin utilise des interfaces de DSH comme `ctx.tools` et `ctx.agents`. Un écart de version de l’hôte peut affecter le chargement. Les problèmes de compatibilité peuvent être signalés dans le suivi ordinaire du fork.

## Périmètre des signalements

Pour un problème du logiciel hôte, contactez également le projet DSH. Précisez dans votre signalement les privilèges déjà nécessaires sur le poste, ainsi que l’identité et les autorisations du compte utilisé. Cela permet de distinguer le comportement du plugin d’un accès administrateur ou de l’utilisation volontaire d’un identifiant appartenant à un autre compte.
