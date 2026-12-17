// Ce point d’entrée conserve les imports historiques de ./gates.js. L’implémentation unique réside dans
// packages/dsh-gate/ pour les quatre niveaux de configuration, les règles, la revue et les consignes.
// Le plugin utilise directement @mycf711/dsh-gate avec le service injecté par l’hôte en priorité.

export {
  // Conserver les exports de l’ancienne interface.
  loadGateConfig,
  lintText,
  semanticReview,
  optimizePrompt,
  listModels,
  readGateScope,
  writeGateConfig,
  validateConfig,
  normalizeConfig,
  mergeConfig,
  // Créer un service local si ctx.get('gate') ne fournit aucun service.
  createGate,
  // Les constantes de chemin gardent leurs noms historiques.
  DEFAULT_GATE_PATH,
  USER_GATE_PATH,
  PROJECT_GATE_PATH,
  LOCAL_GATE_PATH,
} from '@mycf711/dsh-gate'
