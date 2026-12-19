// Les bancs Chromium repèrent l’installation de DSH en lecture seule.
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'

const layouts = [
  [['Contents', 'Resources', 'app.asar'], ['Contents', 'MacOS', 'DeepSeek Harness']],
  [['resources', 'app.asar'], ['DeepSeek Harness.exe']],
]

function fileStat(path) {
  try {
    const stat = statSync(path, { throwIfNoEntry: false })
    return stat?.isFile() ? stat : null
  } catch { return null }
}

function candidate(root) {
  for (const [asarParts, electronParts] of layouts) {
    const asar = join(root, ...asarParts)
    const electron = join(root, ...electronParts)
    const stat = fileStat(asar)
    if (stat && fileStat(electron)) return { root, asar, electron, mtimeMs: stat.mtimeMs }
  }
  return null
}

function archiveRoot(asar) {
  const resources = dirname(asar)
  const parent = dirname(resources)
  return basename(resources) === 'Resources' && basename(parent) === 'Contents' ? dirname(parent) : parent
}

export function resolveChromiumInstall(env = process.env) {
  if (env.DSH_ASAR || env.DSH_ELECTRON) {
    if (!env.DSH_ASAR || !env.DSH_ELECTRON) throw new Error('DSH_ASAR et DSH_ELECTRON doivent être définis ensemble')
    const asar = resolve(env.DSH_ASAR)
    const electron = resolve(env.DSH_ELECTRON)
    if (!fileStat(asar)) throw new Error('DSH_ASAR : fichier introuvable — ' + asar)
    if (!fileStat(electron)) throw new Error('DSH_ELECTRON : fichier introuvable — ' + electron)
    return { root: archiveRoot(asar), asar, electron, source: 'env:DSH_ASAR+DSH_ELECTRON' }
  }
  if (env.DSH_INSTALL_ROOT) {
    const root = resolve(env.DSH_INSTALL_ROOT)
    const install = candidate(root)
    if (install) return { ...install, source: 'env:DSH_INSTALL_ROOT' }
    const pairs = layouts.map(pair => pair.map(parts => parts.join('/')).join(' + ')).join(' ou ')
    throw new Error('DSH_INSTALL_ROOT : paire absente sous ' + root + ' — attendu : ' + pairs)
  }
  const parents = []
  if (env.DSH_INSTALL_SCAN) {
    for (const part of env.DSH_INSTALL_SCAN.split(delimiter)) if (part.trim()) parents.push(resolve(part.trim()))
  } else {
    if (env.DSH_HOME) parents.push(resolve(env.DSH_HOME, '..'))
    if (env.DSH_PROFILE_DIR) parents.push(resolve(env.DSH_PROFILE_DIR, '..', '..', '..'))
    if (process.platform === 'darwin') parents.push('/Applications', join(homedir(), 'Applications'))
  }
  const roots = new Set()
  for (const parent of new Set(parents)) {
    try { for (const name of readdirSync(parent)) roots.add(join(parent, name)) } catch { /* Répertoire inaccessible, poursuivre la recherche. */ }
  }
  const candidates = [...roots].map(candidate).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (candidates.length === 0) {
    throw new Error('Installation DSH introuvable (' + (parents.join(' | ') || 'aucun dossier à scanner')
      + '). Définissez DSH_INSTALL_ROOT ou la paire DSH_ASAR + DSH_ELECTRON.')
  }
  return { ...candidates[0], source: 'scan:mtime-latest' }
}
