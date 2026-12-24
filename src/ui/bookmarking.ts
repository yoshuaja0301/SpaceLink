/**
 * SpaceLink — what makes, moves and follows a bookmark, and the way to a random
 * note. Fetched when it is first asked for.
 *
 * Every change of a bookmark is one of the bookmarks note, made with
 * `changeNote` on what the vault holds at that moment. So what another device
 * has added meanwhile stays, and so does what is being typed in the note here.
 */
import {
  addBookmark,
  allBookmarks,
  fileLink,
  folderLink,
  followFolder,
  GRAPH_LINK,
  readBookmarks,
  readLink,
  searchLink,
  targetKey,
} from '../core/bookmarks'
import type { BookmarkTarget, Edited } from '../core/bookmarks'
import { resolveLinkTarget } from '../core/graph/index'
import { parseNote, slugifyHeading } from '../core/markdown/parse'
import { readAppLink } from '../core/markdown/render'
import { parseQuery } from '../core/search/engine'
import { basename, plainName, resolveFileTarget, useAppStore } from '../state/store'
import type { NotePath, Tab } from '../types'
import { openAppLink } from './appLinks'
import { nameBlock } from './editor/blockName'
import { editorOf } from './editor/activeEditor'
import { openTarget } from './noteLinks'
import { bookmarksPath, whyNoBookmarks } from './packs/finding'
import { folderName, templatesIn } from './templatesIn'

const store = () => useAppStore.getState()

/** The file a bookmark leads to, or null when it is not in the vault. */
export function fileOf(target: string, from = bookmarksPath()): NotePath | null {
  const { index, attachments } = store()
  return resolveLinkTarget(target, from, index) ?? resolveFileTarget(target, from, attachments)
}

/** A note can be named in several ways, and is the same bookmark in all of them. */
function keyOf(target: BookmarkTarget): string {
  if (target.kind !== 'file') return targetKey(target)
  const { subpath } = target
  const part = subpath === '' || subpath.startsWith('^') ? subpath : slugifyHeading(subpath)
  return `${fileOf(target.target) ?? targetKey({ ...target, subpath: '' })}#${part}`
}

/** One after another: the first of two would make the note, and the second one more of it. */
let queue: Promise<unknown> = Promise.resolve()

/** Whether the note now says what `edit` makes of it. What went wrong has been said. */
export function editBookmarks(edit: (text: string) => Edited): Promise<boolean> {
  const next = queue.then(async () => {
    const { adapter, changeNote, createNote, notes, pushToast, vaultEpoch } = store()
    const path = bookmarksPath()
    // One that was never made is asked for by name only. Where that cannot be
    // answered, the change says what is wrong.
    const isNew = !notes.has(path) && adapter !== null && !(await adapter.exists(path).catch(() => true))
    const answer = isNew ? 'missing' : await changeNote(path, edit)
    if (answer !== 'missing') return answer === 'saved' || answer === 'unchanged'
    if (store().vaultEpoch !== vaultEpoch) return false
    const text = edit('')
    if (typeof text === 'string') {
      const made = await createNote(path, text, { typed: false })
      // One that could not be saved has been spoken of, and is sent again later.
      return made !== null && !store().dirty.has(made)
    }
    pushToast(text?.refused ?? `"${basename(path)}" is not there any more.`, 'error')
    return false
  })
  queue = next.catch(() => {})
  return next
}

/** Add `link` to the bookmarks, and say so. `name` is what was bookmarked. */
export async function bookmark(link: string, name = readLink(link)?.label ?? link): Promise<void> {
  const { pushToast } = store()
  const why = whyNoBookmarks()
  if (why !== null) return pushToast(why, 'error')
  let there = false
  const done = await editBookmarks((text) => {
    const next = addBookmark(text, link, keyOf)
    there = next === null
    return next
  })
  if (done) pushToast(there ? `"${name}" is bookmarked already.` : `Bookmarked "${name}".`, there ? 'info' : 'success')
}

/** How the bookmarks name a file: by its whole path, which stays right when another gets the same name. */
function targetOf(path: NotePath): string {
  const short = path.replace(/\.md$/i, '')
  return fileOf(short) === path ? short : path
}

const titleOf = (path: NotePath): string => store().notes.get(path)?.parsed.title || plainName(path)

export const bookmarkFile = (path: NotePath, subpath = ''): Promise<void> =>
  bookmark(fileLink(targetOf(path), subpath), subpath === '' ? titleOf(path) : undefined)

export const bookmarkFolder = (path: string): Promise<void> => bookmark(folderLink(path, path === '' ? 'All notes' : basename(path)))

export async function bookmarkSearch(query: string): Promise<void> {
  // `openAppLink` would not run it.
  if (parseQuery(query).regexes.length > 0) return store().pushToast('A search pattern cannot be bookmarked.', 'error')
  return bookmark(searchLink(query))
}

export async function bookmarkTab(tab: Tab): Promise<void> {
  if (tab.kind === 'graph') return bookmark(GRAPH_LINK)
  if (tab.path === null || tab.path === undefined) return
  if (tab.kind === 'table') return bookmarkFolder(tab.path)
  // The view of a base that is shown.
  return bookmarkFile(tab.path, tab.kind === 'base' ? tab.subpath : undefined)
}

/** The note that is being edited, with its editor. */
function editing() {
  const { activePaneId, activeTab, notes } = store()
  const tab = activeTab()
  const view = editorOf(activePaneId)
  const note = tab?.kind === 'note' && tab.path ? notes.get(tab.path) : undefined
  return view && note ? { view, note, at: view.state.selection.main.head } : null
}

/** The heading the cursor is under. */
export async function bookmarkHeading(): Promise<void> {
  const here = editing()
  if (!here) return
  const { view, note, at } = here
  // The editor may be a moment ahead of the store.
  const { headings } = parseNote(view.state.doc.toString(), note.path)
  const heading = headings.filter(({ start }) => start <= view.state.doc.lineAt(at).to).at(-1)
  if (!heading?.slug) return store().pushToast('There is no heading above the cursor.', 'info')
  // The second heading of the same name is found by its slug only.
  const twice = slugifyHeading(heading.text) !== heading.slug
  const label = `${titleOf(note.path)} > ${heading.text}`
  return bookmark(fileLink(targetOf(note.path), twice ? heading.slug : heading.text, twice ? label : ''), label)
}

/** The block the cursor is in. It gets a name for it, when it has none. */
export async function bookmarkBlock(): Promise<void> {
  const here = editing()
  if (!here) return
  const { view, note, at } = here
  const why = whyNoBookmarks()
  if (why !== null) return store().pushToast(why, 'error')
  const block = nameBlock(view.state, at)
  if (block === 'heading') return bookmarkHeading()
  if (block === null) return store().pushToast('This cannot be bookmarked by itself. Put the cursor in a paragraph, a list or a table.', 'info')
  if (block.change) {
    if (view.state.readOnly) return store().pushToast('This has no name to link to, and the note cannot be changed.', 'info')
    // Through the editor, so that undo takes it back.
    view.dispatch({ changes: block.change, userEvent: 'input' })
  }
  return bookmark(fileLink(targetOf(note.path), `^${block.id}`, block.words), block.words || titleOf(note.path))
}

/** Another note than the one that is open, and no template. */
export function openRandomNote(): void {
  const { activeTab, notes, openPath, pushToast, settings } = store()
  const open = activeTab()?.path
  const templates = folderName(settings.templateFolder) === '' ? new Map() : templatesIn(settings.templateFolder, notes)
  const others = [...notes.keys()].filter((path) => path !== open && !templates.has(path))
  const path = others[Math.floor(Math.random() * others.length)]
  if (path === undefined) pushToast('There is no other note.', 'info')
  else openPath(path)
}

/** Open what a bookmark leads to. One whose file is gone opens nothing, and makes nothing. */
export function openBookmark(target: BookmarkTarget, newTab = false): void {
  if (target.kind === 'app') {
    openAppLink(target.href)
    return
  }
  if (target.kind !== 'file') return
  const path = fileOf(target.target)
  if (path === null) return store().pushToast(`"${target.target}" is not in this vault.`, 'info')
  if (!store().notes.has(path)) return store().openFile(path, { newTab, ...(target.subpath && { subpath: target.subpath }) })
  if (target.subpath === '') return store().openPath(path, { newTab })
  openTarget(`${target.target}#${target.subpath}`, bookmarksPath(), newTab)
}

/** A folder is moved a file at a time: what followed is looked at once, when they are all there. */
const TOGETHER_MS = 1_500
let moves: [NotePath, NotePath][] = []
let movedIn = -1
let timer: ReturnType<typeof setTimeout> | undefined
export function moved(from: NotePath, to: NotePath): void {
  const { vaultEpoch } = store()
  if (vaultEpoch !== movedIn) moves = []
  movedIn = vaultEpoch
  moves.push([from, to])
  clearTimeout(timer)
  timer = setTimeout(() => {
    const together = moves
    moves = []
    // Another vault may have been opened since.
    if (store().vaultEpoch === vaultEpoch) void followFolders(together)
  }, TOGETHER_MS)
}

/** The bookmarks of folders that were renamed, each at its new name. `moves` are the files that went along. */
export async function followFolders(moves: readonly (readonly [NotePath, NotePath])[]): Promise<void> {
  const { notes, attachments } = store()
  const text = notes.get(bookmarksPath())?.content ?? ''
  const paths = [...notes.keys(), ...attachments.map((file) => file.path)]
  const renamed: [string, string][] = []
  for (const { target } of allBookmarks(readBookmarks(text))) {
    const asked = target?.kind === 'app' ? readAppLink(target.href) : null
    const folder = asked?.open === 'folder' ? asked.path : ''
    // Something is left in it: files went, and the folder stayed.
    if (folder === '' || paths.some((path) => path.startsWith(`${folder}/`))) continue
    const went = moves.filter(([from]) => from.startsWith(`${folder}/`))
    // Where the file is within the folder says what the folder is called now.
    const now = new Set(
      went.map(([from, to]) => {
        const inside = from.slice(folder.length)
        return to.endsWith(inside) ? to.slice(0, -inside.length) : null
      }),
    )
    const [name] = now
    const came = new Set(went.map(([, to]) => to))
    // A folder that was there before took them in: that is no new name.
    if (now.size === 1 && name && paths.every((path) => !path.startsWith(`${name}/`) || came.has(path))) renamed.push([folder, name])
  }
  if (renamed.length === 0) return
  await editBookmarks((now) => {
    let next = now
    for (const [from, to] of renamed) next = followFolder(next, from, to) ?? next
    return next === now ? null : next
  })
}
