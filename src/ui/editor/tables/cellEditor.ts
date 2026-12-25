/**
 * SpaceLink — the field in the cell of a table that is being written in: a small
 * editor with the suggestions for `[[` and the spell checker of the note.
 *
 * It has no history of its own and keeps nothing: each change is written into
 * the note before it shows here (`write`), so undo, saving and what comes from
 * other devices are those of the note.
 */
import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { standardKeymap } from '@codemirror/commands'
import type { Transaction } from '@codemirror/state'
import { Prec } from '@codemirror/state'
import type { KeyBinding } from '@codemirror/view'
import { EditorView, keymap, tooltips } from '@codemirror/view'

import { editorTheme } from '../editorTheme'
import { wikilinkCompletion } from '../wikilinkComplete'

export interface CellSetup {
  text: string
  anchor: number
  head: number
  /** "Row 2, Priority" */
  label: string
  /** Of the note, for its spell checker. */
  outer: EditorView
  keys: readonly KeyBinding[]
  /** Puts it into the note. False when that cannot be, and then it does not show either. */
  write: (transactions: readonly Transaction[]) => boolean
  /** The cursor moved, and nothing was written. */
  onMove: () => void
  /** Files on the clipboard: the note takes them in. */
  onFiles: (event: ClipboardEvent) => void
}

/** Beside the note, for the table scrolls sideways and would cut them off. What the library puts there is as high as an editor. */
function roomForTips(outer: EditorView): HTMLElement {
  const there = outer.dom.querySelector<HTMLElement>(':scope > .cm-table-tips')
  if (there) return there
  const room = document.createElement('div')
  room.className = 'cm-table-tips'
  outer.dom.append(room)
  return room
}

export function cellEditor({ text, anchor, head, label, outer, keys, write, onMove, onFiles }: CellSetup): EditorView {
  return new EditorView({
    doc: text,
    selection: { anchor, head },
    extensions: [
      autocompletion({ override: [wikilinkCompletion()], icons: false, maxRenderedOptions: 20 }),
      Prec.high(keymap.of([...keys])),
      closeBrackets(),
      keymap.of([...closeBracketsKeymap, ...standardKeymap]),
      EditorView.lineWrapping,
      EditorView.perLineTextDirection.of(true),
      EditorView.contentAttributes.of({
        'aria-label': label,
        dir: 'auto',
        spellcheck: outer.contentDOM.getAttribute('spellcheck') ?? 'false',
        enterkeyhint: 'next',
      }),
      // What is copied from a sheet or a line of text ends with a line break that is no part of it.
      EditorView.clipboardInputFilter.of((pasted) => pasted.replace(/[\r\n]+$/, '')),
      EditorView.domEventHandlers({
        paste: (event) => {
          if (!event.clipboardData?.files.length) return false
          onFiles(event)
          return true
        },
      }),
      tooltips({ parent: roomForTips(outer) }),
      // The cell and not only the cursor: its style keeps it clear of the bar for fingers, which stays at the top.
      EditorView.scrollHandler.of((view) => {
        view.dom.closest('td, th')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
        return false
      }),
      editorTheme,
    ],
    dispatchTransactions(transactions, view) {
      if (transactions.some(({ docChanged }) => docChanged) && !write(transactions)) return
      view.update(transactions)
      if (transactions.some(({ docChanged, selection }) => selection && !docChanged)) onMove()
    },
  })
}
