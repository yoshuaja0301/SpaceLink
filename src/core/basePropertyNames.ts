/**
 * SpaceLink — a property that gets another name, in the bases that use it.
 *
 * Only the words that name it are written anew, each in its own place in the
 * text, so that every comment, quote and order stays. Then the text is read
 * again: it must say what the old one says with the new name in it, and if it
 * does not, the base is left alone. Apart from `properties.ts` because this
 * brings the YAML reader with it.
 */
import { isAlias, isMap, isScalar, isSeq, parseDocument, stringify, type Scalar } from 'yaml'

import { readBase } from './bases/baseFile'
import { tokensOf } from './bases/lexer'

/** `status`, `note.status`: with their prefix, names cannot be mistaken for each other. */
const PREFIX = /^(?:note|file|formula)\./
/** What a view of ours keeps a property in, beside the usual. */
const LAYOUT_KEYS = ['image', 'dateProperty', 'endProperty']
/** They mean something of their own in a formula. */
const TAKEN = new Set(['true', 'false', 'null', 'note', 'file', 'this', 'formula', 'value', 'index', 'acc', 'values'])
const NAME = /^[\p{L}_$][\p{L}\p{M}\p{N}_$]*$/u

/** A formula or a filter with the property by its new name. One that cannot be read stays. */
export function renameInFormula(source: string, from: string, to: string): string {
  let tokens
  try {
    tokens = tokensOf(source)
  } catch {
    return source
  }
  const sign = (at: number, text: string): boolean => tokens[at]?.k === 'sign' && tokens[at]!.text === text
  /** `note` or `this` at the beginning of a chain. */
  const isRoot = (at: number): boolean =>
    tokens[at]?.k === 'name' && ['note', 'this'].includes(tokens[at]!.text) && !sign(at - 1, '.')
  // Inside these, `value`, `index` and `acc` are not properties.
  const hasLocals = tokens.some((token, at) => token.k === 'name' && /^(?:filter|map|reduce)$/.test(token.text) && sign(at + 1, '('))
  const bare = NAME.test(to) && !TAKEN.has(to) ? to : NAME.test(to) ? `note.${to}` : `note[${JSON.stringify(to)}]`

  let out = ''
  let kept = 0
  const put = (start: number, end: number, text: string): void => {
    out += source.slice(kept, start) + text
    kept = end
  }
  tokens.forEach((token, at) => {
    if (token.text !== from) return
    const quote = source[token.from]
    const asText = (): string => (quote === "'" ? `'${to.replace(/[\\']/g, '\\$&')}'` : JSON.stringify(to))
    if (token.k === 'string') {
      const named = sign(at - 1, '[') && isRoot(at - 2) && sign(at + 1, ']')
      const asked = sign(at - 1, '(') && tokens[at - 2]?.text === 'hasProperty' && tokens[at - 2]?.k === 'name'
      if (named || asked) put(token.from, token.to, asText())
      return
    }
    if (token.k !== 'name' || sign(at + 1, '(')) return
    if (sign(at - 1, '.')) {
      if (!isRoot(at - 2) || (tokens[at - 2]!.text === 'this' && from === 'file')) return
      if (NAME.test(to)) put(token.from, token.to, to)
      else put(tokens[at - 1]!.from, token.to, `[${JSON.stringify(to)}]`)
      return
    }
    // `{name: 1}` names an entry, and not a property.
    if (sign(at + 1, ':')) return
    if (TAKEN.has(from) && !(['value', 'index', 'acc', 'values'].includes(from) && !hasLocals)) return
    put(token.from, token.to, bare)
  })
  return out + source.slice(kept)
}

/** `text` in place of a scalar, written as that was as far as it can be. Null for one it cannot take the place of. */
export function spelled(text: string, old: Scalar, source: string): string | null {
  const [start, end] = old.range!
  const before = source.slice(start, end)
  if (old.type === 'QUOTE_SINGLE' && !text.includes('\n')) return `'${text.replace(/'/g, "''")}'`
  if (old.type === 'PLAIN' && !text.includes('\n')) {
    const asIs = stringify(text, { lineWidth: 0 }).trimEnd() === text
    // Inside `[a, b]` these end it; where they stood before, they do no harm.
    const flow = /[,[\]{}]/
    return asIs && (!flow.test(text) || flow.test(before)) ? text : JSON.stringify(text)
  }
  if (old.type === 'BLOCK_LITERAL' || old.type === 'BLOCK_FOLDED') {
    const lines = before.split('\n')
    const indent = /^[ \t]*/.exec(lines.slice(1).find((line) => line.trim() !== '') ?? '')![0]
    if (indent === '') return null
    const ends = /\n*$/.exec(text)![0].length
    const body = text.slice(0, text.length - ends).split('\n').map((line) => (line === '' ? '' : indent + line))
    const more = before.endsWith('\n') ? '\n' : ''
    return `|${ends === 0 ? '-' : ends === 1 ? '' : '+'}\n${body.join('\n')}${ends > 1 ? '\n'.repeat(ends - 1) : ''}${more}`
  }
  return JSON.stringify(text)
}

/**
 * The text of a base with the property by its new name. The same text when it
 * does not use it, and null when it does and cannot be changed safely.
 */
export function renameInBase(text: string, from: string, to: string): string | null {
  if (!text.includes(from) || !readBase(text).ok) return text
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const source = text.slice(mark.length)
  const doc = parseDocument(source, { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })
  const edits: { start: number; end: number; text: string }[] = []

  let possible = true
  const change = (node: unknown, next: (text: string) => string): void => {
    if (!isScalar(node) || typeof node.value !== 'string' || !node.range) return
    const now = next(node.value)
    if (now === node.value) return
    const spelling = spelled(now, node, source)
    if (spelling === null) {
      possible = false
      return
    }
    edits.push({ start: node.range[0], end: node.range[1], text: spelling })
    node.value = now
  }
  const asId = (id: string): string =>
    id === `note.${from}` ? `note.${to}` : id === from && !PREFIX.test(from) ? (PREFIX.test(to) ? `note.${to}` : to) : id
  const asFormula = (formula: string): string => renameInFormula(formula, from, to)
  const at = (node: unknown, key: string): unknown => (isMap(node) ? node.get(key, true) : undefined)
  const eachOf = (node: unknown, run: (item: unknown) => void): void => {
    if (isSeq(node)) node.items.forEach(run)
    else if (node !== undefined && !isAlias(node)) run(node)
  }
  const values = (node: unknown): unknown[] => (isMap(node) ? node.items.map((pair) => pair.value) : [])
  /** Its keys. One that would then be there twice stays. */
  const keys = (node: unknown): void => {
    if (!isMap(node)) return
    const names = new Set(node.items.map(({ key }) => (isScalar(key) ? withPrefix(String(key.value)) : '')))
    if (names.has(`note.${to}`)) return
    for (const { key } of node.items) change(key, asId)
  }
  const filters = (node: unknown): void => {
    if (isMap(node)) for (const inner of values(node)) eachOf(inner, filters)
    else change(node, asFormula)
  }
  /** A property, or `{ property, direction }`. */
  const property = (node: unknown): void => change(isMap(node) ? at(node, 'property') : node, asId)

  const root = doc.contents
  filters(at(root, 'filters'))
  for (const formula of values(at(root, 'formulas'))) change(formula, asFormula)
  if (from !== 'values') for (const summary of values(at(root, 'summaries'))) change(summary, asFormula)
  keys(at(root, 'properties'))
  const views = at(root, 'views')
  for (const view of isSeq(views) ? views.items : []) {
    filters(at(view, 'filters'))
    property(at(view, 'groupBy'))
    eachOf(at(view, 'sort'), property)
    const order = at(view, 'order')
    const shown = isSeq(order) ? order.items.map((item) => (isScalar(item) ? withPrefix(String(item.value)) : '')) : []
    if (!shown.includes(`note.${to}`)) eachOf(order, (item) => change(item, asId))
    keys(at(view, 'summaries'))
    keys(at(view, 'columnSize'))
    for (const key of LAYOUT_KEYS) change(at(view, key), asId)
  }
  if (!possible) return null
  if (edits.length === 0) return text

  let next = ''
  let kept = 0
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    next += source.slice(kept, edit.start) + edit.text
    kept = edit.end
  }
  next += source.slice(kept)
  try {
    const wanted = JSON.stringify(doc.toJS())
    const written = parseDocument(next, { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })
    if (written.errors.length > 0 || JSON.stringify(written.toJS()) !== wanted || !readBase(next).ok) return null
  } catch {
    return null
  }
  return mark + next
}

const withPrefix = (name: string): string => (PREFIX.test(name) ? name : `note.${name}`)
