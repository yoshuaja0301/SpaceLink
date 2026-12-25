/**
 * SpaceLink — a tag that gets another name, in the bases that ask for it.
 *
 * A base asks with `file.hasTag("work")`, or by comparing the list of tags with
 * the word. Only the word itself is written anew, where it stands: a tag has no
 * letter that would need other quotes, so everything around it stays. Then the
 * text is read again, as in `basePropertyNames.ts`, and a base that does not
 * say what it should is left alone.
 */
import { isAlias, isMap, isScalar, isSeq, parseDocument, type Scalar } from 'yaml'

import { readBase } from './bases/baseFile'
import { tokensOf, type Token } from './bases/lexer'
import { isTagOrBelow, tagName } from './tagRename'

/** What takes a tag, of the list of tags. */
const TAKES = new Set(['contains', 'containsAny', 'containsAll'])

/** Where a formula names the tag: places that can be changed, and whether it names it in another way too. */
function placesIn(source: string, name: string): { places: number[]; others: boolean } {
  let tokens: Token[]
  try {
    tokens = tokensOf(source)
  } catch {
    // It cannot be read, so it asks for nothing.
    return { places: [], others: false }
  }
  const sign = (at: number, ...texts: string[]): boolean => tokens[at]?.k === 'sign' && texts.includes(tokens[at]!.text)
  const word = (at: number, ...texts: string[]): boolean => tokens[at]?.k === 'name' && texts.includes(tokens[at]!.text)
  /** Behind the list of tags that begins at `at` (`tags`, `file.tags`, `note["tags"]`, `file.tags[0]`), or -1. */
  const behindTags = (at: number): number => {
    const own = word(at, 'file', 'note', 'this') && sign(at + 1, '.') ? at + 2 : at
    // `note["tags"]` is the same list.
    const quoted = tokens[at + 2]
    if (word(at, 'file', 'note') && sign(at + 1, '[') && quoted?.k === 'string' && quoted.text === 'tags' && sign(at + 3, ']')) {
      return sign(at + 4, '[') && tokens[at + 5]?.k === 'number' && sign(at + 6, ']') ? at + 7 : at + 4
    }
    if (!word(own, 'tags') || (own === at && sign(at - 1, '.')) || sign(own + 1, '(', ':')) return -1
    return sign(own + 1, '[') && tokens[own + 2]?.k === 'number' && sign(own + 3, ']') ? own + 4 : own + 1
  }

  const asked = new Set<number>()
  /** The words in quotes that are given to a function, whose bracket is at `at`. */
  const given = (at: number): void => {
    for (let depth = 0, i = at; i < tokens.length; i += 1) {
      if (sign(i, '(', '[', '{')) depth += 1
      else if (sign(i, ')', ']', '}') && (depth -= 1) === 0) return
      else if (depth === 1 && tokens[i]!.k === 'string' && sign(i - 1, '(', ',') && sign(i + 1, ')', ',')) asked.add(i)
    }
  }
  let isAsked = false
  tokens.forEach((token, at) => {
    if (token.k !== 'name') return
    if (token.text === 'hasTag' && sign(at + 1, '(')) {
      isAsked = true
      given(at + 1)
    }
    const behind = behindTags(at)
    if (behind === -1) return
    isAsked = true
    if (sign(behind, '.') && tokens[behind + 1]?.k === 'name' && TAKES.has(tokens[behind + 1]!.text) && sign(behind + 2, '(')) given(behind + 2)
    else if (sign(behind, '==', '!=')) asked.add(behind + 1)
    if (sign(at - 1, '==', '!=')) asked.add(at - 2)
  })

  const places: number[] = []
  let others = false
  tokens.forEach((token, at) => {
    if (token.k !== 'string' || !isTagOrBelow(tagName(token.text), name)) return
    const start = token.from + 1 + (source[token.from + 1] === '#' ? 1 : 0)
    // `"\u0077ork"` says it as well, but not in these letters.
    if (asked.has(at) && isTagOrBelow(source.slice(start, token.to - 1), name)) places.push(start)
    else others ||= isAsked
  })
  return { places, others }
}

/** A formula or a filter with the tag by its new name. */
export function renameTagInFormula(source: string, from: string, to: string): string {
  const name = tagName(from)
  return put(source, placesIn(source, name).places, name.length, tagName(to))
}

/** `text` with `to` at each of the places, instead of the `length` letters there. */
function put(text: string, places: readonly number[], length: number, to: string): string {
  let out = ''
  let kept = 0
  for (const place of places) {
    out += text.slice(kept, place) + to
    kept = place + length
  }
  return out + text.slice(kept)
}

/** Each formula and filter of a base, with where it stands. */
export function formulasOf(root: unknown): { value: string; node: Scalar; start: number; end: number; set: (value: string) => void }[] {
  const found: ReturnType<typeof formulasOf> = []
  const formula = (node: unknown): void => {
    if (!isScalar(node) || typeof node.value !== 'string' || !node.range) return
    found.push({ value: node.value, node, start: node.range[0], end: node.range[1], set: (value) => void (node.value = value) })
  }
  const at = (node: unknown, key: string): unknown => (isMap(node) ? node.get(key, true) : undefined)
  const values = (node: unknown): unknown[] => (isMap(node) ? node.items.map((pair) => pair.value) : [])
  const filters = (node: unknown): void => {
    // What an alias stands for is changed where it is written.
    if (isAlias(node)) return
    if (isMap(node)) values(node).forEach(filters)
    else if (isSeq(node)) node.items.forEach(filters)
    else formula(node)
  }
  filters(at(root, 'filters'))
  for (const key of ['formulas', 'summaries']) values(at(root, key)).forEach(formula)
  const views = at(root, 'views')
  for (const view of isSeq(views) ? views.items : []) filters(at(view, 'filters'))
  return found
}

const read = (source: string) => parseDocument(source, { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })

/** Whether a base also uses the tag in a way that `renameTagInBase` leaves: `file.tags.join(" ") == "work"`. */
export function usesTagOtherwise(text: string, name: string): boolean {
  if (!readBase(text).ok) return false
  return formulasOf(read(text.replace(/^\uFEFF/, '')).contents).some(({ value }) => placesIn(value, tagName(name)).others)
}

/**
 * The text of a base with the tag, and those below it, by the new name. The
 * same text when it does not ask for it, and null when it does and cannot be
 * changed safely.
 */
export function renameTagInBase(text: string, from: string, to: string): string | null {
  const [old, now] = [tagName(from), tagName(to)]
  if (!text.toLowerCase().includes('tag') || !readBase(text).ok) return text
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const source = text.slice(mark.length)
  const doc = read(source)
  const places: number[] = []
  for (const { value, start, end, set } of formulasOf(doc.contents)) {
    const inValue = placesIn(value, old).places
    if (inValue.length === 0) continue
    const wanted = new Set(inValue)
    // A tag is in the file in the same letters as in the formula, whatever quotes and lines are around it.
    const written = source.slice(start, end)
    for (const letters of new Set(inValue.map((place) => value.slice(place, place + old.length)))) {
      const [said, stands] = [allOf(value, letters), allOf(written, letters)]
      if (said.length !== stands.length) return null
      said.forEach((place, at) => wanted.has(place) && places.push(start + stands[at]!))
    }
    set(put(value, inValue, old.length, now))
  }
  const next = put(source, places.sort((a, b) => a - b), old.length, now)
  if (next === source) return text
  try {
    const written = read(next)
    if (written.errors.length > 0 || JSON.stringify(written.toJS()) !== JSON.stringify(doc.toJS()) || !readBase(next).ok) return null
  } catch {
    return null
  }
  return mark + next
}

/** Every place where `letters` stand in `text`. */
function allOf(text: string, letters: string): number[] {
  const all: number[] = []
  for (let at = text.indexOf(letters); at !== -1; at = text.indexOf(letters, at + 1)) all.push(at)
  return all
}
