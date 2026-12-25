import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { allFollowed, followInRounds, sayFolderMoved } from './afterMoves'

describe('the rounds of what follows a move', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('are not over while one that was asked for during another has not begun', async () => {
    const done: string[] = []
    const stop = followInRounds(
      () => true,
      async () => async (_moves, folders) => {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        done.push(...folders.map(({ to }) => to))
      },
      'Sorry',
    )
    sayFolderMoved('a', 'b')
    let seen: string[] | null = null
    void allFollowed().then(() => (seen = [...done]))
    await vi.advanceTimersByTimeAsync(400)
    sayFolderMoved('b', 'c')
    await vi.advanceTimersByTimeAsync(950)
    expect(done).toEqual(['b'])
    expect(seen).toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    expect(seen).toEqual(['b', 'c'])
    stop()
  })
})
