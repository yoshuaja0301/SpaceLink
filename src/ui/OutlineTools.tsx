/**
 * SpaceLink — what the outline does besides showing the headings: moving a
 * section with all that is under it, and the footnotes of the note.
 */
import type {
  ButtonHTMLAttributes,
  DragEvent as ReactDragEvent,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { Footnote } from '../core/footnotes'
import { footnotesOf } from '../core/footnotes'
import { toPlainText } from '../core/markdown/parse'
import { headingsOf, moveSection, placesFor, sectionEnd, stepOf } from '../core/sections'
import type { HeadingRef, NotePath } from '../types'
import { useAppStore } from '../state/store'
import { ContextMenu } from './ContextMenu'
import { editorOfNote } from './editorOfNote'
import { Icon } from './Icon'
import { useContextMenu } from './useContextMenu'

/** Its own type: dropped on a note or a folder, a section is nothing. */
const DRAG_TYPE = 'application/x-spacelink-section'

/**
 * Move section `index` of a note to before heading `at`, in its editor if it is
 * open in one, so that it is a step to undo there. Whether it was moved.
 */
function move(path: NotePath, index: number, at: number): boolean {
  const { notes, setNoteContent } = useAppStore.getState()
  const content = notes.get(path)?.content
  if (content === undefined) return false
  const view = editorOfNote(path)
  if (view?.state.readOnly) return false
  const text = view ? view.state.doc.toString() : content
  const step = moveSection(text, index, at)
  if (!step) return false
  const { from, to, insert } = step
  if (view) view.dispatch({ changes: { from, to, insert }, userEvent: 'move' })
  else setNoteContent(path, text.slice(0, from) + insert + text.slice(to))
  return true
}

export interface MovableHeadingsProps {
  path: NotePath
  headings: readonly HeadingRef[]
  /** Those that match the filter. */
  visible: readonly HeadingRef[]
  /** Draws one of them. */
  row: (heading: HeadingRef, more: ButtonHTMLAttributes<HTMLButtonElement>) => JSX.Element
}

export function MovableHeadings({ path, headings, visible, row }: MovableHeadingsProps): JSX.Element {
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()
  const listRef = useRef<HTMLDivElement | null>(null)
  const [said, setSaid] = useState('')
  /** The section that is dragged, and before which heading it would land. */
  const [dragged, setDragged] = useState<number | null>(null)
  const [landing, setLanding] = useState<number | null>(null)
  /** The heading that gets the focus back once the list is drawn anew. */
  const focusNext = useRef<number | null>(null)
  useLayoutEffect(() => {
    const index = focusNext.current
    focusNext.current = null
    if (index !== null) listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus()
  }, [headings])
  useEffect(() => {
    setSaid('')
    setDragged(null)
    setLanding(null)
  }, [path])

  const moveTo = (index: number, at: number | null, way: string): void => {
    const heading = headings[index]
    if (!heading) return
    if (at === null) {
      setSaid(`"${heading.text}" is ${way === 'up' ? 'first' : 'last'} there already.`)
      return
    }
    // The list may be a moment behind what is being typed.
    const text = editorOfNote(path)?.state.doc.toString() ?? useAppStore.getState().notes.get(path)?.content ?? ''
    const same = headingsOf(text).map((one) => one.text).join('\n') === headings.map((one) => one.text).join('\n')
    const place = at < index ? at : at - (sectionEnd(headings, index) - index)
    focusNext.current = place
    if (same && move(path, index, at)) {
      setSaid(`"${heading.text}" is moved ${way}.`)
      return
    }
    focusNext.current = null
    useAppStore.getState().pushToast(`"${heading.text}" cannot be moved there.`, 'info')
  }
  const step = (index: number, way: -1 | 1): void => moveTo(index, stepOf(headings, index, way), way === -1 ? 'up' : 'down')

  const showMenu = (event: ReactMouseEvent, index: number): void => {
    // Asked for with a key, it opens below the row.
    const box = event.currentTarget.getBoundingClientRect()
    const byKey = event.clientX === 0 && event.clientY === 0
    openMenu(
      {
        clientX: byKey ? box.left : event.clientX,
        clientY: byKey ? box.bottom : event.clientY,
        preventDefault: () => event.preventDefault(),
        stopPropagation: () => event.stopPropagation(),
      },
      ([-1, 1] as const).map((way) => ({
        id: way === -1 ? 'up' : 'down',
        label: way === -1 ? 'Move up' : 'Move down',
        disabled: stepOf(headings, index, way) === null,
        onSelect: () => step(index, way),
      })),
    )
  }

  const onRowKey = (event: ReactKeyboardEvent, index: number): void => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    event.stopPropagation()
    step(index, event.key === 'ArrowUp' ? -1 : 1)
  }

  const onDragOver = (event: ReactDragEvent, index: number): void => {
    if (dragged === null) return
    const { top, height } = event.currentTarget.getBoundingClientRect()
    const places = placesFor(headings, dragged)
    // In the lower half of a row it lands after that section.
    const at = event.clientY < top + height / 2 ? index : sectionEnd(headings, index)
    const place = places.includes(at) ? at : null
    setLanding(place)
    if (place === null) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  }
  const endDrag = (): void => {
    setDragged(null)
    setLanding(null)
  }

  return (
    <>
      <div className="outline-list" ref={listRef} onDragLeave={() => setLanding(null)}>
        {visible.map((heading) => {
          const index = headings.indexOf(heading)
          const lands =
            landing === null
              ? ''
              : landing === index
                ? ' is-before'
                : landing === headings.length && index === headings.length - 1
                  ? ' is-after'
                  : ''
          return (
            <div
              key={`${heading.line}:${heading.slug}`}
              className={`outline-row${dragged === index ? ' is-dragged' : ''}${lands}`}
              // Among some of the headings a place says nothing about the note.
              draggable={visible.length === headings.length}
              onContextMenu={(event) => showMenu(event, index)}
              onDragStart={(event) => {
                event.dataTransfer?.setData(DRAG_TYPE, String(index))
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
                setDragged(index)
              }}
              onDragOver={(event) => onDragOver(event, index)}
              onDrop={(event) => {
                if (dragged === null || landing === null) return
                event.preventDefault()
                moveTo(dragged, landing, landing < dragged ? 'up' : 'down')
                endDrag()
              }}
              onDragEnd={endDrag}
            >
              {row(heading, {
                'data-index': index,
                'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
                onKeyDown: (event: ReactKeyboardEvent) => onRowKey(event, index),
              } as ButtonHTMLAttributes<HTMLButtonElement>)}
              <button
                type="button"
                className="outline-more"
                aria-label={`Move ${heading.text}`}
                aria-haspopup="menu"
                onClick={(event) => showMenu(event, index)}
              >
                <Icon name="more" size={14} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="tools-spoken" role="status">
        {said}
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} />
    </>
  )
}

/* ---- footnotes ------------------------------------------------------ */

/** What is wrong with a footnote, if anything. */
const faultOf = ({ definition, mark, text }: Footnote): string | null =>
  !definition || text.trim() === '' ? 'No text' : mark ? null : 'No mark in the note'

export function OutlineFootnotes({ path, focusPane }: { path: NotePath; focusPane: () => void }): JSX.Element | null {
  const content = useDeferredValue(useAppStore((state) => state.notes.get(path)?.content ?? ''))
  const footnotes = useMemo(() => footnotesOf(content), [content])

  const revealFootnote = (footnote: Footnote): void => {
    const place = footnote.definition ?? footnote.mark
    if (!place) return
    focusPane()
    window.dispatchEvent(new CustomEvent('spacelink:reveal-line', { detail: { path, line: place.line } }))
    if (footnote.number === null) return
    // The reading view goes to the heading above it. Its own list has the text itself.
    for (const page of document.querySelectorAll<HTMLElement>('.preview-host')) {
      if (page.dataset.note !== path) continue
      const own = [...page.querySelectorAll('.footnote-item')].filter((item) => !item.closest('.embed'))
      own[footnote.number - 1]?.scrollIntoView?.({ block: 'center' })
    }
  }

  if (footnotes.length === 0) return null
  return (
    <section className="outline-footnotes" aria-labelledby="outline-footnotes">
      <h3 id="outline-footnotes">Footnotes</h3>
      <ul>
        {footnotes.map((footnote) => {
          const fault = faultOf(footnote)
          return (
            <li key={`${footnote.label}:${footnote.mark?.offset ?? footnote.definition?.offset}`}>
              <button type="button" className="outline-footnote" onClick={() => revealFootnote(footnote)}>
                <span className="outline-footnote-number">{footnote.number ?? footnote.label}</span>
                <span className="outline-footnote-text">{toPlainText(footnote.text)}</span>
                {fault && <span className="outline-footnote-fault">{fault}</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
