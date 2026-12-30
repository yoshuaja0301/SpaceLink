/**
 * The words of a question and of a note: which of them are looked for, and how
 * well one answers another. The same rules as in `crates/spacelink-memory`, so
 * that a question finds here what it finds there.
 */

/** Most texts: nothing in them has an accent. */
const PLAIN = /^[\0-\x7f]*$/

/** Lower case and without accents; a mark that makes another letter stays. */
export function fold(text: string): string {
  if (PLAIN.test(text)) return text.toLowerCase()
  return text.normalize('NFD').toLowerCase().replace(/[\u0300-\u036f]/g, '').normalize('NFC')
}

/* What a character is to a word. Asked of every one in every note, so what was found out is kept. */
const LETTER = 1
/** Of a script that puts no spaces between words: Han, kana, Thai and its neighbours. */
const UNSPACED = 2
const HYPHEN = 3
const OTHER = 4
const kinds = new Uint8Array(0x10000)

const isUnspaced = (code: number): boolean =>
  (code >= 0x0e00 && code <= 0x0eff) ||
  (code >= 0x1000 && code <= 0x109f) ||
  (code >= 0x1780 && code <= 0x17ff) ||
  (code >= 0x3040 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0x20000 && code <= 0x3ffff)

function kindOf(code: number): number {
  const known = code < 0x10000 ? kinds[code]! : 0
  if (known !== 0) return known
  const kind = isUnspaced(code)
    ? UNSPACED
    : code === 0x2d || code === 0x2010 || code === 0x2011
      ? HYPHEN
      : /[\p{Alphabetic}\p{N}]/u.test(String.fromCodePoint(code))
        ? LETTER
        : OTHER
  if (code < 0x10000) kinds[code] = kind
  return kind
}

/**
 * The words of a text, folded. Scripts without spaces give each pair of
 * neighbouring characters, and a word with a hyphen is there in its parts and
 * as one: `wi-fi` is also `wifi`.
 */
export function wordsOf(text: string): string[] {
  const folded = fold(text)
  const found: string[] = []
  /** Where the word begins that is being read, or -1. */
  let start = -1
  /** The parts before it that a hyphen ties to it. */
  let joined = ''
  /** The last character of a run without spaces, and how long that run is. */
  let last = ''
  let run = 0

  const endWord = (end: number, isTied: boolean): void => {
    if (start !== -1) {
      const word = folded.slice(start, end)
      start = -1
      found.push(word)
      if (isTied) {
        joined += word
        return
      }
      if (joined !== '' && /\p{Alphabetic}/u.test(joined + word)) found.push(joined + word)
    }
    joined = ''
  }
  const endRun = (): void => {
    if (run === 1) found.push(last)
    run = 0
  }

  for (let at = 0; at < folded.length; at += 1) {
    const code = folded.codePointAt(at)!
    const kind = kindOf(code)
    if (kind === LETTER) {
      if (run > 0) endRun()
      if (start === -1) start = at
    } else if (kind === UNSPACED) {
      endWord(at, false)
      const sign = String.fromCodePoint(code)
      if (run > 0) found.push(last + sign)
      last = sign
      run += 1
    } else {
      if (run > 0) endRun()
      endWord(at, kind === HYPHEN)
    }
    if (code > 0xffff) at += 1
  }
  endRun()
  endWord(folded.length, false)
  return found
}

/** Words every sentence has, folded. They are looked for only when there are no others. */
export const COMMON: ReadonlySet<string> = new Set(
  (
    'a about am an and any are as at be been being but by can could did do does for from had has have he her here him his how i if ' +
    'in into is it its ll many me much my of on or our please re s she should so some t than that the their them then there these ' +
    'they this those to ve was we were what when where which who whom whose why with would you your ' +
    'ada adalah agar aku anda apa apakah atau bagaimana bahwa berapa bisa dalam dan dari dengan di dia gimana gue ialah ini itu ' +
    'jika juga kalau kami kamu kapan karena ke kenapa kita mana mengapa mereka nya oleh pada para saja saya seperti siapa sudah ' +
    'supaya tapi telah tentang tetapi tolong untuk yang'
  ).split(' '),
)

/** The most words of a question that are looked for. */
const MOST = 32

/** The words of a question to look for, each once and in its order, at most 32. */
export function asked(question: string): string[] {
  const all = [...new Set(wordsOf(question))]
  // With a capital they are people.
  const names = new Set((question.match(/[\p{Alphabetic}\p{N}]+/gu) ?? []).filter((word) => word === 'Dan' || word === 'Ada').map(fold))
  const own = all.filter((word) => !COMMON.has(word) || names.has(word))
  return (own.length > 0 ? own : all).slice(0, MOST)
}

const lengthOf = (word: string): number => {
  let length = 0
  for (let at = 0; at < word.length; at += word.codePointAt(at)! > 0xffff ? 2 : 1) length += 1
  return length
}

/** How well a word of a note answers a word that is asked: 1 for the same word, 0 for another one. Both folded. */
export function alike(want: string, word: string): number {
  if (want === word) return 1
  if ((want === 'gpt' && word === 'chatgpt') || (want === 'chatgpt' && word === 'gpt')) return 0.8
  // 2026 is not 20261, and 12 is not 2.
  if (/^\p{N}*$/u.test(want)) return 0
  const asks = lengthOf(want)
  const has = lengthOf(word)
  if (asks >= 3 && word.startsWith(want)) return has - asks <= 4 ? 0.7 : 0.5
  // Indonesian puts endings and beginnings on: `kopinya`, `disimpan`.
  if (has >= 4 && asks - has <= 4 && want.startsWith(word)) return 0.6
  if (asks >= 5 && word.includes(want)) return 0.4
  if (has >= 5 && asks - has <= 5 && want.includes(word)) return 0.3
  let same = 0
  for (let at = 0; at < want.length && at < word.length; same += 1) {
    const code = want.codePointAt(at)!
    if (code !== word.codePointAt(at)) break
    at += code > 0xffff ? 2 : 1
  }
  return same >= 5 && same * 5 >= Math.min(asks, has) * 4 ? 0.3 : 0
}

/** Roughly how many tokens a model reads a text as, rather too many than too few. The servers count the same way. */
export function tokens(text: string): number {
  let plain = 0
  let other = 0
  for (let at = 0; at < text.length; at += 1) {
    const code = text.codePointAt(at)!
    if (code < 0x80) plain += 1
    else other += 1
    if (code > 0xffff) at += 1
  }
  return Math.ceil((plain * 2) / 7) + other
}
