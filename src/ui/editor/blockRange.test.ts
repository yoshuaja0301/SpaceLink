/**
 * What a block is, and how one moves.
 *
 * Every case here is a document and a question about it. The answers are read
 * back as text rather than as offsets, because an offset that is off by one is
 * invisible in a failure message and a sliced string is not.
 */
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { parseFrontmatter } from '../../core/markdown/parse'
import {
  blockAfter,
  blockAt,
  blockBefore,
  frontmatterEnd,
  reorderSiblings,
  siblingsOf,
  type BlockRange,
} from './blockRange'

function stateFor(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [markdown()] })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}

const text = (state: EditorState, block: BlockRange | null): string | null =>
  block ? state.doc.sliceString(block.from, block.to) : null

/** The block on the given 1-based line, as text. */
function blockOn(doc: string, line: number): string | null {
  const state = stateFor(doc)
  return text(state, blockAt(state, state.doc.line(line).from))
}

/** The siblings of the block on the given line, as text. */
function siblingsOn(doc: string, line: number): string[] {
  const state = stateFor(doc)
  const block = blockAt(state, state.doc.line(line).from)!
  return siblingsOf(state, block).map((one) => text(state, one)!)
}

/** Move the block on `line` from sibling index `from` to `to`, and return the note. */
function reorder(doc: string, line: number, from: number, to: number): string | null {
  const state = stateFor(doc)
  const block = blockAt(state, state.doc.line(line).from)!
  const edit = reorderSiblings(state, siblingsOf(state, block), from, to)
  if (!edit) return null
  return state.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert } }).state.doc.toString()
}

describe('what a block is', () => {
  it('is a whole paragraph, every line of it', () => {
    const doc = 'one\nstill one\nand still\n\ntwo\n'
    expect(blockOn(doc, 1)).toBe('one\nstill one\nand still')
    expect(blockOn(doc, 3)).toBe('one\nstill one\nand still')
    expect(blockOn(doc, 5)).toBe('two')
  })

  it('is nothing on a blank line between blocks', () => {
    // A gap belongs to neither neighbour; picking one up would drag a gap.
    expect(blockOn('one\n\ntwo\n', 2)).toBeNull()
  })

  it('finds the first block of a note that has no frontmatter', () => {
    // With no frontmatter the fence ends at 0 — and so does the first line of
    // every note. An unguarded "inside the frontmatter" test swallowed it.
    expect(blockOn('first\n\nsecond\n', 1)).toBe('first')
    expect(blockOn('# Title\n\nbody\n', 1)).toBe('# Title\n\nbody')
  })

  it('is a whole list, not one item of it', () => {
    expect(blockOn('- a\n- b\n- c\n\nafter\n', 2)).toBe('- a\n- b\n- c')
  })

  it('is a whole quote', () => {
    expect(blockOn('> one\n> two\n\nafter\n', 2)).toBe('> one\n> two')
  })

  it('is a whole fence, and a hash inside one is not a heading', () => {
    const doc = '```\n# not a heading\n```\n\nafter\n'
    expect(blockOn(doc, 2)).toBe('```\n# not a heading\n```')
    expect(blockOn(doc, 5)).toBe('after')
  })
})

describe('a heading carries its section', () => {
  it('takes everything up to the next heading of its rank', () => {
    const doc = '# A\none\n\ntwo\n\n# B\nthree\n'
    expect(blockOn(doc, 1)).toBe('# A\none\n\ntwo')
    expect(blockOn(doc, 6)).toBe('# B\nthree')
  })

  it('takes its sub-sections with it, and stops at a heading of higher rank', () => {
    const doc = '## A\none\n### A.1\ntwo\n# Top\nthree\n'
    expect(blockOn(doc, 1)).toBe('## A\none\n### A.1\ntwo')
  })

  it('is just its own line when nothing is under it', () => {
    expect(blockOn('# Alone\n# Next\nbody\n', 1)).toBe('# Alone')
  })

  it('works for an underlined heading the same as for a hashed one', () => {
    // `foldable` folds setext headings exactly as ATX ones. Leaving them out
    // made `Title` / `=====` drag as two lines while `# Title` took its section.
    const doc = 'Title\n=====\nunder\n\nmore\n\nOther\n=====\nx\n'
    expect(blockOn(doc, 1)).toBe('Title\n=====\nunder\n\nmore')
    expect(blockOn(doc, 2)).toBe('Title\n=====\nunder\n\nmore')
  })

  it('agrees with an underlined heading that has nothing under it', () => {
    expect(blockOn('Title\n=====\n', 1)).toBe('Title\n=====')
  })
})

describe('the frontmatter is not a block', () => {
  const NOTE = '---\ntitle: Hi\ntags: [a]\n---\n\n# Heading\n\nbody\n'

  it('has no block anywhere inside it', () => {
    // The parser reads `---\ntitle: Hi\n---` as a rule and a setext heading —
    // two blocks a grip would let somebody tear the note's properties apart by.
    for (const line of [1, 2, 3, 4]) expect(blockOn(NOTE, line)).toBeNull()
  })

  it('leaves the blocks after it alone', () => {
    expect(blockOn(NOTE, 6)).toBe('# Heading\n\nbody')
    expect(blockOn(NOTE, 8)).toBe('body')
  })

  it('ends where the note parser says it ends', () => {
    // The line scan here and `parseFrontmatter` must agree, or a grip appears on
    // a line the properties panel thinks it owns. CRLF is not a case: the editor
    // normalises line endings and a note's content is always LF.
    const cases = [
      NOTE,
      '---\na: 1\n...\nbody\n',
      '---\n---\nbody\n',
      '---   \na: 1\n---  \n\nbody\n',
      'no frontmatter\n---\nstill none\n---\n',
      '---\nnever closed\n\nbody\n',
      '\n---\na: 1\n---\n',
    ]
    for (const doc of cases) {
      const state = stateFor(doc)
      const end = frontmatterEnd(state)
      const { bodyOffset } = parseFrontmatter(doc)
      // The parser's offset is past the closing line's newline; ours is its end.
      expect(end === 0 ? 0 : end + 1, JSON.stringify(doc)).toBe(Math.min(bodyOffset, doc.length))
    }
  })
})

describe('who the siblings of a block are', () => {
  it('are every top-level block in a note without headings', () => {
    expect(siblingsOn('a\n\nb\n\nc\n', 3)).toEqual(['a', 'b', 'c'])
  })

  it('are the other blocks of the same section, for a paragraph inside one', () => {
    const doc = '# A\none\n\ntwo\n\n# B\nthree\n'
    expect(siblingsOn(doc, 2)).toEqual(['one', 'two'])
  })

  it('are the sections beside it, for a heading', () => {
    const doc = '# A\none\n\n# B\ntwo\n\n# C\nthree\n'
    expect(siblingsOn(doc, 4)).toEqual(['# A\none', '# B\ntwo', '# C\nthree'])
  })

  it('include a sub-section, as one block, among the paragraphs of its parent', () => {
    const doc = '# A\nintro\n\n## A.1\ndeep\n\n## A.2\ndeeper\n'
    expect(siblingsOn(doc, 2)).toEqual(['intro', '## A.1\ndeep', '## A.2\ndeeper'])
  })

  it('are found in the innermost section, not the outermost', () => {
    const doc = '# A\n## A.1\none\n\ntwo\n## A.2\nthree\n'
    expect(siblingsOn(doc, 3)).toEqual(['one', 'two'])
  })
})

describe('the neighbour before and after', () => {
  const doc = '# A\none\n\ntwo\n\n# B\nthree\n'

  it('stops at the top of a section rather than leaving it', () => {
    const state = stateFor(doc)
    const one = blockAt(state, state.doc.line(2).from)!
    expect(blockBefore(state, one)).toBeNull()
    expect(text(state, blockAfter(state, one))).toBe('two')
  })

  it('stops at the bottom of a section rather than leaving it', () => {
    const state = stateFor(doc)
    const two = blockAt(state, state.doc.line(4).from)!
    expect(blockAfter(state, two)).toBeNull()
    expect(text(state, blockBefore(state, two))).toBe('one')
  })

  it('is the next whole section, for a heading', () => {
    // The bug this replaced: the block before `# B` was the paragraph `two`,
    // so moving `# B` up put it *inside* section A.
    const state = stateFor(doc)
    const b = blockAt(state, state.doc.line(6).from)!
    expect(text(state, blockBefore(state, b))).toBe('# A\none\n\ntwo')
  })
})

describe('reordering', () => {
  it('moves a block, and leaves the gaps where they were', () => {
    // Two blank lines then one: the spacing is the note's, not the block's.
    expect(reorder('a\n\n\nb\n\nc\n', 1, 2, 0)).toBe('c\n\n\na\n\nb\n')
  })

  it('moves a whole section, heading and all', () => {
    const doc = '# A\none\n\n# B\ntwo\n'
    expect(reorder(doc, 4, 1, 0)).toBe('# B\ntwo\n\n# A\none\n')
  })

  it('keeps every character, only in a different order', () => {
    const doc = '# A\none\n\n# B\ntwo\n\n# C\nthree\n'
    const out = reorder(doc, 1, 0, 2)!
    expect([...out].sort().join('')).toBe([...doc].sort().join(''))
    expect(out).toBe('# B\ntwo\n\n# C\nthree\n\n# A\none\n')
  })

  it('refuses a move that would change nothing', () => {
    expect(reorder('a\n\nb\n', 1, 0, 0)).toBeNull()
  })

  it('refuses to move a block that is not among the siblings', () => {
    const state = stateFor('a\n\nb\n')
    const siblings = siblingsOf(state, blockAt(state, 0)!)
    expect(reorderSiblings(state, siblings, -1, 0)).toBeNull()
    expect(reorderSiblings(state, siblings, 2, 0)).toBeNull()
    expect(reorderSiblings(state, [], 0, 0)).toBeNull()
  })

  it('treats a target past the end as the end', () => {
    expect(reorder('a\n\nb\n\nc\n', 1, 0, 99)).toBe('b\n\nc\n\na\n')
  })

  it('reports where the moved block landed', () => {
    const state = stateFor('a\n\nb\n\nc\n')
    const siblings = siblingsOf(state, blockAt(state, 0)!)
    const edit = reorderSiblings(state, siblings, 0, 2)!
    const after = state.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert } }).state
    // The caret goes on the block that moved, not on whatever took its place.
    expect(after.doc.sliceString(edit.landsAt, edit.landsAt + 1)).toBe('a')
  })

  it('reports where it landed when the target is past the end too', () => {
    // Without the clamp the landing index is never matched and the caret is
    // left at the top of the span, on a block that did not move.
    const state = stateFor('a\n\nb\n\nc\n')
    const siblings = siblingsOf(state, blockAt(state, 0)!)
    const edit = reorderSiblings(state, siblings, 0, 99)!
    const after = state.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert } }).state
    expect(after.doc.sliceString(edit.landsAt, edit.landsAt + 1)).toBe('a')
  })
})
