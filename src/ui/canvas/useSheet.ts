/**
 * SpaceLink — what can be done on a canvas, whatever it is asked with: the
 * mouse, the keys, a finger, a menu or a command.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { boundsOf, boxOf, fit, isInside, nearestSide, nodesById, middleOf, seenBy, touches } from '../../core/canvas/geometry'
import type { Point } from '../../core/canvas/geometry'
import {
  addEdge,
  addNode,
  addPart,
  align,
  distribute,
  duplicateNodes,
  groupNodes,
  hasRoom,
  lower,
  moveNodes,
  partOf,
  raise,
  removeEdge,
  removeNodes,
  resizeNode,
  ungroup,
  updateEdge,
  updateNodes,
} from '../../core/canvas/ops'
import type { Alignment, EdgeChange } from '../../core/canvas/ops'
import { MOST_NODES, addressOf, emptyCanvas, kindOf, newCanvasId, textIn } from '../../core/canvas/types'
import type { CanvasModel, CanvasNode, Side } from '../../core/canvas/types'
import { mediaKindOf } from '../../core/mediaKinds'
import { whyNotMake } from '../../core/vault/access'
import { basename, dirname, joinPath, plainName, sanitizeFileName, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { copyText } from '../copyText'
import type { PickerRequest } from './CanvasPicker'
import { SIZES, addressIn, keptPart, newCard, partAsText, partIn } from './clipboard'
import type { Pinch } from './gestures'
import { isLocked, setLocked, useLocked } from './lock'
import { canvasAt, changeCanvas, stepCanvas, useCanvasDocument } from './useCanvasDocument'
import type { OpenCanvas } from './useCanvasDocument'
import type { Viewport } from './viewport'
import { showing } from './viewport'
import { arrowsOf, byPlace, labelOf, nameOf, plural } from './words'

export type { Pinch }

export interface Editing {
  what: 'card' | 'edge'
  id: string
}

const NOBODY: ReadonlySet<string> = new Set()
/** Between a new card and the next. */
const APART = 40

const store = () => useAppStore.getState()

/** The folder and name a file of the vault is listed with. */
const asChoice = (path: string): { id: string; label: string; detail: string } => ({
  id: path,
  label: plainName(path).replace(/\.md$/i, ''),
  detail: dirname(path),
})

export interface Sheet extends OpenCanvas {
  path: NotePath
  paneId: string
  model: CanvasModel
  chosen: ReadonlySet<string>
  /** The card the keys are at. */
  active: string | null
  edge: string | null
  editing: Editing | null
  /** An arrow that is being drawn with the keys. */
  connecting: { from: string; to: string | null } | null
  /** A tap adds to what is chosen, or takes away from it. */
  several: boolean
  locked: boolean
  /** Neither locked nor for reading only. */
  canChange: boolean
  /** Why it can only be read; null when that is not so. */
  readOnly: string | null
  spoken: string
  picker: PickerRequest | null

  /**
   * Whether it is done. Says why not when it cannot be. Text that was `typed`
   * while it could be is taken, whatever has changed since.
   */
  change(change: (model: CanvasModel) => CanvasModel, tag?: string, typed?: boolean): boolean
  say(text: string): void
  choose(ids: Iterable<string>): void
  chooseEdge(id: string | null): void
  toggle(id: string): void
  setSeveral(on: boolean): void
  edit(editing: Editing | null): void
  setConnecting(connecting: Sheet['connecting']): void
  setPicker(picker: PickerRequest | null): void
  /** The middle of what is seen. What is added without a place goes near it, and over no other card. */
  middle(): Point
  add(node: CanvasNode, arrow?: NewArrow): boolean
  addText(at?: Point, arrow?: NewArrow, text?: string): void
  addGroup(): void
  pickNote(at?: Point, arrow?: NewArrow): void
  pickFile(at?: Point, arrow?: NewArrow): void
  addPaths(paths: readonly NotePath[], at?: Point, arrow?: NewArrow): void
  addFiles(files: readonly File[], at?: Point): Promise<void>
  connect(from: string, to: string, fromSide?: Side, toSide?: Side): void
  pickTarget(from: string): void
  pickConnected(from: string): void
  pickHeading(id: string): void
  convert(id: string): Promise<void>
  open(id: string, newTab?: boolean): void
  remove(): void
  duplicate(): void
  copy(): string | null
  copyByMenu(): Promise<void>
  paste(text: string, at?: Point): void
  pasteKept(at?: Point): void
  colour(color: string | null): void
  arrange(how: Alignment | 'across' | 'down'): void
  order(to: 'front' | 'back'): void
  group(): void
  ungroup(): void
  nudge(dx: number, dy: number): void
  resize(dx: number, dy: number): void
  fitText(id: string): void
  updateEdge(change: EdgeChange, said: string): void
  step(way: 'undo' | 'redo'): void
  lock(on: boolean): void
  show(what: 'all' | 'chosen' | 'full'): void
  /** Brings a card into view. */
  reveal(id: string): void
}

/** An arrow that comes with a new card. */
export interface NewArrow {
  from: string
  side: Side
}

export function useSheet(path: NotePath, paneId: string, viewport: Viewport, root: RefObject<HTMLElement | null>): Sheet {
  const open = useCanvasDocument(path)
  const writable = useAppStore((state) => state.adapter?.writable ?? false)
  const locked = useLocked(path)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(NOBODY)
  const [edge, setEdge] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [connecting, setConnecting] = useState<Sheet['connecting']>(null)
  const [several, setSeveral] = useState(false)
  const [picker, setPicker] = useState<PickerRequest | null>(null)
  const [spoken, setSpoken] = useState('')

  const model = open.read?.ok ? open.read.model : EMPTY
  const byId = nodesById(model.nodes)

  // What is gone is no longer chosen. Worked out here, as anybody may take a card away.
  const there = useMemo(() => ([...chosen].every((id) => byId.has(id)) ? chosen : new Set([...chosen].filter((id) => byId.has(id)))), [chosen, byId])
  const edgeThere = edge !== null && model.edges.some((one) => one.id === edge) ? edge : null

  const readOnly = open.doc.status === 'ready' && open.doc.readOnly ? (writable ? 'You can read this file but not change it.' : 'This vault is read-only.') : null
  const canChange = open.doc.status === 'ready' && readOnly === null && !locked

  const say = useCallback((text: string): void => {
    // The same sentence twice is two sentences to a screen reader only when they differ.
    setSpoken((before) => (before === text ? `${text}\u00a0` : text))
  }, [])

  const latest = useRef({ there, edgeThere, canChange, readOnly })
  latest.current = { there, edgeThere, canChange, readOnly }

  /* What does not change from one drawing to the next, so that the cards need not be drawn again for it. */
  const actions = useMemo(() => {
    const now = (): CanvasModel => canvasAt(path) ?? EMPTY
    const chosenNow = (): string[] => {
      const nodes = nodesById(now().nodes)
      return [...latest.current.there].filter((id) => nodes.has(id))
    }
    const node = (id: string): CanvasNode | undefined => nodesById(now().nodes).get(id)
    const labelNow = (id: string): string => {
      const found = node(id)
      return found ? labelOf(found, arrowsOf(now().edges).get(id)) : ''
    }
    const some = (count: number): string => (count === 1 ? 'the card' : plural(count, 'card'))

    const choose = (ids: Iterable<string>): void => {
      setChosen(new Set(ids))
      setEdge(null)
    }

    const change: Sheet['change'] = (what, tag, typed) => {
      const { readOnly: why } = latest.current
      if (typed) return changeCanvas(path, what, tag, true)
      if (why !== null || isLocked(path)) {
        say(why ?? 'This canvas is locked.')
        return false
      }
      return changeCanvas(path, what, tag)
    }

    const reveal = (id: string): void => {
      const found = node(id)
      if (found) viewport.set(showing(viewport.get(), viewport.size(), boxOf(found)))
    }

    const middle = (): Point => middleOf(seenBy(viewport.get(), viewport.size()))

    const hasPlace = (nodes: number, edges = 0): boolean => {
      if (hasRoom(now(), nodes, edges)) return true
      store().pushToast(`A canvas holds at most ${MOST_NODES.toLocaleString('en')} cards.`, 'error')
      return false
    }

    /** Beside a card that is exactly there, and not over it. */
    const free = (card: CanvasNode): CanvasNode => {
      let { x, y } = card
      while (now().nodes.some((other) => other.x === x && other.y === y)) [x, y] = [x + 20, y + 20]
      return { ...card, x, y }
    }

    /**
     * The middle of a new card that nobody put anywhere: beside the one the
     * keys are at, or in the middle of what is seen, and over no other.
     */
    const spot = (size: keyof typeof SIZES): Point => {
      const { width, height } = SIZES[size]
      const cards = now().nodes.filter((one) => kindOf(one) !== 'group')
      const last = chosenNow().at(-1)
      const beside = cards.find((one) => one.id === last)
      const at = middle()
      let box = beside
        ? { x: beside.x + beside.width + APART, y: beside.y, width, height }
        : { x: at.x - width / 2, y: at.y - height / 2, width, height }
      for (;;) {
        const under = cards.find((one) => touches(boxOf(one), box))
        if (!under) return middleOf(box)
        box = { ...box, y: under.y + under.height + APART }
      }
    }

    const add: Sheet['add'] = (card, arrow) => {
      if (!hasPlace(1, arrow ? 1 : 0)) return false
      const put = free(card)
      const done = change((canvas) => {
        const next = addNode(canvas, put)
        return arrow ? addEdge(next, edgeTo(next, arrow, put.id)) : next
      })
      if (done) choose([put.id])
      return done
    }

    const addPaths: Sheet['addPaths'] = (paths, at, arrow) => {
      let from = at
      const cards = paths.map((file, index) => {
        const kind = /\.md$/i.test(file) || /\.(?:base|canvas)$/i.test(file) ? 'note' : mediaKindOf(file) === 'audio' ? 'sound' : 'media'
        from ??= spot(kind)
        return newCard('file', kind, { x: from.x + index * 40, y: from.y + index * 40 }, { file })
      })
      if (cards.length === 0 || !hasPlace(cards.length, arrow ? 1 : 0)) return
      const done = change((canvas) => {
        const next = cards.reduce(addNode, canvas)
        return arrow ? addEdge(next, edgeTo(next, arrow, cards[0]!.id)) : next
      })
      if (!done) return
      choose(cards.map((card) => card.id))
      say(cards.length === 1 ? `Added ${labelNow(cards[0]!.id)}.` : `Added ${plural(cards.length, 'card')}.`)
      reveal(cards[0]!.id)
    }

    const addText: Sheet['addText'] = (at, arrow, text = '') => {
      const card = newCard('text', 'text', at ?? spot('text'), { text })
      if (!add(card, arrow)) return
      reveal(card.id)
      if (text === '') setEditing({ what: 'card', id: card.id })
      else say('Added a text card.')
    }

    const addFiles: Sheet['addFiles'] = async (files, at) => {
      const paths: NotePath[] = []
      for (const file of files) {
        const put = await store().attachFile(file, path)
        if (put) paths.push(put.path)
      }
      addPaths(paths, at)
    }

    const pickNote: Sheet['pickNote'] = (at, arrow) => {
      const { adapter } = store()
      const mayMake = whyNotMake(adapter, joinPath(dirname(path), 'x.md')) === null
      setPicker({
        title: 'Add a note',
        field: 'Name of the note',
        choices: () => [...store().notes.keys()].map(asChoice),
        none: 'There are no notes in this vault yet.',
        onPick: (id) => addPaths([id], at, arrow),
        ...(mayMake && {
          make: {
            label: (name: string) => `Make the note "${name}"`,
            run: (name: string) => void makeNote(name, '').then((made) => made !== null && addPaths([made], at, arrow)),
          },
        }),
      })
    }

    const pickFile: Sheet['pickFile'] = (at, arrow) => {
      setPicker({
        title: 'Add a file',
        field: 'Name of the file',
        choices: () =>
          store()
            .attachments.filter((file) => file.path !== path)
            .map((file) => asChoice(file.path)),
        none: 'There are no files in this vault yet.',
        onPick: (id) => addPaths([id], at, arrow),
        other: {
          label: 'From this computer',
          run: () => {
            const input = document.createElement('input')
            input.type = 'file'
            input.multiple = true
            input.addEventListener('change', () => void addFiles([...(input.files ?? [])], at))
            input.click()
          },
        },
      })
    }

    /** A note of its own beside the canvas; its path, or null when it could not be made. */
    async function makeNote(name: string, text: string): Promise<NotePath | null> {
      const { createNote, pushToast, adapter } = store()
      const wanted = joinPath(dirname(path), `${sanitizeFileName(name.trim())}.md`)
      const why = whyNotMake(adapter, wanted)
      if (why !== null) {
        pushToast(why, 'error')
        return null
      }
      return await createNote(wanted, text, { typed: false })
    }

    const connect: Sheet['connect'] = (from, to, fromSide, toSide) => {
      if (!hasPlace(0, 1)) return
      const id = newCanvasId()
      const done = change((canvas) =>
        addEdge(canvas, { id, fromNode: from, toNode: to, ...(fromSide && { fromSide }), ...(toSide && { toSide }) }),
      )
      const [a, b] = [node(from), node(to)]
      if (!done || !a || !b) return
      say(`Drew an arrow from "${nameOf(a)}" to "${nameOf(b)}".`)
    }

    const others = (id: string): { id: string; label: string; detail: string }[] =>
      byPlace(now().nodes)
        .filter((other) => other.id !== id)
        .map((other) => ({ id: other.id, label: nameOf(other), detail: labelNow(other.id).split(',')[0]! }))

    const convert: Sheet['convert'] = async (id) => {
      const card = node(id)
      if (!card || kindOf(card) !== 'text') return
      const text = textIn(card, 'text')
      const suggested = nameOf(card) === 'Empty card' ? 'Untitled' : sanitizeFileName(nameOf(card).replace(/…$/, ''))
      const name = await store().askText('Convert to a note', suggested, {
        inputLabel: 'Name of the note',
        confirmLabel: 'Convert',
        message: 'The text of the card goes into a note beside this canvas, and the card shows that note.',
      })
      if (name === null || name.trim() === '') return
      const made = await makeNote(name, text)
      if (made === null) return
      // Only while the card still says what is in the note now; otherwise something would be lost.
      const now = node(id)
      if (!now || textIn(now, 'text') !== text) {
        store().pushToast(`The card was changed meanwhile, so it stays. Its earlier text is in "${plainName(made)}".`, 'info')
        return
      }
      if (change((canvas) => updateNodes(canvas, [id], { type: 'file', file: made, text: undefined }))) say(`The card shows the note "${basename(made)}" now.`)
    }

    const openCard: Sheet['open'] = (id, newTab = true) => {
      const card = node(id)
      if (!card) return
      const kind = kindOf(card)
      if (kind === 'link') {
        const address = addressOf(card)
        if (address !== null) window.open(address, '_blank', 'noopener,noreferrer')
        return
      }
      if (kind !== 'file') return
      const { notes, attachments, openFile, pushToast } = store()
      const file = textIn(card, 'file')
      if (!notes.has(file) && !attachments.some((entry) => entry.path === file)) {
        pushToast(`${file} is not in this vault.`, 'info')
        return
      }
      const subpath = textIn(card, 'subpath').replace(/^#/, '')
      openFile(file, { newTab, paneId, ...(subpath ? { subpath } : {}) })
    }

    const copy = (): string | null => {
      const ids = chosenNow()
      if (ids.length === 0) return null
      say(`Copied ${some(ids.length)}.`)
      return partAsText(partOf(now(), ids))
    }

    const addCopies = (part: CanvasModel, at?: Point): void => {
      if (!hasPlace(part.nodes.length, part.edges.length)) return
      const bounds = boundsOf(part.nodes)!
      // Where it was, a little beside it, if that can be seen; else in the middle.
      const seen = seenBy(viewport.get(), viewport.size())
      const to = at ?? (isInside(middleOf(bounds), seen) ? { x: middleOf(bounds).x + 20, y: middleOf(bounds).y + 20 } : middle())
      const [dx, dy] = [Math.round(to.x - middleOf(bounds).x), Math.round(to.y - middleOf(bounds).y)]
      // With their new ids already, so that they are the same however often the change is made.
      const fresh = addPart(emptyCanvas(), part, dx, dy)
      if (change((canvas) => ({ ...canvas, nodes: [...canvas.nodes, ...fresh.model.nodes], edges: [...canvas.edges, ...fresh.model.edges] }))) {
        choose(fresh.ids)
        say(`Added ${plural(fresh.ids.length, 'card')}.`)
      }
    }

    const show: Sheet['show'] = (what) => {
      const view = viewport.get()
      if (what === 'full') {
        const at = middle()
        const { width, height } = viewport.size()
        viewport.set({ x: at.x - width / 2, y: at.y - height / 2, zoom: 1 })
        return
      }
      const ids = new Set(chosenNow())
      const nodes = what === 'chosen' && ids.size > 0 ? now().nodes.filter((one) => ids.has(one.id)) : now().nodes
      if (nodes.length > 0) viewport.set(fit(boundsOf(nodes), viewport.size()))
      else viewport.set({ ...view, zoom: 1 })
    }

    const forChosen = (what: (canvas: CanvasModel, ids: string[]) => CanvasModel, said: (count: number) => string, tag?: string): void => {
      const ids = chosenNow()
      if (ids.length > 0 && change((canvas) => what(canvas, ids), tag)) say(said(ids.length))
    }

    return {
      change,
      say,
      choose,
      chooseEdge: (id: string | null) => {
        setChosen(NOBODY)
        setEdge(id)
      },
      toggle: (id: string) => {
        setEdge(null)
        setChosen((before) => {
          const next = new Set(before)
          if (!next.delete(id)) next.add(id)
          return next
        })
      },
      setSeveral,
      edit: (next: Editing | null) => {
        if (next === null || latest.current.canChange) setEditing(next)
        else say(latest.current.readOnly ?? 'This canvas is locked.')
      },
      setConnecting,
      setPicker,
      middle,
      add,
      addText,
      addGroup: () => {
        const ids = chosenNow()
        if (!hasPlace(1)) return
        const id = newCanvasId()
        const card = { ...newCard('group', 'group', spot('group'), {}), id }
        if (!change((canvas) => (ids.length > 0 ? groupNodes(canvas, ids, id) : addNode(canvas, free(card))))) return
        choose([id])
        reveal(id)
        setEditing({ what: 'card', id })
      },
      pickNote,
      pickFile,
      addPaths,
      addFiles,
      connect,
      pickTarget: (from: string) =>
        setPicker({
          title: 'Connect to',
          field: 'Name of the card',
          choices: () => others(from),
          none: 'There is no other card.',
          onPick: (to) => connect(from, to),
        }),
      pickConnected: (from: string) => {
        const near = new Set(now().edges.flatMap((one) => (one.fromNode === from ? [one.toNode] : one.toNode === from ? [one.fromNode] : [])))
        setPicker({
          title: 'Go to a connected card',
          field: 'Name of the card',
          choices: () => others(from).filter(({ id }) => near.has(id)),
          none: 'No arrow leads from or to this card.',
          onPick: (to) => {
            choose([to])
            reveal(to)
          },
        })
      },
      pickHeading: (id: string) => {
        const card = node(id)
        const note = card && store().notes.get(textIn(card, 'file'))
        if (!note) return
        const whole = { id: '', label: 'The whole note' }
        const headings = note.parsed.headings.map(({ text, level }) => ({ id: `#${text}`, label: text, detail: `Heading ${level}` }))
        setPicker({
          title: 'Narrow to a heading',
          field: 'Name of the heading',
          choices: () => [whole, ...headings.filter((one, index) => headings.findIndex((other) => other.id === one.id) === index)],
          none: 'This note has no headings.',
          onPick: (subpath) => {
            if (change((canvas) => updateNodes(canvas, [id], { subpath: subpath || undefined }))) say(`Shows ${labelNow(id)}.`)
          },
        })
      },
      convert,
      open: openCard,
      remove: () => {
        const line = latest.current.edgeThere
        if (line !== null) {
          if (change((canvas) => removeEdge(canvas, line))) say('Deleted the arrow.')
          return
        }
        forChosen(removeNodes, (count) => `Deleted ${some(count)}. No file was deleted.`)
        if (latest.current.canChange) choose([])
      },
      duplicate: () => {
        const ids = chosenNow()
        const part = partOf(now(), ids)
        if (ids.length === 0 || !hasPlace(part.nodes.length, part.edges.length)) return
        const fresh = duplicateNodes(part, ids)
        const added = new Set(fresh.ids)
        const nodes = fresh.model.nodes.filter((one) => added.has(one.id))
        const edges = fresh.model.edges.filter((one) => added.has(one.fromNode))
        if (!change((canvas) => ({ ...canvas, nodes: [...canvas.nodes, ...nodes], edges: [...canvas.edges, ...edges] }))) return
        choose(fresh.ids)
        say(`Duplicated ${some(ids.length)}.`)
      },
      copy,
      copyByMenu: async () => {
        const text = copy()
        // Without the clipboard of the computer the cards can still be pasted here.
        if (text !== null) await copyText(text)
      },
      paste: (text: string, at?: Point) => {
        const part = partIn(text)
        if (part) return addCopies(part, at)
        const url = addressIn(text)
        if (url !== null) {
          if (add(newCard('link', 'link', at ?? spot('link'), { url }))) say('Added a web page card.')
          return
        }
        if (text.trim() !== '') addText(at, undefined, text)
      },
      pasteKept: (at?: Point) => {
        const part = keptPart()
        if (part) addCopies(part, at)
      },
      colour: (color: string | null) => {
        const line = latest.current.edgeThere
        const said = color === null ? 'No color.' : 'Changed the color.'
        if (line !== null) {
          if (change((canvas) => updateEdge(canvas, line, { color: color ?? undefined }))) say(said)
        } else forChosen((canvas, ids) => updateNodes(canvas, ids, { color: color ?? undefined }), () => said)
      },
      arrange: (how: Alignment | 'across' | 'down') =>
        forChosen(
          (canvas, ids) => (how === 'across' || how === 'down' ? distribute(canvas, ids, how) : align(canvas, ids, how)),
          (count) => `Aligned ${some(count)}.`,
        ),
      order: (to: 'front' | 'back') =>
        forChosen(to === 'front' ? raise : lower, (count) => `Brought ${some(count)} to the ${to}.`),
      group: () => {
        const ids = chosenNow()
        const id = newCanvasId()
        if (ids.length === 0 || !hasPlace(1) || !change((canvas) => groupNodes(canvas, ids, id))) return
        choose([id])
        setEditing({ what: 'card', id })
      },
      ungroup: () => {
        forChosen(ungroup, () => 'Took the group away. Its cards stay.')
      },
      nudge: (dx: number, dy: number) => {
        const ids = chosenNow()
        if (ids.length === 0 || !change((canvas) => moveNodes(canvas, ids, dx, dy), `move ${ids.join(' ')}`)) return
        const first = node(ids[0]!)!
        reveal(first.id)
        say(`At ${first.x}, ${first.y}.`)
      },
      resize: (dx: number, dy: number) =>
        forChosen(
          (canvas, ids) =>
            updateNodes(canvas, ids, (one) => ({ width: Math.max(60, one.width + dx), height: Math.max(40, one.height + dy) })),
          () => {
            const first = node(chosenNow()[0]!)!
            return `${first.width} wide, ${first.height} high.`
          },
          `size ${chosenNow().join(' ')}`,
        ),
      fitText: (id: string) => {
        const card = node(id)
        const scroll = [...(root.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].find((one) => one.dataset.node === id)?.querySelector<HTMLElement>('.canvas-scroll')
        const inner = scroll?.firstElementChild
        if (!card || !scroll || !inner) return
        const style = getComputedStyle(scroll)
        const height = Math.ceil((inner as HTMLElement).offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 2)
        if (change((canvas) => resizeNode(canvas, id, { ...boxOf(card), height: Math.max(40, height) }))) say(`${height} high.`)
      },
      updateEdge: (what: EdgeChange, said: string) => {
        const line = latest.current.edgeThere
        if (line !== null && change((canvas) => updateEdge(canvas, line, what))) say(said)
      },
      step: (way: 'undo' | 'redo') => {
        if (!latest.current.canChange) return
        say(stepCanvas(path, way) ? (way === 'undo' ? 'Undone.' : 'Redone.') : `Nothing to ${way}.`)
      },
      lock: (on: boolean) => {
        setLocked(path, on)
        setEditing(null)
        setConnecting(null)
        say(on ? 'Locked. Nothing on this canvas can be changed in this browser.' : 'Unlocked.')
      },
      show,
      reveal,
    }
  }, [path, paneId, viewport, root, say])

  const editingThere = editing && (editing.what === 'edge' ? model.edges.some((one) => one.id === editing.id) : byId.has(editing.id)) ? editing : null

  // Another canvas in the same place, or one that may no longer be changed.
  useEffect(() => {
    if (canChange) return
    // The field goes, and the keys would be nowhere.
    if (document.activeElement?.matches(FIELD) && root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true })
    setEditing(null)
    setConnecting(null)
  }, [canChange, root])

  // Somebody took away what was typed in, and the field with it.
  useEffect(() => {
    if (editing === null || editingThere !== null) return
    setEditing(null)
    say(editing.what === 'edge' ? 'The arrow you were writing on was taken away.' : 'The card you were writing in was taken away.')
    if (document.activeElement === document.body) root.current?.focus({ preventScroll: true })
  }, [editing, editingThere, say, root])

  return {
    ...open,
    ...actions,
    path,
    paneId,
    model,
    chosen: there,
    active: there.size === 1 ? [...there][0]! : null,
    edge: edgeThere,
    editing: editingThere,
    connecting: connecting && byId.has(connecting.from) ? connecting : null,
    several,
    locked,
    canChange,
    readOnly,
    spoken,
    picker,
  }
}

const EMPTY = emptyCanvas()
const FIELD = '.canvas-text-input, .canvas-line-input'

/** An arrow to the new card, at the side that faces where it came from. */
function edgeTo(model: CanvasModel, { from, side }: NewArrow, to: string) {
  const nodes = nodesById(model.nodes)
  const [start, stop] = [nodes.get(from), nodes.get(to)]
  const toSide = start && stop ? nearestSide(boxOf(stop), middleOf(boxOf(start))) : undefined
  return { id: newCanvasId(), fromNode: from, toNode: to, fromSide: side, ...(toSide && { toSide }) }
}

export { SIZES }
