// Reconnaissance de formulations historiques dans les textes importés.
// Une empreinte SHA-256 par expression. Les messages, les exemples et les
// expressions éditables du paquet restent en français. Aucune conversion
// des entrées utilisateur ni aucune correspondance fondée sur la seule langue.
import { hash } from 'node:crypto'

const signatures = new Map([
  ['8a94c4a1cdbd821ebbd32eff1549e6ae9ebcbc540dcd39c933d1ea2177d1ce5f', 'local-machine'],
  ['0929964208a1931faf72950bc362abfbb34ff08f6b938b0f030af1173b489c31', 'local-machine'],
  ['3899ca7a4ceaa5bf8db7dba12780548a6aca5c33e671595513f9edfc3ae7601d', 'local-machine'],
  ['6439bea9d67fbfc1c9002c5b1fdab71ce9bd93301c59ba103c03d366eb52d651', 'local-machine'],
  ['f41a01c810112da9fb2ca95ff38c3f4a5915df27fa61361f030bba60e5dcba2e', 'local-machine'],
  ['4c46c904395c29350de8f3a479d818af1391d7e760748d445cfedc6dbcda5b44', 'background-job'],
  ['0f6b1949b093e35266991fbea7a832212d428e874cc0666634faf37f51d4c63b', 'unpublished-promise'],
  ['c9070f4cb124a51db7f0eddf41f7fa17f2d287453a246aa1d6767c98274262cf', 'unpublished-promise'],
  ['e6ad7a1dbc1ede22e4c1ec6f04f088e538a3767ea87409ee5b4f40db4da3b528', 'unpublished-promise'],
  ['9d2ca261281a158abb6a8ed6cccc222d56eefb8fe9606f21920f2a45714057a8', 'unpublished-promise'],
  ['75fabd08e130c784e3f5e73da3cb5d04b3fa4d58de9be046fbce2190b5567077', 'destructive'],
  ['7f75956d758867878687e68f92439cbda106a4cdbbb5c1f8795c4f03b699d2e1', 'close-pr'],
  ['4507131b144e6c3f928129f8d5a1b05906b78c3a6e3496e576f0e95ede8d6391', 'token'],
])

export function importedChecks(text) {
  const hits = new Set()
  // Les expressions historiques ont de deux à quatre caractères. Le regard
  // en avant conserve les correspondances qui se chevauchent.
  for (const match of text.matchAll(/(?=(\p{Script=Han}{2,4}))/gu)) {
    for (let size = 2; size <= match[1].length; size++) {
      const phrase = match[1].slice(0, size)
      const id = signatures.get(hash('sha256', phrase))
      if (!id || id === 'token') continue
      const end = match.index + size
      if (id === 'unpublished-promise' && !/^.{0,20}\d+\.\d+\.\d+/.test(text.slice(end))) continue
      if (id === 'close-pr') {
        if (/^\s*PR/.test(text.slice(end))) hits.add('destructive')
      } else hits.add(id)
    }
  }
  return hits
}

// Ne masquer une empreinte hexadécimale de 32 caractères que si un indice
// de jeton privé la précède. Un identifiant de commit seul reste intact.
export function maskImportedTokens(text) {
  if (!/\p{Script=Han}{4}/u.test(text)) return text
  return text.replace(/\b[0-9a-f]{32}\b/gi, (candidate, at) => {
    const prefix = text.slice(Math.max(0, at - 24), at).split('\n').pop()
    for (const match of prefix.matchAll(/(?=(\p{Script=Han}{4}))/gu)) {
      if (signatures.get(hash('sha256', match[1])) === 'token') return '***'
    }
    return candidate
  })
}
