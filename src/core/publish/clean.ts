/**
 * SpaceLink — a drawn note, made anew for people who may not see the vault.
 *
 * What the reading view draws carries much that nobody sees: the path of every
 * note it links to, the source of every checkbox, ids made of what was typed.
 * So nothing is taken away here. A new page is built, and only what stands on
 * the lists below comes over; forgetting something can only make it plainer.
 */
import type { NotePath } from '../../types'
import { slugifyHeading } from '../markdown/parse'
import { taskStateOf } from '../markdown/taskStates'
import { isFileName } from './inspect'
import { freeNames } from './names'
import { MATHML } from './math'

/** Where a link or a picture leads, as the page has to say it; null when that is not part of the website. */
export interface Places {
  /** The note the page is made of. */
  path: NotePath
  /** `target` is as it was typed, in the note `owner`: another one than `path` in an embed. */
  link(target: string, owner: NotePath): string | null
  /** Whether `target` is anything in the vault, published or not. */
  isThere(target: string, owner: NotePath): boolean
  file(target: string, owner: NotePath): string | null
  /** The note that `![[target]]` shows. */
  owner(target: string, owner: NotePath): NotePath | null
  /** The address of a link to another website, or null for one that is not to be followed. */
  web(address: string): string | null
  /** Finds every address in a text that leads into the app, and so names a note of the vault, or a folder. */
  inApp: RegExp
  /** The formula drawn without a script or a font, or null when it cannot be. */
  math(tex: string, isDisplay: boolean, document: Document): Element | null
  /** The diagram as a picture, or when it cannot be one its text, without what names a private note. */
  diagram(text: string, owner: NotePath, document: Document): Element | string
  /** Said once for each place where something was left out. */
  leftOut(what: 'table' | 'canvas'): void
  /** Stands for the words of a link that leads nowhere on this website; null keeps them. */
  instead: string | null
  /** A title typed in the note `owner`, without the links in it. */
  title(text: string, owner: NotePath): string
  /** The words for a part of the published note `target`: a heading that names a private note says less on its page than in the note. */
  heading(typed: string, target: string, owner: NotePath): string
  /** The last look at all that the page says, before the ids are made of it. */
  sweep(content: DocumentFragment): void
}

export interface CleanPage {
  content: DocumentFragment
  /** The first heading that is one of the note itself, or ''. */
  heading: string
  /** What the ids of the reading view became. */
  anchors: Map<string, string>
  /** What each heading says here, by its new id. */
  texts: Map<string, string>
}

const set = (names: string): ReadonlySet<string> => new Set(names.split(' '))

const ELEMENTS = set(
  'h1 h2 h3 h4 h5 h6 p br hr ul ol li dl dt dd blockquote pre code em strong del mark sup sub a img audio video ' +
    'figure figcaption table caption thead tbody tr th td div span details summary input',
)
/** The same thing under another name. */
const RENAMED: Record<string, string> = { b: 'strong', i: 'em', s: 'del', strike: 'del', section: 'div', tfoot: 'tbody' }

const ATTRIBUTES: Record<string, ReadonlySet<string>> = {
  ol: set('start'),
  th: set('colspan rowspan align'),
  td: set('colspan rowspan align'),
  details: set('open'),
  img: set('width height'),
  video: set('width height'),
}
/** Nobody can hide a sentence in these. */
const PLAIN_VALUE = /^(?:\d{1,5}|left|right|center|justify)?$/

const CLASSES = set(
  'callout callout-title callout-body embed embed-title embed-body tag footnote-ref footnotes footnotes-list ' +
    'footnotes-sep footnote-item footnote-backref code-block task-list task-item task-checkbox math-block',
)
/** The words of code. By name: a class of another could say what nobody sees. */
const CODE_CLASSES = set(
  'tok-comment tok-keyword tok-string tok-number tok-function tok-type tok-property tok-tag tok-operator tok-meta tok-inserted tok-deleted',
)

/** Goes with all that is in it: nobody saw it in the note either, or it only makes sense there. */
const UNSEEN = set(
  'script style template title head meta link noscript iframe object embed textarea select option datalist desc ' +
    'metadata annotation annotation-xml param canvas meter progress rp mphantom',
)
/** The parts of a formula, typed as HTML, that hold text. What stands beside them is not drawn. */
const MATH_TEXT = set('mi mn mo ms mtext')

/** What a website would be asked for by itself. */
const isElsewhere = (address: string): boolean => /^\s*(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(address)

const TYPED_LINK = /!?\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g
/** An address with brackets in it, `inside` each other so many times: `Plan_(old).md`. */
const bracketed = (inside: number): string => {
  const signs = String.raw`(?:[^\s()\\]|\\\S)*`
  return inside === 0 ? signs : String.raw`${signs}(?:\(${bracketed(inside - 1)}\)${signs})*`
}
/** `[words](address "title")`, or its second half: a `|` in it ends the cell of a table. */
const TYPED_ADDRESS = new RegExp(
  String.raw`(?:!?\[([^[\]\n]*))?\]\(\s*(?:<([^<>\n]+)>|(?!<)(?=[^\s)])(${bracketed(3)}))` +
    String.raw`(?:\s+(?:"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\((?:[^()\\]|\\[^])*\)))?\s*\)`,
  'g',
)
/** `[label]: address "title"` on a line of its own, and where one of them is used: `[words][label]`, `[label][]`. Only `[1]` can be a number of a list. */
const DEFINITION =
  /(^|\n)[ \t>]*\[((?:[^[\]\\\n]|\\[^\n])+)\]:[ \t]*(?:\n[ \t]*)?(?:<([^<>\n]+)>|([^\s<]\S*))(?:[ \t]*(?:\n[ \t]*)?(?:"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\((?:[^()\\]|\\[^])*\)))?[ \t]*(?=\n|$)/g
const LABELLED = /!?\[([^[\]\n]*)\]\[([^[\]\n]*)\](?![(:])/g
/** The first half of a link, in such a cell or before a tag. */
const HALF_LINK = /!?\[\[([^[\]|\n]+)$/

/** `[[Work\\Plan]]` leads to the same note as with a `/`. */
const lastPart = (path: string): string => path.replace(/^.*[/\\]/s, '').replace(/\.md$/i, '')

/**
 * Words that may hold a link as it is typed: the title of a page, of an embed.
 * `[[Work/Plan|the plan]]` becomes `the plan`, and `[[Work/Plan]]` only `Plan`,
 * unless `instead` has other words for that link.
 */
export function withoutLinks(text: string, instead?: (target: string) => string | null): string {
  return text
    .replace(/!?\[\[([^[\]|]*)(?:\|([^[\]]*))?\]\]/g, (_, target: string, words?: string) =>
      (instead?.(target.trim()) ?? words ?? lastPart(target.replace(/#.*/, ''))).trim(),
    )
    .replace(/\s+/g, ' ')
    .trim()
}

/** What has to be known of a link to say what becomes of its words. */
export interface LinkPlaces {
  /** Whether it leads to a part of the website. One that does not is counted. */
  isPart(target: string): boolean
  isThere(target: string): boolean
  instead: string | null
}

const unescaped = (address: string): string => address.replace(/\\([!-/:-@[-`{-~])/g, '$1')

/** Text with links in it as Markdown writes them: each becomes its words, unless it leads to another website. */
export function withoutAddresses(text: string, { isPart, isThere, instead }: LinkPlaces): string {
  const wordsOf = (target: string, words: string): string => (isPart(target) ? words : (instead ?? words))
  const said = text.replace(TYPED_ADDRESS, (typed, words: string | undefined, quoted: string | undefined, bare: string | undefined) => {
    const address = unescaped(quoted ?? bare ?? '')
    if (address.startsWith('#') || isElsewhere(address)) return typed
    const target = decoded(address)
    // `f[0](x)` is no link when there is no `x`.
    return /[/\\]/.test(target) || isThere(target) ? wordsOf(target, words ?? '') : typed
  })
  if (!said.includes(']:')) return said
  const labels = new Map<string, string>()
  const key = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase()
  const used = new Set(Array.from(said.matchAll(LABELLED), ([, words, label]) => key(label || words!)))
  const left = said.replace(DEFINITION, (typed, before: string, label: string, quoted?: string, bare?: string) => {
    const address = unescaped(quoted ?? bare ?? '')
    if (label.startsWith('^') || address.startsWith('#') || isElsewhere(address)) return typed
    const target = decoded(address)
    // `[Ada]: Home.md` can be a list of who reads what. A label that a link has leaves no doubt.
    if (!used.has(key(label)) || !(/\.md(?:[#?]|$)|^\.{1,2}[/\\]/i.test(target) || isThere(target))) return typed
    if (!labels.has(key(label))) labels.set(key(label), target)
    return before
  })
  if (labels.size === 0) return said
  return left.replace(LABELLED, (typed, words: string, label: string) => {
    const target = labels.get(key(label || words))
    return target === undefined ? typed : wordsOf(target, words)
  })
}

interface Step {
  node: Node
  into: Node
  owner: NotePath
  /** In a link another one cannot stand, and in an embed a heading is not that of the page. */
  inLink: boolean
  inEmbed: boolean
}

export function cleanPage(source: Document, places: Places): CleanPage {
  const page = source.implementation.createHTMLDocument('')
  const content = page.createDocumentFragment()
  const headings: Element[] = []
  const ids: [old: string, element: Element][] = []
  const jumps: [old: string, element: Element][] = []
  let first: Element | null = null

  const make = (tag: string, className = '', words = ''): HTMLElement => {
    const element = page.createElement(tag)
    if (className) element.className = className
    if (words) element.textContent = words
    return element
  }
  const note = (words: string): HTMLElement => make('span', 'left-out', `(${words} is not part of this website)`)
  /** Words, without the addresses of the app in them. */
  const say = (into: Node, words: string): void => {
    words.split(places.inApp).forEach((part, index) => {
      if (index > 0) into.appendChild(note('This link'))
      if (part) into.appendChild(page.createTextNode(part))
    })
  }
  /** A link inside HTML stays as it was typed in the reading view, and says where the note lies. `words`: only half of it is there. */
  const typedLink = (typed: string, target: string, owner: NotePath, words?: string): string => {
    const isPublished = places.link(target, owner) !== null
    // Perhaps about how links are typed: `[[Name]]`.
    if (!isPublished && !/[/\\]/.test(target) && !places.isThere(target, owner)) return typed
    if (words !== undefined) return isPublished ? words : (places.instead ?? words)
    return withoutLinks(typed, () => (isPublished ? null : places.instead)) || target
  }
  const typedLinks = (text: string, owner: NotePath): string =>
    withoutAddresses(
      text.replace(TYPED_LINK, (typed, target: string) => typedLink(typed, target.replace(/\\$/, '').trim(), owner)),
      {
        isPart: (target) => places.link(target, owner) !== null,
        isThere: (target) => places.isThere(target, owner),
        instead: places.instead,
      },
    ).replace(HALF_LINK, (typed, target: string) => typedLink(typed, target.trim(), owner, lastPart(target.replace(/#.*/, '').trim())))
  /** `![[Garden/Beds#Soil]]` is called `Garden/Beds > Soil`. `shown` is the note it shows. */
  const embedTitle = (words: string, target: string, shown: NotePath): string => {
    const short = words.startsWith(target) ? lastPart(target) + words.slice(target.length) : words
    const at = short.indexOf(' > ')
    return places.title(at === -1 ? short : `${short.slice(0, at)} > ${places.heading(short.slice(at + 3), '', shown)}`, shown)
  }
  /** The same where only text can stand, as in the words for a picture. */
  const plain = (words: string): string => words.replace(places.inApp, '').trim()

  // Steps on a list and not calls in each other: HTML in a note can be nested without end.
  const steps: Step[] = []
  const goOn = (nodes: Iterable<Node>, step: Omit<Step, 'node'>): void => {
    for (const node of [...nodes].reverse()) steps.push({ ...step, node })
  }
  goOn(source.body.childNodes, { into: content, owner: places.path, inLink: false, inEmbed: false })

  while (steps.length > 0) {
    const step = steps.pop() as Step
    const { node, into, owner, inLink } = step
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? ''
      const { parentElement: around } = node
      if (around?.namespaceURI === MATHML && !MATH_TEXT.has(around.localName)) continue
      if (around?.closest('code')) into.appendChild(page.createTextNode(text))
      else say(into, typedLinks(text, owner))
      continue
    }
    if (node.nodeType !== 1) continue
    const element = node as Element
    const name = element.localName.toLowerCase()
    const has = (className: string): boolean => element.classList.contains(className)
    if (UNSEEN.has(name) || has('heading-anchor') || isHidden(element) || isRemark(element)) continue
    // Too much of a drawing can be out of sight, or on top of something, to tell what its reader sees.
    if (name === 'svg') {
      into.appendChild(note('This drawing'))
      continue
    }

    /** Add `made`, and what stood in the element inside of it. */
    const put = (made: HTMLElement, more: Partial<Step> = {}): void => {
      into.appendChild(made)
      goOn(element.childNodes, { ...step, ...more, into: made })
    }
    const pass = (): void => goOn(element.childNodes, step)

    if (has('math')) {
      const isDisplay = element.hasAttribute('data-display')
      const tex = element.textContent ?? ''
      into.appendChild(places.math(tex, isDisplay, page) ?? make('code', '', withoutTexRemarks(tex)))
    } else if (has('embed-missing') && element.hasAttribute('data-src')) {
      // For the person who makes the website, as below.
      places.file(element.getAttribute('data-src')!, owner)
      into.appendChild(note('This picture'))
    } else if (has('embed-missing')) {
      const target = targetOf(element.textContent ?? '')
      // Not for the answer: the person who makes the website wants to know of it.
      places.link(target, owner)
      into.appendChild(note(isFileName(target) ? 'This file' : 'This note'))
    } else if (has('live-embed')) {
      const kind = element.getAttribute('data-kind')
      if (kind === 'base' || kind === 'canvas') {
        places.leftOut(kind === 'base' ? 'table' : 'canvas')
        into.appendChild(note(kind === 'base' ? 'A table that' : 'A canvas that'))
        continue
      }
      const target = element.getAttribute('data-path') ?? ''
      const href = places.file(target, owner)
      const words = lastPart((element.textContent ?? '').trim() || target)
      if (href === null) into.appendChild(note('This file'))
      else if (kind === 'audio' || kind === 'video') into.appendChild(player(make(kind), href))
      else into.appendChild(link(make('a', '', words), href))
    } else if (has('embed-cycle')) {
      // The words in it are about the app. The note has a page of its own.
      const target = element.getAttribute('data-href') ?? ''
      const words = embedTitle(element.querySelector('.embed-title')?.textContent ?? '', target, places.owner(target, owner) ?? owner)
      const href = inLink ? null : places.link(target, owner)
      into.appendChild(href === null ? make('span', '', words) : link(make('a', '', words), href))
    } else if (has('embed')) {
      put(make('div', 'embed'), {
        owner: places.owner(element.getAttribute('data-href') ?? '', owner) ?? owner,
        inEmbed: true,
      })
    } else if (has('embed-title')) {
      // `owner` is the note it shows by now.
      const target = element.parentElement?.getAttribute('data-href') ?? ''
      into.appendChild(make('div', 'embed-title', embedTitle(element.textContent ?? '', target, owner)))
    } else if (name === 'a') {
      if (has('tag')) put(make('span', 'tag'))
      else if (inLink) pass()
      else drawLink(element as HTMLAnchorElement, step, put, pass)
    } else if (name === 'img') {
      const picture = drawPicture(element, step)
      if (picture) into.appendChild(picture)
    } else if (name === 'audio' || name === 'video') {
      const src = element.getAttribute('src') ?? element.querySelector('source[src]')?.getAttribute('src') ?? ''
      const words = name === 'audio' ? 'Sound' : 'Film'
      if (isElsewhere(src)) into.appendChild(elsewhere(src, words, inLink))
      else {
        const href = src === '' ? null : places.file(decoded(src), owner)
        into.appendChild(href === null ? note('This file') : player(make(name), href))
      }
    } else if (name === 'input') {
      if (element.getAttribute('type')?.toLowerCase() !== 'checkbox') continue
      // One of the other states: its sign, and what it means for who hears it.
      const sign = element.getAttribute('data-task')
      const state = sign === null ? null : taskStateOf(sign)
      if (state) {
        const shown = make('span', 'task-sign', state.sign)
        shown.setAttribute('role', 'img')
        shown.setAttribute('aria-label', state.name)
        into.appendChild(shown)
        continue
      }
      const box = make('input', 'task-checkbox')
      box.setAttribute('type', 'checkbox')
      box.setAttribute('disabled', '')
      if (element.hasAttribute('checked')) box.setAttribute('checked', '')
      box.setAttribute('aria-label', taskStateOf(element.hasAttribute('checked') ? 'x' : ' ')!.name)
      into.appendChild(box)
    } else if (name === 'pre' && element.getAttribute('data-lang') === 'mermaid') {
      const drawn = places.diagram(element.textContent ?? '', owner, page)
      const made = typeof drawn === 'string' ? make('pre', 'code-block') : drawn
      if (typeof drawn === 'string') made.appendChild(make('code', '', withoutDiagramRemarks(drawn)))
      into.appendChild(made)
      if (element.id) ids.push([element.id, made])
    } else {
      const tag = Object.hasOwn(RENAMED, name) ? RENAMED[name]! : name
      if (!ELEMENTS.has(tag)) {
        pass()
        continue
      }
      const made = make(tag)
      put(made)
      if (/^h[1-6]$/.test(tag)) {
        headings.push(made)
        if (tag === 'h1' && !step.inEmbed) first ??= made
      }
      const classes = [...element.classList].filter((one) => CLASSES.has(one) || (tag === 'span' && CODE_CLASSES.has(one)))
      if (classes.length > 0) made.className = classes.join(' ')
      for (const attribute of ATTRIBUTES[tag] ?? []) {
        const value = element.getAttribute(attribute)
        if (value !== null && PLAIN_VALUE.test(value)) made.setAttribute(attribute, value)
      }
      const direction = element.getAttribute('dir') ?? ''
      if (/^(?:ltr|rtl|auto)$/.test(direction)) made.setAttribute('dir', direction)
      // How Markdown says which side a column keeps to. The policy of a page allows no `style`.
      const side = tag === 'td' || tag === 'th' ? /^text-align:(left|right|center)$/.exec(element.getAttribute('style') ?? '') : null
      if (side) made.setAttribute('align', side[1]!)
      if (element.id) ids.push([element.id, made])
    }
  }

  function drawLink(
    element: HTMLAnchorElement,
    { owner, into }: Step,
    put: (made: HTMLElement, more: Partial<Step>) => void,
    pass: () => void,
  ): void {
    const inside: Partial<Step> = { inLink: true }
    const href = element.getAttribute('href') ?? ''
    // `<a href="Beds.md">`, typed as HTML, is no link in the reading view, but whoever typed it meant one.
    const isTyped = !element.hasAttribute('data-href') && !element.hasAttribute('data-app') && /^[^#?]/.test(href) && !isElsewhere(href)
    const target = isTyped ? decoded(href) : element.getAttribute('data-href')
    if (target === null) {
      const jump = /^#(.+)/.exec(href)?.[1]
      if (jump === undefined || element.hasAttribute('data-app')) {
        const address = element.hasAttribute('data-app') ? null : places.web(href)
        // An address of the app, standing there as it was pasted. The reading view shows `%20` in it as a space.
        if (address === null && (element.textContent ?? '').trim().search(places.inApp) === 0) into.appendChild(note('This link'))
        else if (address === null) pass()
        else put(elsewhereLink(make('a'), address), inside)
        return
      }
      const made = make('a', CLASSES.has(element.className) ? element.className : '')
      if (element.id) ids.push([element.id, made])
      jumps.push([decoded(jump), made])
      put(made, inside)
      return
    }

    const [heading, block] = [element.getAttribute('data-heading'), element.getAttribute('data-block')]
    const to = places.link(target + (heading ? `#${heading}` : block ? `#^${block}` : ''), owner)
    // `[[Work/Plan]]` without words of its own shows where the note lies.
    const words = (element.textContent ?? '').trim()
    const [path, part] = [target.replace(/#.*/, ''), heading ? ` > ${heading}` : '']
    const isPlain = words === '' || [target, target + part, path, path.replace(/\.md$/i, '')].includes(words)
    if (to === null) {
      if (places.instead !== null) into.appendChild(make('span', 'left-out', places.instead))
      else if (isPlain) say(into, lastPart(path))
      else pass()
    } else if (isPlain) {
      const shown = heading && words.endsWith(part) ? ` > ${places.heading(heading, target, owner)}` : ''
      into.appendChild(link(make('a', '', lastPart(path) + shown), to))
    } else if (heading && words === heading) {
      into.appendChild(link(make('a', '', places.heading(heading, target, owner)), to))
    } else {
      put(link(make('a'), to), inside)
    }
  }

  function drawPicture(element: Element, { owner, inLink }: Step): Node | null {
    const src = element.getAttribute('src') ?? ''
    const alt = plain(element.getAttribute('alt') ?? '')
    if (/^\s*data:/i.test(src)) return alt ? page.createTextNode(alt) : null
    if (isElsewhere(src)) return elsewhere(src, alt || 'Picture', inLink)
    const href = src === '' ? null : places.file(decoded(src), owner)
    if (href === null) return note('This picture')
    const picture = make('img')
    picture.setAttribute('src', href)
    // Without words of its own, the reading view gives it the name of the file, with its folder.
    const isName = element.classList.contains('embed-image') && lastPart(decoded(src)) === lastPart(alt)
    picture.setAttribute('alt', isName ? lastPart(alt) : alt)
    for (const name of ATTRIBUTES.img!) {
      const value = element.getAttribute(name)
      if (value && /^\d{1,5}$/.test(value)) picture.setAttribute(name, value)
    }
    return picture
  }

  /** A published page asks nobody but its own server, so what lies elsewhere is only linked. */
  function elsewhere(src: string, words: string, inLink: boolean): Node {
    const address = inLink ? null : places.web(src)
    return address === null ? page.createTextNode(words) : elsewhereLink(make('a', '', words), address)
  }

  places.sweep(content)

  const anchors = new Map<string, string>()
  // `text` is the id of the part of the page that all of this stands in.
  const free = freeNames('text')
  // The ids of the reading view are made of what was typed: a link in a heading,
  // and a remark that nobody sees. These are made of what the page says.
  for (const heading of headings) heading.id = free(`h-${slugifyHeading(heading.textContent ?? '')}`)
  let count = 0
  for (const [old, element] of ids) {
    element.id ||= free(`p-${(count += 1)}`)
    if (!anchors.has(old)) anchors.set(old, element.id)
  }
  for (const [old, element] of jumps) {
    const to = anchors.get(old)
    if (to === undefined) element.replaceWith(...element.childNodes)
    else element.setAttribute('href', `#${encodeURIComponent(to)}`)
  }
  const texts = new Map(headings.map(({ id, textContent }) => [id, withoutLinks(textContent ?? '')]))
  return { content, heading: withoutLinks((first as Element | null)?.textContent ?? ''), anchors, texts }
}

function link(made: HTMLElement, href: string): HTMLElement {
  made.setAttribute('href', href)
  return made
}

/** The other website does not learn which page the visitor came from. */
function elsewhereLink(made: HTMLElement, href: string): HTMLElement {
  made.setAttribute('rel', 'noreferrer')
  return link(made, href)
}

function player(made: HTMLElement, src: string): HTMLElement {
  made.setAttribute('controls', '')
  made.setAttribute('src', src)
  return made
}

/** The comments that people and AIs leave in a note: `> [!comment] name, time`. */
const isRemark = (element: Element): boolean =>
  /^\s*comment\s*(?:$|\|)/i.test(element.getAttribute('data-callout') ?? '')

const NONE = /^0+(?:\.0*)?(?![\d.])/
const SET = /^(?!none$)./
/** Ways to put text out of sight, as the browser writes a style that it has read. */
const HIDES: readonly [property: string, value: RegExp][] = [
  ['display', /^none$/],
  ['visibility', /^(?:hidden|collapse)$/],
  ['content-visibility', /^hidden$/],
  ['opacity', /^-|^0+(?:\.0*)?%?$/],
  ['font-size', NONE],
  ['color', /^transparent$|^rgba\(.*, *0(?:\.0*)?\)$|\/ *0(?:\.0*)?%?\)$/],
  ['width', NONE],
  ['height', NONE],
  ['max-width', NONE],
  ['max-height', NONE],
  ['text-indent', /^-/],
  ['clip', /^rect/],
  ['clip-path', SET],
  ['transform', SET],
  ['scale', SET],
  ['translate', SET],
  ['filter', SET],
  ['position', /^(?:absolute|fixed)$/],
]

/**
 * What HTML in a note hides from its reader would be there for everybody on the
 * page, which takes no `style` over. So whatever may be out of sight stays out.
 */
function isHidden(element: Element): boolean {
  if (element.hasAttribute('hidden') || element.hasAttribute('popover')) return true
  if (element.localName === 'dialog' && !element.hasAttribute('open')) return true
  const written = element.getAttribute('style')
  if (written === null) return false
  // Said twice, the last one counts, but nobody writes so without a reason.
  if (/(?:^|;)\s*display\s*:\s*none/i.test(written)) return true
  const { style } = element as HTMLElement
  return HIDES.some(([property, value]) => value.test(style?.getPropertyValue(property).trim() ?? ''))
}

const targetOf = (raw: string): string => /^!?\[\[([^\]|]*)/.exec(raw.trim())?.[1]?.trim() ?? ''

export function decoded(address: string): string {
  try {
    return decodeURIComponent(address)
  } catch {
    return address
  }
}

/** `%` begins a remark in TeX, which nobody sees when the formula is drawn. */
const withoutTexRemarks = (tex: string): string => tex.replace(/(?<!\\)((?:\\\\)*)%[^\n]*/g, '$1').trim()

/** A line that begins with `%%` is a remark in a diagram. `%%{init: …}%%` is about its looks. */
export const withoutDiagramRemarks = (text: string): string => text.replace(/^[ \t]*%%(?!\{).*\n?/gm, '')
