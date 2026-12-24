/**
 * SpaceLink — the places of all links in a text, for what has to change them.
 *
 * Not in `parse.ts`, as the reading view is asked what a definition is.
 */
import { isPlain } from './frontmatter'
import { dropGaps, extractWikiLinks, findAddresses, getContext, isInternalUrl, parseFrontmatter } from './parse'
import { definitionLines } from './render'

/** Where in a text it says what a link leads to: between `[[` and `]]`, or the address of a Markdown link. */
export interface LinkPlace {
  start: number
  end: number
  /** `cover` is a path by itself: the picture above a note. */
  way: 'wiki' | 'url' | 'cover'
  /** It shows what it leads to. */
  embed: boolean
  /** An address in `<…>`, where a space needs no `%20`. */
  angled?: boolean
  /** The property it stands in, and the quotes around it: `''` for none, `{` for none in `{a: b, c: d}`. */
  property?: string
  quote?: string
  /** The whole value, where it stands without quotes and could be put in some. */
  plain?: { start: number; end: number }
}

/**
 * From the first bracket of a definition to its address: `[name]: address`, or
 * with the address on the next line, in a quote behind another `>`.
 */
const TO_ADDRESS = /^[^[]*\[(?:\\[^]|[^\\\]])*\]:[ \t]*(?:\n[ \t>]*)?(?:<((?:\\.|[^\\>\n])*)>|([^\0- \x7f]+))/

/**
 * The places of every link in the text of a note, of all kinds and in order:
 * `[[…]]`, `![[…]]`, `[x](…)`, `![](…)`, `[name]: …`, and those in its
 * properties. Not of one that has a comment in it, or that leads to the web.
 */
export function linkPlaces(text: string): LinkPlace[] {
  // Other line ends of the same length, so that every place stays right.
  const content = text.includes('\r') ? text.replaceAll('\r\n', ' \n').replaceAll('\r', '\n') : text
  const { body, bodyOffset } = parseFrontmatter(content)
  const places = bodyOffset === 0 ? [] : propertyPlaces(content.slice(0, bodyOffset))
  const isWiki = body.includes('[[')
  if (!isWiki && !body.includes('](') && !body.includes(']:')) return places
  const context = getContext(body)
  const { shown, mask, lineStarts } = context
  const add = (from: number, to: number, rest: Pick<LinkPlace, 'way' | 'embed' | 'angled'>): void => {
    const said = shown.slice(from, to)
    if (said.trim() === '' || said !== dropGaps(said) || (rest.way === 'url' && !isInternalUrl(said))) return
    places.push({ start: from + bodyOffset, end: to + bodyOffset, ...rest })
  }
  if (isWiki) {
    for (const { start, end, embed } of extractWikiLinks(body, 0)) add(start + (embed ? 3 : 2), end - 2, { way: 'wiki', embed })
  }
  for (const { from, to, picture } of findAddresses(context, true)) {
    add(from, to, { way: 'url', embed: picture, angled: mask[from - 1] === '<' })
  }
  // `[Anna]: too late` is one only where the reading view takes it as one.
  const found = places.slice()
  for (const [first, end] of body.includes(']:') ? definitionLines(shown) : []) {
    const from = lineStarts[first]!
    const [all, angled, plain = ''] = TO_ADDRESS.exec(shown.slice(from, lineStarts[end])) ?? []
    if (all === undefined) continue
    const to = from + all.length - (angled === undefined ? 0 : 1)
    const said = angled ?? plain
    const start = to - said.length
    // `[Anna]: [[Plan]]` is one too, and who wrote it meant the link.
    if (/\[\[|\]\(/.test(said) && found.some((place) => place.end > start + bodyOffset && place.start < to + bodyOffset)) continue
    add(start, to, { way: 'url', embed: false, angled: angled !== undefined })
  }
  return places.sort((a, b) => a.start - b.start)
}

/** Up to the value on a line of properties: `up: `, `  - `, `- of: `. */
const TO_VALUE = /^ *(?:- +)*(?:(?:"[^"]*"|'[^']*'|[^\s#'"-][^:]*?) *: +)?/

/** `author: "[[Frank]]"`. Without quotes that is a list in a list, and no link. */
function propertyPlaces(front: string): LinkPlace[] {
  const found: LinkPlace[] = []
  let property = ''
  let start = 0
  /** How far in the line is that a text of several lines belongs to, behind its `|` or `>`. */
  let above = -1
  for (const line of front.split('\n')) {
    const at = start
    start += line.length + 1
    const indent = line.search(/[^ ]/)
    // In such a text every sign is only itself.
    const isText = above !== -1 && (indent === -1 || indent > above)
    if (!isText) above = /(?::|^ *-|- -) +[|>][-+\d]*(?: +#.*)? *$/.test(line) ? indent : -1
    const key = isText ? null : /^(?:"([^"]+)"|'([^']+)'|([^\s#'"-][^:]*?)) *:(?= |$)/.exec(line)
    if (key) property = (key[1] ?? key[2] ?? key[3])!
    if (key && property === 'cover') {
      const [, before = '', quote = '', path = ''] = /^([^:]*: *)(["']?)(.*?)\2(?: +#.*)? *$/.exec(line) ?? []
      if (path !== '' && !path.includes('[[')) {
        const from = at + before.length + quote.length
        const place = { start: from, end: from + path.length }
        const rest = quote === '' ? { quote, plain: place } : { quote }
        if (isInternalUrl(path)) found.push({ ...place, way: 'cover', embed: true, property, ...rest })
        continue
      }
    }
    if (!line.includes('[[') || (!isText && line.trimStart().startsWith('#'))) continue
    const value = line.slice(line.indexOf(': ') === -1 ? 0 : line.indexOf(': ') + 2).trimStart().replace(/^(?:- +)+/, '')
    // `related: [[A]]` and `- [[A]]` are lists in lists.
    const isListed = !isText && value.startsWith('[')
    const [head] = TO_VALUE.exec(line)!
    const said = line.slice(head.length).replace(/ +#.*$/, '').trimEnd()
    const end = head.length + said.length
    // On a line with neither a name nor a `-` it goes on from the one before.
    const plain = head.trim() !== '' && isPlain(said) ? { start: at + head.length, end: at + end } : undefined
    const bare = plain ? { quote: '', plain } : { quote: said.startsWith('{') ? '{' : '' }
    let quote = ''
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i]!
      // `''` is a `'` in such quotes, and does not end them.
      if ((quote === '"' && c === '\\') || (quote === "'" && line.startsWith("''", i))) i += 1
      else if (quote !== '' && c === quote) quote = ''
      else if (quote === '' && !isText && (c === '"' || c === "'")) {
        let before = i - 1
        while (line[before] === ' ') before -= 1
        // Inside a word it is an apostrophe.
        if (before < 0 || ':-[,{'.includes(line[before]!)) quote = c
      } else if (line.startsWith('[[', i) && (quote !== '' || !isListed)) {
        const stop = line.slice(i + 2).search(/[[\]]/) + i + 2
        if (stop < i + 2 || !line.startsWith(']]', stop)) continue
        const isRemark = quote === '' && i > end
        const rest = isText || isRemark ? {} : quote === '' ? bare : { quote }
        found.push({ start: at + i + 2, end: at + stop, way: 'wiki', embed: line[i - 1] === '!', property, ...rest })
        i = stop + 1
      }
    }
  }
  return found
}
