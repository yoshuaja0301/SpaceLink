/**
 * SpaceLink — a list whose rows are put in order: dragged by the grip, or moved
 * with "Move up" and "Move down".
 */
import type { JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { useRef, useState } from 'react'

export interface OrderListProps<T> {
  label: string
  items: readonly T[]
  keyOf(item: T): string
  /** What a row is called, for its grip. */
  nameOf(item: T): string
  /** `to` is the place in the list as it will be. Without it nothing can be moved. */
  onMove?(from: number, to: number): void
  children(item: T, index: number): ReactNode
}

export function OrderList<T>({ label, items, keyOf, nameOf, onMove, children }: OrderListProps<T>): JSX.Element {
  const list = useRef<HTMLUListElement | null>(null)
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)

  const take = (event: ReactPointerEvent<HTMLElement>, from: number): void => {
    if (event.button !== 0 || !onMove) return
    event.preventDefault()
    const grip = event.currentTarget
    grip.setPointerCapture?.(event.pointerId)
    let to = from
    setDrag({ from, to })
    const move = (now: PointerEvent): void => {
      const rows = [...(list.current?.children ?? [])]
      const under = rows.findIndex((row) => now.clientY < row.getBoundingClientRect().bottom)
      to = under < 0 ? rows.length - 1 : under
      setDrag({ from, to })
    }
    const stop = (end: PointerEvent): void => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', stop)
      grip.removeEventListener('pointercancel', stop)
      setDrag(null)
      if (end.type === 'pointerup' && to !== from) onMove(from, to)
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', stop)
    grip.addEventListener('pointercancel', stop)
  }

  return (
    <ul ref={list} className="base-order" role="list" aria-label={label}>
      {items.map((item, index) => {
        const lands = drag !== null && drag.to === index && drag.to !== drag.from
        return (
          <li
            key={keyOf(item)}
            className={[drag?.from === index ? 'is-dragged' : '', lands ? (drag.to > drag.from ? 'lands-after' : 'lands-before') : ''].join(' ').trim() || undefined}
          >
            {onMove && items.length > 1 && (
              // The keyboard has "Move up" and "Move down" beside it.
              <span className="base-grip" aria-hidden="true" title={`Drag ${nameOf(item)}`} onPointerDown={(event) => take(event, index)}>
                <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor">
                  {[3, 8, 13].map((y) => [2.5, 7.5].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" />))}
                </svg>
              </span>
            )}
            {children(item, index)}
          </li>
        )
      })}
    </ul>
  )
}

/** The two moves, for whoever does not drag. */
export function MoveButtons({ index, count, onMove }: { index: number; count: number; onMove(from: number, to: number): void }): JSX.Element {
  return (
    <>
      <button type="button" className="btn" disabled={index === 0} onClick={() => onMove(index, index - 1)}>
        Move up
      </button>
      <button type="button" className="btn" disabled={index === count - 1} onClick={() => onMove(index, index + 1)}>
        Move down
      </button>
    </>
  )
}

/** `items` with one of them in another place. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.filter((_, index) => index !== from)
  next.splice(to, 0, items[from]!)
  return next
}
