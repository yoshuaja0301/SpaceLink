/**
 * SpaceLink — what a base links to gets another name, or another folder: the
 * formulas and filters of the base follow.
 *
 * As in `basePropertyNames.ts`: only the words that name it are written anew,
 * each in its own place, then the text is read again, and a base that does not
 * say what it should is left alone. A link in a formula is read from the file of
 * each row, so one that is another file in each row (`./Plan`, a name that two
 * notes have) stays as it is.
 */
import { isMap, parseDocument } from 'yaml'

import type { NotePath } from '../../types'
import { spelled } from '../basePropertyNames'
import { formulasOf } from '../baseTags'
import { leadOf, spellLink } from '../graph'
import { lastName } from '../graph/follow'
import { endsOf, type Known, type Move } from '../graph/moves'
import { indexOfFiles, isRelative, nameOf, pathIn, pathTo, staysRight } from '../graph/paths'
import { blocksOf } from '../markdown/render'
import { readBase } from './baseFile'
import { tokensOf, type Token } from './lexer'
import { isAddress, readLink } from './values'

/** A folder that got another name or place, with all that is in it. */
export interface FolderMove {
  from: string
  to: string
}

export interface Relink {
  /** What a link has to say now. `inBrackets`: it stands in `[[…]]`. */
  link(target: string, isPicture: boolean, inBrackets: boolean): string
  folder(name: string): string
}

/** Whether `path` is that of a file to the letter. */
const isPathIn = (path: string, { index, files }: Known): boolean =>
  (index.byName.get(path.toLowerCase())?.includes(path) ?? false) || indexOfFiles(files).byPath.get(path.toLowerCase()) === path

/** For a round of many bases: what they share is made once. */
export function relinker(moves: readonly Move[], folders: readonly FolderMove[], before: Known, after: Known): Relink {
  const ends = endsOf(moves)
  /** What a link leads to, whatever row it is read from; null when that is not one file. */
  const lead = (target: string, { index, files }: Known, isPicture: boolean): NotePath | null => {
    // The path of a file is taken for that first, as `leadsTo` does it: `C#/Plan.md` is no part of `C`.
    if (isPathIn(target, { index, files })) return target
    const path = pathIn(target)
    if (isRelative(path)) return null
    const found = leadOf(target, '', index, files, isPicture)
    if (found === null) return null
    const [place, whole] = [path.replace(/^\/+/, '').toLowerCase(), found.toLowerCase()]
    if (place.includes('/') && (whole === place || whole === `${place}.md`)) return found
    const name = nameOf(place)
    const named = new Set([...(index.byName.get(name) ?? []), ...(index.byName.get(lastName(name)) ?? []), ...(indexOfFiles(files).byName.get(nameOf(pathTo(target, found)).toLowerCase()) ?? [])])
    return named.size > 1 ? null : found
  }

  return {
    link(target, isPicture, inBrackets) {
      const said = target.trim()
      if (said === '' || isAddress(said)) return target
      const old = lead(said, before, isPicture)
      if (old === null) return target
      const to = ends.get(old) ?? old
      const path = pathTo(said, old)
      const now = (one: string): NotePath | null => lead(one, after, isPicture)
      // An alias is no name of the file, and stays while it finds the note.
      const isNamed = to !== old && lastName(path) === lastName(old)
      if (now(path) === to && (!isNamed || staysRight(path, '', old, to))) return target
      const find = (one: string): NotePath | null => (inBrackets && /[[\]|\n]/.test(one) ? null : now(one))
      const whole = isPathIn(to, after) ? find(to) : null
      const next = (said === old && pathIn(old) !== old ? whole : null) ?? spellLink(to, path, find) ?? whole
      if (next === null) return target
      const part = nameOf(path) === nameOf(said.replace(/\\/g, '/')) ? -1 : said.search(/[#^|]/)
      return next + (part === -1 ? '' : said.slice(part))
    },
    folder(name) {
      const [, start, path, end] = /^(\/*)(.*?)(\/*)$/s.exec(name)!
      const next = folders.reduce((now, { from, to }) => (from !== '' && (now === from || now.startsWith(`${from}/`)) ? to + now.slice(from.length) : now), path!)
      return next === path || next === '' ? name : start + next + end
    },
  }
}

const LINKS = new Set(['link', 'file', 'image'])
const LINKING = new Set(['hasLink', 'linksTo'])

/** A formula or a filter with its links and folders as they are now. One that cannot be read stays. */
export function relinkFormula(source: string, relink: Relink): string {
  let tokens: Token[]
  try {
    tokens = tokensOf(source)
  } catch {
    return source
  }
  const sign = (at: number, ...texts: string[]): boolean => tokens[at]?.k === 'sign' && texts.includes(tokens[at]!.text)
  /** The function whose first word this is; a point before those of a value. */
  const asks = (at: number): string => {
    if (!sign(at - 1, '(') || !sign(at + 1, ')', ',') || tokens[at - 2]?.k !== 'name') return ''
    return (sign(at - 3, '.') ? '.' : '') + tokens[at - 2]!.text
  }
  const next = (token: Token, at: number): string => {
    const name = asks(at)
    if (name === '.inFolder') return relink.folder(token.text)
    const link = readLink(token.text)
    const isLink = name.startsWith('.') ? LINKING.has(name.slice(1)) : LINKS.has(name)
    if (!link) return isLink ? relink.link(token.text, name === 'image', false) : token.text
    const start = token.text.indexOf(link.target)
    return token.text.slice(0, start) + relink.link(link.target, name === 'image', true) + token.text.slice(start + link.target.length)
  }

  let out = ''
  let kept = 0
  tokens.forEach((token, at) => {
    if (token.k !== 'string') return
    const text = next(token, at)
    if (text === token.text) return
    out += source.slice(kept, token.from) + (source[token.from] === "'" ? `'${text.replace(/[\\']/g, '\\$&')}'` : JSON.stringify(text))
    kept = token.to
  })
  return out + source.slice(kept)
}

const read = (source: string) => parseDocument(source, { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })

/**
 * The text of a base with its links as they have to be. The same text when they
 * are right, or when it cannot be read; null when it cannot be changed safely.
 */
export function relinkBase(text: string, relink: Relink): string | null {
  if (!/link|file|image|inFolder|\[\[/i.test(text) || !readBase(text).ok) return text
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const source = text.slice(mark.length)
  const doc = read(source)
  if (!isMap(doc.contents)) return text
  const edits: { start: number; end: number; text: string }[] = []
  for (const { value, node, start, end, set } of formulasOf(doc.contents)) {
    const now = relinkFormula(value, relink)
    if (now === value) continue
    const spelling = spelled(now, node, source)
    if (spelling === null) return null
    edits.push({ start, end, text: spelling })
    set(now)
  }
  if (edits.length === 0) return text
  let next = ''
  let kept = 0
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    next += source.slice(kept, edit.start) + edit.text
    kept = edit.end
  }
  next += source.slice(kept)
  try {
    const written = read(next)
    if (written.errors.length > 0 || JSON.stringify(written.toJS()) !== JSON.stringify(doc.toJS()) || !readBase(next).ok) return null
  } catch {
    return null
  }
  return mark + next
}

/** The same for each base that is a block of code in a note: ```` ```base ````. */
export function relinkBlocks(text: string, relink: Relink): string {
  if (!/^[\s>]*(?:(?:[-+*]|\d+[.)])\s+)*(?:`{3,}|~{3,})\s*base\b/m.test(text)) return text
  const lines = text.split('\n')
  // From the last one up: a block may have another number of lines then.
  for (const { type, info, from, to } of blocksOf(text).reverse()) {
    if (type !== 'code' || info !== 'base') continue
    // What stands before each of its lines: the signs of quotes, and room below those of lists.
    const before = /^[^`~]*/.exec(lines[from]!)![0].replace(/[^\s>]/g, ' ')
    const isClosed = to - from > 1 && /^[\s>]*(?:`{3,}|~{3,})\s*$/.test(lines[to - 1]!)
    const inner = lines.slice(from + 1, isClosed ? to - 1 : to)
    const isBare = (line: string): boolean => line.trim() === before.trim()
    if (!inner.every((line) => line.startsWith(before) || isBare(line))) continue
    const block = inner.map((line) => (line.startsWith(before) ? line.slice(before.length) : '')).join('\n')
    const next = relinkBase(block, relink)
    if (next === null || next === block) continue
    const now = next.split('\n')
    lines.splice(from + 1, inner.length, ...now.map((line, at) => (line === '' && now.length === inner.length && isBare(inner[at]!) ? inner[at]! : before + line)))
  }
  return lines.join('\n')
}
