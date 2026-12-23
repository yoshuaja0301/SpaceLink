/** Help for the tests of this folder: the same "random" texts on every run. */

/** Numbers from 0 to below 1 (mulberry32). */
export function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

export const below = (random: () => number, most: number): number => Math.floor(random() * most)

export const pick = <T>(random: () => number, from: readonly T[]): T => from[below(random, from.length)]!

const LINES = ['', 'a', 'b', 'c', '# Title', '- [ ] task', 'ä𝄞']
const ENDINGS = ['\n', '\n', '\n', '\r\n', '\r']

/** Few different lines, so that they repeat; some CRLF; often no last ending; sometimes nothing. */
export function randomText(random: () => number, most = 12): string {
  let text = ''
  for (let left = below(random, most + 1); left > 0; left -= 1) text += pick(random, LINES) + pick(random, ENDINGS)
  return random() < 0.4 ? text.replace(/[\r\n]+$/, '') : text
}

/** `text` with a few lines changed, added or taken out. */
export function edited(random: () => number, text: string, line: () => string): string {
  const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
  for (let left = 1 + below(random, 3); left > 0; left -= 1) {
    const at = below(random, lines.length + 1)
    const out = below(random, 2)
    lines.splice(at, out, ...(random() < 0.8 ? [line()] : []))
  }
  return lines.join('')
}
