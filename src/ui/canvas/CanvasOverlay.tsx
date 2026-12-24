/**
 * SpaceLink — what lies over the cards while somebody works on them: what is
 * chosen, the dots and corners to drag, the guides, the rectangle, a new arrow.
 *
 * All of it keeps its size on the screen at any zoom, by `--canvas-zoom`.
 */
import type { CSSProperties, JSX } from 'react'
import { useCallback, useRef } from 'react'

import { boxOf, sidePoint } from '../../core/canvas/geometry'
import type { Box, EdgeShape, Guide, Handle, View } from '../../core/canvas/geometry'
import { SIDES } from '../../core/canvas/types'
import type { CanvasNode } from '../../core/canvas/types'
import { useNarrow } from '../bases/useBase'
import { placeStyle } from './CanvasCard'
import { Arrow } from './CanvasEdges'
import { useFollowsView, useIsRoomy } from './viewport'

const HANDLES: readonly Handle[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']

export interface CanvasOverlayProps {
  /** Those that can be seen. */
  chosen: readonly CanvasNode[]
  /** With corners to drag. */
  sized: CanvasNode | null
  /** With dots an arrow can be drawn from. */
  dotted: CanvasNode | null
  /** What a new arrow would go to. */
  target: CanvasNode | null
  guides: readonly Guide[]
  area: Box | null
  arrow: EdgeShape | null
}

/** A card less high than this on the screen would be hidden under its own dots. */
const LEAST = 28
const LEAST_TOUCHED = 56

const guideStyle = ({ axis, at, from, to }: Guide): CSSProperties =>
  axis === 'x' ? { transform: `translate(${at}px, ${from}px)`, height: to - from } : { transform: `translate(${from}px, ${at}px)`, width: to - from }

export function CanvasOverlay({ chosen, target, guides, area, arrow, ...given }: CanvasOverlayProps): JSX.Element {
  const least = useNarrow() ? LEAST_TOUCHED : LEAST
  const sized = useIsRoomy(given.sized, least) ? given.sized : null
  const dotted = useIsRoomy(given.dotted, least) ? given.dotted : null
  const layer = useRef<HTMLDivElement | null>(null)
  const last = useRef(0)
  const onView = useCallback(({ zoom }: View): void => {
    if (last.current === zoom) return
    last.current = zoom
    layer.current!.style.setProperty('--canvas-zoom', String(zoom))
  }, [])
  useFollowsView(layer, onView)
  return (
    <div ref={layer} className="canvas-overlay" aria-hidden="true">
      {arrow && (
        <svg className="canvas-edges is-new" width="1" height="1" focusable="false">
          <Arrow shape={arrow} />
        </svg>
      )}
      {chosen.map((node) => (
        <div key={node.id} className="canvas-outline" style={placeStyle(boxOf(node))} />
      ))}
      {target && <div className="canvas-outline is-target" style={placeStyle(boxOf(target))} />}
      {sized && (
        <div className="canvas-frame" style={placeStyle(boxOf(sized))}>
          {HANDLES.map((handle) => (
            <div key={handle} className={`canvas-handle is-${handle}`} data-handle={handle} data-of={sized.id} />
          ))}
        </div>
      )}
      {dotted &&
        SIDES.map((side) => {
          const { x, y } = sidePoint(boxOf(dotted), side)
          return (
            <div
              key={side}
              className={`canvas-dot is-${side}`}
              style={{ transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(calc(1 / var(--canvas-zoom)))` }}
              data-dot={side}
              data-of={dotted.id}
            />
          )
        })}
      {guides.map((guide) => (
        <div key={guide.axis} className={`canvas-guide is-${guide.axis}`} style={guideStyle(guide)} />
      ))}
      {area && <div className="canvas-area" style={placeStyle(area)} />}
    </div>
  )
}
