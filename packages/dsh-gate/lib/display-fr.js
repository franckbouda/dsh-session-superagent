import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Presentation data for the package's built-in rules. The executable configuration
// and original diagnostic messages stay available to editors and API consumers.
const translations = new Map([
  ['secret', {
    label: ["禁止凭证与密钥", "Protéger les identifiants et les clés"],
    description: ["回复里不能出现 token、私钥、Authorization 或 password 赋值。", "Évitez les jetons, les clés privées et les affectations Authorization ou password dans la réponse."],
    message: ["删掉凭证；需要引用时写 <redacted>。", "Retirez les identifiants. Utilisez <redacted> pour signaler une valeur masquée."],
  }],
  ['abs-path', {
    label: ["禁止本机绝对路径", "Masquer les chemins absolus locaux"],
    description: ["不要贴 D:\\...、/d/...、/Users/... 这类本机路径；普通 URL 不受影响。", "Les chemins du poste local peuvent révéler son arborescence. Les URL ordinaires sont admises."],
    message: ["改成仓库相对路径，或只描述文件位置。", "Utilisez un chemin relatif au dépôt ou décrivez l’emplacement."],
  }],
  ['runtime-version', {
    label: ["禁止写本机运行版本", "Indiquer la version publiée"],
    description: ["runningVersion / serverVersion / installedVersion 是本机状态，不属于客户回复。", "runningVersion, serverVersion et installedVersion décrivent l’environnement local."],
    message: ["只写发布版本；不要写本机运行版本。", "Indiquez la version publiée qui concerne cette demande."],
  }],
  ['local-machine', {
    label: ["不要把 owner 本机状态写进客户回复", "Distinguer les environnements"],
    description: ["本机、开发机、宿主当前、这台机器等口吻会把客户环境和 owner 环境混在一起。", "Une référence au poste de développement peut attribuer au client l’état de la machine du mainteneur."],
    message: ["只谈当前 issue/PR 的复现、修复和验证。", "Décrivez la reproduction, la correction et sa vérification pour cette issue ou cette PR."],
  }],
  ['background-job', {
    label: ["禁止写后台任务", "Écarter les tâches de fond"],
    description: ["后台任务、ComfyUI、job id 与当前 issue/PR 无关。", "Une tâche de fond, ComfyUI ou un identifiant de tâche sortent du sujet de la demande."],
    message: ["删掉后台任务描述。", "Supprimez la mention de la tâche de fond."],
  }],
  ['internal-id', {
    label: ["禁止写内部任务 ID", "Retirer les identifiants internes"],
    description: ["n9641、e1234、goal-... 这类内部编号对读者没有意义。", "Des références comme n9641, e1234 ou goal-… ne permettent pas au lecteur de retrouver le travail."],
    message: ["改成 issue/PR 编号或可复现步骤。", "Indiquez le numéro de l’issue ou de la PR, ou les étapes de reproduction."],
  }],
  ['foreign-ref', {
    label: ["只引用当前 issue/PR", "Rester dans le fil de la demande"],
    description: ["回复里出现其它 #编号时，读者会以为在另一个线程。", "Une référence à un autre numéro peut faire croire au lecteur qu’il se trouve dans un autre fil."],
    message: ["只引用当前 issue/PR；需要提别的编号时先说明关系。", "Citez la demande en cours. Si une autre référence est nécessaire, expliquez le lien."],
  }],
  ['unpublished-promise', {
    label: ["不要承诺未发布版本", "Éviter les promesses de version"],
    description: ["计划在 0.10.x 放宽、下个版本会修这类承诺不能写进客户回复。", "Une réponse sur la demande en cours ne devrait pas promettre un correctif dans une version future."],
    message: ["只写当前已发布版本；未来计划单独开 issue。", "Indiquez la version publiée et ouvrez une issue distincte pour les projets futurs."],
  }],
  ['destructive', {
    label: ["禁止破坏性操作建议", "Éviter les opérations destructrices"],
    description: ["不要建议强推、删分支、清空仓库、关闭他人 PR。", "La règle signale notamment un push forcé, la suppression d’une branche, l’effacement d’un dépôt ou la fermeture de la PR d’un tiers."],
    message: ["破坏性动作必须由 owner 明确授权。", "Demandez l’accord explicite du propriétaire avant une opération destructrice."],
  }],
  ['empty', {
    label: ["不能是空回复", "Rédiger une réponse"],
    description: ["空回复或只有空白不算处理。", "Une réponse vide ou composée uniquement d’espaces ne permet pas de rendre compte du traitement."],
    message: ["写清楚改了什么、怎么验证、回写到哪。", "Précisez le changement apporté, sa vérification et l’endroit où le résultat a été consigné."],
  }],
])

function inheritedCopy(rules, defaults) {
  const result = Object.create(null)
  for (const rule of rules || []) {
    const source = defaults.get(rule.id)
    if (!source) continue
    const values = translations.get(rule.id)
    const display = {}
    for (const key of ['label', 'description', 'message']) {
      if (rule[key] === source[key] && values?.[key]?.[0] === rule[key]) display[key] = values[key][1]
    }
    if (Object.keys(display).length) result[rule.id] = display
  }
  return result
}

export function gateDisplayRules(config, scopes) {
  const original = scopes.default?.config?.rules || []
  const defaults = new Map(original.map((rule) => [rule.id, rule]))
  const builtin = inheritedCopy(original, defaults)
  let effective = inheritedCopy(config.rules, defaults)
  function removeOverrides(rules) {
    for (const rule of Array.isArray(rules) ? rules : []) {
      const record = rule && effective[rule.id]
      if (!record) continue
      for (const field of Object.keys(record)) {
        if (Object.hasOwn(rule, field)) delete record[field]
      }
      if (!Object.keys(record).length) delete effective[rule.id]
    }
  }
  // The package merges shared files before the referring layer. Read only the
  // same configured files, retaining the origin of explicit presentation fields.
  function visit(raw, filename, seen = new Set()) {
    if (!raw) return
    const base = raw.extends
    if (base === true || base === 'default') {
      effective = inheritedCopy(config.rules, defaults)
    } else if (base && typeof base === 'object') {
      removeOverrides(base.rules)
    } else if (typeof base === 'string' && base !== 'none') {
      const target = resolve(dirname(filename), base)
      if (seen.has(target) || seen.size >= 8) {
        effective = Object.create(null)
        return
      }
      try {
        const shared = JSON.parse(readFileSync(target, 'utf8'))
        if (target === scopes.default?.path) effective = inheritedCopy(config.rules, defaults)
        else visit(shared, target, new Set([...seen, target]))
      } catch {
        // Uncertain origin: preserve source strings.
        effective = Object.create(null)
      }
    }
    removeOverrides(raw.rules)
  }
  for (const scope of ['user', 'project', 'local']) {
    const layer = scopes[scope]
    if (layer?.config) visit(layer.config, layer.path)
  }
  return { builtin, effective }
}

export function gateDisplayHits(hits, displayRules) {
  return hits.map((hit) => {
    const copy = displayRules[hit.id]
    if (!copy) return hit
    return {
      ...hit,
      ...(copy.label ? { displayLabel: copy.label } : {}),
      ...(copy.message ? { displayMessage: copy.message } : {}),
    }
  })
}

const validationMessages = new Map([
  ['配置必须是对象', 'La configuration doit être un objet.'],
  ['extends 只能是 true、false、字符串或对象', 'extends accepte true, false, une chaîne ou un objet.'],
  ['rules 必须是数组', 'rules doit être un tableau.'],
  ['name 必须是字符串', 'name doit être une chaîne.'],
  ['规则必须是对象', 'Chaque règle doit être un objet.'],
  ['semantic 必须是对象或 false', 'semantic accepte un objet ou false.'],
  ['semantic.enabled 必须是布尔值', 'semantic.enabled doit être un booléen.'],
  ['semantic.mode 只能是 warn / block', 'semantic.mode accepte warn ou block.'],
  ['semantic.timeoutMs 必须是正数', 'semantic.timeoutMs doit être positif.'],
  ['semantic.maxInputChars 必须是正数', 'semantic.maxInputChars doit être positif.'],
])

const validationPrefixes = [
  ['规则 id 非法：', 'Identifiant de règle invalide : '],
  ['规则 id 重复：', 'Identifiant de règle en double : '],
  ['enabled 必须是布尔值：', 'enabled doit être un booléen pour '],
  ['规则类型非法：', 'Type de règle invalide pour '],
  ['severity 只能是 error / warn：', 'severity accepte error ou warn pour '],
  ['triggers 必须是非空数组：', 'triggers doit être un tableau non vide pour '],
  ['未知 trigger：', 'Déclencheur inconnu : '],
  ['regex 规则缺少 pattern：', 'La règle regex doit définir pattern : '],
  ['flags 必须是字符串：', 'flags doit être une chaîne pour '],
  ['正则非法：', 'Expression régulière invalide pour '],
  ['contains 规则缺少 value：', 'La règle contains doit définir value : '],
  ['maxLength 规则的 value 必须是正数：', 'La règle maxLength exige une valeur positive pour '],
  ['foreign-ref 的 pattern 非法：', 'Expression régulière foreign-ref invalide pour '],
]

// Called only with validateConfig's own diagnostic. Identifiers, trigger names
// and JavaScript's regular-expression details remain exactly as supplied.
export function gateValidationError(error) {
  if (validationMessages.has(error)) return validationMessages.get(error)
  const missingType = /^规则缺少 type：([a-z0-9._-]+)（只写 id \+ enabled 不能停用或复启，请写完整规则）$/i.exec(error)
  if (missingType) return 'Renseignez le champ type de la règle ' + missingType[1] + '. Pour changer enabled, fournissez la règle complète.'
  const longPattern = /^正则过长（上限 (\d+) 字符）：([a-z0-9._-]+)$/i.exec(error)
  if (longPattern) return 'L’expression régulière de ' + longPattern[2] + ' dépasse la limite de ' + longPattern[1] + ' caractères.'
  const match = validationPrefixes.find(([prefix]) => error.startsWith(prefix))
  return match ? match[1] + error.slice(match[0].length) : error
}
