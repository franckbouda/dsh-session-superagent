// 门禁互斥锁：会「改坏再还原」的检查必须独占，否则两个进程交错会把注入当原件写回去。
// 真机事故（2026-11-05）：client.js 永久留下 ZZ_DUP 两行、package.json 的 files 少两项、README 单测数变 9999。
//
// 审核 M4：**这些用例绝不能碰仓库根的生产锁** —— `preflight` 的第一项就是 `node --test`，
// 并行跑两次时第二次会删掉第一次正持有的锁（等于把事故重演一遍）。所以每条用例都显式传临时目录。
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs, { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

import { acquireGate } from '../scripts/gate-lock.mjs'

// 统一走 tempDir()（退出时自动清理）：本机规则要求测试不许自己 mkdtemp
const tmpLock = () => join(tempDir('gate-lock-'), '.gate-lock')

test('拿锁 → 目录存在 → 释放后消失', () => {
  const lockPath = tmpLock()
  const release = acquireGate('unit-basic', { quiet: true, lockPath })
  assert.ok(existsSync(lockPath), '持锁期间锁目录必须存在')
  release()
  assert.ok(!existsSync(lockPath), '释放后锁目录必须消失')
})

test('重复释放不抛（finally 里会调两次）', () => {
  const release = acquireGate('unit-double', { quiet: true, lockPath: tmpLock() })
  release()
  assert.doesNotThrow(() => release(), '第二次释放要静默')
})

test('陈旧锁（持有者进程已死）不必等五分钟就能清理', (t) => {
  const lockPath = tmpLock()
  const stalePid = process.pid === 1 ? 2 : 1
  mkdirSync(lockPath)
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'stale', pid: stalePid, at: new Date().toISOString(),
  }))
  const kill = process.kill
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === stalePid && signal === 0) throw Object.assign(new Error('process exited'), { code: 'ESRCH' })
    return kill(pid, signal)
  })
  const release = acquireGate('unit-stale', noWait(t, lockPath))
  // 审核 T23：以前只断言 existsSync —— 那个目录是**测试自己**刚 mkdir 的，恒真。
  // 真正的判据是「owner.json 换成了当前进程」。
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
  assert.equal(Number(owner.pid), process.pid, '陈旧锁应该被本进程接管')
  assert.equal(owner.name, 'unit-stale')
  release()
})

// 回拨目录 mtime，无需等真实的宽限期；让超时检查也不用真的睡眠。
const backdate = (lockPath) => {
  const past = new Date(Date.now() - 30_000)
  utimesSync(lockPath, past, past)
}
const noWait = (t, lockPath, advanceMs = 0) => {
  let now = Date.now() + advanceMs
  t.mock.method(Date, 'now', () => ++now)
  return { quiet: true, timeoutMs: 0, lockPath }
}

const SIX_MINUTES_MS = 6 * 60_000
const supportedStartProbe = ['darwin', 'linux'].includes(process.platform)
const bootId = 'cceed8bb-556b-4ceb-ab15-9c2a75658647'
const fakeStart = (second) => process.platform === 'darwin'
  ? `darwin:Mon Nov 16 01:23:0${second} 2026`
  : `linux:${bootId}:12345${second}`

// Simulate kernel launch metadata, not the lock's decision about it.
const mockProcessStart = (t, second) => {
  const { readFileSync: read } = fs
  const { spawnSync } = childProcess
  const mock = process.platform === 'darwin'
    ? t.mock.method(childProcess, 'spawnSync', (file, args, options) => {
      if (file !== '/bin/ps' || !args.includes(String(process.pid))) return spawnSync(file, args, options)
      return second === null
        ? { status: 1, stdout: '' }
        : { status: 0, stdout: fakeStart(second).slice('darwin:'.length) + '\n' }
    })
    : t.mock.method(fs, 'readFileSync', (path, ...args) => {
      if (path === '/proc/sys/kernel/random/boot_id') return bootId + '\n'
      if (path !== `/proc/${process.pid}/stat`) return read(path, ...args)
      if (second === null) throw Object.assign(new Error('proc stat unavailable'), { code: 'EACCES' })
      // Field 2 (comm) may contain whitespace and closing parentheses.
      return `${process.pid} (gate ) fixture) S ${'1 '.repeat(18)}12345${second} 999 0\n`
    })
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
}

test('持锁者活过五分钟：仍忙，且只有原持锁者能正常释放', (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  if (supportedStartProbe) mockProcessStart(t, 1)
  const release = acquireGate('original-holder', { quiet: true, lockPath })
  const raw = readFileSync(ownerPath, 'utf8')
  const owner = JSON.parse(raw)
  try {
    delete process.env.DSH_GATE_LOCK_TOKEN // Unrelated contender, not an inheriting child.
    const options = noWait(t, lockPath, SIX_MINUTES_MS)
    assert.throws(() => acquireGate('contender', options), { code: 'GATE_BUSY', owner })
    assert.equal(readFileSync(ownerPath, 'utf8'), raw)
    if (supportedStartProbe) assert.equal(owner.processStart, fakeStart(1))

    process.env.DSH_GATE_LOCK_TOKEN = owner.token
    acquireGate('inheriting-child', options)()
    assert.equal(readFileSync(ownerPath, 'utf8'), raw)
    assert.equal(process.env.DSH_GATE_LOCK_TOKEN, owner.token)
  } finally {
    release()
  }
  assert.ok(!existsSync(lockPath))
  assert.equal(process.env.DSH_GATE_LOCK_TOKEN, undefined)
})

test('旧格式没有启动标识：PID 仍活着就不能按年龄接管', (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  const owner = { name: 'legacy', pid: process.pid, at: new Date().toISOString(), token: 'legacy-owner' }
  mkdirSync(lockPath)
  writeFileSync(ownerPath, JSON.stringify(owner))

  assert.throws(() => acquireGate('contender', noWait(t, lockPath, SIX_MINUTES_MS)), { code: 'GATE_BUSY', owner })
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, 'utf8')), owner)
})

test('同一 PID 的启动标识已改变：新锁也可以接管', { skip: !supportedStartProbe ? 'Process start identity is implemented on Linux and macOS' : false }, (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  mkdirSync(lockPath)
  writeFileSync(ownerPath, JSON.stringify({
    name: 'exited-holder', pid: process.pid, at: new Date().toISOString(), token: 'exited-owner', processStart: fakeStart(1),
  }))
  mockProcessStart(t, 2)

  const release = acquireGate('successor', noWait(t, lockPath))
  try {
    const owner = JSON.parse(readFileSync(ownerPath, 'utf8'))
    assert.equal(owner.pid, process.pid)
    assert.equal(owner.name, 'successor')
    assert.equal(owner.processStart, fakeStart(2))
    assert.equal(owner.token, process.env.DSH_GATE_LOCK_TOKEN)
  } finally {
    release()
  }
  assert.ok(!existsSync(lockPath))
})

test('无法读取当前启动标识：即使 PID 探测返回 EPERM，也不接管', { skip: !supportedStartProbe ? 'Process start identity is implemented on Linux and macOS' : false }, (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  const owner = {
    name: 'unverifiable', pid: process.pid, at: new Date().toISOString(), token: 'unverifiable-owner', processStart: fakeStart(1),
  }
  mkdirSync(lockPath)
  writeFileSync(ownerPath, JSON.stringify(owner))
  mockProcessStart(t, null)
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('permission denied'), { code: 'EPERM' }) })

  assert.throws(() => acquireGate('contender', noWait(t, lockPath, SIX_MINUTES_MS)), { code: 'GATE_BUSY', owner })
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, 'utf8')), owner)
})

test('超过宽限期的无主锁可被接管并释放', (t) => {
  const lockPath = tmpLock()
  mkdirSync(lockPath)
  backdate(lockPath)

  const release = acquireGate('recovered-ownerless', noWait(t, lockPath))
  try {
    const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
    assert.equal(owner.pid, process.pid)
    assert.equal(owner.name, 'recovered-ownerless')
  } finally {
    release()
  }
  assert.ok(!existsSync(lockPath))
})

test('宽限期内无 owner.json 的锁仍忙', (t) => {
  const lockPath = tmpLock()
  mkdirSync(lockPath)

  assert.throws(() => acquireGate('contender', noWait(t, lockPath)), { code: 'GATE_BUSY', owner: null })
  assert.ok(existsSync(lockPath))
  assert.ok(!existsSync(join(lockPath, 'owner.json')))
})

test('锁目录很旧，但有效的持锁者仍受保护', (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  const owner = { name: 'live', pid: process.pid, at: new Date().toISOString(), token: 'live-owner' }
  mkdirSync(lockPath)
  writeFileSync(ownerPath, JSON.stringify(owner))
  backdate(lockPath)

  assert.throws(() => acquireGate('contender', noWait(t, lockPath)), { code: 'GATE_BUSY', owner })
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, 'utf8')), owner)
})

test('无主锁检查期间若被新目录替换，不拆新锁', (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  const displacedPath = join(lockPath, '..', 'old-lock')
  mkdirSync(lockPath)
  backdate(lockPath)

  const read = fs.readFileSync
  let replaced = false
  const mock = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    try {
      return read(path, ...args)
    } catch (error) {
      if (path === ownerPath && error.code === 'ENOENT' && !replaced) {
        renameSync(lockPath, displacedPath)
        mkdirSync(lockPath)
        replaced = true
      }
      throw error
    }
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => acquireGate('contender', noWait(t, lockPath)), { code: 'GATE_BUSY' })
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.ok(replaced)
  assert.ok(existsSync(lockPath))
  assert.ok(!existsSync(ownerPath))
})

test('检查陈旧持锁者时若锁被替换，不拆新锁', (t) => {
  const lockPath = tmpLock()
  const ownerPath = join(lockPath, 'owner.json')
  const stalePid = process.pid === 1 ? 2 : 1
  const liveOwner = { name: 'live', pid: process.pid, at: new Date().toISOString(), token: 'replacement' }
  mkdirSync(lockPath)
  writeFileSync(ownerPath, JSON.stringify({ ...liveOwner, pid: stalePid, token: 'stale' }))
  const kill = process.kill
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid !== stalePid || signal !== 0) return kill(pid, signal)
    renameSync(lockPath, join(lockPath, '..', 'old-lock'))
    mkdirSync(lockPath)
    writeFileSync(ownerPath, JSON.stringify(liveOwner))
    throw Object.assign(new Error('stale process exited'), { code: 'ESRCH' })
  })

  assert.throws(() => acquireGate('contender', noWait(t, lockPath)), { code: 'GATE_BUSY' })
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, 'utf8')), liveOwner)
})

test('单测不许再碰生产锁（M4 回归）', () => {
  const src = readFileSync(new URL('./gate-lock.test.mjs', import.meta.url), 'utf8')
  assert.ok(!/rmSync\(\s*GATE_LOCK_PATH/.test(src), '不许删除生产锁路径 —— 那会拆掉别人的锁')
  assert.ok(!/GATE_LOCK_PATH\s*\)/.test(src.split('import')[1] || ''), '生产锁路径不该出现在用例里')
})

test('释放时只删自己的锁（旧进程醒来不许拆新持有者的锁）', () => {
  const lockPath = tmpLock()
  const release = acquireGate('owner-test', { quiet: true, lockPath })
  // 模拟「锁已经归别人」：把 owner.json 改成另一个 pid
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'owner-test', pid: process.pid === 1 ? 2 : 1, at: new Date().toISOString(),
  }))
  release()
  assert.ok(existsSync(lockPath), '不是自己的锁，不能删')
  rmSync(lockPath, { recursive: true, force: true })
})

test('旧释放函数不能拆掉同一进程新拿到的锁', () => {
  const lockPath = tmpLock()
  const options = { quiet: true, lockPath }
  const releaseOld = acquireGate('old', options)
  releaseOld()
  const releaseNew = acquireGate('new', options)
  try {
    releaseOld()
    const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
    assert.equal(owner.name, 'new')
  } finally {
    releaseNew()
  }
})

test('重入判据是 token，不是「固定名字的环境变量」（T18：export 一下就静默失效）', async () => {
  const { acquireGate } = await import('../scripts/gate-lock.mjs')
  // 假 token：不该被当成重入
  process.env.DSH_GATE_LOCK_TOKEN = 'forged-token-not-ours'
  try {
    // 真拿锁（会建目录），说明假 token 没有绕过
    const tmpLock = tempDir('gate-lock-token-')
    const lockPath = join(tmpLock, 'lock')
    const release = acquireGate('test-forged', { timeoutMs: 2000, quiet: true, lockPath })
    assert.ok(process.env.DSH_GATE_LOCK_TOKEN !== 'forged-token-not-ours', '不该沿用伪造的 token')
    release()
  } finally {
    delete process.env.DSH_GATE_LOCK_TOKEN
  }
})
