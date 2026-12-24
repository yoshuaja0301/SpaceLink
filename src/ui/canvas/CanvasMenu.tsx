/**
 * SpaceLink — the menus of a canvas. Everything that can be dragged or typed is
 * in one of them too, so a finger alone, or two keys, can do all of it.
 *
 * The app's menu has one level. A row that ends in "…" opens the next one in
 * the same place.
 */
import type { JSX } from 'react'

import type { Point } from '../../core/canvas/geometry'
import { boxOf, nodesById } from '../../core/canvas/geometry'
import { addressOf, colorOf, hasArrow, kindOf, textIn } from '../../core/canvas/types'
import type { CanvasEdge, CanvasNode } from '../../core/canvas/types'
import { mayMakeIn, whyNotMake } from '../../core/vault/access'
import { dirname, joinPath, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { askToComment } from '../ask'
import { ContextMenu } from '../ContextMenu'
import type { ContextMenuItem, ContextMenuState } from '../useContextMenu'
import { keptPart } from './clipboard'
import type { NewArrow, Sheet } from './useSheet'
import { arrowsOf, isNoteCard, nameOf } from './words'

export type MenuKind = 'card' | 'edge' | 'sheet' | 'new' | 'color' | 'align' | 'move' | 'size' | 'edges' | 'heads'

export interface MenuRequest {
  kind: MenuKind
  /** On the window. */
  x: number
  y: number
  /** On the canvas, for what is put there. Without it, the middle. */
  at?: Point
  /** For the menu of an arrow that was let go over nothing. */
  arrow?: NewArrow
}

interface MenuParts {
  sheet: Sheet
  request: MenuRequest
  open(request: MenuRequest): void
  narrow: boolean
  onHelp(): void
  onPicture(): void
  /** Gives the focus to what is in the card; null when there is nothing in it to be used. */
  onInto: (() => void) | null
}

const COLORS = ['Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Purple']

const line = (id: string): ContextMenuItem => ({ id, label: '', separator: true })

export function itemsFor(parts: MenuParts): ContextMenuItem[] {
  const { sheet, request, open } = parts
  const next = (kind: MenuKind) => (): void => open({ ...request, kind })
  const nodes = nodesById(sheet.model.nodes)
  const cards = [...sheet.chosen].flatMap((id) => nodes.get(id) ?? [])
  const edge = sheet.model.edges.find((one) => one.id === sheet.edge)
  switch (request.kind) {
    case 'card':
      return cards.length > 0 ? cardItems(parts, cards, next) : sheetItems(parts)
    case 'edge':
      return edge ? edgeItems(sheet, edge, next) : []
    case 'sheet':
      return sheetItems(parts)
    case 'new':
      return newItems(sheet, request)
    case 'color': {
      const colors = edge ? [colorOf(edge)] : cards.map(colorOf)
      const now = colors.every((one) => one === colors[0]) ? colors[0] : undefined
      return [
        ...COLORS.map((label, index): ContextMenuItem => {
          const color = String(index + 1)
          return { id: `canvas-color-${color}`, label: now === color ? `${label}, chosen` : label, onSelect: () => sheet.colour(color) }
        }),
        { id: 'canvas-color-0', label: 'No color', onSelect: () => sheet.colour(null) },
      ]
    }
    case 'align':
      return [
        { id: 'left', label: 'Left sides', onSelect: () => sheet.arrange('left') },
        { id: 'centre', label: 'Middles, one under the other', onSelect: () => sheet.arrange('centre') },
        { id: 'right', label: 'Right sides', onSelect: () => sheet.arrange('right') },
        line('one'),
        { id: 'top', label: 'Upper sides', onSelect: () => sheet.arrange('top') },
        { id: 'middle', label: 'Middles, side by side', onSelect: () => sheet.arrange('middle') },
        { id: 'bottom', label: 'Lower sides', onSelect: () => sheet.arrange('bottom') },
        line('two'),
        { id: 'across', label: 'Same space between, across', disabled: cards.length < 3, onSelect: () => sheet.arrange('across') },
        { id: 'down', label: 'Same space between, down', disabled: cards.length < 3, onSelect: () => sheet.arrange('down') },
      ]
    case 'move':
    case 'size': {
      const isMove = request.kind === 'move'
      // The menu comes back, as one step is seldom enough.
      const by = (id: string, label: string, dx: number, dy: number): ContextMenuItem => ({
        id,
        label,
        onSelect: () => {
          if (isMove) sheet.nudge(dx, dy)
          else sheet.resize(dx, dy)
          open(request)
        },
      })
      const STEP = isMove ? 100 : 40
      const [only] = cards
      return [
        by('right', isMove ? 'Right' : 'Wider', STEP, 0),
        by('left', isMove ? 'Left' : 'Narrower', -STEP, 0),
        by('down', isMove ? 'Down' : 'Higher', 0, STEP),
        by('up', isMove ? 'Up' : 'Lower', 0, -STEP),
        ...(!isMove && cards.length === 1 && only && kindOf(only) === 'text'
          ? [{ id: 'fit-text', label: 'As high as its text', onSelect: () => sheet.fitText(only.id) }]
          : []),
        line('end'),
        { id: 'done', label: 'Done' },
      ]
    }
    case 'edges': {
      const [only] = cards
      if (!only) return []
      return sheet.model.edges
        .filter((one) => one.fromNode === only.id || one.toNode === only.id)
        .slice(0, 30)
        .flatMap((one): ContextMenuItem[] => {
          const out = one.fromNode === only.id
          const other = nodes.get(out ? one.toNode : one.fromNode)
          if (!other) return []
          const label = textIn(one, 'label')
          return [
            {
              id: `edge-${one.id}`,
              label: `${out ? 'To' : 'From'} "${nameOf(other)}"${label ? `, ${label}` : ''}…`,
              onSelect: () => {
                sheet.chooseEdge(one.id)
                open({ ...request, kind: 'edge' })
              },
            },
          ]
        })
    }
    case 'heads':
      return edge
        ? [
            { id: 'to', label: 'At the end', onSelect: () => sheet.updateEdge({ fromEnd: undefined, toEnd: undefined }, 'One arrowhead, at the end.') },
            { id: 'from', label: 'At the start', onSelect: () => sheet.updateEdge({ fromEnd: 'arrow', toEnd: 'none' }, 'One arrowhead, at the start.') },
            { id: 'both', label: 'At both ends', onSelect: () => sheet.updateEdge({ fromEnd: 'arrow', toEnd: undefined }, 'Two arrowheads.') },
            { id: 'none', label: 'None', onSelect: () => sheet.updateEdge({ fromEnd: undefined, toEnd: 'none' }, 'No arrowhead.') },
          ]
        : []
  }
}

function newItems(sheet: Sheet, { at, arrow }: MenuRequest): ContextMenuItem[] {
  return [
    { id: 'new-card', label: 'Card', icon: 'edit', onSelect: () => sheet.addText(at, arrow) },
    { id: 'new-note', label: 'Note', icon: 'file', onSelect: () => sheet.pickNote(at, arrow) },
    { id: 'new-file', label: 'File', icon: 'image', onSelect: () => sheet.pickFile(at, arrow) },
  ]
}

function sheetItems({ sheet, request, narrow, onHelp, onPicture }: MenuParts): ContextMenuItem[] {
  const { canChange, readOnly, locked } = sheet
  const empty = sheet.model.nodes.length === 0
  return [
    ...(canChange ? newItems(sheet, request) : []),
    ...(canChange && keptPart() ? [{ id: 'paste', label: 'Paste', icon: 'copy', onSelect: () => sheet.pasteKept(request.at) } as const] : []),
    ...(canChange ? [line('one')] : []),
    { id: 'choose-all', label: 'Choose all cards', disabled: empty, onSelect: () => sheet.choose(sheet.model.nodes.map(({ id }) => id)) },
    {
      id: 'several',
      label: sheet.several ? 'Choose one at a time' : 'Choose several by tapping',
      disabled: empty,
      onSelect: () => {
        sheet.setSeveral(!sheet.several)
        sheet.say(sheet.several ? 'One card at a time.' : 'Tap cards to choose them, and again to leave them out.')
      },
    },
    line('two'),
    { id: 'show-all', label: 'Show all', disabled: empty, onSelect: () => sheet.show('all') },
    { id: 'full-size', label: 'Full size', onSelect: () => sheet.show('full') },
    { id: 'picture', label: 'Save as a picture', icon: 'image', disabled: empty, onSelect: onPicture },
    ...(readOnly === null ? [{ id: 'lock', label: locked ? 'Unlock' : 'Lock', onSelect: () => sheet.lock(!locked) }] : []),
    // Nobody has a keyboard there, as a rule.
    ...(narrow ? [] : [{ id: 'keys', label: 'Keys', onSelect: onHelp }]),
  ]
}

/** The note is made beside the canvas. Said before a name is asked for, not after. */
function noNoteHere(path: NotePath): Pick<ContextMenuItem, 'disabled' | 'title'> {
  const { adapter } = useAppStore.getState()
  const folder = dirname(path)
  if (mayMakeIn(adapter, folder)) return {}
  return { disabled: true, title: whyNotMake(adapter, joinPath(folder, 'x.md'))! }
}

function cardItems({ sheet, request, open, onInto }: MenuParts, cards: readonly CanvasNode[], next: (kind: MenuKind) => () => void): ContextMenuItem[] {
  const { canChange } = sheet
  const [only] = cards
  const one = cards.length === 1 ? only! : null
  const kind = one && kindOf(one)
  const arrows = one ? arrowsOf(sheet.model.edges).get(one.id) : undefined
  const count = (arrows?.in ?? 0) + (arrows?.out ?? 0)
  const items: (ContextMenuItem | false | null | undefined)[] = [
    one && canChange && (kind === 'text' || kind === 'group') && {
      id: 'edit',
      label: kind === 'group' ? 'Change the name' : 'Edit',
      icon: 'edit',
      onSelect: () => sheet.edit({ what: 'card', id: one.id }),
    },
    one && (kind === 'file' || (kind === 'link' && addressOf(one) !== null)) && { id: 'open', label: 'Open', icon: 'file', onSelect: () => sheet.open(one.id) },
    one && onInto && { id: 'into', label: 'Go into the card', onSelect: onInto },
    canChange && { id: 'color', label: 'Color…', onSelect: next('color') },
    one && canChange && kind === 'text' && { id: 'convert', label: 'Convert to a note', ...noNoteHere(sheet.path), onSelect: () => void sheet.convert(one.id) },
    one && canChange && isNoteCard(one) && useAppStore.getState().notes.has(textIn(one, 'file')) && {
      id: 'narrow',
      label: 'Narrow to a heading',
      onSelect: () => sheet.pickHeading(one.id),
    },
    one && canChange && { id: 'comment', label: 'Comment…', onSelect: () => askToComment({ path: sheet.path, card: one.id }) },
    one && canChange && { id: 'connect', label: 'Connect to', icon: 'arrow-right', onSelect: () => sheet.pickTarget(one.id) },
    count > 0 && one && { id: 'go', label: 'Go to connected card', onSelect: () => sheet.pickConnected(one.id) },
    count > 0 && canChange && { id: 'arrows', label: `Arrows (${count})…`, onSelect: next('edges') },
    canChange && line('one'),
    canChange && { id: 'move', label: 'Move…', onSelect: next('move') },
    canChange && { id: 'size', label: 'Size…', onSelect: next('size') },
    canChange && cards.length > 1 && { id: 'align', label: 'Align…', onSelect: next('align') },
    canChange && { id: 'group', label: 'Group', onSelect: sheet.group },
    canChange && cards.some((card) => kindOf(card) === 'group') && { id: 'ungroup', label: 'Take the group away', onSelect: sheet.ungroup },
    canChange && { id: 'front', label: 'Bring to the front', onSelect: () => sheet.order('front') },
    canChange && { id: 'back', label: 'Send to the back', onSelect: () => sheet.order('back') },
    line('two'),
    canChange && { id: 'duplicate', label: 'Duplicate', onSelect: sheet.duplicate },
    { id: 'copy', label: 'Copy', icon: 'copy', onSelect: () => void sheet.copyByMenu() },
    canChange && { id: 'delete', label: 'Delete', icon: 'trash', danger: true, onSelect: sheet.remove },
    line('three'),
    { id: 'sheet', label: 'The canvas…', onSelect: () => open({ ...request, kind: 'sheet' }) },
  ]
  return items.filter((item): item is ContextMenuItem => Boolean(item))
}

function edgeItems(sheet: Sheet, edge: CanvasEdge, next: (kind: MenuKind) => () => void): ContextMenuItem[] {
  const nodes = nodesById(sheet.model.nodes)
  const go = (id: string, word: string): ContextMenuItem[] => {
    const card = nodes.get(id)
    if (!card) return []
    const run = (): void => {
      sheet.choose([id])
      sheet.reveal(id)
    }
    return [{ id: `go-${word}`, label: `Go to "${nameOf(card)}"`, onSelect: run }]
  }
  const ways = [...go(edge.fromNode, 'from'), ...go(edge.toNode, 'to')]
  if (!sheet.canChange) return ways
  return [
    { id: 'label', label: textIn(edge, 'label') ? 'Change the label' : 'Add a label', icon: 'edit', onSelect: () => sheet.edit({ what: 'edge', id: edge.id }) },
    { id: 'color', label: 'Color…', onSelect: next('color') },
    { id: 'heads', label: `Arrowheads: ${headsOf(edge)}…`, onSelect: next('heads') },
    ...ways,
    line('one'),
    { id: 'delete', label: 'Delete the arrow', icon: 'trash', danger: true, onSelect: sheet.remove },
  ]
}

function headsOf(edge: CanvasEdge): string {
  const [from, to] = [hasArrow(edge, 'from'), hasArrow(edge, 'to')]
  return from ? (to ? 'both' : 'start') : to ? 'end' : 'none'
}

export function CanvasMenu({ menu, narrow, onClose }: { menu: ContextMenuState | null; narrow: boolean; onClose(): void }): JSX.Element {
  return (
    <div className={narrow ? 'canvas-menu is-from-below' : 'canvas-menu'}>
      <ContextMenu menu={menu} onClose={onClose} label="Canvas menu" />
    </div>
  )
}

/** Where a menu for a card opens when it is asked for with the keys: under its upper left corner. */
export const besideCard = (node: CanvasNode): Point => ({ x: boxOf(node).x + 20, y: boxOf(node).y + 20 })
