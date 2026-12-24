/**
 * SpaceLink — a canvas as one drawing: boxes, arrows and plain text. For the
 * picture that is saved, and for `![[Plan.canvas]]` in a note.
 *
 * It is an SVG written out as text. All that comes from the file is escaped, and
 * nothing in it is fetched: pictures and notes on the canvas stand there by name.
 */
import { boundsOf, boxOf, edgeShape, nodesById } from '../../core/canvas/geometry'
import type { Box, Point } from '../../core/canvas/geometry'
import { addressOf, colorOf, kindOf, textIn } from '../../core/canvas/types'
import type { CanvasModel, CanvasNode } from '../../core/canvas/types'
import { toPlainText } from '../../core/markdown/parse'
import { foreignKind, kindName, nameOf } from './words'

export type Ink = 'paper' | 'card' | 'group' | 'line' | 'text' | 'faint' | 'arrow' | '1' | '2' | '3' | '4' | '5' | '6'

/** What each part is painted with: a variable of the theme, or the value it has now. */
export type Inks = Readonly<Record<Ink, string>>

const VARIABLES: Inks = {
  paper: '--bg-primary',
  card: '--bg-secondary',
  group: '--bg-tertiary',
  line: '--border-strong',
  text: '--text-normal',
  faint: '--text-muted',
  arrow: '--text-faint',
  '1': '--canvas-red',
  '2': '--canvas-orange',
  '3': '--canvas-yellow',
  '4': '--canvas-green',
  '5': '--canvas-cyan',
  '6': '--canvas-purple',
}

/** Follows the theme by itself: for a drawing that is part of the page. */
export const THEMED = Object.fromEntries(Object.entries(VARIABLES).map(([ink, name]) => [ink, `var(${name})`])) as Inks

/** The colours as they are on the screen now, for a file. */
export function inksNow(element: Element): Inks {
  const style = getComputedStyle(element)
  return Object.fromEntries(
    Object.entries(VARIABLES).map(([ink, name]) => [ink, style.getPropertyValue(name).trim() || 'currentcolor']),
  ) as Inks
}

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif'
const SIZE = 14
const LINE = 20
const INSET = 12
/** Around everything. */
const MARGIN = 40
/** Of one card. A longer text goes on in the canvas. */
const MOST_CHARACTERS = 4000

type Measure = (text: string) => number

let measure: Measure | undefined

/** How wide a text is; about as wide where there is nothing to measure with. */
function measurer(): Measure {
  if (measure) return measure
  const context = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null
  if (context) context.font = `${SIZE}px ${FONT}`
  measure = context ? (text) => context.measureText(text).width : (text) => text.length * SIZE * 0.55
  return measure
}

/** `text` in lines of at most `width`, and of these only so many. */
export function wrapped(text: string, width: number, most: number, wide: Measure = measurer()): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (let word of paragraph.split(/\s+/)) {
      if (lines.length > most) break
      if (line !== '' && wide(`${line} ${word}`) <= width) {
        line = `${line} ${word}`
        continue
      }
      if (line !== '') lines.push(line)
      // A word wider than the card, an address for one, is cut where it has to be.
      while (wide(word) > width && word.length > 1) {
        let end = Math.max(1, Math.floor((word.length * width) / wide(word)))
        while (end > 1 && wide(word.slice(0, end)) > width) end -= 1
        lines.push(word.slice(0, end))
        word = word.slice(end)
        if (lines.length > most) break
      }
      line = word
    }
    lines.push(line)
  }
  if (lines.length <= most) return lines
  const shown = lines.slice(0, most)
  if (shown.length > 0) shown[shown.length - 1] = `${shown.at(-1)!.replace(/\s*\S?$/, '')}…`
  return shown
}

/** XML has no place at all for most control characters, nor for half a character. */
const escaped = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '')
    .replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`)

function wordsOf(node: CanvasNode): { title: string; text: string } {
  switch (kindOf(node)) {
    case 'text':
      return { title: '', text: toPlainText(textIn(node, 'text').slice(0, MOST_CHARACTERS)) }
    case 'file':
      return { title: nameOf(node), text: kindName(node).replace(/ card$/, '') }
    case 'link':
      return { title: nameOf(node), text: addressOf(node) ?? '' }
    case 'group':
      return { title: textIn(node, 'label'), text: '' }
    default:
      return { title: foreignKind(node), text: '' }
  }
}

export interface Drawing {
  /** The whole `<svg>`. */
  svg: string
  width: number
  height: number
}

export function drawCanvas(model: CanvasModel, inks: Inks): Drawing {
  const bounds = boundsOf(model.nodes) ?? { x: 0, y: 0, width: 200, height: 100 }
  const box: Box = {
    x: bounds.x - MARGIN,
    y: bounds.y - MARGIN,
    width: Math.max(1, bounds.width) + 2 * MARGIN,
    height: Math.max(1, bounds.height) + 2 * MARGIN,
  }
  const inkOf = (color: string | null, or: Ink): string => (color === null ? inks[or] : color.startsWith('#') ? color : inks[color as Ink])
  const line = (at: Point, text: string, more = ''): string =>
    `<text x="${at.x}" y="${at.y}" style="fill:${inks.text}"${more}>${escaped(text)}</text>`

  const drawNode = (node: CanvasNode): string => {
    const { x, y, width, height } = boxOf(node)
    const color = colorOf(node)
    const isGroup = kindOf(node) === 'group'
    const { title, text } = wordsOf(node)
    const stroke = inkOf(color, 'line')
    const fill = color === null ? inks[isGroup ? 'group' : 'card'] : stroke
    // Behind a thin wash of a colour is the card itself, or the arrows would shine through.
    const base = color === null || isGroup ? '' : `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" style="fill:${inks.card}"/>`
    const wash = isGroup ? (color === null ? 0.45 : 0.1) : color === null ? 1 : 0.14
    const parts = [
      `${base}<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" style="fill:${fill};fill-opacity:${wash};stroke:${stroke}"/>`,
    ]
    const room = Math.max(0, width - 2 * INSET)
    let top = y + INSET + SIZE
    if (title !== '' && room > SIZE) {
      parts.push(line({ x: x + INSET, y: top }, wrapped(title, room, 1)[0] ?? '', ' font-weight="600"'))
      top += LINE
    }
    const most = Math.floor((y + height - top) / LINE) + 1
    if (text !== '' && room > SIZE && most > 0) {
      for (const one of wrapped(text, room, most)) {
        if (one !== '') parts.push(line({ x: x + INSET, y: top }, one))
        top += LINE
      }
    }
    return parts.join('')
  }

  const byId = nodesById(model.nodes)
  const edges = model.edges.map((edge) => {
    const shape = edgeShape(edge, byId)
    if (!shape) return ''
    const ink = inkOf(colorOf(edge), 'arrow')
    const heads = [shape.heads.from, shape.heads.to].map((head) =>
      head ? `<polygon points="${head.map((at) => `${at.x},${at.y}`).join(' ')}" style="fill:${ink}"/>` : '',
    )
    const [label] = wrapped(textIn(edge, 'label'), 240, 1)
    const wide = label ? measurer()(label) + 12 : 0
    const named = label
      ? `<rect x="${shape.middle.x - wide / 2}" y="${shape.middle.y - 11}" width="${wide}" height="22" rx="4" style="fill:${inks.paper}"/>` +
        line({ x: shape.middle.x, y: shape.middle.y + 5 }, label, ' text-anchor="middle"')
      : ''
    return `<path d="${shape.path}" style="fill:none;stroke:${ink};stroke-width:2"/>${heads.join('')}${named}`
  })

  const groups = model.nodes.filter((node) => kindOf(node) === 'group')
  const cards = model.nodes.filter((node) => kindOf(node) !== 'group')
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.x} ${box.y} ${box.width} ${box.height}" width="${box.width}" height="${box.height}" font-family="${escaped(FONT)}" font-size="${SIZE}">` +
    `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" style="fill:${inks.paper}"/>` +
    [...groups.map(drawNode), ...edges, ...cards.map(drawNode)].join('') +
    '</svg>'
  return { svg, width: box.width, height: box.height }
}
