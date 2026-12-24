/**
 * SpaceLink — the footnotes of a note: which there are, putting one in, and the
 * way from the mark to the text and back.
 *
 * `[^name]` is the mark and `[^name]: text` the text, wherever it stands;
 * `^[text]` is both at once. What counts as one is decided by the reading view
 * (`readBlocks`), so that the list and the note agree.
 */
import { backtickRuns } from './markdown/parse'
import { readBlocks } from './markdown/render'

/** A place in the note: the character, and its line from 0. */
export interface Place {
  offset: number
  line: number
}

export interface Footnote {
  /** The number the reading view shows. Null for one that it does not show. */
  number: number | null
  /** As it is written in the brackets; '' for `^[one written where it is used]`. */
  label: string
  text: string
  /** The first mark, or null: nothing in the note leads to it. */
  mark: Place | null
  /** Where its text begins, or null: there is none. */
  definition: Place | null
}

interface Mark extends Place {
  label: string
  /** The text of an `^[inline one]`. */
  text?: string
  end: number
}

const LINE_END = /\r\n?|\n/g

function lineStarts(content: string): number[] {
  const starts = [0]
  for (const { index, 0: end } of content.matchAll(LINE_END)) starts.push(index + end.length)
  return starts
}

/** For each `[` the `]` that closes it. In one go: asked for one by one, a note of nothing but `^[` takes minutes. */
function bracketPairs(text: string): Map<number, number> {
  const pairs = new Map<number, number>()
  const open: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1
    else if (text[i] === '[') open.push(i)
    else if (text[i] === ']' && open.length > 0) pairs.set(open.pop()!, i)
  }
  return pairs
}

/** The marks in one stretch of text, with no empty line in it. Code spans and formulas hold none. */
function marksIn(text: string, offset: number, line: number): Mark[] {
  const marks: Mark[] = []
  const nextRun = backtickRuns(text)
  let pairs: Map<number, number> | undefined
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '\n') {
      line += 1
    } else if (c === '\\') {
      if (next !== '\n') i += 1
    } else if (c === '`') {
      let run = 1
      while (text[i + run] === '`') run += 1
      const end = nextRun(i + run, run)
      const to = (end === -1 ? i : end) + run - 1
      line += text.slice(i, to).split('\n').length - 1
      i = to
    } else if (c === '$') {
      const formula = /^(?:\$\$[^]+?\$\$|\$(?![\s$])(?:\\.|[^\\$])*?[^\s\\$]\$(?!\d)|\$[^\s$\\]\$(?!\d))/.exec(text.slice(i))
      if (!formula) continue
      line += formula[0].split('\n').length - 1
      i += formula[0].length - 1
    } else if (c === '[' && next === '[') {
      const end = text.indexOf(']]', i)
      if (end !== -1 && !text.slice(i, end).includes('\n')) i = end + 1
    } else if (c === '[' && next === '^') {
      const found = /^\[\^([^\]\s]+)\]/.exec(text.slice(i, i + 200))
      const end = i + (found?.[0].length ?? 0)
      if (!found || (text[end] === ':' && (i === 0 || text[i - 1] === '\n'))) continue
      marks.push({ label: found[1]!, offset: offset + i, end: offset + end, line })
      i = end - 1
    } else if (c === '^' && next === '[' && text[i + 2] !== '[') {
      const end = (pairs ??= bracketPairs(text)).get(i + 1) ?? -1
      const inside = text.slice(i + 2, end)
      if (end === -1 || inside.trim() === '') continue
      marks.push({ label: '', text: inside, offset: offset + i, end: offset + end + 1, line })
      line += inside.split('\n').length - 1
      i = end
    }
  }
  return marks
}

interface Found {
  marks: Mark[]
  /** With the characters its lines take, and where the text itself begins. */
  texts: { label: string; text: string; from: number; to: number; start: number; line: number }[]
}

function find(content: string): Found {
  const { lines, isText, footnotes } = readBlocks(content)
  const starts = lineStarts(content)
  const marks: Mark[] = []
  for (let line = 0; line < lines.length; line += 1) {
    if (!isText[line] || lines[line]!.trim() === '') continue
    const from = line
    while (line + 1 < lines.length && isText[line + 1] && lines[line + 1]!.trim() !== '') line += 1
    // From the note itself, for its places, and as long: a comment in it hides what it holds.
    const own = content.slice(starts[from], starts[line + 1] ?? content.length).replace(/\r(?!\n)/g, '\n').replace(/\r/g, ' ')
    marks.push(...marksIn(own.replace(/%%[^]*?%%/g, (hidden) => hidden.replace(/[^\n]/g, ' ')), starts[from]!, from))
  }
  const texts = footnotes.map(({ label, text, from, to }) => {
    const start = content.indexOf(`[^${label}]:`, starts[from]) + label.length + 4
    const space = /^[ \t]*/.exec(content.slice(start, start + 100))![0].length
    return { label, text, from: starts[from]!, to: starts[to] ?? content.length + 1, start: start + space, line: from }
  })
  return { marks, texts }
}

/** The footnotes in the order of their numbers, then the texts that no mark leads to. */
export function footnotesOf(content: string): Footnote[] {
  // Nearly every note: nothing to parse for.
  if (!content.includes('[^') && !content.includes('^[')) return []
  const { marks, texts } = find(content)
  // As in the reading view, the last text of a name is the one.
  const byLabel = new Map(texts.map((one) => [one.label, one]))
  const seen = new Set<string>()
  const all: Footnote[] = []
  let number = 0
  for (const { label, text, offset, line } of marks) {
    if (label !== '' && seen.has(label)) continue
    seen.add(label)
    const mark = { offset, line }
    if (text !== undefined) {
      all.push({ number: (number += 1), label, text, mark, definition: { offset: offset + 2, line } })
      continue
    }
    const own = byLabel.get(label)
    all.push({
      number: own ? (number += 1) : null,
      label,
      text: own?.text ?? '',
      mark,
      definition: own ? { offset: own.start, line: own.line } : null,
    })
  }
  for (const { label, text, start, line } of byLabel.values()) {
    if (!seen.has(label)) all.push({ number: null, label, text, mark: null, definition: { offset: start, line } })
  }
  return all
}

/** What to put in the note, in order of place and all counted in the note as it is, and where the cursor goes then. */
export interface FootnoteStep {
  changes: { from: number; insert: string }[]
  cursor: number
}

/**
 * What "Insert a footnote" does with the cursor at `offset`: from the text of a
 * footnote back to its mark, from inside a mark to its text, and anywhere else a
 * new one, with the next number that is free. Null where a footnote cannot be:
 * in the properties, in code or in a formula.
 */
export function footnoteStep(content: string, offset: number): FootnoteStep | null {
  const { marks, texts } = find(content)
  const inText = texts.find(({ from, to }) => offset >= from && offset < to)
  if (inText) {
    const mark = marks.find(({ label }) => label === inText.label)
    if (mark) return { changes: [], cursor: mark.end }
  }

  const inMark = marks.find((mark) => offset > mark.offset && offset < mark.end)
  if (inMark?.label === '') return null
  const known = texts.find(({ label }) => label === inMark?.label)
  if (known) return { changes: [], cursor: known.start }

  const taken = new Set([...marks, ...texts].map(({ label }) => label))
  let next = 1
  while (taken.has(String(next))) next += 1
  const label = inMark?.label ?? String(next)

  // The texts stand together: one below the other, and an empty line above the first.
  const mark = inMark ? [] : [{ from: offset, insert: `[^${label}]` }]
  const above = applied(content, mark).trimEnd()
  const ends = applied(content, mark).slice(above.length).split(LINE_END).length - 1
  const belowText = texts.some(({ to }) => to > content.trimEnd().length) && above.length > offset
  const wanted = belowText ? 1 : 2
  const lineEnd = content.includes('\r\n') ? '\r\n' : '\n'
  const changes = [...mark, { from: content.length, insert: `${lineEnd.repeat(Math.max(0, wanted - ends))}[^${label}]: ` }]

  const after = applied(content, changes)
  const made = footnotesOf(after).find((one) => one.label === label)
  // Whether it is one is for the reading view to say, and not to be guessed here.
  if (made?.number == null || made.definition?.offset !== after.length) return null
  return { changes, cursor: after.length }
}

export function applied(content: string, changes: FootnoteStep['changes']): string {
  let out = ''
  let from = 0
  for (const change of changes) {
    out += content.slice(from, change.from) + change.insert
    from = change.from
  }
  return out + content.slice(from)
}

/* ---- text that goes from one note to another ----------------------------- */

/**
 * `text`, to be put into the note `into`, with another name for each of its
 * footnotes that `into` has one of. Under one name both marks would show one
 * text, and the other text would be read by nobody.
 */
export function apartFrom(into: string, text: string): string {
  if (!into.includes('[^') || !text.includes('[^')) return text
  const named = ({ marks, texts }: Found): Set<string> => new Set([...marks, ...texts].map(({ label }) => label).filter(Boolean))
  // The line before it keeps a text that begins with `---` from being read as properties.
  const own = find(`\n${text}`)
  const [there, here] = [named(find(into)), named(own)]
  const names = new Map<string, string>()
  const taken = new Set([...there, ...here])
  let count = 1
  for (const label of here) {
    if (!there.has(label)) continue
    let name = label
    if (/^\d+$/.test(label)) {
      while (taken.has(String(count))) count += 1
      name = String(count)
    } else for (let n = 2; taken.has(name); n += 1) name = `${label}-${n}`
    taken.add(name)
    names.set(label, name)
  }
  if (names.size === 0) return text
  const places = [
    ...own.marks.map(({ label, offset }) => ({ label, at: offset + 1 })),
    ...own.texts.map(({ label, from }) => ({ label, at: text.indexOf(`[^${label}]:`, from - 1) + 2 })),
  ]
  let out = ''
  let done = 0
  for (const { label, at } of places.sort((a, b) => a.at - b.at)) {
    out += text.slice(done, at) + (names.get(label) ?? label)
    done = at + label.length
  }
  return out + text.slice(done)
}

/** The texts, as they are written in `whole`, of the footnotes that `part`, which was cut out of it, has only the marks of. */
export function textsMissing(part: string, whole: string): string {
  if (!part.includes('[^')) return ''
  const { marks, texts } = find(`\n${part}`)
  const wanted = new Set(marks.map(({ label }) => label))
  for (const { label } of texts) wanted.delete(label)
  // As in the reading view, the last text of a name is the one.
  const last = new Map(find(whole).texts.map((one) => [one.label, one]))
  return [...last.values()]
    .filter(({ label }) => wanted.has(label))
    .map(({ from, to }) => whole.slice(from, to).trimEnd())
    .join('\n')
}
