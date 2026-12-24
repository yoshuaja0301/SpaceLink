import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import { useAppStore } from '../../state/store'
import { insertFootnote } from './footnoteCommand'
import { linkAt, linkAtCursor, linkHover } from './linkHover'

function viewOf(doc: string, anchor = 0, extensions: Parameters<typeof EditorState.create>[0] = {}): EditorView {
  const state = EditorState.create({ doc, selection: { anchor }, extensions: [markdown(), linkHover(), extensions.extensions ?? []] })
  ensureSyntaxTree(state, doc.length, 5000)
  return new EditorView({ state, parent: document.body })
}

describe('the links in the editor', () => {
  it('say what they lead to', () => {
    const view = viewOf('[[Plan#Risks|the risks]], [a](My%20note.md#Part) and [web](https://example.org) ![[Plan#^id]]\n\n`[[Code]]`\n\n```\n[[Code]]\n```\n')
    const links = [...view.dom.querySelectorAll<HTMLElement>('[data-preview]')]
    expect(links.map((link) => link.dataset.preview)).toEqual(['Plan#Risks', 'My note.md#Part', 'Plan#^id'])
    view.destroy()
  })

  it('are found at the cursor, their ends included', () => {
    const doc = 'See [[Plan]] now'
    const view = viewOf(doc, doc.indexOf('Plan'))
    expect(linkAtCursor(view)?.target).toBe('Plan')
    expect([3, 4, 12, 13].map((at) => linkAt(view.state, at)?.target ?? null)).toEqual([null, 'Plan', 'Plan', null])
    view.destroy()
  })
})

describe('Insert a footnote', () => {
  it('goes to its text, and back to its mark', () => {
    const view = viewOf('A claim. More.', 8)
    insertFootnote(view)
    expect(view.state.doc.toString()).toBe('A claim.[^1] More.\n\n[^1]: ')
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
    insertFootnote(view)
    expect(view.state.selection.main.head).toBe('A claim.[^1]'.length)
    expect(view.state.doc.toString()).toBe('A claim.[^1] More.\n\n[^1]: ')
    view.destroy()
  })

  it('changes nothing where it cannot be, and says so', () => {
    const doc = '```\ncode\n```\n'
    const view = viewOf(doc, 6)
    insertFootnote(view)
    expect(view.state.doc.toString()).toBe(doc)
    expect(useAppStore.getState().toasts.at(-1)?.message).toBe('A footnote cannot be put in properties, code or a formula.')
    view.destroy()
    const still = viewOf('Words.', 5, { extensions: EditorState.readOnly.of(true) })
    insertFootnote(still)
    expect(still.state.doc.toString()).toBe('Words.')
    still.destroy()
  })
})
