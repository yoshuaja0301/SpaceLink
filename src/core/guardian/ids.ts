/**
 * The ids findings go by in `Review.md`.
 *
 * The memory the AI apps use gives the pairs it hands out the same ids, in Rust.
 * `pair-ids.json` beside this file holds the two together: change nothing here
 * without it, or whatever was dismissed comes back.
 */
import type { NotePath } from '../../types'

/**
 * A run of space, tab, CR, LF and no-break space. Not `\s`, which JavaScript and
 * Rust do not mean the same characters by.
 */
const GAPS = /[ \t\r\n\u00A0]+/g
const LIST_MARK = /^(?:[-*+]|[0-9]{1,9}[.)]) /
const CHECKBOX = /^\[[ xX]\] /
const DATED = /^[0-9]{4}-[0-9]{2}-[0-9]{2} \(/

/** `text` with every gap one space, and none at its ends. */
const closeUp = (text: string): string => text.replace(GAPS, ' ').replace(/^ | $/g, '')

/**
 * What a line says, for comparing: without its list mark, its checkbox and the
 * `YYYY-MM-DD (Name): ` of a memory, each once and in this order. Only A to Z are
 * lowered: for other letters the two languages have tables of different age.
 */
export function normal(text: string): string {
  let said = closeUp(text).replace(LIST_MARK, '').replace(CHECKBOX, '')
  const head = DATED.exec(said)
  if (head) {
    // The name goes up to the first `): `, whatever is in it; an empty one is none.
    const end = said.indexOf('): ', head[0].length)
    if (end > head[0].length) said = said.slice(end + 3)
  }
  return said.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
}

const encoder = new TextEncoder()

/**
 * 64-bit FNV-1a over UTF-8, as 16 hex digits. For telling texts apart, not for
 * safety: `crypto.subtle` is missing on plain `http://` in a home network.
 */
export function fnv(text: string): string {
  // In two halves of 32 bits: the prime is 2^40 + 0x1b3, so no step passes 2^53.
  let high = 0xcbf29ce4
  let low = 0x84222325
  for (const byte of encoder.encode(text)) {
    low = (low ^ byte) >>> 0
    const product = low * 0x1b3
    high = (high * 0x1b3 + Math.floor(product / 0x1_0000_0000) + low * 0x100) % 0x1_0000_0000
    low = product % 0x1_0000_0000
  }
  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0')
}

/** Sorts by UTF-8 bytes, as Rust does. `<` goes by UTF-16, where an emoji comes before U+FFxx. */
function byBytes(a: string, b: string): number {
  const [x, y] = [encoder.encode(a), encoder.encode(b)]
  const length = Math.min(x.length, y.length)
  for (let at = 0; at < length; at += 1) if (x[at] !== y[at]) return x[at]! - y[at]!
  return x.length - y.length
}

/** The id of two statements, whichever comes first. No path is part of it: a note may move. */
export function pairId(a: string, b: string): string {
  return `p-${fnv([normal(a), normal(b)].sort(byBytes).join('\n'))}`
}

/** The id of what a rule found: `said` is the line, or whatever it is about. */
export const ruleId = (rule: string, said: string, path: NotePath): string => `r-${fnv(`${rule}\n${normal(said)}\n${path}`)}`

/** An id as it ends a line of `Review.md`. */
export const ID = /^[rp]-[0-9a-f]{16}$/
