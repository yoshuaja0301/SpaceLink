/**
 * SpaceLink — the vault behind what is drawn in the editor: what a link in a
 * callout leads to, the text of an embedded note, and what a click there does.
 * The editor itself knows nothing of a vault; `Editor.tsx` hands it this.
 */
import type { EditorView } from '@codemirror/view'

import { leadOf, leadsAlike, resolveLinkTarget } from '../../core/graph/index'
import { resolveFileTarget } from '../../core/graph/paths'
import { onPartReady } from '../../core/markdown/ready'
import { clickTask, renderMarkdown } from '../../core/markdown/render'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { followLink } from '../followLink'
import { ownerIn } from '../noteLinks'
import { watchPictures } from '../useRenderContext'
import { blocks, frameOf, redrawBlocks, rereadBlocks } from './blocks/drawnBlocks'
import type { BlockPlace } from './blocks/types'
import { refreshDecorations } from './markdownDecorations'
import type { EditorSetupOptions } from './setup'

const HAS_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i
const HAS_LINK = /\[\[|\]\(/
/** Every key in any note changes the notes; what embeds one is drawn anew after a pause. */
const REDRAW_AFTER = 300

/** A note a link leads to. A file is none, also when a note of a like name is found for it. */
function noteOf(target: string, from: NotePath): NotePath | null {
  const { index, attachments } = useAppStore.getState()
  const note = resolveLinkTarget(target, from, index)
  return note !== null && note === leadOf(target, from, index, attachments) ? note : null
}

function clickBox(box: HTMLElement, place: BlockPlace): void {
  const line = Number(box.dataset.line)
  const owner = ownerIn(box, place.path)
  if (!Number.isInteger(line) || line < 0) return
  if (box.closest('.embed')) {
    // Of another note, whose lines are counted from its own first one.
    void useAppStore.getState().changeNote(owner, (text) => {
      const changed = clickTask(text, line)
      return changed === text ? null : changed
    })
    return
  }
  const range = place.range()
  const { state } = place.view
  if (!range || !place.mayWrite) return
  const number = state.doc.lineAt(range.from).number + line
  if (number > state.doc.lines) return
  const { from, to, text } = state.doc.line(number)
  const insert = clickTask(text, 0)
  if (insert !== text) place.view.dispatch({ changes: { from, to, insert }, userEvent: 'input.toggleTask' })
}

function onClick(event: MouseEvent, place: BlockPlace): boolean {
  const target = event.target as Element
  const box = target.closest<HTMLElement>('.task-item input[type="checkbox"]')
  const page = frameOf(target)
  if (box) {
    // The Markdown says what is ticked, not the page.
    event.preventDefault()
    clickBox(box, place)
    return true
  }
  if (!page || followLink(target, { page, path: place.path, newTab: event.metaKey || event.ctrlKey }) === null) return false
  event.preventDefault()
  return true
}

/** What `createEditorExtensions` needs to draw the blocks of a note, and what keeps the drawings fresh. */
export function noteDrawing(
  path: () => NotePath,
  view: () => EditorView | null,
): { blocks: NonNullable<EditorSetupOptions['blocks']>; close: () => void } {
  let redrawing: ReturnType<typeof setTimeout> | null = null
  const redraw = (): void => {
    redrawing = null
    view()?.dispatch({ effects: [refreshDecorations.of(null), redrawBlocks.of(null)] })
  }
  const redrawIn = (delay: number): void => {
    if (redrawing !== null) clearTimeout(redrawing)
    redrawing = setTimeout(redraw, delay)
  }
  const pictures = watchPictures(() => redrawIn(0))
  const stops = [
    onPartReady(() => redrawIn(0)),
    useAppStore.subscribe((state, before) => {
      if (state.settings.strictLineBreaks !== before.settings.strictLineBreaks) redrawIn(0)
      // The index comes behind the notes when many arrive, so it is not the notes that tell this.
      const leadElsewhere = state.attachments !== before.attachments || !leadsAlike(state.index, before.index)
      if (state.notes === before.notes && !leadElsewhere) return
      const shown = view()
      if (!shown) return
      const drawn = shown.state.field(blocks, false)?.drawn ?? []
      // What is written here is in none of them, except where a note shows a part of itself.
      const isOwn = state.notes.get(path()) !== before.notes.get(path())
      if (drawn.some(({ source, block }) => source.includes('![[') && (!isOwn || block.info === ''))) redrawIn(REDRAW_AFTER)
      if (!leadElsewhere) return
      // An embed can lead to a note now, or to none, and so can the links in what is drawn.
      setTimeout(() => view()?.dispatch({ effects: rereadBlocks.of(null) }))
      if (drawn.some(({ source }) => HAS_LINK.test(source))) redrawIn(0)
    }),
  ]
  return {
    blocks: {
      path,
      isNote: (target) => target === '' || noteOf(target, path()) !== null,
      onClick,
      render: (markdown, names) =>
        renderMarkdown(markdown, {
          currentPath: path(),
          whole: names,
          showProperties: false,
          breaks: !useAppStore.getState().settings.strictLineBreaks,
          resolveLink: noteOf,
          resolveFile: (target, from) => resolveFileTarget(target, from, useAppStore.getState().attachments),
          getEmbedContent: (note) => useAppStore.getState().notes.get(note)?.content ?? null,
          resolveAsset: (target, from) => (HAS_SCHEME.test(target.trim()) ? target.trim() : pictures.of(target, from)),
        }),
    },
    close() {
      if (redrawing !== null) clearTimeout(redrawing)
      stops.forEach((stop) => stop())
      pictures.close()
    },
  }
}
