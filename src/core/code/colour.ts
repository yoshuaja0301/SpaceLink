/**
 * SpaceLink — code as HTML with a class for each kind of word. The colours are
 * in the sheets (`--code-*`): the policy of a website allows no `style`.
 *
 * Fetched with the first code that has a language (`renderFence`), and each
 * language when it is first met. Until then, and for a language nobody here
 * knows, the code is shown plain.
 */
import type { Language, LanguageDescription } from '@codemirror/language'
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight'

import { partReady } from '../markdown/ready'
import { languageFor } from './languages'

/** In letters. Longer code is shown plain. */
export const MAX_COLOURED = 100 * 1024
/** In milliseconds. Code that takes longer to read is shown plain. */
const PATIENCE = 250

/** The editor colours the code in a note by the same list. */
export const CODE_WORDS = [
  { tag: t.comment, class: 'tok-comment' },
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.self], class: 'tok-keyword' },
  { tag: [t.string, t.character, t.attributeValue, t.regexp, t.url, t.docString], class: 'tok-string' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color, t.escape], class: 'tok-number' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName, t.standard(t.name), t.labelName], class: 'tok-function' },
  { tag: [t.typeName, t.className, t.namespace], class: 'tok-type' },
  { tag: [t.propertyName, t.attributeName], class: 'tok-property' },
  { tag: [t.tagName, t.heading], class: 'tok-tag' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], class: 'tok-operator' },
  { tag: [t.meta, t.processingInstruction, t.annotation], class: 'tok-meta' },
  { tag: t.inserted, class: 'tok-inserted' },
  { tag: t.deleted, class: 'tok-deleted' },
]
const CODE_CLASSES = tagHighlighter(CODE_WORDS)

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
const escaped = (text: string): string => text.replace(/[&<>]/g, (sign) => ESCAPES[sign]!)

/** The languages whose fetching failed: asked for again with the next code, but not in a circle. */
const failed = new Set<LanguageDescription>()

async function load(language: LanguageDescription): Promise<void> {
  try {
    await language.load()
    failed.delete(language)
  } catch {
    failed.add(language)
  }
}

/** Fetches the languages of these fences, for one who will not come back for the colours. */
export async function loadLanguages(infos: Iterable<string>): Promise<void> {
  const asked = [...infos].flatMap((info) => languageFor(info) ?? [])
  await Promise.all([...new Set(asked)].map(load))
}

/** `code` as HTML, or null to show it plain: for good, or until `partReady`. */
export function coloured(info: string, code: string): string | null {
  const language = code.length <= MAX_COLOURED ? languageFor(info) : null
  if (!language) return null
  if (!language.support) {
    if (!failed.has(language)) void load(language).then(() => language.support && partReady())
    return null
  }
  return drawn(language.support.language, code)
}

/** What was drawn lately, by language and code: a page is drawn anew at every key in split view. */
const cache = new Map<string, string | null>()
/** In letters, of the code and its HTML. A page with more than there is room for would find none of its own. */
const MOST = 20_000_000
let letters = 0
const size = (key: string, html: string | null | undefined): number => key.length + (html?.length ?? 0)

function drawn(language: Language, code: string): string | null {
  const key = `${language.name}\0${code}`
  let html = cache.get(key)
  if (html === undefined) {
    html = colour(language, code)
    letters += size(key, html)
  }
  cache.delete(key)
  cache.set(key, html)
  for (const [oldest, old] of cache) {
    if (letters <= MOST || oldest === key) break
    cache.delete(oldest)
    letters -= size(oldest, old)
  }
  return html
}

function colour(language: Language, code: string): string | null {
  const end = performance.now() + PATIENCE
  const parse = language.parser.startParse(code)
  let tree = parse.advance()
  while (!tree) {
    if (performance.now() > end) return null
    tree = parse.advance()
  }
  let html = ''
  let at = 0
  highlightTree(tree, CODE_CLASSES, (from, to, classes) => {
    html += `${escaped(code.slice(at, from))}<span class="${classes}">${escaped(code.slice(from, to))}</span>`
    at = to
  })
  return html + escaped(code.slice(at))
}
