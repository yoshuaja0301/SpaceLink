import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { noteLanguage } from './language'
import { holdsWordsOf, pasteHtml } from './pasteHtml'

beforeAll(() => {
  // jsdom lays nothing out, and the editor measures in the next frame.
  Range.prototype.getClientRects = (() => []) as unknown as typeof Range.prototype.getClientRects
})

let view: EditorView
afterEach(() => view.destroy())

function open(doc = '', isWanted = true): void {
  view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [history(), noteLanguage, pasteHtml(() => isWanted)] }),
    parent: document.body,
  })
}
const text = (): string => view.state.doc.toString()

/** True when the editor's own way of pasting is left out. */
function paste(html: string, plain: string, types: string[] = []): boolean {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const data = { types: ['text/plain', 'text/html', ...types], files: [], getData: (type: string) => (type === 'text/html' ? html : plain) }
  Object.defineProperty(event, 'clipboardData', { value: data })
  view.contentDOM.dispatchEvent(event)
  return event.defaultPrevented
}
/** Long enough for the part that is fetched. */
const later = (): Promise<void> => new Promise((done) => setTimeout(done, 60))

const HTML = '<p>Some <b>bold</b> words</p><ul><li>one</li></ul>'
const PLAIN = 'Some bold words\none'

const LONG = Array.from({ length: 40 }, (_, at) => `${'a'.repeat(1000)}${1000 + at}${'a'.repeat(1000)}`)

describe('a page that is pasted', () => {
  it('is there at once as words, then as Markdown, and one undo gives the words back', async () => {
    open('before ')
    paste(HTML, PLAIN)
    expect(text()).toBe(`before ${PLAIN}`)
    await vi.waitFor(() => expect(text()).toBe('before Some **bold** words\n\n- one'))
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
    undo(view)
    expect(text()).toBe(`before ${PLAIN}`)
    undo(view)
    expect(text()).toBe('before ')
  })

  it('knows a tag of the app from one of a website', async () => {
    const tag = (address: string): string => `<p>See <a class="tag" data-tag="garden" href="${address}#">#garden</a></p>`
    open()
    paste(tag('https://news.example/'), 'See #garden')
    await vi.waitFor(() => expect(text()).toBe('See [\\#garden](https://news.example/)'))
    view.destroy()
    open()
    paste(`${tag(`${location.origin}/`)}<p><b>b</b></p>`, 'See #garden\n\nb')
    await vi.waitFor(() => expect(text()).toBe('See #garden\n\n**b**'))
  })

  it('stays as words when somebody wrote in them meanwhile', async () => {
    open()
    paste(HTML, PLAIN)
    view.dispatch({ changes: { from: 4, insert: '!' } })
    await later()
    expect(text()).toBe('Some! bold words\none')
  })

  it('finds its place when something is written before it', async () => {
    open()
    paste(HTML, PLAIN)
    view.dispatch({ changes: { from: 0, insert: 'so: ' } })
    await vi.waitFor(() => expect(text()).toBe('so: Some **bold** words\n\n- one'))
  })

  it('finds its place when a blank line comes before the words, as below a table', async () => {
    const blankLine = EditorState.transactionFilter.of((tr) => (tr.isUserEvent('input.paste') && tr.newDoc.lines === 3 ? [tr, { changes: { from: 2, insert: '\n' }, sequential: true }] : tr))
    view = new EditorView({
      state: EditorState.create({ doc: '|\n', selection: { anchor: 2 }, extensions: [history(), noteLanguage, pasteHtml(() => true), blankLine] }),
      parent: document.body,
    })
    paste(HTML, PLAIN)
    expect(text()).toBe(`|\n\n${PLAIN}`)
    await vi.waitFor(() => expect(text()).toBe('|\n\nSome **bold** words\n\n- one'))
  })

  it('keeps a picture as a link', async () => {
    open()
    paste('<p>See <img src="https://example.org/p.png" alt="Pic"> there</p><p>x</p>', 'See there\nx')
    await vi.waitFor(() => expect(text()).toContain('https://example.org/p.png'))
    expect(text()).not.toContain('![')
  })

  it('changes nothing of one plain line', async () => {
    open()
    paste('<span>a_b * c</span>', 'a_b * c')
    await later()
    expect(text()).toBe('a_b * c')
  })

  it.each([
    ['the setting is off', () => open('', false), HTML, []],
    ['it comes from a code editor', () => open(), '<div style="font-family: Menlo, monospace">a</div>', []],
    ['it says it comes from one', () => open(), HTML, ['vscode-editor-data']],
    ['the cursor is in code', () => open('```\ncode'), HTML, []],
    ['the cursor is in code in a line', () => (open('a `b` c'), view.dispatch({ selection: { anchor: 4 } })), HTML, []],
    ['there is no HTML', () => open(), '', []],
  ])('is left to the editor when %s', (_when, start, html, types) => {
    start()
    paste(html, PLAIN, types)
    return later().then(() => expect(text()).not.toContain('**'))
  })

  it('becomes Markdown right behind code in a line', async () => {
    open('`b`')
    paste(HTML, PLAIN)
    await vi.waitFor(() => expect(text()).toContain('**bold**'))
  })

  it('is left to the editor with Ctrl+Shift+V', async () => {
    open()
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', ctrlKey: true, shiftKey: true, bubbles: true }))
    paste(HTML, PLAIN)
    await later()
    expect(text()).toBe(PLAIN)
  })

  it('stays as words when the Markdown would leave out some', async () => {
    open()
    paste('<p>Some <b>bold</b> <select><option>first</option></select></p><p>x</p>', 'Some bold first\n\nx')
    await later()
    expect(text()).toBe('Some bold first\n\nx')
  })

  it.each([
    ['a word in the middle of which a link begins', '看这里吧', '看[这里](https://a.org/b)吧', true],
    ['the markers of a list', ' iv. one\n•\ttwo', '1. one\n2. two', true],
    ['signs of Markdown', 'a_b*c `d`', 'a\\_b\\*c `d`', true],
    ['a footnote before a bracket', 'Words1(so)', 'Words\\[1\\](so)', true],
    ['a word that is missing', 'one two', 'one', false],
    ['words in another order', 'one two three', 'three one two', true],
    ['a word that begins as itself again', `xaab ${'aab'.repeat(30)}aaab`, `${'aab'.repeat(32)}aaab xaab`, true],
    ['a word that only nearly is there', `${'aab'.repeat(30)}aaab`, `${'aab'.repeat(40)} ${'aab'.repeat(30)}aaaa`, false],
    ['a long word that comes earlier', `one ${'ab'.repeat(40)}`, `${'ab'.repeat(40)} one`, true],
    ['nothing but signs', ' - ', '', true],
  ])('looks for each word: %s', (_what, plain, markdown, isThere) => {
    expect(holdsWordsOf(plain, markdown)).toBe(isThere)
  })

  it.each([
    ['blank lines', `one${'\n'.repeat(60_000)}x`, 'one x'],
    ['blank lines of another kind', `one${'\u2028'.repeat(60_000)}x`, 'one x'],
    ['signs over one letter', `a${'\u0301\u0316'.repeat(60_000)}`, 'a'],
    ['words that are far away', Array.from({ length: 60_000 }, (_, at) => `aab${at}`).join(' '), 'a'.repeat(100_000) + Array.from({ length: 60_000 }, (_, at) => `aab${59_999 - at}`).join(' ')],
    // One word is nearly found at each letter of the row before them.
    ['long words that are nearly alike', LONG.join(' '), `${'a'.repeat(1_000_000)} ${[...LONG].reverse().join(' ')}`],
  ])('is soon done with a hostile page: %s', (_what, plain, markdown) => {
    const start = performance.now()
    holdsWordsOf(plain, markdown)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('is soon done with a page of remarks', async () => {
    open()
    const start = performance.now()
    paste(`${'<!--a-->'.repeat(30)}${HTML}`, PLAIN)
    expect(performance.now() - start).toBeLessThan(1000)
    await vi.waitFor(() => expect(text()).toContain('**bold**'))
  })
})
