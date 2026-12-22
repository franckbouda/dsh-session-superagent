import { gitlabParameters } from './gitlab-actions.js'

const cursor = 'Pour la suite, recopier page.nextCursor ou le curseur indiqué en mode texte. Conserver le même outil et le même format. Omettre ce champ au premier appel.'
const statusPages = ' Lire toutes les pages avant de conclure. Réunir les détails d’une même veille et décoder les fragments complets avant toute utilisation. Si le curseur expire, recommencer sans curseur.'
const format = 'Format de sortie : text (par défaut) ou json.'
const repository = 'Dépôt sous la forme owner/name pour GitHub, gitee:owner/name pour Gitee ou gitlab:group/projet pour GitLab.'
const session = 'Identifiant de la session à réveiller. Par défaut, la session courante. Une cible explicite doit exister dans DSH et ne peut pas être une session worker-.'
const hours = 'Plages locales autorisées, par exemple 09:00-12:00,14:00-23:00. Séparer les plages par une virgule ou un point-virgule. Une plage peut traverser minuit.'
const goal = 'Objectif facultatif ajouté au message de réveil de cette veille.'
const maxWakesPerHour = 'Nombre maximal de réveils par heure pour cette veille, de 1 à 60 (6 par défaut).'
const sessionMaxWakes = 'Nombre maximal de réveils par heure pour la session, toutes veilles confondues, de 1 à 60 (12 par défaut).'
const remove = 'Avec true, supprime la veille et conserve une trace de suppression. Par défaut, la veille est mise en pause et son état est conservé.'

const tools = {
  watch_trace: {
    description: 'Explique le parcours d’une issue ou d’une pull request : filtrage et motif, délai entre réveils, signalement antérieur ou élément jamais observé. Lecture seule.',
    parameters: { repo: repository + ' Facultatif si un seul dépôt est surveillé.', number: 'Numéro de l’issue ou de la pull request à examiner.', format },
  },
  hub_route: {
    description: 'Détermine la session cible et la règle correspondante pour un événement entrant. Sans cible, renvoie unrouted et les candidats. L’événement rejoint la boîte de réception consultable par hub_inbox et dans le panneau, sauf pour la décision llm ou avec record: false. La boîte conserve 50 entrées ; droppedByCap signale une éviction. La livraison relève ensuite de la veille.',
    parameters: {
      subject: 'Sujet à comparer aux règles, par exemple « channel:github repo:owner/name cause:issue labels:p1,bug ». Inclure labels: quand les étiquettes sont disponibles.',
      rules: 'Règles ordonnées : {kind:"explicit",sessionId}, {kind:"pattern",match,sessionId}, {kind:"default",sessionId} ou {kind:"llm",candidates}. Priorité : explicit, pattern, default, llm. La première règle applicable des trois premiers types désigne la cible. Un motif doit contenir un match non vide. Les motifs invalides ou dangereux figurent dans skipped avec leur motif de rejet.',
      candidates: 'Identifiants des sessions actives candidates. Sans correspondance, cette liste accompagne l’entrée de la boîte de réception.',
      record: 'Enregistrer un événement sans cible dans la boîte de réception (true par défaut). Avec false, calcule uniquement la décision.',
      format,
    },
  },
  session_create: {
    description: 'Crée une session associée à un répertoire absolu pour y attacher une veille. Signale la capacité manquante si l’hôte ne permet pas la création. Si sessionId existe, renvoie reused:true et conserve la session existante. Une nouvelle session doit pouvoir être retrouvée comme agent pour que la création réussisse.',
    parameters: {
      repo: 'Dépôt owner/name utilisé pour le titre par défaut et la génération de l’identifiant.',
      workdir: 'Chemin absolu du dépôt (obligatoire).',
      sessionId: 'Identifiant facultatif en minuscules, chiffres et traits d’union. Par défaut : agent-<repo>.',
      preset: 'Identifiant du préréglage d’agent. standard, la valeur par défaut, permet la lecture, l’écriture et l’exécution.',
      title: 'Titre de la session. Par défaut, le nom du dépôt.', format,
    },
  },
  sat_presets: {
    description: 'Liste les préréglages d’agents proposés par cet hôte DSH. Consulter cette liste avant de créer une session déléguée. La réponse contient ok et presets, ou ok:false avec la cause si le registre est inaccessible. Lecture seule.',
    parameters: { format },
  },
  hub_inbox: {
    description: 'Consulte ou nettoie les événements sans destinataire. why et whyText distinguent l’absence de règle et la disparition de la cible d’une règle. Corriger la règle ou recréer la session concernée. La boîte conserve 50 entrées, puis évince la plus ancienne. clear et drop effectuent les suppressions explicites.',
    parameters: {
      format, drop: 'Sujets à retirer. Toutes les entrées d’un même subject sont supprimées, quel que soit leur motif.',
      clear: 'Vider la boîte de réception.', confirm: 'Doit valoir true pour supprimer des entrées avec drop ou clear.',
    },
  },
  watch_doctor: {
    description: 'Vérifie l’authentification, les accès au dépôt, l’étiquette d’acquittement et le répertoire d’isolation. Renvoie une liste de contrôles. Un fichier temporaire, aussitôt supprimé, permet de vérifier que le répertoire est accessible en écriture.',
    parameters: { repo: 'Limiter le diagnostic à ce dépôt. Par défaut, examiner toutes les veilles.', format },
  },
  github: {
    description: 'Appelle l’API REST GitHub. Les identifiants restent dans le plugin et la sortie masque les données sensibles. Les méthodes d’écriture exigent confirm: true.',
    parameters: { method: 'Méthode HTTP (GET par défaut).', path: 'Chemin relatif à https://api.github.com/, par exemple repos/o/r/issues.', body: 'Corps JSON pour les méthodes d’écriture.', confirm: 'Doit valoir true pour POST, PATCH, PUT ou DELETE.' },
  },
  gitlab: {
    description: 'Consulte les tickets, demandes de fusion, commentaires, pipelines et tâches du projet GitLab surveillé. Publier un commentaire ou ajouter une étiquette exige une confirmation explicite.',
    parameters: Object.fromEntries(Object.entries(gitlabParameters).map(([name, spec]) => [name, spec.description])),
  },
  repo_here: {
    description: 'Indique le dépôt GitHub ou GitLab du répertoire courant, sa branche par défaut et sa visibilité. Lecture seule.',
    parameters: {},
  },
  watch_pr_start: {
    description: 'Surveille les pull requests ouvertes d’un dépôt et réveille la session à la réception de commentaires ou de revues. Sur GitHub, suit aussi les commits poussés par un tiers. Sur GitLab, suit les commentaires et approbations des merge requests. La veille lit les événements ; la session répond aux revues. Un nouvel appel pour le même dépôt et la même session réutilise la veille.',
    parameters: {
      repo: repository + ' Plusieurs dépôts peuvent être séparés par des espaces ou des virgules.',
      targetSessionId: session, intervalSec: 'Intervalle entre vérifications, de 30 à 3 600 secondes (300 par défaut).',
      audit: 'Demander une relecture du travail avant la réponse (false par défaut).',
      adversarialAudit: 'Demander une relecture contradictoire avant la réponse (false par défaut).',
      auditMode: 'Mode de relecture : inline dans la session, ou subagent (par défaut).',
      observe: 'Observer et consigner les réveils qui auraient eu lieu, sans réveiller la session ni avancer le curseur de livraison.',
      activeHours: hours, goal, maxWakesPerHour, sessionMaxWakes, format,
    },
  },
  watch_pr_status: {
    description: 'Indique les pull requests surveillées, le curseur des commentaires (seenComments) et les réveils différés. Les curseurs de revue et de commit restent internes. watch_pr_ack permet d’avancer le curseur des commentaires. Lecture seule.' + statusPages,
    parameters: { format, cursor },
  },
  watch_pr_stop: {
    description: 'Met en pause la veille des pull requests de ce dépôt pour la session courante. Avec delete:true, la supprime. Les veilles d’issues sont indépendantes.',
    parameters: { repo: repository, delete: remove, format },
  },
  watch_pr_ack: {
    description: 'Marque les commentaires d’une pull request comme lus jusqu’à commentId inclus, ou jusqu’au dernier commentaire disponible. Le curseur des commentaires avance uniquement pour la veille de la session courante.',
    parameters: { repo: repository + ' Facultatif si la session a une seule veille de pull requests.', pr: 'Numéro de la pull request ou de la merge request.', commentId: 'Identifiant du dernier commentaire lu, inclus. Si omis, le plugin consulte le dernier commentaire disponible.', format },
  },
  watch_start: {
    description: 'Surveille le dépôt entier sur GitHub ou GitLab avec repositoryRule. Sans cette option, surveille les tickets et les contributions reçues. Accepte les dépôts GitHub, Gitee et les issues GitLab. Utiliser watch_pr_start pour les merge requests GitLab. Un nouvel appel pour le même dépôt et la même session réutilise la veille.',
    parameters: {
      repositoryRule: 'Choisir un modèle preset parmi all, conversations, reviews, deliveries, ci-incidents et custom. Avec custom, sélectionner families parmi issues, comments, reviews, git, ci, releases et activity. Filtrer avec branches, tags, paths, actors, excludeActors, assignees, mentions, labels, excludeLabels, actions, types, statuses, drafts et bots. Choisir delivery parmi observe (journal seul, par défaut), inbox (panneau sans réveil), notify (réveil de la session) et digest (réveil avec résumé à digestAt, par exemple 09:00). Préciser timeZone (par exemple Europe/Paris) et delaySec pour regrouper les alertes.',
      repo: repository + ' Accepte plusieurs dépôts séparés par des espaces ou des virgules. Si omis, tente de déduire le dépôt du répertoire courant.',
      targetSessionId: session, intervalSec: 'Intervalle entre vérifications, de 30 à 3 600 secondes (60 par défaut).',
      labels: 'Retenir les éléments portant au moins une de ces étiquettes.', ignoreLabels: 'Ignorer les éléments portant une de ces étiquettes.',
      onlyAssigned: 'Retenir uniquement les éléments attribués. assignee permet de préciser à qui.',
      onlyNewComments: 'Réveiller uniquement sur un nouveau commentaire. Inclut discussions et commentaires de revue GitHub/Gitee ainsi que les notes d’issue GitLab. Les changements de code ou d’étiquettes seuls ne déclenchent pas ce filtre.',
      assignee: 'Avec onlyAssigned, exiger ce compte comme attributaire.',
      allowAuthors: 'Comptes des auteurs autorisés, avec ou sans @. Une liste vide accepte tous les auteurs.',
      trustedBots: 'Robots acceptés lorsque skipBots est actif, par exemple dependabot[bot]. Les autres filtres continuent de s’appliquer.',
      observe: 'Consigner les événements qui déclencheraient un réveil sans réveiller la session.',
      isolated: 'Exécuter chaque réveil dans un worktree Git temporaire.',
      executionMode: 'inline réveille la session courante (par défaut). worker crée une session d’exécution persistante par ticket.',
      workdir: 'Chemin absolu du dépôt servant de base aux worktrees isolés.',
      activeHours: hours, resume: 'Reprendre une veille en pause (true par défaut). false permet de modifier ses réglages en conservant la pause.',
      format, batchLimit: 'Nombre maximal d’éléments par message de réveil, de 1 à 20 (5 par défaut).',
      maxWakesPerHour, sessionMaxWakes,
      isolateKeepDays: 'En mode isolé, durée de conservation des worktrees, de 1 à 30 jours (3 par défaut).',
      maxIsolated: 'Nombre maximal de worktrees conservés, de 1 à 50 (5 par défaut). Les plus anciens sont retirés en premier.',
      goal, priority: 'Options de priorité booléennes : reopened, comments et labels sont actives par défaut ; unassigned et stale sont désactivées. Seules les clés fournies changent. comments trie le lot ; onlyNewComments filtre les événements.',
    },
  },
  watch_status: {
    description: 'Indique la planification des veilles, les motifs de pause et le budget de réveils de la session. Les consultations partagées depuis un autre profil apparaissent séparément, sans commande ni réveil. Pour les contributions locales, utiliser watch_pr_status. Lecture seule.' + statusPages,
    parameters: { format, cursor },
  },
  watch_stop: {
    description: 'Met en pause la veille d’un dépôt pour la session courante en conservant son état. Avec delete:true, supprime la veille.',
    parameters: { repo: repository, delete: remove, format },
  },
}

export function describeToolFr(name, brand) {
  if (name !== 'watch_ack' && name !== 'watch_start') return tools[name]
  const labels = brand.defaultAckLabels
  const defaults = 'Valeurs par défaut : ' + labels.github + ' sur GitHub, ' + labels.gitee + ' sur Gitee et ' + labels.gitlab + ' sur GitLab.'
  if (name === 'watch_start') {
    return { ...tools.watch_start, parameters: { ...tools.watch_start.parameters, ackLabel: 'Étiquette d’acquittement. Deux sessions qui surveillent le même dépôt la partagent si elles conservent le même réglage. ' + defaults } }
  }
  return {
    description: 'Marque la version courante d’une issue comme traitée : ajoute son étiquette et avance le curseur local. Cette version ne provoquera plus de réveil. Un nouveau commentaire d’un tiers, une réouverture ou une modification pourront de nouveau réveiller la session.',
    parameters: {
      repo: repository + ' Facultatif si la session surveille un seul dépôt.',
      number: 'Numéro d’issue, par exemple 14 sur GitHub ou IKSQJH sur Gitee. Pour une pull request, utiliser watch_pr_ack.',
      numbers: 'Numéros séparés par des virgules, par exemple 12,13,14. Renseigner number ou numbers.',
      label: 'Étiquette d’acquittement à appliquer. ' + defaults,
      note: 'Courte note facultative expliquant la décision. Elle accompagnera un réveil ultérieur de la même issue.',
      comment: 'Publier la note comme commentaire sur la forge (false par défaut). Requiert une note.',
      kind: 'Pour la publication d’un commentaire sur Gitee : issue (par défaut) ou pull. Sur GitLab, ce parcours traite les issues.',
      format,
    },
  }
}
