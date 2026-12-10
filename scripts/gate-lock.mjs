/**
 * 门禁互斥锁：同一时刻只允许一个「会改仓库文件」的检查在跑。
 *
 * 为什么需要：反向用例（`regression-cases.mjs`）会临时改坏 `package.json` / `client.js` / `README.md`
 * 再还原。两个这样的进程交错时，后一个会把前一个的**注入**当成原件写回去 ——
 * 2026-11-05 真机事故：`client.js` 里永久留下 `ZZ_DUP` 两行、`package.json` 的 `files` 少了两项、
 * `README.md` 的单测数变成 `9999`。当时看到的现象是「改坏后 code=0 / 还原后 code=1」这种反号。
 *
 * 实现：用 `mkdirSync` 的原子性（EEXIST 即被占用）做锁，锁目录里写 pid、起始时间与进程身份。
 * - 持锁进程已死 → 视为陈旧锁，清掉重试；
 * - pid 被别的进程复用（/proc starttime 对不上）→ 视为陈旧锁，清掉重试；
 * - 持锁进程还活着 → 绝不按年龄抢锁（#132：preflight 可跑 10 分钟，年龄不能证明该接管）。
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK = join(ROOT, '.gate-lock')
// #133 : période de grâce pour l'initialisation d'un verrou (mkdir → owner.json). Un
// répertoire plus vieux sans propriétaire est un orphelin à récupérer.
const INIT_GRACE_MS = 30 * 1000

/** 同步睡眠（不求人、不引依赖）。 */
const sleepSync = (ms) => {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

const alive = (pid) => {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM = 进程存在但没权限（仍然算活着）；ESRCH = 不存在
    return Boolean(error && error.code === 'EPERM')
  }
}

const readOwner = (lockPath = LOCK) => {
  try {
    return JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * #132 : identité « instance » d'un processus, pour distinguer un pid réutilisé d'un
 * propriétaire légitime. Linux : /proc/<pid>/stat, champ 22 (starttime, en ticks depuis le
 * boot) — stable pour toute la vie du processus, donc deux processus successifs partageant
 * un pid ont des valeurs différentes. Hors Linux (macOS/Windows) /proc est absent → null :
 * réutilisation non prouvable, et le verrou vivant est respecté (dégradation sûre).
 */
const procStart = (pid) => {
  try {
    const stat = readFileSync('/proc/' + pid + '/stat', 'utf8')
    // Le champ 2 (comm) peut contenir espaces et parenthèses : on compte après la dernière
    // ')' ; starttime (champ 22) est l'index 19 après l'état.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null
  } catch {
    return null
  }
}

/**
 * 拿锁。拿不到就等（默认最多等 120 秒），超时抛错（调用方会红，这是对的：
 * 说明另一个门禁跑了超过两分钟，需要人看一眼）。
 */
export function acquireGate(name = 'mutate', { timeoutMs = 240000, maxAgeMs = 5 * 60 * 1000, quiet = false, lockPath = LOCK } = {}) {
  // 可重入：门禁跑器自己会调用别的门禁脚本（如 audit-pack），子进程再抢同一把锁就是死锁。
  // 真机事故（2026-11-05）：父子互相等，两个进程挂了两分钟才被 timeout 杀掉。
  //
  // 审核 T18：重入判据以前是「固定名字的环境变量」—— 只要有人 export DSH_GATE_LOCK_HELD=mutate，
  // 锁就**静默失效**（连目录都不建）。改成一次性 token：必须与盘上 owner.json 里的 token 一致才算重入。
  const inheritedToken = String(process.env.DSH_GATE_LOCK_TOKEN || '')
  if (inheritedToken) {
    const owner = readOwner(lockPath)
    if (owner && owner.token === inheritedToken) return () => {}
  }
  // #132 : maxAgeMs ne sert PLUS à reprendre un verrou VIVANT : l'âge ne prouve pas que le
  // propriétaire est mort ni que son pid a été réutilisé (preflight peut durer 10 min). Le
  // paramètre reste accepté pour compatibilité d'API ; la reprise repose sur le propriétaire
  // mort ou un pid réutilisé prouvé (identité /proc starttime), plus sur un simple délai.
  const started = Date.now()
  let waited = false
  for (;;) {
    try {
      mkdirSync(lockPath)
      const token = String(process.pid) + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      process.env.DSH_GATE_LOCK_TOKEN = token
      writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
        name, pid: process.pid, at: new Date().toISOString(), cwd: process.cwd(), token,
        start: procStart(process.pid), // #132 : identité /proc starttime (null hors Linux)
      }, null, 2))
      if (waited && !quiet) console.log('（等到锁了：另一个门禁先跑完了）')
      return () => {
        if (process.env.DSH_GATE_LOCK_TOKEN === token) delete process.env.DSH_GATE_LOCK_TOKEN
        // 只删自己的锁：一个被挂起的旧进程醒来时，锁可能已经归别人了 ——
        // 无条件 rmSync 会把新持有者的锁拆掉（审核 W5）。
        const owner = readOwner(lockPath)
        if (owner && Number(owner.pid) !== process.pid) return
        try { rmSync(lockPath, { recursive: true, force: true }) } catch { /* 尽力而为 */ }
      }
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
      const owner = readOwner(lockPath)
      const ownerAlive = owner ? alive(Number(owner.pid)) : false
      // #132 : pid réutilisé — vivant mais plus le processus qui a pris le verrou. Prouvé via
      // l'identité /proc starttime ; non prouvable hors Linux → verrou vivant respecté.
      let reused = false
      if (owner && ownerAlive && owner.start) {
        const nowStart = procStart(Number(owner.pid))
        reused = Boolean(nowStart) && nowStart !== owner.start
      }
      // #133 : répertoire de verrou SANS owner.json — création interrompue entre mkdirSync et
      // l'écriture du propriétaire. readOwner renvoie null, l'âge reste 0 → un orphelin vieux de
      // minutes passait pour «initialisation en cours» → GATE_BUSY à tort. Récent = grâce
      // (INIT_GRACE_MS, on attend) ; ancien = orphelin (créateur mort) → on récupère.
      let orphan = false
      if (!owner) {
        try { orphan = Date.now() - statSync(lockPath).mtimeMs > INIT_GRACE_MS } catch { /* disparu entre-temps */ }
      }
      // #132 : un verrou VIVANT n'est plus repris sur l'âge seul. On ne le reprend que si le
      // propriétaire est mort, ou si son pid a été réutilisé (identité /proc starttime), ou si
      // c'est un orphelin ancien (#133). Un contrôle long et vivant est respecté, quelle qu'en soit la durée.
      if ((!owner && orphan) || (owner && (!ownerAlive || reused))) {
        if (!quiet) console.log('清理陈旧锁：' + JSON.stringify(owner))
        try { rmSync(lockPath, { recursive: true, force: true }) } catch { /* 下一轮再试 */ }
        continue
      }
      if (Date.now() - started > timeoutMs) {
        // 用类型化的错误：只读检查可以选择「跳过」而不是「假红」
        const error = new Error('另一个门禁还在跑（pid ' + (owner && owner.pid) + '，从 ' + (owner && owner.at) + ' 开始）')
        error.code = 'GATE_BUSY'
        error.owner = owner
        throw error
      }
      if (!waited && !quiet) {
        console.log('另一个门禁在跑（pid ' + (owner && owner.pid) + '），等它……')
        waited = true
      }
      sleepSync(250)
    }
  }
}

/** 包一层：无论成功失败都释放。 */
export function withGate(name, fn, options) {
  const release = acquireGate(name, options)
  try {
    return fn()
  } finally {
    release()
  }
}

export const GATE_LOCK_PATH = LOCK
