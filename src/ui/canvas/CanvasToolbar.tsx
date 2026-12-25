/** SpaceLink — the bar under a canvas. On a phone it shows signs only, and what is left out is behind "More". */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'

import { zoomAt } from '../../core/canvas/geometry'
import { isTab } from '../focus'
import { Sign } from './signs'
import type { SignName } from './signs'
import type { Sheet } from './useSheet'
import { useViewport, useZoom } from './viewport'

const STEP = 1.25

interface ToolProps {
  sign: SignName
  label: string
  /** Words beside the sign, where there is room. */
  words?: boolean
  pressed?: boolean
  disabled?: boolean
  run(): void
}

function Tool({ sign, label, words = false, pressed, disabled = false, run }: ToolProps): JSX.Element {
  return (
    <button
      type="button"
      className="canvas-tool"
      aria-label={label}
      aria-pressed={pressed}
      title={words ? undefined : label}
      // Greyed out and still there: a button that goes while it has the focus takes the keys along.
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && run()}
    >
      <Sign name={sign} />
      {words && <span className="canvas-tool-words">{label}</span>}
    </button>
  )
}

export interface CanvasToolbarProps {
  sheet: Sheet
  narrow: boolean
  bar: RefObject<HTMLDivElement | null>
  onMore(button: DOMRect): void
  /** Shift+Tab at the first button goes back to the sheet, and not into a card. */
  onBack(): void
}

export function CanvasToolbar({ sheet, narrow, bar, onMore, onBack }: CanvasToolbarProps): JSX.Element {
  const viewport = useViewport()
  const zoom = useZoom()
  const { canChange, readOnly, locked } = sheet
  const zoomBy = (factor: number): void => {
    const { width, height } = viewport.size()
    viewport.set(zoomAt(viewport.get(), { x: width / 2, y: height / 2 }, viewport.get().zoom * factor))
  }
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (!isTab(event) || !event.shiftKey || event.target !== bar.current?.querySelector('button')) return
    event.preventDefault()
    onBack()
  }
  return (
    <div ref={bar} className="canvas-bar" role="toolbar" aria-label="Canvas" onKeyDown={onKeyDown}>
      {canChange && (
        <div className="canvas-bar-part">
          <Tool sign="card" label="Card" words run={() => sheet.addText()} />
          <Tool sign="file" label="Note" words run={() => sheet.pickNote()} />
          <Tool sign="image" label="File" words run={() => sheet.pickFile()} />
          <Tool sign="group" label="Group" words run={sheet.addGroup} />
        </div>
      )}
      {readOnly !== null && <p className="canvas-bar-note">{readOnly}</p>}
      {readOnly === null && locked && <p className="canvas-bar-note">This canvas is locked.</p>}
      <div className="canvas-bar-part is-right">
        {!narrow && (
          <>
            <button type="button" className="canvas-tool canvas-zoom" title="Full size" aria-label={`${Math.round(zoom * 100)}%, show at full size`} onClick={() => sheet.show('full')}>
              {Math.round(zoom * 100)}%
            </button>
            <Tool sign="plus" label="Zoom in" run={() => zoomBy(STEP)} />
            <Tool sign="minus" label="Zoom out" run={() => zoomBy(1 / STEP)} />
          </>
        )}
        <Tool sign="fit" label="Fit" words={!narrow} run={() => sheet.show('all')} />
        {canChange && (
          <>
            <Tool sign="undo" label="Undo" disabled={!sheet.canUndo} run={() => sheet.step('undo')} />
            <Tool sign="redo" label="Redo" disabled={!sheet.canRedo} run={() => sheet.step('redo')} />
          </>
        )}
        {readOnly === null && (!narrow || locked) && (
          <Tool sign={locked ? 'lock' : 'unlock'} label="Lock" words={!narrow} pressed={locked} run={() => sheet.lock(!locked)} />
        )}
        <Tool sign="more" label="More" run={() => onMore(bar.current!.querySelector('.canvas-tool:last-child')!.getBoundingClientRect())} />
      </div>
    </div>
  )
}
