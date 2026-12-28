/**
 * SpaceLink — a file got another name, and the cards that show it or have a
 * link to it in their text follow.
 *
 * Every canvas is read for that, one after the other and in the background, and
 * changed through the same document its own tab would use, so a canvas that is
 * open with unsaved cards loses nothing.
 */
import { readCanvas, writeCanvas } from '../../core/canvas/canvasFile'
import { mergeCanvas } from '../../core/canvas/merge'
import { replaceFile } from '../../core/canvas/ops'
import { knownBefore, relinker } from '../../core/canvas/relink'
import type { Move } from '../../core/canvas/relink'
import { textIn } from '../../core/canvas/types'
import type { CanvasModel } from '../../core/canvas/types'
import { isDenied } from '../../core/vault/access'
import { documentAt, openDocument, saveDocument, setDocumentText } from '../../state/documents'
import { indexNow, plainName, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { ownLinks } from '../files/unfinished'
import { moveLock } from './lock'

type Relink = (model: CanvasModel, canvas: NotePath, haveFollowed: boolean) => CanvasModel

/**
 * What the links in the texts have to be, by the notes and files as they are at
 * this moment. Worked out when the first link is met: it takes an index of the
 * whole vault as it was before, and most canvases have no link in a text.
 */
function relinkFor(moves: readonly Move[]): Relink {
  const { notes, attachments } = useAppStore.getState()
  const index = indexNow()
  let relink: Relink | null = null
  return (model, canvas, haveFollowed) => {
    if (!model.nodes.some((node) => /\[\[|\]\(|\]:|^cover *:/m.test(textIn(node, 'text')))) return model
    relink ??= relinker(moves, knownBefore(notes, attachments, moves), { index, files: attachments })
    return relink(model, canvas, haveFollowed)
  }
}

/** Whether nothing is left to be done. `denied`: something is, and this reader may not do it. */
async function updateOne(path: NotePath, moves: readonly Move[], relink: Relink): Promise<boolean | 'denied'> {
  const release = openDocument(path, mergeCanvas)
  try {
    // It is read in the queue of the document, and this comes after it.
    await saveDocument(path)
    const doc = documentAt(path)
    // Gone meanwhile, or not a canvas that can be read: there is no card to change.
    if (!doc || doc.status === 'missing') return true
    if (doc.status !== 'ready') return false
    const read = readCanvas(doc.text)
    if (!read.ok) return true
    const next = relink(moves.reduce((model, { from, to }) => replaceFile(model, from, to), read.model), path, ownLinks.haveFollowed(path, doc.text))
    if (next === read.model) return true
    if (doc.readOnly) return isDenied(useAppStore.getState().adapter, path) && 'denied'
    ownLinks.willFollow(new Map([[path, doc.text]]))
    setDocumentText(path, writeCanvas(next, doc.text))
    await saveDocument(path)
    return documentAt(path)?.dirty === false
  } catch {
    return false
  } finally {
    release()
  }
}

/** The moves in the order they were made: a file can have been moved twice. */
export async function followMoves(moves: readonly Move[]): Promise<void> {
  for (const { from, to } of moves) moveLock(from, to)
  const { vaultEpoch, attachments, adapter } = useAppStore.getState()
  if (!adapter?.writable) return
  const relink = relinkFor(moves)
  const failed: NotePath[] = []
  let denied = 0
  for (const { path } of attachments) {
    if (!/\.canvas$/i.test(path)) continue
    const done = await updateOne(path, moves, relink)
    if (useAppStore.getState().vaultEpoch !== vaultEpoch) return
    if (done === 'denied') denied += 1
    else if (!done) failed.push(path)
  }
  if (denied > 0) {
    // As it is said of the notes with a link to it.
    const [{ from, to }, ...others] = moves as [Move, ...Move[]]
    const was = others.length > 0 ? 'the old names' : plainName(from) === plainName(to) ? from.replace(/\.md$/i, '') : plainName(from)
    const canvases = denied === 1 ? '1 canvas' : `${denied} canvases`
    useAppStore.getState().pushToast(`${canvases} you are not allowed to change still show${denied === 1 ? 's' : ''} ${was}.`, 'info')
  }
  const [first, ...rest] = failed
  if (first === undefined) return
  const more = rest.length === 0 ? '' : ` ${rest.length === 1 ? 'One other canvas has' : `${rest.length} other canvases have`} the old name too.`
  useAppStore.getState().pushToast(`Could not update the link in "${plainName(first)}.canvas".${more}`, 'error')
}
