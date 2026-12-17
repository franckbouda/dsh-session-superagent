#!/usr/bin/env node
// Inventaire des textes et des chemins du fork, puis de l’archive réellement assemblée.
// Aucun contenu des fichiers n’est imprimé. Les images font l’objet d’une recette séparée.
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const START = '5a9bcb00e98cf25b7d29f468b66c19bcfa2fb858'
const BUNDLE = 'node_modules/@mycf711/dsh-gate/'
const HAN = /\p{Script=Han}+/gu
// Les anciennes expressions régulières acceptent encore les signes de saisie
// pleine largeur. Contrôler leur présence littérale dans les fichiers et les
// chemins sans interdire ces plages Unicode dans le code de compatibilité.
const LITERAL = /[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]+/gu
const png = Buffer.from('89504e470d0a1a0a', 'hex')

function command(name, args, cwd, input) {
  const result = spawnSync(name, args, { cwd, input, maxBuffer: 128 * 1024 * 1024 })
  if (result.status !== 0 || result.error) throw new Error('Échec de ' + name + ' ' + args[0] + '. Vérifiez les outils, les dépendances et la présence de la révision de référence.')
  return result.stdout
}

function character(value, radix) {
  const cp = Number.parseInt(value, radix)
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : '\ufffd'
}

export function decodeText(input) {
  let text = input
  for (let depth = 0; depth < 8; depth++) {
    const next = text
      .replace(/(?:%[0-9a-f]{2})+/gi, (s) => Buffer.from(s.replaceAll('%', ''), 'hex').toString('utf8'))
      .replace(/&amp;/gi, '&')
      .replace(/&#(x[\da-f]+|\d+);?/gi, (_, s) => /^x/i.test(s) ? character(s.slice(1), 16) : character(s, 10))
      .replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\([0-9a-f]{4,6})(?![0-9a-f])/gi,
        (_, point, unit, byte, css) => character(point || unit || byte || css, 16))
    if (text === next) return text
    text = next
  }
  throw new Error('Encodages imbriqués trop profondément pour garantir le contrôle.')
}

function readText(data) {
  if (data.subarray(0, 8).equals(png)) return null
  const mark = data.subarray(0, 2).toString('hex')
  const encoding = mark === 'fffe' ? 'utf-16le' : mark === 'feff' ? 'utf-16be' : 'utf-8'
  try {
    const value = new TextDecoder(encoding, { fatal: true }).decode(data)
    if (value.includes('\0')) throw new Error()
    return value
  } catch {
    throw new Error('Fichier binaire ou encodage non reconnu. Ajouter un lecteur avant de poursuivre.')
  }
}

// Comparer des suites complètes par fichier et par mode d’encodage. Une suppression
// ne peut pas compenser l’ajout d’un autre texte, même de même longueur.
function occurrences(text, source) {
  if (!text) return []
  const result = []
  for (const [mode, input] of [['literal', text], ['decoded', decodeText(text.replace(HAN, ' '))]]) {
    let line = 1
    let pos = 0
    for (const match of input.matchAll(mode === 'literal' ? LITERAL : HAN)) {
      while (pos < match.index) if (input[pos++] === '\n') line++
      result.push({ key: source + ':' + mode + ':' + match[0], mode, line, length: [...match[0]].length })
    }
  }
  return result
}

export function compareFiles(current, baseline, { archive = false } = {}) {
  const inventory = { files: 0, images: [], affected: 0, literal: 0, decoded: 0, added: 0, details: [] }
  const published = archive ? packages(baseline) : null
  for (const [path, data] of current) {
    inventory.files++
    const content = readText(data)
    if (content === null) inventory.images.push(path)
    const found = [...occurrences(path, 'path'), ...occurrences(content, 'text')]
    if (!found.length) continue
    const reference = archive ? published(path) : path
    const previous = reference && baseline.get(reference)
    const stock = new Map()
    if (previous) {
      for (const { key } of [...occurrences(path, 'path'), ...occurrences(readText(previous), 'text')]) {
        stock.set(key, (stock.get(key) || 0) + 1)
      }
    }
    const detail = { path, literal: 0, decoded: 0, added: 0, lines: [] }
    for (const { key, mode, line, length } of found) {
      inventory[mode] += length
      detail[mode] += length
      if (stock.get(key)) {
        stock.set(key, stock.get(key) - 1)
      } else {
        inventory.added += length
        detail.added += length
        if (!detail.lines.includes(line)) detail.lines.push(line)
      }
    }
    inventory.affected++
    inventory.details.push(detail)
  }
  return inventory
}

// Les fichiers embarqués doivent déjà avoir été distribuables dans la référence.
// Un ancien document ajouté au paquet ne doit pas profiter de sa présence dans Git.
function packages(baseline) {
  const allowed = (prefix) => {
    const manifest = baseline.get(prefix + 'package.json')
    if (!manifest) return () => false
    const { files } = JSON.parse(readText(manifest))
    const paths = ['package.json', 'LICENSE', 'README.md', ...files.map((s) => s.replace(/\/$/, ''))]
    return (path) => paths.some((p) => path === p || path.startsWith(p + '/'))
  }
  const plugin = allowed('')
  const gate = allowed('packages/dsh-gate/')
  return (path) => {
    // npm ajoute automatiquement la licence et le README de l’espace de travail
    // lorsqu’un fichier de celui-ci est aussi publié en dehors de node_modules.
    if (/^packages\/dsh-gate\/(?:README(?:\.fr)?\.md|LICENSE)$/.test(path) && plugin('packages/dsh-gate/lib/display-fr.js')) return path
    if (!path.startsWith(BUNDLE)) return plugin(path) && path
    const file = path.slice(BUNDLE.length)
    return gate(file) && 'packages/dsh-gate/' + file
  }
}

function referenceFiles(root, base) {
  const run = (args, input) => command('git', args, root, input)
  const tree = run(['ls-tree', '-rz', '--full-tree', base]).toString().split('\0').filter(Boolean)
  const entries = tree.map((line) => {
    const [mode, type, id] = line.slice(0, line.indexOf('\t')).split(' ')
    if (type !== 'blob' || mode === '120000') throw new Error('Lien ou sous-module à contrôler explicitement.')
    return [line.slice(line.indexOf('\t') + 1), id]
  })
  const objects = run(['cat-file', '--batch'], entries.map(([, id]) => id + '\n').join(''))
  let cursor = 0
  return new Map(entries.map(([name, expected]) => {
    const end = objects.indexOf(10, cursor)
    const [id, type, size] = objects.toString('ascii', cursor, end).split(' ')
    if (id !== expected || type !== 'blob' || !/^\d+$/.test(size)) throw new Error('Référence Git incomplète.')
    cursor = end + 1 + Number(size) + 1
    if (cursor > objects.length) throw new Error('Objet Git tronqué.')
    return [name, objects.subarray(end + 1, cursor - 1)]
  }))
}

function trackedFiles(root) {
  const list = (mode) => command('git', ['ls-files', '-z', mode], root).toString().split('\0').filter(Boolean)
  // Une suppression locale reste dans l’index jusqu’à sa prise en compte par Git.
  const deleted = new Set(list('--deleted'))
  return list('--cached').filter((path) => !deleted.has(path)).map((path) => {
    const file = join(root, path)
    if (!lstatSync(file).isFile()) throw new Error('Lien ou sous-module à contrôler explicitement.')
    return [path, readFileSync(file)]
  })
}

function archiveFiles(root) {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-fr-'))
  try {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const result = command(npm, ['pack', '--json', '--ignore-scripts', '--offline', '--cache', join(dir, 'cache'), '--pack-destination', dir], root)
    const [packed] = JSON.parse(result.toString())
    if (!/^[\w.-]+\.tgz$/.test(packed?.filename)) throw new Error('Nom d’archive npm invalide.')
    command('tar', ['-xzf', packed.filename], dir)
    const files = new Map()
    const collect = (prefix) => {
      const current = join(dir, 'package', prefix)
      for (const item of readdirSync(current, { withFileTypes: true })) {
        const name = prefix + item.name
        if (item.isDirectory()) collect(name + '/')
        else if (item.isFile()) files.set(name, readFileSync(join(current, item.name)))
        else throw new Error('Lien inattendu dans le paquet npm.')
      }
    }
    collect('')
    if (!files.has('package.json') || !files.has(BUNDLE + 'gates/default.json') ||
        !files.has(BUNDLE + 'lib/index.js') || packed.files.some((f) => !files.has(f.path))) {
      throw new Error('Archive ou dépendance dsh-gate incomplète.')
    }
    return files
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export function run(root, argv) {
  const index = argv.indexOf('--base')
  const value = index < 0 ? START : argv[index + 1]
  if (!/^[a-f0-9]{40}$/.test(value)) throw new Error('Le SHA de référence doit comporter 40 caractères hexadécimaux.')
  const base = /^0+$/.test(value) ? START : value
  const reference = index < 0 || argv.includes('--strict') ? new Map() : referenceFiles(root, base)
  const result = { base, repository: compareFiles(trackedFiles(root), reference) }
  if (argv.includes('--pack')) result.archive = compareFiles(archiveFiles(root), reference, { archive: true })
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    const report = run(process.cwd(), args)
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2))
    for (const [label, group] of [['Dépôt', report.repository], ['Archive npm', report.archive]]) {
      if (!group) continue
      if (!args.includes('--json')) {
        console.log(label + ' — ' + group.files + ' fichiers, ' + group.images.length + ' images à relire, ' +
          group.affected + ' chemins ou textes concernés, ' + group.literal + ' caractères Han ou signes typographiques asiatiques littéraux, ' +
          group.decoded + ' décodés, ' + group.added + ' nouveaux ou remplacés.')
        for (const file of group.details.filter((f) => f.added).slice(0, 30)) {
          console.log('  ' + JSON.stringify(file.path) + ' — lignes ' + file.lines.slice(0, 12).join(', '))
        }
      }
      if (group.added) process.exitCode = 1
    }
  } catch (error) {
    console.error('Contrôle français incomplet. ' + error.message)
    process.exitCode = 2
  }
}
