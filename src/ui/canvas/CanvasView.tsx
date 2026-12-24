/**
 * SpaceLink — a canvas on the screen: cards and arrows on a sheet without edges.
 *
 * What is on it is in the file (`useCanvasDocument`), what can be done in
 * `useSheet`, and here it is drawn and hears the pointer and the keys. The
 * sheet is one stop of the Tab key: the focus stays on it, and it says which
 * card the keys are at.
 */
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { boundsOf, boxOf, curveBetween, fit, nearestSide, middleOf, nodesById, sidePoint, toCanvas, toScreen, touches } from '../../core/canvas/geometry'
import type { EdgeShape, Point, View } from '../../core/canvas/geometry'
import { addNode, updateEdge, updateNodes } from '../../core/canvas/ops'
import { kindOf, newCanvasId, textIn } from '../../core/canvas/types'
import type { CanvasNode } from '../../core/canvas/types'
import { plainName, useAppStore } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { useNarrow } from '../bases/useBase'
import { Modal } from '../Modal'
import { TextFileView } from '../TextFileView'
import { useContextMenu } from '../useContextMenu'
import { CANVAS_EVENT } from './canvasEvents'
import type { CanvasRequest } from './canvasEvents'
import { CanvasCard, CanvasGroup } from './CanvasCard'
import type { CardProps } from './CanvasCard'
import { CanvasEdges, edgesNear } from './CanvasEdges'
import { CanvasMenu, besideCard, itemsFor } from './CanvasMenu'
import type { MenuRequest } from './CanvasMenu'
import { withTallComments } from './comments'
import { CanvasOverlay } from './CanvasOverlay'
import { CanvasPicker } from './CanvasPicker'
import { CanvasToolbar } from './CanvasToolbar'
import { CardHostProvider, useSharedContext } from './host'
import { KEY_LIST, keyAction } from './keys'
import { useGestures } from './useGestures'
import { nameNow, useCanvasDocument } from './useCanvasDocument'
import { useSheet } from './useSheet'
import type { Editing, Sheet } from './useSheet'
import { ViewportContext, createViewport, FAR, keepPlace, placeOf, useFollowsView, useRegion, useViewport } from './viewport'
import { arrowsOf, byPlace, labelOf, plural } from './words'

const USED = 'a[href], button, input, summary, audio[controls], video[controls], iframe, [tabindex="0"]'

/**
 * The links, boxes and tables in a card are reached through the card, or the
 * Tab key would have to pass all of them. From there Escape leads back.
 */
function intoOf(root: HTMLElement | null, id: string | null): (() => void) | null {
  if (id === null) return null
  const card = [...(root?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].find((one) => one.dataset.node === id)
  const first = card?.querySelector<HTMLElement>(USED)
  return first ? () => setTimeout(() => first.focus({ preventScroll: true }), 0) : null
}

/** How long a card that somebody else changed is marked, in ms. */
const MARKED_MS = 2000
/** How long after the last movement the sheet counts as still again. */
const STILL_MS = 160
/** From this many groups on their dashes take the browser seconds to draw. */
const MANY_GROUPS = 200

/* ------------------------------------------------------------------ *
 * The cards and arrows
 * ------------------------------------------------------------------ */

interface LayerProps {
  sheet: Sheet
  nodes: readonly CanvasNode[]
  marked: ReadonlySet<string>
  domId(id: string): string
  onText: CardProps['onText']
  onLabel(id: string, text: string, was: string): void
  onEnd(): void
}

/** Only what is near the screen is in the page. It is moved as a whole with the view. */
function Layer({ sheet, nodes, marked, domId, onText, onLabel, onEnd }: LayerProps): JSX.Element {
  const layer = useRef<HTMLDivElement | null>(null)
  useFollowsView(layer)
  const { box, far } = useRegion()
  const { chosen, editing, active, connecting, canChange, model } = sheet

  const near = nodes.filter((node) => touches(boxOf(node), box) || node.id === active || node.id === editing?.id || node.id === connecting?.to)
  const arrows = arrowsOf(model.edges)
  const byId = nodesById(nodes)
  const edges = useMemo(() => edgesNear(model.edges, nodesById(nodes), box), [model.edges, nodes, box])
  const cards = model.nodes.length
  const draw = (Kind: typeof CanvasCard) => (node: CanvasNode) => (
    <Kind
      key={node.id}
      node={node}
      domId={domId(node.id)}
      arrows={arrows.get(node.id)}
      chosen={chosen.has(node.id)}
      editing={editing?.what === 'card' && editing.id === node.id}
      far={far}
      elsewhere={marked.has(node.id)}
      canChange={canChange}
      cards={cards}
      onText={onText}
      onEnd={onEnd}
    />
  )
  const groups = near.filter((node) => kindOf(node) === 'group')
  return (
    <div ref={layer} className={`canvas-layer${far ? ' is-far' : ''}${groups.length > MANY_GROUPS ? ' has-many' : ''}`}>
      {groups.map(draw(CanvasGroup))}
      <CanvasEdges
        edges={edges}
        nodes={byId}
        chosen={sheet.edge}
        editing={editing?.what === 'edge' ? editing.id : null}
        far={far}
        cards={cards}
        onText={onLabel}
        onEnd={onEnd}
      />
      {near.filter((node) => kindOf(node) !== 'group').map(draw(CanvasCard))}
    </div>
  )
}

/** The cards that somebody else has just changed, for as long as that is news. */
function useMarked(elsewhere: readonly string[]): ReadonlySet<string> {
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set())
  // Those of before the canvas was opened here are not news.
  const seen = useRef(elsewhere)
  useEffect(() => {
    if (seen.current === elsewhere) return undefined
    seen.current = elsewhere
    if (elsewhere.length === 0) return undefined
    setMarked(new Set(elsewhere))
    const timer = setTimeout(() => setMarked(new Set()), MARKED_MS)
    return () => clearTimeout(timer)
  }, [elsewhere])
  return marked
}

/* ------------------------------------------------------------------ *
 * The sheet
 * ------------------------------------------------------------------ */

/** What a pane showed and was doing. A canvas that is renamed is drawn anew under its other name, and goes on with it. */
interface Left {
  path: NotePath
  view: View
  chosen: ReadonlySet<string>
  focused: boolean
  editing: Editing | null
  caret: readonly [number, number]
}
const leftIn = new Map<string, Left>()

interface BoardProps {
  path: NotePath
  paneId: string
  /** The card to go to, if one was asked for. */
  wanted?: string | undefined
}

function Board({ path, paneId, wanted }: BoardProps): JSX.Element {
  const root = useRef<HTMLDivElement | null>(null)
  const bar = useRef<HTMLDivElement | null>(null)
  const viewport = useViewport()
  const sheet = useSheet(path, paneId, viewport, root)
  const { model, chosen, active, connecting, editing, canChange } = sheet
  const narrow = useNarrow()
  const [help, setHelp] = useState(false)
  const { menu, open: showMenu, close: closeMenu } = useContextMenu()
  const context = useSharedContext(path)
  const host = useMemo(() => ({ path, render: context }), [path, context])
  const name = plainName(path)
  const prefix = useId()
  // The name of an element that others point to has no spaces; an id in a file can.
  const domId = useCallback((id: string) => `${prefix}${id.replace(/[\s%]/g, (sign) => `%${sign.charCodeAt(0)};`)}`, [prefix])
  const marked = useMarked(sheet.elsewhere)

  const latest = useRef(sheet)
  latest.current = sheet

  const caret = useRef<Left['caret'] | null>(null)
  useLayoutEffect(() => {
    const before = leftIn.get(paneId)
    if (before && before.path !== path && nameNow(before.path) === path) {
      const { choose: chooseAgain, edit: editAgain } = latest.current
      viewport.set(before.view)
      chooseAgain(before.chosen)
      if (before.focused) root.current!.focus({ preventScroll: true })
      if (before.editing) {
        caret.current = before.caret
        editAgain(before.editing)
      }
    }
    const element = root.current!
    return () => {
      const field = document.activeElement
      const focused = element.contains(field)
      const typed = focused && (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) ? field : null
      const now: Left = {
        path,
        view: viewport.get(),
        chosen: latest.current.chosen,
        focused,
        editing: typed ? latest.current.editing : null,
        caret: [typed?.selectionStart ?? 0, typed?.selectionEnd ?? 0],
      }
      leftIn.set(paneId, now)
      setTimeout(() => leftIn.get(paneId) === now && leftIn.delete(paneId), 0)
    }
  }, [path, paneId, viewport])
  // After the field has put it at the end.
  useEffect(() => {
    const field = document.activeElement
    if (caret.current && field instanceof HTMLTextAreaElement) field.setSelectionRange(...caret.current)
    if (editing) caret.current = null
  }, [editing])

  // A list of links leads to one of the cards. Asked for once: the tab forgets it, or a reload would go there again.
  useEffect(() => {
    if (!wanted) return
    const card = latest.current.model.nodes.find(({ id }) => id === wanted)
    if (card) {
      latest.current.choose([wanted])
      // From too far to read, it is brought near.
      if (viewport.get().zoom < FAR) viewport.set(fit(boundsOf([card]), viewport.size()))
      else latest.current.reveal(wanted)
      root.current!.focus({ preventScroll: true })
    } else useAppStore.getState().pushToast('That card is not on this canvas any more.', 'info')
    useAppStore.getState().openFile(path, { paneId, subpath: '' })
  }, [wanted, path, paneId, viewport])

  /* -- the picture --------------------------------------------------- */

  const savePicture = useCallback(async (): Promise<void> => {
    const { model: now } = latest.current
    const { pushToast } = useAppStore.getState()
    if (now.nodes.length === 0) return pushToast('There is nothing on this canvas yet.', 'info')
    try {
      const { savePicture: save } = await import('./exportImage')
      await save(now, name, root.current ?? document.documentElement)
      pushToast('Text is shown plainly in the picture.', 'success')
    } catch (error) {
      pushToast(`Could not make a picture of "${name}". ${error instanceof Error ? error.message : ''}`.trim(), 'error')
    }
  }, [name])

  useEffect(() => {
    const asked = (event: Event): void => {
      // Two panes can show a canvas; the command is about the one that is worked in.
      if (useAppStore.getState().activePaneId === paneId && (event as CustomEvent<CanvasRequest>).detail === 'picture') void savePicture()
    }
    window.addEventListener(CANVAS_EVENT, asked)
    return () => window.removeEventListener(CANVAS_EVENT, asked)
  }, [paneId, savePicture])

  /* -- menus --------------------------------------------------------- */

  const openMenu = useCallback(
    (request: MenuRequest): void => {
      // A moment later: the rows are about what is chosen by then, and a menu
      // that has just closed is gone from the page.
      setTimeout(() => {
        const items = itemsFor({
          sheet: latest.current,
          request,
          open: openMenu,
          narrow,
          onHelp: () => setHelp(true),
          onPicture: () => void savePicture(),
          onInto: intoOf(root.current, latest.current.active),
        })
        root.current?.focus({ preventScroll: true })
        showMenu({ clientX: request.x, clientY: request.y }, items)
      }, 0)
    },
    [narrow, savePicture, showMenu],
  )

  const onWindow = (at: Point): Point => {
    const { left, top } = root.current!.getBoundingClientRect()
    const on = toScreen(viewport.get(), at)
    return { x: left + on.x, y: top + on.y }
  }

  const openByKeys = (): void => {
    const node = active === null ? undefined : nodesById(model.nodes).get(active)
    const at = node ? besideCard(node) : sheet.middle()
    openMenu({ kind: sheet.edge !== null ? 'edge' : chosen.size > 0 ? 'card' : 'sheet', ...onWindow(at) })
  }

  const closeAndReturn = useCallback((): void => {
    closeMenu()
    // The menu had the focus and is gone. What is chosen in it may take it on from here.
    if (document.activeElement?.closest('.canvas-menu') || document.activeElement === document.body) root.current?.focus({ preventScroll: true })
  }, [closeMenu])

  /* -- the pointer --------------------------------------------------- */

  const gestures = useGestures(sheet, viewport, root, openMenu)
  const { shown } = gestures
  const change = shown?.change
  // Made to the canvas as it is now, so what others do meanwhile is seen, and stays.
  const nodes = useMemo(() => withTallComments((change ? change(model) : model).nodes), [change, model])

  // A sheet is as large as its pane, and still shows the middle of what it showed.
  useLayoutEffect(() => {
    const element = root.current!
    // The browser scrolls it to bring a field into view. It has nothing to scroll: the view moves.
    const back = (): void => void ([element.scrollLeft, element.scrollTop] = [0, 0])
    element.addEventListener('scroll', back)
    return () => element.removeEventListener('scroll', back)
  }, [])

  // Kept on a layer of its own while it moves, which is quick, and drawn sharp again after.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const key = `${paneId} ${path}`
    const moved = (): void => {
      root.current?.classList.add('is-moving')
      clearTimeout(timer)
      timer = setTimeout(() => root.current?.classList.remove('is-moving'), STILL_MS)
      keepPlace(key, viewport.get())
    }
    const off = viewport.subscribe(moved)
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [viewport, paneId, path])

  /* -- texts --------------------------------------------------------- */

  const { change: write, choose, edit } = sheet
  const onText = useCallback<CardProps['onText']>(
    (id, key, text, was) => {
      const beside = newCanvasId()
      let lost = false
      write((canvas) => {
        const node = nodesById(canvas.nodes).get(id)
        lost = key === 'text' && (!node || textIn(node, 'text') !== was)
        if (!lost) return updateNodes(canvas, [id], { [key]: text === '' && key === 'label' ? undefined : text })
        // Somebody else changed this very card, or took it away, while this was typed: both texts stay.
        const place = node ? boxOf(node) : { x: 0, y: 0, width: 260, height: 100 }
        return text === was ? canvas : addNode(canvas, { ...place, id: beside, type: 'text', text, x: place.x + 20, y: place.y + 20 })
      }, `text ${id}`, true)
      if (lost) useAppStore.getState().pushToast('This card was changed elsewhere meanwhile. Your text is on a card beside it.', 'info')
    },
    [write],
  )
  const onLabel = useCallback(
    (id: string, text: string): void => void write((canvas) => updateEdge(canvas, id, { label: text === '' ? undefined : text }), `label ${id}`, true),
    [write],
  )
  const onEnd = useCallback((): void => {
    edit(null)
    root.current?.focus({ preventScroll: true })
  }, [edit])

  /* -- the keys ------------------------------------------------------ */

  /** After Escape, or past the last card, the Tab key is the browser's again. */
  const leaving = useRef(false)

  const step = (way: 1 | -1): boolean => {
    const order = byPlace(model.nodes)
    if (connecting) {
      const others = order.filter((node) => node.id !== connecting.from)
      if (others.length === 0) return true
      const at = others.findIndex((node) => node.id === (connecting.to ?? ''))
      const next = others[at === -1 ? (way === 1 ? 0 : others.length - 1) : (at + way + others.length) % others.length]!
      sheet.setConnecting({ from: connecting.from, to: next.id })
      sheet.reveal(next.id)
      sheet.say(`To ${labelOf(next, arrowsOf(model.edges).get(next.id))}`)
      return true
    }
    if (leaving.current) return false
    const last = [...chosen].at(-1)
    const at = last === undefined ? (way === 1 ? -1 : order.length) : order.findIndex((node) => node.id === last)
    const next = order[at + way]
    if (!next) return false
    choose([next.id])
    sheet.reveal(next.id)
    return true
  }

  const escape = (): void => {
    if (connecting) {
      sheet.setConnecting(null)
      sheet.say('No arrow was drawn.')
    } else if (!gestures.cancel()) {
      if (sheet.several) sheet.setSeveral(false)
      choose([])
      leaving.current = true
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.target !== root.current) {
      // Out of something in a card: back to the sheet.
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as Element).closest('[role="dialog"], [role="menu"]')) {
        event.preventDefault()
        root.current?.focus({ preventScroll: true })
      }
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      gestures.setSpace(true)
      return
    }
    const action = keyAction(event)
    if (!action) return
    if (action.do !== 'next' && action.do !== 'previous' && action.do !== 'escape') leaving.current = false
    if (action.do === 'next' || action.do === 'previous') {
      if (step(action.do === 'next' ? 1 : -1)) event.preventDefault()
      else if (action.do === 'next') {
        // Past what can be reached inside the cards, which are part of this one stop.
        event.preventDefault()
        choose([])
        bar.current?.querySelector('button')?.focus()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    switch (action.do) {
      case 'enter':
        if (connecting) {
          if (connecting.to === null) return
          sheet.connect(connecting.from, connecting.to)
          sheet.setConnecting(null)
        } else if (sheet.edge !== null) edit({ what: 'edge', id: sheet.edge })
        else if (active !== null) {
          // What cannot be edited can still be used.
          const into = canChange ? null : intoOf(root.current, active)
          if (into && kindOf(nodesById(model.nodes).get(active)!) === 'text') into()
          else gestures.enter(active)
        }
        return
      case 'escape':
        return escape()
      case 'new':
        if (canChange) sheet.addText()
        else sheet.say(sheet.readOnly ?? 'This canvas is locked.')
        return
      case 'arrow':
        if (!canChange || active === null) return sheet.say(canChange ? 'Choose one card first.' : (sheet.readOnly ?? 'This canvas is locked.'))
        sheet.setConnecting({ from: active, to: null })
        sheet.say('An arrow from this card. Tab chooses the other card, Enter draws it, Escape stops.')
        return
      case 'move': {
        if (chosen.size > 0) return sheet.nudge(action.dx, action.dy)
        // With nothing chosen they look around.
        const view = viewport.get()
        viewport.set({ ...view, x: view.x + (action.dx * 4) / view.zoom, y: view.y + (action.dy * 4) / view.zoom })
        return
      }
      case 'delete':
        return sheet.remove()
      case 'all':
        choose(model.nodes.map(({ id }) => id))
        return sheet.say(`Chose ${plural(model.nodes.length, 'card')}.`)
      case 'duplicate':
        return sheet.duplicate()
      case 'undo':
      case 'redo':
        return sheet.step(action.do)
      case 'show-all':
        return sheet.show('all')
      case 'show-chosen':
        return sheet.show('chosen')
      case 'show-full':
        return sheet.show('full')
      case 'help':
        return setHelp(true)
      case 'menu':
        return openByKeys()
    }
  }

  const onClipboard = (event: ReactClipboardEvent, cut: boolean): void => {
    if (event.target !== root.current || (cut && !canChange)) return
    const text = sheet.copy()
    if (text === null) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', text)
    if (cut) sheet.remove()
  }
  const onPaste = (event: ReactClipboardEvent): void => {
    if (event.target !== root.current || !canChange) return
    event.preventDefault()
    const files = [...event.clipboardData.files]
    if (files.length > 0) void sheet.addFiles(files)
    else sheet.paste(event.clipboardData.getData('text/plain'))
  }

  /* -- dropping ------------------------------------------------------ */

  const onDragOver = (event: ReactDragEvent): void => {
    const { types } = event.dataTransfer
    if (!canChange || !(types.includes('Files') || types.includes('text/plain'))) return
    event.preventDefault()
    // Of the file list it is a move, of the computer a copy. Nothing is taken away from either.
    event.dataTransfer.dropEffect = types.includes('Files') ? 'copy' : 'move'
  }
  const onDrop = (event: ReactDragEvent): void => {
    if (!canChange) return
    event.preventDefault()
    event.stopPropagation()
    const { left, top } = root.current!.getBoundingClientRect()
    const at = toCanvas(viewport.get(), { x: event.clientX - left, y: event.clientY - top })
    const files = [...event.dataTransfer.files]
    if (files.length > 0) return void sheet.addFiles(files, at)
    // Any text can be dropped, and only the path of a file is one.
    const dropped = event.dataTransfer.getData('text/plain')
    const { notes, attachments } = useAppStore.getState()
    if (notes.has(dropped) || attachments.some((file) => file.path === dropped)) sheet.addPaths([dropped], at)
  }

  /* -- what is drawn ------------------------------------------------- */

  const byId = nodesById(nodes)
  const nowChosen = shown?.chosen ?? chosen
  const { box } = useRegion()
  const outlined = [...nowChosen].flatMap((id) => {
    const node = byId.get(id)
    return node && touches(boxOf(node), box) ? [node] : []
  })
  const busy = shown !== null || editing !== null || connecting !== null
  const only = canChange && active !== null && !busy ? (byId.get(active) ?? null) : null
  const under = canChange && !busy && gestures.over !== null ? (byId.get(gestures.over) ?? null) : null
  const sized = gestures.shown?.change && active !== null ? null : only

  let arrow: EdgeShape | null = shown?.arrow?.shape ?? null
  let target = shown?.arrow?.over ? (byId.get(shown.arrow.over) ?? null) : null
  if (connecting) {
    target = connecting.to === null ? null : (byId.get(connecting.to) ?? null)
    const from = byId.get(connecting.from)
    if (from && target) {
      const [a, b] = [boxOf(from), boxOf(target)]
      arrow = curveBetween(sidePoint(a, nearestSide(a, middleOf(b))), sidePoint(b, nearestSide(b, middleOf(a))), { from: false, to: true })
    }
  }
  const at = connecting?.to ?? active

  return (
    <CardHostProvider value={host}>
      <div
        ref={root}
        className={`canvas-sheet${gestures.holdsSpace ? ' is-space' : ''}${canChange ? '' : ' is-locked'}`}
        role="application"
        aria-label={`${name}, canvas with ${plural(model.nodes.length, 'card')} and ${plural(model.edges.length, 'arrow')}. Tab goes from card to card, a question mark shows all keys.`}
        aria-activedescendant={at === null ? undefined : domId(at)}
        tabIndex={0}
        {...gestures.handlers}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => event.key === ' ' && gestures.setSpace(false)}
        onFocus={(event) => {
          if (event.target === root.current && !root.current?.contains(event.relatedTarget)) leaving.current = false
        }}
        onBlur={() => gestures.setSpace(false)}
        onCopy={(event) => onClipboard(event, false)}
        onCut={(event) => onClipboard(event, true)}
        onPaste={onPaste}
        // A picture or a link in a card would be dragged by the browser instead of the card.
        onDragStart={(event) => event.preventDefault()}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <Layer sheet={sheet} nodes={nodes} marked={marked} domId={domId} onText={onText} onLabel={onLabel} onEnd={onEnd} />
        <CanvasOverlay
          chosen={editing?.what === 'card' ? [] : outlined}
          sized={sized}
          dotted={only ?? under}
          target={target}
          guides={shown?.guides ?? []}
          area={shown?.area ?? null}
          arrow={arrow}
        />
        {model.nodes.length === 0 && (
          <p className="canvas-hint">
            {!canChange ? 'There is nothing on this canvas.' : narrow ? 'Tap "Card" below to begin.' : 'Double-click anywhere for a new card, or press N.'}
          </p>
        )}
      </div>
      <CanvasToolbar
        sheet={sheet}
        narrow={narrow}
        bar={bar}
        onMore={({ left, top }) => openMenu({ kind: sheet.edge !== null ? 'edge' : chosen.size > 0 ? 'card' : 'sheet', x: left, y: top })}
        onBack={() => {
          root.current?.focus({ preventScroll: true })
          // Shift+Tab then begins with the last card, and does not leave at once.
          leaving.current = false
        }}
      />
      <CanvasMenu menu={menu} narrow={narrow} onClose={closeAndReturn} />
      {sheet.picker && <CanvasPicker request={sheet.picker} onClose={() => sheet.setPicker(null)} />}
      <Modal open={help} title="Keys on a canvas" onClose={() => setHelp(false)}>
        <dl className="canvas-keys">
          {KEY_LIST.map(([keys, what]) => (
            <div key={keys}>
              <dt>{keys}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </Modal>
      <p className="canvas-spoken" role="status" aria-live="polite">
        {sheet.spoken}
      </p>
    </CardHostProvider>
  )
}

/* ------------------------------------------------------------------ *
 * Around it
 * ------------------------------------------------------------------ */

/** A board that can be read. It is measured first, so that all of it is seen when it opens. */
function Sized({ path, paneId, wanted, first }: BoardProps & { first: readonly CanvasNode[] }): JSX.Element {
  const frame = useRef<HTMLElement | null>(null)
  const size = useRef({ width: 1, height: 1 })
  const [viewport] = useState(() => createViewport(() => size.current))
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const element = frame.current!
    // The bar lies over the lower edge, and counts as part of the sheet.
    const measure = (): void => {
      const { clientWidth, clientHeight } = element
      const before = size.current
      size.current = { width: clientWidth || 800, height: clientHeight || 600 }
      const { zoom, x, y } = viewport.get()
      // Larger or smaller around the same middle. Set anew also for the part that has to be in the page.
      if (before.width > 1) {
        viewport.set({
          zoom,
          x: x + (before.width - size.current.width) / 2 / zoom,
          y: y + (before.height - size.current.height) / 2 / zoom,
        })
      }
    }
    measure()
    viewport.set(placeOf(`${paneId} ${path}`) ?? fit(boundsOf(first), size.current, 60))
    setReady(true)
    if (typeof ResizeObserver !== 'function') return undefined
    const watcher = new ResizeObserver(measure)
    watcher.observe(element)
    return () => watcher.disconnect()
    // For the canvas that is opened: what is changed on it later does not move the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport, path, paneId])

  return (
    <section ref={frame} className="canvas" aria-label={plainName(path)}>
      {ready && (
        <ViewportContext.Provider value={viewport}>
          <Board path={path} paneId={paneId} wanted={wanted} />
        </ViewportContext.Provider>
      )}
    </section>
  )
}

export function CanvasView({ path, paneId, wanted }: BoardProps): JSX.Element {
  const { doc, read } = useCanvasDocument(path)
  if (read === null) return <TextFileView path={path} paneId={paneId} />
  if (!read.ok) return <TextFileView path={path} paneId={paneId} problem={{ ...(read.line === undefined ? {} : { line: read.line }), message: read.message }} />
  return <Sized key={doc.path} path={path} paneId={paneId} wanted={wanted} first={read.model.nodes} />
}

/** What the shell draws for a tab. */
export function CanvasTab({ tab, paneId }: { tab: Tab; paneId: string }): JSX.Element {
  return <CanvasView path={tab.path ?? ''} paneId={paneId} wanted={tab.subpath} />
}
