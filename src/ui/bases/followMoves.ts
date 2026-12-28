/**
 * SpaceLink — a file or a folder got another name, and the bases that name it in
 * a formula or a filter follow: the files, and those that are a block in a note.
 *
 * As the canvases do (`canvas/followMoves.ts`): one after the other in the
 * background, each in the text it has at that moment, with what is unsaved in it.
 */
import { relinkBase, relinkBlocks, relinker, type FolderMove, type Relink } from '../../core/bases/relink'
import { knownBefore, type Move } from '../../core/graph/moves'
import { isDenied } from '../../core/vault/access'
import { indexNow, plainName, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { basesIn, changeBases, withBase } from '../changeMany'

const store = () => useAppStore.getState()

/** Whether the base at `path` would be another with the links as they are now. */
const isStale = (path: NotePath, relink: Relink): Promise<boolean> => withBase(path, (text) => text !== null && relinkBase(text, relink) !== text)

/** The moves in the order they were made. */
export async function followMoves(moves: readonly Move[], folders: readonly FolderMove[]): Promise<void> {
  const { vaultEpoch, attachments, adapter, notes, pushToast } = store()
  if (!adapter?.writable) return
  const relink = relinker(moves, folders, knownBefore(notes, attachments, moves), { index: indexNow(), files: attachments })
  const isHere = (): boolean => store().vaultEpoch === vaultEpoch
  const failed: string[] = []
  let denied = 0

  for (const path of basesIn()) {
    const stale = await isStale(path, relink)
    if (!isHere()) return
    if (!stale) continue
    if (isDenied(adapter, path)) denied += 1
    else failed.push(...(await changeBases([path], (_, text) => relinkBase(text, relink))).failed)
    if (!isHere()) return
  }
  for (const { path, content } of [...notes.values()]) {
    if (relinkBlocks(content, relink) === content) continue
    if (isDenied(adapter, path)) denied += 1
    else if ((await store().changeNote(path, (text) => relinkBlocks(text, relink))) === 'failed') failed.push(path)
    if (!isHere()) return
  }

  if (denied > 0) {
    // As it is said of the notes with a link to it.
    const [{ from, to }, ...others] = (folders.length > 0 ? folders : moves) as [FolderMove, ...FolderMove[]]
    const was = others.length > 0 ? 'the old names' : plainName(from) === plainName(to) ? from.replace(/\.md$/i, '') : plainName(from)
    pushToast(`${denied === 1 ? '1 base' : `${denied} bases`} you are not allowed to change still show${denied === 1 ? 's' : ''} ${was}.`, 'info')
  }
  const [first, ...rest] = failed
  if (first === undefined) return
  const more = rest.length === 0 ? '' : ` ${rest.length === 1 ? 'One other base has' : `${rest.length} other bases have`} the old name too.`
  pushToast(`Could not update the link in "${first.slice(first.lastIndexOf('/') + 1).replace(/\.md$/i, '')}".${more}`, 'error')
}
