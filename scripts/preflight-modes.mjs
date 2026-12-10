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

// ── #68 : catalogue statique des contrôles du préflight ──────────────────────
// Source de vérité du gate « 文档项数一致 » : le décompte se calcule depuis ces
// définitions + le mode + les omissions d'environnement **explicites**, plus
// depuis les contrôles enregistrés à l'exécution (rows.length) — leur présence
// dépendait du profil / de l'événement PR / de --no-maintenance, et la même
// documentation recevait donc des verdicts différents selon la machine.
//
// Convention : `fullOnly` = sauté par --fast ; `env` = omitted sauf si le fait
// d'environnement nommé est présent. `冒烟 smoke:observe` est une exception
// documentée : sa condition (gh connecté + hôte réel) est déterminée par
// l'exécution elle-même — le gate l'observe dans rows au lieu de la pré-calculer.
export const CHECKS = [
  // 40 contrôles enregistrés dans les deux modes (le gate de décompte compris).
  { name: '单测 node --test' },
  { name: 'README 单测数' },
  { name: '跳过可见性' },
  { name: '临时目录收口' },
  { name: '错误建议' },
  { name: '知识库反查' },
  { name: 'React 语义' },
  { name: '语法 node --check' },
  { name: '版本一致（4 处）' },
  { name: '路由面（16 条）' },
  { name: 'npm pack 内容' },
  { name: '离线挂载冒烟' },
  { name: '文档链接' },
  { name: '房间依赖边界' },
  { name: '并发隔离' },
  { name: '隔离链路' },
  { name: '文案快照' },
  { name: '面板文案快照' },
  { name: '验收清单' },
  { name: 'JSON 契约' },
  { name: '文档序号引用' },
  { name: '对比度体检' },
  { name: '全库文档一致' },
  { name: '单行长度' },
  { name: '信息密度' },
  { name: '文档标识符' },
  { name: '知识库有据' },
  { name: '退出码一致' },
  { name: '模式差异文档' },
  { name: '反向用例' },
  { name: '回归清单文档' },
  { name: '整句文案不重复' },
  { name: 'README 与代码一致' },
  { name: '面板请求体积' },
  { name: '长跑体积' },
  { name: '双主题预览可渲染' },
  { name: '工具承诺对照' },
  { name: '术语表对照' },
  { name: 'UI 体检' },
  { name: '文档项数一致' },
  // 5 contrôles conditionnels — mode et omission d'environnement explicites.
  { name: '门禁自检', fullOnly: true },
  { name: 'profile 一致性 --check', env: 'profile' },
  { name: '冒烟 smoke:observe', fullOnly: true, env: 'smokeHost' },
  { name: '贡献归属', env: 'pr' },
  { name: '维护一致性', env: 'maintenance' },
]

/**
 * #68 : décompte attendu pour un mode + des faits d'environnement explicites.
 * Fonction pure — testée pour rapide / complet / PR / profil / maintenance / smoke.
 */
export function expectedCount({ fast = true, profile = false, smokeHost = false, pr = false, maintenance = false } = {}) {
  let n = 0
  for (const check of CHECKS) {
    if (check.fullOnly && fast) continue
    if (check.env === 'profile' && !profile) continue
    if (check.env === 'smokeHost' && !smokeHost) continue
    if (check.env === 'pr' && !pr) continue
    if (check.env === 'maintenance' && !maintenance) continue
    n += 1
  }
  return n
}

/**
 * Visibilité CI : transformer un contrôle en échec en annotation GitHub Actions
 * (commande de workflow `::error::`). Les annotations sont lisibles via l'API
 * (check-runs/{id}/annotations) sans parcourir les logs bruts — lesquels
 * contiennent des séquences d'échappement de terminal que les outils de lecture
 * refusent. Pure — testée.
 *
 * Format : `::error title=preflight <nom>::<détail>`. Le titre ne doit contenir
 * ni « : » ni « , » ; le détail est aplati sur une ligne et le « % » échappé.
 */
export function annotationFor(name, detail) {
  const flat = (s) => String(s == null ? '' : s).replace(/[%\r\n]+/g, (c) => (c === '%' ? '%25' : ' ')).replace(/[,=:]/g, ' ').trim().slice(0, 400)
  return '::error title=preflight ' + flat(name) + '::' + flat(detail)
}

/**
 * #68 : assertions de décompte dans la documentation. Deux formes reconnues :
 * zh « preflight/门禁 … N 项 » et fr « N contrôles rapides|complets ». Les lignes
 * historiques (référence/旧版/…) sont ignorées — elles citent d'anciens totaux.
 * Une assertion courante qui ne vaut ni le total rapide ni le total complet
 * (pour les faits d'environnement courants) est un « total réellement faux ».
 */
export function checkDocClaims({ rel = '', text = '', expectedFast, expectedFull } = {}) {
  const bad = []
  const legal = new Set([expectedFast, expectedFull].filter((n) => Number.isFinite(n)))
  for (const line of String(text).split(String.fromCharCode(10))) {
    if (/早期|历史|曾经|实测|旧版|historique|comptait|référence/.test(line)) continue
    const claims = []
    for (const m of line.matchAll(/(?:preflight|门禁)[^\n]{0,24}?(?<![0-9])(\d{1,3})\s*项(?!数|目)/g)) claims.push(Number(m[1]))
    for (const m of line.matchAll(/(?<![0-9])(\d{1,3})\s*contrôles?\s+(?:rapides|complets)/g)) claims.push(Number(m[1]))
    for (const n of claims) {
      if (!legal.has(n)) {
        bad.push(rel + ' annonce « ' + n + ' » → valeurs légales ' + [...legal].sort((a, b) => a - b).join(' / '))
      }
    }
  }
  return bad
}
