/**
 * SpaceLink — a page, a mail or a document pasted as Markdown. Its words go in
 * as they always did, and become Markdown a moment later: one undo gives the
 * words back. Pictures stay links, and nothing is asked of any website.
 */
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { PluginValue, ViewUpdate } from '@codemirror/view'
import { EditorView, ViewPlugin } from '@codemirror/view'

/** Blocks in which Markdown is no Markdown. */
const LITERAL = /^(?:FencedCode|CodeBlock|Properties|HTMLBlock|CommentBlock)$/

/** The clipboard of an editor of code has HTML only for its colours. */
const isFromCodeEditor = (data: DataTransfer): boolean =>
  data.types.some((type) => /^vscode-|^application\/x-vnd\.code/.test(type)) ||
  /^(?:\s|<!--.*?-->|<\/?(?:html|head|body|meta)\b[^>]*>)*<(?:pre|div)\b[^>]*font-family:[^>]*mono/is.test(data.getData('text/html').slice(0, 5000))

function isLiteral({ state }: EditorView): boolean {
  const { from } = state.selection.main
  // To the left: a fence that nobody has closed yet ends where the cursor is.
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(from, -1); node; node = node.parent) {
    if (LITERAL.test(node.name) || (node.name === 'InlineCode' && from < node.to)) return true
  }
  return false
}

const withoutEscapes = (markdown: string): string => markdown.replace(/\\([!-/:-@[-`{-~])/g, '$1').trim()

/** What a list puts before its items: `a.`, `iv)`, a dot. Markdown has its own. */
const MARKERS = /^\s*(?:\(?[\p{L}\p{N}]{1,5}[.)]|[•◦▪·o§-])\s+/gmu

/** Whether each word that was pasted is in the Markdown made of it. A page can hold what is not known here, and nothing may be lost unseen. */
export function holdsWordsOf(plain: string, markdown: string): boolean {
  const lettersOf = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
  // An address may come in the middle of a word.
  const there = lettersOf(markdown.replace(/\]\([^()\s]*\)|&#96;/g, '')).replace(/ /g, '')
  return lettersOf(plain.replace(MARKERS, '')).split(' ').every((word) => there.includes(word))
}

class Paster implements PluginValue {
  /** Where the words stand that are being turned into Markdown. */
  private place: { from: number; to: number } | null = null
  /** The words that go in at this moment. */
  private coming: string | null = null
  /** Ctrl+Shift+V. Not every browser leaves the HTML out by itself. */
  private wantsPlain = false
  private pasted = 0

  constructor(
    private readonly view: EditorView,
    private readonly isWanted: () => boolean,
  ) {}

  update({ changes, docChanged }: ViewUpdate): void {
    if (!docChanged) return
    const { coming } = this
    if (coming !== null) {
      this.coming = null
      // Right below a table a blank line comes before them.
      changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
        const at = inserted.toString().indexOf(coming)
        if (at !== -1) this.place = { from: fromB + at, to: fromB + at + coming.length }
      })
      return
    }
    if (this.place) this.place = { from: changes.mapPos(this.place.from, 1), to: changes.mapPos(this.place.to, -1) }
  }

  key(event: KeyboardEvent): void {
    this.wantsPlain = event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v'
  }

  paste(event: ClipboardEvent): boolean {
    const data = event.clipboardData
    const isPlain = this.wantsPlain
    this.wantsPlain = false
    const { state } = this.view
    if (!data || isPlain || !this.isWanted() || data.files.length > 0 || state.readOnly || state.selection.ranges.length > 1) return false
    const html = data.getData('text/html')
    if (html === '' || isFromCodeEditor(data) || isLiteral(this.view)) return false

    event.preventDefault()
    const plain = data.getData('text/plain').replace(/\r\n?/g, '\n')
    const { from, to } = state.selection.main
    this.place = null
    this.coming = plain
    this.view.dispatch({
      changes: { from, to, insert: plain },
      selection: { anchor: from + plain.length },
      scrollIntoView: true,
      userEvent: 'input.paste',
    })
    this.coming = null
    void this.turn(html, plain, (this.pasted += 1))
    return true
  }

  private async turn(html: string, plain: string, paste: number): Promise<void> {
    // Without the connection the words are there all the same.
    const clip = await import('../../core/clip/htmlToMarkdown').then(
      // A title that no page has: with its own, its first heading would be left to the name of the note.
      ({ clipOf }) => clipOf(html, { title: 'Pasted', url: '', pictures: 'links', isPasted: true }),
      () => null,
    )
    const place = this.place
    if (!place || paste !== this.pasted) return
    this.place = null
    const markdown = clip?.markdown.trim() ?? ''
    // A piece of it would be less than the words that are there already.
    if (!clip || clip.cut || markdown === '' || this.view.state.sliceDoc(place.from, place.to) !== plain) return
    if (!holdsWordsOf(plain, `${markdown} ${clip.shown}`)) return
    // One line without anything but words is what it was.
    if (!plain.trim().includes('\n') && withoutEscapes(markdown) === plain.trim()) return
    const { head } = this.view.state.selection.main
    this.view.dispatch({
      changes: { ...place, insert: markdown },
      ...(head === place.to && { selection: { anchor: place.from + markdown.length } }),
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      userEvent: 'input.paste',
    })
  }

  destroy(): void {
    this.place = null
  }
}

/** `isWanted` is the setting `pasteAsMarkdown`. */
export function pasteHtml(isWanted: () => boolean): Extension {
  return ViewPlugin.define((view) => new Paster(view, isWanted), {
    eventHandlers: {
      paste(event) {
        return this.paste(event)
      },
    },
    eventObservers: {
      keydown(event) {
        this.key(event)
      },
    },
  })
}
