import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { parseNote } from '../../core/markdown/parse'
import { setSelected, useSelected } from './selected'

afterEach(() => act(() => ['one', 'two'].forEach((pane) => setSelected(pane, []))))

describe('what is selected', () => {
  it('is nothing until an editor says so, and nothing again when it is over', () => {
    const { result } = renderHook(() => useSelected('one'))
    expect(result.current).toBeNull()
    act(() => setSelected('one', ['three words here']))
    expect(result.current).toEqual({ words: 3, pieces: 1 })
    act(() => setSelected('one', ['']))
    expect(result.current).toBeNull()
  })

  it('adds up several pieces, and leaves bare cursors out', () => {
    const { result } = renderHook(() => useSelected('one'))
    act(() => setSelected('one', ['one two', '', 'three']))
    expect(result.current).toEqual({ words: 3, pieces: 2 })
  })

  it('is of one pane, and tells only what is new', () => {
    let drawn = 0
    const { result } = renderHook(() => {
      drawn += 1
      return useSelected('one')
    })
    act(() => setSelected('two', ['a']))
    expect(result.current).toBeNull()
    act(() => setSelected('one', ['a']))
    const before = drawn
    act(() => setSelected('one', ['b']))
    expect(drawn).toBe(before)
  })

  it('counts a whole note as the note counts itself', () => {
    const note = "# Plan\n\nIt's **bold** and [[Notes/Other|another]] `code`.\n\n- [ ] a task #tag\n"
    const { result } = renderHook(() => useSelected('one'))
    act(() => setSelected('one', [note]))
    expect(result.current?.words).toBe(parseNote(note, 'Plan.md').wordCount)
  })
})
