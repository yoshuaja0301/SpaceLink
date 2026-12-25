/**
 * SpaceLink — the names that notes and files get on a website of their own.
 *
 * They have to work on any server and any disk, so: lower case, letters and
 * digits of whatever script, and `-` for the rest. No name says anything that a
 * page of the website does not say as well.
 */
import type { NotePath } from '../../types'
import { baseName, comparePaths, dirName, extensionOf, stemOf } from '../vault/paths'

const MAX_NAME = 80
/** A file system counts bytes, and a letter can be four of them. */
const MAX_BYTES = 240
/**
 * All folders of an address together, and with the name of the page. Windows
 * unpacks nothing whose whole path is longer than 260, and the folder it is
 * unpacked in needs some of them.
 */
const MAX_FOLDERS = 100
const MAX_ADDRESS = 160

/** Windows cannot have files of these names, with whatever extension. */
const TAKEN = /^(?:con|prn|aux|nul|(?:com|lpt)[\d¹²³]|index|site)$/

const bytesOf = (text: string): number => new TextEncoder().encode(text).length

/** One part of an address, made of the name of a note, a file or a folder. */
export function siteName(name: string, most = MAX_NAME): string {
  let text = name
    .normalize('NFC')
    .toLowerCase()
    // Lower case can take a sign apart again.
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .slice(0, most)
    // Cut through a sign of two halves.
    .replace(/[\ud800-\udbff]$/, '')
  while (bytesOf(text) > MAX_BYTES) text = [...text].slice(0, -1).join('')
  text = text.replace(/^-+|-+$/g, '') || 'page'
  return TAKEN.test(text) ? `${text}-` : text
}

/** What a disk that does not tell large letters from small ones may take for the same: `straße` and `strasse` too. */
const folded = (name: string): string => name.toUpperCase().toLowerCase().normalize('NFC')

/**
 * Gives each name once: the second time with `-2`, and so on. It remembers how
 * far it came, since a note can have the same heading ten thousand times.
 */
export function freeNames(...taken: string[]): (name: string, extension?: string) => string {
  const used = new Set(taken.map(folded))
  const next = new Map<string, number>()
  return (name, extension = '') => {
    const whole = name + extension
    let count = next.get(folded(whole)) ?? 1
    let text = count === 1 ? whole : `${name}-${count}${extension}`
    while (used.has(folded(text))) text = `${name}-${(count += 1)}${extension}`
    next.set(folded(whole), count + 1)
    used.add(folded(text))
    return text
  }
}

/** `a/b/` for a folder: each of its names as long as there is room for all of them. */
function folderName(path: string): string {
  if (path === '') return ''
  for (let most = MAX_NAME; ; most -= 8) {
    const names = path.split('/').map((name) => siteName(name, most))
    // The files of the website have that folder.
    if (names[0] === 'files') names[0] = 'files-'
    const text = `${names.join('/')}/`
    if (text.length <= MAX_FOLDERS || most <= 8) return text
  }
}

/** The address of every page. `first` is the page a visitor begins with. */
export function pageNames(paths: readonly NotePath[], folder: string, first: NotePath | null): Map<NotePath, string> {
  const names = new Map<NotePath, string>()
  const free = freeNames('index.html')
  for (const path of [...paths].sort(comparePaths)) {
    const inside = folder === '' ? path : path.slice(folder.length + 1)
    const above = folderName(dirName(inside))
    const name = above + siteName(stemOf(inside), Math.min(MAX_NAME, Math.max(8, MAX_ADDRESS - above.length)))
    names.set(path, path === first ? 'index.html' : free(name, '.html'))
  }
  return names
}

/** The address of every file. They all lie in one folder, so that none tells where it lay before. `nameOf`: what it may be called. */
export function fileNames(paths: readonly NotePath[], nameOf: (path: NotePath) => string = baseName): Map<NotePath, string> {
  const free = freeNames()
  return new Map(
    [...paths].sort(comparePaths).map((path) => {
      const extension = extensionOf(path).replace(/[^a-z0-9]/g, '')
      return [path, `files/${free(siteName(stemOf(nameOf(path))), extension && `.${extension}`)}`]
    }),
  )
}

/** The address of `to` as a link in the page `from` says it: with `../`, so that the website works in any folder. */
export function relativeAddress(from: string, to: string): string {
  const [here, there] = [from.split('/').slice(0, -1), to.split('/')]
  let same = 0
  while (same < here.length && same < there.length - 1 && here[same] === there[same]) same += 1
  return [...here.slice(same).map(() => '..'), ...there.slice(same).map(encodeURIComponent)].join('/')
}
