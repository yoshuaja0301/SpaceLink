/** SpaceLink — a canvas as a PNG, saved like any download. */
import type { CanvasModel } from '../../core/canvas/types'
import { drawCanvas, inksNow } from './picture'

/** Twice the size, for a sharp screen and for paper, */
const SCALE = 2
/** but no longer than this on any side: past it browsers give an empty picture. */
export const MOST_PIXELS = 8192

export function pixelsFor(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(SCALE, MOST_PIXELS / width, MOST_PIXELS / height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function pictureOf(model: CanvasModel, theme: Element): Promise<Blob> {
  const { svg, width, height } = drawCanvas(model, inksNow(theme))
  const size = pixelsFor(width, height)
  const image = new Image()
  // As a data address: a drawing at one of its own (`blob:`) makes the canvas unreadable in some browsers.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await image.decode()
  const canvas = document.createElement('canvas')
  ;[canvas.width, canvas.height] = [size.width, size.height]
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot draw it.')
  context.drawImage(image, 0, 0, size.width, size.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('It is too large for this browser.')
  return blob
}

export async function savePicture(model: CanvasModel, name: string, theme: Element): Promise<void> {
  const url = URL.createObjectURL(await pictureOf(model, theme))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name}.png`
  document.body.append(link)
  link.click()
  link.remove()
  // It is read while it is saved, which can take as long as somebody thinks about the folder.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
