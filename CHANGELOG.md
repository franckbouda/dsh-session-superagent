# Journal des versions

## [1.0.87] - 2026-12-22

Version en préparation, non publiée.

- Si la réponse de GitHub ou de GitLab se perd après la publication du commentaire, la reprise confirme l’envoi en lecture seule. Elle respecte le retrait de l’étiquette et les changements de droits.
- La reprise vérifie l’identifiant du compte auteur. Une copie du marqueur par un autre compte ne valide aucun envoi.
- Une suspension ou un passage en observation pendant la reprise interrompt la clôture avant l’annulation de la session dédiée. Le reçu reste disponible pour la prochaine tentative.
- Le serveur réutilise les connecteurs existants sans modifier les intervalles de surveillance. Son rechargement est nécessaire pour activer le correctif.

## [1.0.86] - 2026-12-22

Version en préparation, non publiée.

- La simulation de migration distingue les changements de données des différences de présentation du JSON après redémarrage. Elle conserve la révision et les copies de secours sans risque.
- Les conversions interrompues restent soumises aux empreintes enregistrées. Les contrôles des conflits entre Desktop et Web sont inchangés.
- Seul l’outil de migration change de comportement. Aucune nouvelle migration des profils à jour n’est nécessaire.

## [1.0.85] - 2026-12-22

Version en préparation, non publiée.

- Sur GitHub et GitLab, une réponse arrivée pendant l’acquittement d’un ticket ou avant la reprise de son envoi reste à traiter. La reprise retrouve le commentaire déjà publié.
- Après un sondage retardé, le retrait d’un relais en panne avant la fin du rattrapage laisse une période à vérifier. Si le relais a tout transmis avant son retrait, le suivi évite un avertissement inutile.
- Rechargez les serveurs et panneaux des deux profils. La fréquence des sondages et la configuration du relais restent inchangées.

## [1.0.84] - 2026-12-22

Version en préparation, non publiée.

- Sur GitLab, un pipeline enfant ou planifié qui réussit ne clôt plus un incident d’un autre processus de même nom sur la même branche. Le relais et le sondage distinguent aussi les noms longs.
- Une période à vérifier signale désormais un sondage retardé en l’absence de relais continu, même si les lectures ont repris.
- Les confirmations et les descriptions accessibles affichent l’identifiant complet de la session. Le message de confirmation se place sous les onglets du panneau global.
- Rechargez les serveurs et les panneaux des deux profils, ainsi que le relais si vous l’utilisez. Les intervalles de collecte restent inchangés.

## [1.0.83] - 2026-12-21

Version en préparation, non publiée.

- Deux projets de même nom sur GitHub et GitLab ne sont plus présentés comme un dépôt commun. Chaque session apparaît une seule fois. L’explication de l’étiquette d’acquittement est réservée au suivi des tickets.
- Les confirmations de suspension, de reprise, d’édition, de suppression et de vérification rappellent l’hôte, le chemin du dépôt, le type de suivi et la session.
- Les commentaires indiquent le compte quand la décision correspondante est visible. Le cadre de focus laisse plus de place au symbole d’ouverture du détail des périodes.
- Rechargez les serveurs et les panneaux des deux profils. Les intervalles de collecte restent inchangés.

## [1.0.82] - 2026-12-21

Version en préparation, non publiée.

- Si la lecture d’une source reprend après un refus ou une indisponibilité, le détail des périodes à vérifier indique la source concernée lorsqu’un relais ne couvre pas l’interruption.
- Si le relais tarde à livrer un échec de pipeline, le suivi conserve la réussite correspondante pour annoncer le retour au vert dans le bon ordre.
- Un fichier modifié puis rétabli dans le même envoi peut déclencher une alerte si le relais fournit le détail des commits. Les autres filtres continuent de s’appliquer.
- Rechargez le serveur de chaque profil. Le rythme des vérifications reste inchangé.

## [1.0.81] - 2026-12-19

Version en préparation, non publiée.

- Une rafale de tickets GitHub ou GitLab ne s’arrête plus à la page qui réduit l’historique. Le collecteur reconnaît les relectures et conserve la progression après un refus. Les listes de contributions utilisent le même mécanisme.
- Si l’accès au dépôt a été interrompu sans relais, la reprise signale la période à vérifier. Une modification annulée avant le retour des droits peut laisser l’API dans son état initial.
- Le détail des périodes garde chaque date et son heure ensemble si la largeur le permet. Il précise que l’accès est rétabli lorsque toutes les activités sélectionnées sont de nouveau couvertes.
- Rechargez le serveur de chaque profil. Le rythme des vérifications reste inchangé. Pour les anciennes interruptions, comparez les notifications à l’historique du dépôt.

## [1.0.80] - 2026-12-19

Version en préparation, non publiée.

- Le journal distingue une session occupée, un élément ignoré et un message non remis. Chaque ligne affiche le motif une fois et adapte l’heure à la région francophone choisie.
- Les cartes séparent les échecs de réveil des erreurs de lecture du dépôt. Un échec dans une session ne masque plus la dernière remise réussie dans une autre.
- Les outils de diagnostic expliquent les migrations en attente et évitent de conseiller une reprise impossible. Rechargez le serveur de chaque profil pour appliquer ces corrections.

## [1.0.79] - 2026-12-19

Version en préparation, non publiée.

- Le diagnostic préserve les fichiers existants dans les dossiers d’isolation. Une sélection limitée à GitLab ou Gitee ne lance plus de recherche sur GitHub.
- La migration vérifie aussi la copie de secours Desktop quand le fichier principal est à jour. Elle évite qu’une récupération réactive un suivi réservé à Web.
- La détection du dépôt reconnaît le port SSH standard et les hôtes GitLab déclarés. En cas de port ambigu, indiquez l’adresse HTTPS du projet.
- Les exceptions de remise à une session ne sont plus recopiées dans le journal. Les anciens diagnostics sont filtrés à la lecture. Rechargez le serveur de chaque profil pour appliquer ces corrections.

## [1.0.78] - 2026-12-19

Version en préparation, non publiée.

- La vue d’ensemble prévient quand aucune ressource choisie ne peut produire d’événement. Elle distingue l’accès aux données de la portée de la règle et explique où corriger le filtre.
- GitLab indique si les pipelines restent sélectionnés. GitHub précise quand le suivi de la liste des étiquettes nécessite un relais.
- Rechargez le plugin pour voir les explications. Le moteur, les règles enregistrées et les intervalles sont inchangés.

## [1.0.77] - 2026-12-19

Version en préparation, non publiée.

- Le relais distingue les liens entre tickets GitHub, les constructions Pages, les activités de tableau et les changements de configuration du dépôt. Il préserve le contenu privé des événements.
- GitLab conserve la bonne action de jalon même si elle est fournie à la racine. Les rappels GitLab Duo ne sont pas diffusés dans le journal partagé.
- Un filtre mixte indique les types incompatibles avec la forge. Les catalogues de webhooks sont contrôlables hors ligne et par comparaison avec les sources publiques.
- Rechargez le plugin et mettez à jour le relais pour appliquer ces changements. Les intervalles des veilles restent inchangés.

## [1.0.76] - 2026-12-19

Version en préparation, non publiée.

- La veille indique quand un type sélectionné nécessite un relais ou ne peut pas être produit par la forge choisie. Les autres types compatibles continuent d’être suivis.
- Le plugin respecte le délai de reprise demandé par le relais pour les lectures du journal. Les relevés directs de GitHub et GitLab continuent pendant ce délai.
- Rechargez le plugin pour appliquer ces contrôles. Les intervalles des veilles restent inchangés.

## [1.0.75] - 2026-12-19

Version en préparation, non publiée.

- Le journal GitHub et le relais rapprochent les copies d’un même fork ou du même ajout d’étoile lorsqu’ils peuvent identifier le dépôt créé ou le compte.
- Le suivi des déploiements GitLab distingue deux échecs séparés par une reprise, même si les sources ont vu des étapes différentes.
- Le suivi des publications GitLab distingue les tags longs et reconnaît une nouvelle version créée sous le même tag quand sa date de création a changé.
- Rechargez le plugin et mettez à jour le relais pour appliquer ces changements. La fréquence des relevés reste la même.

## [1.0.74] - 2026-12-19

Version en préparation, non publiée.

- L’acquittement refuse les commandes rapides dans les commentaires GitLab, limite la demande à une seule étiquette et vérifie que le ticket relu correspond à la cible sur GitHub et GitLab.
- Quand le relais a encore des pages à livrer, une règle d’incident de CI attend la suite avant de rapprocher les échecs et les rétablissements.
- Les réglages distinguent une version npm inconnue d’une version à jour. Le panneau explique en français si le presse-papiers est indisponible ou si la copie a été refusée.
- Le serveur et le panneau nécessitent un rechargement de DSH. La cadence des veilles reste inchangée.

## [1.0.73] - 2026-12-19

Version en préparation, non publiée.

- La reprise du premier relevé conserve les nouveaux tickets, PR, MR et commentaires de commit. Une permutation de résultats anciens à date égale reste silencieuse.
- Une liste de CI dont la taille contredit les compteurs de la forge reste à vérifier. Le retour au vert attend la reprise de la chronologie.
- Les états GitLab, les réponses GitHub vides et les diagnostics de session et de ligne de commande s’affichent en français. L’ancien nom de l’étiquette de traitement reste enregistré.
- Le contrôle d’observation sur GitHub cible le fork par défaut et attend le reçu du réveil. Recharger le serveur DSH pour activer les corrections. Le rythme de sondage et les veilles existantes sont conservés.

## [1.0.72] - 2026-12-19

Version en préparation, non publiée.

- Lorsque le fichier principal est momentanément indisponible pendant une écriture, le panneau global et `hub_inbox` consultent la sauvegarde disponible. Une session individuelle ne reçoit pas les entrées globales.
- Un reçu d’écriture nécessite toujours une vérification du fichier principal. Le serveur doit être rechargé pour appliquer cette correction. Les veilles et leurs minuteries sont conservées.

## [1.0.71] - 2026-12-19

Version en préparation, non publiée.

- Une lecture au démarrage pouvait restaurer une sauvegarde après qu’un autre processus avait déjà enregistré une entrée de la boîte de réception. Le serveur relit désormais le fichier sous verrou et conserve la dernière écriture valide.
- Pendant une écriture concurrente, la consultation de secours ne déplace ni le fichier principal ni sa sauvegarde. Rechargez SuperAgent pour appliquer cette protection. Les minuteries de collecte restent inchangées.

## [1.0.70] - 2026-12-19

Version en préparation, non publiée.

- Dans DSH, `repo_here` et `watch_start` sans dépôt explicite lisent le projet de la session qui appelle l’outil. Un changement de dossier est pris en compte à l’appel suivant. Un espace distant ou un dossier de session indéterminé bloque la détection locale.
- Pour une nouvelle veille isolée ou une session dédiée, le serveur choisit le dossier de la session lorsque vous n’en indiquez aucun. Si le dossier local ne peut pas être confirmé, indiquez-le explicitement.
- Lorsqu’une instance GitLab utilise la vue des éléments de travail, l’outil reprend le lien exact du ticket après contrôle de la forge, du projet et du numéro.
- Rechargez le serveur de SuperAgent et le panneau. Le rythme des relevés, les veilles existantes et leurs destinations sont conservés. Vérifiez le dépôt des veilles créées auparavant par détection automatique.

## [1.0.69] - 2026-12-19

Version en préparation, non publiée.

- La vue d’ensemble indique l’action avant le titre de la dernière décision. Sa chronologie sépare chaque changement et son motif. Une approbation, un retrait et l’état global de la demande de fusion ont chacun leur libellé.
- Le détail et les notifications du panneau utilisent les mêmes termes. Le résumé « Périodes à vérifier » reste valable quand le détail est ouvert.
- Rechargez le serveur de SuperAgent et le panneau. Le relais, les filtres et la fréquence de lecture restent inchangés.

## [1.0.68] - 2026-12-19

Version en préparation, non publiée.

- La veille indique une période à vérifier si plusieurs approbations ou retraits de la même personne peuvent expliquer une livraison GitLab. Une copie possible ne déclenche pas d’alerte supplémentaire.
- Une livraison unique qui correspond à une modification constatée au même passage ne crée pas cet avertissement. L’avertissement historique reste visible quand la dernière lecture réussit.
- Rechargez le serveur de SuperAgent. Les réglages, la fréquence de lecture et le relais restent inchangés.

## [1.0.67] - 2026-12-19

Version en préparation, non publiée.

- Une copie tardive d’un retrait d’approbation GitLab peut rejoindre le retrait déjà observé après une nouvelle approbation. Un nouveau retrait confirmé par la forge reste distinct.
- Quand le relais livre des votes opposés et que la liste des approbations reste inchangée, deux lectures ultérieures peuvent confirmer le dernier état. Les règles de sélection et la reprise discrète restent applicables.
- Rechargez le serveur de SuperAgent pour appliquer ces changements. Le relais, les droits requis et la fréquence de lecture restent identiques.

## [1.0.66] - 2026-12-19

Version en préparation, non publiée.

- Une reprise discrète tient compte de la dernière lecture de chaque revue GitHub quand le relais signale une modification sans date avant le retour de la page de revue. Les éditions suivantes restent distinctes.
- Si l’autre source fournit ensuite une date d’édition postérieure à la reprise, la veille peut notifier une fois la révision concernée, à règle inchangée.
- Rechargez le serveur de SuperAgent et mettez à jour le relais si vous l’utilisez. Les réglages, la fréquence des sondages et le nombre de lectures de la forge restent inchangés.

## [1.0.65] - 2026-12-19

Version en préparation, non publiée.

- Les modifications successives d’une même revue GitHub restent visibles quand sa date de soumission ne change pas. Le suivi rapproche les versions communes au sondage et au relais. Une révocation ne prend plus le nom de la personne qui a rédigé la revue.
- Les revues GitHub et les ajouts ou retraits d’approbation GitLab respectent les filtres de la demande de fusion. Si les robots sont exclus, une approbation sans type de compte vérifié attend une confirmation.
- Rechargez le serveur de SuperAgent et, si vous l’utilisez, mettez aussi à jour le relais. Les veilles existantes gardent leur configuration. Le rythme des sondages et le nombre de lectures de la forge restent inchangés.

## [1.0.64] - 2026-12-19

Version en préparation, non publiée.

- Si une autre fenêtre modifie le brouillon ouvert, le volet de session montre les deux versions sans perdre la saisie locale. La comparaison reste lisible sur plusieurs lignes.
- Garder le texte local permet de le modifier sans écrire sur le serveur. Son enregistrement demande une confirmation et vérifie que la version comparée est encore à jour. Le rechargement du plugin active l’interface sans changer les sondages de la forge.
- Après confirmation du remplacement, le clavier revient au champ dès sa réactivation si aucune autre commande n’a reçu le focus.

## [1.0.63] - 2026-12-19

Version en préparation, non publiée.

- Lors du suivi des tickets et des demandes de fusion, une réponse partielle de la forge pouvait faire croire au retrait d’une étiquette ou à la sortie du mode brouillon. Le retour des données complètes pouvait ensuite déclencher une seconde notification.
- Le serveur compare les champs renseignés avec les dernières valeurs connues. Le rechargement active cette vérification sans changer la fréquence des sondages.

## [1.0.62] - 2026-12-19

Version en préparation, non publiée.

- Le contour du champ de recherche tient sous la barre de fenêtre de macOS. Un trait sous le nom de la rubrique active la distingue sans faire appel à la couleur.
- Dans Décisions, l’aide s’ouvre de préférence sous son bouton pour laisser les onglets visibles. Le texte de la recherche précise que les signes # et ! ne changent pas les résultats.
- Après un ajout, le formulaire attend la réactivation des champs avant de rendre le focus à la session. Si vous avez choisi un autre champ, le focus y reste.
- Le serveur signale la nouvelle version au rechargement. Les sondages et les règles de notification restent inchangés.

## [1.0.61] - 2026-12-19

Version en préparation, non publiée.

- Une règle ciblée peut désormais reconnaître un ajout d’étiquette GitHub ou un conflit GitLab lorsque le premier signal reste imprécis. Le rapprochement conserve les exclusions et évite les doubles notifications.
- Deux modifications portant la même date restent distinctes quand les branches, les relecteurs ou la fin d’un titre long changent.
- La recherche filtre les décisions et leur compteur. Changer de numéro ou effacer la recherche retire le parcours précédent, même si la réponse arrive tard. Le journal, les événements et le parcours indiquent l’heure locale à la seconde. L’aide gagne en contraste.
- Le panneau et `watch_trace` distinguent les observations sans réveil des tentatives échouées et retrouvent les éléments simplement reportés. Le rechargement du serveur active ce diagnostic sans modifier la fréquence des sondages.

## [1.0.60] - 2026-12-19

Version en préparation, non publiée.

- La ligne du suivi distingue un quota, un refus de connexion, un refus d’accès et une source indisponible, même lorsque le détail est fermé. Un avertissement signale que des alertes peuvent manquer, y compris si aucune notification ne peut être affichée.
- Le filtre **Avec incidents uniquement** inclut les sources interrompues. Son contour reste visible dans les deux thèmes, y compris au clavier après un clic. Le bandeau indique les dépôts touchés et l’invitation à vérifier immédiatement disparaît lorsque toutes les lectures sont interrompues. Le résumé du dépôt précise le motif de l’avertissement, les textes d’erreur gagnent en contraste et le sous-titre global reste lisible sur une largeur réduite. Une couverture habituellement partielle ne suffit pas à signaler une panne.
- L’onglet **Décisions** indique la limite des cinq dernières décisions par suivi, y compris les observations sans réveil. Le journal classe les événements selon le jour local. Deux décisions de part et d’autre de minuit restent séparées, y compris au changement d’heure.

## [1.0.59] - 2026-12-18

Version en préparation, non publiée.

- Si la forge limite temporairement les lectures, la boîte de notifications ouverte se déplie à nouveau quand ses alertes redeviennent disponibles. Le panneau garde uniquement le choix d’ouverture. Un changement de cible ou de rôle, un refus d’accès ou une boîte vidée efface ce choix.
- Le panneau distingue le quota de lecture du projet d’un refus de connexion ou d’une panne. En cas d’échec de lecture du panneau, l’aide précise que « Réessayer » relit la liste sans envoyer de commande.

## [1.0.58] - 2026-12-18

Version en préparation, non publiée.

- Si la liste ne peut plus être actualisée, les commandes de modification des suivis attendent le retour du serveur. Les réglages en cours de saisie restent disponibles pendant une panne temporaire. La confirmation d’une suppression reste annulable.
- Si une autre fenêtre modifie la règle avant le clic, le serveur refuse la commande sur l’ancienne version. Le passage du minuteur seul ne bloque aucune commande.

## [1.0.57] - 2026-12-18

Version en préparation, non publiée.

- Si DSH refuse la lecture, le panneau et la barre d’état retirent les suivis de l’écran jusqu’au retour des droits. La confirmation de suppression se ferme. Lors d’une panne temporaire, un avertissement précise que les données affichées datent de la dernière lecture réussie. Le titre reste lisible sur deux lignes en vue étroite.
- Chaque panneau vérifie la version des données qu’il affiche. Une réponse arrivée en retard ou destinée à une autre vue ne bloque plus l’actualisation. Une réponse sans données réutilisables entraîne au plus une nouvelle lecture sans condition.

## [1.0.56] - 2026-12-18

Version en préparation, non publiée.

- Après un refus d’accès, le panneau et les outils gardent les notifications et les décisions masquées jusqu’à la relecture complète de la liste concernée. Une page isolée, répétée ou contenant des éléments anciens ne suffit plus à rétablir les droits.
- Un nouveau refus interrompt la reprise même si le serveur renvoie le même code pendant un acquittement ou si le lot est rejeté. La file et les acquittements déjà enregistrés sont conservés.

## [1.0.55] - 2026-12-18

Version en préparation, non publiée.

- Une liste GitLab qui contredit le nombre de branches, de tags ou de pages annoncé ne provoque plus de fausse suppression. Le suivi reprend au début de la liste.
- Les exclusions de comptes et de robots s’appliquent aussi aux envois Git sans auteur identifié dans le journal d’activité ou le relais. Une autre source peut compléter le changement sans doubler la notification.

## [1.0.54] - 2026-12-18

Version en préparation, non publiée.

- Si DSH est inaccessible, la vérification des accès et la simulation expliquent la panne en français. Après une réponse incomplète, le panneau invite à vérifier le résultat. L’erreur de simulation se lit sous la commande. Le choix actif du formulaire est entouré dans les deux thèmes.
- Une réponse 404 ne provoque plus le renvoi automatique d’une commande d’écriture. Les lectures peuvent toujours retrouver le service et réessayer une fois.

## [1.0.53] - 2026-12-18

Version en préparation, non publiée.

- Une tâche ou un pipeline sans auteur ne contourne plus les exclusions de comptes et de robots. Lorsque le relais et le sondage se complètent, le plugin vérifie le compte avant de signaler la panne ou le rétablissement. Les règles sans filtre sur les auteurs ou les robots gardent leur fonctionnement habituel.

## [1.0.52] - 2026-12-18

Version en préparation, non publiée.

- Une version programmée sur GitLab peut être suivie dès sa création. Le filtre de publication attend la parution, y compris si sa date est avancée. Une exclusion de compte ou de robot reste en attente si le relais ne précise pas l’auteur.
- Le retour d’une publication GitHub à l’état de brouillon, ses modifications et sa nouvelle publication restent visibles pour les comptes qui peuvent les lire.
- Une modification à la fin d’un titre long et un retour au texte précédent après une modification vue par une seule source restent détectables. Mettez à jour le relais et le serveur DSH ensemble si vous utilisez les deux sources.

## [1.0.51] - 2026-12-18

Version en préparation, non publiée.

- Si un ancien acquittement a été envoyé sans position enregistrée et que sa clôture reste incertaine, le ticket et les nouvelles réponses restent en attente. L’agent poursuit son travail.
- Une suppression de commentaire GitHub après une reprise discrète reste visible même si le texte a été modifié bien avant. L’édition d’une note GitLab déjà résolue n’entraîne plus deux alertes lorsque le relais ignore son état.
- Les modifications successives des notes de version sont suivies même sans date d’édition. Les filtres de publication fonctionnent dans les deux ordres d’arrivée de l’API et du relais. Une panne de la deuxième page n’empêche plus la lecture des dernières versions.
- Rechargez le serveur DSH et, si vous l’utilisez, le relais pour bénéficier du nouveau rapprochement des événements.

## [1.0.50] - 2026-12-18

Version en préparation, non publiée.

- La consigne de relecture par défaut concerne les fusions et les publications. Les consignes personnelles restent inchangées sur disque. Le contrôle masque les secrets reconnus avant de transmettre une consigne au modèle.
- Le panneau indique si un refus bloque la fusion ou la publication. Il précise que l’optimisation manuelle envoie la consigne au modèle même si la relecture automatique est désactivée.
- Si le service de modèles ne répond pas, le panneau explique comment réessayer et conserve le modèle choisi. Les erreurs de transport et de lecture ne révèlent plus le détail technique renvoyé par le service.
- Les champs d’aperçu et de relecture ont chacun un libellé associé. Le bouton de chargement garde le focus au clavier et ignore une nouvelle demande pendant l’attente.

## [1.0.49] - 2026-12-18

Version en préparation, non publiée.

- Les contours des champs, des horaires, des zones de texte et des boutons secondaires sont plus visibles dans les deux thèmes. Au clavier, le champ actif reçoit un contour extérieur distinct de la bordure d’erreur.
- Le contrôle du contraste exige désormais que chaque groupe de commandes respecte le seuil, y compris la zone de brouillon.

## [1.0.48] - 2026-12-18

Version en préparation, non publiée.

- Si l’accès aux tickets est suspendu, les contributions et les autres alertes autorisées continuent d’arriver au fil des pages du relais. Une fois les droits rétablis, SuperAgent reprend la lecture des seuls événements en attente. Le relais doit fournir un identifiant de génération.
- Une copie du journal qui s’arrête avant la dernière position déjà observée signale une période à vérifier sur la forge.

## [1.0.47] - 2026-12-18

Version en préparation, non publiée.

- Dans une petite fenêtre, le retour des sections masquées par un filtre pouvait pousser le titre sélectionné hors de la zone visible. Le panneau défile juste assez pour le retrouver si le focus est resté sur ce titre.

## [1.0.46] - 2026-12-18

Version en préparation, non publiée.

- Dans Décisions, « Retirer le filtre » conserve l’historique et rend le focus au critère sélectionné. Si le résultat a disparu, le titre du journal prend le relais. Dans la liste des suivis, retirer un filtre ramène le focus au titre de la liste.
- Quand un filtre est actif, les boutons de suspension et de reprise indiquent le nombre de suivis concernés avant le clic. La confirmation rappelle ce nombre. Le calcul exclut les suivis déjà dans l’état demandé et les reprises bloquées par la migration.

## [1.0.45] - 2026-12-18

Version en préparation, non publiée.

- La commande `watch_status` distingue « Aucun changement » d’une suspension volontaire. Dans Décisions, le filtre du dernier résultat restreint le journal et les événements récents aux suivis sélectionnés. Il reste possible de l’effacer après une actualisation sans résultat. Une limite de requêtes précise la forge concernée, sauf quand plusieurs forges ont atteint leur limite.
- En cas d’échec de lecture des approbations GitLab, le message précise la demande de fusion et le code HTTP disponible. Le suivi des commentaires continue indépendamment. Les anciens diagnostics concernés sont aussi relus en français.

## [1.0.44] - 2026-12-18

Version en préparation, non publiée.

- Si une page ou une tentative de CI manque, le suivi des incidents peut rapprocher une réussite déjà lue de l’échec récupéré ensuite. Il conserve l’ordre des alertes et tient compte des filtres, de la destination et des échecs plus récents.
- Le relais facultatif reprend les écritures après l’arrêt brutal de son propriétaire local. Une nouvelle livraison du même événement déjà enregistré conserve sa position. La [procédure de reprise](docs/flux-depot.fr.md#reprendre-le-journal-après-un-arrêt-du-relais) décrit aussi le cas des anciens verrous.

## [1.0.43] - 2026-12-18

Version en préparation, non publiée.

- La mention « Migration à vérifier » explique pourquoi un suivi reste en pause dans la vue globale, le volet de session et la barre d’état. Les commandes de reprise restent masquées tant qu’un conflit subsiste.
- Quand la liste contient aussi des pauses volontaires, le bouton de reprise indique le nombre de suivis disponibles. La commande laisse les autres suivis en attente.

## [1.0.42] - 2026-12-18

Version en préparation, non publiée.

- La migration reconnaît les deux formes de clé GitLab et distingue un groupe GitLab.com d’une instance du même nom. La simulation indique les doublons et les volumes avant et après conversion.
- Si une veille risque de prévenir deux fois la même session, la reprise reste bloquée. Après résolution du conflit, une nouvelle migration vérifie la destination et laisse la veille en pause jusqu’à votre demande.
- La restauration vérifie les empreintes enregistrées par la version ayant créé la sauvegarde. Les envois dont l’affectation ou la cible est devenue incertaine restent à examiner.

## [1.0.41] - 2026-12-18

Version en préparation, non publiée.

- Une réponse reçue sur GitHub ou GitLab avant votre propre commentaire peut de nouveau réveiller le bon agent. Une note personnelle isolée reste silencieuse.
- Si seul le titre change après traitement, la session du projet reçoit l’information sans redémarrage de l’agent dédié. Un arrêt manuel reste prioritaire.
- Les sondages tiennent compte des comptes de robot identifiés par la forge. Le mode observation, la mise en pause et un changement de cible pendant le regroupement des réponses empêchent leur envoi.

## [1.0.40] - 2026-12-18

Version en préparation, non publiée.

- Si le disque est plein, le suivi indique en français comment rétablir l’enregistrement. Les diagnostics de stockage et de connexion masquent les chemins des fichiers et les réponses techniques des serveurs.
- Le panneau et les outils protègent aussi les anciens diagnostics reconnaissables lors de la lecture de l’état courant ou de sa sauvegarde. Les titres des tickets restent intacts.
- L’onglet Décisions conserve la trace de la panne après la reprise du suivi. Deux sauvegardes du même sondage ne doublent plus le décompte.

## [1.0.39] - 2026-12-18

Version en préparation, non publiée.

- Répéter la même commande d’acquittement ne republie plus le commentaire, même en l’absence de première notification. Une réponse arrivée depuis le premier acquittement reste à traiter.
- En cas d’échec local après un envoi confirmé, la reprise conserve la position de la réponse initiale. Un nouvel acquittement reste possible après livraison de la version suivante.
- Le contrat JSON précise quand la commande signale la publication d’un commentaire.

## [1.0.38] - 2026-12-18

Version en préparation, non publiée.

- Deux sessions qui suivent le même ticket peuvent relancer leurs envois séparément. Chaque session reçoit ses propres résultats et ne peut plus clôturer le travail de l’autre par acquittement.
- La reprise d’une session dédiée ne déclenche aucun acquittement sur la forge. En cas d’échec, le message d’erreur ne contient plus la boîte d’envoi.
- Une relance pendant la pause d’une veille conserve la demande en attente. Quand une autre tentative a repris le travail, une réponse tardive de la première tentative ne modifie plus le bilan.

## [1.0.37] - 2026-12-18

Version en préparation, non publiée.

- Sur GitLab, la fin de la liste des pipelines enfants ne relance plus prématurément la vérification des tâches des pipelines principaux. Le suivi conserve la progression de chaque liste séparément. Si une liste reste indisponible, les changements de l’autre restent surveillés.

## [1.0.36] - 2026-12-18

Version en préparation, non publiée.

- La reprise d’une première lecture interrompue conserve les nouvelles réponses et les modifications réparties sur plusieurs pages. Le déplacement d’un ancien commentaire après une suppression ne déclenche plus de fausse création lorsque sa date permet de le reconnaître.
- Sur GitLab, lorsqu’une réponse fait remonter un ancien ticket ou une demande de fusion pendant le premier inventaire, le suivi distingue les nouvelles notes de l’historique.
- Le suivi des tâches de CI tient compte de leur démarrage et de leur fin. Il repère ainsi un échec récent sur GitHub même si la tâche a été créée avant les 2 000 dernières tâches conservées.

## [1.0.35] - 2026-12-18

Version en préparation, non publiée.

- Une liste dont les guillemets sont incomplets affiche l’erreur sous le champ concerné. Le champ conserve son aide et signale son état aux outils d’accessibilité.
- La commande Corriger de la barre d’enregistrement ramène au premier filtre en erreur, même après avoir replié le groupe. Une erreur dans les détails de l’exemple bloque uniquement la simulation.

## [1.0.34] - 2026-12-18

Version en préparation, non publiée.

- La modification des listes de filtres conserve les virgules et les guillemets dans les noms. Une saisie incomplète bloque la simulation et l’enregistrement.
- Les filtres distinguent le créateur du ticket et la personne qui le modifie. Les approbations individuelles de GitLab sont également reconnues en simulation.
- Les filtres de brouillons, de robots et de comptes prennent en compte les versions GitHub, les relances de CI et les comptes de pipeline GitLab. Une adresse électronique ne déclenche plus de mention.

## [1.0.33] - 2026-12-18

Version en préparation, non publiée.

- La fiche du suivi et l’infobulle distinguent le délai minimal lié au quota, le temps restant et la prochaine vérification automatique estimée. Un délai écoulé n’est plus présenté comme une attente en cours.
- Le serveur et le panneau conservent le comportement de la commande **Vérifier maintenant**. Elle demande une lecture immédiate qui peut recevoir une nouvelle limitation de la forge.

## [1.0.32] - 2026-12-18

Version en préparation, non publiée.

- Si un ticket passe sur une page déjà lue, la collecte revérifie la période avant de réduire la fenêtre de recherche. Le suivi de dépôt indique que la relecture est en attente. Un quota temporaire ne doit plus suggérer de modifier les droits du compte.
- Les veilles de contributions parcourent les listes de PR GitHub et de MR GitLab au-delà de la première tranche. Une page en panne ou une liste de plusieurs pages ne suffit plus à effacer le repère d’une conversation.
- Quand la fenêtre récente ne rejoint plus le dernier commentaire traité, le suivi recherche les premiers commentaires manquants avant de poursuivre. Une panne ou un quota rencontré pendant cette lecture ne vaut pas acquittement. Une lecture interrompue ne signale plus une discussion inchangée.

## [1.0.31] - 2026-12-18

Version en préparation, non publiée.

- Avec un relais compatible, le plugin peut récupérer un événement entre deux relevés ordinaires. En l’absence de nouveauté, la vérification ne sollicite aucune forge.
- Les sondes identiques sont regroupées. Le plugin limite les collectes anticipées et respecte les pauses, les quotas, les droits et les changements de connexion.
- Les horaires et les limites modifiés par une autre instance sont revérifiés avant la remise au panneau ou à la session.

## [1.0.30] - 2026-12-18

Version en préparation, non publiée.

- Après la création d’un suivi, le champ qui reprend le focus reste visible pendant la confirmation de DSH. Si vous avez déjà déplacé le focus, le panneau conserve votre position.
- Le diagnostic des accès porte maintenant le nom du dépôt vérifié dans l’arbre d’accessibilité.

## [1.0.29] - 2026-12-18

Version en préparation, non publiée.

- La réception et la remise au panneau sont datées après la réponse de la forge. Une collecte lente ne raccourcit plus le délai de regroupement.
- Les heures actives et les résumés quotidiens sont contrôlés après la collecte, puis de nouveau après la recherche de la session. Si le créneau se ferme, la notification reste en attente.
- Les plafonds de réveil tiennent compte de l’heure de remise à la session. Le suivi conserve la borne de départ des périodes à vérifier, même après un sondage lent.

## [1.0.28] - 2026-12-18

Version en préparation, non publiée.

- La vue d’ensemble et `watch_status` conservent les périodes à vérifier, même après un sondage réussi. Le filtre compte les suivis concernés. Dépliez le détail pour comparer les dates avec l’historique de la forge.
- Quand le relais a purgé une partie des événements, le plugin vérifie ses bornes et tente de récupérer les événements conservés. Un changement de journal identifié bloque la reprise. Mettez à jour le relais et rechargez le plugin.
- Le suivi de CI garde en priorité les incidents ouverts. Une comparaison de fichiers abandonnée ou la perte d’un incident ouvert laisse une trace dans le détail du suivi.

## [1.0.27] - 2026-12-18

Version en préparation, non publiée.

- Le relais partagé GitLab ignore les tickets et éléments de travail confidentiels ou sans visibilité explicite avant toute écriture. Le compte du sondage conserve ses droits de lecture propres.
- Les anciens tickets du relais sans preuve de visibilité restent masqués et la période concernée est signalée. Les positions des autres notifications sont conservées. Mettez à jour le relais et le plugin. Les copies déjà transmises ne sont pas effacées.

## [1.0.26] - 2026-12-18

Version en préparation, non publiée.

- La vue d’ensemble et `watch_status` détaillent les sources du dernier sondage. Les alertes inaccessibles se distinguent des tickets qui continuent à être lus.
- Un retrait de droits pendant une réponse du panneau masque les titres concernés. Après une baisse des droits, les tickets et demandes de fusion attendent une relecture valide avant de réapparaître.
- Les listes de sécurité et d’audit repartent de la première page après un refus ou une réponse invalide. Une page répétée ou mal numérotée ne suffit plus à rétablir les accès.

## [1.0.25] - 2026-12-18

Version en préparation, non publiée.

- Les erreurs des API GitHub et GitLab donnent une explication en français sans recopier la réponse distante. Les refus d’accès, les quotas et les pannes de service ont chacun une indication dans les réglages GitLab.
- Une vérification GitLab terminée après un changement de jeton ne peut plus rétablir l’ancien compte. Les autorisations GitHub sont revérifiées après modification des identifiants.
- Le masquage protège aussi les clés privées PEM et PGP incomplètes, y compris dans le module de contrôle fourni avec le plugin.

## [1.0.24] - 2026-12-18

Version en préparation, non publiée.

- Un résumé quotidien vérifie ensemble les accès nécessaires à son envoi. Si ces lectures épuisent le quota, les autres sources reprennent au tour suivant. Une session libérée ne reste plus indiquée comme occupée quand le résumé attend ses autorisations.
- Les alertes du panneau restent visibles après vérification des droits, même pour une surveillance étendue sans CI.
- Une ancienne surveillance sans compte vérifié peut continuer à lire les tickets ordinaires. Les sources de sécurité et le journal d’audit attendent la vérification du compte. Les anciennes alertes sans identité restent isolées, y compris après restauration.

## [1.0.23] - 2026-12-18

Version en préparation, non publiée.

- La surveillance du projet interroge les listes d’alertes GitHub pour le code, les dépendances et les secrets. Sur GitLab, elle peut suivre les vulnérabilités et les actions du journal d’audit du projet.
- Un simple accès au dépôt ne suffit plus à recevoir les événements de sécurité du relais partagé. Le relais écarte les nouvelles alertes sensibles avant écriture. Les anciennes notifications génériques sont masquées.
- Les sources protégées requièrent une lecture autorisée au cours du sondage. Si les droits changent ou si le quota est épuisé, la remise attend une nouvelle vérification.

## [1.0.22] - 2026-12-18

Version en préparation, non publiée.

- La famille **Autres activités du dépôt** surveille les paramètres visibles sur GitHub et GitLab. Le filtre `settings` permet de limiter les notifications à ces changements.
- La première lecture de chaque paramètre reste silencieuse. Les notifications nomment les réglages sans recopier la description, le site ou les valeurs du projet.
- Sur GitHub, le relais rapproche les changements détaillés du dépôt avec les relevés. Un changement de visibilité publique peut également apparaître dans le journal de la forge.

## [1.0.21] - 2026-12-18

Version en préparation, non publiée.

- Un refus de lecture sur un flux de dépôt suspend les alertes concernées, y compris celles du relais. Le panneau et les outils masquent les notifications et les décisions correspondantes jusqu’au retour des droits.
- La file conserve les alertes en cas de refus, même si elle est pleine ou qu’une lecture concurrente modifie le journal. Le résumé quotidien reste groupé.
- Si GitHub ou GitLab demande de différer la vérification du compte, le sondage automatique attend le délai communiqué sans demander une reconnexion injustifiée.

## [1.0.20] - 2026-12-18

Version en préparation, non publiée.

- La surveillance des autres activités du dépôt distingue les protections de branches (`branchProtection`), les protections de tags GitLab (`tagProtection`) et les ensembles de règles GitHub (`ruleset`).
- Les alertes séparent les changements de droits des nouveaux commits. Un relevé incomplet ou la perte de visibilité d’une règle ne confirme aucune suppression.
- Le sondage partage les requêtes supplémentaires entre les tâches de CI et les autres files longues pour continuer à traiter les revues. La réception des modifications GitHub tient compte des révisions arrivées dans le désordre.

## [1.0.19] - 2026-12-18

Version en préparation, non publiée.

- La règle de type `wiki` distingue les pages créées et modifiées sur GitHub, même si plusieurs pages partagent un commit. Une livraison invalide reste à reprendre sans bloquer les autres.
- Sur GitLab, la surveillance repère les éditions du texte sans conserver le corps des pages. Deux inventaires complets permettent de signaler une page devenue invisible. Seul un événement explicite confirme sa suppression.
- Le relais et le sondage rapprochent leurs observations par page afin de limiter les notifications en double. Les [sources et limites des wikis](docs/flux-depot.fr.md#pages-du-wiki) précisent la portée de chaque signal.

## [1.0.18] - 2026-12-18

Version en préparation, non publiée.

- La surveillance des autres activités du dépôt compare désormais les accès visibles sur GitHub et GitLab. Une règle de type `member` peut suivre les arrivées et les changements de droits.
- Une absence doit être constatée sur deux listes complètes avant de signaler qu’un membre est devenu invisible. Seul un retrait explicite de la forge est annoncé comme tel.
- Les annonces GitHub du relais, du journal et de la liste des collaborateurs sont rapprochées par compte et par changement. Un compte concerné par une décision ne désigne pas son auteur.
- Recharger le serveur DSH des deux profils et mettre à jour le relais pour activer cette collecte. Le budget de douze requêtes par passage reste inchangé.

## [1.0.17] - 2026-12-18

Version en préparation, non publiée.

- Une règle limitée aux paquets GitHub vérifie le dépôt avant de consulter le relais. Deux versions publiées au même instant sont distinguées. Une copie de la même publication ne déclenche pas une seconde notification.
- Le registre GitLab est lu en commençant par les paquets récents, y compris les paquets sans version. Le journal et les notifications précisent le numéro de version ou, à défaut, un identifiant.
- Le relais donne un titre français aux événements du wiki, aux protections de branche et aux changements de membres. Mettre à jour le relais et recharger le serveur DSH pour activer le nouveau traitement.

## [1.0.16] - 2026-12-18

Version en préparation, non publiée.

- Les deux outils de statut refusent une lecture sans session DSH vérifiée. Le nom de l’instance distingue les demandes GitLab homonymes.
- Les réponses longues se consultent par pages. Les petites réponses conservent leur format. Une page ne peut être reprise ni dans une autre session ni après un changement de cible.
- Les objectifs et diagnostics sont expurgés avant le découpage. Le serveur vérifie la taille du résultat rendu, y compris les caractères Unicode et les textes masqués.
- Le rechargement du plugin active ces lectures et invalide les anciens curseurs. Aucun nouveau sondage, réveil ou changement du journal n’est nécessaire.

## [1.0.15] - 2026-12-18

Version en préparation, non publiée.

- La surveillance des commentaires distingue une indisponibilité, un retour et une suppression explicitement signalée. Elle compare deux listes complètes avant de signaler une absence.
- Le serveur interrompt cette comparaison si le projet devient invérifiable. Le rechargement du plugin active ces contrôles sans ajouter de minuterie.
- Les notes GitLab doivent correspondre à leur projet et à leur ticket ou demande de fusion. Un champ de résolution manquant ne rouvre aucun fil.
- Le relais sépare les discussions GitHub de leurs réponses et garde le lien vers le fil résolu ou rouvert.

## [1.0.14] - 2026-12-18

Version en préparation, non publiée.

- La famille « Versions et déploiements » observe les environnements GitHub et GitLab. Une disparition doit être confirmée par deux inventaires complets avant toute notification.
- Les statuts GitHub héritent de la branche et de la révision du déploiement. Le créateur du statut et le lien du journal sont pris en compte.
- Les livraisons GitLab rapprochent le relais et le sondage malgré les révisions abrégées. Deux échecs séparés par une reprise restent distincts.
- Une panne en cours de pagination laisse passer les nouveaux déploiements et statuts de la première page.

## [1.0.13] - 2026-12-18

Version en préparation, non publiée.

- La CI GitHub lit les vérifications externes et les statuts des derniers commits des branches sélectionnées, y compris sans pipeline Actions. Le suivi indique les limites de cette couverture.
- Deux contrôles de nature différente restent distincts même si leurs numéros coïncident. Le relais et le sondage rapprochent leurs observations. Une tâche Actions conserve son propre suivi.
- Le préréglage des échecs et rétablissements de pipeline garde son budget de lecture.

## [1.0.12] - 2026-12-18

Version en préparation, non publiée.

- Le volet de session permet de partager l’état d’un suivi entre Desktop et Web sur le même Mac. Chaque autorisation et chaque retrait demandent une vérification puis une confirmation.
- La session de lecture voit le dépôt et son état sans ajouter de surveillance ni de réveil. Les informations partagées sont masquées en cas d’erreur de lecture.
- Après l’ajout d’un suivi de dépôt, le formulaire reste sur ce type de suivi et revient au choix de la prochaine cible.

## [1.0.11] - 2026-12-18

Version en préparation, non publiée.

- La nouvelle réaction « Afficher dans le panneau » conserve les notifications à lire sans réveiller la session. Le passage à un autre mode ne déclenche aucun réveil pour une ancienne alerte du panneau.
- Marquer une ou plusieurs notifications comme lues agit seulement dans le profil propriétaire. Les nouvelles arrivées restent visibles.
- La confirmation d’ajout précise le dépôt concerné et disparaît quand on change de cible. Le journal est plus lisible en thème clair.

## [1.0.10] - 2026-12-18

Version en préparation, non publiée.

- Les diagnostics et les traces respectent la session sélectionnée et les délégations. Les éléments sans destination restent dans la vue globale.
- Un sélecteur de session vide ou répété est refusé pour éviter de présenter les données du profil entier.
- Un changement de compte suspend la vue partagée et invalide les anciennes confirmations.
- Une alerte en attente est conservée si le dépôt ne peut plus être identifié. Un changement de connexion en cours de collecte suspend le sondage et la remise à la session.

## [1.0.9] - 2026-12-18

Version en préparation, non publiée.

- La création d’une veille de dépôt montre le compte, le projet et les droits observés avant l’enregistrement. La vérification est aussi disponible lors d’une modification.
- La simulation distingue une réussite isolée du retour au vert après un incident. Les modèles de conversations, de revues et de versions proposent chacun deux exemples à comparer.
- Lorsque le quota se renouvelle par petites quantités, la veille reprend les autres sources sans laisser les tâches de CI monopoliser les lectures. Elle conserve les tentatives antérieures dont la lecture a été différée.
- Le panneau précise les commandes de suivi en français et écarte les résultats de réveil périmés.

## [1.0.8] - 2026-12-18

Version en préparation, non publiée.

- La veille de dépôt compare les branches et les tags GitHub et GitLab même lorsque le journal omet un envoi. Un filtre de chemin tient compte des renommages entre deux commits.
- La veille GitHub recherche les tentatives intermédiaires après une relance. Les deux forges peuvent retrouver le lien d’une tâche défaillante déjà observée avant la fin du pipeline.
- Sur GitLab, une approbation ou un retrait individuel reçu par le relais et par sondage ne déclenche qu’une seule alerte.

## [1.0.7] - 2026-12-18

- Les veilles GitHub et GitLab reconnaissent le compte par son identifiant sur la forge. Un changement de compte suspend la collecte et les actions concernées. Les droits estimés restent distincts des autorisations effectives.
- Une session peut consulter sur demande la santé d’une veille de l’autre profil. Le partage local se confirme et se révoque sans copier les messages ni créer une seconde veille.
- Le rattrapage des listes de tâches et de revues alterne les changements récents et les lectures en attente pour avancer aussi sur les gros dépôts.

## [1.0.6] - 2026-12-18

Version en préparation, non publiée.

- Un flux ignoré faute de quota ou de budget reste partiel. La date de dernière lecture complète reste inchangée.
- Les acquittements et les opérations sur un dépôt GitHub ou GitLab vérifient son état avant écriture. Un projet archivé reste consultable.
- La surveillance de dépôt et le relais écartent les notes GitLab marquées internes, confidentielles ou automatiques. Une suppression et une approbation retirée restent visibles même si la date de modification n’a pas changé.
- Les conflits de fusion GitLab, les erreurs de statut GitHub et les échecs de déploiement sont mieux identifiés. Le résumé des familles de surveillance est en français dans les outils de session.

## [1.0.5] - 2026-12-17

Version en préparation, non publiée.

- Si le chemin d’un projet GitHub ou GitLab est réattribué, la veille refuse de suivre le nouveau projet dès le premier sondage. Les veilles de tickets et de contributions vérifient également leur cible avant chaque lecture de contenu.
- Un échec de pipeline exclu par la règle, observé sans notification ou repris discrètement ne déclenche plus de notification de rétablissement isolée. Un incident déjà signalé conserve son retour au vert.

## [1.0.4] - 2026-12-17

Version en préparation, non publiée.

- Les diagnostics de session et d’envoi sont en français. Le traitement des écritures concurrentes utilise le code du conflit, indépendamment du message affiché. Une seule alerte signale la modification concurrente dans le formulaire.

- Les événements de tickets, de commentaires et de contributions ne reviennent plus comme activité générale après exclusion. Les notes de commit publiques fournies par le journal GitLab sont rapprochées du relais.
- Le formulaire distingue les projets homonymes de GitLab.com et des instances privées. Après un conflit, il permet de recharger la règle en confirmant le remplacement de la saisie.
- Le suivi accepte les priorités, les noms de tâches, les étapes de CI et les exceptions nominatives pour les robots. Il distingue les envois forcés lorsque la forge l’indique.
- Une commande locale permet de rapprocher un envoi interrompu après vérification de son reçu. Elle simule le résultat avant toute écriture.

## [1.0.3] - 2026-12-17

Version en préparation, non publiée.

- L’acquittement contrôle à nouveau le projet et la veille avant chaque écriture. Un groupe de GitLab.com portant le nom d’une instance configurée garde sa propre identité.
- Les notifications rapprochent les échecs et les rétablissements reçus par l’API et par le relais. Les chemins fournis après une première lecture incomplète peuvent déclencher la règle une seule fois.
- La boîte de réception attend un verrou occupé sans figer la session. Le contrôle Windows relit les droits des fichiers même si le lanceur utilise une autre version de PowerShell.
- Le texte externe est aussi masqué dans les messages destinés à une session dédiée. Le formulaire précise les valeurs par défaut et ferme la notification précédente lors d’un changement de vue.

## [1.0.2] - 2026-12-17

Version en préparation, non publiée.

- Le type de suivi reste fixe en édition. Deux fenêtres ne peuvent plus remplacer silencieusement les modifications de la même règle. Le panneau précise le prochain passage et les limites de la simulation.
- Le plafond horaire d’une session tient compte des notifications des autres dépôts et des anciennes dates de livraison. Les notifications différées restent en attente.
- Les fenêtres de collecte et la détection des doublons préservent les réapparitions d’une même branche, les premières revues et les tâches de pipelines sur les dépôts actifs.
- Le rechargement du serveur libère le premier sondage, les intervalles et les routes de l’instance précédente, y compris sur un hôte sans panneau.

## [1.0.1] - 2026-12-17

Version en préparation, non publiée.

- Une vérification manuelle juste après la création remplace la première lecture programmée. Les vérifications périodiques continuent ensuite.
- Un commentaire modifié puis rétabli est reconnu comme une nouvelle édition. Le journal rapproche les versions reçues par notification et par interrogation de la forge, y compris si une source arrondit les dates à la seconde.
- Les réglages d’une surveillance de dépôt peuvent être dupliqués ou copiés en JSON. La reprise discrète conserve les changements antérieurs dans le journal. Le panneau s’adapte aux très petites largeurs après agrandissement du texte.
- Sur GitHub et GitLab, la veille détecte une tâche modifiée pendant la première lecture des pipelines, même quand son pipeline conserve le même état. Elle distingue les listes à découvrir des listes à relire. Une date manquante peut empêcher de dater une transition et laisse la couverture partielle.
- Le panneau tient compte de la connexion de `gh`. Une veille GitLab seule ne propose plus de connecter GitHub. Adaptation de la [contribution nº 221 de MYCF711](https://github.com/MYCF711/dsh-session-superagent/pull/221).
- Une session enregistrée peut recevoir sa prochaine notification après déchargement. SuperAgent vérifie le stockage actif de DSH et diffère la reprise jusqu’à la livraison. L’observation reste sans réveil. Adaptation des contributions de MYCF711 [nº 207](https://github.com/MYCF711/dsh-session-superagent/pull/207), [nº 215](https://github.com/MYCF711/dsh-session-superagent/pull/215), [nº 225](https://github.com/MYCF711/dsh-session-superagent/pull/225) et [nº 227](https://github.com/MYCF711/dsh-session-superagent/pull/227).

## [1.0.0] - 2026-12-17

Version de recette locale, non publiée.

- La nouvelle surveillance du dépôt suit sept familles. Le modèle d’incident signale un échec puis le rétablissement de la branche choisie. Le journal distingue la collecte partielle de l’absence de changement.
- Le formulaire permet de choisir le dépôt, les activités, les filtres et la réaction, puis de simuler la règle sans envoyer de message.
- L’outil `gitlab` lit les tickets, les demandes de fusion, les conversations et les pipelines. Les commentaires et les étiquettes demandent une confirmation explicite.
- L’interface, les outils, les notifications et les réglages utilisent le français par défaut. Les identifiants d’intégration restent stables.
- La cible d’une action comprend désormais la forge et l’instance. Les actions ambiguës sont refusées avant envoi. Le profil Web utilise son propre état. Desktop conserve l’état historique.
- Les dates et les pluriels français reprennent la contribution de dabou-dsh-superagent dans la [PR nº 204](https://github.com/franckbouda/dsh-session-superagent/pull/204), avec ses tests et la conservation de la variante régionale du navigateur.
- La recherche de mises à jour du dépôt d’origine distingue l’absence de changement, les apports à examiner et les erreurs de collecte.

## [0.0.29] - 2026-12-16

Lot UI : 19 issues reprises (#88–#159, #191) + francisation des lignes signalées par l'opérateur

- **#182** (merge `1cf4f39`) : #156–#159 + #191 — formulaire de suivi, groupe radio visible en périmètre session (classe dédiée `dt-choice-segment` hors de la liste masquée, état sélectionné `aria-checked`), aide étroite, état « gh non connecté » ; régressions dédiées (visibilité en périmètre session, style de sélection, source pinnée).
- **#184** (merge `c83bd9c`) : #149–#155 — onglets étroits (arène `.dt-tabs-arena` 480 px), état annoncé du volet, confirmation des actions destructrices (nomme dépôt/type/session), routage modulaire stop/resume.
- **#188** (merge `d158b03`) : #129–#148 — titres de forge, recherche « Salles », 390 px, gh non connecté, sérialisation d'aperçus honnête (`data-scope`, `id`, `aria-*`), largeur réelle des cadres de session.
- **#190** (merge `38ca0cd`) : #88–#116 — conflit brouillon local/serveur avec choix explicite, focus de retour dans le volet de session, édition champ par champ des filtres, sélecteur compact du volet de session (`.dt-session-nav`).
- **Francisation des lignes signalées par l'opérateur** (290 commentaires de ligne du 12 décembre) : commentaires chinois et libellés de banc traduits sur les quatre branches ; côtés zh des paires bilingues et données comparées au rendu zh conservés avec raison documentée ; marqueurs du test de garde PORTED_CSS réalignés sur le français.
- Deux conflits sémantiques invisibles à git, détectés par la suite puis résolus et documentés : test #145 adapté à la suppression de la délégation SegmentedControl (issue 157) ; compteur de cadres du volet de session #129 porté de 6 à 10 (scénarios fusionnés).
- compteur de tests : **1970** (1968 réussis, 2 ignorés).
## [0.0.28] - 2026-12-13

Compatibilité DSH 0.3.0-rc.1 — la plage `engines.dsh` accepte enfin l'hôte en cours

- **DSH 0.3.0-rc.1** : `engines.dsh` passe de `>=0.2.2-rc.1 <0.3.0-rc.1` (qui rejetait 0.3.0-rc.1 lui-même : la borne `<` est exclusive) à `>=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`. L'hôte 0.3.0-rc.1 est déclaré supporté dans les deux modes semver (défaut et `includePrerelease`) ; les 0.2.x déjà couverts le restent ; les 0.3.0-alpha.x antérieurs à rc.1 et les 0.4.x non vérifiés restent exclus. Reproduit avant correctif : `dsh plugin add` refusait le paquet avec « incompatible with dsh 0.3.0-rc.1 » et restaurait le profil ; après correctif, la composition accepte le bundle sur le runtime 0.3.0-rc.1.
- **Porte semver** : `test/dsh-engines.test.mjs` aligné sur la nouvelle plage — 0.3.0-rc.1, 0.3.0 et 0.3.99 supportés ; 0.3.0-alpha.x et 0.4.x exclus ; la dernière assertion verrouille l'hôte courant (0.3.0-rc.1) en mode par défaut.
- **React 19** : `ui-host-primitives.js` lit le ref du déclencheur depuis `props.ref` (contrat React 19, où le ref est une prop ordinaire) avec repli `element.ref` (React 18). La copie inline de `client.js` utilisait déjà le contrat `forwardRef` conforme et reste inchangée.
- **`watch_doctor`** : la plage affichée et évaluée est lue sur place dans le `package.json` installé (plus de constante recopiée à la main — elle avait dérivé), et le contrôle accepte désormais les deux intervalles de la déclaration (`>=A <B || >=C <D`).
- tests : 1907 inchangés — la porte engines, rouge avec la plage intermédiaire, repasse au vert ; aucun test ajouté ni supprimé.

## [0.0.27] - 2026-12-13

Lot robustesse #35 (partiel) + traduction des tests (lots 1–7 du chantier #164)

- **#35 (partiel)** : la troncature des fenêtres de commentaires (`commentsTruncated`) et de reviews (`reviewsTruncated`, dérivée de `pageInfo.hasPreviousPage`) est désormais consommée — un round partiel n'est jamais déclaré complet (« conserver les positions pendant ce cycle »), les curseurs de PR sont préservés ; les étapes 3 (pagination réelle) et 4 (coût GraphQL) restent reportées, raisons documentées dans la PR et l'issue (contrat de requête verrouillé, `gh` non authentifié sur cette machine). PR #189 (merge `970eb11`).
- **Traduction des tests** (chantier #164, lots 1–7 sur 9) : #171 réveils (PR #192), #169 forges GitLab/Gitee (#193), #172 panneau client (#194), #174 hub sessions (#195), #168 forges GitHub (#196), #173 UI orbit/l84 (#198), #170 runtime modulaire (#199) — **1076 emplacements `test()` au recomptage AST par lot**, traduits zh/en → fr ; aucun texte produit touché (instantanés `render-panel-copy` et manifeste i18n inchangés) ; conventions consignées : recount AST complet, apostrophes U+2019, préservation des blocs déjà français, alignement des `--test-name-pattern` (porte de régression), citations des marqueurs non traduits.
- compteur de tests : **1907 inchangé** (traduction sans ajout ni suppression de test).

## [0.0.26] - 2026-12-12

Lot watch/forge — réveils et identité d'événements (#94 #58 #95 #33)

- **#94** : l'arrêt manuel d'un ticket inline est évalué **avant** la composition du réveil — `filterHumanStoppedThreads` filtre le lot sur la condition sémantique du routage de salle (actif + `ended` + `human-stop`) ; lot mixte → uniquement les éligibles ; curseur committé seulement pour les items réellement réveillés ; une reprise explicite rend le ticket à nouveau éligible sans migration. PR #183 (merge `6a9aac9`).
- **#58** : une réponse GraphQL portant `errors` n'est jamais déclarée comme liste complète (`hasNextPage || partial`) — la branche existante « conserver les positions pendant ce cycle » préserve les curseurs de PR ; aucun réveil historique au retour de l'API. PR #185 (merge `4f48dfa`).
- **#95** : le curseur sémantique est posé sur les items **avant** livraison ; l'id outbox et la clé de file inline en dérivent ; le rapport est honnêtement `duplicate` quand aucun message nouveau n'est créé. PR #186 (merge `4db7acf`).
- **#33** : détection des approbateurs GitLab par **identité d'auteur** (clés normalisées, delta sur l'ensemble vu, 4e segment optionnel du curseur ; l'ensemble n'avance qu'après livraison réussie) ; une rotation à nombre constant devient visible, une réapprobation par la même personne reste silencieuse. PR #187 (merge `9f432c0`).
- tests : +17 cas de régression sur le lot (1886 → 1903).
- compteur de tests : 1903 (1901 réussis + 2 ignorés).

## [0.0.25] - 2026-12-11

Cycle de vie du traitement des tickets — persistance et reprise (lot #93 #90 #89 #91)

- **#93** : le commutateur de pause des tickets ne confirme plus que ce qui est persisté — sur répertoire d'état non inscriptible, `pause-processing`/`resume-processing` répondent **409 `state_write_failed`** au lieu d'un 200 trompeur (même contrat que #44 et la route draft). PR #178 (merge `3b3130c`).
- **#90** : la reprise déclenche elle-même le flush de l'outbox worker — **après persistance** (#93) — et rapporte le settled (`flushed: N`, `flushError` en échec partiel) ; les messages mis en file pendant la pause sont livrés sans `POST /outbox` explicite. Idempotent par construction. PR #179 (merge `f787a2a`).
- **#89** : l'identifiant d'envoi de la reprise worker dérive du même événement que le routage (`body.eventId`, ou `resumeCount` post-routage à défaut) — deux requêtes identiques produisent **un seul message** (`duplicate: true` + `receipt`) ; une reprise légitime avec nouvel eventId reste livrable. PR #180 (merge `41e087f`).
- **#91** : le flush de session ne désactive plus la récupération des baux — `recover()` accepte un filtre `ticketId` optionnel : seuls les baux expirés des tickets autorisés sont récupérés (bail encore actif intact, autres sessions intactes). PR #181 (merge `07a98ce`).
- tests : +6 cas de régression sur le lot (modular-routes, outbox, modular-outbox-host) ; sonde de triage #91 rejouée sur le clone corrigé (envoi unique, pas de doublon).
- compteur de tests : 1886 (1884 réussis + 2 ignorés).

## [0.0.24] - 2026-12-11

Correctifs post-audit + priorité de locale (#52)

- **#52** : la locale du panneau n'est plus écrasée par un « zh » implicite. `createModularRuntimeState` n'écrit plus de locale dans l'état persisté (le défaut du schéma, indissociable d'une configuration absente une fois cordis appliqué, épinglait « zh » dès le premier ticket du moteur) et `buildModularProjection` n'affirme « fr » que pour une préférence explicite de configuration ; la locale stockée n'est plus une source. Priorité documentée : **configuration explicite (« fr ») > locale hôte/navigateur > repli « zh »**. Côté client, seul un « fr » serveur explicite écrase la locale navigateur. 10 cas de régression dédiés (`test/issue-52-locale-priority.test.mjs`). PR #177 (merge `496374c`).
- **#96** : chaque acquittement réussi est persisté avant de continuer (`b077379`).
- **#99** : les changements d'issue sont préservés pendant le filtrage des commentaires propres (`df1ad56`).
- **#92** : un brouillon séparé par ticket est persisté (`2b543f4`).
- **#110** : les prompts worker en file sont liés à leur attribution (`b7f8b55`).
- **#112/#113** : la complétion worker est préservée à travers les changements de mode et les reprises (`12d289a`).
- **GitLab** : les curseurs de MR sont préservés après une lecture incomplète (`17b2138`).
- **#98** : la résolution de l'installation Chromium DSH est partagée entre les bancs (`5c4d555`).
- **#132** : un verrou VIVANT n'est plus repris sur l'âge seul (`a69a0ac`).
- **#130** : le workspace `dsh-gate` est lié au lieu d'être résolu depuis le registre (`6ab9c8b`).
- **i18n / tests** : suite #55 restaurée avec les régressions #131 (`659c98d`) ; suites dsh-gate et projections traduites en français — premier lot de #164 (`199fbce`) ; suivi des mises à jour npm et guides validés (`6274d03`) ; baseline i18n exigée (`2100bb0`).
- compteur de tests : 1881 (1879 réussis + 2 ignorés).

## [0.0.23] - 2026-12-10

Lot dsh-gate (issue #118) — un refus sémantique du modèle sans détail est honoré en mode bloquant

- **#118** : `semanticReview` (packages/dsh-gate/lib/semantic.js) calculait `ok` depuis `parsed.pass`, mais ne produisait des `hits` que depuis `parsed.issues`. Un modèle répondant `pass=false` avec une **liste d'issues vide** renvoyait donc `{ ok:false, hits:[] }` : comme le verdict global (`createGate().check()` comme la CLI dsh-gate) est calculé **sur les hits**, le refus était silencieusement avalé → `ok=true`. Désormais un refus sans issue détaillée produit un **diagnostic générique** (`semantic-refusal`) : refus conservé en mode `block` (exit 1), simple avertissement en mode `warn`.
- tests : packages/dsh-gate/test/semantic.test.mjs (+2 : refus sans issue → ok=false + diagnostic en block ; mode warn → ok=true + diagnostic) ; test/gates.test.mjs (+1 : createGate().check() conserve le refus).
- compteur de tests : 1833 (1832 réussis + 1 réservé Windows).
## [0.0.22] - 2026-12-10

Lot dsh-gate (issue #119) — la CLI signale une couche de configuration en JSON invalide

- **#119** : la CLI dsh-gate (`packages/dsh-gate/bin/gate.mjs`) ne vérifiait jamais les erreurs
  de couche retournées par `loadGateConfig` : un `.superagent/gates.json` projet en JSON invalide
  faisait charger une config de repli → la CLI sortait **0** avec `ok=true`, sans diagnostic.
  Désormais une couche **trouvée** (fichier présent) mais illisible ou en JSON invalide échoue en
  **2** (le code documenté) avec un diagnostic — propagé dans la sortie texte (stderr) ET la sortie
  JSON (`{ ok:false, code:2, error }`). Une couche **facultative absente** (gates.local.json, etc.)
  conserve son comportement normal.
- tests : test/gate-cli.test.mjs (+2 : JSON invalide → 2 en texte et JSON ; couches absentes → normal).
- compteur de tests : 1829 (1828 réussis + 1 réservé Windows).

## [0.0.21] - 2026-12-10

Lot autodiagnostic (issue #121) — détection d’un module d’exécution manquant dans le paquet

- **#121** : l’autodiagnostic du paquet (`bin/check.mjs`) ne vérifiait que l’**existence** de
  5 fichiers (`NEEDED`). Supprimer `lib/body.js` cassait l’import de `lib/index.js` (le plugin ne
  se monte plus) mais l’autodiagnostic sortait **0** en annonçant une installation complète.
  Désormais une vérification ①b effectue un **import réel** de `lib/index.js` (sans démarrer DSH) :
  si un module de la chaîne est absent ou cassé, l’autodiagnostic échoue (exit 1) et nomme le
  module. 2 entrées catalogue françaises ajoutées (server-copy.js). Tests :
  check-module.test.mjs (+2 : paquet complet + hôte éteint → 0 ; module manquant → 1) ; le
  compteur CLI de server-fr.test.mjs ajusté (2 → 3 OK, la vérif ①b ajoute une ligne OK).
- compteur de tests : 1825 (1824 réussis + 1 réservé Windows).

## [0.0.20] - 2026-12-10

Lot forges (issue #105) — approbations GitLab en échec : les notes (canal disponible) restent livrées

- **#105** : dans `pollPrOnce` (lib/index.js), quand la requête des **approbations** d’une MR
  GitLab échouait (503), le code faisait `continue` → **tout le MR était avalé**, y compris les
  notes déjà lues (200) : le cycle signalait `unchanged` et la note était ignorée. Désormais les
  deux canaux sont traités **indépendamment** : sur échec des approbations, `reviews` est vidé
  (le curseur `reviewId` est **conservé** — `max(seen.reviewId, latestReviewId([])) = seen.reviewId`),
  l’erreur est notée sans `bumpFailure`, et le MR **est traité quand même** → la note (canal
  disponible) est livrée. À la reprise (approbations 200), la nouvelle approbation est livrée
  sans re-livrer la note déjà vue (pas de double notification). Trois overrides deps
  (`listGitlabMrPs`/`fetchGitlabMrComments`/`fetchGitlabMrApprovals`) rendent les canaux
  mockables dans les tests. Tests : pr-followup.test.mjs (1 : note livrée malgré 503 + curseur
  conservé, pas de double notif, reprise sans re-livraison).
- compteur de tests : 1821 (1820 réussis + 1 réservé Windows).

## [0.0.19] - 2026-12-10

Lot forges (issue #104) — recherche de labels Gitee paginée fiable, partagée entre diagnostic et création :

- **#104** : `ensureGiteeLabel` (lib/gitee.js) lisait au maximum 5 pages (500 labels) puis
  créait **aveuglément** — un label en position 501+ était jugé « absent » → POST refusé par la
  forge (il existe déjà). Et `giteeLabels` (diagnostic doctor) ne lisait que la 1re page → faux
  « label absent » sur les dépôts à >100 labels. Désormais une recherche paginée **fiable et
  partagée** (`listGiteeAllLabels`, plafond 50 pages = 5000 labels, épuisement confirmé par page
  partielle) : `ensureGiteeLabel` ne crée **plus après une recherche incomplète**
  (`list-incomplete`), traite le 409 en succès idempotent, et `giteeLabels` expose `truncated`.
  Miroir du fix GitLab #37 déjà en place. Tests : gitee.test.mjs (5 : label en page 6, absence
  confirmée, interruption d une recherche, plafond → list-incomplete, giteeLabels truncated).
- compteur de tests : 1818 (1817 réussis + 1 réservé Windows).

## [0.0.18] - 2026-12-10

Lot veilles (issue #106) — prochaine plage de veille calculée à l'heure locale malgré le changement d'heure :

- **#106** : `msUntilActiveWindow` (lib/watch.js) calculait la prochaine ouverture par une
  différence de minutes naïve (`segment.start - curMin`) ajoutée en millisecondes réelles.
  Aux changements d'heure (printemps/hiver) cette différence ne correspond plus au temps réel :
  à 23h00 le 28 mars 2026 (Europe/Paris), une fenêtre 08h00-08h30 était reprogrammée à **09h00**
  locale le lendemain (la journée de 23h du passage à l'heure d'été décalait l'ouverture d'une
  heure → fenêtre entière ratée). Calcul désormais via l'arithmétique **Date locale**
  (`new Date(année, mois, jour ± 1, h, mi)`) : l'écart `target - now` est le temps réel
  jusqu'à HH:MM locale de la date cible, le DST étant normalisé par JS. Couvre heure d'été,
  heure d'hiver, fenêtre courte et fenêtre à cheval sur minuit. Tests : watch-active-hours-dst.test.mjs (4).
- compteur de tests : 1813 (1812 réussis + 1 réservé Windows).

## [0.0.17] - 2026-12-10

Lot veilles (issue #115) — préserver intervalSec à la mise à jour :

- **#115** : la route HTTP `POST /watch` calculait `intervalSec` depuis `body.intervalSec || 60`
  **sans distinguer création et mise à jour**. Une écriture portant un seul autre champ (comme le
  panneau qui ne renvoie que l'objectif modifié) omettant `intervalSec` le **réinitialisait à 60**,
  multipliant par dix la fréquence de poll. Le défaut (60) ne sintroduit plus quà la création ; à
  la mise à jour, `body.intervalSec` omis → **préserver** la valeur existante (`body.intervalSec
  !== undefined` détecte « fourni » vs « omis », une maj explicite à 30 reste respected). La réponse
  reflète désormais la valeur réellement persistée. Le tool `watch_start` préservait déjà.
- compteur de tests : 1803 (1802 réussis + 1 réservé Windows).

## [0.0.16] - 2026-12-10

Lot watch_doctor (issue #108) — avertissement « Issues désactivées » adaptatif au type de veille :

- **#108** : `repoStructureNote` (lib/gh-format.js) déclenchait l'avertissement « dépôt sans
  Issues → aucun élément à suivre » **quel que soit** le type de veille. Or cette option GitHub
  ne concerne que les issues — le suivi des **pull requests** passe par une requête distincte et
  n'est pas bloqué. `precheckRepo` prend désormais un `watchKind` ('issue' par défaut) passé
  aux 3 appels (Gitee/GitLab/GitHub) ; la route HTTP de création transmet `isPrWatch`. Pour une
  veille de PR, l'avertissement n'est plus déclenché (veille d'issues : inchangé ; `watchKind`
  absent : comportement antérieur). Tests : watch.test.mjs (1).
- compteur de tests : 1800 (1799 réussis + 1 réservé Windows).

## [0.0.15] - 2026-12-10

Lot watch_doctor (issue #102) — filtrer les veilles par forge avant la couverture GitHub :

- **#102** : `summarizeWatched` (lib/repo-scan.js) ne comptait que les veilles Gitee comme
  à exclure — une veille **GitLab** sur `owner/one` faisait donc croire le dépôt GitHub
  homonyme « déjà surveillé » et omissait son issue externe. Le scan watch_doctor
  (`gh api graphql`) est GitHub-spécifique : `summarizeWatched` exclut désormais Gitee
  **et GitLab**. Les anciennes veilles GitHub **sans champ provider** continuent de compter
  (compatibilité). Tests : repo-scan-quota.test.mjs (2).
- compteur de tests : 1799 (1798 réussis + 1 réservé Windows).

## [0.0.14] - 2026-12-10

Lot watch_doctor (issue #103) — séparer les dépôts hors quota des erreurs de scan :

- **#103** : `classifyRepoScan` réservait `failed` à **tout** dépôt sans données de scan —
  y compris ceux laissés **hors quota** (jamais interrogés, simple dépassement de limite),
  ce qui invitait à enquêter sur un appel qui n'a jamais eu lieu. Le nouvel argument
  `scanned` (le lot effectivement interrogé, `target`) permet de distinguer : un dépôt
  **interrogé en erreur** → `failed` ; un dépôt **hors quota** → exclu de `failed` (déjà
  compté par `truncated`). `scanned` omis → comportement antérieur (compatibilité).
- compteur de tests : 1797 (1796 réussis + 1 réservé Windows).

## [0.0.13] - 2026-12-10

Lot état/ETag (issues #111 + #109) :

- **#111** : l'ETag de `/state` est désormais **stable à état d'alerte constant**. L'âge
  relatif des tickets anciens (`sinceMs`/`reason` de `scanStaleTickets`, qui augmentent à chaque
  milliseconde) entrait dans l'empreinte → 200/200 au lieu de 200/304. Le nouvel helper
  `computeStateETag` fige l'empreinte sur l'état stable de l'alerte (ticketId/status/kind) :
  le hash ne bouge qu'au **franchissement du seuil** (transition d'alerte) ou sur une **vraie
  mutation**. Le corps servi garde `sinceMs`/`reason` pour l'affichage.
- **#109** : `readState` valide la **structure** avant `migrateState` — un `watchers.json`
  contenant `null` ou un tableau (JSON valide mais état invalide) était normalisé en état vide,
  masquant une sauvegarde valide ; il récupère désormais le `​.bak`. Et la **rotation** de
  `writeState` ne copie en `​.bak` que si la structure du principal est conforme (avant : seul
  `JSON.parse` était vérifié — `null`/`[]` écrasait la bonne sauvegarde).
- compteur de tests : 1794 (1793 réussis + 1 réservé Windows).

## [0.0.12] - 2026-12-10

Lot polling GitLab MR (issue #117) — lire la note la plus récente au-delà de 1000 :

- **#117** : `fetchGitlabMrComments` lit désormais les notes MR en **ordre descendant**
  (`sort=desc`, latest first). Auparavant `sort=asc` + un plafond de 10 pages (1000 notes) :
  au-delà de 1000 notes, la plus récente — celle qui déclenche le réveil — tombait au-delà
  du plafond et n'était jamais lue ; l'appelant voyait « unchanged » et la note était perdue.
  `desc` met les notes les plus récentes en page 1 ; la détection est indépendante de l'ordre
  (`pickNewComments` filtre par id, le watermark prend le max). Une page en échec → `ok:false`
  (le caller saute la MR et relit au cycle suivant — pas de perte silencieuse) ;
- compteur de tests : 1786 (1785 réussis + 1 réservé Windows).

## [0.0.11] - 2026-12-10

Lot polling (issue #101) — pagination des listes Gitee :

- **#101** : `listGiteeItems` pagine désormais les DEUX listes (issues + pulls) au-delà
  de la première page, borné par `maxPages` (défaut 5). Auparavant une seule page était
  lue + `truncated` dès qu'elle était pleine — un dépôt avec exactement `perPage` issues
  bloquait la veille « nouveaux commentaires uniquement » (page pleine → truncated à
  chaque cycle → watermark jamais avancé → les deux mêmes requêtes répétées sans
  progresser, aucune observation enregistrée). Désormais une page pleine ne signifie plus
  « tronqué » : on vérifie qu'il reste une page (19/20/21 issues couverts) ; échec d'une
  page intermédiaire → `truncated` (lot incomplet — le caller préserve le curseur, motif
  G3, renforcé par le watermark `lastConsumedAt` de #31) ;
- compteur de tests : 1784 (1783 réussis + 1 réservé Windows).

## [0.0.10] - 2026-12-10

Premier lot des constats d'audit (issue #137) :

- **#137** : la route commande outbox (`POST /session-superagent/outbox`) exige désormais un **corps JSON valide** — `readBody` accepte une option `requireBody` (un corps vide n'est plus dévié vers `{}`), et la route refuse `400 invalid_body` sur corps absent ou non-objet (tableau). Auparavant un corps vide était accepté (default `{}`) puis flushé aveuglément. Les autres routes (`requireBody` défaut `false`) sont inchangées ;
- compteur de tests : 1782 (1781 réussis + 1 réservé Windows).

## [0.0.9] - 2026-12-10

Lot polling (issues #27, #31) — pagination et watermark du sondage :

- **#27** : les issues GitHub sont paginées avant de valider un cycle de veille — `parseGhInclude` expose `nextPage` (en-tête Link rel="next") ; `paginateGhIssues` (fonction testable, `runPage` injectable) boucle jusqu'à 3 pages et fusionne les corps ; `per_page` 20 → 100 (plafond de l'endpoint) ; lot incomplet (échec d'une page ou borne atteinte avec lien suivant) → `deferReason='truncated'`, ETag et curseurs préservés (motif G3), relecture au cycle suivant. Auparavant une rafale > 20 (ou des PR intercalées) rendait les issues page 2+ invisibles et l'ETag validait un lot partiel ;
- **#31** : Gitee et GitLab distinguent l'horodatage de **tentative** (`lastPoll`, affichage/santé) du watermark **consommé** (`lastConsumedAt`, avancé uniquement sur lot complet ok && !truncated) ; `sinceIso` dérive de `lastConsumedAt` (repli `lastPoll` — migration transparente) ; `lastConsumedAt` persisté (`POLL_RESULT_FIELDS`). Auparavant `lastPoll` avançait inconditionnellement — une panne > recouvrement faisait glisser la fenêtre et perdre les événements, et la troncature contredisait son commentaire « ne pas avancer leposition de lecture » ;
- compteur de tests : 1781 (1780 réussis + 1 réservé Windows).

## [0.0.8] - 2026-12-10

Lot correctifs GitLab MR + diagnostic CI (issues #22, #40 ; incident CI #56) :

- **#40** : le statut de pipeline des MR GitLab est complété à la demande — la liste omet parfois `pipeline`/`head_pipeline` (constat échantillon public GitLab.com) ; `fetchGitlabMrPipeline` (détail GET …/merge_requests/:iid) rend **trois états distincts** : état connu (statut), sans pipeline (détail obtenu, champs à null), inconnu (détail illisible — jamais confondu avec « sans pipeline ») ; enrichissement **uniquement pour les MR qui vont produire un réveil**, budget de 5 détails par cycle (au repos → zéro appel ; échec → valeur de liste conservée, réveil jamais cassé) ; `mrStateLine` rend les trois états en zh+fr (pipeline:échec/aucun pipeline/inconnu · Pipeline : en échec/sans pipeline/inconnu) ;
- **#22** : la cible du fork résolue une fois (`REPO`, override `SUPERAGENT_RELEASE_REPO`) est désormais **affichée** — la sortie JSON de `release-gh.mjs` (mode à blanc compris) porte `repo` ; assertion de test avec le faux gh ;
- **incident CI #56** : les tests `sync-upstream` committaient dans le dépôt cloné sans identité git — `git clone` ne copie pas la config locale ; sur les runners CI (pas d'identité dérivable) : « empty ident name not allowed » → identité `user.email/user.name` ajoutée dans upstream après clone ;
- **incident CI #56 (suite)** : la détection de renommage est **forcée** (`-c diff.renames=true`) sur le diff de `runReport` — l'environnement git du runner peut la désactiver (`diff.renames=false` → renommage en D+A, comparaison sur l'ancien chemin jamais atteinte) ; rapport déterministe sur toutes les plateformes ; test de régression sous config globale factice ;
- **diagnostic CI** : preflight émet des **annotations GitHub** (`::error::`) pour chaque contrôle en échec, chaque test en échec et chaque crash — lisibles via l'API sans les logs bruts (séquences d'échappement refusées par les outils de lecture) ; `annotationFor` pur testé ; bug d'indentation du filtre « détail des échecs » corrigé (les détails d'assertion n'étaient jamais capturés) — c'est cette annotation qui a permis d'identifier la cause CI ;
- compteur de tests : 1778 (1777 réussis + 1 réservé Windows).

## [0.0.7] - 2026-12-10

Lot correctifs forge, outbox, scripts et préflight (issues #23, #29, #34, #36, #38, #39, #48, #49, #56, #57, #68) :

- **#23** : `release-gh.mjs` sort en code 1 quand la création d'une release est refusée — `failedReleases[]` + revérification `gh release view` (une course résolue reste idempotente : skipped) ; la mention « cible le dépôt amont » d'AGENTS.md, périmée depuis #70, est corrigée ;
- **#29** : champ « jeton GitLab » dans les identifiants du panneau — le serveur savait déjà recevoir `gitlabToken` sur POST /credentials, mais aucun moyen de le saisir n'existait côté client (état, payload si non vide, reset après sauvegarde, ligne d'état, champ mot de passe `glpat-…`) ;
- **#34** : un arrêt explicite (`watch_stop`) sur une forge n'atteint que cette forge — les watchers des autres forges du même dépôt survivent ;
- **#36** : sonde GitLab dédiée (`gitlabHealth` — `GET /api/v4/user` avec le jeton stocké, cache 5 min comme `ghHealth`) ; `/state` expose `gitlab` à côté de `gh` (états indépendants) ; `needsGh` ne couvre plus que GitHub — une session GitLab seule ne déclenche plus de spawn `gh --version` ; ligne « GitLab » tri-état dans les réglages ;
- **#38** : le message de réveil transmis au worker et à la session cite la forge effective (GitHub/Gitee/GitLab) au lieu de GitHub par défaut ;
- **#39** : `watch_start` sans `repo` infère la forge depuis `git remote -v` (`parseGitRemoteUrl` pur — HTTPS, scp-style SSH, ssh://, sous-groupes GitLab) ; un checkout GitLab/Gitee n'interroge plus github.com ; des remotes en désaccord produisent une erreur explicite listant les remotes ; `gh repo view` reste le repli (hôte inconnu) ;
- **#48** : reprise automatique des envois dont le bail expire — le verrou `recovered` (posé au premier flush,sharing entre rechargements à chaud) est supprimé : `recover()` est idempotent et court à chaque flush sauf `recover: false` explicite ; `claim()` surface `leaseUntil` des têtes `sending` dans `nextAt` (reprise planifiable) ;
- **#49** : `resume()` du scheduler préserve le poll manuel quand `bootDelayMs === 0` — le poll manuel part avant `start()`, sinon le boot poll occupe `inFlight` et avalait la reprise (résultat « in-flight », `poll({manual:false})` soumis au backoff) ;
- **#56** : `sync-upstream.mjs` lit réellement les chemins Unicode/espaces — `git diff --name-status -z` + parser NUL (plus d'échappement octal de core.quotepath qui cassait `git show`), échecs de lecture amont visibles sur stderr, D sans lecture, renommages comparés sur les DEUX chemins (l'ancien côté fork) ;
- **#57** : liens relatifs des guides vérifiés après pack — `scripts/pack-links.mjs` (`findBrokenLinks` pur, résout dans l'arbre du tarball) + contrôle post-pack dans audit-pack (0 lien cassé) ; le lien mort `gates/default.json` du README.fr.md du gate devient un code span (aligné README anglais) ; required += `docs/kb/README.md` + `docs/design-system.fr.md` ;
- **#68** : décompte des contrôles du préflight calculé depuis leur définition — catalogue statique `CHECKS` (45 contrôles : 40 inconditionnels + 5 conditionnels à mode/omission explicites) + `expectedCount` pur ; le verdict ne dépend plus des contrôles enregistrés à l'exécution (profil/PR/maintenance) ; dérive catalogue détectée par contrôle croisé ; assertions documentaires zh « N  contrôles » + fr « N contrôles » vérifiées (historique ignoré) ;
- suite positionnelle #29 : harnais de tests synchronisés avec le 25e slot (update-ui `hookIndexes` +3/+4, modular-ui `prepareModularQueue` dérivé, ui-l84 traceResult -4), déduplication de la copie zh (gate absence de phrases répétées) et instantanés panneau régénérés ;
- compteur de tests : 1774 (1773 réussis + 1 réservé Windows).

## [0.0.6] - 2026-12-09

Lot correctifs connecteur GitLab + état des watchers (issues #25, #26, #32, #37, #43, #44, #45, #46, #47) :

- **#25** : `listGitlabMrPs` reconnaît les MR de fork dans la forme REST réelle (sans objets imbriqués) — `source_project_id`/`target_project_id` différents → résolution du projet source via `GET /projects/<id>` (un appel par ID distinct, cache par cycle) ; `headRepo` = chemin résolu, `baseRepo` = projet surveillé ; IDs égaux/absents ou résolution échouée → `null` sans crash ;
- **#26** : `addGitlabLabel` passe en `PUT /projects/:id/issues/:iid` avec `{ add_labels: <chaîne> }` — la route `POST …/labels` n'existe pas côté GitLab (404 : l'acquittement échouait de bout en bout) et la clé `labels` de PUT remplacerait les étiquettes existantes ;
- **#32** : `fetchGitlabLastComment` en `sort=desc&order_by=created_at` — la dernière note revient en une requête (au lieu de 5 pages × 100 en asc) ; descente seulement si la page est intégralement système ; `truncated` honnête (présent même avec `comment: null`) ;
- **#37** : `ensureGitlabLabel` pagine jusqu'à l'épuisement confirmé (`x-next-page`, plafond 50 pages = 5000 labels) — plus de POST aveugle quand la liste est incomplète (`list-incomplete`) ; 409 à la création → `{ ok: true, created: false, reason: 'already-exists' }` (idempotent) ; `gitlabLabels` pagine et expose `truncated`/`pages` ;
- **#43** : la route HTTP `/watch` (création/édition) passe `{ revive: [id] }` à `writeState` — recréer un id supprimé depuis le panneau lève son tombstone ; les écritures d'instantané antérieur sans revive restent bloquées par le tombstone ;
- **#44** : les chemins action et création/édition de `/watch` capturent le retour de `writeState` — une erreur d'écriture durable répond 500 `state_write_failed` sans démarrer/arrêter de timer ni rendre `ok: true` ; la planification n'intervient qu'après confirmation de l'écriture ;
- **#45** : `writeSecrets` écrit atomiquement (tmp + rename) et propage l'erreur ; `/credentials` répond 500 `secrets_write_failed` en préservant les anciennes valeurs ;
- **#46** : `readState` restaure `.bak` quand le fichier principal manque (ENOENT) ou est illisible (EACCES/EPERM) — avant, seul le cas « JSON corrompu » tentait la restauration ; les erreurs transientes (EMFILE) et EISDIR restent sur le chemin « état vide » (le contrat « une écriture durable échouée est visible » est préservé) ;
- **#47** : les handlers HTTP n'écrivent plus l'instantané complet relu en début de handler mais seulement le watcher visé — une pause concurrente prise sur un autre watcher survit à l'ajout ; une édition sans `enabled` explicite ne porte pas la valeur de l'instantané périmé ;
- `test/watch-state-issues.test.mjs` : 9 cas de régression #43-#47 (routes réelles + primitives, injection de panne : répertoire non inscriptible, fichier manquant/illisible, course entre deux vues avec fetch bloqué) ;
- compteur de tests : 1731 (1730 réussis + 1 réservé Windows).

## [0.0.5] - 2026-12-09

Lot post-0.0.4 (issues #21, #67, #86) :

- **#21** (PR #85) : la mise à jour intégrée dérive le nom du paquet des métadonnées du fork — `lib/update.js` exporte `UPDATE_PACKAGE_NAME`, la consultation du registre npm, la commande générée et le diagnostic `bin/check.mjs` l'utilisent (le champ `name` du paquet installé) ; le conseil chinois du HTTP 404 ne recommande plus le paquet amont. Test : `test/update-route.test.mjs` (registre + CLI en zh et fr) ;
- **#86** (PR #87) : workflow GitHub Actions de publication npm sur demande (`.github/workflows/publish-npm.yml`) — simulation sans droit de publication par défaut ; publication OIDC (Trusted Publishing) sur `main` avec version exacte ; contrôles du commit, du tag, de la dernière release stable et de l'empreinte SHA-256 du tarball avant l'écriture npm ; `UPDATING.md` documente la procédure et la configuration du Trusted Publisher ;
- **#67** : suppression des sept scripts de modification ponctuelle de la racine (addb4, addpc, cl79, fixlim, fixprio, fixrule1, regexfix — effets déjà intégrés à l'arbre, aucun appelant suivi) et du `index.js` racine, copie périmée de `lib/index.js` commise par erreur dans c23f884 : jamais chargée (`main` = `lib/index.js`), jamais publiée, aucune référence dans scripts/, test/ ou lib/ ;
- manifeste i18n régénéré (empreinte CHANGELOG.md) ; compteur de tests : 1703 (1702 réussis + 1 réservé Windows).

## [0.0.4] - 2026-12-09

Lot de releases post-0.0.3 (issues #55, #59, #60, #63, #64, #76 + livraison fr du owner #78) :

- **#76** : `retryAfterMs` ne bride plus les `Retry-After` supérieurs à une heure ; échéance du prochain sondage via `scheduleNextPollIso` (horloge contrôlée) ;
- **#55** : gate couverture française + dérive i18n (`scripts/i18n-coverage.mjs`, manifeste source/cible/empreinte, étape CI des deux forges) ;
- **#59** : fixture GitLab de forme réelle assainie + mesure du coût des polls (`scripts/measure-poll-cost.mjs`) ;
- **#60/#63/#64** : quota GitHub absent ≠ épuisé, suite workspace en CI isolée, profil examiné = paquet du fork ;
- **#78 (owner)** : livraison française du plugin (locale `fr`, guides opérateur, catalogues) + restructuration README (README.md = fr, README.zh.md = zh) ;
- gates adaptés à la restructuration README (compteur, liens, claims, cas inverse lisent les deux README) ;
- compteur de tests : 1695.

## [0.0.3] - 2026-12-08

Correctifs de l’interface pour les tickets #20, #50, #51 et #52.

- **#20 Superagent introuvable** : la moitié navigateur s'enregistre désormais sous `dabou-dsh-superagent` (nom du paquet publié) — le manifeste hôte demande le module par nom de paquet ; l'ancien nom de paquet laissait le panneau non monté ;
- **#50** : `routeCandidates` (helper pur) conserve la route canonique parmi les candidats et élimine les doublons lors d’un changement de préfixe `/rN` ;
- **#51** : `isIdempotentMethod` (helper pur) — réserve la répétition automatique après erreur de transport aux actions idempotentes. Une écriture au résultat incertain renvoie une erreur `resultUnknown` ;
- **#52** : ajoute la prise en charge du français (`fr`, `fr-FR`, `fr_CA`…) dans `modularCopy`, avec un test de parité des clés du catalogue chinois ;
- tests : `test/client-issues.test.mjs` (6 cas) ; références de version, journal et registre de maintenance alignés sur 0.0.3.

## [0.0.2] - 2026-12-08

Fix de câblage du bundle après le renommage npm (issue #14) :

- `cordis.patch.yml` : le `name` de la ligne bundle (`session-superagent`) suit le nouveau nom de paquet (`dabou-dsh-superagent`) — sans ça, un install neuf du 0.0.1 cherche `node_modules/dsh-session-superagent` (supprimé) → composant « Ne fonctionne pas », panneau/orbite absents ;
- tests `hub-preset` réalignés sur le nouveau nom de ligne ;
- cinq versions + CHANGELOG + MAINTENANCE alignés sur 0.0.2.

## [0.0.1] - 2026-12-08

Première version indépendante du fork. À la demande du mainteneur (#14, 8 décembre 2026), la numérotation reprend à 0.0.1 et le paquet npm devient `dabou-dsh-superagent`.

- La commande d'installation suit le nouveau nom : `dsh plugin --profile <profile> add dabou-dsh-superagent` ; l'identité du plugin DSH (`dsh-session-superagent`) et le nom de la ligne profile restent inchangés (changer l'id d'une ligne est un major selon §5 — non fait dans ce batch),
- Embarque tout le travail fork depuis le baseline 2.0.118 : suivi GitLab (#7-#9), action de sync amont (#6), correction d'injection sessionController (#16),
- À cette date, le français était une langue facultative du fork.

## Repères du projet d’origine

Le fork a démarré à la version amont 2.0.118. Les numéros ci-dessous appartiennent au projet d’origine. Pour éviter la confusion avec les versions du fork, cet index français regroupe les sujets, les références techniques et les crédits par livraison. Chaque lien renvoie aux notes détaillées conservées dans Git, avant la traduction.

## [2.0.118] - 2026-12-07

Synchronisation des tickets, suivi des contributions, diagnostic. Repères techniques — `watch_doctor`, `viewer.login`, `viewer.repositories`, `repoScan`, `test/fixtures/contract-stability.json`. Références amont — #10, #5, #1. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L358-L423)

## [2.0.117] - 2026-12-06

Suivi des positions, acquittement, notifications des sessions. Repères techniques — `entry.cursor`, `watch_ack`, `pollPrOnce`, `afterFlush`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L424-L497)

## [2.0.116] - 2026-12-06

Notifications des sessions, suivi des positions, acquittement. Repères techniques — `suppressSelfEchoCursors`, `lib/index.js`, `lib/rooms/watermark-decision.js`, `record.selfEcho`, `buildCommentBatchQuery`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L498-L556)

## [2.0.115] - 2026-12-06

Intégration continue, gestion des versions, suivi des contributions. Repères techniques — `ci_activity`, `check-maintenance.mjs`, `vX.Y.Z`, `release-gh.mjs`, `workflow_dispatch`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L557-L645)

## [2.0.114] - 2026-12-06

Lecture des commentaires, acquittement, suivi des contributions. Repères techniques — `watch_ack`, `noteText`, `test/delivery-comment.test.mjs`, `lib/index.js`, `secrets.json`. Références amont — #81. Crédits — @Woisol. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L646-L746)

## [2.0.112] - 2026-12-05

Panneau de suivi, validation automatique. Repères techniques — `autoStopReason`, `autoStopMissingSession`, `persistEntry`, `POLL_RESULT_FIELDS`, `autoStoppedAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L747-L817)

## [2.0.111] - 2026-12-05

Résistance aux pannes, validation automatique, contrôles avant publication. Repères techniques — `seenCount`, `inbox-flake-dump.json`, `NOT_RECORDED`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L818-L860)

## [2.0.110] - 2026-12-05

Reprise des livraisons, gestion des versions. Repères techniques — `sat_presets`, `runningSubagents`, `agentPresets`, `withTimeout`, `timedOutProbes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L861-L918)

## [2.0.109] - 2026-12-05

Notifications des sessions, panneau de suivi. Repères techniques — `runningSubagents`, `observeSession`, `decideWake`, `timedOut`, `test/host-timeout.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L919-L973)

## [2.0.108] - 2026-12-05

Panneau de suivi, acquittement, intégration GitHub. Repères techniques — `whyText`, `hub_inbox`, `watch_start`, `hub_route`, `docs/kb/orca-waiting-on-you.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L974-L1023)

## [2.0.107] - 2026-12-05

Exécution isolée, synchronisation des tickets, intégration GitHub. Repères techniques — `pollHealth`, `ticket-state.js`, `dependsOn`, `blockedBy`, `docs/kb/what-not-to-copy.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1024-L1067)

## [2.0.106] - 2026-12-05

Résistance aux pannes, routage entre sessions, contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1068-L1111)

## [2.0.105] - 2026-12-05

Contrôles avant publication, documentation, mise à jour de DSH. Repères techniques — `AGENTS.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1112-L1157)

## [2.0.104] - 2026-12-05

Routage entre sessions, compatibilité Windows, résistance aux pannes. Repères techniques — `hub_inbox.decisionStats`, `docs/kb/observe-before-auto.md`, `hub_route`, `hub_inbox`, `test/hub-decision-stats.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1158-L1209)

## [2.0.103] - 2026-12-05

Intégration GitHub, exécution isolée, compatibilité Windows. Repères techniques — `web_search`, `hub_route`, `hub_status`, `sat_presets`, `docs/kb/observe-before-auto.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1210-L1266)

## [2.0.102] - 2026-12-05

Validation automatique, contrôles avant publication. Repères techniques — `agentPresets`, `DSH_HOME`, `config.id`, `config.order`, `config.name`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1267-L1326)

## [2.0.101] - 2026-12-05

Routage entre sessions, documentation, réglages. Repères techniques — `skippedRules`, `hub_route`, `resolveTarget`, `docs/README.md`, `watch_status`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1327-L1386)

## [2.0.100] - 2026-12-05

Documentation, gestion des versions, contrôles avant publication. Repères techniques — `watch_status`, `silentWakes`, `check-maintenance.mjs`, `MAINTENANCE.md`, `x.y.z`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1387-L1451)

## [2.0.99] - 2026-12-05

Routage entre sessions. Repères techniques — `hub_route`, `hub_inbox`, `toolError`, `dropList`, `watch_pr_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1452-L1503)

## [2.0.98] - 2026-12-05

Résistance aux pannes, données persistantes, gestion des identifiants. Repères techniques — `JSON.parse`, `hub_route`, `recordSkippedReason`, `watch_start`, `watch_pr_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1504-L1573)

## [2.0.97] - 2026-12-05

Exécution isolée, routage entre sessions, réglages. Repères techniques — `cordis.patch.yml`, `delegatePreset`, `sat_presets`, `client.js`, `watch_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1574-L1633)

## [2.0.96] - 2026-12-05

Diagnostic, résistance aux pannes, acquittement. Repères techniques — `watch_doctor`, `watch_ack`, `watch_stop`, `watch_start`, `hub_inbox`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1634-L1688)

## [2.0.95] - 2026-12-05

Documentation, installation, panneau de suivi. Repères techniques — `SETUP.md`, `client.js`, `sidebar.panellist`, `sidebar.right.pane.tab`, `conversation.session.header.utilities`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1689-L1795)

## [2.0.94] - 2026-12-04

Routage entre sessions. Repères techniques — `isUnsafePattern`, `hub_route`, `rulesRaw`, `writeState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1796-L1884)

## [2.0.93] - 2026-12-04

Acquittement, résistance aux pannes, documentation. Repères techniques — `watch_ack`, `AGENTS.md`, `sameSetWithOptional`, `agentPresets`, `sat_presets`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1885-L1931)

## [2.0.92] - 2026-12-04

Routage entre sessions, résistance aux pannes. Repères techniques — `resolveTarget`, `ruleId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1932-L1996)

## [2.0.91] - 2026-12-04

Documentation, contrôles avant publication, gestion des versions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L1997-L2049)

## [2.0.90] - 2026-12-04

Routage entre sessions, reprise des livraisons, panneau de suivi. Repères techniques — `cordis.patch.yml`, `hub_route`, `hub_inbox`, `sat_presets`, `config.name`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2050-L2126)

## [2.0.89] - 2026-12-04

Routage entre sessions, synchronisation des tickets, panneau de suivi. Repères techniques — `normalizeFilters`, `filterReason`, `ignoreLabels`, `allowAuthors`, `trustedBots`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2127-L2177)

## [2.0.88] - 2026-12-04

Acquittement, prise en charge de Gitee, résistance aux pannes. Repères techniques — `ReferenceError`, `watch_status`, `watch_pr_status`, `prWatchersOnly`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2178-L2240)

## [2.0.87] - 2026-12-04

Routage entre sessions, panneau de suivi, résistance aux pannes. Repères techniques — `hub_route`, `vm.Script`, `watch_pr_ack`, `watch_pr_start`, `writeState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2241-L2324)

## [2.0.86] - 2026-12-04

Notifications des sessions, exécution isolée, synchronisation des tickets. Repères techniques — `watch_start`, `clashes.length`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2325-L2376)

## [2.0.85] - 2026-12-04

Panneau de suivi. Repères techniques — `scanStaleTickets`, `Date.parse`, `NaN`, `updatedAt`, `createdAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2377-L2431)

## [2.0.84] - 2026-12-04

Documentation, routage entre sessions, résistance aux pannes. Repères techniques — `repo_here`, `JSON.parse`, `AGENTS.md`, `scripts/render-contract.mjs`, `hub_inbox`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2432-L2486)

## [2.0.83] - 2026-12-04

Acquittement, prise en charge de Gitee, gestion des versions. Repères techniques — `watch_ack`, `watch_status`, `watch_trace`, `watch_stop`, `entry.provider`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2487-L2547)

## [2.0.82] - 2026-12-04

Résistance aux pannes, données persistantes, suivi des contributions. Repères techniques — `writeState`, `writeError`, `hub_inbox`, `watch_start`, `watch_stop`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2548-L2596)

## [2.0.81] - 2026-12-04

Données persistantes, synchronisation des tickets, résistance aux pannes. Repères techniques — `innerUnbounded`, `innerBareQuant`, `recordUnrouted`, `staleTickets`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2597-L2675)

## [2.0.81] - 2026-12-04

Panneau de suivi, contrôles avant publication, résistance aux pannes. Repères techniques — `scanStaleTickets`, `staleTickets`, `client.js`, `source.staleTickets`, `staleById`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2676-L2741)

## [2.0.80] - 2026-12-04

Reprise des livraisons, panneau de suivi, validation automatique. Repères techniques — `receiptState`, `sessionStatus`, `prStatusView`, `probeStatus`, `resumeCount`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2742-L2805)

## [2.0.79] - 2026-12-04

Documentation, synchronisation des tickets, reprise des livraisons. Repères techniques — `buildModularProjection`, `staleTickets`, `droppedByCap`, `receiptState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2806-L2873)

## [2.0.78] - 2026-12-04

Gestion des versions, documentation. Repères techniques — `MAINTENANCE.md`, `AGENTS.md`, `v2.0.77`, `cordis.patch.yml`, `sat_presets`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2874-L2957)

## [2.0.77] - 2026-12-04

Routage entre sessions. Repères techniques — `rejectedTarget`, `unroutedExplain`, `hub_route`, `watch_doctor`, `v0.2.2`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L2958-L3035)

## [2.0.76] - 2026-12-04

Synchronisation des tickets, suivi des contributions, résistance aux pannes. Repères techniques — `repeatAtMost`, `recordUnrouted`, `hub_inbox`, `pushUnroutedDedup`, `writeState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3036-L3141)

## [2.0.75] - 2026-12-04

Documentation. Repères techniques — `sat_presets`, `config.name`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3142-L3220)

## [2.0.74] - 2026-12-04

Gestion des versions, mise à jour de DSH, diagnostic. Repères techniques — `package.json`, `watch_doctor`, `profileContext`, `startedBundles`, `ask_user_question`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3221-L3273)

## [2.0.73] - 2026-12-04

Diagnostic, compatibilité Windows, gestion des versions. Repères techniques — `watch_doctor`, `allowedWriteOrigin`, `ask_user_question`, `pushUnrouted`, `mergeUnrouted`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3274-L3359)

## [2.0.72] - 2026-12-04

Résistance aux pannes, contrôles avant publication, gestion des identifiants. Repères techniques — `scripts/gate-lock.mjs`, `gate-lock.mjs`, `writeError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3360-L3407)

## [2.0.71] - 2026-12-04

Résistance aux pannes, routage entre sessions, données persistantes. Repères techniques — `isUnsafePattern`, `quantAt`, `unroutedKey`, `asList`, `item.labels`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3408-L3493)

## [2.0.70] - 2026-12-04

Résistance aux pannes, gestion des identifiants, contrôles avant publication. Repères techniques — `writeState`, `writeError`, `writeError.message`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3494-L3540)

## [2.0.69] - 2026-12-04

Documentation, validation automatique. Repères techniques — `sat_presets`, `sessionQuery`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3541-L3594)

## [2.0.68] - 2026-12-04

Résistance aux pannes, panneau de suivi, données persistantes. Repères techniques — `watchers.json`, `lib/index.js`, `filterReason`, `f.labels`, `f.ignoreLabels`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3595-L3653)

## [2.0.67] - 2026-12-04

Validation automatique, contrôles avant publication, reprise des livraisons. Repères techniques — `watchers.json.lock`, `hub_route`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3654-L3698)

## [2.0.66] - 2026-12-04

Routage entre sessions, mise à jour de DSH, données persistantes. Repères techniques — `hub_route`, `isUnsafePattern`, `trustedBots`, `mergeFilters`, `watch_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3699-L3796)

## [2.0.65] - 2026-12-04

Documentation, panneau de suivi, mise à jour de DSH. Repères techniques — `trustedBots`, `filters.trustedBots`, `mergeFilters`, `watch_start`, `SuperAgent`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3797-L3863)

## [2.0.64] - 2026-12-04

Documentation, routage entre sessions, contrôles avant publication. Repères techniques — `hub_route`, `hub_inbox`, `sat_presets`, `filters.trustedBots`, `sessionMaxWakes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3864-L3894)

## [2.0.63] - 2026-12-04

Validation automatique, résistance aux pannes, contrôles avant publication. Repères techniques — `writeState`, `packages/dsh-gate/test/config-lock.test.mjs`, `scripts/test.mjs`, `recordUnrouted`, `unroutedMutator`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3895-L3990)

## [2.0.62] - 2026-12-04

Résistance aux pannes, suivi des contributions, mise à jour de DSH. Repères techniques — `skipBots`, `filters.trustedBots`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L3991-L4037)

## [2.0.61] - 2026-12-04

Routage entre sessions, réglages. Repères techniques — `hub_route`, `hub_inbox`, `sat_presets`, `agentPresets`, `delegatePreset`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4038-L4095)

## [2.0.60] - 2026-12-04

Panneau de suivi. Repères techniques — `watch_stop`, `autoStopReason`, `autoStoppedAt`, `autoStopGoneMin`, `resolveTarget`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4096-L4152)

## [2.0.59] - 2026-12-03

Résistance aux pannes, réglages, validation automatique. Repères techniques — `whyText`, `hub-final.png`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4153-L4252)

## [2.0.57] - 2026-12-03

Routage entre sessions, synchronisation des tickets. Repères techniques — `INPUT_REQUIRED`, `requires_action`, `TaskStatus.message`, `last_error`, `ticket-state.wait`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4253-L4311)

## [2.0.56] - 2026-12-03

Routage entre sessions, installation, intégration GitHub. Repères techniques — `smoke-mount.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4312-L4328)

## [2.0.55] - 2026-12-03

Validation automatique, exécution isolée, réglages. Repères techniques — `customSkillDirs`, `dsh-web-app/presets/standard.patch.yml`, `app.asar`, `ELECTRON_RUN_AS_NODE`, `maxBytes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4329-L4374)

## [2.0.54] - 2026-12-03

Validation automatique, exécution isolée, routage entre sessions. Repères techniques — `test/fixtures/inbox-worker.mjs`, `seenCount`, `assertTempStateDir`, `test/fixture-side-effects.test.mjs`, `watchers.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4375-L4402)

## [2.0.53] - 2026-12-03

Installation, exécution isolée, réglages. Repères techniques — `assets/hub-preset-snippet.yml`, `scripts/install-hub-preset.ps1`, `cordis.patch.yml`, `maxBytes`, `DSH_HOME`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4403-L4449)

## [2.0.52] - 2026-12-03

Validation automatique, mise à jour de DSH, résistance aux pannes. Repères techniques — `scripts/restart-dsh.ps1`, `StartTime`, `cordis.patch.yml`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4450-L4475)

## [2.0.51] - 2026-12-03

Gestion des versions, mise à jour de DSH, diagnostic. Repères techniques — `StartTime`, `lib/index.js`, `watch_doctor`, `SERVER_VERSION`, `server.startedAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4476-L4497)

## [2.0.50] - 2026-12-03

Gestion des versions, validation automatique, résistance aux pannes. Repères techniques — `node_modules`, `check-profile-version.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4498-L4522)

## [2.0.49] - 2026-12-03

Intégration continue, gestion des identifiants, intégration GitHub. Repères techniques — `toSorted`, `toReversed`, `Object.groupBy`, `Promise.withResolvers`, `test.after`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4523-L4544)

## [2.0.48] - 2026-12-03

Validation automatique, documentation, résistance aux pannes. Repères techniques — `watch_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4545-L4571)

## [2.0.47] - 2026-12-03

Validation automatique, résistance aux pannes. Repères techniques — `innerWidth`, `clientWidth`, `ResizeObserver`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4572-L4588)

## [2.0.46] - 2026-12-03

Suivi des positions, validation automatique, reprise des livraisons. Repères techniques — `modular-production.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4589-L4614)

## [2.0.45] - 2026-12-03

Validation automatique, données persistantes, routage entre sessions. Repères techniques — `writeState`, `mergeUnrouted`, `cross-instance.test.mjs`, `execFileSync`, `Promise.all`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4615-L4638)

## [2.0.44] - 2026-12-03

Routage entre sessions, résistance aux pannes, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4639-L4668)

## [2.0.43] - 2026-12-03

Acquittement, reprise des livraisons, validation automatique. Repères techniques — `receiptState`, `lastAcked`, `lastWake`. Références amont — #82. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4669-L4691)

## [2.0.42] - 2026-12-03

Routage entre sessions, résistance aux pannes, validation automatique. Repères techniques — `rejectedTarget`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4692-L4718)

## [2.0.41] - 2026-12-03

Routage entre sessions, résistance aux pannes, validation automatique. Repères techniques — `hub_route`, `droppedByCap`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4719-L4742)

## [2.0.40] - 2026-12-03

Mise à jour de DSH, panneau de suivi, résistance aux pannes. Repères techniques — `deferReason`, `lastError`, `setEntryError`, `lastErrorAt`, `watch_stop`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4743-L4769)

## [2.0.39] - 2026-12-03

Validation automatique, routage entre sessions, documentation. Repères techniques — `hub_route`, `source.labels`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4770-L4790)

## [2.0.38] - 2026-12-03

Routage entre sessions, résistance aux pannes, validation automatique. Repères techniques — `lib/watch.js`, `wakeSourceFacts`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4791-L4812)

## [2.0.37] - 2026-12-03

Gestion des versions, contrôles avant publication, documentation. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4813-L4831)

## [2.0.36] - 2026-12-02

Résistance aux pannes, installation, validation automatique. Repères techniques — `cordis.patch.yml`, `DSH_HOME`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4832-L4848)

## [2.0.35] - 2026-12-02

Routage entre sessions, installation, validation automatique. Repères techniques — `test/hub-preset.test.mjs`, `cordis.patch.yml`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4849-L4863)

## [2.0.34] - 2026-12-02

Validation automatique, résistance aux pannes, routage entre sessions. Repères techniques — `hub_inbox`, `unroutedMutator`, `modularMutator`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4864-L4881)

## [2.0.33] - 2026-12-02

Gestion des versions, validation automatique, contrôles avant publication. Repères techniques — `scripts/check-profile-version.mjs`, `node_modules`, `UPDATING.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4882-L4904)

## [2.0.32] - 2026-12-02

Reprise des livraisons, documentation, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4905-L4926)

## [2.0.31] - 2026-12-02

Panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4927-L4941)

## [2.0.30] - 2026-12-02

Reprise des livraisons, panneau de suivi, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4942-L4956)

## [2.0.29] - 2026-12-02

Reprise des livraisons, acquittement, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4957-L4982)

## [2.0.28] - 2026-12-02

Contrôles avant publication, gestion des identifiants, documentation. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4983-L4998)

## [2.0.27] - 2026-12-02

Données persistantes, synchronisation des tickets, résistance aux pannes. Repères techniques — `writeState`, `recordUnrouted`, `lib/watch.js`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L4999-L5015)

## [2.0.26] - 2026-12-02

Synchronisation des tickets. Repères techniques — `eventId`, `lib/watch.js`. Références amont — #1. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5016-L5030)

## [2.0.25] - 2026-12-02

Routage entre sessions. Repères techniques — `hub_inbox`, `writeState`, `unroutedReplace`, `lib/watch.js`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5031-L5046)

## [2.0.24] - 2026-12-02

Routage entre sessions, mise à jour de DSH. Repères techniques — `seenCount`, `mergeUnrouted`, `lib/watch.js`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5047-L5063)

## [2.0.23] - 2026-12-02

Panneau de suivi, routage entre sessions, réglages. Repères techniques — `writeState`, `MAX_WATCHERS_TOTAL`, `watch_start`, `watch_pr_start`, `hub_route`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5064-L5081)

## [2.0.22] - 2026-12-02

Routage entre sessions, reprise des livraisons. Repères techniques — `hub_route`, `targetSessionId`, `watch_start`, `lib/watch.js`, `RE_NESTED_QUANT`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5082-L5101)

## [2.0.21] - 2026-12-02

Lecture des commentaires, suivi des contributions, synchronisation des tickets. Repères techniques — `watch_pr_ack`, `commentId`, `lastCommentArgs`, `lib/index.js`, `lib/gh-format.js`. Références amont — #106, #82. Crédits — @iJetLi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5102-L5129)

## [2.0.20] - 2026-12-02

Panneau de suivi, suivi des contributions, reprise des livraisons. Repères techniques — `decideWake`, `lib/index.js`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5130-L5144)

## [2.0.19] - 2026-12-02

Panneau de suivi, routage entre sessions, gestion des identifiants. Repères techniques — `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5145-L5161)

## [2.0.18] - 2026-12-02

Contrôles avant publication, intégration continue, validation automatique. Repères techniques — `first-run.mjs`, `stalenessNote`, `lib/watch.js`, `options.now`, `formatWatchText`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5162-L5174)

## [2.0.17] - 2026-12-02

Acquittement, validation automatique, reprise des livraisons. Repères techniques — `sessionId`, `watch_ack`, `planWakeSettlement`, `team_task`. Références amont — #54. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5175-L5190)

## [2.0.16] - 2026-12-02

Résistance aux pannes, gestion des identifiants, installation. Repères techniques — `scripts/install-hub-preset.ps1`, `assets/hub-preset-snippet.yml`, `cordis.patch.yml`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5191-L5212)

## [2.0.15] - 2026-12-02

Routage entre sessions, documentation, réglages. Repères techniques — `app.asar`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5213-L5229)

## [2.0.14] - 2026-12-02

Documentation, réglages, contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5230-L5245)

## [2.0.13] - 2026-12-02

Routage entre sessions, réglages. Repères techniques — `hub_route`, `sessionId`, `ownerSessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5246-L5257)

## [2.0.12] - 2026-12-02

Routage entre sessions, notifications des sessions, reprise des livraisons. Repères techniques — `resolveTarget`, `lib/watch.js`, `watch.js`, `decideWake`, `filterReason`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5258-L5271)

## [2.0.11] - 2026-12-02

Panneau de suivi. Repères techniques — `watch_status`, `sessionId`, `canManageWatcher`, `ownerSessionId`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5272-L5286)

## [2.0.10] - 2026-12-02

Contrôles avant publication, synchronisation des tickets, suivi des contributions. Repères techniques — `intervalSec`, `canManageWatcher`, `sessionId`, `ownerSessionId`, `watch_stop`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5287-L5306)

## [2.0.9] - 2026-12-02

Routage entre sessions, validation automatique, notifications des sessions. Repères techniques — `watch_start`, `watch_pr_start`, `targetSessionId`, `ownerSessionId`, `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5307-L5322)

## [2.0.8] - 2026-12-02

Suivi des contributions, synchronisation des tickets, notifications des sessions. Repères techniques — `source.kind`, `injectionKind`, `watch_status`, `watch_doctor`, `test/wake-source.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5323-L5328)

## [2.0.7] - 2026-12-02

Réglages. Repères techniques — `hostSegmentedTabs`, `SegmentedTabs`, `SegTabs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5329-L5334)

## [2.0.6] - 2026-12-01

Notifications des sessions, suivi des positions, acquittement. Repères techniques — `handled.round`, `delivered.round`, `maxRetries`, `decideWatermark`, `migrateV1Watermark`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5335-L5393)

## [2.0.5] - 2026-12-01

Suivi des contributions, résistance aux pannes, intégration GitHub. Repères techniques — `headRefOid`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5394-L5398)

## [Unreleased]

Suivi des contributions, résistance aux pannes, validation automatique. Repères techniques — `PullRequest.commits`, `PullRequestCommitConnection`, `PullRequestCommit`, `headRefOid`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5399-L5413)

## [2.0.4] - 2026-12-01

Suivi des positions, acquittement, notifications des sessions. Repères techniques — `filteredLog`, `filterCounts`, `handled.cursor`, `watch_ack`, `head.sha`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5414-L5460)

## [2.0.3] - 2026-11-30

Notifications des sessions, panneau de suivi, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5461-L5466)

## [2.0.2] - 2026-11-26

Maintenance de SuperAgent. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5467-L5470)

## [2.0.1] - 2026-11-26

Suivi des contributions, gestion des versions. Références amont — #71. Crédits — @iJetLi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5471-L5474)

## [Unreleased]

Notifications des sessions, images jointes, intégration GitHub. Repères techniques — `read_image`, `file_path`, `github.com`, `lib/images.js`, `parseLastComment`. Références amont — #76, #71. Crédits — @iJetLi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5475-L5497)

## [2.0.0] - 2026-11-23 — Navigation et isolation par session (session scope, version candidate expérimentale)

Boîte d’envoi, exécution isolée, contrôles avant publication. Repères techniques — `SuperagentPage`, `sessionSuperagent`, `conversation.view`, `sidebarRight`, `ctx.admissionGate`. Crédits — @iJetLi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5498-L5520)

## [1.1.0] - 2026-11-22 — Modules indépendants et exécution mono-utilisateur (version candidate expérimentale)

Boîte d’envoi, reprise des livraisons, routage entre sessions. Repères techniques — `sessionController`, `workspaceRegistry`, `guardWrite`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5521-L5531)

## [1.0.0] - 2026-11-21 — Suivi des positions v2 et premier module de livraison

Validation automatique, acquittement, suivi des positions. Repères techniques — `partitionItems`, `splitFresh`, `recordReported`, `advanceSeen`, `pushAbsorbed`. Références amont — #65. Crédits — @zuojinxin. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5532-L5624)

## [0.11.0] - 2026-11-13 — Suivi des réponses aux PR déposées dans d’autres projets

Lecture des commentaires, suivi des contributions, panneau de suivi. Repères techniques — `filters.onlyNewComments`, `normalizeFilters`, `mergeFilters`, `watch_start`, `watch_status`. Références amont — #53, #49, #41, #43, #11, #42, #39, #35, #45. Crédits — @chenvinc, @hZsFN, @iJetLi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5625-L5756)

## [0.10.12] - 2026-11-09 — Contrôles v6, âge des verrous récupérés, mise à jour atomique du profil et preuves des essais du modèle

Gestion des versions, données persistantes, contrôles avant publication. Repères techniques — `takeOverStale`, `movedAt`, `artifactTimeMs`, `caseInsensitive`, `scripts/sync-profile.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5757-L5811)

## [0.10.11] - 2026-11-09 — Contrôles v5, verrous résiduels et anciens formats, origine du modèle et intégrité du profil en cas d’échec

Résistance aux pannes, contrôles avant publication, gestion des identifiants. Repères techniques — `pruneLockArtifacts`, `DEFAULT_GATE_ARTIFACT_KEEP`, `DEFAULT_GATE_ARTIFACT_MIN_AGE_MS`, `writeGateConfig`, `data.repo`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5812-L5850)

## [0.10.10] - 2026-11-08 — Contrôles v4, cohérence des accès concurrents et correction des conflits asynchrones

Gestion des identifiants, données persistantes, contrôles avant publication. Repères techniques — `lib/config-lock.js`, `O_EXCL`, `pid/host/startedAt`, `lock.broken`, `writeGateConfig`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5851-L5886)

## [0.10.9] - 2026-11-08 — Contrôles v3, limites de configuration et critères de publication

Réglages, contrôles avant publication, panneau de suivi. Repères techniques — `writeGateConfig`, `validateConfig`, `GateSettings`, `useState`, `pendingSwitch`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5887-L5912)

## [0.10.8] - 2026-11-08 — Contrôles v2, activation des règles, CLI avant envoi, panneau et référence de publication

Contrôles avant publication, réglages, installation. Repères techniques — `baseURL`, `timeoutMs`, `maxInputChars`, `SegmentedControl`, `scripts/sync-profile.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5913-L5933)

## [0.10.7] - 2026-11-08 — Correction de l’étiquette d’acquittement ack sur Gitee

Prise en charge de Gitee, validation automatique, synchronisation des tickets. Repères techniques — `addGiteeLabel`, `watch_ack`, `test/gitee.test.mjs`, `test/meta.test.mjs`. Références amont — #22. Crédits — @zyz0415. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5934-L5951)

## [0.10.6] - 2026-11-07 — Panneau de contrôle dans les réglages

Contrôles avant publication, panneau de suivi, réglages. Repères techniques — `GateSettings`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5952-L5959)

## [0.10.5] - 2026-11-07 — Extraction des contrôles dans un plugin autonome

Contrôles avant publication, réglages, exécution isolée. Repères techniques — `lib/gates.js`, `gates/default.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5960-L5967)

## [0.10.4] - 2026-11-07 — Prise en compte du statut 304 même en cas de sortie de gh avec le code 1

Contrôles avant publication, intégration GitHub, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5968-L5975)

## [0.10.3] - 2026-11-07 — Contrôles configurables et relecture sémantique

Gestion des versions, contrôles avant publication, routage entre sessions. Repères techniques — `gates/default.json`, `lib/gates.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5976-L5983)

## [0.10.2] - 2026-11-07 — Conservation des commentaires après un statut 304 (nouvelle revue de l’issue #11)

Contrôles avant publication, lecture des commentaires, synchronisation des tickets. Repères techniques — `lastFreshAt`, `UPDATING.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5984-L5990)

## [0.10.1] - 2026-11-06 — Identité visuelle et acquittement ack par défaut configurables (issue #11, @modusensus)

Acquittement, prise en charge de Gitee, notifications des sessions. Repères techniques — `brandName`, `defaultAckLabel`, `defaultAckLabelGitee`, `defaultAckLabels`, `ackLabel`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5991-L5998)

## [0.10.0] - 2026-11-06 — Version fonctionnelle stable

Résistance aux pannes, barre d’état, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L5999-L6033)

## [0.9.286] - 2026-11-06 — Protection des brouillons modifiés (dirty) lors d’un changement de vue

Tests dans Chromium, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6034-L6052)

## [0.9.285] - 2026-11-06 — Correction du contexte de session de /state

Panneau de suivi, barre d’état, tests dans Chromium. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6053-L6070)

## [0.9.284] - 2026-11-06 — Correction des accès concurrents et des erreurs de suppression dans Orbit

Résistance aux pannes, reprise des livraisons, acquittement. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6071-L6092)

## [0.9.283] - 2026-11-06 — Correction des transitions de l’état pending pendant l’enregistrement

Gestion des versions, reprise des livraisons, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6093-L6115)

## [0.9.282] - 2026-11-06 — Corrections de CollapsibleList, du premier chargement et de la validation

Barre d’état, résistance aux pannes, tests dans Chromium. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6116-L6142)

## [0.9.281] - 2026-11-06 — Adoption des composants officiels Pill, Tag et StateDot

Barre d’état, tests dans Chromium. Repères techniques — `button.dt-pill`, `span.dt-pill`, `tone/className/children`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6143-L6165)

## [0.9.280] - 2026-11-06 — Recette UI approfondie et accessibilité des réglages avancés

Tests dans Chromium, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6166-L6192)

## [0.9.279] - 2026-11-06 — Généralisation des composants officiels Input et Switch

Gestion des identifiants, barre d’état, tests dans Chromium. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6193-L6215)

## [0.9.278] - 2026-11-06 — Adoption de SegmentedTabs et de DisclosureRow natif dans Orbit

Barre d’état, reprise des livraisons, tests dans Chromium. Repères techniques — `SegmentedTabs`, `DisclosureRow`, `ConfigField`, `PickerPopover`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6216-L6238)

## [0.9.277] - 2026-11-06 — Boutons natifs et recette complète des composants Orbit et Modal

Barre d’état, mise à jour de DSH, tests dans Chromium. Repères techniques — `button.dt-btn-link`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6239-L6268)

## [0.9.276] - 2026-11-06 — Plage de compatibilité explicite avec DSH 0.2.2-rc.1

Gestion des versions, documentation, validation automatique. Repères techniques — `engines.dsh`, `test/dsh-engines.test.mjs`, `includePrerelease`, `cordis.patch.yml`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6269-L6274)

## [0.9.275] - 2026-11-06 — Boutons primary natifs et gestion des mises à jour occupées ou en échec

Mise à jour de DSH, installation, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6275-L6303)

## [0.9.274] - 2026-11-06 — Six correctifs après audit des mises à jour et recette complète du panneau en conditions réelles

Mise à jour de DSH, installation, reprise des livraisons. Repères techniques — `dsh-desktop-host/lib/cli.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6304-L6330)

## [0.9.273] - 2026-11-06 — Affichage distinct du résultat de mise à jour et de la nouvelle vérification

Installation, mise à jour de DSH, gestion des versions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6331-L6347)

## [0.9.272] - 2026-11-06 — Lancement de la mise à jour par la CLI de DSH depuis l’interface

Routage entre sessions, mise à jour de DSH, installation. Repères techniques — `cli_not_found`, `bin.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6348-L6371)

## [0.9.271] - 2026-11-06 — Installation des mises à jour dans l’interface et recette de Toast et des vues adaptatives (39/39)

Mise à jour de DSH, installation, tests dans Chromium. Repères techniques — `guardWrite`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6372-L6402)

## [0.9.270] - 2026-11-05 — Recette dans Chromium (27/27) et correction du parcours de focus dans Orbit

Barre d’état, validation automatique, tests dans Chromium. Repères techniques — `ui-host-primitives.js`, `React.cloneElement`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6403-L6433)

## [0.9.269] - 2026-11-05 — Maintien du focus de Tooltip et retrait du rendu inline du bouton Orbit

Barre d’état, panneau de suivi, acquittement. Repères techniques — `ui-host-primitives.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6434-L6462)

## [0.9.268] - 2026-11-05 — Utilisation des fenêtres flottantes natives de DSH par InfoTip et la couronne de satellites

Barre d’état. Repères techniques — `ui-orbit-popover.js`, `react-dom.createPortal`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6463-L6495)

## [0.9.267] - 2026-11-05 — Correction du masque de l’éditeur intégré et ajout de Modal et Toast de DSH au panneau

Panneau de suivi, barre d’état, tests dans Chromium. Repères techniques — `AGENTS.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6496-L6537)

## [0.9.266] - 2026-11-05 — Formulaire WatcherForm commun à l’ajout et à l’édition, adaptation des composants de l’hôte

Validation automatique, exécution isolée. Repères techniques — `ui-host-primitives.js`, `onDone`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6538-L6570)

## [0.9.265] - 2026-11-05 — Confirmations avec Modal et journal des décisions avec DecisionLine

Résistance aux pannes, panneau de suivi, barre d’état. Repères techniques — `onClose`, `li.dt-row.dt-link.dt-ticket`, `ol.dt-timeline`, `docs/ui-decomp/04-host-primitives-smoke.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6571-L6606)

## [0.9.264] - 2026-11-05 — Réutilisation de la structure et des ressources UI officielles

Mise à jour de DSH, résistance aux pannes, réglages. Repères techniques — `li.dt-event`, `div.dt-rows`, `ol.dt-timeline`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6607-L6641)

## [0.9.263] - 2026-11-05 — Intégration du détail officiel de Thread dans Décisions en complément de Toast

Panneau de suivi, notifications des sessions, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6642-L6666)

## [0.9.262] - 2026-11-05 — Migration de l’état, réveils par segments et procédure d’installation reproductible

Gestion des versions, installation, contrôles avant publication. Repères techniques — `watchers.json`, `schemaVersion`, `lib/state-migration.js`, `sync-profile.mjs`, `package.json.files`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6667-L6713)

## [0.9.261] - 2026-11-05 — Analyse de l’arborescence officielle et intégration de Delivery et Outbox

Lecture des commentaires, synchronisation des tickets, acquittement. Repères techniques — `watch_ack`, `queueKey`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6714-L6759)

## [0.9.260] - 2026-11-05 — T40, harmonisation du comportement des différents points d’entrée

Exécution isolée, panneau de suivi, notifications des sessions. Repères techniques — `watch_start`, `repoAccess`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6760-L6784)

## [0.9.259] - 2026-11-05 — Commandes de veille étendues au-delà de la pause et réglage de la priorité depuis les outils

Acquittement, prise en charge de Gitee, panneau de suivi. Repères techniques — `watch_stop`, `bootTimers`, `watch_start`, `ackLabel`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6785-L6822)

## [0.9.258] - 2026-11-05 — Configuration complète à la création et relecture des valeurs enregistrées par le modèle

Exécution isolée, réglages, notifications des sessions. Repères techniques — `ignoreLabels`, `allowAuthors`, `watch_status`, `batchLimit`, `maxWakesPerHour`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6823-L6866)

## [0.9.257] - 2026-11-05 — Harmonisation de la validation d’un même champ entre deux parcours

Panneau de suivi, validation automatique, résistance aux pannes. Repères techniques — `activeHours`, `watch_start`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6867-L6901)

## [0.9.256] - 2026-11-05 — Trois indicateurs pour vérifier l’absence d’interruption

Mise à jour de DSH, panneau de suivi, acquittement. Repères techniques — `silentWakes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6902-L6940)

## [0.9.255] - 2026-11-05 — Conservation des éléments sans accusé de réception après le réveil

Acquittement, notifications des sessions, suivi des positions. Repères techniques — `POLL_RESULT_FIELDS`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6941-L6985)

## [0.9.254] - 2026-11-05 — Correction du filtre allowAuthors resté sans effet depuis son ajout

Panneau de suivi, prise en charge de Gitee, validation automatique. Repères techniques — `allowAuthors`, `watch_start`, `filterReason`, `normalizeFilters`, `watch_trace`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L6986-L7027)

## [0.9.253] - 2026-11-05 — Premier suivi des actions après le réveil

Notifications des sessions, synchronisation des tickets, acquittement. Repères techniques — `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7028-L7077)

## [0.9.252] - 2026-11-05 — Sélection des auteurs autorisés à confier du travail, selon le prototype officiel

Panneau de suivi, intégration GitHub, validation automatique. Repères techniques — `filters.allowAuthors`, `watch_trace`, `watch_start`, `allowAuthors`, `touchedRef`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7078-L7127)

## [0.9.251] - 2026-11-05 — Correction de l’arbre vérifié par les 14 tests de fenêtres flottantes

Barre d’état, validation automatique. Repères techniques — `useState`, `orbitError`, `ConfirmBtn`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7128-L7168)

## [0.9.250] - 2026-11-05 — Injection de 9 défauts réels sans détection par les 82 tests du panneau

Validation automatique, panneau de suivi, gestion des identifiants. Repères techniques — `client.js`, `props.key`, `useState`, `useEffect`, `useRef`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7169-L7217)

## [0.9.249] - 2026-11-05 — Contrôle permanent du défaut React filmé par un utilisateur

Contrôles avant publication, validation automatique, réglages. Repères techniques — `element.key`, `createElement`, `props.key`, `audit-react-semantics.mjs`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7218-L7258)

## [0.9.248] - 2026-11-05 — Correction de la navigation inactive dans la colonne gauche des réglages signalée en vidéo

Rendre l’hôte de test représentatif de l’exécution réelle. Repères techniques — `element.key`, `node.props.key`, `settingsSection`, `settingsSections`, `SETTINGS_SECTIONS`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7259-L7300)

## [0.9.247] - 2026-11-05 — Protection du panneau contre les valeurs invalides du fichier d’état

Panneau de suivi, résistance aux pannes, notifications des sessions. Repères techniques — `filteredLog`, `pruneWakeTimes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7301-L7342)

## [0.9.246] - 2026-11-05 — Ajout au paquet npm des images et des trois documents liés depuis le README

Documentation, acquittement, validation automatique. Repères techniques — `assets/icon-180.png`, `docs/whats-new-0.9.md`, `UPDATING.md`, `CHECKLIST.md`, `MAINTENANCE.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7343-L7370)

## [0.9.245] - 2026-11-05 — Limitation de deux caches en croissance continue

Maintenance de SuperAgent. Repères techniques — `titleCache`, `persistEntry`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7371-L7405)

## [0.9.244] - 2026-11-05 — Limite de taille pour `lastReported`, dernière collection sans plafond

Données persistantes. Repères techniques — `lastReported`, `watchers.json`, `persistEntry`, `watch_stop`, `bootTimers`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7406-L7454)

## [0.9.243] - 2026-11-05 — Commande de vérification de l’installation accessible aux utilisateurs

Gestion des versions, gestion des identifiants, acquittement. Repères techniques — `watch_doctor`, `bin/check.mjs`, `watchers.json`, `package.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7455-L7501)

## [0.9.242] - 2026-11-05 — Les 5 premières minutes d’un nouvel utilisateur

Documentation, exécution isolée, gestion des identifiants. Repères techniques — `secrets.json`, `watch_doctor`, `scripts/audit-pack.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7502-L7553)

## [0.9.241] - 2026-11-05 — Actualisation des chiffres périmés dans la base de connaissances

Routage entre sessions, gestion des identifiants, compatibilité Windows. Repères techniques — `contract-snapshot.md`, `copy-snapshot.md`, `why-not-split-index.md`, `offline-mount-smoke.md`, `windows-secrets-perms.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7554-L7590)

## [0.9.240] - 2026-11-05 — Renvois du code vers la base de connaissances portés de 3 à 16

Suivi des contributions, intégration continue, gestion des versions. Repères techniques — `client.js`, `lib/watch.js`, `lib/gh-format.js`, `audit-kb-links.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7591-L7630)

## [0.9.239] - 2026-11-05 — Correction d’une règle de la base de connaissances restée sans effet dès son introduction

Contrôles avant publication, mise à jour de DSH, panneau de suivi. Repères techniques — `attention-list-order-is-a-decision.md`, `otherSessions`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7631-L7673)

## [0.9.238] - 2026-11-05 — Correction de l’emploi du libellé « Échec de l’interrogation »

Résistance aux pannes, notifications des sessions, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7674-L7711)

## [0.9.237] - 2026-11-05 — Correction des messages d’erreur affichant `undefined`, des conseils tronqués et des diagnostics internes en anglais

Panneau de suivi, prise en charge de Gitee, résistance aux pannes. Repères techniques — `statusView`, `classifyGhError`, `ReferenceError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7712-L7755)

## [0.9.236] - 2026-11-05 — Correction du diagnostic trompeur « number is required »

Synchronisation des tickets, panneau de suivi, reprise des livraisons. Repères techniques — `watch_ack`, `watch_status`, `docs/kb/error-must-have-next-step.md`, `lastErrorKind`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7756-L7796)

## [0.9.235] - 2026-11-05 — Signalement des horaires invalides auparavant interprétés comme une journée entière

Prise en charge de Gitee, documentation, intégration GitHub. Repères techniques — `activeHours`, `watch_start`, `batchLimit`, `docs/competitive-analysis.md`, `DEFAULT_BATCH_LIMIT`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7797-L7830)

## [0.9.234] - 2026-11-05 — Correction des quotas entre sessions et suppression des écritures en lecture seule

Exécution isolée, diagnostic, contrôles avant publication. Repères techniques — `watch_status`, `statusView`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7831-L7860)

## [0.9.233] - 2026-11-05 — Correction de quatre consignes qui conduisaient le modèle à l’échec

Prise en charge de Gitee, résistance aux pannes, documentation. Repères techniques — `watch_stop`, `watch_status`, `JSON.parse`, `watch_trace.number`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7861-L7904)

## [0.9.232] - 2026-11-05 — Justification d’une modification écartée

Validation automatique, notifications des sessions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7905-L7925)

## [0.9.231] - 2026-11-05 — Analyse du modèle fixe occupant la moitié du message de réveil

Validation automatique, synchronisation des tickets, acquittement. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7926-L7966)

## [0.9.230] - 2026-11-05 — Correction de la mesure de la limite de 120 caractères par ligne

Contrôles avant publication, notifications des sessions, suivi des contributions. Repères techniques — `audit-line-length.mjs`, `first-run.mjs`, `scripts/wake-samples.mjs`, `safeTitle`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L7967-L8000)

## [0.9.229] - 2026-11-05 — Rétablissement de la section « Étape suivante » dans les réveils groupés

Notifications des sessions, mise à jour de DSH, contrôles avant publication. Repères techniques — `mergeWakeTexts`, `withTail`, `tailBlock`, `priorityScore`, `audit-line-length.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8001-L8033)

## [0.9.228] - 2026-11-05 — Résolution à la demande du chemin d’état après modification de l’environnement, sans nouvel import

Validation automatique, résistance aux pannes. Repères techniques — `lib/index.js`, `afterEach`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8034-L8071)

## [0.9.227] - 2026-11-05 — Isolation des veilles de test auparavant inscrites dans le répertoire d’état réel

Validation automatique, panneau de suivi, résistance aux pannes. Repères techniques — `test/routes.test.mjs`, `watch_start`, `DSH_SUPERAGENT_STATE`, `test/fixtures/tmpdir.mjs`, `test/contract-stability.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8072-L8118)

## [0.9.226] - 2026-11-05 — Correction de la procédure de test documentée avec `node --test`

Validation automatique, documentation, mise à jour de DSH. Repères techniques — `test/routes.test.mjs`, `scripts/test.mjs`, `process.env`, `process.env.DSH_SUPERAGENT_STATE`, `afterEach`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8119-L8161)

## [0.9.225] - 2026-11-05 — Alignement des chemins et des messages d’erreur documentés sur le code

Documentation, gestion des identifiants, intégration GitHub. Repères techniques — `DSH_HOME`, `UPDATING.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8162-L8198)

## [0.9.224] - 2026-11-05 — Correction de la commande d’installation, du port et du chemin d’entrée dans le guide utilisateur

Documentation, diagnostic, contrôles avant publication. Repères techniques — `scripts/verify-live.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8199-L8240)

## [0.9.223] - 2026-11-05 — Rétablissement des noms des tests en échec dans les journaux de CI

Résistance aux pannes, intégration continue, contrôles avant publication. Repères techniques — `preflight.mjs`, `release-gh.mjs`, `package.json`, `prepublishOnly`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8241-L8281)

## [0.9.222] - 2026-11-05 — Prise en compte des variantes de syntaxe dans trois autres scripts d’audit

Contrôles avant publication, documentation. Repères techniques — `audit-readme-tests.mjs`, `audit-syntax.mjs`, `lib/xxx.js`, `client.js`, `audit-tmp-dirs.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8282-L8314)

## [0.9.221] - 2026-11-05 — Tests avec des données mal formées comparables à celles de l’hôte

Validation automatique, panneau de suivi. Repères techniques — `panel-harness.mjs`, `intervalSec`, `gh.ok`, `repoAccess`, `watcher.intervalSec`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8315-L8349)

## [0.9.220] - 2026-11-05 — Correction du contrat pour les trois états de `gh.ok` et le type objet de `goal`

Prise en charge de Gitee, panneau de suivi, gestion des identifiants. Repères techniques — `body.gh.ok`, `watcher.goal`, `DEFAULTS.batchLimit`, `panel-harness.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8350-L8383)

## [0.9.219] - 2026-11-05 — Correction de 3 autres scripts d’audit qui validaient des régressions

Gestion des versions, contrôles avant publication, documentation. Repères techniques — `audit-line-length.mjs`, `first-run.mjs`, `audit-test-skips.mjs`, `audit-kb-claims.mjs`, `check-docs.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8384-L8419)

## [0.9.218] - 2026-11-05 — Faux négatifs détectés dans 14 scripts d’audit

Documentation, panneau de suivi, contrôles avant publication. Repères techniques — `audit-glossary.mjs`, `process.exitCode`, `audit-docs-all.mjs`, `HANDOFF.md`, `docs/README.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8420-L8461)

## [0.9.217] - 2026-11-05 — Alignement des libellés des boutons sur les actions du panneau

Diagnostic, résistance aux pannes. Repères techniques — `sessionMaxWakes`, `isolateKeepDays`, `maxIsolated`, `SegmentedControl`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8462-L8496)

## [0.9.216] - 2026-11-05 — Correction des fausses confirmations d’enregistrement des étiquettes et de la priorité

Lecture des commentaires, gestion des identifiants. Repères techniques — `touchedRef`, `onlyAssigned`, `priorityReopened`, `CONTROL_TO_FIELD`, `setDeferFilter`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8497-L8535)

## [0.9.215] - 2026-11-05 — Extraction de deux fonctions pour tester le code réellement exécuté

Validation automatique. Repères techniques — `effectiveIntervalMs`, `index.js`, `watch.js`, `routes.test.mjs`, `Math.max`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8536-L8573)

## [0.9.214] - 2026-11-05 — Renforcement de 5 assertions inefficaces malgré une couverture élevée

Validation automatique. Repères techniques — `lib/watch.js`, `assert.ok`, `watch.test.mjs`, `redact.test.mjs`, `gate-lock.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8574-L8612)

## [0.9.213] - 2026-11-05 — Fin des relectures après échec, mise à jour du statut de fusion dans awesome et liste de vérification unique

Résistance aux pannes, documentation, suivi des contributions. Repères techniques — `HANDOFF.md`, `awesome-submission.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8613-L8645)

## [0.9.212] - 2026-11-05 — Rapprochement des tâches documentées, 8 déjà réalisées et 5 encore ouvertes

Prise en charge de Gitee, suivi des contributions, exécution isolée. Repères techniques — `prepareIsolation`, `watch_trace`, `ensureGiteeLabel`, `issue_state`, `repo-permissions.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8646-L8684)

## [0.9.211] - 2026-11-05 — Mise à jour des travaux déjà terminés dans 8 des 182 fiches de la base

Contrôles avant publication, suivi des contributions, panneau de suivi. Repères techniques — `statusCheckRollup`, `scripts/audit-doc-ordinals.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8685-L8722)

## [0.9.210] - 2026-11-05 — Audit de cohérence de la base, 8 fiches signalaient encore des tâches terminées

Contrôles avant publication, suivi des contributions, documentation. Repères techniques — `lib/index.js`, `decodeBody`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8723-L8764)

## [0.9.209] - 2026-11-05 — Extraction et tests de la fonction pure de suivi des messages à risque de perte

Notifications des sessions, suivi des positions, résistance aux pannes. Repères techniques — `advanceWatermark`, `commitEtag`, `bumpFailure`, `planWakeSettlement`, `ackedRecovered`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8765-L8803)

## [0.9.208] - 2026-11-05 — Correction de la valeur `quota09:30Z` produite pour `deferReason` et repérée par l’audit de couverture

Validation automatique, gestion des identifiants, panneau de suivi. Repères techniques — `deferReason`, `DEFER_LABELS`, `sshKeyPath`, `ghConfigDir`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8804-L8843)

## [0.9.207] - 2026-11-05 — Sécurisation des routes par plafonnement, validation de la structure et limitation de fréquence

Prise en charge de Gitee, gestion des identifiants, notifications des sessions. Repères techniques — `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8844-L8877)

## [0.9.206] - 2026-11-05 — Protection des veilles contre la suppression depuis une page web tierce

Gestion des identifiants, routage entre sessions, validation automatique. Repères techniques — `app.asar`, `Object.prototype`, `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8878-L8922)

## [0.9.205] - 2026-11-05 — Extension du verrou limité à 2/39 contrôles et restauration après interruption de `verify-gates`

Contrôles avant publication, gestion des identifiants, données persistantes. Repères techniques — `preflight.mjs`, `owner.json`, `client.js`, `scripts/render-preview.mjs`, `docs/kb/zz-injected-claim.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8923-L8945)

## [0.9.204] - 2026-11-05 — Correction des contrôles non exécutés marqués PASS et protection des modifications concurrentes

Contrôles avant publication, installation, acquittement. Repères techniques — `GATE_BUSY`, `regression-list.mjs`, `docs/preflight-modes.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8946-L8980)

## [0.9.203] - 2026-11-05 — Prévention des mises à jour perdues lors de l’enregistrement dans l’éditeur intégré (lost update)

Gestion des versions. Repères techniques — `touchedRef`, `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L8981-L9008)

## [0.9.202] - 2026-11-05 — Protection du panneau contre les réponses périmées et signalement des clics sans effet

Résistance aux pannes, panneau de suivi, reprise des livraisons. Repères techniques — `loadSeqRef`, `stateEtag`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9009-L9030)

## [0.9.201] - 2026-11-05 — Préservation des caractères multioctets lors de la troncature à 64 Ko après masquage

Prise en charge de Gitee, intégration GitHub, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9031-L9053)

## [0.9.200] - 2026-11-05 — Correction d’une sortie de diagnostic qui exposait les données sensibles

Synchronisation des tickets, notifications des sessions, gestion des identifiants. Repères techniques — `sk_live_`, `access_token`, `ghp_`, `watch_doctor`, `lastError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9054-L9081)

## [0.9.199] - 2026-11-05 — Trois correctifs de sécurité Gitee, dont la prévention des écritures dans un autre dépôt

Prise en charge de Gitee, résistance aux pannes, suivi des positions. Repères techniques — `permissions.push`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9082-L9105)

## [0.9.198] - 2026-11-05 — Gitee, traitement des quotas HTTP 403, des erreurs 404 et des réponses hors tableau

Prise en charge de Gitee, résistance aux pannes, synchronisation des tickets. Repères techniques — `lib/gitee.js`, `Array.isArray`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9106-L9127)

## [0.9.197] - 2026-11-05 — Gitee, 3 corrections indispensables des comportements repris de GitHub

Prise en charge de Gitee, lecture des commentaires, suivi des contributions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9128-L9147)

## [0.9.196] - 2026-11-05 — Audit de watch, minuteurs réactivés à tort, pause enregistrée en texte et tableaux invalides

Résistance aux pannes. Repères techniques — `startWatcher`, `setTimeout`, `stopWatcher`, `bootTimers`, `watchers.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9148-L9170)

## [0.9.195] - 2026-11-05 — Audit de watch et correction de 4 problèmes de concurrence reproduits

Panneau de suivi, suivi des positions, notifications des sessions. Repères techniques — `POLL_RESULT_FIELDS`, `lastReopened`, `lastStates`, `needsReauth`, `lastErrorAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9171-L9194)

## [0.9.194] - 2026-11-05 — Justification des corrections de contraste différées dans le tableau des règles

Contrôles avant publication, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9195-L9200)

## [0.9.193] - 2026-11-05 — Exemptions de contraste pour les éléments restant visuellement distincts

Validation automatique, contrôles avant publication, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9201-L9230)

## [0.9.192] - 2026-11-05 — Harmonisation du guide initial entre la valeur par défaut de 60 secondes et le conseil de 300 secondes

Maintenance de SuperAgent. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9231-L9251)

## [0.9.191] - 2026-11-05 — Intégration du contrôle de contraste avec seuil de référence et correction de quatre écarts

Conserver une référence pour les contrôles de contraste. Repères techniques — `scripts/audit-contrast.mjs`, `test/fixtures/contrast-baseline.json`, `contrast-baseline.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9252-L9293)

## [0.9.190] - 2026-11-05 — Correction de trois usages d’une même variable de contraste en thème clair

Gestion des identifiants, panneau de suivi, réglages. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9294-L9326)

## [0.9.189] - 2026-11-05 — Rétablissement de l’état sélectionné dans les captures du thème sombre

Panneau de suivi, réglages. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9327-L9358)

## [0.9.188] - 2026-11-05 — Quatre corrections après revue des champs JSON, de la pagination, de la propriété et du nettoyage

Prise en charge de Gitee, acquittement, contrôles avant publication. Repères techniques — `watch_ack`, `labelNote`, `ensureGiteeLabel`, `rmSync`, `owner.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9359-L9386)

## [0.9.187] - 2026-11-05 — Revue et correction de 5 défauts essentiels, dont deux protections inefficaces

Acquittement, prise en charge de Gitee, compatibilité Windows. Repères techniques — `spawnSync`, `package.json`, `TerminateProcess`, `ensureGiteeLabel`, `normalizeAckLabel`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9387-L9424)

## [0.9.186] - 2026-11-05 — Premières captures des états vide, en erreur et en pause, avec quatre défauts relevés

Contrôles avant publication, notifications des sessions, résistance aux pannes. Repères techniques — `currentColor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9425-L9450)

## [0.9.185] - 2026-11-05 — Correction des deux défauts masquant les réouvertures dans le panneau

Prise en charge de Gitee, panneau de suivi, données persistantes. Repères techniques — `markGiteeReopened`, `lastStates`, `POLL_RESULT_FIELDS`, `lastReopened`, `mergePollResult`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9451-L9481)

## [0.9.184] - 2026-11-05 — Création de l’étiquette ack sur Gitee sans le deux-points ASCII interdit

Acquittement, prise en charge de Gitee, panneau de suivi. Repères techniques — `watch_ack`, `watch_doctor`, `watch_start`, `suggestGiteeLabel`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9482-L9516)

## [0.9.183] - 2026-11-05 — Verrou d’exclusion mutuelle des contrôles et trois libellés de la page Source

Gestion des identifiants, exécution isolée, acquittement. Repères techniques — `client.js`, `ZZ_DUP`, `package.json`, `README.md`, `scripts/gate-lock.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9517-L9547)

## [0.9.182] - 2026-11-05 — Trois formats de réponse Gitee, tableau de tri à deux colonnes et reprise des champs manquants du relevé précédent

Prise en charge de Gitee, gestion des identifiants. Repères techniques — `lib/gh-format.js`, `test/gh-format.test.mjs`, `client.js`, `lib/watch.js`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9548-L9590)

## [0.9.181] - 2026-11-05 — Rétablissement du style de base de .dt-btn-ghost et correction du rendu SVG dans l’aperçu

Prise en charge de Gitee, panneau de suivi, documentation. Repères techniques — `client.js`, `scripts/render-preview.mjs`, `viewBox/width/height`, `viewBox`, `watch_trace`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9591-L9627)

## [0.9.180] - 2026-11-05 — Réactivation de precheck, reconnaissance de Gitee par watch_start et correction du diagnostic de gh

Prise en charge de Gitee, résistance aux pannes, intégration GitHub. Repères techniques — `lib/index.js`, `precheckRepo`, `watch_start`, `watch_doctor`, `probeAccess`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9628-L9664)

## [0.9.179] - 2026-11-04 — Compatibilité avec DSH 0.2.2-rc.1 vérifiée statiquement et collecte incrémentale Gitee

Prise en charge de Gitee, suivi des positions, gestion des versions. Repères techniques — `ctx.effect`, `ctx.on`, `ctx.get`, `ctx.tools`, `help.gitee.com/ide-plugin`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9665-L9700)

## [0.9.178] - 2026-11-04 — Adaptation aux réponses réelles de Gitee dont les numéros sont des chaînes de caractères

Prise en charge de Gitee, synchronisation des tickets, suivi des contributions. Repères techniques — `normalizeGiteeItem`, `fetchGiteeLastComment`, `addGiteeLabel`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9701-L9736)

## [0.9.177] - 2026-11-04 — Prise en charge de Gitee aux côtés de GitHub dans le même plugin

Prise en charge de Gitee, intégration GitHub, lecture des commentaires. Repères techniques — `api.github.com`, `pull_request`, `lib/gitee.js`, `pollOnce`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9737-L9775)

## [0.9.176] - 2026-11-04 — Vérification visuelle de la page des identifiants et ajout de publications historiques

Gestion des identifiants, réglages, gestion des versions. Repères techniques — `release-gh.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9776-L9808)

## [0.9.175] - 2026-11-04 — Reprise de `ghConfigDir` de la PR #7 sans divulgation de chemin

Réglages, lecture des commentaires, notifications des sessions. Repères techniques — `GH_CONFIG_DIR`, `lib/index.js`, `ghConfigDir`, `watch_doctor`, `hosts.yml`. Crédits — @ysl289. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9809-L9852)

## [0.9.174] - 2026-11-04 — Suppression du message trompeur « N nouveautés » à la première synchronisation

Acquittement, suivi des contributions, lecture des commentaires. Repères techniques — `formatWatchText`, `firstSync`, `watch_ack`. Références amont — #7. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9853-L9886)

## [0.9.173] - 2026-11-04 — Délai de grâce de 10 minutes après redémarrage pour éviter les fausses alertes de session absente

Résistance aux pannes, exécution isolée, reprise des livraisons. Repères techniques — `lib/watch.js`, `lastDeferred`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9887-L9913)

## [0.9.172] - 2026-11-04 — Correction de `iso is not defined` au premier réveil dans l’hôte

Notifications des sessions, exécution isolée, résistance aux pannes. Repères techniques — `lib/index.js`, `lib/watch.js`, `index.js`, `wakeCriteria`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9914-L9949)

## [0.9.171] - 2026-11-04 — Distinction entre erreur d’analyse locale et interférence éventuelle du proxy

Diagnostic, synchronisation des tickets, suivi des contributions. Références amont — #2. Crédits — @Betsy20. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9950-L9983)

## [0.9.170] - 2026-11-04 — Définition des normes de maintenance à partir de 55 critères de projets open source éprouvés

Intégration continue, synchronisation des tickets, suivi des contributions. Repères techniques — `ci.yml`, `SECURITY.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L9984-L10014)

## [0.9.169] - 2026-11-04 — Achèvement du circuit de publication et adaptation des normes de maintenance de magpie

Gestion des versions, contrôles avant publication, mise à jour de DSH. Repères techniques — `scripts/release-gh.mjs`, `v0.9.168`, `MAINTENANCE.md`, `AGENTS.md`, `scripts/check-maintenance.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10015-L10048)

## [0.9.168] - 2026-11-04 — Intégration du correctif de @ysl289 pour préserver les événements différés malgré l’ETag

Synchronisation des tickets, suivi des positions, suivi des contributions. Repères techniques — `watch_status`, `lastWake`, `entry.etag`, `pendingEtag`. Références amont — #6. Crédits — @ysl289. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10049-L10081)

## [0.9.167] - 2026-11-04 — Deux correctifs externes pour la séparation en-têtes et corps de gh et le blocage initial sur 304

Suivi des contributions, panneau de suivi, barre d’état. Repères techniques — `parseGhInclude`, `lib/gh-format.js`, `stateEtag`, `setSnap`, `hasBodyRef`. Références amont — #2, #3. Crédits — @Betsy20. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10082-L10123)

## [0.9.166] - 2026-11-04 — Suppression du suffixe répété dans le délai « il y a 76 secondes » de la fenêtre flottante

Validation automatique. Repères techniques — `lastPoll`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10124-L10149)

## [0.9.165] - 2026-11-04 — Alignement des bordures, séparateurs et barres de progression sur la carte officielle de consommation de jetons

Validation automatique, gestion des identifiants, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10150-L10177)

## [0.9.164] - 2026-11-03 — Ajout de la consommation par session à l’inventaire des composants statistiques officiels

Notifications des sessions, contrôles avant publication, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10178-L10202)

## [0.9.163] - 2026-11-03 — Liste de vérification des quatre groupes de scénarios nécessitant l’hôte réel

Maintenance de SuperAgent. Repères techniques — `visual-sweep-checklist.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10203-L10222)

## [0.9.162] - 2026-11-03 — Aperçus dans les deux thèmes avec superposition des éléments plus fidèle à l’hôte

Contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10223-L10243)

## [0.9.161] - 2026-11-03 — Vérification de la feuille de style à chaque ouverture de la fenêtre flottante

Routage entre sessions, panneau de suivi, barre d’état. Repères techniques — `StatusOrbit`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10244-L10263)

## [0.9.160] - 2026-11-03 — Injection unique de la feuille de style dans apply() pour tous les points d’entrée

Panneau de suivi, barre d’état, résistance aux pannes. Repères techniques — `ensurePortedCss`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10264-L10286)

## [0.9.159] - 2026-11-03 — Correction de la fenêtre circulaire sans style dans l’hôte après défaut d’injection de la feuille CSS

Barre d’état, panneau de suivi, validation automatique. Repères techniques — `StatusOrbit`, `document.getElementById`, `ensurePortedCss`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10287-L10319)

## [0.9.158] - 2026-11-03 — Affichage du filtre actif « Veilles en erreur uniquement (1) » et commande d’effacement

Résistance aux pannes, validation automatique. Repères techniques — `STATE_TEXT`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10320-L10341)

## [0.9.157] - 2026-11-03 — Filtrage par clic sur les statistiques (3 veilles, 1 active, 1 en pause, 1 en erreur)

Résistance aux pannes, acquittement, validation automatique. Repères techniques — `onClick`, `stateFilter`, `deskQueue`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10342-L10362)

## [0.9.156] - 2026-11-03 — Extraction de Stat pour centraliser l’affichage de la valeur et de l’unité

Panneau de suivi, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10363-L10388)

## [0.9.155] - 2026-11-03 — Adoption de dt-stat dans la fenêtre flottante et retrait de sa-dock-metric-*

Validation automatique, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10389-L10416)

## [0.9.154] - 2026-11-03 — Affichage du nom de la session et présentation des indicateurs selon dt-stat

Gestion des identifiants, acquittement. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10417-L10444)

## [0.9.153] - 2026-11-03 — Ajout d’instructions concrètes à la page Décisions lorsqu’aucune veille n’existe

Notifications des sessions, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10445-L10473)

## [0.9.152] - 2026-11-03 — Suppression du double marquage de la première étape dans le guide en trois étapes

Validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10474-L10507)

## [0.9.151] - 2026-11-03 — Vérification visuelle des quatre onglets en thème clair à 600 px

Réglages, contrôles avant publication. Repères techniques — `querySelector`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10508-L10532)

## [0.9.150] - 2026-11-03 — Réduction des explications de trois lignes à deux et masquage de la ligne Réveil lorsqu’elle est vide

Notifications des sessions, contrôles avant publication, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10533-L10567)

## [0.9.149] - 2026-11-03 — Regroupement des actions et des badges, hauteur réduite de 154 à 125 px (−19 %)

Résistance aux pannes. Repères techniques — `bodyChildren`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10568-L10600)

## [0.9.148] - 2026-11-03 — Mesure des 154 px d’une ligne et annulation de la tentative de regroupement des actions

Validation automatique, contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10601-L10632)

## [0.9.147] - 2026-11-03 — Répartition des informations de la vue d’ensemble sur trois lignes et revue du thème clair page par page

Notifications des sessions, documentation, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10633-L10662)

## [0.9.146] - 2026-11-03 — Libellés distincts pour deux séries temporelles voisines

Notifications des sessions, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10663-L10682)

## [0.9.145] - 2026-11-03 — Regroupement de la chronologie des décisions par jour, avec aujourd’hui, hier et les dates antérieures

Validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10683-L10700)

## [0.9.144] - 2026-11-03 — Événements de la page Décisions sur deux lignes au lieu de trois, heure alignée à droite

Notifications des sessions, documentation, gestion des versions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10701-L10736)

## [0.9.143] - 2026-11-03 — Prévention des débordements de la fenêtre flottante sur écran étroit avec JS et CSS

Validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10737-L10757)

## [0.9.142] - 2026-11-03 — Repérage d’un manque d’espace dans les réglages sur une colonne en affichage étroit

Réglages, contrôles avant publication, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10758-L10786)

## [0.9.141] - 2026-11-03 — Contrôle automatique de la fidélité des captures

Contrôles avant publication, exécution isolée, gestion des identifiants. Repères techniques — `triageSignals`, `test/preview-contract.test.mjs`, `isolation.totalBytes`, `totalBytes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10787-L10812)

## [0.9.140] - 2026-11-03 — Recette visuelle de la page Diagnostic et remplacement de « N » par une indication précise

Diagnostic, notifications des sessions, réglages. Repères techniques — `triageSignals`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10813-L10848)

## [0.9.139] - 2026-11-03 — Carte de nouvel essai après échec de lecture, largeur de formulaire limitée et accès clavier à la fenêtre flottante

Résistance aux pannes, panneau de suivi, contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10849-L10871)

## [0.9.138] - 2026-11-03 — Choix du début et de la fin des plages actives avec deux sélecteurs d’heure

Contrôles avant publication, notifications des sessions, validation automatique. Repères techniques — `HoursField`, `DOCK_CSS`, `PORTED_CSS`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10872-L10902)

## [0.9.137] - 2026-11-03 — Détection des titres de section avec icône 4 fois trop hauts

Réglages. Repères techniques — `getBoundingClientRect`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10903-L10933)

## [0.9.136] - 2026-11-03 — Alignement de la vue d’ensemble sur le modèle officiel pour l’en-tête, les indicateurs et les espacements

Maintenance de SuperAgent. Repères techniques — `sectionsForTheme`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10934-L10964)

## [0.9.135] - 2026-11-03 — Vérification des captures de la fenêtre flottante dans un navigateur sans interface, dans les deux thèmes

Contrôles avant publication, gestion des identifiants. Repères techniques — `render-preview.mjs`, `client.js`, `audit-preview.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L10965-L11001)

## [0.9.134] - 2026-11-03 — Refonte de la fenêtre de la couronne de satellites selon la carte récapitulative officielle

Notifications des sessions, exécution isolée, gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11002-L11032)

## [0.9.133] - 2026-11-03 — Classement des codes d’erreur système et collecte d’exemples de messages inconnus

Reprise des livraisons, installation, validation automatique. Repères techniques — `doc/api/errors.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11033-L11059)

## [0.9.132] - 2026-11-03 — Diagnostic explicite d’une page web renvoyée par le proxy à la place du JSON

Reprise des livraisons, gestion des identifiants, résistance aux pannes. Repères techniques — `ReferenceError`, `deferReason`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11060-L11084)

## [0.9.131] - 2026-11-03 — Distinction des refus d’accès et des limitations de débit parmi les erreurs 403

Gestion des identifiants, intégration GitHub, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11085-L11116)

## [0.9.130] - 2026-11-03 — Vérification après redémarrage dans l’hôte et détection d’erreurs persistantes sur les veilles en pause

Panneau de suivi, résistance aux pannes, données persistantes. Repères techniques — `lastError`, `nextAt`, `lastErrorAt`, `consecutiveFailures`, `needsReauth`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11117-L11143)

## [0.9.129] - 2026-11-03 — Reconnaissance du message Windows lorsque la commande gh est introuvable

Compatibilité Windows, diagnostic, résistance aux pannes. Repères techniques — `classifyGhError`, `watch_doctor`, `RETRY_SLOW_CAP_MINUTES`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11144-L11172)

## [0.9.128] - 2026-11-03 — Raccordement de quatre valeurs fixes du panneau à leurs sources réelles

Panneau de suivi, notifications des sessions, intégration GitHub. Repères techniques — `en.wikipedia.org`, `raw.githubusercontent.com`, `policy-numbers-have-one-home.md`, `defaults-are-data-not-copy.md`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11173-L11198)

## [0.9.127] - 2026-11-03 — Lecture des valeurs par défaut du panneau depuis `/state`

Exécution isolée, panneau de suivi, documentation. Repères techniques — `client.js`, `lib/index.js`, `body.defaults`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11199-L11229)

## [0.9.126] - 2026-11-03 — Centralisation du coupe-circuit dans `run()` pour tous les appels

Gestion des identifiants, acquittement, validation automatique. Repères techniques — `repo_here`, `watch_ack`, `policy-numbers-have-one-home.md`, `AUTH_BROKEN_REPLY`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11230-L11255)

## [0.9.125] - 2026-11-03 — Suspension des requêtes par coupe-circuit en cas d’identifiants invalides

Gestion des identifiants, résistance aux pannes, intégration GitHub. Repères techniques — `repo_here`, `diagnoseEmptyBody`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11256-L11284)

## [0.9.124] - 2026-11-03 — Détection dans l’hôte d’un jeton expiré attribué à tort au proxy

Gestion des identifiants, résistance aux pannes, intégration GitHub. Repères techniques — `nextAt`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11285-L11315)

## [0.9.123] - 2026-11-03 — Affichage dynamique du délai de 2 heures après ralentissement

Panneau de suivi, acquittement, contrôles avant publication. Repères techniques — `backoffLimit`, `nextDelayMs`, `lib/watch.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11316-L11339)

## [0.9.122] - 2026-11-03 — Affichage du nombre d’échecs et de l’heure de la prochaine tentative

Reprise des livraisons, résistance aux pannes, panneau de suivi. Repères techniques — `RETRY_BUDGET_ATTEMPTS`, `consecutiveFailures`, `nextAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11340-L11366)

## [0.9.121] - 2026-11-03 — Espacement des tentatives à 2 heures après 6 échecs consécutifs pour préserver le quota

Reprise des livraisons, résistance aux pannes, diagnostic. Repères techniques — `nextDelayMs`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11367-L11397)

## [0.9.120] - 2026-11-03 — Affichage unique de la section « Étape suivante » dans les réveils groupés

Éviter de répéter plusieurs fois la même instruction. Repères techniques — `raw.githubusercontent.com`, `api.github.com`, `sre.google`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11398-L11428)

## [0.9.119] - 2026-11-03 — Signalement distinct des identifiants invalides nécessitant une intervention

Intégration GitHub, résistance aux pannes, gestion des identifiants. Repères techniques — `permanentBackoffMs`, `needsReauth`, `watch_doctor`, `raw.githubusercontent.com`, `api.github.com`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11429-L11454)

## [0.9.118] - 2026-11-03 — Tests unitaires accélérés de 101 à 1,6 seconde après retrait de l’attente inutile de gh

Gestion des identifiants, validation automatique, contrôles avant publication. Repères techniques — `watch_start`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11455-L11486)

## [0.9.117] - 2026-11-03 — Détection après redémarrage d’une erreur persistante hors des plages actives

Résistance aux pannes, panneau de suivi, diagnostic. Repères techniques — `lastError`, `lastErrorAt`, `consecutiveFailures`, `nextAt`, `lastDeferred`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11487-L11513)

## [0.9.116] - 2026-11-03 — Interprétation des erreurs 404 et correction d’un test défaillant à l’aube

Intégration GitHub, validation automatique, contrôles avant publication. Repères techniques — `repo_here`, `NaN`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11514-L11541)

## [0.9.115] - 2026-11-03 — Ajout d’une action conseillée et d’un champ kind exploitable en cas d’échec de l’outil `github`

Intégration GitHub, résistance aux pannes, validation automatique. Repères techniques — `lib/gh-format.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11542-L11568)

## [0.9.114] - 2026-11-03 — Application des recommandations GitHub sur x-poll-interval et les délais après erreur permanente

Réglages, intégration GitHub, résistance aux pannes. Repères techniques — `parseGhInclude`, `nextAt`, `permanentBackoffMs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11569-L11591)

## [0.9.113] - 2026-11-03 — Révision des statuts HTTP sans erreur et prise en compte du code 204

Reprise des livraisons, validation automatique. Repères techniques — `pollOnce`, `lastError`, `parseGhInclude`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11592-L11610)

## [0.9.112] - 2026-11-03 — Affichage de l’âge des erreurs et marquage des entrées de plus d’une heure

Résistance aux pannes, panneau de suivi, réglages. Repères techniques — `lastError`, `lastErrorAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11611-L11624)

## [0.9.111] - 2026-11-03 — Traitement des erreurs persistantes après pause et contrôle des codes de sortie dans tout le dépôt

Dater les observations antérieures à la pause. Repères techniques — `lastError`, `deferReason`, `lastDeferred`, `consecutiveFailures`, `nextAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11625-L11644)

## [0.9.110] - 2026-11-02 — Correction de la fausse alerte « gh: HTTP 304 » classée parmi les erreurs inconnues

Résistance aux pannes, panneau de suivi, intégration GitHub. Repères techniques — `classifyGhError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11645-L11670)

## [0.9.109] - 2026-11-02 — Cinq contre-exemples de régression et détection d’un contrôle réussi à tort

Retourner un code d’échec après avoir détecté une anomalie. Repères techniques — `scripts/regression-list.mjs`, `scripts/regression-cases.mjs`, `audit-duplicate-copy.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11671-L11700)

## [0.9.108] - 2026-11-02 — Tableau généré des contrôles omis par `--fast`

Documenter les contrôles exécutés en mode rapide. Repères techniques — `scripts/preflight-modes.mjs`, `scripts/render-preflight-modes.mjs`, `docs/preflight-modes.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11701-L11724)

## [0.9.107] - 2026-11-02 — Durée du preflight complet réduite de 84 à 28 secondes

Contrôles avant publication, routage entre sessions, documentation. Repères techniques — `scripts/audit-readme-tests.mjs`, `scripts/audit-syntax.mjs`, `test/routes.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11725-L11752)

## [0.9.106] - 2026-11-02 — Clarification du partage de l’étiquette ack entre deux sessions surveillant le même dépôt

Acquittement, panneau de suivi, synchronisation des tickets. Repères techniques — `watch_start`, `ackLabel`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11753-L11769)

## [0.9.105] - 2026-11-02 — Vérification de quatre scénarios après suppression de l’étiquette ack

Suivi des positions, acquittement, validation automatique. Repères techniques — `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11770-L11792)

## [0.9.104] - 2026-11-02 — Correction des quatre compteurs de synthèse, du double comptage et de l’omission des veilles hors plage

Vérifier que la somme des compteurs correspond au total. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11793-L11820)

## [0.9.103] - 2026-11-02 — Détection automatique des répétitions après 22 mentions dans 232 entrées du CHANGELOG

Transformer les défauts répétés en contrôles automatiques. Repères techniques — `scripts/audit-duplicate-copy.mjs`, `client.js`, `ISOLATED_HINT`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11821-L11846)

## [0.9.102] - 2026-11-02 — Échec du contrôle des paquets npm installables mais incomplets

Contrôler les fichiers inclus et exclus du paquet. Repères techniques — `lib/body.js`, `scripts/audit-pack.mjs`, `package.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11847-L11876)

## [0.9.101] - 2026-11-02 — Intégration de 8 groupes de vérifications du README aux contrôles de publication

Vérifier les chiffres du README à partir du code. Repères techniques — `scripts/verify-readme-claims.mjs`, `watchers.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11877-L11901)

## [0.9.100] - 2026-11-02 — Mesure du statut 304 sur 12 requêtes en 60 secondes, avec seulement 2 transferts du corps

Panneau de suivi, validation automatique, contrôles avant publication. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11902-L11928)

## [0.9.99] - 2026-11-02 — Priorité aux exceptions dans trace et résumé des cas ordinaires en deux lignes

Notifications des sessions, résistance aux pannes, suivi des positions. Repères techniques — `watch_trace`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11929-L11942)

## [0.9.98] - 2026-11-02 — Ajout du bouton « Étape suivante » près des erreurs

Placer l’action de récupération près de l’erreur. Repères techniques — `lastErrorKind`, `classifyGhError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11943-L11962)

## [0.9.97] - 2026-11-02 — Sauvegarde dès la première écriture pour éviter une perte totale en cas de corruption de l’état

Diagnostic, validation automatique. Repères techniques — `writeState`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11963-L11982)

## [0.9.96] - 2026-11-02 — Distinction entre redémarrage récent et perte du minuteur

Résistance aux pannes, validation automatique, mise à jour de DSH. Repères techniques — `lastPoll`, `PROCESS_STARTED_AT`, `state.server.startedAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11983-L11998)

## [0.9.95] - 2026-11-02 — Mesure sur 20 veilles pendant 30 jours, volume réduit de 204 à 165 Ko

Contrôles avant publication. Repères techniques — `scripts/measure-growth.mjs`, `absorbedLog`, `pruneSeen`, `maxEntries`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L11999-L12022)

## [0.9.94] - 2026-11-02 — Signalement distinct des renommages et transferts de dépôt

Diagnostic, résistance aux pannes, intégration GitHub. Repères techniques — `classifyGhError`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12023-L12038)

## [0.9.93] - 2026-11-02 — Affichage des autres sessions surveillant le même dépôt

Panneau de suivi, validation automatique, notifications des sessions. Repères techniques — `statusView`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12039-L12058)

## [0.9.92] - 2026-11-02 — Limite de 20 veilles par session et validation intégrale des demandes groupées

Mise à jour de DSH, validation automatique. Repères techniques — `SyntaxError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12059-L12077)

## [0.9.91] - 2026-11-02 — Libellé explicite de la vue des 5 derniers réveils

Notifications des sessions, validation automatique, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12078-L12093)

## [0.9.90] - 2026-11-02 — Signalement des éléments déjà notifiés dans les messages de réveil

Validation automatique. Repères techniques — `entry.history`, `seenBefore`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12094-L12107)

## [0.9.89] - 2026-11-02 — Ajout de plusieurs dépôts en un seul appel à watch_start

Validation automatique. Repères techniques — `watch_start`, `contract-stability.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12108-L12127)

## [0.9.88] - 2026-11-02 — Mesure de /state pour 100 veilles, de 347 à 143 Ko après plafonnement des événements

Mesurer la taille de /state avant de retirer des données. Repères techniques — `scripts/measure-state.mjs`, `statusView`, `filteredLog`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12128-L12154)

## [0.9.87] - 2026-11-02 — Tri des éléments à surveiller par gravité, avec priorité aux risques de perte de messages

Ordonner la liste des points à vérifier. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12155-L12179)

## [0.9.86] - 2026-11-02 — Résumé des veilles normales et détail des anomalies dans la sortie texte de watch_status

Résistance aux pannes, mise à jour de DSH, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12180-L12194)

## [0.9.85] - 2026-11-02 — Guide des trois premières lectures de la base de connaissances et contrôle associé

Contrôles avant publication, documentation, résistance aux pannes. Repères techniques — `docs/kb/README.md`, `check-docs.mjs`, `countMismatch`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12195-L12210)

## [0.9.84] - 2026-11-02 — Distinction des deux types d’échecs de l’acquittement ack selon la possibilité de reprise automatique

Acquittement, résistance aux pannes, reprise des livraisons. Repères techniques — `watch_ack`, `classifyGhError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12211-L12233)

## [0.9.83] - 2026-11-02 — Suppression des renvois à des commandes absentes dans le guide de démarrage

Validation automatique. Repères techniques — `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12234-L12252)

## [0.9.82] - 2026-11-02 — Justification obligatoire de chaque skip et détection des return silencieux dans les tests

Validation automatique, contrôles avant publication, compatibilité Windows. Repères techniques — `scripts/audit-test-skips.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12253-L12275)

## [0.9.81] - 2026-11-02 — Contrôle effectif du nettoyage des fichiers temporaires de scripts/

Contrôles avant publication, validation automatique. Repères techniques — `clean-tmp.mjs`, `audit-tmp-dirs.mjs`, `rmSync`, `unlinkSync`, `noopSync`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12276-L12291)

## [0.9.80] - 2026-11-02 — Évaluation du contrôle de contenu des mentions « ✅ Réalisé » et abandon comme critère bloquant

Documentation, contrôles avant publication, diagnostic. Repères techniques — `watch_doctor`, `README.md`, `CHANGELOG.md`, `docs/kb/audit-false-positives.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12292-L12308)

## [0.9.79] - 2026-11-02 — Vérification dans les deux sens des engagements des outils et du tableau de référence

Contrôles avant publication. Repères techniques — `scripts/audit-promises.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12309-L12327)

## [0.9.78] - 2026-11-02 — Identification précise dans trace des événements absorbés pendant le délai de repos

Notifications des sessions, validation automatique, suivi des positions. Repères techniques — `watch_trace`, `itemTrace`, `contract-stability.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12328-L12345)

## [0.9.77] - 2026-11-02 — Deux diagnostics supplémentaires dans doctor pour les minuteurs perdus et les répertoires isolés non inscriptibles

Exécution isolée, résistance aux pannes, diagnostic. Repères techniques — `watch_doctor`, `setInterval`, `lastPoll`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12346-L12362)

## [0.9.76] - 2026-11-02 — Suppression de la justification du regroupement en présence d’un seul changement

Mise à jour de DSH, validation automatique. Repères techniques — `formatWatchText`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12363-L12376)

## [0.9.75] - 2026-11-02 — Contrôle réciproque du vocabulaire du panneau et du glossaire avant publication

Panneau de suivi, contrôles avant publication. Repères techniques — `scripts/audit-glossary.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12377-L12396)

## [0.9.74] - 2026-11-02 — Suppression du jargon interne au premier lancement

Panneau de suivi, gestion des identifiants, suivi des positions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12397-L12414)

## [0.9.73] - 2026-11-02 — Couverture de 26/26 contrôles par injection et correction d’un échec renvoyant le code de sortie 0

Routage entre sessions, contrôles avant publication, compatibilité Windows. Repères techniques — `scripts/audit-routes.mjs`, `pathToFileURL`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12415-L12433)

## [0.9.72] - 2026-11-02 — Couverture portée à 24/26 par injection, avec l’aperçu des deux thèmes et la liste de recette

Contrôles avant publication, routage entre sessions. Repères techniques — `scripts/audit-preview.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12434-L12448)

## [0.9.71] - 2026-11-02 — Correction du motif de détection des fichiers indésirables dans le paquet

Contrôles avant publication, acquittement. Repères techniques — `scripts/audit-pack.mjs`, `scripts/audit-tmp-dirs.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12449-L12472)

## [0.9.70] - 2026-11-02 — Couverture portée de 15 à 20/26 et justification des exemptions d’injection

Routage entre sessions, documentation, exécution isolée. Repères techniques — `gate-coverage.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12473-L12493)

## [0.9.69] - 2026-11-02 — Retrait d’un caractère de retour arrière dans l’expression de détection des couleurs fixes

Contrôles avant publication, gestion des identifiants, validation automatique. Repères techniques — `scripts/ui-audit.mjs`, `badgeOn/badgeOff/err/ok`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12494-L12516)

## [0.9.68] - 2026-11-02 — Détection d’un indicateur potentiellement inopérant par les tests de mutation

Contrôles avant publication. Repères techniques — `gate-coverage.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12517-L12531)

## [0.9.67] - 2026-11-02 — Pilotage des injections par tableau et affichage de la couverture

Contrôles avant publication, documentation. Repères techniques — `test/fixtures/gate-coverage.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12532-L12547)

## [0.9.66] - 2026-11-02 — Extension de l’autocontrôle à 8 injections et réduction du temps d’exécution

Routage entre sessions, contrôles avant publication, gestion des versions. Repères techniques — `CLIENT_VERSION`, `meta.test.mjs`, `routes.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12548-L12570)

## [0.9.65] - 2026-11-02 — Autocontrôle par injection de 4 défauts pour confirmer les échecs attendus

Introduire une anomalie pour vérifier qu’un contrôle la détecte. Repères techniques — `scripts/verify-gates.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12571-L12595)

## [0.9.64] - 2026-11-02 — Contrôle automatique des conseils d’erreur, avec une action explicite en 60 caractères maximum

Contrôles avant publication, panneau de suivi, gestion des versions. Repères techniques — `scripts/audit-error-hints.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12596-L12615)

## [0.9.63] - 2026-11-02 — Préservation des conseils lors de la troncature des erreurs dans les trois vues

Panneau de suivi, validation automatique. Repères techniques — `lastError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12616-L12631)

## [0.9.62] - 2026-11-02 — Action suivante obligatoire pour chaque catégorie d’erreur

Proposer une action même pour une erreur imprévue. Repères techniques — `classifyGhError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12632-L12648)

## [0.9.61] - 2026-11-02 — Remplacement de 3 termes techniques et ajout de 3 entrées au glossaire

Expliquer les termes techniques du panneau. Repères techniques — `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12649-L12665)

## [0.9.60] - 2026-11-02 — Détection de 1654 répertoires temporaires laissés par les tests sur le poste

Nettoyer les répertoires temporaires des tests. Repères techniques — `test/fixtures/tmpdir.mjs`, `scripts/clean-tmp.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12666-L12684)

## [0.9.59] - 2026-11-02 — Passage hors ligne du dernier test unitaire dépendant du réseau pour éliminer les échecs intermittents

Contrôles avant publication, validation automatique. Repères techniques — `registry.npmjs.org`, `checkUpdate`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12685-L12697)

## [0.9.58] - 2026-11-02 — Limitation à 3 des textes dépassant 80 caractères

Panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12698-L12722)

## [0.9.57] - 2026-11-02 — Deux défauts repérés lors de la relecture des 10 textes les plus longs

Validation automatique, panneau de suivi. Repères techniques — `watcher.repo`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12723-L12742)

## [0.9.56] - 2026-11-02 — Restauration du README vidé accidentellement et documentation de la cause dans la base de connaissances

Documentation, gestion des versions, panneau de suivi. Repères techniques — `test/fixtures/panel-harness.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12743-L12769)

## [0.9.55] - 2026-11-02 — Ajout d’un instantané de 129 lignes des textes du panneau

Panneau de suivi, contrôles avant publication, notifications des sessions. Repères techniques — `test/fixtures/panel-harness.mjs`, `scripts/render-panel-copy.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12770-L12785)

## [0.9.54] - 2026-11-02 — Ajout des scénarios d’échec et d’absence de réveil au script de simulation

Panneau de suivi, notifications des sessions, reprise des livraisons. Repères techniques — `first-run.mjs`, `classifyGhError`, `decideWake`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12786-L12806)

## [0.9.53] - 2026-11-02 — Ajout du scénario avec éléments ignorés qui masquait un défaut depuis deux heures

Acquittement, mise à jour de DSH. Repères techniques — `first-run.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12807-L12822)

## [0.9.52] - 2026-11-02 — Correction du compteur cumulé des éléments ignorés et affichage du total

Notifications des sessions, suivi des contributions, acquittement. Repères techniques — `filterCounts`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12823-L12837)

## [0.9.51] - 2026-11-02 — Vérification des preuves de la liste de recette et détection de 4 références erronées

Gestion des identifiants, mise à jour de DSH, acquittement. Repères techniques — `render-acceptance.mjs`, `profile-link.md`, `version-skew.md`, `route-resilience.md`, `limits-must-track-code.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12838-L12854)

## [0.9.50] - 2026-11-02 — Liste de recette précisant le défaut visé par chaque contrôle

Expliquer les contrôles bloquants. Repères techniques — `scripts/render-acceptance.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12855-L12869)

## [0.9.49] - 2026-11-02 — Audit des assertions conditionnelles dans 15 fichiers de test, 1 défaut confirmé

Contrôles avant publication, validation automatique. Repères techniques — `scripts/audit-conditional-asserts.mjs`, `hintPart`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12870-L12886)

## [0.9.48] - 2026-11-02 — Transfert du contrat JSON des tests vers `docs/contrat-json.fr.md`

Éviter les assertions qui peuvent être ignorées en silence. Repères techniques — `scripts/render-contract.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12887-L12904)

## [0.9.47] - 2026-11-02 — Inventaire des champs dont la stabilité est garantie

Préciser la stabilité de chaque champ du contrat. Repères techniques — `schemaVersion`, `test/fixtures/contract-stability.json`, `watch_stop`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12905-L12922)

## [0.9.46] - 2026-11-02 — Résultats JSON pour les outils d’écriture et indication explicite de la réussite

Acquittement, mise à jour de DSH, résistance aux pannes. Repères techniques — `watch_start`, `watch_stop`, `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12923-L12942)

## [0.9.45] - 2026-11-02 — Détection automatique des écarts entre les 136 tests annoncés par le README et les 181 exécutés

Tenir à jour les chiffres cités dans les documents. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12943-L12964)

## [0.9.44] - 2026-11-02 — Harmonisation des trois outils de lecture avec `format=json` et `schemaVersion`

Diagnostic, validation automatique. Repères techniques — `watch_doctor`, `watch_trace`, `watch_status`, `schemaVersion`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12965-L12980)

## [0.9.43] - 2026-11-02 — Prise en charge de `format=json` par `watch_status` avec deux rendus des mêmes données

Validation automatique. Repères techniques — `watch_status`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12981-L12996)

## [0.9.42] - 2026-11-02 — Ajout de champs de diagnostic à `watch_status` pour l’autodiagnostic de l’agent

Panneau de suivi, diagnostic, validation automatique. Repères techniques — `deferReason`, `silentWakes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L12997-L13022)

## [0.9.41] - 2026-11-02 — Ajout à `watch_start` de trois paramètres déjà disponibles dans le panneau

Vérifier la cohérence des possibilités du panneau et des outils. Repères techniques — `tool.parameters.properties`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13023-L13046)

## [0.9.40] - 2026-11-02 — Tableau de correspondance des règles entre les outils et le panneau

Exécution isolée, panneau de suivi, notifications des sessions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13047-L13065)

## [0.9.39] - 2026-11-02 — Explication des suites du réveil dans le panneau

Acquittement, panneau de suivi, notifications des sessions. Repères techniques — `watch_ack`, `AGENTS.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13066-L13084)

## [0.9.38] - 2026-11-02 — Audit de cohérence de docs/ et retrait d’un contrôle générant trop de fausses alertes

Réduire les faux positifs des audits. Repères techniques — `lib/client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13085-L13108)

## [0.9.37] - 2026-11-02 — Limite de 120 caractères par ligne de réveil avec prise en compte des caractères multioctets

Mesurer la longueur des textes en caractères. Repères techniques — `scripts/audit-line-length.mjs`, `formatWatchText`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13109-L13128)

## [0.9.36] - 2026-11-02 — Contrôle de densité avec un maximum de 6 sections sur le premier écran

Limiter la densité du premier écran. Repères techniques — `scripts/audit-density.mjs`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13129-L13146)

## [0.9.35] - 2026-11-02 — Seuil volontairement élevé pour signaler une activité quotidienne inhabituelle

Panneau de suivi, résistance aux pannes, validation automatique. Repères techniques — `busierThanUsual`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13147-L13169)

## [0.9.34] - 2026-11-02 — Historique minimal limité à une valeur par jour

Panneau de suivi, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13170-L13190)

## [0.9.33] - 2026-11-02 — Affichage du plafond chiffré lorsqu’une limite est atteinte

Chiffrer les recommandations. Repères techniques — `suggestSessionCap`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13191-L13213)

## [0.9.32] - 2026-11-02 — Contrôle des identifiants documentés et ajout des trois niveaux de limites au README

Détecter les identifiants périmés dans les documents. Repères techniques — `scripts/audit-claims-consistency.mjs`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13214-L13235)

## [0.9.31] - 2026-11-02 — Traçabilité dans le panneau avec la route `/trace`, portant le total de 8 à 9 routes

Validation automatique, routage entre sessions, panneau de suivi. Repères techniques — `lastReported`, `itemTrace`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13236-L13252)

## [0.9.30] - 2026-11-02 — Traçabilité d’un élément avec l’outil `watch_trace` et le script `trace-item`

Notifications des sessions, suivi des positions, validation automatique. Repères techniques — `filteredLog`, `watch_trace`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13253-L13274)

## [0.9.29] - 2026-11-02 — Calcul et affichage du délai avant réveil

Contrôles avant publication, notifications des sessions, reprise des livraisons. Repères techniques — `scripts/explain-latency.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13275-L13298)

## [0.9.28] - 2026-11-02 — Validation de l’isolation concurrente et suppression des traces du répertoire isolé dans `git status`

Tester l’indépendance des exécutions concurrentes. Repères techniques — `scripts/verify-concurrency.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13299-L13326)

## [0.9.27] - 2026-11-02 — Validation locale du parcours d’exécution isolée en 9 étapes

Vérifier le cycle complet d’un worktree. Repères techniques — `scripts/verify-isolation.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13327-L13356)

## [0.9.26] - 2026-11-02 — Instantané des textes visibles pour détecter les modifications involontaires

Prendre un instantané des textes lus par les utilisateurs. Repères techniques — `scripts/first-run.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13357-L13376)

## [0.9.25] - 2026-11-02 — Doublons détectés dans le message de réveil dès la première simulation

Notifications des sessions, validation automatique, suivi des contributions. Repères techniques — `scripts/first-run.mjs`, `lib/watch.js`, `batchFresh`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13377-L13401)

## [0.9.24] - 2026-11-02 — Vérification croisée des chemins des fichiers de la base de connaissances (KB), 1 écart détecté

Contrôles avant publication, documentation. Repères techniques — `existsSync`, `UPDATING.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13402-L13421)

## [0.9.23] - 2026-11-02 — Vérification des mentions ✅ de la base de connaissances dans le CHANGELOG

Vérifier les déclarations de mise en œuvre de la base. Repères techniques — `scripts/audit-kb-claims.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13422-L13443)

## [0.9.22] - 2026-11-02 — Filtrage des pauses par code de motif

Validation automatique, panneau de suivi, intégration GitHub. Repères techniques — `deferReason`, `reasonFilter`, `DEFER_LABELS`, `useState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13444-L13462)

## [0.9.21] - 2026-11-02 — Identification des motifs par code indépendant du texte affiché

Validation automatique, notifications des sessions. Repères techniques — `entry.deferReason`, `deferReason`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13463-L13486)

## [0.9.20] - 2026-11-02 — Affichage du nombre de réveils encore disponibles pour la session

Notifications des sessions, panneau de suivi, routage entre sessions. Repères techniques — `sessionWakesLastHour`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13487-L13507)

## [0.9.19] - 2026-11-02 — Vérification hors ligne pendant une heure de la compatibilité des quotas, du regroupement et de la déduplication

Notifications des sessions, documentation. Repères techniques — `scripts/simulate-hour.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13508-L13533)

## [0.9.18] - 2026-11-02 — Réorganisation de l’index de la base de connaissances en 9 rubriques à partir d’un tableau de 66 lignes

Documentation, gestion des versions, contrôles avant publication. Repères techniques — `check-docs.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13534-L13558)

## [0.9.17] - 2026-11-02 — Extension des contrôles à six parcours et détection de deux formulations contradictoires

Panneau de suivi, validation automatique, notifications des sessions. Repères techniques — `repoStructureNote`, `repoBadges`, `durationText`, `accessNote`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13559-L13582)

## [0.9.16] - 2026-11-02 — Audit d’utilisabilité et détection des dépôts en lecture seule absents des éléments à surveiller

Validation automatique, lecture des commentaires, notifications des sessions. Repères techniques — `scripts/audit-ux-copy.mjs`, `accessNote`, `repoBadges`, `durationText`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13583-L13602)

## [0.9.15] - 2026-11-02 — Filtre en un clic pour afficher uniquement les veilles en anomalie

Validation automatique. Repères techniques — `lastError`, `problemsOnly`, `deskQueue`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13603-L13623)

## [0.9.14] - 2026-11-02 — Noms de dépôts cliquables dans la vue « Par dépôt »

Validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13624-L13644)

## [0.9.13] - 2026-11-02 — Ajout d’une synthèse par dépôt à la vue d’ensemble

Validation automatique, notifications des sessions. Repères techniques — `repoBadges`, `gh-format.js`, `watch.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13645-L13666)

## [0.9.12] - 2026-11-02 — Action proposée après un réveil sans réponse

Validation automatique, acquittement, documentation. Repères techniques — `useState`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13667-L13686)

## [0.9.11] - 2026-11-02 — Signalement des réveils restés sans réponse

Acquittement, notifications des sessions, panneau de suivi. Repères techniques — `watch_ack`, `wakeTimes`, `AGENTS.md`, `silentStreak`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13687-L13707)

## [0.9.10] - 2026-11-02 — Affichage de la durée des événements

Mise à jour de DSH, panneau de suivi, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13708-L13728)

## [0.9.9] - 2026-11-02 — Regroupement des événements consécutifs de même type avec leur nombre d’occurrences

Notifications des sessions, mise à jour de DSH, panneau de suivi. Repères techniques — `pushEvent`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13729-L13749)

## [0.9.8] - 2026-11-02 — Explication de l’absence de réveil dans la chronologie du cycle

Panneau de suivi, résistance aux pannes, validation automatique. Repères techniques — `lastDeferred`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13750-L13771)

## [0.9.7] - 2026-11-02 — Réduction des appels à git pour le nettoyage des copies isolées sous le quota

Exécution isolée, notifications des sessions, mise à jour de DSH. Repères techniques — `entry.lastCleanupAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13772-L13794)

## [0.9.6] - 2026-11-02 — Suppression des créations inutiles de copies isolées lorsque la session est occupée

Exécution isolée, validation automatique, panneau de suivi. Repères techniques — `pollOnce`, `test/wake-order.test.mjs`, `prepareIsolation`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13795-L13813)

## [0.9.5] - 2026-11-02 — Correction de la perte de messages introduite dans la version 0.9.3

Reprise des livraisons, suivi des positions, validation automatique. Repères techniques — `wakeMerged`, `decideWake`, `wakeTimes`, `DSH_SUPERAGENT_WAKE_WINDOW_MS`, `test/wake-accounting.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13814-L13834)

## [0.9.4] - 2026-11-02 — Déduplication après regroupement de trois réveils, de 1065 à 575 caractères

Notifications des sessions, validation automatique. Repères techniques — `mergeWakeTexts`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13835-L13857)

## [0.9.3] - 2026-11-02 — Regroupement des réveils d’une même session en un seul message

Notifications des sessions, mise à jour de DSH, résistance aux pannes. Repères techniques — `decideWake`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13858-L13886)

## [0.9.2] - 2026-11-02 — Plafond de réveils par session couvrant le cumul de plusieurs veilles

Notifications des sessions, exécution isolée, panneau de suivi. Repères techniques — `ResourceQuota`, `maxWakesPerHour`, `entry.wakeTimes`, `sessionMaxWakes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13887-L13908)

## [0.9.1] - 2026-11-02 — Correction d’une limite connue erronée et ajout de trois limites manquantes

Maintenir les limites documentées avec le code. Repères techniques — `docs/whats-new-0.9.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13909-L13929)

## [0.9.0] - 2026-11-02 — Plafonnement du nombre de copies isolées à 5 au lieu de 432 dans le pire cas

Exécution isolée, panneau de suivi, réglages. Repères techniques — `staleWorktrees`, `keepCount`, `entry.maxIsolated`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13930-L13951)

## [0.8.99] - 2026-11-02 — Affichage du délai restant lorsque le plafond horaire est atteint

Notifications des sessions, validation automatique. Repères techniques — `pruneWakeTimes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13952-L13972)

## [0.8.98] - 2026-11-02 — Suppression des appels API hors plage active, soit plus de 800 requêtes évitées par nuit

Validation automatique, mise à jour de DSH, intégration GitHub. Repères techniques — `pollOnce`, `activeHours`, `nextAt`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13973-L13997)

## [0.8.97] - 2026-11-02 — Indication de la marche à suivre dans les messages d’erreur

Panneau de suivi, diagnostic, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L13998-L14023)

## [0.8.96] - 2026-11-02 — Maintien de la structure d’index.js après mesure et ajout d’un audit documentaire

Documentation, contrôles avant publication, routage entre sessions. Repères techniques — `scripts/check-docs.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14024-L14052)

## [0.8.95] - 2026-11-02 — Découpage de watch.js par domaine de modification, de 883 à 486 lignes

Contrôles avant publication, validation automatique, suivi des positions. Repères techniques — `lib/watch.js`, `formatWatchText`, `lib/gh-format.js`, `watch.js`, `index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14053-L14083)

## [0.8.94] - 2026-11-02 — Indication en haut du panneau du besoin de redémarrage

Gestion des versions, diagnostic, mise à jour de DSH. Repères techniques — `observedGeneration`, `watch_doctor`, `installedVersion`, `runningVersion`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14084-L14103)

## [0.8.93] - 2026-11-02 — Détection par watch_doctor des modifications en attente de redémarrage

Signaler les écarts de version dans le plugin. Repères techniques — `SERVER_VERSION`, `package.json`, `watch_doctor`, `installedVersion`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14104-L14124)

## [0.8.92] - 2026-11-02 — Vérification du chargement du nouveau code après redémarrage

Gestion des versions, exécution isolée, documentation. Repères techniques — `serverVersion`, `scripts/verify-live.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14125-L14150)

## [0.8.91] - 2026-11-02 — Guide pas à pas pour le premier réveil d’un nouvel utilisateur

Documentation, notifications des sessions, gestion des identifiants. Repères techniques — `watch_ack`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14151-L14171)

## [0.8.90] - 2026-11-02 — Présentation des nouveautés de la version 0.9 aux utilisateurs

Documentation, mise à jour de DSH. Repères techniques — `docs/whats-new-0.9.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14172-L14190)

## [0.8.89] - 2026-11-02 — Message d’attente dans la vue vide

Notifications des sessions, mise à jour de DSH, panneau de suivi. Repères techniques — `docs/optimization-plan.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14191-L14215)

## [0.8.88] - 2026-11-02 — Vérification du nombre et de la structure des éléments dans l’instantané du contrat

Validation automatique, routage entre sessions, gestion des versions. Repères techniques — `assert.snapshot`, `t.assert.snapshot`, `scripts/contract.mjs`, `test/fixtures/contract.json`, `test/contract-shape.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14216-L14241)

## [0.8.87] - 2026-11-02 — Essai de montage hors ligne avant le prochain redémarrage

Tester le chargement du plugin hors ligne. Repères techniques — `serverVersion`, `scripts/smoke-mount.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14242-L14259)

## [0.8.86] - 2026-11-02 — Évaluation de SSE sans changement retenu et constat de 47 versions de retard en production

Gestion des identifiants, panneau de suivi, gestion des versions. Repères techniques — `serverVersion`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14260-L14278)

## [0.8.85] - 2026-11-02 — Réponses conditionnelles ETag/304 de /state lorsque l’état reste inchangé

Validation automatique, panneau de suivi, intégration GitHub. Repères techniques — `updatedAt`, `makeReq`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14279-L14300)

## [0.8.84] - 2026-11-02 — Retrait de 3 champs inutilisés dans la réponse de /state

Validation automatique, panneau de suivi. Repères techniques — `client.js`, `cooldownMs`, `wakeTimes`, `lastBatch`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14301-L14321)

## [0.8.83] - 2026-11-02 — Vérification des réussites et échecs de CI levant les réserves de la revue précédente

Afficher l’état de CI d’une pull request liée. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14322-L14336)

## [0.8.82] - 2026-11-02 — Indication de la cause de blocage des PR associées

Décrire ce qui bloque une pull request. Repères techniques — `reviewDecision`, `REVIEW_REQUIRED`. Références amont — #25. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14337-L14359)

## [0.8.81] - 2026-11-02 — Identification des PR en brouillon pour éviter de les compter comme travaux en cours

Interpréter une pull request en brouillon. Repères techniques — `PullRequest.isDraft`. Références amont — #20. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14360-L14373)

## [0.8.80] - 2026-11-02 — Signalement d’une PR en cours pour éviter le travail en double

Consulter les pull requests liées au ticket. Repères techniques — `CrossReferencedEvent`. Références amont — #20, #21. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14374-L14394)

## [0.8.79] - 2026-11-02 — Affichage de l’ancienneté des demandes en attente, dont un cas de 62 jours

Choisir le seuil d’ancienneté d’un élément. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14395-L14415)

## [0.8.78] - 2026-11-02 — Tableau des signaux de tri directement accessible dans l’interface

Documenter les signaux de tri et leur interprétation. Repères techniques — `state_reason`, `lib/watch.js`, `TRIAGE_SIGNALS`, `priorityScore`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14416-L14440)

## [0.8.77] - 2026-11-02 — Marquage des demandes non attribuées sans modification implicite de leur poids

Distinguer l’affectation observée et l’hypothèse de prise en charge. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14441-L14455)

## [0.8.76] - 2026-11-02 — Possibilité de désactiver la pondération des priorités

Rendre les pondérations configurables. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14456-L14474)

## [0.8.75] - 2026-11-02 — Priorité aux éléments les plus importants d’un lot de N demandes

Synchronisation des tickets, intégration GitHub, lecture des commentaires. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14475-L14494)

## [0.8.74] - 2026-11-02 — Mise en évidence des demandes rouvertes après une décision de classement sans suite

Interpréter la réouverture d’un élément précédemment écarté. Repères techniques — `state_reason`, `not_planned`, `entry.lastReopened`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14495-L14513)

## [0.8.73] - 2026-11-02 — Maintien de l’interrogation principale sans GraphQL après mesure et conservation du script de référence

Lecture des commentaires, documentation, gestion des versions. Repères techniques — `scripts/bench-api.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14514-L14538)

## [0.8.72] - 2026-11-02 — Lecture groupée des derniers commentaires en une requête GraphQL

Synchronisation des tickets, validation automatique, lecture des commentaires. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14539-L14561)

## [0.8.71] - 2026-11-02 — Exclusion de son propre dernier commentaire des indices de prise en charge

Lecture des commentaires, intégration GitHub, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14562-L14579)

## [0.8.70] - 2026-11-02 — Indication de l’auteur du dernier commentaire dans le message de réveil

Synchronisation des tickets, lecture des commentaires, mise à jour de DSH. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14580-L14599)

## [0.8.69] - 2026-11-02 — Suggestion « Vouliez-vous saisir X ? » en cas d’erreur sur le nom du dépôt

Résistance aux pannes, intégration GitHub, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14600-L14620)

## [0.8.68] - 2026-11-02 — Signalement des problèmes du dépôt dès l’ajout

Validation automatique, synchronisation des tickets, gestion des identifiants. Repères techniques — `has_issues`, `permissions.push`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14621-L14636)

## [0.8.67] - 2026-11-02 — Filtrage par les badges de capacité et documentation des quotas distincts par ressource

Synchronisation des tickets, intégration GitHub, validation automatique. Repères techniques — `X-RateLimit-Resource`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14637-L14654)

## [0.8.66] - 2026-11-02 — Badges de capacité pour les dépôts archivés accessibles en lecture seule

Synchronisation des tickets, résistance aux pannes, lecture des commentaires. Repères techniques — `probeAccess`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14655-L14668)

## [0.8.65] - 2026-11-02 — Signalement anticipé des forks et des dépôts dont la fonction Issues est désactivée

Synchronisation des tickets, suivi des contributions, panneau de suivi. Repères techniques — `has_issues`, `parent.full_name`, `probeAccess`, `entry.repoAccess`, `repoAccess`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14669-L14688)

## [0.8.64] - 2026-11-02 — Détection des dépôts en lecture seule avant une erreur 403

Notifications des sessions, intégration GitHub, validation automatique. Repères techniques — `entry.repoAccess`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14689-L14703)

## [0.8.63] - 2026-11-02 — Affichage de la portée des jetons et avertissement en cas de droits étendus

Afficher et limiter les autorisations du jeton. Repères techniques — `tokenScopes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14704-L14726)

## [0.8.62] - 2026-11-02 — Utilisation des ACL sous Windows face aux limites de `chmod 0600`

Compatibilité Windows, gestion des identifiants, documentation. Repères techniques — `fs.chmod`, `secretsHardened`, `test/secrets-acl.test.mjs`, `hardenSecretsFile`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14727-L14750)

## [0.8.61] - 2026-11-02 — Protection des veilles contre la lecture d’un fichier d’état endommagé comme une liste vide

Validation automatique, acquittement, résistance aux pannes. Repères techniques — `watchers.json`, `watchers.json.bak`, `stateSource`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14751-L14774)

## [0.8.60] - 2026-11-02 — Durée de conservation configurable en jours et correction d’un risque de corruption de la configuration

Exécution isolée, intégration GitHub, panneau de suivi. Repères techniques — `isolateKeepDays`, `setState`, `setDraft`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14775-L14797)

## [0.8.59] - 2026-11-02 — Nettoyage des worktrees orphelins par prune et affichage de l’espace utilisé

Exécution isolée, panneau de suivi, résistance aux pannes. Repères techniques — `rmSync`, `test/worktree-prune.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14798-L14816)

## [0.8.58] - 2026-11-02 — Remplacement du critère de fin unique par trois points vérifiables séparément

Validation automatique, exécution isolée, synchronisation des tickets. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14817-L14837)

## [0.8.57] - 2026-11-02 — Justification du choix des éléments dans le message de réveil

Notifications des sessions, mise à jour de DSH, acquittement. Repères techniques — `changedTotal`, `batchLimit`, `filterCounts`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14838-L14859)

## [0.8.56] - 2026-11-02 — Consultation du détail des motifs d’exclusion

Synchronisation des tickets, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14860-L14877)

## [0.8.55] - 2026-11-02 — Explication de l’absence de réveil

Expliquer un élément écarté par les filtres. Repères techniques — `countReasons`, `filterCounts`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14878-L14895)

## [0.8.54] - 2026-11-02 — Respect de Retry-After lors d’une limitation secondaire de débit

Résistance aux pannes, intégration GitHub, validation automatique. Repères techniques — `lastDeferred`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14896-L14917)

## [0.8.53] - 2026-11-02 — Ajustement de la fréquence au quota restant pour préserver les 5000 requêtes par heure

Validation automatique, panneau de suivi, résistance aux pannes. Repères techniques — `lastDeferred`, `DSH_SUPERAGENT_STATE`, `lib/index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14918-L14937)

## [0.8.52] - 2026-11-02 — Décalage aléatoire du premier cycle pour échelonner le démarrage des veilles

Acquittement, validation automatique. Repères techniques — `inFlight`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14938-L14959)

## [0.8.51] - 2026-11-02 — Requêtes conditionnelles sans consommation du quota en l’absence de changement

Intégration GitHub, synchronisation des tickets, résistance aux pannes. Repères techniques — `parseGhInclude`, `github-conditional-requests.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14960-L14984)

## [0.8.50] - 2026-11-02 — Commande unique et contrôle automatique de l’aperçu dans les deux thèmes

Contrôles avant publication, gestion des identifiants, documentation. Repères techniques — `render-preview.mjs`, `preview-themes.html`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14985-L14997)

## [0.8.49] - 2026-11-02 — Ajout des sept derniers incidents réels au tableau de dépannage

Panneau de suivi, documentation, réglages. Repères techniques — `docs/optimization-plan.md`, `docs/ui-inventory.md`, `docs/README.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L14998-L15013)

## [0.8.48] - 2026-11-02 — Guide en trois étapes dès la première ouverture pour éviter l’écran blanc

Validation automatique, notifications des sessions, documentation. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15014-L15033)

## [0.8.47] - 2026-11-02 — Copie du diagnostic en un clic depuis le panneau lors d’un signalement

Validation automatique, panneau de suivi, gestion des versions. Repères techniques — `navigator.clipboard`, `body.text`, `onClick`, `ConfirmBtn`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15034-L15053)

## [0.8.46] - 2026-11-02 — Aperçu des deux thèmes et détection des variables de style non officielles

Gestion des identifiants, réglages, gestion des versions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15054-L15075)

## [0.8.45] - 2026-11-02 — Adoption de Field pour les formulaires et des variables de thème pour toutes les couleurs d’état

Notifications des sessions, validation automatique. Repères techniques — `settings-kit.tsx`, `PORTED_CSS`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15076-L15101)

## [0.8.44] - 2026-11-02 — Chronologie officielle dans la page Décisions et ajout de quatre composants de base

Maintenance de SuperAgent. Repères techniques — `docs/ui-inventory.md`, `thread.tsx`, `settings-kit.tsx`, `controls.tsx`, `SegmentedControl`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15102-L15129)

## [0.8.43] - 2026-11-02 — Adoption des modèles officiels pour les lignes et la page des réglages

Notifications des sessions, gestion des identifiants, mise à jour de DSH. Repères techniques — `docs/ui-inventory.md`, `TicketLine`, `rows.tsx`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15130-L15155)

## [0.8.42] - 2026-11-02 — Inventaire de l’interface et alignement des commandes clavier des fenêtres flottantes sur le modèle officiel

Panneau de suivi, réglages. Repères techniques — `docs/ui-inventory.md`, `controls.tsx`, `SegmentedControl`, `DisclosureRow`, `InfoTip`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15156-L15179)

## [0.8.41] - 2026-11-02 — Recette UI automatisée avec sept indicateurs et premier score de 100 points

Contrôles avant publication, documentation. Repères techniques — `scripts/ui-audit.mjs`, `docs/optimization-plan.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15180-L15204)

## [0.8.40] - 2026-11-02 — Correction de l’affichage des veilles actives hors des plages autorisées

Notifications des sessions, validation automatique. Repères techniques — `activeHours`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15205-L15219)

## [0.8.39] - 2026-11-02 — Signalement des nouvelles versions en haut du panneau

Gestion des versions, réglages, mise à jour de DSH. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15220-L15233)

## [0.8.38] - 2026-11-02 — Consultation de la disponibilité des mises à jour dans le panneau

Gestion des versions, mise à jour de DSH, panneau de suivi. Repères techniques — `deskQueue`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15234-L15258)

## [0.8.37] - 2026-11-02 — Préservation des veilles (watcher) dans le fichier d’état

Données persistantes, panneau de suivi, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15259-L15281)

## [0.8.36] - 2026-11-02 — Remplacement des erreurs brutes `EOF` par un message compréhensible dans le panneau

Intégration GitHub, gestion des identifiants, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15282-L15311)

## [0.8.35] - 2026-11-02 — Identification de la génération du serveur utilisée par le panneau

Panneau de suivi, validation automatique. Repères techniques — `CLIENT_NOTE_KEYS`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15312-L15336)

## [0.8.34] - 2026-11-02 — Nouvelle détection automatique après expiration du préfixe pour éviter le blocage du panneau

Panneau de suivi, reprise des livraisons, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15337-L15349)

## [0.8.33] - 2026-11-02 — Sélection par le client de l’instance serveur la plus récente selon sa version

Acquittement, gestion des versions, validation automatique. Repères techniques — `serverVersion`, `SERVER_VERSION`, `package.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15350-L15371)

## [0.8.32] - 2026-11-02 — Détection automatique du nouveau préfixe des routes après rechargement à chaud

Panneau de suivi, routage entre sessions, gestion des versions. Repères techniques — `webServer.register`, `state.server.base`, `routeBase`, `state.server.failed`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15372-L15406)

## [0.8.31] - 2026-11-02 — Refus de créer une veille inopérante après libération du contexte

Validation automatique, routage entre sessions, mise à jour de DSH. Repères techniques — `server.at`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15407-L15426)

## [0.8.30] - 2026-11-02 — Correctif 0.8.28 incomplet face au nouvel import du module lors du rechargement de l’hôte

Routage entre sessions, panneau de suivi, validation automatique. Repères techniques — `activeRoutes`, `globalThis`, `Symbol.for`, `inFlight`, `test/cross-instance.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15427-L15455)

## [0.8.29] - 2026-11-02 — Vérification de la disponibilité des routes du panneau par `watch_doctor`

Panneau de suivi, validation automatique, diagnostic. Repères techniques — `watch_status`, `state.server`, `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15456-L15473)

## [0.8.28] - 2026-11-02 — Correction des requêtes HTTP captées par l’ancienne instance et des veilles inactives dès leur création

Routage entre sessions, validation automatique, panneau de suivi. Repères techniques — `watch_start`, `activeRoutes`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15474-L15494)

## [0.8.27] - 2026-11-02 — Relecture des textes et publication groupée des versions 0.8.21–0.8.27 sur npm

Résistance aux pannes, notifications des sessions, routage entre sessions. Repères techniques — `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15495-L15508)

## [0.8.26] - 2026-11-02 — Retrait des routes à la désinstallation pour éliminer les doublons

Routage entre sessions, validation automatique, panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15509-L15520)

## [0.8.25] - 2026-11-02 — Correction de la disparition de toutes les routes après détection d’un doublon au rechargement à chaud

Routage entre sessions, panneau de suivi, résistance aux pannes. Repères techniques — `state.server.failed`, `test/route-resilience.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15521-L15540)

## [0.8.24] - 2026-11-02 — Correction du guide d’installation, la commande `npm i` seule ne chargeant pas le plugin dans DSH

Documentation, installation, intégration GitHub. Repères techniques — `dsh.bundle.patch`, `node_modules`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15541-L15561)

## [0.8.23] - 2026-11-02 — Ajout du dépannage au README et inclusion des documents liés dans le paquet

Documentation, panneau de suivi, acquittement. Repères techniques — `watch_status`, `UPDATING.md`, `CHECKLIST.md`, `MAINTENANCE.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15562-L15573)

## [0.8.22] - 2026-11-02 — Délai progressif après une exception inattendue en complément du correctif 0.8.21

Résistance aux pannes, reprise des livraisons, intégration GitHub. Repères techniques — `ctx.agents`, `intervalSec`, `pollOnce`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15574-L15593)

## [0.8.21] - 2026-11-02 — Détection dans l’hôte du défaut bloquant les réveils avec l’erreur inactive context

Notifications des sessions, résistance aux pannes, intégration GitHub. Repères techniques — `ctx.agents`, `watch_start`, `watch_stop`, `test/agents-context.test.mjs`, `watch_status`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15594-L15623)

## [0.8.20] - 2026-11-02 — Essai de démarrage à froid et confirmation des options appliquées dans les réponses des outils

Documentation, panneau de suivi, notifications des sessions. Repères techniques — `watch_start`, `watch_status`, `watch_doctor`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15624-L15648)

## [0.8.19] - 2026-11-02 — Regroupement des contrôles avant publication dans la commande `pnpm run preflight`

Contrôles avant publication, acquittement, validation automatique. Repères techniques — `scripts/preflight.mjs`, `client.js`, `cordis.patch.yml`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15649-L15665)

## [0.8.18] - 2026-11-02 — Ajout à watch_start des paramètres déjà configurables dans le panneau

Panneau de suivi, exécution isolée, documentation. Repères techniques — `watch_start`, `intervalSec`, `ignoreLabels`, `onlyAssigned`, `activeHours`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15666-L15679)

## [0.8.17] - 2026-11-02 — Alignement du README sur la possibilité de régler la limitation de débit dans le panneau

Panneau de suivi, documentation, notifications des sessions. Repères techniques — `batchLimit`, `maxWakesPerHour`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15680-L15692)

## [0.8.16] - 2026-11-02 — Détection d’un problème de contraste lors de la première visite du panneau dans un navigateur réel

Gestion des identifiants, tests dans Chromium, réglages. Repères techniques — `scripts/render-preview.mjs`, `client.js`, `preview-panel.html`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15693-L15720)

## [0.8.15] - 2026-11-02 — Réparation des liens rompus par sync-profile pour la seconde variante de l’incident 1

Gestion des versions, documentation, intégration continue. Repères techniques — `sync-profile.mjs`, `README.md`, `CHANGELOG.md`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15721-L15758)

## [0.8.14] - 2026-11-02 — Quatrième revue, 1 recommandation documentaire et 3 recommandations sur le code

Routage entre sessions, documentation, gestion des versions. Repères techniques — `bumpFailure`, `client.js`, `scripts/smoke-observe.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15759-L15790)

## [0.8.13] - 2026-11-02 — Deux défauts détectés lors du parcours complet en mode observation dans l’hôte

Synchronisation des tickets, notifications des sessions, acquittement. Repères techniques — `filteredLog`, `POLL_RESULT_FIELDS`, `persistEntry`, `lastDeferred`, `watch_ack`. Crédits — @MYCF711. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15791-L15849)

## [0.8.12] - 2026-11-02 — Quatre améliorations de l’expérience utilisateur

Routage entre sessions, validation automatique, gestion des versions. Repères techniques — `body.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15850-L15870)

## [0.8.11] - 2026-11-02 — Vérification de l’exécution isolée et de watch_doctor dans l’hôte

Exécution isolée, acquittement, notifications des sessions. Repères techniques — `watch_doctor`, `lastError`, `sessionId`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15871-L15903)

## [0.8.10] - 2026-11-02 — Incident de production, chargement du plugin empêché par un fichier absent du profil

Installation, acquittement, résistance aux pannes. Repères techniques — `lib/body.js`, `node_modules/dsh-session-superagent/lib/`, `ERR_MODULE_NOT_FOUND`, `scripts/sync-profile.mjs`, `package.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15904-L15924)

## [0.8.9] - 2026-11-01 — Deux points bloquants relevés pendant la revue finale

Validation automatique, gestion des versions, contrôles avant publication. Repères techniques — `formatWatchText`, `goalLine`, `sessionFileCache`, `rmSync`, `SegTabs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15925-L15947)

## [0.8.8] - 2026-11-01 — Résolution de deux problèmes restants de performances et de données écrites sans relecture

Notifications des sessions, panneau de suivi, validation automatique. Repères techniques — `existsSync`, `entry.goal`, `watcher.goal`, `watcher.note`, `useToast`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15948-L15961)

## [0.8.7] - 2026-11-01 — Traitement des trois points restants de la revue

Exécution isolée, notifications des sessions, panneau de suivi. Repères techniques — `StateDot`, `className`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15962-L15976)

## [0.8.6] - 2026-11-01 — Dernière correction indispensable relevée lors de la contre-vérification

Validation automatique, acquittement. Repères techniques — `ConfirmBtn`, `className`, `useAction`, `busyRef`, `test/routes.test.mjs`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L15977-L15999)

## [0.8.5] - 2026-11-01 — Correctifs après la deuxième revue approfondie

Gestion des identifiants, documentation, acquittement. Repères techniques — `docs/review-2026-11-01.md`, `labels/onlyAssigned`, `useToast`, `setState`, `ConfirmBtn`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16000-L16026)

## [0.8.4] - 2026-11-01 — Finalisation de la page Décisions et de la documentation

Notifications des sessions, validation automatique, documentation. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16027-L16040)

## [0.8.3] - 2026-11-01 — Trois derniers ajustements de l’architecture de l’information (IA) officielle

Panneau de suivi, gestion des identifiants, gestion des versions. Repères techniques — `docs/official-gui-ia.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16041-L16054)

## [0.8.2] - 2026-11-01 — Mode observation et explication des décisions de filtrage

Notifications des sessions, panneau de suivi, suivi des contributions. Repères techniques — `docs/official-gui-ia.md`, `lastDeferred`, `passesFilters`, `filterReason`, `pushFiltered`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16055-L16071)

## [0.8.1] - 2026-11-01 — Ajout de trois sections selon le rapport officiel d’architecture de l’information (IA)

Réglages, exécution isolée, gestion des identifiants. Repères techniques — `docs/official-gui-ia.md`, `usePoll`, `setInterval`, `lastError`, `lastDeferred`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16072-L16092)

## [0.8.0] - 2026-11-01 — Portage de l’interface graphique (GUI) officielle de superagent

Gestion des identifiants, exécution isolée, réglages. Repères techniques — `sidebar.panellist`, `plugins.row.config`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16093-L16119)

## [0.7.5] - 2026-11-01 — Correctifs après revue approfondie

Exécution isolée, validation automatique, notifications des sessions. Repères techniques — `docs/review-2026-11-01.md`, `recordReported`, `ReferenceError`, `lastDeferred`, `decideWake`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16120-L16140)

## [0.7.4] - 2026-11-01

Routage entre sessions, validation automatique, exécution isolée. Repères techniques — `test/routes.test.mjs`, `DSH_SUPERAGENT_STATE`, `setInterval`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16141-L16156)

## [0.7.3] - 2026-11-01

Gestion des versions, documentation, acquittement. Repères techniques — `str.replace`, `package.json`, `scripts/preview-orbit.mjs`, `test/meta.test.mjs`, `CLIENT_VERSION`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16157-L16173)

## [0.7.2] - 2026-11-01

Notifications des sessions, panneau de suivi, validation automatique. Repères techniques — `watch_doctor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16174-L16184)

## [0.7.1] - 2026-11-01

Exécution isolée, documentation, synchronisation des tickets. Repères techniques — `lastError`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16185-L16196)

## [0.7.0] - 2026-11-01

Reprise des livraisons, acquittement, résistance aux pannes. Repères techniques — `watch_ack`, `inActiveHours`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16197-L16207)

## [0.6.2] - 2026-11-01

Exécution isolée, validation automatique, résistance aux pannes. Repères techniques — `isolateKeepDays`, `lib/watch.js`, `index.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16208-L16220)

## [0.6.1] - 2026-11-01 — Trois problèmes relevés lors de la vérification de l’exécution isolée dans l’hôte

Exécution isolée, validation automatique, compatibilité Windows. Repères techniques — `entry.polling`, `lastWorktree`, `decodeBody`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16221-L16232)

## [0.6.0] - 2026-11-01

Exécution isolée, notifications des sessions, validation automatique. Repères techniques — `worktreePlan`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16233-L16243)

## [0.5.1] - 2026-11-01

Panneau de suivi, validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16244-L16251)

## [0.5.0] - 2026-11-01

Documentation, acquittement, résistance aux pannes. Repères techniques — `batchLimit`, `maxWakesPerHour`, `watch_ack`, `docs/competitive-analysis.md`, `docs/deepseek-papers.md`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16252-L16260)

## [0.4.2] - 2026-11-01

Panneau de suivi, acquittement, validation automatique. Repères techniques — `watch_ack`, `lastReported`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16261-L16275)

## [0.4.1] - 2026-11-01

Notifications des sessions, résistance aux pannes, validation automatique. Repères techniques — `batchLimit`, `maxWakesPerHour`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16276-L16287)

## [0.4.0] - 2026-11-01

Validation automatique. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16288-L16297)

## [0.3.9] - 2026-11-01

Notifications des sessions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16298-L16303)

## [0.3.8] - 2026-11-01

Panneau de suivi, barre d’état. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16304-L16309)

## [0.3.7] - 2026-11-01

Gestion des versions. Repères techniques — `CLIENT_VERSION`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16310-L16315)

## [0.3.6] - 2026-11-01

Panneau de suivi. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16316-L16321)

## [0.3.5] - 2026-11-01

Gestion des identifiants, panneau de suivi, barre d’état. Repères techniques — `currentColor`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16322-L16330)

## [0.3.4] - 2026-11-01

Gestion des identifiants. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16331-L16340)

## [0.3.3] - 2026-11-01

Panneau de suivi, barre d’état, suivi des positions. Repères techniques — `lastError`, `persistEntry`, `applyWatcherAction`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16341-L16359)

## [0.3.2] - 2026-11-01

Panneau de suivi, barre d’état, notifications des sessions. Repères techniques — `conversation.composer.dock`, `OrbitMark`, `orbit-preview.html`, `test/client.test.mjs`, `client.js`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16360-L16388)

## [0.3.1] - 2026-11-01

Diagnostic, compatibilité Windows, résistance aux pannes. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16389-L16403)

## [0.3.0] - 2026-11-01

Panneau de suivi, gestion des identifiants, réglages. Repères techniques — `conversation.session.header.actions`, `ctx.goals`, `create_goal`, `update_goal`, `GH_TOKEN`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16404-L16420)

## [0.2.1] - 2026-11-01

Panneau de suivi, résistance aux pannes, routage entre sessions. Repères techniques — `webServer`, `httpServer`, `ctx.inject`, `registerRoutes`, `server.error`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16421-L16435)

## [0.2.0] - 2026-11-01

Panneau de suivi, notifications des sessions, gestion des identifiants. Repères techniques — `conversation.view`, `ctx.httpServer`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16436-L16447)

## [0.1.2] - 2026-11-01

Suivi des positions, synchronisation des tickets, notifications des sessions. Repères techniques — `pollOnce`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16448-L16457)

## [0.1.1] - 2026-11-01

Synchronisation des tickets, notifications des sessions, suivi des contributions. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16458-L16467)

## [0.1.0] - 2026-11-01

Notifications des sessions, suivi des positions, intégration GitHub. Repères techniques — `repo_here`, `watch_start`, `watch_status`, `watch_stop`, `trigger.json`. [Détail de la version](https://github.com/franckbouda/dsh-session-superagent/blob/5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858/CHANGELOG.md#L16468-L16483)
