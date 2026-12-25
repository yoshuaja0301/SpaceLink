/**
 * SpaceLink — what a "block" is, and how to move one.
 *
 * Reordering a note by dragging is a *text move*: the file stays plain Markdown
 * and a block that moves is lines cut from one place and pasted into another.
 * Everything hard about that is deciding where a block starts and stops, which
 * is what this file is for. Nothing here touches the DOM, so the rules can be
 * argued with in tests rather than through a browser.
 *
 * ## Where the boundaries come from
 *
 * CodeMirror already parses the note, and its syntax tree already knows: the
 * top-level children of the document are exactly the blocks. Measured on a note
 * holding one of each:
 *
 *   ATXHeading1    lines 1-1     Paragraph    lines 3-4
 *   BulletList     lines 8-10    FencedCode   lines 12-14
 *   Blockquote     lines 16-17   Paragraph    lines 19-21  (a table)
 *
 * A `#` line inside a fence is inside `FencedCode`, not a heading — which is
 * the whole reason to read the tree instead of scanning for `#`.
 *
 * ## A heading carries its section
 *
 * The one place the tree is not enough. `## Section` is a one-line node, but
 * dragging it plainly means "move this section" — nobody drags a heading and
 * expects to leave its paragraphs behind. The extent of a section is exactly
 * what the fold arrow already collapses, so it is read from `foldable` rather
 * than worked out a second time: fold and drag then agree by construction, and
 * a folded heading dragged while folded moves precisely what it was hiding.
 */
import { foldable, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'

import { blocks } from './blocks/drawnBlocks'

/** A whole number of lines. `from` is a line start, `to` a line end. */
export interface BlockRange {
  from: number
  to: number
}

/** `ATXHeading1` … `ATXHeading6`, and the underlined `Title` / `=====` form. */
const HEADING = /^(?:ATXHeading[1-6]|SetextHeading[12])$/

/**
 * Whether `node` is a heading, and so carries a section with it.
 *
 * Setext headings are included because `foldable` folds them exactly as it does
 * ATX ones — measured — and leaving them out would make `Title` / `=====` drag
 * as two lines while `# Title` took its whole section. One of those is a bug
 * whichever way round you write the note.
 */
function isHeading(node: SyntaxNode): boolean {
  return HEADING.test(node.name)
}

/**
 * The end of the note's frontmatter block, or 0 when it has none.
 *
 * Frontmatter is not a block and must never be draggable: it holds the note's
 * title, tags, icon and cover, and means nothing anywhere but at the top.
 * `language.ts` asks here too, before it gives a note the parser that knows it.
 *
 * The rule is the one in `core/markdown/parse.ts`: a `---` on the very first
 * line, closed by `---` or `...`. Read here as a line scan rather than by
 * calling that parser, because this runs while the gutter renders and turning
 * the whole document into a string on every keystroke is the shape of bug this
 * project has already paid for once. A test pins the two against each other.
 */
export function frontmatterEnd(state: EditorState): number {
  if (state.doc.lines === 0) return 0
  const first = state.doc.line(1)
  if (!/^---[ \t]*\r?$/.test(first.text)) return 0
  for (let n = 2; n <= state.doc.lines; n += 1) {
    const line = state.doc.line(n)
    if (/^(?:-{3}|\.{3})[ \t]*\r?$/.test(line.text)) return line.to
  }
  return 0
}

/**
 * The document-level node covering `pos`, or null.
 *
 * Only the document's own children count. A paragraph inside a blockquote is
 * part of that blockquote, and dragging it out from under its `>` markers would
 * produce text that means something else.
 */
function topBlockAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (pos < node.from) return null
    if (pos <= node.to) return node
  }
  return null
}

/**
 * The block the line at `pos` belongs to, or null.
 *
 * Null for a blank line between blocks: it belongs to neither, and treating it
 * as part of one would let a drag pick up a gap.
 */
export function blockAt(state: EditorState, pos: number): BlockRange | null {
  const line = state.doc.lineAt(pos)
  // Inside the frontmatter there is no block at all. Guarded on there *being*
  // frontmatter: with none the end is 0, and the first line of every note
  // starts at 0 too — without the guard every note's first block vanished.
  const fence = frontmatterEnd(state)
  if (fence > 0 && line.from <= fence) return null

  const node = topBlockAt(state, line.from) ?? topBlockAt(state, line.to)
  if (!node) return null

  let from = state.doc.lineAt(node.from).from
  let own = state.doc.lineAt(node.to).to
  if (!isHeading(node)) {
    // A formula with an empty line in it is one block, though CodeMirror sees two paragraphs.
    for (const one of state.field(blocks, false)?.drawn ?? []) {
      if (one.from > own || one.to < from) continue
      from = Math.min(from, one.from)
      own = Math.max(own, one.to)
    }
    return { from, to: own }
  }

  // A heading takes its section. `foldable` reports what the fold arrow would
  // collapse — everything up to the next heading of the same rank or higher —
  // and returns nothing for a heading with nothing under it, which still has
  // its own lines. `own` rather than the heading's first line: a setext
  // heading is two lines, and today those coincide only because `foldable`
  // never returns null for one.
  const headLine = state.doc.lineAt(node.from)
  const section = foldable(state, headLine.from, headLine.to)
  return { from, to: section ? state.doc.lineAt(section.to).to : own }
}

/**
 * The innermost heading section that strictly contains `block`, or null.
 *
 * "Strictly": a heading's own section does not contain the heading — it *is*
 * it. This answers "what is this block inside", which is what decides who its
 * neighbours are.
 */
function parentSection(state: EditorState, block: BlockRange): BlockRange | null {
  let best: BlockRange | null = null
  const tree = syntaxTree(state)
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.from >= block.from) break
    if (!isHeading(node)) continue
    const section = blockAt(state, node.from)
    // Strictly containing, and the innermost such — a `###` beats the `#` it
    // is under, because that is the list the block is actually a member of.
    if (section && section.from < block.from && section.to >= block.to) best = section
  }
  return best
}

/**
 * The blocks alongside `block` — those at the same level, inside the same
 * enclosing section.
 *
 * This is what makes reordering behave: a paragraph moves among the paragraphs
 * of its own section, and a heading moves among the sections beside it. A
 * paragraph whose "next block" was the whole section below it would leap over a
 * heading and land inside somebody else's section, which is a move nobody asked
 * for.
 *
 * Walks the enclosing section line by line, so it is O(that section) — paid on
 * a keypress or a drop, never per keystroke.
 */
export function siblingsOf(state: EditorState, block: BlockRange): BlockRange[] {
  const parent = parentSection(state, block)
  // Inside a section, the members start after the heading line itself.
  const start = parent ? state.doc.lineAt(parent.from).to + 1 : 0
  const end = parent ? parent.to : state.doc.length

  const out: BlockRange[] = []
  for (let pos = start; pos <= end; ) {
    const line = state.doc.lineAt(pos)
    if (line.text.trim() !== '') {
      const found = blockAt(state, line.from)
      if (found && (out.length === 0 || found.from > out[out.length - 1]!.from)) out.push(found)
      if (found && found.to > line.to) {
        pos = found.to + 1
        continue
      }
    }
    if (line.to >= end) break
    pos = line.to + 1
  }
  return out
}

/** Where `block` sits among its siblings, or -1. */
function indexOf(siblings: readonly BlockRange[], block: BlockRange): number {
  return siblings.findIndex((one) => one.from === block.from && one.to === block.to)
}

/**
 * The sibling immediately before `block`, or null.
 *
 * Null at the top of a section: a move never carries a block out of the section
 * it belongs to. Dragging can cross one, because the drop point is chosen on
 * purpose; a keystroke that quietly re-homed a paragraph would not be.
 */
export function blockBefore(state: EditorState, block: BlockRange): BlockRange | null {
  const siblings = siblingsOf(state, block)
  const at = indexOf(siblings, block)
  return at > 0 ? siblings[at - 1]! : null
}

/** The sibling immediately after `block`, or null. */
export function blockAfter(state: EditorState, block: BlockRange): BlockRange | null {
  const siblings = siblingsOf(state, block)
  const at = indexOf(siblings, block)
  return at !== -1 && at < siblings.length - 1 ? siblings[at + 1]! : null
}

/**
 * The text of `block`'s siblings, reordered so that the one at `from` sits at
 * `to`, with the whitespace between them left in its slots.
 *
 * The separators do not travel with the blocks: `A ⏎⏎ B ⏎ C` reordered to put C
 * first is `C ⏎⏎ A ⏎ B`, not `C ⏎ A ⏎⏎ B`. A note whose sections are spaced one
 * way keeps that spacing — an edit about order must not quietly retype the gaps.
 *
 * Returns null when there is nothing to do, so a caller can refuse rather than
 * dispatch an edit that changes nothing.
 */
export function reorderSiblings(
  state: EditorState,
  siblings: readonly BlockRange[],
  from: number,
  to: number,
): { from: number; to: number; insert: string; landsAt: number } | null {
  // No guard on `siblings.length` of its own: an empty list fails the next
  // line, and a list of one asks to move its only block onto itself, which the
  // line after that refuses.
  if (from < 0 || from >= siblings.length) return null
  // Clamped, and not only so `splice` behaves — it already clamps. The landing
  // point below is found by matching this index while rebuilding, and a target
  // past the end would never match, leaving the caret at the top of the span
  // instead of on the block that moved.
  const target = Math.max(0, Math.min(to, siblings.length - 1))
  if (target === from) return null

  const texts = siblings.map((one) => state.doc.sliceString(one.from, one.to))
  const gaps = siblings.slice(0, -1).map((one, i) => state.doc.sliceString(one.to, siblings[i + 1]!.from))

  const moved = texts.splice(from, 1)[0]!
  texts.splice(target, 0, moved)

  let insert = ''
  let landsAt = siblings[0]!.from
  for (let i = 0; i < texts.length; i += 1) {
    if (i === target) landsAt = siblings[0]!.from + insert.length
    insert += texts[i]!
    if (i < gaps.length) insert += gaps[i]!
  }
  return { from: siblings[0]!.from, to: siblings[siblings.length - 1]!.to, insert, landsAt }
}
