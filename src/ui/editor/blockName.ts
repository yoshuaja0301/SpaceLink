/**
 * SpaceLink — a name for the block at the cursor, for a link to lead to: ` ^id`
 * at the end of a paragraph or of the text of a list item, or `^id` on a line of
 * its own under a table, a quote or a fence.
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'

import { newBlockId } from '../../core/bookmarks'
import { blockElementId, splitBlockId } from '../../core/markdown/parse'
import { renderMarkdown } from '../../core/markdown/render'
import { frontmatterEnd } from './blockRange'

export interface NamedBlock {
  id: string
  /** What to put in for it; null when the block had the name already. */
  change: { from: number; insert: string } | null
  /** The first words of it. */
  words: string
}

const TEXT = /^(?:Paragraph|Task)$/
const ALONE = /^\s*\^([A-Za-z\d-]+)\s*$/
/** The second line of a table. */
const RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

/** The first words, as text. */
function wordsOf(text: string): string {
  const plain = text
    .replace(/^[ \t>]*(?:[-*+]|\d+[.)])?[ \t]*(?:\[.\][ \t])?/, '')
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~=|#^[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= 50) return plain
  const cut = plain.slice(0, 50)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 50)}\u2026`
}

/** Whether a link to `^id` in `text` finds something. */
const isFound = (text: string, id: string): boolean =>
  renderMarkdown(text, { currentPath: '', resolveLink: () => null, web: false }).includes(`id="${blockElementId(id)}"`)

/** `'heading'`: that is linked to by its text. null: there is nothing here a link could lead to. */
export function nameBlock(state: EditorState, pos: number): NamedBlock | 'heading' | null {
  const { doc } = state
  const line = doc.lineAt(pos)
  const fence = frontmatterEnd(state)
  if (line.text.trim() === '' || (fence > 0 && line.from <= fence)) return null

  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state)
  const first = line.from + (line.text.length - line.text.trimStart().length)
  const around: SyntaxNode[] = []
  for (let node: SyntaxNode | null = tree.resolveInner(first, 1); node; node = node.parent) around.push(node)
  if (around.some(({ name }) => /^(?:ATX|Setext)Heading/.test(name))) return 'heading'
  const top = around.at(-2)
  if (!top) return null

  // The innermost list item the line belongs to.
  const item = around.find(({ name }) => name === 'ListItem')
  let own: SyntaxNode | null = null
  if (item && !around.some(({ name }) => name === 'Blockquote' || name === 'FencedCode')) {
    for (let node = item.firstChild; node; node = node.nextSibling) {
      if (TEXT.test(node.name) && !own) own = node
    }
  } else if (top.name === 'Paragraph') own = top
  const from = own?.from ?? top.from
  const to = doc.lineAt((own ?? top).to).to
  const words = wordsOf(doc.lineAt(from).text)
  const text = doc.toString()

  const isTable = !item && own !== null && doc.lineAt(from).number < doc.lineAt(to).number && doc.lineAt(from).text.includes('|') && RULE.test(doc.line(doc.lineAt(from).number + 1).text)
  const lastLine = doc.lineAt(to)
  if (own && !isTable) {
    const { id } = splitBlockId(lastLine.text)
    if (id !== '' && isFound(text, id)) return { id, change: null, words }
    if (id === '') {
      const name = newBlockId(text)
      const change = { from: lastLine.from + lastLine.text.trimEnd().length, insert: ` ^${name}` }
      if (isFound(text.slice(0, change.from) + change.insert + text.slice(change.from), name)) return { id: name, change, words }
    }
  }

  // Named by a line of its own: the next one that is not empty, or the last of a table.
  for (let n = own && isTable ? doc.lineAt(from).number : lastLine.number + 1; n <= doc.lines; n += 1) {
    const { text: next } = doc.line(n)
    const id = ALONE.exec(next)?.[1]
    if (id !== undefined && isFound(text, id)) return { id, change: null, words }
    if (n > lastLine.number && next.trim() !== '') break
  }
  const name = newBlockId(text)
  const follows = lastLine.number < doc.lines && doc.line(lastLine.number + 1).text.trim() !== ''
  const change = { from: lastLine.to, insert: `\n\n^${name}${follows ? '\n' : ''}` }
  return isFound(text.slice(0, change.from) + change.insert + text.slice(change.from), name) ? { id: name, change, words } : null
}
