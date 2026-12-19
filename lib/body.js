// Certains appels Windows transmettent des chemins en GBK via la page de codes ANSI.
// Essayer d’abord UTF-8, puis GBK en présence d’un caractère de remplacement.
// Un chemin mal décodé peut empêcher la création du répertoire de travail Git.
export function decodeBody(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ''), 'utf8')
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\ufffd')) return utf8
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return utf8
  }
}

// Couper à la frontière d’un caractère UTF-8. Un caractère coupé lors de la limitation à 64 Kio
// produirait U+FFFD et déclencherait le décodage GBK de tout le corps de la requête.
export function truncateUtf8(buffer, maxBytes) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ''), 'utf8')
  const limit = Number(maxBytes)
  if (!Number.isFinite(limit) || limit <= 0 || buf.length <= limit) return buf
  let end = Math.floor(limit)
  // Un octet de continuation commence par 10. Remonter jusqu’au début du caractère.
  let back = 0
  while (end > 0 && back < 4 && (buf[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1
    back += 1
  }
  return buf.subarray(0, end)
}
