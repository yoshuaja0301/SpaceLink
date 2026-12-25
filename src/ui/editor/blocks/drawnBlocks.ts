/**
 * SpaceLink — which blocks of the note are drawn at this moment, and their frame.
 *
 * What a block is comes from `blocksOf`, the parser of the reading view. That
 * reads the whole note, so it is asked after a pause in writing
 * (`rereadBlocks`, sent by `frame.ts`). Until then the places move along with
 * every change, and a block that was changed itself is looked at alone.
 *
 * It is a field and no view plugin, because CodeMirror takes blocks that stand
 * in place of lines from the state only: they decide how high the text is.
 *
 * The lines show while an end of the selection is in them. Blocks that lie
 * wholly inside a larger selection stay drawn: `Ctrl+A` would otherwise put the
 * source of all of them on the page at once, and it would jump.
 */
import type { ChangeDesc, EditorState, Range } from '@codemirror/state'
import { Facet, StateEffect, StateField, Transaction } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'

import { findComments, parseFrontmatter } from '../../../core/markdown/parse'
import type { Block } from '../../../core/markdown/render'
import { blocksOf } from '../../../core/markdown/render'
import type { NotePath } from '../../../types'
import { MAX_DRAWN_NOTE } from './limit'
import type { BlockKind, BlockPlace, DrawnBlock } from './types'

export interface BlockSetup {
  kinds: readonly BlockKind[]
  path: () => NotePath
  /** Clean HTML, as the reading view of this note has it. `names` are the lines of the note that name addresses and footnotes. */
  render: (markdown: string, names: string) => string
  /** False for a person who wants to see the source of everything. */
  draws: () => boolean
  /** A click on a link, a tag or a task in a drawing. True when that is what it was for. */
  onClick?: (event: MouseEvent, place: BlockPlace) => boolean
}

export const blockSetup = Facet.define<BlockSetup, BlockSetup | null>({ combine: (all) => all[0] ?? null })

/** Read the note again: after a pause, or when something else decides what is drawn. */
export const rereadBlocks = StateEffect.define<null>()
/** The pointer let go: the lines where the selection is now may show. */
export const settleBlocks = StateEffect.define<null>()
/** What the note shows of others has changed, or a part that is fetched has come: ask every kind anew. */
export const redrawBlocks = StateEffect.define<null>()
/** Show the lines of this block until the selection leaves them. */
export const showLines = StateEffect.define<number>()

/** Whole lines of the note. */
export interface Region {
  from: number
  to: number
}

export interface CodeRegion extends Region {
  /** The language, '' for a fence without one, nothing for code that is only indented. */
  language: string | undefined
}

export interface PlacedBlock extends Region {
  /** The same as long as it is the same block, however often the note is read. */
  id: number
  kind: BlockKind
  block: Block
  source: string
  widget: DrawnWidget
}

interface Reading {
  drawn: readonly PlacedBlock[]
  code: readonly CodeRegion[]
  /** What `%%` keeps from readers, by character and not by line. */
  comments: readonly Region[]
  /** The lines that name addresses and footnotes: a block that is drawn alone needs them. */
  names: string
  isTooLong: boolean
}

export interface Blocks extends Reading {
  /** The ids of those that show their lines. */
  open: ReadonlySet<number>
  /** Its lines were asked for, and the selection is still in them. */
  asked: number | null
  /** A pointer is selecting: nothing opens or closes under it. */
  isHeld: boolean
  version: number
  decorations: DecorationSet
}

let lastId = 0

const linesOf = (state: EditorState, { from, to }: Block): Region => ({
  from: state.doc.line(Math.min(from + 1, state.doc.lines)).from,
  to: state.doc.line(Math.min(Math.max(to, from + 1), state.doc.lines)).to,
})

type FoundBlock = Omit<PlacedBlock, 'id' | 'widget'>

/** How many lines of `source` are in `other` too. */
function sharedLines(source: string, other: string): number {
  const lines = new Set(other.split('\n'))
  return source.split('\n').filter((line) => lines.has(line)).length
}

/**
 * Which of the blocks there were each of `now` is. `old` has them as they were,
 * `before` where their places went. The place alone does not tell: what somebody
 * puts right above a table with the same heads begins where that one began. So
 * the same lines come first, and then the most lines that are the same.
 */
function sameBlocks(now: readonly FoundBlock[], before: readonly PlacedBlock[], old: readonly PlacedBlock[]): Map<FoundBlock, PlacedBlock> {
  const found = new Map<FoundBlock, PlacedBlock>()
  const taken = new Set<number>()
  const take = (block: FoundBlock, one: PlacedBlock | undefined): void => {
    if (!one) return
    found.set(block, one)
    taken.add(one.id)
  }
  const sources = new Map(old.map(({ id, source }) => [id, source]))
  const placed = new Map(before.map((one) => [one.from, one]))
  for (const block of now) {
    const there = placed.get(block.from)
    if (there?.kind === block.kind && sources.get(there.id) === block.source) take(block, there)
  }
  for (const block of now) {
    if (!found.has(block)) take(block, old.find(({ id, kind, source }) => !taken.has(id) && kind === block.kind && source === block.source))
  }
  for (const one of before) {
    if (taken.has(one.id)) continue
    const source = sources.get(one.id) ?? one.source
    const rated = now
      .filter((block) => !found.has(block) && block.kind === one.kind && one.from <= block.to && block.from <= one.to)
      .map((block) => ({ block, points: sharedLines(source, block.source) + (block.from === one.from ? 0.5 : 0) }))
    const best = rated.find(({ points }) => rated.every((other) => other.points <= points))
    if (best) take(best.block, one)
  }
  return found
}

function read(state: EditorState, setup: BlockSetup, before: readonly PlacedBlock[], version: number, old: readonly PlacedBlock[] = []): Reading {
  if (state.doc.length > MAX_DRAWN_NOTE) return { drawn: [], code: [], comments: [], names: '', isTooLong: true }
  const text = state.doc.toString()
  const draws = setup.draws()
  const drawn: FoundBlock[] = []
  const code: CodeRegion[] = []
  const names: string[] = []
  // The first line below what is drawn already: a block in a block belongs to that one.
  let next = 0
  for (const block of blocksOf(text)) {
    const place = linesOf(state, block)
    const source = text.slice(place.from, place.to)
    if (block.type === 'definition' || block.type === 'footnote') names.push(source)
    if (block.from < next) continue
    if (block.type === 'code') code.push({ ...place, language: block.info })
    const kind = draws ? setup.kinds.find((one) => one.matches(block, source)) : undefined
    if (!kind) continue
    next = block.to
    drawn.push({ ...place, kind, block, source })
  }
  const same = sameBlocks(drawn, before, old)
  const placed = drawn.map((one): PlacedBlock => {
    const known = same.get(one)
    const id = known?.id ?? (lastId += 1)
    return { ...one, id, widget: widgetFor(id, one.kind, one.source, version, state, known?.widget) }
  })
  return { drawn: placed, code, comments: commentsIn(text), names: names.join('\n\n'), isTooLong: false }
}

function commentsIn(text: string): Region[] {
  if (!text.includes('%%')) return []
  const { body, bodyOffset } = parseFrontmatter(text)
  return findComments(body).map(([from, to]) => ({ from: from + bodyOffset, to: to + bodyOffset }))
}

/** The lines a region stands in after `changes`; null when nothing is left of it. */
function movedRegion({ from, to }: Region, changes: ChangeDesc, state: EditorState): Region | null {
  const start = changes.mapPos(from, 1)
  const end = changes.mapPos(to, -1)
  if (start >= end && from < to) return null
  return { from: state.doc.lineAt(start).from, to: state.doc.lineAt(Math.max(start, end)).to }
}

function move(before: Blocks, tr: Transaction): Reading {
  const { state, changes } = tr
  const drawn: PlacedBlock[] = []
  for (const one of before.drawn) {
    const place = movedRegion(one, changes, state)
    if (!place || place.from <= (drawn.at(-1)?.to ?? -1)) continue
    const first = state.doc.lineAt(place.from).number - 1
    const block = { ...one.block, from: first, to: first + state.doc.lineAt(place.to).number - state.doc.lineAt(place.from).number + 1 }
    const source = changes.touchesRange(one.from, one.to) ? state.sliceDoc(place.from, place.to) : one.source
    if (source === one.source) drawn.push({ ...one, ...place, block })
    // What is written beside its own lines, a diagram, is drawn anew after the pause and not at every key.
    else if (before.open.has(one.id)) drawn.push({ ...one, ...place, block, source })
    else if (one.kind.matches(block, source)) {
      drawn.push({ ...one, ...place, block, source, widget: widgetFor(one.id, one.kind, source, before.version, state) })
    }
  }
  const code = before.code.flatMap((one) => {
    const place = movedRegion(one, changes, state)
    return place ? [{ ...one, ...place }] : []
  })
  const comments = before.comments
    .map(({ from, to }) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) }))
    .filter(({ from, to }) => from < to)
  return { ...before, drawn, code, comments }
}

const holds = ({ from, to }: Region, at: number): boolean => from <= at && at <= to

/** Whether an end of the selection is in it. */
export const isTouched = (region: Region, { selection }: EditorState): boolean =>
  selection.ranges.some(({ anchor, head }) => holds(region, anchor) || holds(region, head))

function openIn(drawn: readonly PlacedBlock[], asked: number | null, state: EditorState): Set<number> {
  // Whoever may not write gets the drawing, always: there is nothing to do in the source.
  if (state.readOnly) return new Set()
  return new Set(
    drawn.filter((one) => one.id === asked || (one.kind.whenTouched !== 'drawing' && isTouched(one, state))).map(({ id }) => id),
  )
}

function decorationsFor(drawn: readonly PlacedBlock[], open: ReadonlySet<number>): DecorationSet {
  const ranges: Range<Decoration>[] = []
  for (const { id, from, to, kind, widget } of drawn) {
    if (!open.has(id)) ranges.push(Decoration.replace({ widget, block: true }).range(from, to))
    else if (kind.whenTouched === 'both') ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(to))
  }
  return Decoration.set(ranges, true)
}

const NONE: Blocks = {
  drawn: [],
  code: [],
  comments: [],
  names: '',
  isTooLong: false,
  open: new Set(),
  asked: null,
  isHeld: false,
  version: 0,
  decorations: Decoration.none,
}

export const blocks = StateField.define<Blocks>({
  create(state) {
    const setup = state.facet(blockSetup)
    if (!setup) return NONE
    const reading = read(state, setup, [], 0)
    const open = openIn(reading.drawn, null, state)
    return { ...NONE, ...reading, open, decorations: decorationsFor(reading.drawn, open) }
  },
  update(value, tr) {
    const setup = tr.state.facet(blockSetup)
    if (!setup || (!tr.docChanged && !tr.selection && tr.effects.length === 0 && !tr.reconfigured)) return value
    const has = (type: typeof rereadBlocks): boolean => tr.effects.some((effect) => effect.is(type))
    const { state } = tr

    let next: Blocks = tr.docChanged ? { ...value, ...move(value, tr) } : value
    const version = has(redrawBlocks) ? value.version + 1 : value.version
    const mayWriteChanged = tr.startState.readOnly !== state.readOnly
    // Somebody else changed the note while a table in it is written in: which lines are its rows has to be known at once.
    const isOvertaken = tr.docChanged && tr.annotation(Transaction.addToHistory) === false && value.drawn.some((one) => one.kind.whenTouched === 'drawing' && isTouched(one, tr.startState))
    if (has(rereadBlocks) || isOvertaken) next = { ...next, version, ...read(state, setup, next.drawn, version, value.drawn) }
    else if (version !== value.version || mayWriteChanged) {
      const drawn = next.drawn.map((one) => ({ ...one, widget: widgetFor(one.id, one.kind, one.source, version, state) }))
      next = { ...next, version, drawn }
    }

    const wanted = tr.effects.find((effect) => effect.is(showLines))
    const asked = wanted ? (wanted.value as number) : next.asked
    const askedFor = next.drawn.find((one) => one.id === asked)
    const isHeld = !has(settleBlocks) && (value.isHeld || tr.isUserEvent('select.pointer'))
    const stillAsked = askedFor && isTouched(askedFor, state) ? askedFor.id : null
    const open = isHeld && !mayWriteChanged ? next.open : openIn(next.drawn, stillAsked, state)
    if (next === value && isSame(open, value.open)) {
      return stillAsked === value.asked && isHeld === value.isHeld ? value : { ...value, asked: stillAsked, isHeld }
    }
    // What was written in the lines shows as soon as they are left, and not only after the pause.
    const drawn = next.drawn.map((one) =>
      open.has(one.id) || one.widget.source === one.source ? one : { ...one, widget: widgetFor(one.id, one.kind, one.source, version, state) },
    )
    return { ...next, drawn, asked: stillAsked, isHeld, open, decorations: decorationsFor(drawn, open) }
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ decorations }) => decorations),
    // Where the lines never show on their own, the cursor passes over them.
    EditorView.atomicRanges.of((view) => {
      const { drawn, open } = view.state.field(field)
      return Decoration.set(
        drawn.flatMap(({ id, from, to, kind }) => (kind.whenTouched !== 'drawing' || open.has(id) || from === to ? [] : [ATOM.range(from, to)])),
      )
    }),
  ],
})

const ATOM = Decoration.mark({})

/** Whether a block opens or closes once the pointer lets go. */
export function isUnsettled(state: EditorState): boolean {
  const value = state.field(blocks, false)
  return value !== undefined && value.isHeld && !isSame(value.open, openIn(value.drawn, value.asked, state))
}

/** Whether the block shows its lines. */
export const isOpen = (state: EditorState, id: number): boolean => state.field(blocks, false)?.open.has(id) === true

const isSame = (one: ReadonlySet<number>, other: ReadonlySet<number>): boolean =>
  one.size === other.size && [...one].every((id) => other.has(id))

/** The first block that is drawn in place of its lines and has a part in `from`..`to`; with `isLast` the last one. */
export function drawingIn(state: EditorState, from: number, to: number, isLast = false): PlacedBlock | null {
  const value = state.field(blocks, false)
  const found = value?.drawn.filter((one) => !value.open.has(one.id) && one.from <= to && one.to >= from) ?? []
  return (isLast ? found.at(-1) : found[0]) ?? null
}

/* ------------------------------------------------------------------ *
 * The frame
 * ------------------------------------------------------------------ */

interface Shown {
  id: number
  kind: BlockKind
  mayWrite: boolean
  place: BlockPlace
  drawn: DrawnBlock
  stop: () => void
}

/** What stands in each frame that is on the screen. */
const shown = new WeakMap<Element, Shown>()

/**
 * Frames that go on being used where the editor wants a new one: it makes that
 * when text is put in right above a block, though the block is the same. A field
 * in it would lose the focus and what is not in the note yet.
 */
const kept = new WeakMap<Element, number>()

/** The frame an element is in, for the events that come from it. */
export const frameOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('.cm-drawn') : null

export const shownIn = (frame: Element): Shown | undefined => shown.get(frame)

/** The frame of a block, when it is on the screen. */
export const frameOfBlock = (view: EditorView, id: number): HTMLElement | undefined =>
  [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-drawn')].find((frame) => shown.get(frame)?.id === id)

/**
 * How high each was when it was last on the screen, by what it shows. The page
 * is as long as before then, and does not jump when one comes into view.
 */
const heights = new Map<string, number>()
const MAX_HEIGHTS = 400

function rememberHeight(key: string, height: number): void {
  heights.delete(key)
  heights.set(key, height)
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value as string)
}

function placeIn(view: EditorView, id: number, first: { block: Block; source: string }): BlockPlace {
  let last = first
  const now = (): PlacedBlock | undefined => view.state.field(blocks, false)?.drawn.find((one) => one.id === id)
  const setup = (): BlockSetup => view.state.facet(blockSetup)!
  return {
    view,
    get path() {
      return setup().path()
    },
    get block() {
      return (last = now() ?? last).block
    },
    get source() {
      return (last = now() ?? last).source
    },
    get mayWrite() {
      return !view.state.readOnly
    },
    range() {
      const one = now()
      return one ? { from: one.from, to: one.to } : null
    },
    render: (markdown) => setup().render(markdown, view.state.field(blocks).names),
    editSource(at = 0) {
      const one = now()
      if (one) openLines(view, one, one.from + Math.max(0, at))
    },
  }
}

/** Show the lines of `block` with the cursor at `at`. The line above it stays where it is on the screen. */
export function openLines(view: EditorView, block: PlacedBlock, at: number): void {
  if (view.state.readOnly) return
  const box = view.scrollDOM.getBoundingClientRect()
  const above = Math.max(0, block.from - 1)
  const top = (view.coordsAtPos(above)?.top ?? -Infinity) - box.top
  const isInView = block.from > 0 && top > -box.height && top < box.height
  view.dispatch({
    selection: { anchor: Math.min(at, block.to) },
    effects: [
      showLines.of(block.id),
      settleBlocks.of(null),
      isInView ? EditorView.scrollIntoView(above, { y: 'start', yMargin: top }) : EditorView.scrollIntoView(Math.min(at, block.to)),
    ],
    userEvent: 'select',
  })
  view.focus()
}

const PENCIL = 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4'

function sourceButton(place: BlockPlace): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'cm-drawn-source'
  button.title = 'Edit source'
  button.setAttribute('aria-label', 'Edit source')
  button.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="${PENCIL}"/></svg>`
  button.addEventListener('click', () => place.editSource())
  return button
}

/** A drawing that failed is its text: the rest of the note has to stay usable. */
function drawSafely(kind: BlockKind, place: BlockPlace): DrawnBlock {
  try {
    return kind.draw(place)
  } catch {
    const dom = document.createElement('pre')
    dom.textContent = place.source
    return { dom, label: 'A block that could not be drawn' }
  }
}

export class DrawnWidget extends WidgetType {
  constructor(
    readonly id: number,
    readonly kind: BlockKind,
    readonly source: string,
    readonly version: number,
    readonly mayWrite: boolean,
  ) {
    super()
  }

  override eq(other: DrawnWidget): boolean {
    return (
      other.id === this.id &&
      other.kind === this.kind &&
      other.source === this.source &&
      other.version === this.version &&
      other.mayWrite === this.mayWrite
    )
  }

  private get key(): string {
    return `${this.kind.name}\u0000${this.source}`
  }

  override get estimatedHeight(): number {
    return heights.get(this.key) ?? -1
  }

  override toDOM(view: EditorView): HTMLElement {
    const before = frameOfBlock(view, this.id)
    if (before && this.updateDOM(before, view)) {
      // The editor lets go of the one it had after this.
      kept.set(before, (kept.get(before) ?? 0) + 1)
      return before
    }
    const frame = document.createElement('div')
    frame.className = `cm-drawn cm-drawn-${this.kind.name}`
    const placed = view.state.field(blocks).drawn.find((one) => one.id === this.id)
    const place = placeIn(view, this.id, { block: placed!.block, source: this.source })
    const drawn = drawSafely(this.kind, place)
    frame.setAttribute('role', 'group')
    frame.setAttribute('aria-label', drawn.label)
    frame.append(drawn.dom)
    if (this.mayWrite) frame.append(sourceButton(place))
    shown.set(frame, { id: this.id, kind: this.kind, mayWrite: this.mayWrite, place, drawn, stop: this.watchHeight(frame, view) })
    return frame
  }

  /** What comes later (a font, a picture, a formula) and what is folded make it higher or lower. */
  private watchHeight(frame: HTMLElement, view: EditorView): () => void {
    if (typeof ResizeObserver !== 'function') return () => {}
    const observer = new ResizeObserver(() => {
      const height = frame.getBoundingClientRect().height
      const show = shown.get(frame)
      if (height === 0 || !show) return
      rememberHeight(`${this.kind.name}\u0000${show.place.source}`, height)
      view.requestMeasure()
    })
    observer.observe(frame)
    return () => observer.disconnect()
  }

  override updateDOM(frame: HTMLElement, view: EditorView): boolean {
    const show = shown.get(frame)
    if (!show || show.id !== this.id || show.kind !== this.kind || show.place.view !== view || show.mayWrite !== this.mayWrite) return false
    try {
      if (show.drawn.update?.(show.place) !== true) return false
    } catch {
      return false
    }
    frame.setAttribute('aria-label', show.drawn.label)
    return true
  }

  override ignoreEvent(event: Event): boolean {
    // A block that is dragged by its grip is dropped on drawn ones too.
    if (/^drag|^drop$/.test(event.type)) return false
    const target = event.target instanceof Element ? event.target : null
    const frame = frameOf(target)
    if (!frame || target?.closest('.cm-drawn-source')) return true
    return shown.get(frame)?.drawn.passesOn?.(event) !== true
  }

  override destroy(frame: HTMLElement): void {
    const times = kept.get(frame) ?? 0
    if (times > 0) {
      kept.set(frame, times - 1)
      return
    }
    const show = shown.get(frame)
    show?.stop()
    show?.drawn.destroy?.()
    shown.delete(frame)
  }
}

/** The one there was, when it shows the same: CodeMirror then has nothing to compare. */
function widgetFor(id: number, kind: BlockKind, source: string, version: number, state: EditorState, before?: DrawnWidget): DrawnWidget {
  const widget = new DrawnWidget(id, kind, source, version, !state.readOnly)
  return before?.eq(widget) ? before : widget
}
