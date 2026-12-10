/**
 * 门禁互斥锁：同一时刻只允许一个「会改仓库文件」的检查在跑。
 *
 * 为什么需要：反向用例（`regression-cases.mjs`）会临时改坏 `package.json` / `client.js` / `README.md`
 * 再还原。两个这样的进程交错时，后一个会把前一个的**注入**当成原件写回去 ——
 * 2026-11-05 真机事故：`client.js` 里永久留下 `ZZ_DUP` 两行、`package.json` 的 `files` 少了两项、
 * `README.md` 的单测数变成 `9999`。当时看到的现象是「改坏后 code=0 / 还原后 code=1」这种反号。
 *
 * 实现：用 `mkdirSync` 的原子性（EEXIST 即被占用）做锁，锁目录里写 pid、进程启动标识与拿锁时间。
 * - 持锁进程已死或可靠的启动标识证明 pid 已被复用 → 视为陈旧锁，清掉重试；
 * - 无法验证启动标识时不按持锁时间接管；
 * - owner.json 尚未写入 → 给新目录留出宽限期；超期只清理空目录。
 */
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK = join(ROOT, '.gate-lock')
const OWNERLESS_GRACE_MS = 5_000

/** 同步睡眠（不求人、不引依赖）。 */
const sleepSync = (ms) => {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

const START_ID_PATTERN = {
  linux: /^linux:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\d+$/,
  darwin: /^darwin:[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/,
}[process.platform]
const validStartId = (id) => typeof id === 'string' && START_ID_PATTERN?.test(id)

const readProcessStart = (pid) => {
  let id
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      // Field 22 is the kernel start time in ticks; comm (field 2) can contain spaces and parentheses.
      const endOfComm = stat.lastIndexOf(') ')
      if (endOfComm === -1) return null
      const ticks = stat.slice(endOfComm + 2).split(/\s+/)[19]
      const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
      id = `linux:${bootId}:${ticks}`
    } else if (process.platform === 'darwin') {
      // Fixed formatting makes lstart comparable. Starts in the same second are indistinguishable.
      const ps = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC0' }, timeout: 500, killSignal: 'SIGKILL',
      })
      if (ps.error || ps.status !== 0) return null
      id = 'darwin:' + ps.stdout.trim().replace(/ +/g, ' ')
    }
  } catch {
    return null // Unavailable metadata is not evidence that the process changed.
  }
  return validStartId(id) ? id : null
}

const isStaleOwner = ({ pid, processStart }) => {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error?.code === 'ESRCH') return true
    if (error?.code !== 'EPERM') return false
  }
  if (!validStartId(processStart)) return false
  const currentStart = readProcessStart(pid)
  return currentStart !== null && currentStart !== processStart
}

const readOwner = (lockPath) => {
  try {
    const raw = readFileSync(join(lockPath, 'owner.json'), 'utf8')
    return { owner: JSON.parse(raw), raw }
  } catch (error) {
    return { owner: null, missing: error?.code === 'ENOENT' }
  }
}

const readLockDirectory = (lockPath) => {
  try {
    const stat = lstatSync(lockPath, { throwIfNoEntry: false })
    return stat?.isDirectory() ? stat : null
  } catch {
    return null
  }
}

const unchangedDirectory = (lockPath, before) => {
  const after = readLockDirectory(lockPath)
  return before && after && before.dev === after.dev && before.ino === after.ino
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
}

/**
 * 拿锁。拿不到就等（默认最多等 240 秒），超时抛错。
 */
export function acquireGate(name = 'mutate', { timeoutMs = 240000, quiet = false, lockPath = LOCK } = {}) {
  // 可重入：门禁跑器自己会调用别的门禁脚本（如 audit-pack），子进程再抢同一把锁就是死锁。
  // 真机事故（2026-11-05）：父子互相等，两个进程挂了两分钟才被 timeout 杀掉。
  //
  // 审核 T18：重入判据以前是「固定名字的环境变量」—— 只要有人 export DSH_GATE_LOCK_HELD=mutate，
  // 锁就**静默失效**（连目录都不建）。改成一次性 token：必须与盘上 owner.json 里的 token 一致才算重入。
  const inheritedToken = String(process.env.DSH_GATE_LOCK_TOKEN || '')
  if (inheritedToken) {
    const { owner } = readOwner(lockPath)
    if (owner?.token === inheritedToken) return () => {}
  }
  // Probe before mkdir so it cannot consume the ownerless grace period.
  const processStart = readProcessStart(process.pid)
  const started = Date.now()
  let waited = false
  for (;;) {
    try {
      mkdirSync(lockPath)
      const token = String(process.pid) + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      // 超过宽限期才恢复的进程，不能覆盖后来者已写入的 owner.json。
      writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
        name, pid: process.pid, at: new Date().toISOString(), cwd: process.cwd(), token, processStart,
      }, null, 2), { flag: 'wx' })
      process.env.DSH_GATE_LOCK_TOKEN = token
      if (waited && !quiet) console.log('（等到锁了：另一个门禁先跑完了）')
      return () => {
        if (process.env.DSH_GATE_LOCK_TOKEN === token) delete process.env.DSH_GATE_LOCK_TOKEN
        // 只删自己的锁：一个被挂起的旧进程醒来时，锁可能已经归别人了 ——
        // 无条件 rmSync 会把新持有者的锁拆掉（审核 W5）。
        const directory = readLockDirectory(lockPath)
        const { owner } = readOwner(lockPath)
        if (owner?.token !== token || !unchangedDirectory(lockPath, directory)) return
        try { rmSync(lockPath, { recursive: true, force: true }) } catch { /* 尽力而为 */ }
      }
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
      const directory = readLockDirectory(lockPath)
      const { owner, missing, raw } = readOwner(lockPath)
      const now = Date.now()
      const staleOwner = owner && isStaleOwner(owner)
      const staleOwnerless = missing && directory && now - directory.mtimeMs >= OWNERLESS_GRACE_MS
      // 删除前重新核对目录及持有者，尽量避免并发清理时拆掉已被替换的锁。
      if ((staleOwnerless || (staleOwner && readOwner(lockPath).raw === raw)) && unchangedDirectory(lockPath, directory)) {
        try {
          // 无主锁只能按空目录删除；若此时已写入 owner.json，rmdirSync 会失败。
          if (staleOwnerless) rmdirSync(lockPath)
          else rmSync(lockPath, { recursive: true, force: true })
          if (!quiet) console.log('清理陈旧锁：' + JSON.stringify(owner))
          continue
        } catch { /* 清理失败仍按正常等待与超时处理 */ }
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
