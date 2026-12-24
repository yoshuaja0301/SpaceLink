/**
 * SpaceLink — the links in the text of the editor, for the card of a link.
 *
 * Every link in view says what it leads to (`data-preview`), as a row of the
 * search does, and `HoverLinks` shows the card while Ctrl is held. The command
 * "Preview the link at the cursor" asks for the one the cursor is in.
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension } from '@codemirror/state'
import { RangeSetBuilder } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view'

import { extractMarkdownLinks, extractWikiLinks } from '../../core/markdown/parse'

export interface LinkRange {
  from: number
  to: number
  /** As a link is written: `Plan#Risks`, `Plan#^id`. */
  target: string
}

/** Code, a formula or a comment that began above what is in view. */
const NOT_A_LINK = /Code|Comment|HTML|Frontmatter/

/** An address has `%20` for a space; the name of a note has the space. */
function decoded(address: string): string {
  try {
    return decodeURIComponent(address)
  } catch {
    return address
  }
}

/** The links to notes in `from`..`to`, whole lines, in order. */
export function linksIn(state: EditorState, from: number, to: number): LinkRange[] {
  const text = state.sliceDoc(from, to)
  if (!text.includes('](') && !text.includes('[[')) return []
  const wiki = extractWikiLinks(text, from).map(({ target, heading, blockId, start, end }) => ({
    from: start,
    to: end,
    target: target + (blockId ? `#^${blockId}` : heading ? `#${heading}` : ''),
  }))
  const plain = extractMarkdownLinks(text, from)
    .filter(({ internal }) => internal)
    .map(({ url, start, end }) => ({ from: start, to: end, target: decoded(url) }))
  const tree = syntaxTree(state)
  return [...wiki, ...plain]
    .filter((link) => link.target !== '' && !NOT_A_LINK.test(tree.resolveInner(link.from, 1).name))
    .sort((a, b) => a.from - b.from)
}

export function linkAt(state: EditorState, at: number): LinkRange | null {
  const line = state.doc.lineAt(at)
  return linksIn(state, line.from, line.to).find(({ from, to }) => from <= at && at <= to) ?? null
}

function marks(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let last = -1
  for (const range of view.visibleRanges) {
    const from = view.state.doc.lineAt(range.from).from
    const to = view.state.doc.lineAt(range.to).to
    for (const link of linksIn(view.state, from, to)) {
      // Two ranges can be of one line, around something folded in it.
      if (link.from < last) continue
      last = link.to
      builder.add(link.from, link.to, Decoration.mark({ attributes: { 'data-preview': link.target } }))
    }
  }
  return builder.finish()
}

export function linkHover(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = marks(view)
      }
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.decorations = marks(update.view)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )
}

/** What the card for the link at the cursor goes beside, and what it leads to. Null when the cursor is in none. */
export function linkAtCursor(view: EditorView): { target: string; from: string; anchor: Element } | null {
  const link = linkAt(view.state, view.state.selection.main.head)
  if (!link) return null
  const { node } = view.domAtPos(Math.min(link.from + 1, link.to))
  const element = node instanceof Element ? node : node.parentElement
  return {
    target: link.target,
    from: view.dom.closest<HTMLElement>('.editor-host')?.dataset.path ?? '',
    anchor: element?.closest('[data-preview]') ?? element ?? view.dom,
  }
}
