/**
 * SpaceLink — what the pointer does on a canvas, as sums.
 *
 * `begin` says what a press starts, and `follow` what is to be seen while the
 * pointer is where it is now. Neither changes anything: a gesture ends in a
 * `change`, which is made to the canvas as it is then, since somebody else may
 * have moved another card meanwhile.
 *
 * Places in a `Press` are pixels from the corner of the sheet.
 */
import {
  boundsOf,
  boxOf,
  curveBetween,
  isInside,
  nearestSide,
  nodeAt,
  nodesById,
  nodesSelectedBy,
  resizeBox,
  sidePoint,
  snapMove,
  snapResize,
  toCanvas,
  zoomAt,
} from '../../core/canvas/geometry'
import type { Box, EdgeEnd, EdgeShape, Guide, Handle, Point, View } from '../../core/canvas/geometry'
import { addPart, hasRoom, moveNodes, partOf, resizeNode, withMembers } from '../../core/canvas/ops'
import { emptyCanvas, kindOf } from '../../core/canvas/types'
import type { CanvasModel, CanvasNode, Side } from '../../core/canvas/types'

export type Hit =
  | { on: 'nothing' }
  | { on: 'card'; id: string }
  /** Inside a group and on none of its cards. */
  | { on: 'group'; id: string }
  | { on: 'dot'; id: string; side: Side }
  | { on: 'handle'; id: string; handle: Handle }
  | { on: 'edge'; id: string }

export interface Press extends Point {
  button: number
  pointer: string
  shift: boolean
  alt: boolean
  /** Ctrl, or Cmd on a Mac. */
  mod: boolean
  /** The space bar is held down. */
  space: boolean
}

export interface Board {
  model: CanvasModel
  view: View
  chosen: ReadonlySet<string>
  /** Nothing here can be changed. */
  locked: boolean
}

export type Gesture =
  | { does: 'view'; from: Point; view: View }
  | { does: 'choose'; from: Point; had: ReadonlySet<string> }
  | { does: 'move'; from: Point; ids: readonly string[]; copies: CanvasModel | null }
  | { does: 'size'; from: Point; id: string; handle: Handle }
  | { does: 'arrow'; id: string; side: Side }

export type Change = (model: CanvasModel) => CanvasModel

export interface Shown {
  view?: View
  /** The cards that are chosen now, by the rectangle or as copies. */
  chosen?: ReadonlySet<string>
  area?: Box
  guides?: readonly Guide[]
  arrow?: { shape: EdgeShape; to: EdgeEnd; over: string | null }
  change?: Change
}

export const ACROSS: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

/** What a press at `press` starts to do once the pointer moves; null for nothing. */
export function begin(hit: Hit, press: Press, board: Board): Gesture | null {
  const { view, chosen, locked } = board
  const from = toCanvas(view, press)
  const moveView: Gesture = { does: 'view', from: { x: press.x, y: press.y }, view }
  if (press.button === 1 || (press.button === 0 && press.space)) return moveView
  if (press.button !== 0) return null
  if (!locked) {
    if (hit.on === 'dot') return { does: 'arrow', id: hit.id, side: hit.side }
    if (hit.on === 'handle') return { does: 'size', from, id: hit.id, handle: hit.handle }
    // With a finger only what is chosen is moved, as most of the sheet can be cards.
    const held = (hit.on === 'card' && press.pointer !== 'touch') || ((hit.on === 'card' || hit.on === 'group') && chosen.has(hit.id))
    if (held) {
      const ids = chosen.has(hit.id) ? [...chosen] : [hit.id]
      return { does: 'move', from, ids, copies: null }
    }
  }
  if (locked || press.pointer === 'touch') return moveView
  return { does: 'choose', from, had: press.shift ? chosen : new Set() }
}

/** What `gesture` shows, and would do, with the pointer at `press`. */
export function follow(gesture: Gesture, press: Press, board: Board): Shown {
  const { view, model } = board
  const at = toCanvas(view, press)
  // Six pixels of the screen, at any zoom.
  const near = { reach: 6 / view.zoom }
  switch (gesture.does) {
    case 'view': {
      const { from, view: was } = gesture
      return { view: { ...was, x: was.x - (press.x - from.x) / was.zoom, y: was.y - (press.y - from.y) / was.zoom } }
    }
    case 'choose': {
      const area = boxAround(gesture.from, at)
      const found = nodesSelectedBy(model.nodes, area).map((node) => node.id)
      return { area, chosen: new Set([...gesture.had, ...found]) }
    }
    case 'move': {
      const { from, ids } = gesture
      let [dx, dy] = [at.x - from.x, at.y - from.y]
      if (press.shift) [dx, dy] = Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy]
      const moving = withMembers(model, ids)
      const bounds = boundsOf(model.nodes.filter((node) => moving.has(node.id)))
      if (!bounds) return {}
      let guides: readonly Guide[] = []
      if (!press.mod) {
        const others = model.nodes.filter((node) => press.alt || !moving.has(node.id))
        const snapped = snapMove({ ...bounds, x: bounds.x + dx, y: bounds.y + dy }, others, near)
        // Kept in its direction, with Shift: that axis alone may still snap.
        const [byX, byY] = [snapped.box.x - bounds.x, snapped.box.y - bounds.y]
        guides = snapped.guides.filter(({ axis }) => !press.shift || (axis === 'x' ? dx : dy) !== 0)
        if (!press.shift || dx !== 0) dx = byX
        if (!press.shift || dy !== 0) dy = byY
      }
      if (!press.alt) return { guides, change: (now) => moveNodes(now, ids, dx, dy) }
      // The same copies in every frame, or they would be new cards each time.
      gesture.copies ??= addPart(emptyCanvas(), partOf(model, ids)).model
      const { copies } = gesture
      const all = copies.nodes.map((node) => node.id)
      return { guides, chosen: new Set(all), change: (now) => withCopies(now, moveNodes(copies, all, dx, dy)) }
    }
    case 'size': {
      const node = nodesById(model.nodes).get(gesture.id)
      if (!node) return {}
      const { id, handle, from } = gesture
      const raw = resizeBox(boxOf(node), handle, { x: at.x - from.x, y: at.y - from.y }, press.shift)
      if (press.shift || press.mod) return { change: (now) => resizeNode(now, id, raw) }
      const others = model.nodes.filter((other) => other !== node)
      const { box, guides } = snapResize(raw, handle, others, near)
      return { guides, change: (now) => resizeNode(now, id, box) }
    }
    case 'arrow': {
      const start = nodesById(model.nodes).get(gesture.id)
      if (!start) return {}
      const over = targetAt(model, at, gesture.id, 24 / view.zoom)
      const to: EdgeEnd = over ? sidePoint(boxOf(over), nearestSide(boxOf(over), at)) : { ...at, side: ACROSS[gesture.side] }
      const shape = curveBetween(sidePoint(boxOf(start), gesture.side), to, { from: false, to: true })
      return { arrow: { shape, to, over: over?.id ?? null } }
    }
  }
}

const withCopies = (model: CanvasModel, copies: CanvasModel): CanvasModel =>
  hasRoom(model, copies.nodes.length, copies.edges.length)
    ? { ...model, nodes: [...model.nodes, ...copies.nodes], edges: [...model.edges, ...copies.edges] }
    : model

const boxAround = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
})

/** The card an arrow let go here goes to. A group only near its edge: in the middle of it there is room for a new card. */
export function targetAt(model: CanvasModel, at: Point, from: string, near: number): CanvasNode | null {
  const over = nodeAt(
    model.nodes.filter((node) => node.id !== from),
    at,
  )
  if (!over || kindOf(over) !== 'group') return over
  const { x, y, width, height } = boxOf(over)
  const inner = { x: x + near, y: y + near, width: width - 2 * near, height: height - 2 * near }
  return inner.width > 0 && inner.height > 0 && isInside(at, inner) ? null : over
}

/* ---- two fingers --------------------------------------------------------- */

export interface Pinch {
  view: View
  middle: Point
  apart: number
}

const middleBetween = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

export const beginPinch = (view: View, a: Point, b: Point): Pinch => ({
  view,
  middle: middleBetween(a, b),
  apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
})

/** The view with the two fingers at `a` and `b`: what was between them stays between them. */
export function followPinch({ view, middle, apart }: Pinch, a: Point, b: Point): View {
  const now = middleBetween(a, b)
  const zoomed = zoomAt(view, middle, (view.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / apart)
  return { ...zoomed, x: zoomed.x - (now.x - middle.x) / zoomed.zoom, y: zoomed.y - (now.y - middle.y) / zoomed.zoom }
}

/* ---- the wheel ----------------------------------------------------------- */

export interface Wheel extends Point {
  dx: number
  dy: number
  /** As in `WheelEvent`: 0 pixels, 1 lines, 2 pages. */
  unit: number
  shift: boolean
  /** Ctrl or Cmd; also what a touchpad sends for two fingers moved apart. */
  zoom: boolean
}

export function wheeled(view: View, wheel: Wheel, pageHeight: number): View {
  const unit = wheel.unit === 1 ? 32 : wheel.unit === 2 ? pageHeight : 1
  const [dx, dy] = [wheel.dx * unit, wheel.dy * unit]
  // A notch of a wheel is 100 or more, and a touchpad sends a few at a time.
  if (wheel.zoom) return zoomAt(view, wheel, view.zoom * Math.exp(-Math.max(-80, Math.min(80, dy)) / 200))
  const across = wheel.shift && dx === 0
  return { ...view, x: view.x + (across ? dy : dx) / view.zoom, y: view.y + (across ? 0 : dy) / view.zoom }
}
