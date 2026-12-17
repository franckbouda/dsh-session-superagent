// Enregistrer et nettoyer les répertoires temporaires à la sortie.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const made = []

process.on('exit', () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Laisser les fichiers encore occupés au prochain nettoyage.
    }
  }
})

export function tempDir(prefix = 'dsh-gate-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

export function writeTextFile(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

export function writeJsonFile(path, value) {
  writeTextFile(path, JSON.stringify(value, null, 2) + '\n')
}
