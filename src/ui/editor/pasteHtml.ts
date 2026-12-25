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
  /^(?:\s|<!--(?:(?!-->).)*-->|<\/?(?:html|head|body|meta)\b[^>]*>)*<(?:pre|div)\b[^>]*font-family:[^>]*mono/is.test(data.getData('text/html').slice(0, 5000))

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
const MARKERS = /^[^\S\n\r\u2028\u2029]*(?:\(?[\p{L}\p{N}]{1,5}[.)]|[•◦▪·o§-])\s+/gmu

/** A letter with more signs over it than any has. Putting them in order takes longer than anybody waits. */
const PILE = /\p{M}{50}/u
/** How many letters are gone through to find the words. */
const MAX_LOOKED_AT = 200_000_000
/** `indexOf` may compare all of a word anew at each letter, which for a longer one takes seconds. */
const LONG_WORD = 64
/** How many letters `placeOf` counts for, which is slower but as slow for any word. */
const COST_OF_LONG = 4

/**
 * Where the long `word` begins in `text`, not before `from`, or -1. Every letter
 * is passed once (Knuth, Morris and Pratt). `starts` is room for as many numbers
 * as the word has letters.
 */
function placeOf(word: string, text: string, from: number, starts: Int32Array): number {
  // For each letter, how much of the beginning of the word ends there once more.
  let held = 0
  for (let at = 1; at < word.length; at += 1) {
    while (held > 0 && word.charCodeAt(at) !== word.charCodeAt(held)) held = starts[held - 1]!
    if (word.charCodeAt(at) === word.charCodeAt(held)) held += 1
    starts[at] = held
  }
  held = 0
  for (let at = from; at < text.length; at += 1) {
    while (held > 0 && text.charCodeAt(at) !== word.charCodeAt(held)) held = starts[held - 1]!
    if (text.charCodeAt(at) === word.charCodeAt(held)) held += 1
    if (held === word.length) return at - held + 1
  }
  return -1
}

/** Whether each word that was pasted is in the Markdown made of it. A page can hold what is not known here, and nothing may be lost unseen. */
export function holdsWordsOf(plain: string, markdown: string): boolean {
  if (PILE.test(plain) || PILE.test(markdown)) return false
  const lettersOf = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
  // An address may come in the middle of a word.
  const there = lettersOf(markdown.replace(/(?<!\\)\]\([^()\s]*\)|&#96;/g, '')).replace(/ /g, '')
  // Each is looked for behind the one before it, where it nearly always is.
  let at = 0
  let lookedAt = 0
  const words = new Set(lettersOf(plain.replace(MARKERS, '')).split(' '))
  let longest = 0
  for (const { length } of words) longest = Math.max(longest, length)
  const starts = new Int32Array(longest)
  for (const word of words) {
    const isLong = word.length > LONG_WORD
    const cost = isLong ? COST_OF_LONG : 1
    const search = (from: number): number => (isLong ? placeOf(word, there, from, starts) : there.indexOf(word, from))
    let found = search(at)
    lookedAt += ((found === -1 ? there.length : found) - at) * cost
    if (found === -1) {
      found = search(0)
      lookedAt += found * cost
    }
    if (found === -1 || lookedAt > MAX_LOOKED_AT) return false
    at = found
  }
  return true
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
      ({ clipOf }) => clipOf(html, { title: 'Pasted', url: '', pictures: 'links', isPasted: true, app: `${location.origin}/` }),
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
