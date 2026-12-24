import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { nameBlock } from './blockName'

/** The note after a name was given to the block at `|`, with `^X` for it. */
function named(text: string): string | null {
  const pos = text.indexOf('|here')
  const state = EditorState.create({ doc: text.replace('|here', ''), extensions: [markdown()] })
  const block = nameBlock(state, pos)
  if (block === null || block === 'heading') return block
  const { id, change } = block
  expect(id).toMatch(/^[A-Za-z\d-]+$/)
  const doc = state.doc.toString()
  return change ? (doc.slice(0, change.from) + change.insert + doc.slice(change.from)).replaceAll(id, 'X') : `had ${id}`
}

describe('a name for a block', () => {
  it('is put where a link finds it', () => {
    expect(named('One|here line.\nTwo.\n\nNext')).toBe('One line.\nTwo. ^X\n\nNext')
    expect(named('- a\n- b|here\n  - c\n- d')).toBe('- a\n- b ^X\n  - c\n- d')
    expect(named('- [ ] do|here it\n')).toBe('- [ ] do it ^X\n')
    expect(named('> quo|hereted\n\nNext')).toBe('> quoted\n\n^X\n\nNext')
    expect(named('```\nco|herede\n```\nNext')).toBe('```\ncode\n```\n\n^X\n\nNext')
    expect(named('| a | b |\n| - | - |\n| 1|here | 2 |')).toBe('| a | b |\n| - | - |\n| 1 | 2 |\n\n^X')
  })

  it('is the one that is there', () => {
    expect(named('Te|herext ^mine\n')).toBe('had mine')
    expect(named('> quo|hereted\n\n^q1\n')).toBe('had q1')
  })

  it('is not for headings, properties and empty lines', () => {
    expect(named('# He|heread\n')).toBe('heading')
    expect(named('---\na: |here1\n---\nText')).toBeNull()
    expect(named('a\n|here\nb')).toBeNull()
  })

  it('says the first words', () => {
    const state = EditorState.create({ doc: '- [x] See [[Plan|the plan]] and **more** of [this](x.md)', extensions: [markdown()] })
    expect(nameBlock(state, 8)).toMatchObject({ words: 'See the plan and more of this' })
  })
})
