/**
 * SpaceLink — the path a link says, and the file it finds.
 *
 * A path with a `./` or a `../` in it starts at the folder of the note it stands
 * in, and leads to the file its path says. One that leaves the vault leads
 * nowhere. Any other starts at the top of the vault, and then at that folder.
 * What none of these finds is looked for by its name, as `[[Name]]` is.
 *
 * The AI memory and the importer do the same in Rust. `link-cases.json` holds
 * all of them to it.
 */
import type { NotePath } from '../../types'
import { extensionOf } from '../vault/paths'

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/**
 * The path in a link, as it is written: without the words behind `|` and the part
 * behind `#` or `^`, and with `/` for `\`.
 */
export function pathIn(target: string): string {
  let text = target.trim()
  const pipe = text.indexOf('|')
  if (pipe !== -1) text = text.slice(0, pipe)
  const fragment = text.search(/[#^]/)
  if (fragment !== -1) text = text.slice(0, fragment)
  // One at the end is no part of a name: it stood before the `|` of a link in a table.
  text = text.trim()
  return text.includes('\\') ? text.replace(/\\$/, '').replace(/\\/g, '/').trim() : text
}

/**
 * The path in a link that finds `file`. In that of one that is no note a `#` may be
 * a sign like any other: `C#/a.png` is no part of `C`.
 */
export function pathTo(target: string, file: NotePath): string {
  const whole = target.trim().replace(/\\/g, '/')
  return nameOf(whole).toLowerCase() === nameOf(file).toLowerCase() ? whole : pathIn(target)
}

/** The address of a link as the name it stands for. */
export function plainAddress(address: string): string {
  // `\(` is a bracket that belongs to the name.
  const plain = address.replace(/\\([!-/:-@[-`{-~])/g, '$1').replaceAll('&amp;', '&')
  try {
    return decodeURIComponent(plain)
  } catch {
    return plain
  }
}

/** Whether a path starts at the folder of the note: it says `.` or `..` somewhere. */
export const isRelative = (path: string): boolean => !path.startsWith('/') && /(?:^|\/)\.\.?(?:\/|$)/.test(path)

/** `path` from `folder` on, with its `.` and `..` followed; null when that leaves the vault. */
export function joinFrom(folder: string, path: string): string | null {
  const parts = folder === '' ? [] : folder.split('/')
  for (const part of path.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return null
    } else if (part !== '.' && part !== '') parts.push(part)
  }
  return parts.join('/')
}

/** The whole paths that `path`, written in the note `from`, can mean, the first before the second; null: none, it leaves the vault. */
export function wholePaths(path: string, from: NotePath): string[] | null {
  const near = joinFrom(folderOf(from), path)
  if (isRelative(path)) return near === null ? null : [near]
  const top = joinFrom('', path)
  if (top === null) return null
  return near === null || near === top ? [top] : [top, near]
}

/** How a note in `folder` says the way to `to`: `./Plan.md`, `../B/Plan.md`. */
export function wayTo(to: NotePath, folder: string): string {
  const [here, there] = [folder === '' ? [] : folder.split('/'), to.split('/')]
  let same = 0
  while (same < here.length && same < there.length - 1 && here[same] === there[same]) same += 1
  const up = here.length - same
  return (up === 0 ? './' : '../'.repeat(up)) + there.slice(same).join('/')
}

/**
 * Whether a link that finds `to`, which was at `old`, still says so by itself: it is
 * the way there from the note or from the top, or a name that is still the same.
 */
export function staysRight(path: string, from: NotePath, old: NotePath, to: NotePath): boolean {
  const said = pathTo(path, old)
  if (!said.includes('/')) return nameOf(old) === nameOf(to)
  // Where only small letters became large ones, or the other way, the link follows.
  const same = (text: string): string => (old.toLowerCase() === to.toLowerCase() ? text : text.toLowerCase())
  const places = [joinFrom(folderOf(from), said), isRelative(said) ? null : joinFrom('', said)]
  return places.some((place) => place !== null && [same(to), same(to).replace(/\.md$/i, '')].includes(same(place)))
}

/* ------------------------------------------------------------------ *
 * Files that are not notes
 * ------------------------------------------------------------------ */

type Files = readonly { path: NotePath }[]

export interface FileIndex {
  /** By the whole path, in small letters. */
  byPath: Map<string, NotePath>
  /** By the name with its ending, in small letters. */
  byName: Map<string, NotePath[]>
}

/** For each list of files once: a vault can have thousands, and a note many links to them. */
const indexes = new WeakMap<Files, FileIndex>()

export function indexOfFiles(files: Files): FileIndex {
  let index = indexes.get(files)
  if (index) return index
  index = { byPath: new Map(), byName: new Map() }
  for (const { path } of files) {
    const [whole, name] = [path.toLowerCase(), nameOf(path).toLowerCase()]
    const same = index.byPath.get(whole)
    if (same === undefined || path.localeCompare(same) < 0) index.byPath.set(whole, path)
    const named = index.byName.get(name)
    if (named) named.push(path)
    else index.byName.set(name, [path])
  }
  indexes.set(files, index)
  return index
}

/**
 * The file at the path `written`, from the note `from`. If there is none at that
 * place it is found by its name in any folder: one whose path ends as it was
 * written before the rest, then the folder of the note, then the shortest path.
 */
export function findFile(written: string, from: NotePath, { byPath, byName }: FileIndex): NotePath | null {
  const path = written.trim().replace(/\\/g, '/')
  const places = wholePaths(path, from)
  if (places === null) return null
  // With a way up that starts nowhere: the note may have had another folder once.
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  const named = parts.join('/').toLowerCase()
  if (named === '') return null
  for (const place of [...places, named]) {
    const there = byPath.get(place.toLowerCase())
    if (there !== undefined) return there
  }
  const home = folderOf(from).toLowerCase()
  const rank = (file: string): number => {
    const lower = file.toLowerCase()
    return (lower.endsWith(`/${named}`) ? 0 : 2) + (folderOf(lower) === home ? 0 : 1)
  }
  let best: NotePath | null = null
  for (const file of byName.get(nameOf(named)) ?? []) {
    if (best === null || (rank(file) - rank(best) || file.length - best.length || file.localeCompare(best)) < 0) best = file
  }
  return best
}

/**
 * The file that is not a note a link or an embed names, or null: found as the
 * preview finds a picture, so that a click opens the one that is shown.
 */
export function resolveFileTarget(target: string, fromPath: NotePath, files: Files): NotePath | null {
  const index = indexOfFiles(files)
  const find = (path: string): NotePath | null => {
    if (extensionOf(path) !== '') return findFile(path, fromPath, index)
    // A name without an ending is a note's, unless a path says the very place.
    for (const place of path.includes('/') ? (wholePaths(path, fromPath) ?? []) : []) {
      const there = index.byPath.get(place.toLowerCase())
      if (there !== undefined) return there
    }
    return null
  }
  // As written too: a Markdown link may lead to `C# notes.pdf`, where the `#` starts no heading.
  const said = target.split('|', 1)[0]!.trim()
  return find(pathIn(target)) ?? (said.includes('#') ? (find(said) ?? find(said.slice(0, said.lastIndexOf('#')))) : null)
}
