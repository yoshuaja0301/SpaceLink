/** When the notes are looked at, for how long at a time, and what counts as new. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as guardian from '../core/guardian'
import { FIRST, SECOND, THIRD } from '../core/guardian/testing/notes'
import { loadVaultList } from '../core/vaultLists'
import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { useReview } from './reviewState'
import { lookAgain, useGuardian } from './useGuardian'

vi.mock('../core/guardian', { spy: true })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const review = () => useReview.getState()
const texts = (): string[] => review().report?.findings.map(({ text }) => text) ?? []
const looks = (): number => vi.mocked(guardian.inspect).mock.calls.length
const open = (files: Record<string, string>): Promise<unknown> => store().openVault(createMemoryVault(files))

function Watch({ isShown = false }: { isShown?: boolean }): null {
  useGuardian(isShown)
  return null
}
/** Lets so much time pass, with all that is done in it. */
const pass = (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

const LOST = 'See [[Home#Prizes]].\n'
const FILES = { 'Home.md': '# Home\n## Prices\n', 'A.md': LOST }

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  useAppStore.setState(PRISTINE, true)
  vi.useFakeTimers({ now: new Date('2026-12-23T10:00:00').getTime() })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('when the notes are looked at', () => {
  it('is soon after the vault is open, and then once nothing has changed for half a minute', async () => {
    await open(FILES)
    render(<Watch />)
    expect(looks()).toBe(0)
    await pass(100)
    expect(texts()).toEqual(['"Home" has no heading "Prizes".'])
    expect(review().report?.checked).toBe(2)

    for (let nth = 0; nth < 5; nth += 1) {
      store().setNoteContent('A.md', `${LOST}${nth}`)
      await pass(20_000)
    }
    expect(looks()).toBe(1)
    store().setNoteContent('A.md', 'Nothing.')
    await pass(29_000)
    expect(looks()).toBe(1)
    await pass(1_500)
    expect(looks()).toBe(2)
    expect(texts()).toEqual([])
    await pass(600_000)
    expect(looks()).toBe(2)
  })

  it('does not wait longer than five minutes for somebody who goes on typing', async () => {
    await open(FILES)
    render(<Watch />)
    await pass(100)
    for (let nth = 0; nth < 31; nth += 1) {
      store().setNoteContent('A.md', `${LOST}${nth}`)
      await pass(10_000)
    }
    expect(looks()).toBe(2)
  })

  it('is after a second while the review is on the screen, and at once when that is asked', async () => {
    await open(FILES)
    render(<Watch isShown />)
    await pass(100)
    store().setNoteContent('A.md', 'Nothing.')
    await pass(1_200)
    expect(texts()).toEqual([])
    store().setNoteContent('A.md', LOST)
    let isDone = false
    void lookAgain().then(() => (isDone = true))
    // Typed right after: what was asked for does not wait for it.
    store().setNoteContent('Home.md', '# Home\n## Prices\nx')
    await pass(100)
    expect(isDone).toBe(true)
    expect(texts()).toHaveLength(1)
  })

  it('is again on another day', async () => {
    await open({ 'A.md': '- [ ] Pay (due 2026-12-24)\n' })
    render(<Watch />)
    await pass(100)
    expect(texts()).toEqual([])
    await pass(40 * 3_600_000)
    expect(texts()).toHaveLength(1)
    expect(looks()).toBeLessThan(4)
  })

  it('goes on with another vault, and says nothing of the one before', async () => {
    await open(FILES)
    render(<Watch />)
    await pass(100)
    await open({ 'B.md': 'Nothing.' })
    expect(review().report).toBeNull()
    await pass(100)
    expect(review().report?.checked).toBe(1)
    expect(texts()).toEqual([])
  })

  it('forgets what it found when the rights change, or a note goes', async () => {
    await open(FILES)
    render(<Watch />)
    await pass(100)
    expect(texts()).toHaveLength(1)
    useAppStore.setState((state) => ({ accessEpoch: state.accessEpoch + 1 }))
    expect(review().report).toBeNull()
    await pass(100)
    expect(texts()).toHaveLength(1)
    await store().applyVaultChange({ type: 'remove', path: 'A.md' })
    await pass(1_200)
    expect(texts()).toEqual([])
  })

  it('does not end with a look that fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(guardian.inspect).mockImplementationOnce(() => {
      throw new Error('Out of order.')
    })
    await open(FILES)
    render(<Watch />)
    await pass(100)
    expect(review()).toMatchObject({ report: null, failed: 'Out of order.' })
    void lookAgain()
    await pass(100)
    expect(review().failed).toBeNull()
    expect(texts()).toHaveLength(1)
  })

  it('answers whoever waits although nobody looks any more', async () => {
    await open(FILES)
    const { unmount } = render(<Watch />)
    const done = lookAgain()
    unmount()
    await done
    await expect(lookAgain()).resolves.toBeUndefined()
  })
})

describe('what is new', () => {
  it('is what was not on the screen of this device yet', async () => {
    await open(FILES)
    render(<Watch />)
    await pass(100)
    expect(review().isNew).toBe(true)
    const { unmount } = render(<Watch isShown />)
    expect(review().isNew).toBe(false)
    expect(loadVaultList('reviewSeen', store().listsOf)).toEqual(review().report!.findings.map(({ id }) => id))
    unmount()
    store().setNoteContent('Home.md', '# Home\n## Prices\nx')
    await pass(31_000)
    expect(review().isNew).toBe(false)
    store().setNoteContent('Home.md', '# Home\n## Prices\nSee [[A#Nowhere]].')
    await pass(31_000)
    expect(review().isNew).toBe(true)
  })

  it('is not new again where the browser stores nothing', async () => {
    await open(FILES)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Full.')
    })
    render(<Watch />)
    const { unmount } = render(<Watch isShown />)
    await pass(100)
    unmount()
    void lookAgain()
    await pass(100)
    expect(review().isNew).toBe(false)
  })
})

describe('the time it takes', () => {
  it('looks at 5,000 notes in slices, between which the page has its turn', async () => {
    vi.useRealTimers()
    const all = Object.entries({ ...FIRST.notes, ...SECOND.notes, ...THIRD.notes })
    const files = Object.fromEntries(
      Array.from({ length: 5_000 }, (_one, nth) => {
        const [path, text] = all[nth % all.length]!
        const round = Math.floor(nth / all.length)
        return [path.replace(/[^/]+$/, (name) => `${round} ${name}`), `${text}\nRound ${round}\n`]
      }),
    )
    await open(files)
    const slices: number[] = []
    const real = globalThis.setTimeout
    // Everything the look does, it does in a timer or right after one.
    vi.stubGlobal('requestIdleCallback', (run: IdleRequestCallback) =>
      real(() => {
        const from = performance.now()
        run({ didTimeout: false, timeRemaining: () => 40 })
        // After what was waiting for it, which goes on in this very turn.
        queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => slices.push(performance.now() - from))))
      }, 0),
    )
    const { unmount } = render(<Watch />)
    await vi.waitFor(() => expect(review().report?.checked).toBe(5_000), { timeout: 30_000 })
    unmount()
    vi.unstubAllGlobals()
    const sum = slices.reduce((all, one) => all + one, 0)
    const sorted = [...slices].sort((a, b) => a - b)
    // The machine of a test may be slow and busy: on a quiet one it is a tenth of this.
    expect(sum).toBeLessThan(6_000)
    expect(slices.length).toBeGreaterThan(20)
    expect(sorted[Math.floor(slices.length * 0.9)]).toBeLessThan(50)
  }, 60_000)
})
