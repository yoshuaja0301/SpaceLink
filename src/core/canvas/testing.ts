/** Help for the tests of this folder: canvases to work on, the same on every run. */
import { below, pick } from '../history/testing'
import { readCanvas } from './canvasFile'
import type { CanvasEdge, CanvasModel, CanvasNode } from './types'

export { below, pick, randomFrom } from '../history/testing'

export const card = (id: string, x = 0, y = 0, more: Record<string, unknown> = {}): CanvasNode => ({
  id,
  type: 'text',
  x,
  y,
  width: 200,
  height: 100,
  text: `card ${id}`,
  ...more,
})

export const group = (id: string, x: number, y: number, width: number, height: number): CanvasNode => ({
  id,
  type: 'group',
  x,
  y,
  width,
  height,
})

export const arrow = (
  id: string,
  fromNode: string,
  toNode: string,
  more: Record<string, unknown> = {},
): CanvasEdge => ({
  id,
  fromNode,
  toNode,
  ...more,
})

/** The model of a text that must be sound. */
export function modelOf(text: string): CanvasModel {
  const read = readCanvas(text)
  if (!read.ok) throw new Error(`Line ${read.line}: ${read.message}`)
  return read.model
}

/** Cards in rows, one group for every 20, and an arrow from each card to the next. */
export function bigCanvas(cards: number): CanvasModel {
  const nodes: CanvasNode[] = []
  const across = Math.ceil(Math.sqrt(cards))
  const groups = Math.floor(cards / 20)
  for (let at = 0; at < groups; at += 1)
    nodes.push(group(`g${at}`, (at % 10) * 1000, Math.floor(at / 10) * 600, 980, 580))
  for (let at = groups; at < cards; at += 1)
    nodes.push(
      card(`c${at}`, (at % across) * 240, Math.floor(at / across) * 140, {
        text: `**Card** ${at}\n\n${'word '.repeat(40)}`,
      }),
    )
  const edges = nodes.slice(groups + 1).map((node, at) => arrow(`e${at}`, `c${groups + at}`, node.id))
  return { nodes, edges }
}

/** What a run takes when nothing else holds it up: a quarter of many runs are quicker. */
export function usualTime(run: (turn: number) => unknown, runs = 40): number {
  const times: number[] = []
  for (let turn = 0; turn < runs; turn += 1) {
    const start = performance.now()
    run(turn)
    times.push(performance.now() - start)
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 4)]!
}

const TRAPS = ['__proto__', 'constructor', 'toString', 'nodes', 'edges', '1', '0', '', 'a "b" \\', 'ä𝄞\n']

/** Any JSON value, with the names and numbers that are easily got wrong. */
export function randomValue(random: () => number, depth = 3): unknown {
  const kind = below(random, depth > 0 ? 8 : 6)
  if (kind === 0) return pick(random, [null, true, false])
  if (kind < 3) return pick(random, [0, -1, 1.5, 1e21, 5e-324, 12])
  if (kind < 6) return pick(random, TRAPS)
  if (kind === 6) return Array.from({ length: below(random, 4) }, () => randomValue(random, depth - 1))
  return Object.fromEntries(
    Array.from({ length: below(random, 4) }, () => [pick(random, TRAPS), randomValue(random, depth - 1)]),
  )
}
