// Fichiers privés des opérations locales, sous le même verrou que le serveur.
import { isUtf8 } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function checkPath(path, directory = false) {
  let stat
  try { stat = lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (stat.isSymbolicLink() || (!directory && stat.nlink > 1)) throw new Error('Lien de fichiers refusé.')
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error('Chemin de profil invalide.')
  return true
}

export function read(path) {
  if (!checkPath(path)) return null
  const bytes = readFileSync(path)
  if (!isUtf8(bytes)) throw new Error('Données UTF-8 incomplètes ou illisibles. Conservez les fichiers originaux.')
  return bytes.toString('utf8')
}

export function write(path, data) {
  const temp = path + '.tmp-' + randomBytes(10).toString('hex')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, path)
  } catch (error) {
    if (checkPath(temp)) unlinkSync(temp)
    throw error
  }
  if (process.platform !== 'win32') {
    const dir = openSync(dirname(path), 'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  }
}

export function lock(file, execute) {
  const path = file + '.lock'
  const token = [process.pid, Date.now(), randomBytes(10).toString('hex')].join(':')
  let fd
  try { fd = openSync(path, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Verrou du profil déjà présent.')
    throw error
  }
  try {
    writeFileSync(fd, token)
    return execute()
  } finally {
    closeSync(fd)
    if (read(path) === token) unlinkSync(path)
  }
}
