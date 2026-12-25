/**
 * SpaceLink — diagrams in the reading view.
 *
 * `diagramHtml` answers at once: with the picture when there is one, else with
 * what was there before, or the source. The drawing happens in a worker, and
 * `partReady` says when to ask again. What Mermaid writes never goes into the
 * page: `cleanDiagram` makes a picture of it, and that is shown as an `<img>`,
 * in which nothing runs and which asks nobody for anything.
 */
import { partReady } from '../markdown/ready'
import { cleanDiagram } from './clean'
import type { CleanDiagram } from './clean'
import type { Order } from './draw'
import type { Look } from './look'
import { DARK, keyOf, LIGHT, lookNow } from './look'
import type { NamedLink } from './names'
import { withNames } from './names'
import { draw, isDrawing } from './studio'
import type { Drawing } from './studio'

export interface Picture extends Omit<CleanDiagram, 'title' | 'names'> {
  /** For who cannot see it. */
  alt: string
}
type Problem = Exclude<Drawing, { svg: string }>

interface Entry {
  text: string
  from: string
  look: string
  /** When it was asked for, first and last, as a count of all that is asked. */
  first: number
  last: number
  /** The time of the last one. */
  asked: number
  src?: string
  picture?: Picture
  problem?: Problem
  /** What was shown before a change that it may have come from. */
  before?: Entry
}

/** What was drawn lately. A picture has some 20 kB. */
const entries = new Map<string, Entry>()
/** Of those that no page shows any more. A page asks for all of its own whenever it is drawn, and may have more. */
const MOST = 200
/** In milliseconds. Every page is drawn again when a diagram is there, so what nobody asked for in this time is on none. */
const UNWANTED = 5000
/** Pages are drawn anew at most so often while more diagrams are to come. */
const TOGETHER = 150
let count = 0

export interface Asked {
  text: string
  /** The path of the note, to know what was there before. */
  from: string
  /** The attribute with the id of a `^block-id`, or ''. */
  id: string
  /** The source as the reading view shows it. */
  source: string
  link(link: NamedLink): string
}

/** Null while there is nothing but the source to show. */
export function diagramHtml({ text, from, id, source, link }: Asked): string | null {
  const { text: shown, links } = withNames(text)
  const entry = entryFor(shown, from, look())
  if (!entry) return null
  // Said once more under the picture of before, so that nobody takes it for that of the text.
  const { problem } = entry
  if (problem && entry.before && entry.before.look !== entry.look) entry.before = inColoursOf(entry, entry.before)
  const drawn = entry.picture ? entry : entry.before
  if (!drawn && !problem) return null
  const words = problem ? `<p class="diagram-problem">${escaped(sentenceOf(problem, drawn !== undefined))}</p>` : ''
  if (!drawn) return `<div class="diagram has-problem"${id}>${words}${source}</div>\n`
  const { src = '', picture } = drawn as Required<Entry>
  const { width, height, alt } = picture
  const all = [...links, ...picture.links.filter((name) => !links.some(({ words }) => words === name)).map((name) => ({ target: name, words: name }))]
  const list = all.length > 0 && !problem ? `<ul class="diagram-links">${all.map((one) => `<li>${link(one)}</li>`).join('')}</ul>` : ''
  return (
    // For who copies the page. As in an address, for "-->" in an attribute is taken out when the page is cleaned.
    `<figure class="diagram"${id} data-source="${encodeURIComponent(text.replace(/[\ud800-\udfff]/gu, ''))}"><div class="diagram-frame${width > 800 ? ' is-very-wide' : width > 560 ? ' is-wide' : ''}">` +
    `<img class="diagram-picture" src="${src}" alt="${escaped(alt)}" width="${width}" height="${height}"></div>` +
    `${words}${list}<details class="diagram-source"${problem ? ' open' : ''}><summary>Show source</summary>${source}</details></figure>\n`
  )
}

function sentenceOf({ problem, words, ...rest }: Problem, isOld: boolean): string {
  if (problem !== 'mistake') return words
  const line = 'line' in rest && rest.line ? ` in line ${rest.line}` : ''
  return `There is a mistake${line}: ${words.replace(/[.\s]*$/, '.')}${isOld ? ' The picture is from before it.' : ''}`
}

function entryFor(text: string, from: string, look: Look): Entry | null {
  if (typeof Worker === 'undefined') return null
  const name = keyOf(look)
  const key = `${name}\n${text}`
  count += 1
  let entry = entries.get(key)
  if (!entry) {
    entry = { text, from, look: name, first: count, last: count, asked: Date.now() }
    entry.before = before(entry)
    void make(entry, key, { text, look })
  }
  entry.last = count
  entry.asked = Date.now()
  entry.from = from
  entries.delete(key)
  entries.set(key, entry)
  if (entries.size > MOST) clearing ??= setTimeout(clear, 2 * UNWANTED)
  return entry
}

let clearing: ReturnType<typeof setTimeout> | null = null

/** Never while a page is drawn: with more diagrams than there is room for, each would throw out the next one it asks for. */
function clear(): void {
  clearing = null
  const last = Math.max(...[...entries.values()].map(({ asked }) => asked))
  for (const [key, entry] of entries) {
    if (entries.size <= MOST) return
    if (entry.asked > last - UNWANTED || !(entry.picture || entry.problem)) continue
    entries.delete(key)
    if (entry.src) paper.delete(entry.src)
  }
}

let telling: ReturnType<typeof setTimeout> | null = null
let told = 0

/** The first one is shown at once, and so is the last. */
function tell(): void {
  if (telling !== null) return
  const now = (): void => {
    telling = null
    told = Date.now()
    partReady()
  }
  const wait = isDrawing() ? told + TOGETHER - Date.now() : 0
  if (wait <= 0) now()
  else telling = setTimeout(now, wait)
}

async function make(entry: Entry, key: string, order: Order): Promise<void> {
  const drawing = await draw(order, false, () => Date.now() - entry.asked < UNWANTED)
  if (drawing === null) {
    // Its note was left. Should a page still want it, it asks again.
    if (entries.get(key) === entry) entries.delete(key)
    tell()
    return
  }
  // By now all of the page has asked, so what still stands in the note is known.
  entry.before = before(entry)
  if ('svg' in drawing) {
    const picture = pictureOf(drawing)
    if (picture) {
      entry.picture = picture
      entry.src = addressOf(picture.svg)
      entry.before = undefined
    } else entry.problem = { problem: 'kind', words: 'This diagram cannot be drawn here.' }
  } else entry.problem = drawing
  if (drawing && 'problem' in drawing && drawing.problem === 'gone') forget(entry)
  // Paper is white, and no time to draw is left when somebody prints.
  else if (entry.picture && order.look.isDark) void forPaper(entry, order.text)
  tell()
}

/** What could not be fetched is asked for again, when the line is back or a while later. */
function forget(entry: Entry): void {
  const again = (): void => {
    clearTimeout(timer)
    removeEventListener('online', again)
    for (const [key, one] of entries) if (one === entry) entries.delete(key)
    partReady()
  }
  const timer = setTimeout(again, 30_000)
  addEventListener('online', again)
}

export function pictureOf({ svg, kind }: Extract<Drawing, { svg: string }>): Picture | null {
  const clean = cleanDiagram(svg)
  if (!clean) return null
  const { title, names, ...rest } = clean
  // Numbers beside an axis say nothing by themselves.
  const words = names.filter((name) => /\p{L}/u.test(name))
  const said = words.slice(0, 12).join(', ') + (words.length > 12 ? ` and ${words.length - 12} more` : '')
  return { ...rest, alt: title || (said ? `${kind}: ${said}` : kind) }
}

/**
 * What this text was before a key was pressed: the most alike of the texts of
 * the same note that are not in it any more, or the same in other colours.
 */
function before(entry: Entry): Entry | undefined {
  let best: Entry | undefined
  let most = 0.7
  for (const one of entries.values()) {
    if (one === entry || one.last >= entry.first) continue
    const found = one.picture ? one : one.before
    if (!found?.picture) continue
    const alike = one.text === entry.text ? 2 : one.from === entry.from && one.look === entry.look ? likeness(one.text, entry.text) : 0
    if (alike >= most) [best, most] = [found, alike]
  }
  return best
}

/** The picture from before a mistake in the colours of now, when it is there. */
function inColoursOf(entry: Entry, old: Entry): Entry {
  const again = entryFor(old.text, entry.from, look())
  return again?.picture ? again : old
}

/** How much of the longer text stands in the other too, before and behind the place that differs. */
function likeness(a: string, b: string): number {
  const [short, long] = [Math.min(a.length, b.length), Math.max(a.length, b.length)]
  let start = 0
  while (start < short && a[start] === b[start]) start += 1
  let end = 0
  while (end < short - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  return (start + end) / long
}

/* ------------------------------------------------------------------ *
 * The colours of the page, and those of paper
 * ------------------------------------------------------------------ */

let worn: Look | null = null
let isPrinting = false
/** The address of a dark picture, and of the same for paper. */
const paper = new Map<string, string>()

function look(): Look {
  if (worn) return worn
  worn = lookNow()
  const changed = (): void => {
    // For paper the page takes off its dark colours for a moment.
    if (isPrinting) return
    const now = lookNow()
    if (keyOf(now) === keyOf(worn!)) return
    worn = now
    partReady()
  }
  // A look of somebody's own is a sheet in the head, and says so with a class.
  new MutationObserver(changed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] })
  new MutationObserver(changed).observe(document.head, { childList: true, subtree: true, characterData: true })
  globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', changed)
  addEventListener('beforeprint', () => {
    isPrinting = true
    for (const image of pictures()) {
      const light = paper.get(image.src)
      if (light !== undefined) [image.dataset.dark, image.src] = [image.src, light]
      // Its light one is still being drawn.
      else if (worn!.isDark) image.style.filter = 'invert(1) hue-rotate(180deg)'
    }
  })
  addEventListener('afterprint', () => {
    for (const image of pictures()) {
      if (image.dataset.dark) image.src = image.dataset.dark
      image.style.filter = ''
    }
    setTimeout(() => (isPrinting = false))
  })
  return worn
}

const pictures = (): NodeListOf<HTMLImageElement> => document.querySelectorAll<HTMLImageElement>('img.diagram-picture')

async function forPaper(entry: Entry, text: string): Promise<void> {
  const drawing = await draw({ text, look: LIGHT }, true)
  const picture = 'svg' in drawing ? pictureOf(drawing) : null
  if (!picture || !entry.src) return
  paper.set(entry.src, addressOf(picture.svg))
}

/** Base64, as the reading view lets no other picture in an address through. */
function addressOf(svg: string): string {
  let letters = ''
  for (const byte of new TextEncoder().encode(svg)) letters += String.fromCharCode(byte)
  return `data:image/svg+xml;base64,${btoa(letters)}`
}

const escaped = (text: string): string => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`)

/* ------------------------------------------------------------------ *
 * For a website
 * ------------------------------------------------------------------ */

export interface SiteDiagram {
  light: Picture
  dark: Picture
}

/** Both pictures of a diagram, drawn alike on every computer; null for one with a mistake. */
export async function drawForSite(text: string): Promise<SiteDiagram | null> {
  const [light, dark] = await Promise.all([LIGHT, DARK].map((look) => draw({ text, look, isForAll: true }, true)))
  for (const one of [light!, dark!]) if ('problem' in one && one.problem === 'gone') throw new Error(one.words)
  if (!('svg' in light!) || !('svg' in dark!)) return null
  const [day, night] = [pictureOf(light), pictureOf(dark)]
  return day && night ? { light: day, dark: night } : null
}
