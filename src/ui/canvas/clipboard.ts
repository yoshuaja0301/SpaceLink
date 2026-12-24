/** SpaceLink — cards on the clipboard: as the text of a canvas, so that another tab or another app can take them. */
import { readCanvas, textOf } from '../../core/canvas/canvasFile'
import { newCanvasId } from '../../core/canvas/types'
import type { CanvasModel, CanvasNode } from '../../core/canvas/types'

/** The last part copied here, for when the browser does not let the clipboard be read. */
let kept: CanvasModel | null = null
export const keptPart = (): CanvasModel | null => kept

export function partAsText(part: CanvasModel): string {
  kept = part
  return textOf(part, '')
}

/** The cards in `text` when it is a part of a canvas; null for any other text. */
export function partIn(text: string): CanvasModel | null {
  // Cheap to see first, as anything at all can be pasted.
  if (!/^\s*\{/.test(text) || !text.includes('"nodes"')) return null
  const read = readCanvas(text)
  return read.ok && read.model.nodes.length > 0 ? read.model : null
}

/** An address by itself, as it is copied out of a browser. */
export function addressIn(text: string): string | null {
  const only = text.trim()
  if (!/^https?:\/\/\S+$/i.test(only)) return null
  try {
    return new URL(only).href
  } catch {
    return null
  }
}

export const SIZES = {
  text: { width: 260, height: 100 },
  note: { width: 400, height: 400 },
  media: { width: 400, height: 300 },
  sound: { width: 320, height: 110 },
  link: { width: 320, height: 130 },
  group: { width: 500, height: 400 },
} as const

/** A new card with its middle at `x`, `y`. */
export function newCard(type: CanvasNode['type'], size: keyof typeof SIZES, at: { x: number; y: number }, more: Record<string, unknown>): CanvasNode {
  const { width, height } = SIZES[size]
  return { id: newCanvasId(), type, x: Math.round(at.x - width / 2), y: Math.round(at.y - height / 2), width, height, ...more }
}
