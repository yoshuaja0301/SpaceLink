/**
 * SpaceLink — one page of a website: a note, drawn as the reading view does it,
 * made anew by `cleanPage`, and set into a page that runs nothing and asks
 * nobody but its own server.
 */
import type { Note, NotePath } from '../../types'
import { withoutCommentCallouts } from '../comments'
import { withNames } from '../diagram/names'
import { cleanTarget, leadOf, resolveLinkTarget } from '../graph'
import { renderMarkdown, withoutComments } from '../markdown/render'
import type { RenderContext } from '../markdown/render'
import { blockElementId, headingElementId, parseFrontmatter, slugifyHeading } from '../markdown/parse'
import { baseName, dirName, extensionOf } from '../vault/paths'
import { cleanPage, decoded, withoutAddresses, withoutDiagramRemarks, withoutLinks } from './clean'
import { isFileName, isOutOfSight } from './inspect'
import { lookedAtDrawing, sweepPage, sweptText } from './leaks'
import type { Sweep } from './leaks'
import { mathElement } from './math'
import { relativeAddress } from './names'
import type { Site, SiteChoices, SiteDrawing, SitePage, SiteSource } from './plan'

export interface DrawnNote {
  title: string
  /** HTML that `cleanPage` has made. */
  body: string
  anchors: Map<string, string>
  /** What each heading says on the page, by its id there. */
  texts: Map<string, string>
}

/** The path of a file as the reading view has to carry it through: whole, and safe in an address. */
const whole = (path: NotePath): string => `/${path.split('/').map(encodeURIComponent).join('/')}`

/**
 * A note without what people said about it. The reading view knows a comment
 * by the box it draws, and draws none right under other words or in HTML. What
 * stands between `%%` goes first: a comment can have one of the two in it.
 */
function textOf(note: Note | undefined): string | null {
  if (!note) return null
  const { content } = note
  if (!/\[!comment\]/i.test(content)) return content
  const { bodyOffset } = parseFrontmatter(content)
  return withoutCommentCallouts(content.slice(0, bodyOffset) + withoutComments(content.slice(bodyOffset)))
}

export function drawNote(site: Site, note: Note): DrawnNote {
  const { source, choices, names, seen } = site
  const { path } = note
  const here = names.get(path) ?? 'index.html'
  const published = (target: string, from: NotePath): NotePath | null => {
    const to = whereTo(source, target, from)?.note
    return to !== undefined && names.has(to) ? to : null
  }
  const context: RenderContext = {
    currentPath: path,
    resolveLink: published,
    resolveAsset: (target, from) => {
      const file = fileAt(source, target, from)
      return file === null ? null : whole(file)
    },
    // Not a file of the same name when a private note is meant.
    resolveFile: (target, from) => whereTo(source, target, from)?.file ?? null,
    getEmbedContent: (of) => (names.has(of) ? textOf(source.notes.get(of)) : null),
    showProperties: false,
    math: 'source',
    ...(site.colour && { colour: site.colour }),
    ...(choices.breaks && { breaks: true }),
  }
  const html = renderMarkdown(textOf(note) ?? '', context)

  /** The address of a file as this page says it. */
  const addressOf = (file: NotePath): string | null => {
    // A canvas and a base name the notes they are about, private ones too, and say what is on the cards.
    const kind = extensionOf(file)
    if (kind === 'canvas' || kind === 'base') {
      seen?.leftOut(kind === 'base' ? 'table' : 'canvas', path)
      return null
    }
    seen?.file(file, path)
    const to = site.file(file)
    return to === null ? null : relativeAddress(here, to)
  }
  const away = (target: string, to?: NotePath, isShown = false): void => {
    if (!seen) return
    // An address that leads nowhere in the app, `C:\Notes\Work\Plan.md`, may name a private note all the same.
    const note = to ?? site.leaks(target).find((leak) => leak.note !== null)?.note ?? undefined
    seen.away(note ?? null, labelOf(note ?? target), path, note === undefined && (isShown || isFileName(target)))
  }
  const instead = choices.words === 'hide' ? 'not published' : null
  const inApp = appAddresses(choices.app)
  const sweep: Sweep = {
    find: site.leaks,
    instead,
    found: (of, name, stays) => seen?.named(of, of === null ? name : labelOf(of), path, stays),
  }
  // The words of a link in a title are read by everybody too, so it counts like one in the text.
  const titleOf = (text: string, owner: NotePath): string => {
    const isPart = (target: string): boolean => {
      const to = whereTo(source, target, owner)
      if (to?.file !== undefined || (to?.note !== undefined && names.has(to.note))) return true
      away(target, to?.note)
      return false
    }
    const isThere = (target: string): boolean => whereTo(source, target, owner) !== null
    const words = withoutAddresses(text.replace(inApp, ' '), { isPart, isThere, instead })
    return sweptText(withoutLinks(words, (target) => (isPart(target) ? null : instead)), sweep).trim()
  }
  /** What an address says in a page, for a note that is a part of the website; null for all others, and those are counted. */
  const linkTo = (target: string, owner: NotePath): string | null => {
    const to = cleanTarget(target) === '' ? { note: owner } : whereTo(source, target, owner)
    if (to?.file !== undefined) return addressOf(to.file)
    if (to?.note === undefined || !names.has(to.note)) {
      away(target, to?.note)
      return null
    }
    const at = anchorOf(target, site.anchors.get(to.note))
    return relativeAddress(here, names.get(to.note)!) + (at === null ? '' : `#${encodeURIComponent(at)}`)
  }
  /** The picture, with links to the notes it names under it; or the text of the diagram. */
  const diagramOf = (typed: string, owner: NotePath, document: Document): Element | string => {
    const links: { words: string; href: string }[] = []
    const named = withNames(typed.replace(inApp, ''), ({ target, words }) => {
      const href = linkTo(target, owner)
      if (href !== null) links.push({ words, href })
      return href === null ? (instead ?? words) : words
    })
    // Without quotes it is a box with two edges, and may be meant as a link all the same.
    const linked = named.text.replace(BOXED, (box, target: string, words?: string) => {
      if (!/[/\\]/.test(target) && whereTo(source, target.trim(), owner) === null) return box
      return linkTo(target.trim(), owner) === null ? `[[${(instead ?? (words?.trim() || labelOf(target))).replace(/"/g, "'")}]]` : box
    })
    // A remark is in no picture, so it neither counts nor has to be kept.
    const text = site.leaks(linked).length === 0 ? linked : sweptText(withoutDiagramRemarks(linked), sweep)
    const drawing = site.diagram?.(text)
    if (!drawing) return text
    const leftOut = (): Element =>
      Object.assign(document.createElement('span'), { className: 'left-out', textContent: '(This diagram is not part of this website)' })
    // Mermaid has ways of its own to write a sign, and only the picture tells what they came to.
    if (drawing.svg.map((svg) => lookedAtDrawing(svg, sweep)).includes(true) && instead !== null) return leftOut()
    for (const words of drawing.links) {
      if (links.some((one) => one.words === words) || words === instead) continue
      const href = linkTo(words, owner)
      if (href !== null) links.push({ words, href })
      // The name of a private note is in the picture itself.
      else if (instead !== null) return leftOut()
    }
    return figureOf(drawing, links, here, document)
  }
  const { content, heading, anchors, texts } = cleanPage(new DOMParser().parseFromString(html, 'text/html'), {
    path,
    link: linkTo,
    isThere: (target, owner) => whereTo(source, target, owner) !== null,
    file(target, owner) {
      const file = fileAt(source, target, owner)
      if (file !== null) return addressOf(file)
      // `![](Plan.md)` shows nothing, but names a note.
      away(target, whereTo(source, target, owner)?.note, true)
      return null
    },
    owner: (target, owner) => published(target, owner),
    web: (address) => webAddress(address, inApp),
    inApp,
    math: (tex, isDisplay, page) => site.math && mathElement(site.math, tex, isDisplay, page),
    diagram: diagramOf,
    leftOut: (what) => seen?.leftOut(what, path),
    instead,
    title: titleOf,
    heading(typed, target, owner) {
      const note = cleanTarget(target) === '' ? owner : whereTo(source, target, owner)?.note
      const id = note === undefined ? null : anchorOf(`#${typed}`, site.anchors.get(note))
      const text = id === null ? undefined : site.texts.get(note!)?.get(id)
      return text === undefined || slugifyHeading(text) === slugifyHeading(typed) ? typed : text
    },
    sweep: (page) => sweepPage(page, sweep),
  })
  const given = note.parsed.frontmatter.title
  const title = titleOf(typeof given === 'string' ? given : '', path) || heading || sweptText(note.name, sweep)
  const holder = content.ownerDocument.createElement('div')
  holder.appendChild(content)
  return { title, body: (heading === '' ? `<h1>${escapeHtml(title)}</h1>\n` : '') + holder.innerHTML.trim(), anchors, texts }
}

const BOXED = /\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g

function figureOf(drawing: SiteDrawing, links: readonly { words: string; href: string }[], here: string, document: Document): Element {
  const make = (tag: string, attributes: Record<string, string>, ...inside: (Node | string)[]): Element => {
    const element = document.createElement(tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    element.append(...inside)
    return element
  }
  const { to, dark, alt, width, height } = drawing
  const image = make('img', { src: relativeAddress(here, to), alt, width: String(width), height: String(height) })
  const picture = make('picture', {}, make('source', { srcset: relativeAddress(here, dark), media: '(prefers-color-scheme: dark)' }), image)
  const list = links.map(({ words, href }) => make('li', {}, make('a', { href }, words)))
  // The words of a wide one stay large enough to read on a phone.
  const wide = width > 800 ? ' is-very-wide' : width > 560 ? ' is-wide' : ''
  return make('figure', { class: `diagram${wide}` }, picture, ...(list.length > 0 ? [make('ul', { class: 'diagram-links' }, ...list)] : []))
}

/** Where `target`, typed in `from`, leads: in the whole vault, so that a private note never gives way to another one of its name. */
function whereTo(source: SiteSource, target: string, from: NotePath): { note?: NotePath; file?: NotePath } | null {
  const note = resolveLinkTarget(target, from, source.index)
  if (note !== null && note === leadOf(target, from, source.index, source.files)) return { note }
  const file = fileAt(source, target, from)
  return file === null ? null : { file }
}

function fileAt(source: SiteSource, target: string, from: NotePath): NotePath | null {
  const file = source.resolveFile(target, from)
  return file === null || isOutOfSight(file) ? null : file
}

/** The name of a private note as a person reads it. */
function labelOf(target: string): string {
  const name = withoutLinks(baseName(target.replace(/[#^|].*/, '').trim()))
  return extensionOf(name) === 'md' ? name.slice(0, -3) : name || dirName(target)
}

/** What the part of a note that `target` names is called on its page. */
function anchorOf(target: string, anchors: ReadonlyMap<string, string> | undefined): string | null {
  const part = /#(.*)$/s.exec(target)?.[1]?.trim()
  if (!part || !anchors) return null
  if (part.startsWith('^')) return anchors.get(blockElementId(part.slice(1))) ?? null
  // `Note#Heading#Below it` names the last of them.
  return anchors.get(headingElementId(slugifyHeading(part.slice(part.lastIndexOf('#') + 1)))) ?? null
}

/**
 * The addresses that lead into the app: `spacelink:`, all below its own address,
 * and what "Copy link to this note" gave where the app has another one, as it
 * has at home and on the way. `http:` or not, with a name before the host or not.
 */
export function appAddresses(app = ''): RegExp {
  // From the start of a word only, or a long one would be read again from each of its letters.
  const word = '(?<![!-;=?-~])[!-;=?-~]*?'
  const rest = '[^\\s<>]*'
  const ways = [`\\bspacelink:[^\\s<>]${rest}`, `${word}#\\/(?:open|new|add)\\?${rest}`]
  if (app !== '') {
    const { hostname, port, pathname } = new URL(app)
    const [host, path] = [hostname, pathname].map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    // The port of `https:` can be left out or not.
    const at = port === '' ? '(?::(?:443|80))?' : `:${port}`
    ways.push(`${word}(?<![\\w.-])${host}\\.?${at}${path}${rest}`)
  }
  return new RegExp(ways.join('|'), 'gi')
}

/** A link to another website, without a name and a password in it; null when it is something else, or has an address of the app in it. */
export function webAddress(address: string, inApp: RegExp = appAddresses()): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  if (!['mailto:', 'https:', 'http:'].includes(url.protocol)) return null
  if (url.protocol !== 'mailto:') url.username = url.password = ''
  // Also in what another website is told: `?url=https%3A%2F%2F…`.
  return [url.href, decoded(url.href)].some((text) => text.search(inApp) !== -1) ? null : url.href
}

/* ------------------------------------------------------------------ *
 * The page around it
 * ------------------------------------------------------------------ */

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`)

const POLICY =
  "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'"

export interface PageParts {
  choices: Pick<SiteChoices, 'name' | 'lang'>
  title: string
  body: string
  /** Its own address. */
  to: string
  /** `listOfPages`, or ''. */
  list: string
}

/** No date, no name of a person, nothing of the app and no path of the vault. */
export function pageHtml({ choices, title, body, to, list }: PageParts): string {
  const name = escapeHtml(choices.name)
  const lang = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(choices.lang) ? choices.lang : 'en'
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n` +
    `<title>${escapeHtml(title)}${title === choices.name ? '' : ` — ${name}`}</title>` +
    // An empty icon, in the page itself: without one a browser asks the server for /favicon.ico, which is not in this folder.
    `<link rel="icon" href="data:,"><link rel="stylesheet" href="${relativeAddress(to, 'site.css')}"></head>\n` +
    `<body><a class="skip" href="#text">To the text</a>` +
    `<nav aria-label="Pages"><a class="site" href="${relativeAddress(to, 'index.html')}">${name}</a>${list}</nav>\n` +
    `<main id="text">${body}</main></body></html>\n`
  )
}

interface Folder {
  folders: Map<string, Folder>
  pages: SitePage[]
}

/** All pages in their folders, as the page `here` links them. The folders that lead to it are open. */
export function listOfPages(pages: readonly SitePage[], folder: string, here: string, isOpen = false): string {
  const root: Folder = { folders: new Map(), pages: [] }
  for (const page of pages) {
    const inside = folder === '' ? page.from : page.from.slice(folder.length + 1)
    let into = root
    for (const name of dirName(inside).split('/').filter(Boolean)) {
      let next = into.folders.get(name)
      if (!next) into.folders.set(name, (next = { folders: new Map(), pages: [] }))
      into = next
    }
    into.pages.push(page)
  }
  const draw = (one: Folder): { html: string; holds: boolean } => {
    let holds = false
    const items = [...one.pages]
      .sort((a, b) => a.title.localeCompare(b.title, 'en') || (a.to < b.to ? -1 : 1))
      .map(({ to, title }) => {
        if (to === here) holds = true
        const current = to === here ? ' aria-current="page"' : ''
        return `<li><a href="${relativeAddress(here, to)}"${current}>${escapeHtml(title)}</a></li>`
      })
    for (const [name, inner] of one.folders) {
      const drawn = draw(inner)
      holds ||= drawn.holds
      const open = isOpen || drawn.holds ? ' open' : ''
      items.push(`<li><details${open}><summary>${escapeHtml(name)}</summary>${drawn.html}</details></li>`)
    }
    return { html: `<ul>${items.join('')}</ul>`, holds }
  }
  return draw(root).html
}

/** The first page of a website for which none was chosen. */
export function indexHtml(pages: readonly SitePage[], choices: SiteChoices): string {
  const body = `<h1>${escapeHtml(choices.name)}</h1>\n${listOfPages(pages, choices.folder, 'index.html', true)}`
  return pageHtml({ choices, title: choices.name, body, to: 'index.html', list: '' })
}

/** A name to begin with: that of the folder. */
export const siteTitle = (folder: string, vault: string): string => baseName(folder) || vault
