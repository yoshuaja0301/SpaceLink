/**
 * Which session each tab of the browser uses. A tab is a copy of the module
 * here, as it is in a browser, over one storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Tab = typeof import('./tabSessions')

async function openTab(): Promise<Tab> {
  vi.resetModules()
  return import('./tabSessions')
}

const entries = (): string[] => Object.keys(localStorage).filter((key) => key.startsWith('spacelink.tab.'))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  // The pages of a test are gone with it.
  window.dispatchEvent(new Event('pagehide'))
  vi.restoreAllMocks()
})

describe('the sessions the tabs of this browser use', () => {
  it('are known from the moment one is opened until it is left', async () => {
    const [one, two] = [await openTab(), await openTab()]
    expect(one.sessionInUse('annas')).toBe(false)
    const release = two.holdSession('annas')
    expect(one.sessionInUse('annas')).toBe(true)
    expect(one.sessionInUse('bens')).toBe(false)
    release()
    expect(one.sessionInUse('annas')).toBe(false)
    expect(entries()).toEqual([])
  })

  it('stay in use for as long as one vault still uses them', async () => {
    const [one, two] = [await openTab(), await openTab()]
    const first = two.holdSession('annas')
    const second = two.holdSession('annas')
    first()
    first()
    expect(one.sessionInUse('annas')).toBe(true)
    expect(two.sessionInUse('annas'), 'a tab does not count itself').toBe(true)
    second()
    expect(two.sessionInUse('annas')).toBe(false)
  })

  it('are never written down as they are', async () => {
    const tab = await openTab()
    tab.holdSession('a session nobody may read')
    expect(entries()).toHaveLength(1)
    expect(JSON.stringify({ ...localStorage })).not.toContain('nobody')
  })

  it('are told apart when a tab is duplicated, session storage and all', async () => {
    const [one, two] = [await openTab(), await openTab()]
    const release = one.holdSession('annas')
    two.holdSession('annas')
    expect(entries()).toHaveLength(2)
    release()
    expect(one.sessionInUse('annas')).toBe(true)
  })

  it('are let go when the page is, and taken up when it comes back', async () => {
    const [one, two] = [await openTab(), await openTab()]
    two.holdSession('annas')
    window.dispatchEvent(new Event('pagehide'))
    expect(entries()).toEqual([])
    expect(one.sessionInUse('annas')).toBe(false)
    window.dispatchEvent(new Event('pageshow'))
    expect(one.sessionInUse('annas')).toBe(true)
  })

  it('are forgotten after thirty days, which is as long as one lasts', async () => {
    const [one, two] = [await openTab(), await openTab()]
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      two.holdSession('annas')
      vi.setSystemTime(Date.now() + 29 * 24 * 60 * 60 * 1000)
      expect(one.sessionInUse('annas')).toBe(true)
      vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000)
      expect(one.sessionInUse('annas')).toBe(false)
      expect(entries()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('count as used where nothing can be written down', async () => {
    const tab = await openTab()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(tab.sessionInUse('annas')).toBe(true)
  })
})
