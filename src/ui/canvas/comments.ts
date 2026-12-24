/**
 * SpaceLink — how high a card is for the comment in it. The app makes a card
 * higher as it writes an answer; an AI app that writes in the file may not. So
 * such a card is also drawn as high as its text needs, and the file is left as
 * it is: nobody changes a canvas by looking at it.
 */
import { boxOf } from '../../core/canvas/geometry'
import type { Box } from '../../core/canvas/geometry'
import { kindOf, textIn } from '../../core/canvas/types'
import type { CanvasNode } from '../../core/canvas/types'

const [GRID, GAP] = [20, 40]
/** The highest a talk makes its card: the rest of it is scrolled. */
const HIGHEST = 800

/** How high a card of the width of a comment is for `text`. */
export function heightFor(text: string, most: number, width = 260): number {
  const letters = Math.max(10, Math.floor((width * 30) / 260))
  let lines = 0
  for (const line of text.split('\n').slice(0, 41)) {
    // A Chinese or Korean letter is as wide as two.
    const wide = line.length + (line.match(/[\u1100-\uffff]/g)?.length ?? 0)
    lines += Math.max(1, Math.ceil(wide / letters))
  }
  return Math.min(most, Math.max(60, Math.ceil((36 + 22 * lines) / GRID) * GRID))
}

/** How high `box` can be before it comes near the card below it. */
export function roomFor(box: Box, nodes: readonly CanvasNode[]): number {
  const bottom = box.y + box.height
  let room = Infinity
  for (const node of nodes) {
    const other = boxOf(node)
    if (other.y > bottom && other.x <= box.x + box.width && box.x <= other.x + other.width) {
      room = Math.min(room, Math.floor((other.y - GAP) / GRID) * GRID - box.y)
    }
  }
  return room
}

const needs = new WeakMap<CanvasNode, number>()

/** The height a comment needs; 0 for a card that is none. */
function needOf(node: CanvasNode): number {
  let need = needs.get(node)
  if (need === undefined) {
    const text = kindOf(node) === 'text' ? textIn(node, 'text') : ''
    // Only one that is a comment from its first line: the height of other cards is for who made them.
    need = /^\s*>\s*\[!comment\]/i.test(text) ? heightFor(text, HIGHEST, boxOf(node).width) : 0
    needs.set(node, need)
  }
  return need
}

const drawn = new WeakMap<CanvasNode, CanvasNode>()

/** The cards as they are drawn: the very ones, but for comments that would be cut off. */
export function withTallComments(nodes: readonly CanvasNode[]): readonly CanvasNode[] {
  let all: CanvasNode[] | null = null
  nodes.forEach((node, at) => {
    const need = needOf(node)
    if (need === 0 || need <= node.height) return
    const height = Math.min(need, roomFor(boxOf(node), nodes))
    if (height <= node.height) return
    let tall = drawn.get(node)
    // The same as long as it is, so that it is not drawn again.
    if (tall?.height !== height) drawn.set(node, (tall = { ...node, height }))
    all ??= [...nodes]
    all[at] = tall
  })
  return all ?? nodes
}
