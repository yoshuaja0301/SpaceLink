import { expect, it, vi } from 'vitest'

import { createViewport, showing } from './viewport'

const size = { width: 1000, height: 600 }

it('asks for other cards only when others come near, however much it is moved', () => {
  const viewport = createViewport(() => size)
  const first = viewport.region()
  const heard = vi.fn()
  viewport.subscribe(heard)
  for (let x = 1; x <= 300; x += 1) viewport.set({ x, y: 0, zoom: 1 })
  expect(heard).toHaveBeenCalledTimes(300)
  expect(viewport.region()).toBe(first)
  viewport.set({ x: 480, y: 0, zoom: 1 })
  expect(viewport.region().box.x).toBe(-20)
  // What is seen is always in it, with some room.
  for (const zoom of [0.3, 0.1, 2, 4]) {
    viewport.set({ x: -5000, y: 90, zoom })
    const { box, far } = viewport.region()
    expect(box.x).toBeLessThan(-5000)
    expect(box.x + box.width).toBeGreaterThan(-5000 + 1000 / zoom)
    expect(box.width).toBeLessThanOrEqual((4 * 1000) / zoom)
    expect(far).toBe(zoom < 0.35)
  }
})

it('is moved by the least that shows a card', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  expect(showing(view, size, { x: 100, y: 100, width: 200, height: 100 })).toBe(view)
  expect(showing(view, size, { x: 900, y: 100, width: 200, height: 100 })).toEqual({ x: 124, y: 0, zoom: 1 })
  expect(showing(view, size, { x: -300, y: 100, width: 200, height: 100 })).toEqual({ x: -324, y: 0, zoom: 1 })
})
