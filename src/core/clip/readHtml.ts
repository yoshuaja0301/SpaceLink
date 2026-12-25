/**
 * SpaceLink — the HTML of a page as a small tree of names, text and a few
 * attributes. Nothing in it runs and nothing is asked of a website: there is no
 * document, only strings.
 *
 * Not `DOMParser`, which would do this in one line. Its rules for forgotten end
 * tags copy every open `<font a1><font a2>…` into every paragraph that follows,
 * so 4 kB of a hostile page keep Chromium busy for five seconds and 14 kB for
 * longer than anybody waits, and 20,000 elements inside each other take seconds
 * as well. A page can hand its text to the clipper without being asked, so that
 * would be a way to freeze the app. This goes over the text once.
 *
 * What a browser hands over (`innerHTML`, the clipboard) has every end tag in
 * its place. For a page somebody typed, the end tags that may be left out are
 * known here too; of the rest of the repairs, only that no text gets lost.
 */

export interface HtmlElement {
  /** Lower case. */
  tag: string
  attributes: ReadonlyMap<string, string>
  children: HtmlNode[]
}
export type HtmlNode = HtmlElement | string

export interface HtmlLimits {
  /** Elements that are read; at the first one more the reading ends. */
  elements: number
  /** What lies deeper loses its element, and its text goes to the one around it. */
  depth: number
}

const set = (names: string): ReadonlySet<string> => new Set(names.split(' '))

/** The attributes anybody asks for. Of a hostile page the rest is only weight. */
const KEPT = set(
  'href src alt title start colspan rowspan class style role hidden aria-hidden width height srcset data-src data-original ' +
    'data-lazy-src data-srcset data-lazy-srcset type checked aria-checked encoding display linethickness mathvariant accent accentunder ' +
    'id data-tag data-tex data-task data-callout data-callout-fold data-source',
)
const VOID = set('area base br col embed hr img input link meta param source track wbr')
/** What stands in these is no HTML, and nothing to read either. */
const RAW = set('script style textarea title xmp iframe noembed noframes')
/** An end tag, or a forgotten one, inside a cell means nothing outside of it. */
const WALLS = set('table td th caption button')
const TABLE_PARTS = set('table caption colgroup thead tbody tfoot tr td th')
/** A paragraph ends where one of these begins, whether or not it says so. */
const ENDS_PARAGRAPH = set(
  'address article aside blockquote center details dialog div dl fieldset figcaption figure footer form ' +
    'h1 h2 h3 h4 h5 h6 header hr main menu nav ol p pre section table ul',
)
/** What an element ends that was left open before it, and where the looking for one stops. */
const ENDS_OPEN = new Map<string, readonly [ends: string, within: ReadonlySet<string>]>([
  ['li', ['li', set('ul ol menu table')]],
  ['dt', ['dt dd', set('dl table')]],
  ['dd', ['dt dd', set('dl table')]],
  ['td', ['td th', set('tr table')]],
  ['th', ['td th', set('tr table')]],
  ['tr', ['tr caption', set('table')]],
  ['thead', ['thead tbody tfoot caption colgroup', set('table')]],
  ['tbody', ['thead tbody tfoot caption colgroup', set('table')]],
  ['tfoot', ['thead tbody tfoot caption colgroup', set('table')]],
])

/** Browsers stop nesting here too. It bounds what one end tag can cost. */
const MAX_OPEN = 512

interface Open {
  tag: string
  /** Where text and elements go; null inside something that is left out. */
  into: HtmlElement | null
  depth: number
  /** In an `svg` or `math`, where `<path/>` has no end tag. */
  foreign: boolean
}

/** One attribute; the name may be anything but a space, `/`, `>` and, after its first sign, `=`. */
const ATTRIBUTE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*)?))?/y
const TAG_END = /[\s/]*>/y
const TAG_NAME = /[a-z][^\s/>]*/iy
const MARKUP = /<[a-z/!?]/gi
const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map()

export function readHtml(
  html: string,
  leaveOut: ReadonlySet<string>,
  limits: HtmlLimits,
  /** Keep what is only kept from who listens, and menus. */
  isAllSeen = false,
): { root: HtmlElement; cut: boolean } {
  const decode = entityReader()
  const root: HtmlElement = { tag: '', attributes: NO_ATTRIBUTES, children: [] }
  const open: Open[] = [{ tag: '', into: root, depth: 0, foreign: false }]
  /** How many of a name are open, so that the end tag of nothing is not looked for. */
  const counts = new Map<string, number>()
  const count = (tag: string, by: 1 | -1): void => void counts.set(tag, (counts.get(tag) ?? 0) + by)
  let elements = 0
  let cut = false

  const text = (from: number, to: number): void => {
    if (to > from) open[open.length - 1]!.into?.children.push(decode(html.slice(from, to)))
  }

  /** Close the innermost open element of these names, and all in it; nothing when a wall is in between. */
  const close = (names: string, within: ReadonlySet<string>): void => {
    const wanted = names.split(' ').filter((tag) => counts.get(tag))
    if (wanted.length === 0) return
    for (let i = open.length - 1; i > 0; i -= 1) {
      if (wanted.includes(open[i]!.tag)) {
        for (const { tag } of open.splice(i)) count(tag, -1)
        return
      }
      if (within.has(open[i]!.tag)) return
    }
  }

  let pos = 0
  while (pos < html.length) {
    MARKUP.lastIndex = pos
    const at = MARKUP.exec(html)?.index ?? html.length
    text(pos, at)
    if (at === html.length) break

    if (html.startsWith('<!--', at)) {
      // `<!-->` is a whole comment.
      const end = html.indexOf('-->', at + 2)
      if (end === -1) break
      pos = end + 3
      continue
    }
    const isEnd = html[at + 1] === '/'
    TAG_NAME.lastIndex = at + (isEnd ? 2 : 1)
    const name = TAG_NAME.exec(html)?.[0]
    if (name === undefined) {
      // `<!doctype>`, `<?xml?>` and `</ >` are nothing to a reader.
      const end = html.indexOf('>', at)
      if (end === -1) break
      pos = end + 1
      continue
    }

    const tag = name.toLowerCase()
    let attributes = NO_ATTRIBUTES as Map<string, string>
    pos = TAG_NAME.lastIndex
    for (;;) {
      ATTRIBUTE.lastIndex = pos
      const found = ATTRIBUTE.exec(html)
      if (!found) break
      pos = ATTRIBUTE.lastIndex
      const key = (found[1] as string).toLowerCase()
      if (isEnd || !KEPT.has(key) || attributes.has(key)) continue
      if (attributes === NO_ATTRIBUTES) attributes = new Map()
      attributes.set(key, decode(found[2] ?? found[3] ?? found[4] ?? ''))
    }
    TAG_END.lastIndex = pos
    // A tag that never ends takes the rest of the page with it, as in a browser.
    if (!TAG_END.test(html)) break
    const closed = html[TAG_END.lastIndex - 2] === '/'
    pos = TAG_END.lastIndex

    if (isEnd) {
      if (tag === 'li') close(tag, LISTS)
      else if (tag === 'table') close(tag, NOTHING)
      else close(tag, TABLE_PARTS.has(tag) ? TABLE_ONLY : WALLS)
      continue
    }

    if (ENDS_PARAGRAPH.has(tag)) close('p', WALLS)
    const ends = ENDS_OPEN.get(tag)
    if (ends) close(ends[0], ends[1])
    else if (tag === 'a') close('a', NOT_INLINE)

    const parent = open[open.length - 1]!
    const foreign = parent.foreign || tag === 'svg' || tag === 'math'
    const isVoid = VOID.has(tag) || (foreign && closed)
    const isHidden = isUnseen(attributes, isAllSeen)
    let into: HtmlElement | null = null
    let depth = parent.depth
    if (parent.into && !leaveOut.has(tag) && !RAW.has(tag) && !isHidden) {
      if (elements === limits.elements) {
        cut = true
        break
      }
      elements += 1
      if (depth === limits.depth) {
        cut = true
        into = parent.into
        // Two paragraphs down there are still two words, not one.
        into.children.push(' ')
      } else {
        into = { tag, attributes, children: [] }
        depth += 1
        parent.into.children.push(into)
      }
    }
    if (isVoid) continue
    if (RAW.has(tag)) {
      const end = new RegExp(`</${tag}(?=[\\s/>])`, 'gi')
      end.lastIndex = pos
      const found = end.exec(html)
      if (!found) break
      pos = found.index
    }
    if (open.length < MAX_OPEN) {
      open.push({ tag, into, depth, foreign })
      count(tag, 1)
    }
  }
  return { root, cut }
}

/** Nobody sees it, or it is a menu by another name. Mails begin with words that only a list of mails shows. */
const isUnseen = (attributes: ReadonlyMap<string, string>, isAllSeen: boolean): boolean =>
  attributes.has('hidden') ||
  (!isAllSeen && (attributes.get('aria-hidden')?.toLowerCase() === 'true' || attributes.get('role')?.toLowerCase() === 'navigation')) ||
  /(?:^|;)\s*display\s*:\s*none\s*(?:!|;|$)/i.test(attributes.get('style') ?? '')

const NOTHING: ReadonlySet<string> = new Set()
const TABLE_ONLY = set('table')
const LISTS = set('ul ol menu table')
/** A link that was never closed ends at the next one, unless blocks have begun in it. */
const NOT_INLINE = new Set([...WALLS, ...ENDS_PARAGRAPH, 'li', 'dt', 'dd', 'tr'])

/* ------------------------------------------------------------------ *
 * &names;
 * ------------------------------------------------------------------ */

const ENTITY = /&(?:#x[0-9a-f]{1,7}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi
/** All that `innerHTML` writes. */
const COMMON: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&nbsp;': '\u00a0',
}
/** More different ones than a language has letters are not there to be read. */
const MAX_NAMES = 500

/** Turns `&eacute;` into its letter. The browser knows the 2,000 names, so it is asked for each once. */
function entityReader(): (text: string) => string {
  const known = new Map(Object.entries(COMMON))
  const look = (entity: string): string => {
    const before = known.get(entity)
    if (before !== undefined) return before
    const code = /^&#(x?)([0-9a-f]+);$/i.exec(entity)
    const number = code ? parseInt(code[2]!, code[1] ? 16 : 10) : 0
    // `&#146;` means a sign of an old Windows alphabet, which the browser knows as well.
    if (number >= 160 && number <= 0x10ffff && (number < 0xd800 || number > 0xdfff)) return String.fromCodePoint(number)
    if (number >= 32 && number < 127) return String.fromCodePoint(number)
    if (known.size > MAX_NAMES || typeof DOMParser === 'undefined') return entity
    const sign = new DOMParser().parseFromString(`<body>${entity}`, 'text/html').body.textContent ?? ''
    known.set(entity, sign)
    return sign
  }
  return (text) => (text.includes('&') ? text.replace(ENTITY, look) : text)
}
