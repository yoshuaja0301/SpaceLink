import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useHeldDown } from './heldDown'

const onMenu = vi.fn()
function Rows() {
  return (
    <div {...useHeldDown()}>
      <div role="treeitem" onContextMenu={(event) => onMenu(event.clientX, event.clientY)}>
        Plan <input aria-label="New name" />
      </div>
    </div>
  )
}
const at = (clientX: number, clientY: number, more = 0) => ({ touches: [{ clientX, clientY }, ...Array.from({ length: more }, () => ({ clientX: 0, clientY: 0 }))] })
const row = () => screen.getByRole('treeitem')

beforeEach(() => {
  vi.useFakeTimers()
  onMenu.mockClear()
  render(<Rows />)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('opens the menu under a finger that is held down, and takes the click that follows', () => {
  fireEvent.touchStart(row(), at(20, 30))
  vi.advanceTimersByTime(300)
  expect(onMenu).not.toHaveBeenCalled()
  vi.advanceTimersByTime(300)
  expect(onMenu.mock.calls).toEqual([[20, 30]])
  const lift = createEvent.touchEnd(row())
  fireEvent(row(), lift)
  expect(lift.defaultPrevented).toBe(true)
})

it('leaves a tap, a scroll, two fingers and a field alone', () => {
  fireEvent.touchStart(row(), at(20, 30))
  const lift = createEvent.touchEnd(row())
  fireEvent(row(), lift)
  expect(lift.defaultPrevented).toBe(false)
  vi.advanceTimersByTime(1000)

  fireEvent.touchStart(row(), at(20, 30))
  fireEvent.touchMove(row(), at(20, 45))
  vi.advanceTimersByTime(1000)

  fireEvent.touchStart(row(), at(20, 30, 1))
  vi.advanceTimersByTime(1000)

  fireEvent.touchStart(screen.getByRole('textbox'), at(20, 30))
  vi.advanceTimersByTime(1000)
  expect(onMenu).not.toHaveBeenCalled()
})

it('does it once where the browser does it by itself', () => {
  fireEvent.touchStart(row(), at(20, 30))
  vi.advanceTimersByTime(300)
  fireEvent.contextMenu(row(), { clientX: 21, clientY: 30 })
  vi.advanceTimersByTime(1000)
  expect(onMenu.mock.calls).toEqual([[21, 30]])
})
