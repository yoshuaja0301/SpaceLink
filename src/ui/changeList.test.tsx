/// <reference types="node" />
/** The line counts of a row, which are fetched a few at a time. */
import { renderHook, waitFor } from '@testing-library/react'
import { Blob as NodeBlob } from 'node:buffer'
import { describe, expect, it } from 'vitest'

import type { ChangeEntry, VaultHistory } from '../types'
import { useCounts } from './changeList'

const entry = (id: string): ChangeEntry => ({
  id,
  time: 1,
  actor: { kind: 'ai', id: 'claude-code', name: 'Claude Code' },
  action: 'edit',
  path: 'Plan.md',
  before: 'a',
  after: 'b',
  size: 9,
  undone: false,
  textKept: true,
})

describe('useCounts', () => {
  it('tells every row of a change, also one that asked while others were being fetched', async () => {
    const answers: (() => void)[] = []
    const history = {
      text: (_id: string, side: 'before' | 'after') =>
        new Promise((done) => answers.push(() => done(new NodeBlob([side === 'before' ? 'one\n' : 'one\ntwo\n'])))),
    } as unknown as VaultHistory
    const [first, second, third] = [entry('1'), entry('2'), entry('3')]
    // Three are fetched at a time, so the fourth row waits: it is of a change that is on its way.
    renderHook(() => useCounts(history, first, true))
    renderHook(() => useCounts(history, second, true))
    const row = renderHook(() => useCounts(history, third, true))
    const again = renderHook(() => useCounts(history, third, true))
    for (const answer of answers.splice(0)) answer()
    await waitFor(() => expect(row.result.current).toEqual({ added: 1, removed: 0 }))
    await waitFor(() => expect(again.result.current).toEqual({ added: 1, removed: 0 }))
  })
})
