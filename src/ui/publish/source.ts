/**
 * SpaceLink — the vault as the making of a website sees it: held still from the
 * moment it was looked through. So what goes into the zip is what the person was
 * shown, whatever other devices write meanwhile.
 */
import { isOptedOut, MAX_SITE } from '../../core/publish/plan'
import type { SiteChoices, SitePlan, SiteSource } from '../../core/publish/plan'
import { baseName } from '../../core/vault/paths'
import { memoryFolder } from '../../core/tasks'
import type { AppState } from '../../state/store'
import { resolveFileTarget, useAppStore } from '../../state/store'
import type { Note, NotePath, VaultFile } from '../../types'
import { bookmarksPath } from '../packs/finding'
import { folderName } from '../templatesIn'

const store = (): AppState => useAppStore.getState()

/** Reads the file as it is listed. */
export type Reader = (file: VaultFile) => Promise<Blob>

/**
 * Reads files from the vault, each version of one only once: a photo is looked
 * into before the website is made, after each change of a choice, and once more
 * for the zip. Lasts as long as the dialog.
 */
export function makeReader(): Reader {
  const read = new Map<string, Promise<Blob>>()
  let size = 0
  return (file) => {
    const { adapter } = store()
    if (!adapter) return Promise.reject(new Error('No vault is open.'))
    const key = `${file.path}\n${file.size}\n${file.mtime}`
    const before = read.get(key)
    if (before) return before
    const now = adapter.readBinary(file.path)
    // More than this fits into no website.
    if (size + file.size <= MAX_SITE) {
      size += file.size
      read.set(key, now)
      now.catch(() => {
        // It is asked for again: the connection may be back.
        if (read.delete(key)) size -= file.size
      })
    }
    return now
  }
}

/** The vault as it is now. */
export function sourceNow(reader: Reader): SiteSource {
  const { notes, index, attachments } = store()
  const files = new Map(attachments.map((file) => [file.path, file]))
  // Every link of every page may ask for a file, and there may be thousands of both.
  const named = new Map<string, VaultFile[]>()
  for (const file of attachments) {
    const name = baseName(file.path).toLowerCase()
    const same = named.get(name)
    if (same) same.push(file)
    else named.set(name, [file])
  }
  return {
    notes: new Map(notes),
    index,
    files: attachments,
    resolveFile: (target, from) =>
      resolveFileTarget(target, from, named.get(baseName(target.replace(/\\/g, '/')).toLowerCase()) ?? []),
    read: async (path, upTo) => {
      const file = files.get(path)
      if (!file) throw new Error(`"${path}" is not there.`)
      const data = await reader(file)
      return upTo === undefined ? data : data.slice(0, upTo)
    },
  }
}

/** What only goes along when it is the folder that was chosen: templates, the memory of the AIs, the bookmarks. */
export const asideNow = (): string[] => [folderName(store().settings.templateFolder), memoryFolder(store().notes), bookmarksPath()]

/** The address of this app, which no page of a website may name. */
export function appAddress({ origin, pathname }: Pick<Location, 'origin' | 'pathname'> = window.location): string {
  // A page opened from a disk has none.
  return origin === 'null' ? '' : origin + pathname.slice(0, pathname.lastIndexOf('/') + 1)
}

/** A folder that was looked through: what to make the website of, and what the person was shown about it. */
export interface Seen {
  source: SiteSource
  choices: SiteChoices
  plan: SitePlan
}

type Vault = Pick<AppState, 'notes' | 'attachments'>

/** Whether what is there now could make another website than the one that was looked at. */
export function isOutdated({ source, plan }: Seen, { notes, attachments }: Vault): boolean {
  const same = (path: NotePath): boolean => notes.get(path)?.content === source.notes.get(path)?.content
  // A link is found by its name among all notes, so a new one anywhere can take it over.
  if (notes.size !== source.notes.size || [...source.notes.keys()].some((path) => !notes.has(path))) return true
  if (!plan.pages.every(({ from }) => same(from)) || !plan.optedOut.every(same)) return true
  if (attachments === source.files) return false
  const versions = (files: readonly VaultFile[]): Map<NotePath, string> =>
    new Map(files.map(({ path, size, mtime }) => [path, `${size} ${mtime}`]))
  const [before, now] = [versions(source.files), versions(attachments)]
  return (
    before.size !== now.size ||
    [...before.keys()].some((path) => !now.has(path)) ||
    plan.files.some(({ from }) => before.get(from) !== now.get(from))
  )
}

/**
 * Whether something in it may not be published any more: a note or a file that
 * was deleted or closed to this person, or a note that says no by now. Other
 * changes do not matter while the zip is being made.
 */
export function isWithdrawn({ plan }: Seen, { notes, attachments }: Vault): boolean {
  const files = new Set(attachments.map(({ path }) => path))
  return (
    plan.pages.some(({ from }) => {
      const note: Note | undefined = notes.get(from)
      return !note || isOptedOut(note)
    }) || plan.files.some(({ from }) => !files.has(from))
  )
}
