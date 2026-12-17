// Issue #62 : sauvegarde et récupération fiables des fichiers de l'autocontrôle.
//
// Pourquoi un module séparé : `scripts/verify-gates.mjs` injecte des fautes dans des
// fichiers réels puis les restaure ; si le processus est tué entre l'injection et la
// restauration, le manifeste de récupération est la seule trace. Ce module est la partie
// PURE de cette mécanique (pas d'exécution de gates) — testable sur copie jetable :
//   - `mkdirSync` est importé ici (avant : absent des imports de verify-gates.mjs, donc
//     l'appel jetait une ReferenceError avalée par un catch vide → manifeste JAMAIS écrit) ;
//   - les échecs de persistance sont SIGNALÉS (stderr) au lieu d'être masqués ;
//   - `injected` est renseigné à chaque injection (avant : toujours null → la logique de
//     conflit de `restoreAll` était morte et une édition indépendante était écrasée) ;
//   - `restoreAll` ne réécrit QUE ce que l'autocontrôle a injecté ; toute autre édition
//     concurrente remonte en conflit explicite (jamais écrasée sans force).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function makeRecoverer({ root, recoverDir }) {
  const manifest = join(recoverDir, 'manifest.json')

  function snapshot(watched) {
    const files = {}
    for (const rel of watched) {
      const abs = join(root, rel)
      try {
        files[rel] = { original: readFileSync(abs, 'utf8'), injected: null, existed: true }
      } catch {
        files[rel] = { original: null, injected: null, existed: false }
      }
    }
    return files
  }

  function persist(files) {
    try {
      mkdirSync(recoverDir, { recursive: true })
      writeFileSync(manifest, JSON.stringify({ at: new Date().toISOString(), files }, null, 2))
    } catch (error) {
      // Issue #62 : on signale au lieu d'avaler — un manifeste qui n'écrit pas doit être visible.
      console.error('WARN récupération : manifeste non écrit (' + String(error && error.message).slice(0, 120) + ')')
    }
  }

  /** Trace une injection : la restauration future saura que CE contenu vient de nous. */
  function markInjected(files, rel, content) {
    if (files[rel]) {
      files[rel].injected = content
      persist(files)
    }
  }

  /**
   * Rend l'arbre à l'état d'avant l'autocontrôle.
   * - fichier jamais touché (current === original) : intact ;
   * - contenu == ce qu'on a injecté : on rend l'original ;
   * - fichier créé par nous (existed false) : supprimé ;
   * - toute autre édition : CONFLIT explicite, jamais écrasé sauf force.
   */
  function restoreAll(files, { force = false } = {}) {
    const conflicted = []
    let restored = 0
    for (const [rel, entry] of Object.entries(files || {})) {
      const abs = join(root, rel)
      if (!entry.existed) {
        try { if (existsSync(abs)) { rmSync(abs); restored += 1 } } catch { /* Poursuivre les autres opérations de nettoyage. */ }
        continue
      }
      let current = null
      try { current = readFileSync(abs, 'utf8') } catch { current = null }
      if (current === entry.original) continue
      const ours = entry.injected !== null && current === entry.injected
      if (ours || force) {
        try { writeFileSync(abs, entry.original); restored += 1 } catch { /* Poursuivre les autres opérations de nettoyage. */ }
      } else {
        conflicted.push(rel)
      }
    }
    try { rmSync(recoverDir, { recursive: true, force: true }) } catch { /* Reprendre le nettoyage à la prochaine exécution. */ }
    return { restored, conflicted }
  }

  return { snapshot, persist, markInjected, restoreAll, manifest }
}
