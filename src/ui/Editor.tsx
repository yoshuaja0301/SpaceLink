/**
 * SpaceLink — the markdown editor pane.
 *
 * The tricky part of hosting CodeMirror inside React is ownership of the
 * document. React must not re-render the text: a controlled `value` prop would
 * fight the editor on every keystroke (lost cursor, lost undo, lost IME
 * composition). So:
 *
 * - the editor owns the buffer and pushes changes *out* through
 *   `setNoteContent` (the store debounces the actual write);
 * - changes coming *in* — a rename rewriting links, a vault reload, the same
 *   note open in a second pane — arrive through an imperative store
 *   subscription and are applied only when the incoming text actually differs
 *   from what the editor already shows.
 *
 * Settings changes are compartment reconfigurations, never a rebuild, so the
 * undo history survives them.
 *
 * The editor is also one end of two window-event seams (see the table at the
 * bottom of docs/CONTRACTS.md): it listens for `spacelink:reveal-line` /
 * `spacelink:reveal-heading` and emits `spacelink:editor-scroll`. Both
 * listeners hang off `window` and read the current view through a ref, so
 * swapping notes can never leave one bound to a view that is gone.
 */
import { useEffect, useRef } from 'react'
import type { Extension } from '@codemirror/state'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import { leadsAlike, resolveLinkTarget } from '../core/graph/index'
import { plainAddress, resolveFileTarget } from '../core/graph/paths'
import { isDenied } from '../core/vault/access'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { attachFilesOnPasteAndDrop } from './editor/attachFiles'
import { rereadBlocks } from './editor/blocks/drawnBlocks'
import { leadsTo } from './editor/leadsTo'
import { mayTakeFocusOnMount } from './focus'
import { registerEditor } from './editor/markdownCommands'
import { flashLine, refreshDecorations } from './editor/markdownDecorations'
import {
  appearanceCompartment,
  createEditorExtensions,
  lineNumbersCompartment,
  lineNumbersExtension,
  spellcheckCompartment,
  spellcheckExtension,
} from './editor/setup'
import { editorAppearance } from './editor/editorTheme'
import { noteDrawing } from './editor/noteDrawing'
import { pasteHtml } from './editor/pasteHtml'
import { setSelected } from './editor/selected'
import { textChanges } from './editor/textChanges'
import { openAppLink } from './appLinks'
import { openTarget } from './noteLinks'
import { watchPictures } from './useRenderContext'

const readOnlyCompartment = new Compartment()
const vimCompartment = new Compartment()

/** Where the user was in each note, so switching tabs is not a trip to line 1. */
interface EditorMemory {
  anchor: number
  head: number
  scrollTop: number
}

/**
 * Module-level on purpose: the memory has to outlive both the component and the
 * `EditorState`, so closing a note and coming back to it still lands where you
 * left off.
 */
const memories = new Map<NotePath, EditorMemory>()

/**
 * How many notes' positions to keep. Nothing removes a single path from the map
 * — not a delete, not a rename — so without a cap a long session in a big vault
 * grows it without bound. Insertion order makes the map its own LRU list.
 */
const MAX_MEMORIES = 100

/** The vault (`vaultEpoch`) the positions were noted in. */
let memoriesOf = 0

/**
 * The positions noted in the vault that is open. A note of the same name in
 * another vault is another note, so the switch to it empties the map.
 */
function memoriesHere(): Map<NotePath, EditorMemory> {
  const { vaultEpoch } = useAppStore.getState()
  if (memoriesOf !== vaultEpoch) memories.clear()
  memoriesOf = vaultEpoch
  return memories
}

/** `epoch` is the vault the text in `view` belongs to: nothing is kept of one that has gone. */
function remember(view: EditorView, path: NotePath, epoch: number): void {
  const memories = memoriesHere()
  if (epoch !== memoriesOf) return
  const { anchor, head } = view.state.selection.main
  // Re-insert rather than overwrite, so the most recent note is always last.
  memories.delete(path)
  memories.set(path, { anchor, head, scrollTop: view.scrollDOM.scrollTop })
  while (memories.size > MAX_MEMORIES) {
    const oldest = memories.keys().next()
    if (oldest.done === true) break
    memories.delete(oldest.value)
  }
}

function restore(view: EditorView, path: NotePath): void {
  const memory = memoriesHere().get(path)
  if (!memory) return
  const max = view.state.doc.length
  view.dispatch({ selection: { anchor: Math.min(memory.anchor, max), head: Math.min(memory.head, max) } })
  const applyScroll = (): void => {
    view.scrollDOM.scrollTop = memory.scrollTop
  }
  // The scroller has no height until CodeMirror has measured it, so wait for a
  // frame where the browser can honour the offset.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyScroll)
  else applyScroll()
}

/** How long after the last change of the selection its words are counted. */
const COUNT_AFTER = 200

/** How long the revealed line stays lit. Long enough to find, short enough not to nag. */
const FLASH_MS = 1200

/**
 * Run `fn` on the next frame, or on a short timer where the browser has no
 * `requestAnimationFrame`. Returns the canceller for whichever was used.
 */
function nextFrame(fn: () => void): () => void {
  if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
    const id = requestAnimationFrame(fn)
    return () => cancelAnimationFrame(id)
  }
  const id = setTimeout(fn, 16)
  return () => clearTimeout(id)
}

/** `scrollTop / (scrollHeight - clientHeight)`, clamped to 0–1; 0 when nothing can scroll. */
function scrollRatio(view: EditorView): number {
  const el = view.scrollDOM
  const range = el.scrollHeight - el.clientHeight
  if (!(range > 0)) return 0
  const ratio = el.scrollTop / range
  if (!Number.isFinite(ratio)) return 0
  return Math.max(0, Math.min(1, ratio))
}

/** Put the caret at the start of `line` (0-based), centre it, and light it up. */
function revealLine(view: EditorView, line: number): void {
  const { doc } = view.state
  const number = Math.max(1, Math.min(doc.lines, Math.floor(line) + 1))
  const { from } = doc.line(number)
  view.dispatch({
    selection: { anchor: from },
    effects: [EditorView.scrollIntoView(from, { y: 'center' }), flashLine.of(from)],
  })
}

export function Editor({ path, paneId }: { path: NotePath; paneId: string }): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const extensionsRef = useRef<Extension[] | null>(null)
  /** The path whose document is currently loaded into the view. */
  const loadedRef = useRef<NotePath>(path)
  /** The vault that document came from, as the store counts them. */
  const loadedEpochRef = useRef(useAppStore.getState().vaultEpoch)
  /** The path this render was asked for — read by effects that run after it. */
  const pathRef = useRef<NotePath>(path)
  pathRef.current = path
  /** Cancels the queued `editor-scroll` emit, so one is sent per frame at most. */
  const scrollFrameRef = useRef<(() => void) | null>(null)
  /** The last rename and copy move this editor has looked at (see the document swap). */
  const seenRename = useRef(useAppStore.getState().renamed?.seq ?? 0)
  const seenRetarget = useRef(useAppStore.getState().retargeted?.seq ?? 0)
  /** Clears the reveal flash. Reset by a second reveal, cancelled on unmount. */
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fontSize = useAppStore((s) => s.settings.fontSize)
  const editorFont = useAppStore((s) => s.settings.editorFont)
  const showLineNumbers = useAppStore((s) => s.settings.showLineNumbers)
  const spellcheck = useAppStore((s) => s.settings.spellcheck)
  const readableLineLength = useAppStore((s) => s.settings.readableLineLength)
  const liveSyntaxHiding = useAppStore((s) => s.settings.liveSyntaxHiding)
  const vimKeys = useAppStore((s) => s.settings.vimKeys)
  /** The keys of Vim once they are fetched, for the next note as well. */
  const vimRef = useRef<Extension>([])
  const isActivePane = useAppStore((s) => s.activePaneId === paneId)
  const vaultEpoch = useAppStore((s) => s.vaultEpoch)

  /** The rules keep the reader from changing it: what was typed before can be read and copied. */
  const locked = useAppStore((s) => isDenied(s.adapter, path))
  const lockedRef = useRef(locked)
  lockedRef.current = locked

  const activeRef = useRef(isActivePane)
  activeRef.current = isActivePane

  /* ---- create / destroy the view ------------------------------------- */
  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined

    const settings = useAppStore.getState().settings
    // Also when a file arrives that the text already names, a pasted one say.
    const redraw = (): void => viewRef.current?.dispatch({ effects: refreshDecorations.of(null) })
    const pictures = watchPictures(redraw)
    const drawing = noteDrawing(
      () => loadedRef.current,
      () => viewRef.current,
    )
    let counting: ReturnType<typeof setTimeout> | undefined
    const stopWatching = useAppStore.subscribe((state, previous) => {
      if (state.attachments !== previous.attachments || !leadsAlike(state.index, previous.index)) redraw()
    })
    const extensions = createEditorExtensions({
      // These two read the store at call time rather than closing over a
      // snapshot: the link index changes whenever any note is edited, and
      // syntax hiding is flipped from the settings modal.
      resolveLink: (target) => {
        const { index, attachments } = useAppStore.getState()
        return resolveLinkTarget(target, loadedRef.current, index) ?? resolveFileTarget(target, loadedRef.current, attachments)
      },
      blocks: drawing.blocks,
      picture: (target) => pictures.of(plainAddress(target.replace(/^<|>$/g, '')), loadedRef.current),
      liveSyntaxHiding: () => useAppStore.getState().settings.liveSyntaxHiding,
      showLineNumbers: settings.showLineNumbers,
      spellcheck: settings.spellcheck,
      fontSize: settings.fontSize,
      editorFont: settings.editorFont,
      onChange: (doc) => {
        // The store ignores a set that changes nothing, which is exactly what
        // makes echoing an externally applied change back here harmless.
        useAppStore.getState().setNoteContent(loadedRef.current, doc, { typed: true })
      },
      onFocus: () => {
        registerEditor(paneId, viewRef.current)
        if (!activeRef.current) useAppStore.getState().setActivePane(paneId)
      },
      onScroll: (scrolled) => {
        // Scroll events arrive far faster than frames and the Preview can only
        // use one ratio per frame, so coalesce them.
        if (scrollFrameRef.current !== null) return
        scrollFrameRef.current = nextFrame(() => {
          scrollFrameRef.current = null
          if (typeof window === 'undefined' || typeof window.CustomEvent !== 'function') return
          window.dispatchEvent(
            new CustomEvent('spacelink:editor-scroll', { detail: { paneId, ratio: scrollRatio(scrolled) } }),
          )
        })
      },
    })
    // Appended rather than passed in: this needs the store, and the editor
    // module below it deliberately knows nothing about vaults.
    extensions.push(
      // Before every other key of the editor. Those of the app come first all the same: `useHotkeys`.
      vimCompartment.of(vimRef.current),
      readOnlyCompartment.of(EditorState.readOnly.of(lockedRef.current)),
      attachFilesOnPasteAndDrop(async (file) => {
        // Not into a text that takes nothing: the file would be saved for no note.
        if (lockedRef.current) return null
        const attached = await useAppStore.getState().attachFile(file, pathRef.current)
        return attached?.embed ?? null
      }),
      pasteHtml(() => useAppStore.getState().settings.pasteAsMarkdown),
      EditorView.updateListener.of(({ selectionSet, docChanged, view: shown }) => {
        if (!selectionSet && !docChanged) return
        clearTimeout(counting)
        counting = setTimeout(() => {
          const { doc, selection } = shown.state
          setSelected(paneId, selection.ranges.map(({ from, to }) => doc.sliceString(from, to)))
        }, COUNT_AFTER)
      }),
    )
    extensionsRef.current = extensions

    const initial = pathRef.current
    const view = new EditorView({
      state: EditorState.create({ doc: useAppStore.getState().notes.get(initial)?.content ?? '', extensions }),
      parent: host,
    })
    viewRef.current = view
    loadedRef.current = initial
    loadedEpochRef.current = useAppStore.getState().vaultEpoch
    registerEditor(paneId, view)
    restore(view, initial)
    // Not if the reader is in the quick switcher: see ui/focus.ts.
    if (activeRef.current && mayTakeFocusOnMount()) view.focus()

    return () => {
      remember(view, loadedRef.current, loadedEpochRef.current)
      registerEditor(paneId, null)
      stopWatching()
      pictures.close()
      drawing.close()
      clearTimeout(counting)
      setSelected(paneId, [])
      // A queued emit would fire for a view that no longer exists.
      scrollFrameRef.current?.()
      scrollFrameRef.current = null
      view.destroy()
      viewRef.current = null
      extensionsRef.current = null
    }
  }, [paneId])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(locked)) })
  }, [locked])

  /* ---- swap the document when the tab points at another note ---------- */
  // Or at a note of the same name in another vault. Left in the same editor
  // state, that note took the text of the one before it as an outside edit, and
  // undo then put what somebody else had typed in their note into this one.
  useEffect(() => {
    const view = viewRef.current
    const extensions = extensionsRef.current
    if (!view || !extensions) return
    const sameVault = loadedEpochRef.current === vaultEpoch
    if (sameVault && loadedRef.current === path) return

    // The same document under another name — renamed, here or on another
    // device, or the reader's own text moved to a conflict copy — goes on in
    // the same editor state. A fresh one put the caret at the top, where the
    // next keystrokes landed, and dropped everything that could be undone.
    // Each move is followed once, by the swap that comes right after it.
    const { renamed, retargeted, notes } = useAppStore.getState()
    const moved = (move: { from: NotePath; to: NotePath; seq: number } | null, seen: { current: number }): boolean => {
      const fresh = move !== null && move.seq > seen.current
      if (move) seen.current = move.seq
      return fresh && move.from === loadedRef.current && move.to === path
    }
    const followsRename = moved(renamed, seenRename)
    const followsCopy = moved(retargeted, seenRetarget)
    if (sameVault && (followsRename || followsCopy)) {
      loadedRef.current = path
      const shown = view.state.doc.toString()
      const content = notes.get(path)?.content
      if (content !== undefined && content !== shown) {
        view.dispatch({ changes: textChanges(shown, content), annotations: Transaction.addToHistory.of(false) })
      }
      return
    }

    remember(view, loadedRef.current, loadedEpochRef.current)
    setSelected(paneId, [])
    loadedRef.current = path
    loadedEpochRef.current = vaultEpoch

    // A fresh state rather than one enormous replace transaction: a different
    // note deserves its own undo history, and nothing from the previous note
    // can be undone into this one.
    const current = useAppStore.getState().settings
    view.setState(
      EditorState.create({ doc: useAppStore.getState().notes.get(path)?.content ?? '', extensions }),
    )
    // `setState` resets every compartment to the value baked in at mount, so
    // re-apply anything the user has changed since.
    view.dispatch({
      effects: [
        appearanceCompartment.reconfigure(editorAppearance({ fontSize: current.fontSize, fontFamily: current.editorFont })),
        lineNumbersCompartment.reconfigure(lineNumbersExtension(current.showLineNumbers)),
        spellcheckCompartment.reconfigure(spellcheckExtension(current.spellcheck)),
        readOnlyCompartment.reconfigure(EditorState.readOnly.of(lockedRef.current)),
        vimCompartment.reconfigure(vimRef.current),
      ],
    })
    restore(view, path)
  }, [path, paneId, vaultEpoch])

  /* ---- pull in edits made outside this editor ------------------------- */
  useEffect(
    () =>
      useAppStore.subscribe((state, previous) => {
        // `notes` is replaced wholesale on any content change, so this is a
        // cheap gate against the many store updates that are not about text.
        if (state.notes === previous.notes) return
        const view = viewRef.current
        if (!view) return
        // Another vault's note of this name: the swap above starts it afresh.
        if (state.vaultEpoch !== loadedEpochRef.current) return
        const content = state.notes.get(loadedRef.current)?.content
        if (content === undefined) return
        // The pane's tab has just moved off this note (a conflict moved the
        // reader to a copy of their text): what the note now holds is not
        // for this editor, which follows the tab in the swap above.
        const pane = state.panes.find((candidate) => candidate.id === paneId)
        const tab = pane?.tabs.find((candidate) => candidate.id === pane.activeTabId)
        if (tab?.kind === 'note' && tab.path !== null && tab.path !== loadedRef.current) return
        const shown = view.state.doc.toString()
        // Our own keystrokes arrive here first, already in agreement.
        if (content === shown) return
        // Only what differs is replaced, so the caret and the selection keep
        // to the same words when lines arrive above them, rather than staying
        // at the same offset in shifted text, and undo still knows what the
        // reader typed in between. And none of
        // it goes into the undo history: undo is for what the reader did.
        // Recorded, undo after another device's paragraph arrived took that
        // paragraph back out, and the autosave then wrote the older text over
        // it — passing the version check, since this device had read the
        // newer one.
        view.dispatch({
          changes: textChanges(shown, content),
          annotations: Transaction.addToHistory.of(false),
        })
      }),
    [paneId],
  )

  /* ---- reveal a line asked for by search / backlinks / the outline ----- */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    // Registered once and reading both refs live: the note this editor shows
    // changes without the listener being re-registered, and an event that
    // arrives between two documents finds the one actually loaded.
    const onReveal = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail as
        | { path?: unknown; line?: unknown }
        | null
        | undefined
      if (!detail || typeof detail !== 'object') return
      if (detail.path !== loadedRef.current) return
      const { line } = detail
      if (typeof line !== 'number' || !Number.isFinite(line)) return
      const view = viewRef.current
      if (!view) return
      revealLine(view, line)
      if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
      flashTimerRef.current = setTimeout(() => {
        flashTimerRef.current = null
        viewRef.current?.dispatch({ effects: flashLine.of(null) })
      }, FLASH_MS)
    }
    // `reveal-heading` carries a slug for the preview and a line for us.
    window.addEventListener('spacelink:reveal-line', onReveal)
    window.addEventListener('spacelink:reveal-heading', onReveal)
    return () => {
      window.removeEventListener('spacelink:reveal-line', onReveal)
      window.removeEventListener('spacelink:reveal-heading', onReveal)
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
    }
  }, [])

  /* ---- live settings --------------------------------------------------- */
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: appearanceCompartment.reconfigure(editorAppearance({ fontSize, fontFamily: editorFont })),
    })
  }, [fontSize, editorFont])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: lineNumbersCompartment.reconfigure(lineNumbersExtension(showLineNumbers)) })
  }, [showLineNumbers])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: spellcheckCompartment.reconfigure(spellcheckExtension(spellcheck)) })
  }, [spellcheck])

  useEffect(() => {
    const wear = (keys: Extension): void => {
      vimRef.current = keys
      viewRef.current?.dispatch({ effects: vimCompartment.reconfigure(keys) })
    }
    if (!vimKeys) return
    let isOver = false
    import('./editor/vimKeys').then(
      ({ vimExtension }) => !isOver && wear(vimExtension),
      () => useAppStore.getState().pushToast('The Vim keys could not be loaded. Check the connection and try again, or reload the app.', 'error'),
    )
    return () => {
      isOver = true
      wear([])
    }
  }, [vimKeys])

  useEffect(() => {
    // Syntax hiding is neither a document nor a selection change, so the
    // decoration plugin has to be told to rebuild.
    viewRef.current?.dispatch({ effects: [refreshDecorations.of(null), rereadBlocks.of(null)] })
  }, [liveSyntaxHiding])

  /* ---- clicks ---------------------------------------------------------- */
  const onMouseDown = (event: React.MouseEvent<HTMLDivElement>): void => {
    const store = useAppStore.getState()
    if (store.activePaneId !== paneId) store.setActivePane(paneId)

    const target = event.target as HTMLElement | null
    if (!target || typeof target.closest !== 'function') return

    // A click on a picture puts the cursor there, and what is written shows.
    if (target.closest('.cm-picture')) return

    const link = target.closest('.cm-wikilink, .cm-link') as HTMLElement | null
    if (link && event.button === 0) {
      // Handled on mousedown, before the editor sees it, so the caret never jumps
      // into the link first: the link would be drawn anew, and lose its heading.
      event.preventDefault()
      const newTab = event.metaKey || event.ctrlKey
      const typed = link.dataset.url ?? ''
      const leads = typed === '' ? null : leadsTo(typed)
      if (leads !== null) {
        if (/^(?:https?:|mailto:)/i.test(leads)) window.open(leads, '_blank', 'noopener,noreferrer')
        else openAppLink(leads)
        return
      }
      const address = typed.replace(/^<|>$/g, '')
      // `data-preview` has the heading or the block too (see `linkHover`).
      const marked = link.closest<HTMLElement>('[data-preview]') ?? link.querySelector<HTMLElement>('[data-preview]')
      const wanted = marked?.dataset.preview ?? link.dataset.target ?? plainAddress(address)
      if (wanted !== '') openTarget(wanted.startsWith('#') ? loadedRef.current + wanted : wanted, loadedRef.current, newTab)
      return
    }

    const tag = target.closest('.cm-tag') as HTMLElement | null
    if (tag) {
      event.preventDefault()
      const name = tag.dataset.tag ?? ''
      if (name !== '') {
        store.setSearchQuery(`tag:${name}`)
        // `setSidebarPanel` toggles, so only nudge it when it is not there yet.
        if (store.sidebarPanel !== 'search') store.setSidebarPanel('search')
      }
    }
  }

  return (
    <div
      ref={hostRef}
      className={readableLineLength ? 'editor-host is-readable-width' : 'editor-host'}
      data-path={path}
      onMouseDownCapture={onMouseDown}
    />
  )
}

export default Editor
