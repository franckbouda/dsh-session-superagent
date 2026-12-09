// 生成 docs/recette.fr.md：把 preflight 的每一项翻译成"它能防止什么事故"。
//
// 判据（写死）：**每个 record('…') 都必须有解释**，否则 --check 失败 ——
// 门禁从"一堵墙"变成"可解释的保障"。
//
// 用法：
//   node scripts/render-acceptance.mjs           # 打印
//   node scripts/render-acceptance.mjs --write   # 写入 docs/recette.fr.md
//   node scripts/render-acceptance.mjs --check   # 校验文档与代码一致 + 每项都有解释
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const preflight = readFileSync(join(root, 'scripts', 'preflight.mjs'), 'utf8')
const coverage = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'gate-coverage.json'), 'utf8'))
const covered = new Set(coverage.covered)
const suspect = new Set(Object.keys(coverage.suspect || {}))
const exempt = coverage.exempt || {}

// 代码里真实的检查项（按出现顺序，去重）
const names = []
for (const match of preflight.matchAll(/record\('([^']+)'/g)) {
  if (!names.includes(match[1])) names.push(match[1])
}

// 每项：防什么 + 证据（真实事故 / KB 条目）
const WHY = {
  '门禁自检': ['Autocontrôle', 'Détecter un contrôle qui reste vert lorsqu’on introduit le défaut attendu.', 'KB `gate-mutation-check.md`'],
  '跳过可见性': ['Tests ignorés visibles', 'Signaler les cas qui n’exécutent pas leurs assertions.', 'KB `fake-pass.md`'],
  '工具承诺对照': ['Règles des outils', 'Détecter un écart entre les descriptions d’outils et les règles documentées.', 'KB `tool-panel-parity.md`'],
  '术语表对照': ['Glossaire', 'Repérer les termes visibles qui manquent d’explication.', 'KB `jargon-audit.md`'],
  '错误建议': ['Conseils en cas d’erreur', 'Détecter les conseils absents ou trop longs.', 'KB `error-must-have-next-step.md`'],
  '知识库反查': ['Références à la base', 'Relier les règles métier aux fichiers qui les implémentent.', 'KB `attention-list-order-is-a-decision.md`'],
  'React 语义': ['Sémantique React', 'Éviter de lire `props.key` ou de modifier des propriétés gelées.', 'KB `test-harness-must-match-runtime.md`'],
  '临时目录收口': ['Répertoires temporaires', 'Repérer les profils et fichiers temporaires qui échappent au nettoyage.', 'KB `temp-dir-leak.md`'],
  '单测 node --test': ['Tests unitaires', 'Détecter les régressions du moteur, des routes et du panneau.', 'KB `fake-pass.md`'],
  'README 单测数': ['Décompte des tests', 'Comparer le décompte du README au résultat du moteur de tests.', 'KB `prose-numbers-drift.md`'],
  '语法 node --check': ['Syntaxe JavaScript', 'Détecter une erreur de syntaxe avant de charger le plugin.', 'CHANGELOG 0.9.44'],
  'profile 一致性 --check': ['Cohérence du profil', 'Repérer une copie de développement manquante ou obsolète.', 'KB `limits-must-track-code.md`'],
  '版本一致（4 处）': ['Cohérence des versions', 'Détecter les écarts entre le paquet, le client, le badge et le journal.', 'KB `version-drift-inside.md`'],
  '路由面（16 条）': ['Routes HTTP', 'Comparer les routes enregistrées à la surface attendue.', 'CHANGELOG 0.9.31'],
  'npm pack 内容': ['Contenu du paquet', 'Détecter un fichier requis absent ou un artefact de développement publié.', 'README.md'],
  '离线挂载冒烟': ['Montage hors ligne', 'Détecter un échec de chargement ou d’enregistrement des routes.', 'KB `offline-mount-smoke.md`'],
  '文档链接': ['Liens internes', 'Détecter les liens rompus et les écarts dans l’index de la base.', 'KB `identifier-drift.md`'],
  '房间依赖边界': ['Frontières des modules', 'Prévenir les dépendances directes entre la décision, la planification et la livraison.', 'docs/architecture.fr.md'],
  '并发隔离': ['Isolation des sessions', 'Vérifier que deux sessions travaillant sur le même dépôt restent indépendantes.', 'KB `concurrent-isolation.md`'],
  '隔离链路': ['Cycle de vie de l’isolation', 'Vérifier le nettoyage des worktrees et l’intégrité de la copie principale.', 'KB `verify-isolation-chain.md`'],
  '文案快照': ['Textes du réveil', 'Détecter un changement involontaire dans le message de réveil.', 'KB `copy-snapshot.md`'],
  'JSON 契约': ['Contrat JSON', 'Vérifier la correspondance du document et des champs déclarés.', 'KB `field-stability-manifest.md`'],
  '全库文档一致': ['Cohérence de la documentation', 'Détecter les noms d’outils, routes, versions et chemins devenus invalides.', 'KB `audit-false-positives.md`'],
  '对比度体检': ['Contraste', 'Détecter une dégradation du contraste d’un texte ou d’un contrôle.', 'KB `contrast-baseline.md`'],
  '文档序号引用': ['Références aux contrôles', 'Repérer les références à des numéros dont l’ordre peut changer.', 'KB `prose-numbers-drift.md`'],
  '单行长度': ['Longueur des lignes', 'Détecter les lignes de réveil difficiles à parcourir.', 'KB `line-length-limit.md`'],
  '信息密度': ['Densité d’information', 'Garder accessibles les actions importantes dès le premier écran.', 'KB `information-density.md`'],
  '文档标识符': ['Identifiants documentés', 'Repérer des noms d’outils ou de routes périmés.', 'KB `identifier-drift.md`'],
  '知识库有据': ['Sources de la base', 'Vérifier les versions citées et l’existence des références techniques.', 'KB `audit-kb-claims.md`'],
  '反向用例': ['Cas de régression', 'Vérifier qu’un défaut injecté fait échouer le contrôle correspondant.', 'KB `recurring-theme-means-missing-check.md` · CHANGELOG 0.9.109'],
  '回归清单文档': ['Liste des régressions', 'Vérifier que la liste publiée correspond aux cas exécutés.', 'scripts/render-regression-doc.mjs'],
  '退出码一致': ['Codes de sortie', 'Détecter un script qui annonce un échec et retourne un statut de succès.', 'KB `found-problem-but-exit-zero.md`'],
  '模式差异文档': ['Documentation des modes', 'Vérifier que les omissions du mode rapide sont documentées.', 'scripts/render-preflight-modes.mjs'],
  '整句文案不重复': ['Textes dupliqués', 'Repérer un libellé complet recopié dans le code.', 'CHANGELOG 0.9.103'],
  'README 与代码一致': ['README et comportement', 'Comparer les paramètres, chemins et outils présentés au code.', 'scripts/verify-readme-claims.mjs'],
  '面板请求体积': ['Taille de la réponse du panneau', 'Surveiller le volume de l’état demandé régulièrement par le panneau.', 'scripts/measure-state.mjs'],
  '长跑体积': ['Croissance de l’état', 'Détecter un historique dont le volume ne reste pas borné.', 'KB `measure-before-trimming.md` · CHANGELOG 0.9.95'],
  '双主题预览可渲染': ['Aperçu dans les deux thèmes', 'Vérifier le rendu du panneau en clair et en sombre.', 'KB `information-density.md`'],
  'UI 体检': ['Audit de l’interface', 'Repérer les couleurs fixes et les contrôles sans nom accessible.', 'KB `information-density.md`'],
  '维护一致性': ['Cohérence de la livraison', 'Vérifier la version, le journal, le badge et le tag attendus.', 'MAINTENANCE.md'],
  '贡献归属': ['Attribution des contributions', 'Détecter l’intégration d’un travail repris sans l’attribution attendue.', 'PR nº 49 et nº 43'],
  '冒烟 smoke:observe': ['Observation dans DSH', 'Vérifier que le mode observation fonctionne dans l’hôte ciblé.', 'README.md'],
  '验收清单': ['Liste de recette', 'Exiger une explication pour chaque nouveau contrôle.', 'KB `explainable-gates.md`'],
  '面板文案快照': ['Textes du panneau', 'Détecter un changement involontaire dans les libellés de l’interface.', 'KB `copy-snapshot.md`'],
  '文档项数一致': ['Nombre de contrôles publié', 'Détecter un écart entre le nombre annoncé et les contrôles exécutés.', 'CHANGELOG 2.0.84'],
}

const missing = names.filter((name) => !WHY[name])

// 解释本身也要被验证：证据里提到的 KB 文件与 CHANGELOG 版本必须真实存在
const kbFiles = new Set(readdirSync(join(root, 'docs', 'kb')).filter((f) => f.endsWith('.md')))
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const versions = new Set([...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]))
const badEvidence = []
for (const [name, [, , evidence]] of Object.entries(WHY)) {
  for (const match of String(evidence).matchAll(/KB `([^`]+)`/g)) {
    if (!kbFiles.has(match[1])) badEvidence.push(name + ' → 知识库没有 docs/kb/' + match[1])
  }
  for (const match of String(evidence).matchAll(/CHANGELOG (\d+\.\d+\.\d+)/g)) {
    if (!versions.has(match[1])) badEvidence.push(name + ' → CHANGELOG 没有版本 ' + match[1])
  }
}
const stale = Object.keys(WHY).filter((name) => !names.includes(name))

function render() {
  const lines = []
  lines.push('# Liste de recette du preflight')
  lines.push('')
  lines.push('Le preflight déclare **' + names.length + '** contrôles. Chaque ligne précise le défaut visé et sa référence.')
  lines.push('')
  lines.push('| Nº | Contrôle | Défaut visé | Référence | Défaut injecté |')
  lines.push('|---|---|---|---|---|')
  names.forEach((name, index) => {
    const [label, why, evidence] = WHY[name] || [name, 'Explication absente', 'Référence absente']
    lines.push('| ' + (index + 1) + ' | ' + label + ' | ' + why + ' | ' + evidence.replace(/KB `([^`]+)`/g, '[$1](kb/$1)') + ' | ' + (suspect.has(name) ? '⚠️' : (covered.has(name) ? '✅' : (exempt[name] ? '⛔' : '—'))) + ' |')
  })
  const coveredCount = names.filter((name) => covered.has(name)).length
  lines.push('')
  lines.push('✅ Le défaut est injecté par le contrôle automatique. — Injection absente. ⚠️ Le résultat ne réagit pas à l’injection. ⛔ La raison de l’exemption figure dans `test/fixtures/gate-coverage.json`.')
  lines.push('Les injections couvrent **' + coveredCount + '/' + names.length + '** contrôles.')
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('Après un changement du preflight, actualisez la liste avec `node scripts/render-acceptance.mjs --write`. Ajoutez une explication et une référence pour chaque nouveau contrôle.')
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10)
}

const text = render()
const target = join(root, 'docs', 'recette.fr.md')
const mode = process.argv[2] || ''

if (missing.length > 0) {
  console.log('FAIL 这些检查没有解释：' + missing.join('、'))
  process.exitCode = 1
}
if (badEvidence.length > 0) {
  console.log('FAIL 这些解释的证据找不到：')
  for (const item of badEvidence) console.log('  ' + item)
  process.exitCode = 1
}
if (stale.length > 0) {
  console.log('WARN 这些解释对应的检查已不存在：' + stale.join('、'))
}

if (mode === '--write') {
  writeFileSync(target, text)
  console.log('已写入 docs/recette.fr.md（' + names.length + ' 项）')
} else if (mode === '--check') {
  const saved = existsSync(target) ? readFileSync(target, 'utf8') : ''
  if (saved === text) {
    console.log('PASS 验收清单与 preflight 一致（' + names.length + ' 项，每项都有解释）')
  } else {
    console.log('FAIL docs/recette.fr.md 与 preflight 不一致 —— 跑 node scripts/render-acceptance.mjs --write')
    process.exitCode = 1
  }
} else {
  console.log(text)
}
