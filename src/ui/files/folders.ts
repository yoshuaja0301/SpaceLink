/**
 * SpaceLink — moving what is in the vault, by dragging it or with "Move to".
 *
 * A folder is only the files in it, so a folder is moved a file at a time. One
 * that has no file yet is in no vault: it is kept here, for this window.
 */
import { create } from 'zustand'

import { isDenied, mayMakeIn, whyNot, whyNotMake } from '../../core/vault/access'
import { isMarkdown } from '../../core/vault/paths'
import { basename, dirname, joinPath, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { isUnfinished, movingFolder } from './unfinished'

/** Stands for whatever a folder may get: a name nobody makes a rule for. */
export const ANY_NOTE = '\u2026.md'

export const isInside = (path: string, folder: string): boolean => (folder === '' ? path.includes('/') : path.startsWith(`${folder}/`))

/** Folders made in this window that hold no file yet. */
export const useEmptyFolders = create<{ folders: readonly string[] }>(() => ({ folders: [] }))

const store = () => useAppStore.getState()

// Another vault was opened: those of the one before are in none.
useAppStore.subscribe((now, before) => {
  if (now.listsOf[0] !== before.listsOf[0]) useEmptyFolders.setState({ folders: [] })
})

/** A folder, or one in it, by the place it has after a move. */
export const movedPath = (path: string, from: string, to: string): string => (path === from || isInside(path, from) ? to + path.slice(from.length) : path)

/** Everything in a folder, the notes first. */
export function filesIn(folder: string): NotePath[] {
  const { notes, attachments } = store()
  return [...[...notes.keys()].sort(), ...attachments.map((file) => file.path)].filter((path) => isInside(path, folder))
}

/** Why this cannot be renamed, moved or deleted, if so. A folder is all that is in it. */
export function whyFixed(path: string, isFolder: boolean): string | null {
  const { adapter } = store()
  if (!isFolder) return whyNot(adapter, path)
  if (!mayMakeIn(adapter, path)) return 'You can read this folder but not change it.'
  return filesIn(path).some((file) => isDenied(adapter, file)) ? 'You are not allowed to change everything in this folder.' : null
}

/**
 * A name may have any sign, but whoever chooses it, or puts something there, should
 * know what a link makes of some. `from`: where the note was; what was said of that is known.
 */
export function sayUnsayable(path: NotePath, from: NotePath): void {
  const parts = path.split('/')
  const isKnown = (nth: number): boolean => nth < parts.length - 1 && isInside(from, parts.slice(0, nth + 1).join('/'))
  const nth = parts.findIndex((part, at) => /[#^[\]|]/.test(part) && !isKnown(at))
  if (nth === -1) return
  const [sign] = /[#^[\]|]/.exec(parts[nth]!)!
  const isFolder = nth < parts.length - 1
  const name = isFolder ? parts[nth]! : basename(path)
  store().pushToast(
    isFolder
      ? `[[Links]] cannot name the folder "${name}" because of the "${sign}" in it. They find its notes by their names alone.`
      : `[[Links]] cannot point to "${name}" because of the "${sign}" in its name.`,
    'info',
  )
}

/* ---- moving --------------------------------------------------------------- */

/** Give a folder another name or place; the links follow once. Whether all of it has that now. */
export async function moveFolder(from: string, to: string): Promise<boolean> {
  const { adapter, pushToast, renameNote, renameFile } = store()
  // Once for the folder, and before the first of its files has gone.
  const refusal = whyFixed(from, true) ?? whyNotMake(adapter, joinPath(to, ANY_NOTE))
  if (refusal !== null) {
    pushToast(refusal, 'error')
    return false
  }
  if (adapter?.models) await import('../keptFolders').then(({ keepUnder }) => keepUnder(adapter.models!, from, to)).catch(() => {})
  // Another vault was opened meanwhile.
  if (store().adapter !== adapter) return false
  const isMoved = await movingFolder(from, to, filesIn(from), (path) => (isMarkdown(path) ? renameNote : renameFile)(path, to + path.slice(from.length)))
  if (!isMoved) return false
  useEmptyFolders.setState(({ folders }) => ({ folders: folders.map((folder) => movedPath(folder, from, to)) }))
  sayUnsayable(joinPath(to, ANY_NOTE), joinPath(from, ANY_NOTE))
  return true
}

/** Put a file or a folder into another folder. Whether it is there now; what is in the way has been said. */
export async function moveInto(source: string, folder: string, isFolder: boolean): Promise<boolean> {
  const { notes, renameNote, renameFile, pushToast } = store()
  const name = source.slice(source.lastIndexOf('/') + 1)
  const target = joinPath(folder, name)
  const isTaken = (path: string): boolean => path.toLowerCase() === target.toLowerCase()
  if (isFolder) {
    if (!isUnfinished(source, target) && [...filesIn(''), ...useEmptyFolders.getState().folders.map((one) => `${one}/`)].some((path) => isTaken(path.slice(0, target.length)) && path[target.length] === '/')) {
      pushToast(`A folder named ${name} already exists there`, 'error')
      return false
    }
    return moveFolder(source, target)
  }
  // It says itself what is in the way, if anything is.
  if (!isMarkdown(source)) return renameFile(source, target)
  if ([...notes.keys()].some(isTaken)) {
    pushToast(`A note named ${name} already exists there`, 'error')
    return false
  }
  const isThere = await renameNote(source, joinPath(folder, `${basename(source)}.md`))
  if (isThere) sayUnsayable(target, source)
  return isThere
}

/** Whether `source` can be put into `folder`, leaving aside what is allowed. */
export const canGoInto = (source: string, folder: string, isFolder: boolean): boolean =>
  // It is there already, or would be in itself.
  dirname(source) !== folder && !(isFolder && (source === folder || isInside(folder, source)))
