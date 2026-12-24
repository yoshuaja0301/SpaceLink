/** SpaceLink — what a card is called, on the screen, in a list and to a screen reader. */
import { addressOf, kindOf, textIn } from '../../core/canvas/types'
import type { CanvasModel, CanvasNode } from '../../core/canvas/types'
import { mediaKindOf } from '../../core/mediaKinds'
import { plainName } from '../../state/store'

/** Of a text in a list or a label. */
const LONGEST = 80

export const isNoteCard = (node: CanvasNode): boolean => kindOf(node) === 'file' && /\.md$/i.test(textIn(node, 'file'))

/** The first line that says something, without the marks of Markdown. */
function firstLine(text: string): string {
  for (const line of text.slice(0, 2000).split('\n')) {
    const said = line
      .replace(/^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?/, '')
      .replace(/!?\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~=]{2,}|[*`]/g, '')
      .trim()
    if (/[\p{L}\p{N}]/u.test(said)) return clipped(said)
  }
  return ''
}

const clipped = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text)

/** The kind of a card of another program, by its own word. In the file it can be anything at all, or not there. */
export const foreignKind = ({ type }: CanvasNode): string => (typeof type === 'string' && type.trim() !== '' ? clipped(type) : 'Unknown kind')

const names = new WeakMap<CanvasNode, string>()

export function nameOf(node: CanvasNode): string {
  let name = names.get(node)
  if (name === undefined) names.set(node, (name = findName(node)))
  return name
}

function findName(node: CanvasNode): string {
  switch (kindOf(node)) {
    case 'text':
      return firstLine(textIn(node, 'text')) || 'Empty card'
    case 'file': {
      const part = textIn(node, 'subpath').replace(/^#\^?/, '')
      const name = plainName(textIn(node, 'file')).replace(/\.(?:md|canvas|base)$/i, '')
      return part && isNoteCard(node) ? `${name}: ${part}` : name || 'No file'
    }
    case 'link': {
      const address = addressOf(node)
      return address ? new URL(address).host : clipped(textIn(node, 'url')) || 'No address'
    }
    case 'group':
      return clipped(textIn(node, 'label')) || 'Group'
    default:
      return foreignKind(node)
  }
}

/** `Text card`, `Picture card`, `Group`. */
export function kindName(node: CanvasNode): string {
  const kind = kindOf(node)
  if (kind === 'text') return 'Text card'
  if (kind === 'link') return 'Web page card'
  if (kind === 'group') return 'Group'
  if (kind === 'unknown') return 'Card of another program'
  const file = textIn(node, 'file').toLowerCase()
  if (file.endsWith('.md')) return 'Note card'
  if (file.endsWith('.base')) return 'Base card'
  if (file.endsWith('.canvas')) return 'Canvas card'
  const media = { picture: 'Picture card', pdf: 'PDF card', audio: 'Sound card', video: 'Video card', text: 'File card' }
  return media[mediaKindOf(file) ?? 'text']
}

export const plural = (count: number, one: string, more = `${one}s`): string =>
  `${count.toLocaleString('en')} ${count === 1 ? one : more}`

export interface Arrows {
  out: number
  in: number
}

const counts = new WeakMap<CanvasModel['edges'], ReadonlyMap<string, Arrows>>()

/** How many arrows leave and reach each card that has any. */
export function arrowsOf(edges: CanvasModel['edges']): ReadonlyMap<string, Arrows> {
  const known = counts.get(edges)
  if (known) return known
  const all = new Map<string, Arrows>()
  const count = (id: string, way: keyof Arrows): void => {
    const had = all.get(id) ?? { out: 0, in: 0 }
    all.set(id, { ...had, [way]: had[way] + 1 })
  }
  for (const { fromNode, toNode } of edges) {
    count(fromNode, 'out')
    count(toNode, 'in')
  }
  counts.set(edges, all)
  return all
}

/** `Text card, "Decide the format", 1 arrow out`. */
export function labelOf(node: CanvasNode, arrows: Arrows = { out: 0, in: 0 }): string {
  const parts = [kindName(node), `"${nameOf(node)}"`]
  if (arrows.out > 0) parts.push(`${plural(arrows.out, 'arrow')} out`)
  if (arrows.in > 0) parts.push(`${plural(arrows.in, 'arrow')} in`)
  return parts.join(', ')
}

const ordered = new WeakMap<CanvasModel['nodes'], readonly CanvasNode[]>()

/** The cards from top to bottom, and in one line from left to right: the order of the Tab key. */
export function byPlace(nodes: CanvasModel['nodes']): readonly CanvasNode[] {
  let order = ordered.get(nodes)
  if (!order) ordered.set(nodes, (order = nodes.toSorted((a, b) => a.y - b.y || a.x - b.x)))
  return order
}
