/**
 * Regular expressions that cannot hang.
 *
 * A base can come from an AI or from another person, and the browser's own
 * patterns cannot be stopped once they run: `/a*a*a*a*b/` on a long text takes
 * hours. So they are run here. No place of the pattern is tried twice at the
 * same place of the text, which bounds the work by the one times the other, and
 * every bit of it is counted by the caller.
 *
 * Written as in JavaScript. The browser only says whether a pattern is a
 * pattern, and which single characters `[a-z]` or `\w` stand for. References
 * back (`\1`) are refused: they need all places tried again. And a repeated
 * group that can match nothing, as in `(b??)?`, may stop earlier than there.
 */

const MAX_PATTERN = 200
const MAX_PROGRAM = 2_000

const TOO_SLOW = 'This pattern could run for a very long time.'

export interface Match {
  start: number
  end: number
  /** The groups, from the first on. */
  groups: (string | undefined)[]
}

export interface Pattern {
  global: boolean
  /** The numbers of the named groups, from 0. */
  names: ReadonlyMap<string, number>
  /**
   * A search through one text. It gives the first match at `from` or later.
   * `spend` is told of the work, 1 for about a hundred steps, and may throw.
   */
  on(text: string, spend: (work: number) => void): (from: number) => Match | null
}

/** A sentence instead of a pattern: why it is refused. */
export class PatternError {
  constructor(readonly message: string) {}
}

/* ---- the pattern as a tree ------------------------------------------- */

type Tree =
  | { k: 'char'; test: (char: string) => boolean }
  | { k: 'all'; items: Tree[] }
  | { k: 'any'; items: Tree[] }
  | { k: 'group'; of: Tree; number: number }
  | { k: 'repeat'; of: Tree; min: number; max: number; greedy: boolean; groups: [number, number] }
  | { k: 'place'; test: (text: string, at: number) => boolean }
  | { k: 'look'; of: Tree; behind: boolean; not: boolean }

const isWord = (char: string | undefined): boolean => char !== undefined && /^\w$/.test(char)
const isLineEnd = (char: string | undefined): boolean => char !== undefined && /^[\n\r\u2028\u2029]$/.test(char)

/** Whether one character is what `source` says; asked of the browser, once for each. */
function charTest(source: string, flags: string): (char: string) => boolean {
  const pattern = new RegExp(`^(?:${source})$`, flags)
  const known = new Map<string, boolean>()
  return (char) => {
    let is = known.get(char)
    if (is === undefined) {
      is = pattern.test(char)
      if (known.size < 1_000) known.set(char, is)
    }
    return is
  }
}

class Reader {
  private at = 0
  groups = 0
  readonly names = new Map<string, number>()
  private readonly unicode: boolean
  private readonly charFlags: string

  constructor(
    private readonly source: string,
    private readonly flags: string,
  ) {
    this.unicode = flags.includes('u')
    this.charFlags = flags.replace(/[gm]/g, '')
  }

  read(): Tree {
    const tree = this.either()
    if (this.at < this.source.length) throw new PatternError('This pattern cannot be read.')
    return tree
  }

  private either(): Tree {
    const items = [this.sequence()]
    while (this.source[this.at] === '|') {
      this.at += 1
      items.push(this.sequence())
    }
    return items.length === 1 ? items[0]! : { k: 'any', items }
  }

  private sequence(): Tree {
    const items: Tree[] = []
    while (this.at < this.source.length && this.source[this.at] !== '|' && this.source[this.at] !== ')') {
      const before = this.groups
      const item = this.one()
      items.push(this.repeated(item, before))
    }
    return { k: 'all', items }
  }

  private repeated(of: Tree, before: number): Tree {
    const found = /^(?:[*+?]|\{(\d+)(,(\d*))?\})/.exec(this.source.slice(this.at))
    if (!found) return of
    this.at += found[0].length
    const greedy = this.source[this.at] !== '?'
    if (!greedy) this.at += 1
    let [min, max] = [0, Infinity]
    if (found[1] !== undefined) {
      min = Number(found[1])
      max = found[2] === undefined ? min : found[3] === '' ? Infinity : Number(found[3])
    } else if (found[0] === '+') min = 1
    else if (found[0] === '?') max = 1
    const tree: Tree = { k: 'repeat', of, min, max, greedy, groups: [before, this.groups] }
    // Not needed for our own way of running it, but such a pattern would hang other programs that open the file.
    if (varies(tree) && holdsRepeat(of)) throw new PatternError(TOO_SLOW)
    return tree
  }

  private one(): Tree {
    const char = this.source[this.at]!
    if (char === '(') return this.group()
    if (char === '^' || char === '$') {
      this.at += 1
      const lines = this.flags.includes('m')
      if (char === '^') return { k: 'place', test: (text, at) => at === 0 || (lines && isLineEnd(text[at - 1])) }
      return { k: 'place', test: (text, at) => at === text.length || (lines && isLineEnd(text[at])) }
    }
    if (char === '[') return this.char(/^\[(?:\\[\s\S]|[^\]\\])*\]/)
    if (char === '\\') return this.escape()
    if (char === '.') return this.char(/^\./)
    if (this.unicode) return this.literal(String.fromCodePoint(this.source.codePointAt(this.at)!))
    return this.literal(char)
  }

  private literal(char: string): Tree {
    this.at += char.length
    // Only a letter has another case; the rest might mean something in a pattern.
    const letter = char.toLowerCase() !== char.toUpperCase()
    if (!letter || !this.flags.includes('i')) return { k: 'char', test: (other) => other === char }
    return { k: 'char', test: charTest(char, this.charFlags) }
  }

  private char(shape: RegExp): Tree {
    const found = shape.exec(this.source.slice(this.at))
    if (!found) throw new PatternError('This pattern cannot be read.')
    this.at += found[0].length
    return { k: 'char', test: charTest(found[0], this.charFlags) }
  }

  private escape(): Tree {
    const next = this.source[this.at + 1]!
    if (next === 'b' || next === 'B') {
      this.at += 2
      return { k: 'place', test: (text, at) => (isWord(text[at - 1]) !== isWord(text[at])) === (next === 'b') }
    }
    if (/[1-9k]/.test(next)) throw new PatternError(`This pattern uses "\\${next}", which SpaceLink cannot run.`)
    return this.char(
      this.unicode
        ? /^\\(?:u\{[^}]*\}|u[dD][89abAB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|c[a-zA-Z]|[pP]\{[^}]*\}|[\s\S])/
        : /^\\(?:u[\da-fA-F]{4}|x[\da-fA-F]{2}|c[a-zA-Z]|0[0-7]{0,2}|[\s\S])/,
    )
  }

  private group(): Tree {
    const opening = /^\((?:\?(?:(<?[=!])|:|<([^>=!][^>]*)>))?/.exec(this.source.slice(this.at))!
    // Such as `(?i:…)`, which not every browser knows.
    if (this.source[this.at + opening[0].length] === '?' && opening[0] === '(') {
      throw new PatternError('This pattern uses "(?", which SpaceLink cannot run.')
    }
    this.at += opening[0].length
    const look = opening[1]
    const number = opening[0] === '(' || opening[2] !== undefined ? this.groups++ : -1
    if (opening[2] !== undefined) this.names.set(opening[2], number)
    const of = this.either()
    if (this.source[this.at] !== ')') throw new PatternError('This pattern cannot be read.')
    this.at += 1
    if (look !== undefined) return { k: 'look', of, behind: look.startsWith('<'), not: look.endsWith('!') }
    return number === -1 ? of : { k: 'group', of, number }
  }
}

/** Whether it can be repeated a different number of times: `*`, `+`, `{2,5}`, but not `?` or `{3}`. */
const varies = (tree: Tree): boolean => tree.k === 'repeat' && tree.max > 1 && tree.max !== tree.min

function holdsRepeat(tree: Tree): boolean {
  if (varies(tree)) return true
  if (tree.k === 'all' || tree.k === 'any') return tree.items.some(holdsRepeat)
  return tree.k === 'group' || tree.k === 'repeat' || tree.k === 'look' ? holdsRepeat(tree.of) : false
}

/* ---- the tree as a program -------------------------------------------- */

type Step =
  | { k: 'char'; test: (char: string) => boolean }
  | { k: 'place'; test: (text: string, at: number) => boolean }
  /** Goes on at the first; at the second when that comes to nothing. */
  | { k: 'fork'; first: number; second: number }
  | { k: 'jump'; to: number }
  | { k: 'save'; slot: number }
  /** A group found the last time round does not count for this one. */
  | { k: 'forget'; from: number; to: number }
  | { k: 'look'; behind: boolean; not: boolean; to: number }
  | { k: 'done' }

function programOf(tree: Tree): Step[] {
  const program: Step[] = []
  const add = <S extends Step>(step: S): S => {
    if (program.length >= MAX_PROGRAM) throw new PatternError(TOO_SLOW)
    program.push(step)
    return step
  }
  const write = (node: Tree): void => {
    switch (node.k) {
      case 'char':
      case 'place':
        add(node)
        return
      case 'all':
        node.items.forEach(write)
        return
      case 'any': {
        const ends: { to: number }[] = []
        node.items.forEach((item, i) => {
          if (i === node.items.length - 1) return write(item)
          const fork = add({ k: 'fork', first: program.length + 1, second: 0 })
          write(item)
          ends.push(add({ k: 'jump', to: 0 }))
          fork.second = program.length
        })
        for (const end of ends) end.to = program.length
        return
      }
      case 'group':
        add({ k: 'save', slot: node.number * 2 })
        write(node.of)
        add({ k: 'save', slot: node.number * 2 + 1 })
        return
      case 'look': {
        const look = add({ k: 'look', behind: node.behind, not: node.not, to: 0 })
        write(node.of)
        add({ k: 'done' })
        look.to = program.length
        return
      }
      case 'repeat': {
        const [from, to] = node.groups
        const body = (): void => {
          if (to > from) add({ k: 'forget', from: from * 2, to: to * 2 })
          write(node.of)
        }
        const fork = (): { leave: (at: number) => void } => {
          const here = program.length + 1
          const step = add({ k: 'fork', first: here, second: here })
          return { leave: (at) => (node.greedy ? (step.second = at) : (step.first = at)) }
        }
        for (let i = 0; i < node.min; i += 1) {
          // Nothing repeated is still nothing, but would never reach the limit.
          const before = program.length
          body()
          if (program.length === before) break
        }
        if (node.max === Infinity) {
          const start = program.length
          const loop = fork()
          body()
          add({ k: 'jump', to: start })
          loop.leave(program.length)
        } else {
          const forks: { leave: (at: number) => void }[] = []
          for (let i = node.min; i < node.max; i += 1) {
            forks.push(fork())
            body()
          }
          for (const one of forks) one.leave(program.length)
        }
      }
    }
  }
  write(tree)
  add({ k: 'done' })
  return program
}

/* ---- running it --------------------------------------------------------- */

/** The steps of the program that count as one of a formula. */
const STEPS_AS_ONE = 100

function search(
  program: readonly Step[],
  groups: number,
  unicode: boolean,
  text: string,
  spend: (work: number) => void,
): (from: number) => Match | null {
  const width = text.length + 1
  // One bit for each place of the program at each place of the text.
  spend((program.length * width) / 100_000)
  const tried = new Uint32Array(Math.ceil((program.length * width) / 32))
  const marks: number[] = []
  const saved: number[] = new Array<number>(groups * 2).fill(-1)
  let steps = 0

  const unmark = (to: number): void => {
    while (marks.length > to) {
      const bit = marks.pop()!
      tried[bit >>> 5]! &= ~(1 << (bit & 31))
    }
  }

  /** Where a match that begins at `at` ends, or -1. With `end`, only a match that ends there. */
  const run = (start: number, at: number, end: number): number => {
    const outer = marks.length
    // What to go back to: a step and a place, or a group (below zero) and what it was.
    const back: number[] = [start, at]
    while (back.length > 0) {
      let place = back.pop()!
      let step = back.pop()!
      if (step < 0) {
        saved[-step - 1] = place
        continue
      }
      walk: for (;;) {
        if (++steps % STEPS_AS_ONE === 0) spend(1)
        const bit = step * width + place
        if ((tried[bit >>> 5]! & (1 << (bit & 31))) !== 0) break
        tried[bit >>> 5]! |= 1 << (bit & 31)
        marks.push(bit)
        const now = program[step]!
        switch (now.k) {
          case 'char': {
            if (place >= text.length) break walk
            const char = unicode ? String.fromCodePoint(text.codePointAt(place)!) : text[place]!
            if (!now.test(char)) break walk
            place += char.length
            step += 1
            break
          }
          case 'place':
            if (!now.test(text, place)) break walk
            step += 1
            break
          case 'fork':
            back.push(now.second, place)
            step = now.first
            break
          case 'jump':
            step = now.to
            break
          case 'save':
            back.push(-now.slot - 1, saved[now.slot]!)
            saved[now.slot] = place
            step += 1
            break
          case 'forget':
            for (let slot = now.from; slot < now.to; slot += 1) {
              if (saved[slot] === -1) continue
              back.push(-slot - 1, saved[slot]!)
              saved[slot] = -1
            }
            step += 1
            break
          case 'look': {
            const before = saved.slice()
            const found = now.behind ? lookBehind(step + 1, place) : run(step + 1, place, -1) !== -1
            if (found === now.not) {
              saved.splice(0, saved.length, ...before)
              break walk
            }
            if (now.not) saved.splice(0, saved.length, ...before)
            else before.forEach((was, slot) => was !== saved[slot] && back.push(-slot - 1, was))
            step = now.to
            break
          }
          case 'done':
            if (end !== -1 && place !== end) break walk
            // These places led somewhere, so they may be tried again.
            unmark(outer)
            return place
        }
      }
    }
    // They failed because of where they had to end: another end may do.
    if (end !== -1) unmark(outer)
    return -1
  }

  const lookBehind = (step: number, end: number): boolean => {
    for (let at = end; at >= 0; at -= 1) if (run(step, at, end) !== -1) return true
    return false
  }

  return (from) => {
    for (let start = from; start <= text.length; start += 1) {
      // Not inside a character made of two.
      if (unicode && start > 0 && /^[\uDC00-\uDFFF]$/.test(text[start] ?? '') && /^[\uD800-\uDBFF]$/.test(text[start - 1]!)) continue
      saved.fill(-1)
      const end = run(0, start, -1)
      if (end === -1) continue
      const found = Array.from({ length: groups }, (_, i) =>
        saved[i * 2] === -1 || saved[i * 2 + 1] === -1 ? undefined : text.slice(saved[i * 2], saved[i * 2 + 1]),
      )
      return { start, end, groups: found }
    }
    return null
  }
}

const known = new Map<string, Pattern>()

/** The pattern, ready to run. Throws a `PatternError` when it cannot be. */
export function patternOf(source: string, flags: string): Pattern {
  const key = `${flags}/${source}`
  const before = known.get(key)
  if (before) return before
  const wrong = /[^gimsu]/.exec(flags)
  if (wrong) throw new PatternError(`A pattern cannot have the flag "${wrong[0]}".`)
  if (source.length > MAX_PATTERN) {
    throw new PatternError(`This pattern is too long. It may have up to ${MAX_PATTERN} characters.`)
  }
  try {
    new RegExp(source, flags)
  } catch {
    throw new PatternError('This pattern cannot be read.')
  }
  const reader = new Reader(source, flags)
  const program = programOf(reader.read())
  const { groups, names } = reader
  const pattern: Pattern = {
    global: flags.includes('g'),
    names,
    on: (text, spend) => search(program, groups, flags.includes('u'), text, spend),
  }
  if (known.size >= 500) known.clear()
  known.set(key, pattern)
  return pattern
}
