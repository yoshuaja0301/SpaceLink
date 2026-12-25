/**
 * SpaceLink — what a folder becomes as a website, before anything is made of it.
 *
 * Every note is drawn once here, just as it will be for the website, and what
 * comes out is thrown away: only so is it certain what a page shows, links and
 * leaves out, also in the notes it embeds. The person sees that first.
 */
import type { Note, NotePath, VaultFile, VaultIndex } from '../../types'
import type { SiteDiagram } from '../diagram'
import type { RenderContext } from '../markdown/render'
import { baseName, comparePaths, dirName } from '../vault/paths'
import {
  beginsLikePage,
  isDrawing,
  isOutOfSight,
  isPhoto,
  isStillDrawing,
  isUnknown,
  mayTellPlace,
  PAGE_START,
  photoPart,
  runsInBrowser,
} from './inspect'
import { APART, leakFinder, lookedAt, lookedAtDrawing, sweptText } from './leaks'
import type { LeakFinder, Sweep } from './leaks'
import type { MathDrawer } from './math'
import { fileNames, pageNames } from './names'
import { drawNote, listOfPages, pageHtml } from './page'
import type { DrawnNote } from './page'
import { SITE_CSS } from './siteCss'

/** The vault, as the app knows it. */
export interface SiteSource {
  notes: ReadonlyMap<NotePath, Note>
  index: VaultIndex
  /** The files that are not notes. */
  files: readonly VaultFile[]
  /** `resolveFileTarget` of the store. */
  resolveFile(target: string, from: NotePath): NotePath | null
  /** A file; `upTo` says how many bytes from its start are enough. */
  read(path: NotePath, upTo?: number): Promise<Blob>
}

export interface SiteChoices {
  /** '' for the whole vault. */
  folder: string
  /** The name of the website. */
  name: string
  /** The page a visitor begins with; null for a list of all pages. */
  first: NotePath | null
  /** A list of all pages on every page. */
  list: boolean
  /** Take along the files that lie outside the folder. */
  outside: boolean
  /** Whether a link to a note that is not published keeps its words. */
  words: 'keep' | 'hide'
  /** The language of the text, `en` or `de-AT`. */
  lang: string
  /**
   * Folders that only go along when one of them, or one in them, is chosen: templates, the memory of the AIs. Also
   * single notes, which never do: the bookmarks.
   */
  aside?: readonly string[]
  /** Notes with text that is not saved yet. They go along as they are in `notes`. */
  unsaved?: ReadonlySet<NotePath>
  /** A single line break is one on the page too. */
  breaks?: boolean
  /** The address of this app. A link that leads there loses its address. */
  app?: string
}

export interface SitePage {
  from: NotePath
  to: string
  title: string
}
export interface SiteFile {
  from: NotePath
  to: string
  size: number
}
/** A diagram as two files, and what the page around it says. */
export interface SiteDrawing {
  to: string
  /** The one for who has a dark screen. */
  dark: string
  svg: readonly [light: string, dark: string]
  width: number
  height: number
  alt: string
  /** Names of notes in it. */
  links: readonly string[]
}
export interface PrivateLink {
  /** Null for one that leads nowhere: it is not in the vault, or not this reader's to see. */
  target: NotePath | null
  from: NotePath[]
  label: string
  /** A picture, a sound or another file that is not there, or not this reader's to see: `target` is null then. */
  isFile: boolean
  /**
   * What stands on the pages of its address, as it was typed: in code, in the
   * address of another website, or where it may be words. Only some of it when
   * there is much.
   */
  stays?: string[]
}

export interface SitePlan {
  pages: SitePage[]
  files: SiteFile[]
  /** By their text; null for one that cannot be drawn and is shown as its text. */
  diagrams: ReadonlyMap<string, SiteDrawing | null>
  /** Linked or shown by a published note, and not published. */
  private: PrivateLink[]
  /** Files that pages show and that lie outside the folder, taken along or not. */
  outside: NotePath[]
  /** Notes in the folder that say `publish: false`. */
  optedOut: NotePath[]
  photos: NotePath[]
  unsaved: NotePath[]
  /** Files that stay out because a browser would run them. */
  unsafe: NotePath[]
  /** Files that could not be looked into, so nothing should be made now. */
  unread: NotePath[]
  /** Notes that show a table, or a canvas, which stays out. */
  tables: NotePath[]
  canvases: NotePath[]
  /** About how large the website gets. */
  size: number
  /** For the drawing of a page: what the ids in it became. */
  anchors: ReadonlyMap<NotePath, ReadonlyMap<string, string>>
  /** And what its headings say there. */
  texts: ReadonlyMap<NotePath, ReadonlyMap<string, string>>
}

export const MAX_PAGES = 5000
export const MAX_FILES = 20_000
export const MAX_SITE = 500 * 1024 * 1024
export const MAX_SITE_FILE = 200 * 1024 * 1024

const MB = 1024 * 1024
/** As much of an address as is shown to the person. */
const MAX_STAYS = 160

/** Why no website can be made of this, or null. */
export function tooLarge(plan: Pick<SitePlan, 'pages' | 'files' | 'size'> & Partial<Pick<SitePlan, 'diagrams'>>): string | null {
  const say = (what: string): string => `This is too large for one website: ${what}.`
  if (plan.pages.length > MAX_PAGES) return say(`${plan.pages.length} of ${MAX_PAGES} pages`)
  const files = plan.files.length + 2 * (plan.diagrams?.size ?? 0)
  if (files > MAX_FILES) return say(`${files} of ${MAX_FILES} files`)
  const large = plan.files.find(({ size }) => size > MAX_SITE_FILE)
  if (large) return say(`"${baseName(large.from)}" has ${Math.ceil(large.size / MB)} MB of ${MAX_SITE_FILE / MB} MB`)
  return plan.size > MAX_SITE ? say(`${Math.ceil(plan.size / MB)} MB of ${MAX_SITE / MB} MB`) : null
}

export const isIn = (path: NotePath, folder: string): boolean => folder === '' || path.startsWith(`${folder}/`)

/** `publish: false` as it may be typed: in `{…}`, with a type before it, or behind other quotes. */
const SAYS_NO = /(?:^|[{,])[ \t]*["']?publish["']?[ \t]*:[ \t]*(?:[!&]\S*[ \t]+)*["'\u2018-\u201f]?(?:false|no|off)\b/im

/**
 * Properties that the app does not take for some, as nothing ends them or an
 * empty line stands before them. Whoever wrote them meant them all the same.
 */
const headOf = (text: string): string => /^\s*---[^\S\n]*\n(?:[^\n]*\S[^\n]*(?:\n|$)){0,100}/.exec(text)?.[0] ?? ''

/** `publish: false`, and also `no`, whatever the case. Said in a way that cannot be read otherwise, it counts too. */
export function isOptedOut({ parsed, content }: Note): boolean {
  const says = Object.entries(parsed.frontmatter).some(
    ([key, value]) =>
      key.trim().toLowerCase() === 'publish' &&
      (Array.isArray(value) ? value : [value]).some((one) => /^\s*(?:false|no|off|0)\s*$/i.test(String(one))),
  )
  return says || SAYS_NO.test(parsed.frontmatterRaw) || SAYS_NO.test(headOf(content))
}

/** The notes that become pages, and those that would if they did not say no. */
export function notesOf(source: Pick<SiteSource, 'notes'>, choices: SiteChoices): { pages: Note[]; optedOut: NotePath[] } {
  const { folder } = choices
  // In any case of the letters: a setting typed by hand says `templates` for `Templates`.
  const isBelow = (path: string, one: string): boolean => `${path}/`.toLowerCase().startsWith(`${one}/`.toLowerCase())
  const aside = (choices.aside ?? []).filter((one) => one !== '' && !isBelow(folder, one))
  const inside = [...source.notes.values()]
    .filter(({ path }) => isIn(path, folder) && !isOutOfSight(path) && !aside.some((one) => isBelow(path, one)))
    .sort((a, b) => comparePaths(a.path, b.path))
  return {
    pages: inside.filter((note) => !isOptedOut(note)),
    optedOut: inside.filter(isOptedOut).map(({ path }) => path),
  }
}

/** All that drawing a note asks for. In the plan `files` are still being found, so `file` may say yes too often. */
export interface Site {
  source: SiteSource
  choices: SiteChoices
  names: ReadonlyMap<NotePath, string>
  /** Finds the addresses of notes that are not published in what a page says. */
  leaks: LeakFinder
  anchors: ReadonlyMap<NotePath, ReadonlyMap<string, string>>
  texts: ReadonlyMap<NotePath, ReadonlyMap<string, string>>
  /** The address of a file, or null when it is no part of the website. */
  file(path: NotePath): string | null
  math: MathDrawer | null
  /** Code as HTML with its words in colours, or null. */
  colour?: RenderContext['colour']
  /** A diagram by its text, or null when it is to be shown as that. */
  diagram?(text: string): SiteDrawing | null
  /** Told of everything a page has to do with. */
  seen?: {
    file(path: NotePath, from: NotePath): void
    away(target: NotePath | null, label: string, from: NotePath, isFile: boolean): void
    leftOut(what: 'table' | 'canvas', from: NotePath): void
    /** An address that stood in what was made, and as much of it as `stays` there. */
    named(target: NotePath | null, label: string, from: NotePath, stays: string | null): void
  }
}

export interface PlanOptions {
  math?: MathDrawer | null
  colour?: RenderContext['colour']
  /** Draws a diagram; null for one with a mistake. Without it all of them are shown as their text. */
  drawDiagram?(text: string): Promise<SiteDiagram | null>
  /** Called after each note. */
  onNote?(done: number, all: number): void
  signal?: AbortSignal
}

/** Long enough to get something done, and short enough for a click on *Stop*. */
const PAUSE_AFTER = 40

/** Lets the browser draw and hear clicks, when it had no chance to for a while. */
export function breather(signal?: AbortSignal): () => Promise<void> {
  let last = Date.now()
  return async () => {
    signal?.throwIfAborted()
    if (Date.now() - last < PAUSE_AFTER) return
    await new Promise((resolve) => setTimeout(resolve))
    last = Date.now()
    signal?.throwIfAborted()
  }
}

export async function planSite(source: SiteSource, choices: SiteChoices, options: PlanOptions = {}): Promise<SitePlan> {
  const { pages: notes, optedOut } = notesOf(source, choices)
  const names = pageNames(
    notes.map(({ path }) => path),
    choices.folder,
    choices.first,
  )
  const leaks = leakFinder(source.notes, (path) => names.has(path))
  const used = new Map<NotePath, Set<NotePath>>()
  const away = new Map<string, PrivateLink>()
  const [tables, canvases] = [new Set<NotePath>(), new Set<NotePath>()]
  const diagrams = new Map<string, SiteDrawing | null>()
  const missing = new Set<string>()
  const [toLookAt, nothing] = [new Set<NotePath>(), (): void => {}]
  const tellAway = (target: NotePath | null, label: string, from: NotePath, isFile: boolean): PrivateLink => {
    const key = target ?? `${isFile ? 'file' : ''} ${label.toLowerCase()}`
    const link = away.get(key) ?? { target, from: [], label, isFile }
    away.set(key, link)
    if (!link.from.includes(from)) link.from.push(from)
    return link
  }
  const tellNamed = (target: NotePath | null, label: string, from: NotePath, stays: string | null): void => {
    const link = tellAway(target, label, from, false)
    if (stays === null) return
    const words = stays.length > MAX_STAYS ? `${stays.slice(0, MAX_STAYS)}…` : stays
    link.stays ??= []
    if (link.stays.length < 5 && !link.stays.includes(words)) link.stays.push(words)
  }
  const site: Site = {
    source,
    choices,
    names,
    leaks,
    anchors: new Map(),
    texts: new Map(),
    file: () => 'files/x',
    math: options.math ?? null,
    colour: options.colour,
    diagram(text) {
      if (options.drawDiagram && !diagrams.has(text)) missing.add(text)
      return diagrams.get(text) ?? null
    },
    seen: {
      file: (path, from) => void used.set(path, (used.get(path) ?? new Set()).add(from)),
      away: (...link) => void tellAway(...link),
      leftOut: (what, from) => void (what === 'table' ? tables : canvases).add(from),
      // Not known yet: the words of a link to a heading are those of its page, which may not be drawn so far.
      named: (_target, _label, from) => void toLookAt.add(from),
    },
  }

  const pages: SitePage[] = []
  const anchors = new Map<NotePath, ReadonlyMap<string, string>>()
  const texts = new Map<NotePath, ReadonlyMap<string, string>>()
  const pause = breather(options.signal)
  let size = SITE_CSS.length
  /** Drawing one takes a worker, so a note is drawn, its diagrams are, and then it is drawn with them. */
  const withDiagrams = async (note: Note): Promise<DrawnNote> => {
    for (;;) {
      const drawn = drawNote(site, note)
      if (missing.size === 0) return drawn
      for (const text of missing) {
        const made = await options.drawDiagram!(text)
        options.signal?.throwIfAborted()
        const number = [...diagrams.values()].filter(Boolean).length + 1
        const names = { to: `diagrams/${number}.svg`, dark: `diagrams/${number}-dark.svg` }
        if (made) size += made.light.svg.length + made.dark.svg.length
        diagrams.set(text, made && { ...made.light, ...names, svg: [made.light.svg, made.dark.svg] })
      }
      missing.clear()
    }
  }
  for (const note of notes) {
    await pause()
    // More than fit are only counted.
    if (pages.length <= MAX_PAGES) {
      const drawn = await withDiagrams(note)
      anchors.set(note.path, drawn.anchors)
      texts.set(note.path, drawn.texts)
      size += pageHtml({ choices, title: drawn.title, body: drawn.body, to: names.get(note.path)!, list: '' }).length
      pages.push({ from: note.path, to: names.get(note.path)!, title: drawn.title })
    } else {
      pages.push({ from: note.path, to: names.get(note.path)!, title: note.name })
    }
    options.onNote?.(pages.length, notes.length)
  }
  const finished: Site = { ...site, anchors, texts, seen: { file: nothing, away: nothing, leftOut: nothing, named: tellNamed } }
  for (const path of toLookAt) {
    await pause()
    drawNote(finished, source.notes.get(path)!)
  }
  const sweepOf = (from: Iterable<NotePath>): Sweep => ({
    find: leaks,
    instead: choices.words === 'hide' ? 'not published' : null,
    found(note, name, stays) {
      for (const one of from) tellNamed(note, note === null ? name : baseName(note).replace(/\.md$/i, ''), one, stays)
    },
  })
  // The names of the folders are in the list of all pages, and in the addresses.
  const folders = new Map(pages.map(({ from }) => [dirName(from).slice(choices.folder === '' ? 0 : choices.folder.length + 1), from]))
  for (const [folder, from] of folders) lookedAt(folder.replaceAll('/', APART), sweepOf([from]))
  if (choices.list && pages.length <= MAX_PAGES) {
    size += pages.length * listOfPages(pages, choices.folder, 'index.html').length
  }

  const known = new Map(source.files.map((file) => [file.path, file]))
  const all = [...used.keys()].sort(comparePaths)
  const outside = all.filter((path) => !isIn(path, choices.folder))
  const [taken, unsafe, unread, photos] = [[] as NotePath[], [] as NotePath[], [] as NotePath[], [] as NotePath[]]
  for (const path of all) {
    if (!choices.outside && !isIn(path, choices.folder)) continue
    await pause()
    const large = (known.get(path)?.size ?? 0) > MAX_SITE_FILE
    let isSafe = !runsInBrowser(path)
    try {
      if (isDrawing(path)) {
        const svg = await textOf(await source.read(path))
        isSafe = isStillDrawing(svg)
        // It goes along as it is, with what a drawing program noted in it.
        if (isSafe) lookedAtDrawing(svg, sweepOf(used.get(path)!))
      } else if (isPhoto(path) && !large) {
        if (mayTellPlace(await bytesOf(source, path, photoPart(path)), path)) photos.push(path)
      } else if (isSafe && isUnknown(path)) {
        isSafe = !beginsLikePage(await bytesOf(source, path, PAGE_START))
      }
    } catch (error) {
      if (options.signal?.aborted) throw error
      unread.push(path)
    }
    ;(isSafe ? taken : unsafe).push(path)
  }
  const to = fileNames(taken, (path) => sweptText(baseName(path), sweepOf(used.get(path)!)))
  const files = taken.map((from) => ({ from, to: to.get(from)!, size: known.get(from)?.size ?? 0 }))
  return {
    pages,
    files,
    diagrams,
    private: [...away.values()].sort(
      (a, b) => a.label.localeCompare(b.label, 'en') || comparePaths(a.target ?? '', b.target ?? ''),
    ),
    outside,
    optedOut,
    photos,
    unsaved: notes.map(({ path }) => path).filter((path) => choices.unsaved?.has(path)),
    unsafe,
    unread,
    tables: [...tables],
    canvases: [...canvases],
    size: files.reduce((sum, file) => sum + file.size, size),
    anchors,
    texts,
  }
}

const bytesOf = async (source: SiteSource, path: NotePath, upTo?: number): Promise<Uint8Array> =>
  new Uint8Array(await (await source.read(path, upTo)).slice(0, upTo).arrayBuffer())

/** The text of a file, or a mark that no drawing begins with when it is not UTF-8. */
export async function textOf(file: Blob): Promise<string> {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    return ''
  }
}
