#!/usr/bin/env node
// Diagnostic local des profils DSH. La version installée, la déclaration npm et
// la version du dépôt sont trois informations indépendantes.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const { name: pkgName, version: current } = source
const { values } = parseArgs({ options: {
  fix: { type: 'boolean' },
  profile: { type: 'string' },
  'require-current': { type: 'boolean' },
  'dsh-version': { type: 'string' },
} })
const dsh = values['dsh-version'] ?? process.env.DSH_VERSION
const standard = join(homedir(), '.dsh')
const legacy = join(homedir(), 'DeepSeek Harness', 'home')
const home = process.env.DSH_HOME || (existsSync(join(standard, 'profiles')) ? standard : legacy)
const profiles = join(home, 'profiles')

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function localTarget(dir, spec) {
  if (!spec.startsWith('file:')) return null
  try {
    return spec.startsWith('file://') ? fileURLToPath(spec) : resolve(dir, spec.slice(5))
  } catch {
    return null
  }
}

function pointsToSource(target) {
  if (!target) return false
  try {
    return realpathSync(target) === realpathSync(root)
  } catch {
    return false
  }
}

// Une archive npm n’est pas un lien vers le dépôt. Lire uniquement son
// manifeste sur la sortie standard, sans extraction sur disque ni installation.
function archiveVersion(target, report) {
  const file = basename(target)
  const version = file.slice(pkgName.length + 1, -4)
  if (file !== `${pkgName}-${version}.tgz` || !/^\d+\.\d+\.\d+$/.test(version) || !semver.valid(version)) {
    report(false, `nom d’archive invalide, attendu ${pkgName}-x.y.z.tgz`)
    return null
  }
  let manifest
  try {
    if (!statSync(target).isFile()) throw new Error()
    manifest = JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], {
      cwd: dirname(target), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
    }))
  } catch (error) {
    report(false, error.path === 'tar' && error.code === 'ENOENT' ? 'commande tar introuvable' : `archive ${file} absente ou manifeste illisible`)
    return null
  }
  if (manifest?.name !== pkgName || manifest.version !== version) {
    report(false, `le manifeste ne correspond pas au nom de l’archive ${file}`)
    return null
  }
  return version
}

// Les deux dépendances directes de SuperAgent exportent leur package.json.
// Résoudre depuis le plugin (y compris les liens pnpm) sans charger leur code.
function checkDependencies(manifest, installed, report) {
  const resolvedManifest = realpathSync(manifest)
  const local = createRequire(resolvedManifest)
  for (const [name, range] of Object.entries(installed.dependencies || {})) {
    if (!Object.hasOwn(source.dependencies, name)) continue
    let path
    try {
      path = local.resolve(name + '/package.json')
      local.resolve(name)
    } catch {
      report(false, name + ' introuvable depuis le plugin')
      continue
    }
    const version = readJson(path)?.version
    const location = dirname(path) === join(dirname(resolvedManifest), 'node_modules', name)
      ? 'dans le plugin' : 'résolue hors du plugin (profil ou espace partagé)'
    report(semver.satisfies(version, range), `${name} ${version || 'inconnue'} ${location}, attendu ${range}`)
  }
}

function inspect(profile) {
  const dir = join(profiles, profile)
  const pkgPath = join(dir, 'package.json')
  const pkg = readJson(pkgPath)
  const declared = pkg?.dependencies?.[pkgName]
  if (!declared && !values.profile) return null
  let ok = true
  const report = (passed, detail) => {
    if (!passed) ok = false
    console.log(`${passed ? 'PASS' : 'FAIL'} ${profile} · ${detail}`)
  }
  if (typeof declared !== 'string' || !declared.trim()) {
    report(false, `déclaration de ${pkgName} absente ou illisible`)
    return false
  }
  const spec = declared.trim()
  const target = localTarget(dir, spec)
  const file = pointsToSource(target)
  const archive = !file && target?.endsWith('.tgz')
  const range = file ? current : archive ? archiveVersion(target, report) : semver.validRange(spec)
  if (archive && !range) return false
  if (!range) {
    console.log(`SKIP ${profile} · source externe ou déclaration sans plage npm comparable`)
    return null
  }
  const manifest = join(dir, 'node_modules', pkgName, 'package.json')
  const installed = readJson(manifest)
  if (installed?.name !== pkgName || !semver.valid(installed.version)) {
    report(false, `${pkgName} absent, version invalide ou manifeste illisible`)
    return false
  }
  const version = installed.version
  const engines = installed.engines || {}
  if (engines.node) {
    report(semver.satisfies(process.versions.node, engines.node), `Node du diagnostic ${process.versions.node}, attendu ${engines.node}`)
  }
  if (dsh) {
    report(Boolean(engines.dsh && semver.satisfies(dsh, engines.dsh)), `DSH ${dsh}, compatibilité déclarée ${engines.dsh || 'inconnue'}`)
  } else {
    console.log(`SKIP ${profile} · compatibilité DSH non vérifiée, préciser --dsh-version`)
  }
  checkDependencies(manifest, installed, report)
  if (version !== current) {
    const note = `version installée ${version}, dépôt ${current}`
    if (values['require-current']) report(false, note)
    else console.log(`INFO ${profile} · ${note}`)
  }
  if (file) {
    report(version === current, `file: ${current}, installation ${version}` + (version !== current ? ' · copie périmée ou différente du dépôt' : ''))
  } else if (archive) {
    report(version === range, `archive ${basename(target)}, installation ${version}`)
  } else if (semver.satisfies(version, range)) {
    report(true, `déclaration ${spec}, installation ${version}`)
  } else if (values.fix && ok && semver.valid(spec)) {
    // Conserver les plages, les liens et les déclarations dont on ne peut pas
    // garantir l'alignement. Ne jamais annoncer une réparation non effectuée.
    pkg.dependencies[pkgName] = version
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    console.log(`FIX  ${profile} · déclaration ${spec} → ${version}`)
  } else {
    const risk = semver.gtr(version, range) ? ' · risque de rétrogradation silencieuse à la prochaine installation' : ''
    report(false, `installation ${version} hors de la plage ${spec}${risk}`)
  }
  return ok
}

if (dsh !== undefined && !semver.valid(dsh)) {
  console.error('FAIL Version DSH invalide. Indiquez une version complète avec --dsh-version.')
  process.exitCode = 1
} else {
  const names = existsSync(profiles) ? readdirSync(profiles) : []
  const results = names.filter((name) => values.profile === undefined || name === values.profile)
    .map(inspect).filter((value) => value !== null)
  if (!results.length) {
    console.log(`SKIP Aucun profil comparable pour ${pkgName}.`)
    process.exitCode = 2
  } else if (results.includes(false)) {
    process.exitCode = 1
  }
}
