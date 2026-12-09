// preflight 的两种模式差在哪 —— 单一事实来源。
//
// preflight 用它决定跳过哪些项，render-preflight-modes 用它生成文档，
// 两边读同一份清单，文档就不会和实际行为漂开。
export const FAST_SKIPS = [
  {
    name: '门禁自检',
    label: 'Autocontrôle',
    why: 'Exécute plusieurs injections de défauts et relance les contrôles.',
    risk: 'Un contrôle peut rester vert malgré le défaut qu’il est censé détecter.',
  },
  {
    name: '冒烟 smoke:observe',
    label: 'Essai `smoke:observe`',
    why: 'Demande un hôte DSH avec `DSH_SMOKE_HOST=1`.',
    risk: 'Une défaillance du mode observation dans DSH peut passer inaperçue.',
  },
]
