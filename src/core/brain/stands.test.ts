/** Where the cells of the folders stand. What they look like together is in `places.test.ts`. */
import { expect, it } from 'vitest'

import { standsOf } from './stands'
import type { Cell } from './stands'

it('a place that is none keeps nobody from the others', () => {
  const begun = performance.now()
  const cells: Cell[] = [{ key: 'A', reach: 1 }, { key: 'B', reach: 1, put: { at: [NaN, NaN, NaN], turn: 0 } }, { key: 'C', reach: 1 }]
  expect(standsOf(cells)).toHaveLength(3)
  expect(performance.now() - begun).toBeLessThan(2000)
})

it('however many are put on one place, each finds a free one', () => {
  const cells = Array.from({ length: 250 }, (_, i): Cell => ({ key: `Folder ${i}`, reach: 1, put: { at: [0, 0, 0], turn: i } }))
  const at = standsOf(cells)
  let least = Infinity
  at.forEach(([x, y], a) => at.slice(a + 1).forEach(([u, v]) => (least = Math.min(least, Math.hypot(x - u, y - v)))))
  expect(least).toBeGreaterThanOrEqual(2)
})
