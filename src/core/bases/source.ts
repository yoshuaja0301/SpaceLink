/**
 * SpaceLink — what a base knows of the files of the vault.
 *
 * Reading 5,000 notes for each key typed in a filter would be felt, so the
 * facts are kept by the note they were read from: a changed note is a new
 * object, and the facts of an old one go with it. Where a link leads is the
 * exception, since that changes with the *other* files. It is looked up again
 * whenever the vault changes, and the facts stay the same object when every
 * link still leads to the same place.
 */
import type { Note, NotePath, VaultFile, VaultIndex } from '../../types'
import { cleanTarget, resolveLinkTarget } from '../graph'
import { baseName, dirName, extensionOf, stemOf } from '../vault/paths'
import type { FileFacts, PropertyId } from './types'
import type { QueryInput } from './query'
import { valueOf } from './values'

type Resolve = (target: string, from: NotePath) => NotePath | null

/** `resolveFileTarget` of the store: the file that is not a note a link names. */
export type ResolveFile = (target: string, from: NotePath, files: readonly VaultFile[]) => NotePath | null

export interface VaultView {
  notes: ReadonlyMap<NotePath, Note>
  /** The files that are not notes. */
  files: readonly VaultFile[]
  index: VaultIndex
  resolveFile: ResolveFile
}

/* ------------------------------------------------------------------ *
 * One file
 * ------------------------------------------------------------------ */

/** Bytes of `text` as UTF-8, counted without making them. */
function byteLength(text: string): number {
  let bytes = text.length
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) continue
    // Half of a pair counts two here, so that the pair makes four.
    bytes += code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? 1 : 2
  }
  return bytes
}

function sizeOf(note: Note): number {
  const bytes = byteLength(note.content)
  return note.lineEnding === '\n' ? bytes : bytes + note.content.split('\n').length - 1
}

const WIKI_LINK = /(!?)\[\[([^[\]\n]+)\]\]/g

/** The targets of the links written in the properties, which the index of the vault leaves out. */
function linksInProperties(value: unknown, found: string[]): void {
  if (typeof value === 'string') {
    if (value.includes('[[')) for (const match of value.matchAll(WIKI_LINK)) found.push(cleanTarget(match[2]!))
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) linksInProperties(item, found)
  }
}

/** `Notes/My%20plan.md#Next` as the target of a wiki link would say it. */
function targetOfUrl(url: string): string {
  const path = url.replace(/[#?].*$/, '')
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** The links of a note as they are written, once each; `''` ones lead to the note itself and are left out. */
interface Written {
  links: string[]
  embeds: string[]
}

function writtenLinks(note: Note): Written {
  const links: string[] = []
  linksInProperties(note.parsed.frontmatter, links)
  const embeds: string[] = []
  for (const link of note.parsed.links) (link.embed ? embeds : links).push(cleanTarget(link.target))
  for (const link of note.parsed.markdownLinks) if (link.internal) links.push(targetOfUrl(link.url))
  const once = (targets: string[]): string[] => [...new Set(targets)].filter((target) => target !== '')
  return { links: once(links), embeds: once(embeds) }
}

/** Where the targets lead, or the target as written when that is nowhere. */
function led(targets: readonly string[], from: NotePath, resolve: Resolve): string[] {
  if (targets.length === 0) return []
  return [...new Set(targets.map((target) => resolve(target, from) ?? target))]
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i])

/** When the file was made: no vault knows, so it is what the note itself says. */
function createdOf(properties: Record<string, unknown>): number | null {
  const created = Object.hasOwn(properties, 'created') ? valueOf(properties.created) : null
  return created !== null && typeof created === 'object' && created.t === 'date' ? created.at.getTime() : null
}

const kept = new WeakMap<Note | VaultFile, { written: Written; facts: FileFacts }>()

function noteFacts(note: Note, links: string[], embeds: string[]): FileFacts {
  let size: number | undefined
  return {
    path: note.path,
    name: baseName(note.path),
    basename: stemOf(note.path),
    folder: dirName(note.path),
    ext: extensionOf(note.path),
    // Few bases show it, and counting reads the whole note.
    get size() {
      return (size ??= sizeOf(note))
    },
    mtime: note.mtime,
    ctime: createdOf(note.parsed.frontmatter),
    tags: note.parsed.allTags,
    links,
    embeds,
    properties: note.parsed.frontmatter,
  }
}

function factsFrom(file: Note | VaultFile, resolve: Resolve): FileFacts {
  const before = kept.get(file)
  if (!('parsed' in file)) {
    if (before) return before.facts
    const facts: FileFacts = {
      path: file.path,
      name: baseName(file.path),
      basename: stemOf(file.path),
      folder: dirName(file.path),
      ext: extensionOf(file.path),
      size: file.size,
      mtime: file.mtime,
      ctime: null,
      tags: [],
      links: [],
      embeds: [],
      properties: {},
    }
    kept.set(file, { written: { links: [], embeds: [] }, facts })
    return facts
  }
  const written = before?.written ?? writtenLinks(file)
  const links = led(written.links, file.path, resolve)
  const embeds = led(written.embeds, file.path, resolve)
  if (before && sameList(before.facts.links, links) && sameList(before.facts.embeds, embeds)) return before.facts
  const facts = noteFacts(file, links, embeds)
  kept.set(file, { written, facts })
  return facts
}

/**
 * What a base knows of `file`: the same object for as long as the note, and
 * where its links lead, stay the same. Links to files that are not notes stay
 * as written here; `queryInput` follows those too.
 */
export function factsOf(file: Note | VaultFile, index: VaultIndex): FileFacts {
  return factsFrom(file, (target, from) => resolveLinkTarget(target, from, index))
}

/* ------------------------------------------------------------------ *
 * The whole vault
 * ------------------------------------------------------------------ */

type Built = Pick<QueryInput, 'files' | 'facts' | 'resolve' | 'backlinks'>

let last: { vault: VaultView; built: Built } | null = null

/** Whether every link leads to where it did: that goes by the names in the index, and by nothing else in it. */
function sameNames(a: VaultIndex, b: VaultIndex): boolean {
  if (a.byName === b.byName) return true
  if (a.byName.size !== b.byName.size) return false
  for (const [name, paths] of a.byName) if (!sameList(paths, b.byName.get(name) ?? [])) return false
  return true
}

function build({ notes, files, index, resolveFile }: VaultView, was: typeof last): Built {
  // Asked for by name: going through every file for every link would take the square of the vault.
  const byName = new Map<string, VaultFile[]>()
  for (const file of files) {
    const name = baseName(file.path).toLowerCase()
    const same = byName.get(name)
    if (same) same.push(file)
    else byName.set(name, [file])
  }
  const resolve: Resolve = (target, from) => {
    const note = resolveLinkTarget(target, from, index)
    if (note !== null) return note
    // As written too, as `resolveFileTarget` tries it: `C# notes.pdf` names a file.
    const names = new Set([cleanTarget(target), target.trim()].map((name) => baseName(name).toLowerCase()))
    const candidates = [...names].flatMap((name) => byName.get(name) ?? [])
    return candidates.length === 0 ? null : resolveFile(target, from, candidates)
  }

  // Mostly one note was typed in, and looking up the links of the others again would be felt.
  const still = was !== null && was.vault.files === files && was.vault.resolveFile === resolveFile
  const before = still && sameNames(was.vault.index, index) ? was : null
  const facts: FileFacts[] = []
  for (const [path, note] of notes) {
    const same = before?.vault.notes.get(path) === note ? before.built.facts(path) : null
    facts.push(same ?? factsFrom(note, resolve))
  }
  for (const file of files) facts.push(factsFrom(file, resolve))
  const byPath = new Map(facts.map((one) => [one.path, one]))

  /**
   * Not those of the index: it knows nothing of a link in a property, and a task
   * that names its project in one is what `file.backlinks` is mostly asked for.
   */
  let incoming: Map<NotePath, NotePath[]> | null = null
  const linksHere = (): Map<NotePath, NotePath[]> => {
    if (incoming) return incoming
    incoming = new Map()
    for (const one of facts) {
      for (const to of new Set([...one.links, ...one.embeds])) {
        if (to === one.path || !byPath.has(to)) continue
        const from = incoming.get(to)
        if (from) from.push(one.path)
        else incoming.set(to, [one.path])
      }
    }
    return incoming
  }

  return {
    files: facts,
    facts: (path) => byPath.get(path) ?? null,
    resolve,
    backlinks: (path) => [...(linksHere().get(path) ?? [])],
  }
}

/**
 * Everything `runView` needs of the vault. `self` is the file `this` means.
 *
 * Kept for as long as the notes, the files and the index are the same objects,
 * so a filter being typed is run on the very same facts each time.
 */
export function queryInput(vault: VaultView, self: NotePath | null, now: Date = new Date()): QueryInput {
  const { notes, files, index, resolveFile } = vault
  const was = last?.vault
  if (was?.notes !== notes || was.files !== files || was.index !== index || was.resolveFile !== resolveFile) {
    last = { vault: { notes, files, index, resolveFile }, built: build(vault, last) }
  }
  const { built } = last!
  return { ...built, self: self === null ? null : built.facts(self), now }
}

/** The property a key of a view names, with its prefix: `cover` is `note.cover`. Null when it names none. */
export function propertyId(name: unknown): PropertyId | null {
  if (typeof name !== 'string' || name.trim() === '') return null
  return /^(?:note|file|formula)\../.test(name) ? name : `note.${name}`
}
