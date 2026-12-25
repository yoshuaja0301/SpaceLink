/**
 * SpaceLink — the last look at what a website says: whether the address of a
 * note that is not published stands anywhere in it.
 *
 * Links are taken care of where they are drawn, each in the ways it can be
 * typed. There is always one more way, so this knows none of them. It looks for
 * the notes themselves: for the path of each one that stays behind, in a text
 * that is finished, however the path is written there.
 *
 * A name alone is a word like others: a note called `Home` or `2024` says
 * nothing about a sentence with that word in it. It counts with `.md` behind it,
 * with its folder before it, and where a link says where it leads.
 */
import type { Note, NotePath } from '../../types'
import { comparePaths } from '../vault/paths'

/** An address that stands in a text from `start` to `end`. */
export interface Leak {
  start: number
  end: number
  /** The note it leads to; null for one that is not in the vault, or not this reader's to see. */
  note: NotePath | null
  /** The name of that note. */
  name: string
  /**
   * It cannot be anything else, so something can be put in its place. `Work/Life`
   * can be two words, and what an address of another website says is not ours.
   */
  isSure: boolean
  /** Whether it says more than the name: a folder, or a part of the note. */
  isPath: boolean
  /** The end of the address before it. */
  isMore?: true
}

export type LeakFinder = (text: string) => Leak[]

/** Between two parts of a page that no reader takes for one. */
export const APART = '\u0001'

/* ------------------------------------------------------------------ *
 * One way to write what can be written in many
 * ------------------------------------------------------------------ */

/** A text, and for each sign of it where it stood in the one it was made of. */
interface Traced {
  text: string
  at: number[]
}

/** Not to be seen: a soft hyphen, spaces without width, marks of direction. */
const UNSEEN = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufe00-\ufe0f\ufeff]/
/** A letter with the marks on it, and the parts of a Korean one. */
const LETTER = /[\u1100-\u11ff]+|[^\p{M}]?\p{M}*/uy

/**
 * Small letters, one kind of separator, and one blank for many. What this makes
 * of a path and of a text is compared, never shown.
 */
function folded(from: Traced): Traced {
  const { text } = from
  const at: number[] = []
  let made = ''
  let run = ''
  const add = (part: string, index: number): void => {
    run += part
    for (let left = part.length; left > 0; left -= 1) at.push(from.at[index]!)
    // Not one sign at a time to a text that is long already.
    if (run.length > 4096) [made, run] = [made + run, '']
  }
  for (let index = 0; index < text.length; ) {
    const code = text.charCodeAt(index)
    if (code === 47 || code === 92) {
      const start = index
      // `Work//Plan`, `Work\\Plan` and `Work/./Plan` are one path.
      for (;;) {
        if (text[index] === '/' || text[index] === '\\') index += 1
        else if (text[index] === '.' && (text[index + 1] === '/' || text[index + 1] === '\\')) index += 2
        else break
      }
      add('/', start)
    } else if (code === 32 || (code > 8 && code < 14) || (code > 127 && /[^\S\ufeff]/.test(text[index]!))) {
      const start = index
      while (index < text.length && /\s/.test(text[index]!)) index += 1
      add(text.slice(start, index).includes('\n') ? '\n' : ' ', start)
    } else if (code < 128 && !(text.charCodeAt(index + 1) >= 0x300)) {
      add(code > 64 && code < 91 ? String.fromCharCode(code + 32) : text[index]!, index)
      index += 1
    } else if (UNSEEN.test(text[index]!)) {
      index += 1
    } else {
      LETTER.lastIndex = index
      const letter = LETTER.exec(text)?.[0] || text[index]!
      // A Mac and a formula make `’` of the `'` that was typed.
      add(/[\u2018\u2019]/.test(letter) ? "'" : letter.normalize('NFC').toLowerCase().normalize('NFC'), index)
      index += letter.length
    }
  }
  return { text: made + run, at }
}

const CODED = /&(?:#\d{1,7};?|#x[\da-f]{1,6};?|[a-z][a-z\d]{1,31};)|(?:%[\da-f]{2})+|\\u[\da-f]{4}|\\x[\da-f]{2}|\\[ -.:-@[\]-`{-~]/gi

/** What the names of signs in HTML stand for: `&sol;` is a `/`. */
function namedSigns(text: string): Map<string, string> {
  const names = [...new Set(text.match(/&[a-z][a-z\d]{1,31};/gi))]
  if (names.length === 0) return new Map()
  const page = new DOMParser().parseFromString(`<p>${names.join(APART)}`, 'text/html')
  const signs = (page.body.textContent ?? '').split(APART)
  return new Map(names.map((name, index) => [name, signs[index] ?? name]))
}

/** Read once more, as whoever follows an address would: `%2F`, `&#47;`, `\u002f`, `\_`, and `\ ` in a shell. The same object when there is nothing to read. */
function decoded(from: Traced): Traced {
  const { text } = from
  const signs = namedSigns(text)
  const at: number[] = []
  const parts: string[] = []
  let last = 0
  const add = (part: string, index: number): void => {
    parts.push(part)
    for (let left = part.length; left > 0; left -= 1) at.push(from.at[index]!)
  }
  const keep = (upTo: number): void => {
    parts.push(text.slice(last, upTo))
    for (; last < upTo; last += 1) at.push(from.at[last]!)
  }
  for (const { 0: coded, index } of text.matchAll(CODED)) {
    keep(index)
    if (coded[0] === '%') {
      const bytes = Uint8Array.from(coded.slice(1).split('%'), (byte) => parseInt(byte, 16))
      for (let one = 0; one < bytes.length; ) {
        const first = bytes[one]!
        const length = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4
        // What is no letter stays a sign that is in no name.
        add(length === 1 ? String.fromCharCode(first) : new TextDecoder().decode(bytes.subarray(one, one + length)), index + 3 * one)
        one += length
      }
    } else if (coded.startsWith('&#')) {
      const code = /^&#x/i.test(coded) ? parseInt(coded.slice(3), 16) : parseInt(coded.slice(2), 10)
      add(code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ', index)
    } else if (coded[0] === '&') add(signs.get(coded) ?? coded, index)
    else if (coded.length > 2) add(String.fromCharCode(parseInt(coded.slice(2), 16)), index)
    else add(coded[1]!, index)
    last = index + coded.length
  }
  if (last === 0) return from
  keep(text.length)
  return { text: parts.join(''), at }
}

/** `from`, decoded, and decoded twice. */
function steps(from: Traced): Traced[] {
  const all = [from]
  for (let times = 0; times < 3; times += 1) {
    const next = decoded(all.at(-1)!)
    if (next === all.at(-1)) break
    all.push(next)
  }
  return all
}

/** The ways one may read `text`: as it stands, decoded, and with a `+` for a blank. */
function readings(text: string): Traced[] {
  const blank = (from: Traced): Traced => ({ text: from.text.replaceAll('+', ' '), at: from.at })
  const all = steps({ text, at: Array.from({ length: text.length }, (_, index) => index) })
  const [typed, last] = [all[0]!, all.at(-1)!]
  if (last.text.includes('+')) all.push(blank(last))
  // `C%2B%2B+tips`: only the last one is a blank.
  if (text.includes('+') && /%2b/i.test(text)) all.push(steps(blank(typed)).at(-1)!)
  return all.map(folded)
}

/* ------------------------------------------------------------------ *
 * The notes by their paths, read from the end
 * ------------------------------------------------------------------ */

interface Place {
  /** The folders this can lie in. */
  above: Map<string, Place>
  lengths: Set<number>
  /** A published note is called so too, so it says nothing that the website does not say. */
  isPublic: boolean
  /** That is the whole path of one. */
  isWhole: boolean
  /** The folder is in the name, as in `Work_Plan`: see `LOST`. */
  isJoined: boolean
  /** The first of the private ones. */
  note: NotePath | null
}

const newPlace = (): Place => ({ above: new Map(), lengths: new Set(), isPublic: false, isWhole: false, isJoined: false, note: null })

/** Names by their first signs, or their last: how long they are, the longest first. */
class Lengths {
  private readonly by = new Map<string, number[]>()
  constructor(private readonly atEnd: boolean) {}
  private key(text: string, at: number, size: number): string {
    return this.atEnd ? text.slice(at - size, at) : text.slice(at, at + size)
  }
  add(name: string): void {
    const key = this.key(name, this.atEnd ? name.length : 0, Math.min(2, name.length))
    const some = this.by.get(key) ?? []
    if (!some.includes(name.length)) this.by.set(key, [...some, name.length].sort((a, b) => b - a))
  }
  /** The names in `text` that begin at `at`, or end there. */
  *names(text: string, at: number, has: (name: string) => boolean): Generator<string> {
    for (const size of [2, 1]) {
      if (this.atEnd && at < size) continue
      // A line may break where a name has a blank.
      for (const length of this.by.get(this.key(text, at, size).replaceAll('\n', ' ')) ?? []) {
        if ((length === 1) !== (size === 1) || (this.atEnd && at < length)) continue
        const name = this.key(text, at, length).replaceAll('\n', ' ')
        if (name.length === length && has(name)) yield name
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * Where a name begins and ends
 * ------------------------------------------------------------------ */

const WORD = /[\p{L}\p{M}\p{N}]/u
/** Written without blanks between the words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** Whether the signs before and at `at` belong to one word. `isLoose`: not in a script that puts no blank between two. */
function isInside(text: string, at: number, isLoose: boolean): boolean {
  if (at <= 0 || at >= text.length) return false
  // The halves of a sign of two are read together.
  const before = /[\udc00-\udfff]/.test(text[at - 1]!) ? text.slice(at - 2, at) : text[at - 1]!
  const after = String.fromCodePoint(text.codePointAt(at)!)
  if (/[-_]/.test(before)) return WORD.test(text[at - 2] ?? '')
  if (/[-_]/.test(after)) return WORD.test(text[at + 1] ?? '')
  if (!WORD.test(before) || !WORD.test(after)) return false
  const [one, two] = [UNSPACED.test(before), UNSPACED.test(after)]
  return one === two && !(one && isLoose)
}

/** Where a link says where it leads. The labels of `[label]: address` are looked at one by one. */
const OPENS = /\[\[|\]\(\s?<?|\]:\s?<?|\b(?:href|src|srcset|cite|data-(?:href|path|src))\s?=\s?["']?/g
const OPENED = new RegExp(`(?:${OPENS.source})$`)
/** And what stands behind the name there. */
const CLOSES: Record<string, RegExp> = {
  '[[': /^\s?(?:[\]|#^\\]|$)/,
  '](': /^(?:[)>#?]|\s["'()])/,
  ']:': /^(?:[>#?\n\u0001]|$|\s["'(])/,
}
const CLOSES_VALUE = /^(?:["'>#?\s]|$)/
const UPWARD = /^(?:\.{0,2}\/)*/

/** Nothing to look for in most of the texts of a page. */
const MAY_HOLD = /[/\\%&]|\.\s?md|\[\[|\][(:]|(?:href|src|srcset|cite|path)\s*=|[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/i
/** Also without `https://`: `example.org/a`, `localhost:3000/a`, `git@example.org:a`. */
const ON_THE_WEB =
  /[a-z][a-z\d+.-]*:\/\/|mailto:|\bwww\.|(?<![\w.~/\\-])(?:(?:(?:[\w-]+\.)+[a-z]{2,}|localhost)(?::\d+)?\/|[\w.-]+@[\w.-]+[:/])/i
/** As far back as an address is looked for whose end is known. */
const FAR = 2048
/** What ends an address that has no blanks in it. */
const STOPS = /[\s<>"'`()[\]{}|=,\u0001]/

/** Markdown reads the `\` in `Work\_Plan.md` as its own, and the page says `Work_Plan.md`. */
const LOST = /\/(?=[!-/:-@[-`{-~])/g

interface Found {
  start: number
  end: number
  depth: number
  place: Place | null
  hasEnding: boolean
  /** In a link, with `../` before it, or in code of its own: no two words. */
  isAddress: boolean
  isLink: boolean
}

export function leakFinder(notes: ReadonlyMap<NotePath, Pick<Note, 'path' | 'parsed'>>, isPublished: (path: NotePath) => boolean): LeakFinder {
  const root = newPlace()
  const aliases = new Map<string, NotePath>()
  const [starts, ends, aliasStarts] = [new Lengths(false), new Lengths(true), new Lengths(false)]
  const plain = (text: string): string => folded({ text, at: [] }).text.trim()
  const names = [...notes.keys()].sort((a, b) => a.length - b.length || comparePaths(a, b))
  /** The folders at the top: `acme.org/` can be one. */
  const folders = new Set(names.map((path) => plain(path.slice(0, path.indexOf('/') + 1))))
  for (const path of names) {
    const isPublic = isPublished(path)
    const whole = path.replace(/\.md$/i, '')
    for (const way of new Set(isPublic ? [whole] : [whole, whole.replace(LOST, '')])) {
      let place = root
      for (const part of way.split('/').reverse()) {
        const name = plain(part)
        let above = place.above.get(name)
        if (!above) {
          place.above.set(name, (above = newPlace()))
          place.lengths.add(name.length)
          if (place === root && name !== '') for (const lengths of [starts, ends]) lengths.add(name)
        }
        place = above
        if (isPublic) place.isPublic = true
        else place.note ??= path
        if (way !== whole && place !== root.above.get(plain(nameIn(whole)))) place.isJoined = true
      }
      if (isPublic) place.isWhole = true
    }
  }
  for (const path of names) {
    const given = notes.get(path)!.parsed.frontmatter.aliases
    for (const alias of Array.isArray(given) ? given : []) {
      const name = typeof alias === 'string' ? plain(alias) : ''
      if (name === '' || root.above.has(name) || isPublished(path)) continue
      if (!aliases.has(name)) aliases.set(name, path)
      aliasStarts.add(name)
    }
  }
  const isName = (name: string): boolean => root.above.has(name)

  /** The path that `name` at `start` is the end of, as far as its folders are known. */
  const upFrom = (text: string, name: string, start: number): { place: Place; start: number; depth: number } => {
    let place = root.above.get(name)!
    let depth = 1
    while (text[start - 1] === '/') {
      let next: { place: Place; start: number } | null = null
      for (const length of place.lengths) {
        const from = start - 1 - length
        if (from < 0 || (next !== null && from >= next.start)) continue
        const above = place.above.get(text.slice(from, start - 1).replaceAll('\n', ' '))
        if (above && !isInside(text, from, true)) next = { place: above, start: from }
      }
      if (next === null) break
      ;({ place, start } = next)
      depth += 1
    }
    return { place, start, depth }
  }

  const look = ({ text, at }: Traced, typed: string, found: Found[]): void => {
    const push = (one: Omit<Found, 'isAddress' | 'isLink'>, isLink = false): void => {
      const [start, end] = [at[one.start]!, one.end < at.length ? at[one.end]! : typed.length]
      const before = text.slice(Math.max(0, one.start - 60), one.start).replace(/(?:\.{0,2}\/)+$/, '')
      const inLink = isLink || OPENED.test(before)
      const isAddress =
        inLink ||
        one.hasEnding ||
        /(?:^|[^\w.])\.\.?\/$/.test(text.slice(Math.max(0, one.start - 4), one.start)) ||
        /%[\da-f]{2}|&#?\w+;|\\/i.test(typed.slice(start, end))
      found.push({ ...one, start, end, isAddress, isLink: inLink })
    }

    // With `.md` behind it.
    let [read, word, folder, before] = [0, 0, -1, 0]
    for (let dot = text.indexOf('.md'); dot !== -1; dot = text.indexOf('.md', dot + 3)) {
      const end = dot + 3
      if (WORD.test(text[end] ?? '') && !UNSPACED.test(text[end]!)) continue
      let isKnown = false
      for (const name of ends.names(text, dot, isName)) {
        const from = upFrom(text, name, dot - name.length)
        if (isInside(text, from.start, true)) continue
        // `Closed/Plan.md` is not the `Garden/Plan.md` that is published.
        if (from.place.isPublic && !from.place.isWhole && /[^\s.~([{<>"'`|=,\u0001]\/$/.test(text.slice(Math.max(0, from.start - 2), from.start))) break
        push({ ...from, end, hasEnding: true })
        isKnown = true
        break
      }
      if (isKnown) continue
      // One that is not in the vault, or closed to who makes the website: only a path is one for certain.
      for (; read < dot; read += 1) {
        if (text[read] === '/') folder = read
        else if (STOPS.test(text[read]!)) word = read + 1
      }
      const start = Math.max(word, before, dot - FAR)
      if (folder < start || !WORD.test(text.slice(folder + 1, dot))) continue
      push({ start, end, depth: 0, place: null, hasEnding: true })
      before = end
    }

    // Behind its folder.
    for (let cut = text.indexOf('/'); cut !== -1; cut = text.indexOf('/', cut + 1)) {
      for (const name of starts.names(text, cut + 1, isName)) {
        const end = cut + 1 + name.length
        if (isInside(text, end, false)) continue
        const from = upFrom(text, name, cut + 1)
        // `2024/05` is a month more often than a note.
        if (from.depth === 1 || /^[\d/.\- ]*$/.test(text.slice(from.start, end)) || isInside(text, from.start, false)) continue
        // `#Work/Plan` is a tag.
        if (/(?:^|[^\w)\]])#$/.test(text.slice(Math.max(0, from.start - 2), from.start))) continue
        push({ ...from, end, hasEnding: false })
        break
      }
    }

    // Alone, where a link leads.
    const used = new Set(Array.from(text.matchAll(/\]\[([^[\]]*)\]/g), ([, label]) => label))
    for (const { 0: opens, index } of text.matchAll(OPENS)) {
      const kind = opens.slice(0, 2)
      if (kind[0] === ']') {
        const line = text.slice(Math.max(0, index - 200), index)
        const label = line.lastIndexOf('[')
        // `types["byte"](x)` is code.
        if (kind === ']:' ? !used.has(line.slice(label + 1)) : label > 0 && /[\w)\]]/.test(line[label - 1]!)) continue
      }
      const open = index + opens.length
      const start = open + UPWARD.exec(text.slice(open, open + FAR))![0].length
      const closes = CLOSES[kind] ?? CLOSES_VALUE
      const isThere = (name: string): boolean => closes.test(text.slice(start + name.length, start + name.length + 3))
      const name = first(starts.names(text, start, (one) => isName(one) && isThere(one)))
      if (name !== undefined) push({ start, end: start + name.length, depth: 1, place: root.above.get(name)!, hasEnding: false }, true)
      else if (kind === '[[') {
        const alias = first(aliasStarts.names(text, start, (one) => aliases.has(one) && isThere(one)))
        if (alias === undefined) continue
        push({ start, end: start + alias.length, depth: 1, place: { ...newPlace(), note: aliases.get(alias)! }, hasEnding: false }, true)
      }
    }
  }

  return (typed) => {
    if (!MAY_HOLD.test(typed)) return []
    const found: Found[] = []
    for (const reading of readings(typed)) look(reading, typed, found)
    if (found.length === 0) return []

    // Read in two ways, the one that knows more of the path is right.
    const taken = new Uint8Array(typed.length)
    const kept = found
      .sort((a, b) => b.depth - a.depth || b.end - b.start - (a.end - a.start) || Number(b.isLink) - Number(a.isLink))
      .filter(({ start, end }) => {
        for (let one = start; one < end; one += 1) if (taken[one] === 1) return false
        taken.fill(1, start, end)
        return true
      })
      .filter(({ place }) => !place?.isPublic)
      .sort((a, b) => a.start - b.start)

    const leaks: Leak[] = []
    let last: Leak | null = null
    for (const { start, end, place, hasEnding, isAddress, isLink } of kept) {
      const least: number = last?.end ?? 0
      let from = start
      while (from > least && start - from < FAR && !/[\s<>"'`()[\]{}|\u0001]/.test(typed[from - 1]!)) from -= 1
      const way = typed.slice(from, start)
      const note = place?.note ?? null
      const isInFolder = note === null && folders.has(plain(/^[^/\\]*[/\\]?/.exec(typed.slice(start, end))![0]))
      const web = isInFolder ? null : ON_THE_WEB.exec(note === null ? typed.slice(from, end) : way)
      // A page that others wrote. A path of this computer is told of.
      if (note === null && web && web[0] !== 'file://') continue
      const leak: Leak = { start, end, note, name: nameIn(note ?? readable(typed.slice(start, end))), isSure: isAddress && note !== null && !web, isPath: false }
      if (web) {
        leak.start = from + web.index
        leak.end += /^[^\s<>"'`[\]|\u0001]*/.exec(typed.slice(end, end + FAR))![0].length
      } else {
        // The way there: `../`, a folder that nobody knows, the name of a disk. A `/` right behind a link is none.
        if (!(way === '/' && typed[from - 1] === APART) && /(?:[/\\]|%(?:2f|5c)|&#?\w+;)$/i.test(way)) leak.start = from + (/^.*(?:[,=]|:(?![/\\]))/s.exec(way)?.[0].length ?? 0)
        // The part of the note.
        const part = isLink ? /^#[^\]|)\n\u0001"<>]*/ : hasEnding ? /^#[^\s<>"'`()[\]|,\u0001]*(?<![.;:!?…])/ : null
        leak.end += part?.exec(typed.slice(end, end + FAR))?.[0].length ?? 0
      }
      leak.isPath = place?.isJoined === true || /[/\\#%]|&#?\w+;/i.test(typed.slice(leak.start, leak.end))
      // Two in one address are both named, and what is done with the first of them is done with both.
      if (last !== null && leak.start < last.end) {
        const { isSure, isPath } = last
        Object.assign(leak, { start: last.end, end: Math.max(leak.end, last.end), isSure, isPath, isMore: true })
      }
      last = leak
      leaks.push(leak)
    }
    return leaks
  }
}

/** `Work/Plan.md`, as it is called. */
const nameIn = (path: string): string => path.replace(/^.*[/\\]/s, '').replace(/\.md$/i, '')

const readable = (address: string): string => decoded(decoded({ text: address, at: [] })).text

const first = (names: Generator<string>): string | undefined => names.next().value as string | undefined

/* ------------------------------------------------------------------ *
 * What is done about them
 * ------------------------------------------------------------------ */

export interface Sweep {
  find: LeakFinder
  /** What stands for a note that is not named; null keeps its name. */
  instead: string | null
  /** Told of each one, and with the words that stay, where they say more than was agreed to. */
  found(note: NotePath | null, name: string, stays: string | null): void
}

/** What is put in the place of an address, or null when it stays. `isExact`: code and formulas, where a word less is a mistake. */
function replaced({ isSure, isPath, isMore, name }: Leak, { instead }: Sweep, isExact: boolean): string | null {
  if (!isSure) return null
  if (instead === null && (isExact || !isPath)) return null
  return isMore ? '' : (instead ?? name)
}

function tell(leak: Leak, text: string, put: string | null, { instead, found }: Sweep): void {
  const isAgreed = put !== null || (instead === null && !leak.isPath)
  found(leak.note, leak.name, isAgreed ? null : text.slice(leak.start, leak.end).replace(/\s+/g, ' ').trim() || leak.name)
}

/** A text for all to read, without the addresses that can be taken out. */
export function sweptText(text: string, sweep: Sweep, isExact = false): string {
  let made = ''
  let last = 0
  for (const leak of sweep.find(text)) {
    const put = replaced(leak, sweep, isExact)
    tell(leak, text, put, sweep)
    if (put === null) continue
    made += text.slice(last, leak.start) + put
    last = leak.end
  }
  return last === 0 ? text : made + text.slice(last)
}

/** Only told of, as in the address of another website or in a picture. True when one of them is certain. */
export function lookedAt(text: string, sweep: Sweep): boolean {
  let isCertain = false
  for (const leak of sweep.find(text)) {
    tell(leak, text, null, sweep)
    isCertain ||= leak.isSure
  }
  return isCertain
}

/**
 * Elements that stand in a line with the words around them. All others end what
 * is before them, also a link, which says where it leads by itself, and the
 * number of a footnote.
 */
const IN_LINE = /^(?:em|strong|del|mark|sub|code|span)$/
/** Markdown makes a link of the first half of `ada@acme.org/Plan` by itself. Nobody ended a path there. */
const isMadeOfAddress = (element: Element): boolean =>
  element.localName === 'a' && /^\s*[a-z]+:/i.test(element.getAttribute('href') ?? '') && /^(?:[a-z]+:\/\/\S*|[^\s@]+@\S+)$/i.test(element.textContent ?? '')

/**
 * All that a page says and all of its attributes, before the ids are made. A
 * path may go through many elements: code has one for each colour, and a
 * formula one for each letter.
 */
export function sweepPage(content: DocumentFragment, sweep: Sweep): void {
  const nodes: { node: Text; start: number; isExact: boolean }[] = []
  const parts: string[] = []
  let length = 0
  const add = (text: string): void => {
    parts.push(text)
    length += text.length
  }
  const steps: { node: Node | null; isExact: boolean }[] = [{ node: content, isExact: false }]
  while (steps.length > 0) {
    let { node, isExact } = steps.pop()!
    if (node === null) add(APART)
    else if (node.nodeType === 3) {
      nodes.push({ node: node as Text, start: length, isExact })
      add(node.nodeValue ?? '')
    } else {
      if (node.nodeType === 1) {
        const element = node as Element
        for (const { name, value } of [...element.attributes]) {
          if (!/^(?:href|src|srcset)$/.test(name)) {
            const swept = sweptText(value, sweep)
            if (swept !== value) element.setAttribute(name, swept)
            // The others were made of the names of this website.
          } else if (/^\s*[a-z][a-z\d+.-]*:/i.test(value)) lookedAt(value, sweep)
        }
        const isFormula = /math/i.test(element.namespaceURI ?? '')
        isExact ||= isFormula || /^(?:code|pre)$/.test(element.localName)
        if (element.localName === 'br') add('\n')
        else if (!isFormula && !IN_LINE.test(element.localName) && !isMadeOfAddress(element)) {
          add(APART)
          steps.push({ node: null, isExact })
        }
      }
      for (const child of [...node.childNodes].reverse()) steps.push({ node: child, isExact })
    }
  }

  const text = parts.join('')
  const edits: { start: number; end: number; put: string }[] = []
  let at = 0
  for (const leak of sweep.find(text)) {
    while (at + 1 < nodes.length && nodes[at + 1]!.start <= leak.start) at += 1
    const put = replaced(leak, sweep, nodes[at]?.isExact ?? false)
    tell(leak, text, put, sweep)
    if (put !== null) edits.push({ start: leak.start, end: leak.end, put })
  }
  if (edits.length === 0) return
  let one = 0
  for (const { node, start } of nodes) {
    const value = node.nodeValue ?? ''
    const end = start + value.length
    while (one < edits.length && edits[one]!.end <= start) one += 1
    let made = ''
    let last = 0
    for (let next = one; next < edits.length && edits[next]!.start < end; next += 1) {
      const edit = edits[next]!
      made += value.slice(last, Math.max(0, edit.start - start))
      // One that goes over many nodes is said in the first of them.
      if (edit.start >= start) made += edit.put
      last = Math.min(value.length, edit.end - start)
    }
    if (last === 0) continue
    const around = node.parentElement?.closest('a')
    // It would still lead to the half of the path.
    if (around && isMadeOfAddress(around)) for (const name of ['href', 'rel']) around.removeAttribute(name)
    node.nodeValue = made + value.slice(last)
  }
}

/** The texts of a drawing. A word may be cut into pieces there, and each line of a label is one. */
export function lookedAtDrawing(svg: string, sweep: Sweep): boolean {
  const page = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const words: string[] = []
  const walk = page.createTreeWalker(page, 4)
  while (walk.nextNode()) words.push(walk.currentNode.nodeValue ?? '')
  return [svg, words.join(''), words.join(' ')].map((text) => lookedAt(text, sweep)).includes(true)
}
