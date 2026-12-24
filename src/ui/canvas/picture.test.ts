import { expect, it } from 'vitest'

import { arrow, card, group } from '../../core/canvas/testing'
import { pixelsFor } from './exportImage'
import { THEMED, drawCanvas, wrapped } from './picture'

const byLetter = (text: string): number => text.length * 10

it('breaks a text into lines, and says when there is more', () => {
  expect(wrapped('one two three four', 90, 5, byLetter)).toEqual(['one two', 'three', 'four'])
  const cut = wrapped('one two three four', 90, 2, byLetter)
  expect(cut).toHaveLength(2)
  expect(cut[1]).toMatch(/…$/)
  // A word that is longer than the line is broken too.
  expect(wrapped('abcdefghijkl', 50, 9, byLetter).join('')).toBe('abcdefghijkl')
})

it('is an image of its own: nothing in it is a tag of a card, or asks for a file', () => {
  const { svg, width, height } = drawCanvas(
    {
      nodes: [
        group('g', -40, -40, 400, 400),
        card('a', 0, 0, { text: '<image href="https://x.test/1.png"/> & "b" \u0000', color: '1"/><script>' }),
        { id: 'w', type: 'link', url: 'https://x.test/a?b&c', x: 0, y: 200, width: 200, height: 100 },
        { id: 'p', type: 'file', file: 'a.png', x: 300, y: 200, width: 200, height: 100 },
      ],
      edges: [arrow('e', 'a', 'w', { label: '<b>x</b>' })],
    },
    THEMED,
  )
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(parsed.querySelector('parsererror')).toBeNull()
  expect(parsed.querySelector('image, script, b, a, use, foreignObject, style, [href]')).toBeNull()
  expect(parsed.documentElement.textContent).toContain('<b>x</b>')
  expect([width, height].every((one) => one > 400)).toBe(true)
})

it('is twice as large as the canvas, and never more than a browser can draw', () => {
  expect(pixelsFor(500, 300)).toEqual({ width: 1000, height: 600 })
  const large = pixelsFor(100_000, 50_000)
  expect(large).toEqual({ width: 8192, height: 4096 })
})
