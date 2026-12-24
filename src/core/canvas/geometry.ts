/**
 * SpaceLink — where things are on a canvas.
 *
 * Pure sums: nothing here knows the page. All of it can run on every frame of
 * a drag with thousands of cards. A place in a file may be any number, so all
 * places are read through `boxOf`, and nothing here gives back a number that
 * is not finite.
 */
import { SIDES, hasArrow, kindOf, sideOf } from './types'
import type { CanvasEdge, CanvasNode, Side } from './types'

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Box extends Point, Size {}

/** Browsers lose their way in styles beyond some 30 million pixels. */
const FAR = 10_000_000

export const between = (least: number, value: number, most: number): number => Math.min(most, Math.max(least, value))

/** Where a card is, moved in from places no screen can show. */
export function boxOf(node: Box): Box {
  return {
    x: between(-FAR, node.x, FAR),
    y: between(-FAR, node.y, FAR),
    width: between(0, node.width, FAR),
    height: between(0, node.height, FAR),
  }
}

export const middleOf = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

export function isInside(point: Point, box: Box): boolean {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height
}

export function touches(a: Box, b: Box): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

/** The box around all of them; null around nothing. */
export function boundsOf(nodes: Iterable<Box>): Box | null {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const node of nodes) {
    const box = boxOf(node)
    left = Math.min(left, box.x)
    top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
  }
  return left === Infinity ? null : { x: left, y: top, width: right - left, height: bottom - top }
}

const byId = new WeakMap<readonly CanvasNode[], ReadonlyMap<string, CanvasNode>>()

/** The cards by id. Worked out once for each list, since a list is never changed. */
export function nodesById(nodes: readonly CanvasNode[]): ReadonlyMap<string, CanvasNode> {
  let map = byId.get(nodes)
  if (!map) byId.set(nodes, (map = new Map(nodes.map((node) => [node.id, node]))))
  return map
}

// Arrows.

export interface EdgeEnd extends Point {
  side: Side
}

export interface EdgeShape {
  from: EdgeEnd
  to: EdgeEnd
  /** The two points that bend the curve between them. */
  bend: [Point, Point]
  /** For the `d` of an SVG path. */
  path: string
  /** The middle of the curve, for the label. */
  middle: Point
  /** The corners of each head; null where there is none. */
  heads: { from: Point[] | null; to: Point[] | null }
}

const OUTWARD: Record<Side, Point> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
}

/** The middle of a side. */
export function sidePoint(box: Box, side: Side): EdgeEnd {
  const middle = middleOf(box)
  const out = OUTWARD[side]
  return { x: middle.x + (out.x * box.width) / 2, y: middle.y + (out.y * box.height) / 2, side }
}

/** The side whose middle is nearest, for an arrow let go over a card. */
export function nearestSide(box: Box, point: Point): Side {
  const away = (side: Side): number => distance(sidePoint(box, side), point)
  return SIDES.reduce((best, side) => (away(side) < away(best) ? side : best))
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/** Where an arrow leaves and arrives. A side the file does not give is the one that makes it shortest. */
export function edgeEnds(
  edge: CanvasEdge,
  nodes: ReadonlyMap<string, CanvasNode>,
): { from: EdgeEnd; to: EdgeEnd } | null {
  const [start, stop] = [nodes.get(edge.fromNode), nodes.get(edge.toNode)]
  if (!start || !stop) return null
  const [startBox, stopBox] = [boxOf(start), boxOf(stop)]
  const [fromSide, toSide] = [sideOf(edge, 'from'), sideOf(edge, 'to')]
  const starts = (fromSide ? [fromSide] : SIDES).map((side) => sidePoint(startBox, side))
  const stops = (toSide ? [toSide] : SIDES).map((side) => sidePoint(stopBox, side))
  let best = { from: starts[0]!, to: stops[0]! }
  let shortest = Infinity
  for (const from of starts)
    for (const to of stops) {
      const length = (from.x - to.x) ** 2 + (from.y - to.y) ** 2
      if (length < shortest) [best, shortest] = [{ from, to }, length]
    }
  return best
}

const HEAD = { length: 12, half: 6 }

/** How far a curve goes straight out of a card at most, before it bends. */
const MOST_REACH = 180

/** Everything needed to draw an arrow; null when one of its cards is not there. */
export function edgeShape(edge: CanvasEdge, nodes: ReadonlyMap<string, CanvasNode>): EdgeShape | null {
  const ends = edgeEnds(edge, nodes)
  if (!ends) return null
  return curveBetween(ends.from, ends.to, { from: hasArrow(edge, 'from'), to: hasArrow(edge, 'to') })
}

/** The curve between two ends; also for an arrow that is still being drawn. */
export function curveBetween(from: EdgeEnd, to: EdgeEnd, arrows: { from: boolean; to: boolean }): EdgeShape {
  // It leaves a card straight, further the longer it is, but never in a wide loop.
  const reach = between(24, distance(from, to) / 2, MOST_REACH)
  const out = (end: EdgeEnd): Point => ({
    x: end.x + OUTWARD[end.side].x * reach,
    y: end.y + OUTWARD[end.side].y * reach,
  })
  const bend: [Point, Point] = [out(from), out(to)]
  const [a, b] = bend
  return {
    from,
    to,
    bend,
    path: `M${short(from.x)},${short(from.y)}C${short(a.x)},${short(a.y)} ${short(b.x)},${short(b.y)} ${short(to.x)},${short(to.y)}`,
    middle: { x: (from.x + 3 * a.x + 3 * b.x + to.x) / 8, y: (from.y + 3 * a.y + 3 * b.y + to.y) / 8 },
    heads: { from: arrows.from ? headAt(from) : null, to: arrows.to ? headAt(to) : null },
  }
}

const short = (value: number): number => Math.round(value * 10) / 10

/** A triangle with its tip on the side of the card. */
function headAt(end: EdgeEnd): Point[] {
  const out = OUTWARD[end.side]
  const foot = { x: end.x + out.x * HEAD.length, y: end.y + out.y * HEAD.length }
  return [
    { x: end.x, y: end.y },
    { x: foot.x + out.y * HEAD.half, y: foot.y + out.x * HEAD.half },
    { x: foot.x - out.y * HEAD.half, y: foot.y - out.x * HEAD.half },
  ]
}

/** How many straight pieces stand for a curve when the pointer is measured against it. */
const STEPS = 24

/** How far a point is from a curve, or `Infinity` when that is more than `within`. */
export function distanceToEdge(shape: EdgeShape, point: Point, within: number): number {
  const { from, to, bend } = shape
  const [a, b] = bend
  // The curve never leaves the box around its four points.
  if (
    point.x < Math.min(from.x, a.x, b.x, to.x) - within ||
    point.x > Math.max(from.x, a.x, b.x, to.x) + within ||
    point.y < Math.min(from.y, a.y, b.y, to.y) - within ||
    point.y > Math.max(from.y, a.y, b.y, to.y) + within
  )
    return Infinity
  let nearest = Infinity
  let last: Point = from
  for (let step = 1; step <= STEPS; step += 1) {
    const t = step / STEPS
    const u = 1 - t
    const [c0, c1, c2, c3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    const next = { x: c0 * from.x + c1 * a.x + c2 * b.x + c3 * to.x, y: c0 * from.y + c1 * a.y + c2 * b.y + c3 * to.y }
    nearest = Math.min(nearest, distanceToLine(point, last, next))
    last = next
  }
  return nearest <= within ? nearest : Infinity
}

function distanceToLine(point: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : between(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length, 1)
  return distance(point, { x: a.x + t * dx, y: a.y + t * dy })
}

// What is under the pointer.

/** The front card at a point. A group only where no card is, since it lies around its cards. */
export function nodeAt(nodes: readonly CanvasNode[], point: Point): CanvasNode | null {
  const here = (node: CanvasNode): boolean => isInside(point, boxOf(node))
  return (
    nodes.findLast((node) => kindOf(node) !== 'group' && here(node)) ??
    nodes.findLast((node) => kindOf(node) === 'group' && here(node)) ??
    null
  )
}

/** Whether a point is near the box around two cards: rules out most arrows before their curve is worked out. */
const maybeNear = (a: Box, b: Box, point: Point, near: number): boolean =>
  point.x >= Math.min(a.x, b.x) - near &&
  point.x <= Math.max(a.x + a.width, b.x + b.width) + near &&
  point.y >= Math.min(a.y, b.y) - near &&
  point.y <= Math.max(a.y + a.height, b.y + b.height) + near

/** The arrow nearest to a point, at most `within` away. Divide by the zoom to mean pixels of the screen. */
export function edgeAt(
  edges: readonly CanvasEdge[],
  nodes: readonly CanvasNode[],
  point: Point,
  within: number,
): CanvasEdge | null {
  const known = nodesById(nodes)
  let best: CanvasEdge | null = null
  let nearest = within
  for (const edge of edges) {
    const [start, stop] = [known.get(edge.fromNode), known.get(edge.toNode)]
    if (!start || !stop || !maybeNear(boxOf(start), boxOf(stop), point, MOST_REACH + within)) continue
    const shape = edgeShape(edge, known)
    if (!shape) continue
    const away = distanceToEdge(shape, point, nearest)
    // Of two that are equally near, the later one lies in front.
    if (away <= nearest) [best, nearest] = [edge, away]
  }
  return best
}

/** The cards that show in `box`, for what has to be in the page at all. */
export const nodesTouching = (nodes: readonly CanvasNode[], box: Box): CanvasNode[] =>
  nodes.filter((node) => touches(boxOf(node), box))

/**
 * What a rectangle drawn with the pointer selects. A group must be in it as a
 * whole: otherwise nobody could select some of the cards in a group.
 */
export function nodesSelectedBy(nodes: readonly CanvasNode[], box: Box): CanvasNode[] {
  return nodesTouching(nodes, box).filter((node) => {
    if (kindOf(node) !== 'group') return true
    const { x, y, width, height } = boxOf(node)
    return isInside({ x, y }, box) && isInside({ x: x + width, y: y + height }, box)
  })
}

// The view.

/** The place of the canvas at the top left of the screen, and how large a pixel of it is there. */
export interface View extends Point {
  zoom: number
}

export const LEAST_ZOOM = 0.05
export const MOST_ZOOM = 4

export const toScreen = (view: View, point: Point): Point => ({
  x: (point.x - view.x) * view.zoom,
  y: (point.y - view.y) * view.zoom,
})

export const toCanvas = (view: View, point: Point): Point => ({
  x: view.x + point.x / view.zoom,
  y: view.y + point.y / view.zoom,
})

/** What a screen of this size shows. */
export const seenBy = (view: View, size: Size): Box => ({
  x: view.x,
  y: view.y,
  width: size.width / view.zoom,
  height: size.height / view.zoom,
})

/** Another zoom, with the place under `at` (on the screen) staying under it. */
export function zoomAt(view: View, at: Point, zoom: number): View {
  const next = Number.isFinite(zoom) ? between(LEAST_ZOOM, zoom, MOST_ZOOM) : view.zoom
  const kept = toCanvas(view, at)
  return { x: kept.x - at.x / next, y: kept.y - at.y / next, zoom: next }
}

/** The view that shows `bounds` in the middle of a screen, whole, and not larger than it is. */
export function fit(bounds: Box | null, size: Size, space = 40): View {
  const { x, y } = bounds ? middleOf(bounds) : { x: 0, y: 0 }
  const across = Math.max(1, size.width - 2 * space) / Math.max(1, bounds?.width ?? 1)
  const down = Math.max(1, size.height - 2 * space) / Math.max(1, bounds?.height ?? 1)
  const zoom = between(LEAST_ZOOM, Math.min(across, down), 1)
  return { x: x - size.width / 2 / zoom, y: y - size.height / 2 / zoom, zoom }
}

// Snapping.

export const GRID = 20

/** A line to show while something snaps to it. */
export interface Guide {
  /** `x`: it stands upright at that `x`; `y`: it lies at that `y`. */
  axis: 'x' | 'y'
  at: number
  from: number
  to: number
}

export interface SnapOptions {
  /** How near a line has to be. Divide by the zoom to mean pixels of the screen. */
  reach?: number
  /** Cards further away than this do not count. */
  near?: number
}

type Axis = 'x' | 'y'

const spanOf = (box: Box, axis: Axis): [start: number, size: number] =>
  axis === 'x' ? [box.x, box.width] : [box.y, box.height]

const isNear = (a: Box, b: Box, near: number): boolean =>
  touches({ x: a.x - near, y: a.y - near, width: a.width + 2 * near, height: a.height + 2 * near }, b)

/**
 * The step that brings one of `mine` onto an edge or the middle of a near card,
 * else `mine[0]` onto the grid.
 */
function snapAxis(
  axis: Axis,
  mine: readonly number[],
  box: Box,
  others: readonly Box[],
  reach: number,
): { by: number; guide: Guide | null } {
  let by = 0
  let least = Infinity
  let hit: { at: number; other: Box } | null = null
  for (const other of others) {
    const [start, size] = spanOf(other, axis)
    for (const at of [start, start + size / 2, start + size])
      for (const own of mine) {
        const away = Math.abs(at - own)
        if (away <= reach && away < least) [by, least, hit] = [at - own, away, { at, other }]
      }
  }
  if (!hit) return { by: Math.round(mine[0]! / GRID) * GRID - mine[0]!, guide: null }
  const across = axis === 'x' ? 'y' : 'x'
  const [a, aSize] = spanOf(box, across)
  const [b, bSize] = spanOf(hit.other, across)
  return { by, guide: { axis, at: hit.at, from: Math.min(a, b), to: Math.max(a + aSize, b + bSize) } }
}

const nearOnes = (box: Box, others: readonly Box[], near: number): Box[] =>
  others.map(boxOf).filter((other) => isNear(box, other, near))

/** Where a box that is dragged to `box` comes to rest, and the lines it rests on. `others` are not dragged. */
export function snapMove(box: Box, others: readonly Box[], options: SnapOptions = {}): { box: Box; guides: Guide[] } {
  const { reach = 6, near = 400 } = options
  const close = nearOnes(box, others, near)
  const lines = (axis: Axis): number[] => {
    const [start, size] = spanOf(box, axis)
    return [start, start + size / 2, start + size]
  }
  const x = snapAxis('x', lines('x'), box, close, reach)
  const y = snapAxis('y', lines('y'), box, close, reach)
  return {
    box: { ...box, x: box.x + x.by, y: box.y + y.by },
    guides: [x.guide, y.guide].filter((guide) => guide !== null),
  }
}

/** The corner or side a card is resized by, as on a compass. */
export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

export const LEAST_WIDTH = 60
export const LEAST_HEIGHT = 40

/** A box after its handle was dragged by this much. The side across from the handle stays where it is. */
export function resizeBox(box: Box, handle: Handle, by: Point, keepShape = false): Box {
  const [west, north] = [handle.includes('w'), handle.includes('n')]
  const [across, down] = [west || handle.includes('e'), north || handle.includes('s')]
  let width = across ? Math.max(LEAST_WIDTH, box.width + (west ? -by.x : by.x)) : box.width
  let height = down ? Math.max(LEAST_HEIGHT, box.height + (north ? -by.y : by.y)) : box.height
  if (keepShape && box.width > 0 && box.height > 0) {
    const wanted = Math.max(across ? width / box.width : 0, down ? height / box.height : 0)
    const scale = Math.max(wanted, LEAST_WIDTH / box.width, LEAST_HEIGHT / box.height)
    ;[width, height] = [box.width * scale, box.height * scale]
  }
  return {
    x: west ? box.x + box.width - width : box.x,
    y: north ? box.y + box.height - height : box.y,
    width,
    height,
  }
}

/** Like `snapMove`, for a box that is being resized: only the sides that move snap. */
export function snapResize(
  box: Box,
  handle: Handle,
  others: readonly Box[],
  options: SnapOptions = {},
): { box: Box; guides: Guide[] } {
  const { reach = 6, near = 400 } = options
  const close = nearOnes(box, others, near)
  const by = { x: 0, y: 0 }
  const guides: Guide[] = []
  const snap = (axis: Axis, at: number): void => {
    const { by: step, guide } = snapAxis(axis, [at], box, close, reach)
    by[axis] = step
    if (guide) guides.push(guide)
  }
  if (handle.includes('w')) snap('x', box.x)
  if (handle.includes('e')) snap('x', box.x + box.width)
  if (handle.includes('n')) snap('y', box.y)
  if (handle.includes('s')) snap('y', box.y + box.height)
  return { box: resizeBox(box, handle, by), guides }
}
