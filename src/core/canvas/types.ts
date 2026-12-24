/**
 * SpaceLink — the parts of a canvas.
 *
 * A canvas is a `.canvas` file in the open JSON Canvas 1.0 format
 * (https://jsoncanvas.org/spec/1.0/): cards on an endless sheet, and arrows
 * between them. The format calls them nodes and edges, and so do the types.
 *
 * A model is never changed in place: every change gives a new one that shares
 * all that stayed the same. Undo and the tests for "is this another card now"
 * rest on that.
 *
 * What a model holds is what the file holds, and a file can hold anything. Only
 * `id`, `x`, `y`, `width` and `height` of a card are checked by `readCanvas`.
 * The rest goes through the functions below before it is drawn or opened.
 */

export type Side = 'top' | 'right' | 'bottom' | 'left'

export interface CanvasNode {
  id: string
  /** `text`, `file`, `link` or `group`; anything else is kept and drawn as a grey box. */
  type: string
  x: number
  y: number
  width: number
  height: number
  color?: string
  [key: string]: unknown
}

export interface CanvasEdge {
  id: string
  fromNode: string
  toNode: string
  fromSide?: Side
  toSide?: Side
  /** `none` when it is not there. */
  fromEnd?: 'none' | 'arrow'
  /** `arrow` when it is not there. */
  toEnd?: 'none' | 'arrow'
  color?: string
  label?: string
  [key: string]: unknown
}

export interface CanvasModel {
  /** From the back to the front. */
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  [key: string]: unknown
}

export type CanvasReadResult = { ok: true; model: CanvasModel } | { ok: false; line?: number; message: string }

/** More than this is not opened, and not made here. */
export const MOST_NODES = 5000
export const MOST_EDGES = 10_000
export const MOST_BYTES = 5 * 1024 * 1024

export const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left']

export const emptyCanvas = (): CanvasModel => ({ nodes: [], edges: [] })

/** 16 characters `0-9a-f`. */
export function newCanvasId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export type NodeKind = 'text' | 'file' | 'link' | 'group' | 'unknown'

export function kindOf(node: CanvasNode): NodeKind {
  const type: unknown = node.type
  return type === 'text' || type === 'file' || type === 'link' || type === 'group' ? type : 'unknown'
}

/** A text of a card or an arrow; `''` when it is missing or is no text. */
export function textIn(item: CanvasNode | CanvasEdge, key: string): string {
  const value = Object.hasOwn(item, key) ? item[key] : undefined
  return typeof value === 'string' ? value : ''
}

/**
 * One of the six colours of the format, or a colour in hex. Anything else gives
 * null: it would go into a style as it is, and could carry an address there.
 */
export function colorOf(item: CanvasNode | CanvasEdge): string | null {
  const color = textIn(item, 'color')
  return /^(?:[1-6]|#[0-9a-f]{3}|#[0-9a-f]{6})$/i.test(color) ? color : null
}

/** The address of a web card, if it is one a browser may be sent to. */
export function addressOf(node: CanvasNode): string | null {
  try {
    const url = new URL(textIn(node, 'url'))
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

export function sideOf(edge: CanvasEdge, end: 'from' | 'to'): Side | null {
  const side = textIn(edge, end === 'from' ? 'fromSide' : 'toSide')
  return SIDES.find((known) => known === side) ?? null
}

export function hasArrow(edge: CanvasEdge, end: 'from' | 'to'): boolean {
  return end === 'from' ? textIn(edge, 'fromEnd') === 'arrow' : textIn(edge, 'toEnd') !== 'none'
}
