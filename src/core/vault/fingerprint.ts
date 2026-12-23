/**
 * A short stand-in for a text, the same however its lines end.
 *
 * It names a version of a note by what it says, so 64 bits and a length are
 * plenty: the texts compared are one vault's own, and nobody is trying to make
 * two alike. It also names a session without giving it away: 64 bits say far
 * too little about a token of 256.
 */
export function fingerprint(text: string): string {
  const plain = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let a = 0x9e3779b9
  let b = 0x41c6ce57
  for (let at = 0; at < plain.length; at += 1) {
    const code = plain.charCodeAt(at)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
    a ^= b >>> 15
    b ^= a >>> 13
  }
  return `${plain.length} ${a >>> 0} ${b >>> 0}`
}
