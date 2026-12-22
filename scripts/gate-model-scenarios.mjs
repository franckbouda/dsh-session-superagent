// Source commune des 17 scénarios du panneau de contrôle et du choix des modèles.
// Le banc Chromium et test/client.test.mjs comparent les identifiants déclarés,
// les inscriptions effectives et les scénarios exécutés. Conserver ce fichier
// sans dépendance pour permettre son chargement par le navigateur de test.
export const GATE_MODEL_SCENARIOS = Object.freeze({
  'U1-V0': 'U1-V0 Le rendu des contrôles déclenche la première lecture par l’effet du composant.',
  'U1-V1': 'U1-V1 Une réponse tardive de l’ancien dépôt laisse intactes les données du nouveau.',
  'U1-V2': 'U1-V2 Une lecture en cours conserve le brouillon modifié avant son retour.',
  'U1-V3': 'U1-V3 Pour un même dépôt, la réponse la plus récente l’emporte.',
  'U1-V4': 'U1-V4 Annuler le changement de dépôt conserve le brouillon et évite la nouvelle lecture.',
  'U1-V5': 'U1-V5 La sauvegarde et l’aperçu ciblent le dépôt renvoyé par la lecture initiale.',
  'U1-V6': 'U1-V6 Après la sauvegarde, le panneau recharge le dépôt courant et retire l’avis de conservation.',
  'U5-V0': 'U5-V0 La liste des modèles suit le dépôt alpha affiché dans le panneau.',
  'U5-V1': 'U5-V1 Le brouillon utilisateur conservé propose les modèles d’alpha et exclut ceux de bravo.',
  'U5-V2': 'U5-V2 Le blocage du passage à charlie déclenche une lecture des modèles de bravo uniquement.',
  'U5-V2b': 'U5-V2b Une réponse périmée de bravo ne remplace pas la liste la plus récente.',
  'U5-V3a': 'U5-V3a Quand delta affiche encore les données de charlie, un avertissement apparaît et seule la valeur courante reste disponible.',
  'U5-V3b': 'U5-V3b La réponse tardive de charlie laisse intacte la liste de delta et l’avertissement disparaît.',
  'U5-V4': 'U5-V4 Après abandon confirmé du brouillon, les modèles d’echo remplacent ceux de delta.',
  'U5-V5': 'U5-V5 L’annulation conserve le brouillon et recharge les modèles d’echo sans consulter foxtrot.',
  'U5-V6a': 'U5-V6a Le niveau projet permet de modifier le brouillon et désactive le sélecteur de modèle.',
  'U5-V6b': 'U5-V6b Au niveau projet, le bandeau de confirmation conserve le brouillon et la liste de foxtrot sans consulter golf.',
})

// L’ordre de déclaration fixe l’ordre attendu pendant la vérification.
export const GATE_MODEL_SCENARIO_IDS = Object.freeze(Object.keys(GATE_MODEL_SCENARIOS))

// Le contrôle statique recherche cette fonction d’enregistrement dans le banc.
export const GATE_MODEL_REGISTRAR = 'gateScenarioCheck'
