import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { slugifyHeading } from './markdown/parse'
import { takeClientMarker, takeHandoffConnection } from './vault/remoteConnection'

/** The module as at a start of the window, with what it listens to taken back at the end. */
let stops: (() => void)[] = []
async function startAt(hash: string) {
  window.history.replaceState(null, '', `/app?x=1${hash}`)
  vi.resetModules()
  const add = vi.spyOn(window, 'addEventListener')
  const module = await import('./startAddress')
  module.takeStartAddress()
  for (const [name, listener] of add.mock.calls) stops.push(() => window.removeEventListener(name, listener as EventListener))
  add.mockRestore()
  return module
}
const inBar = (): string => window.location.pathname + window.location.search + window.location.hash
const say = (detail: unknown): void => void window.dispatchEvent(new CustomEvent('spacelink:address', { detail }))
/** The bar is changed by hand, and the browser says so. */
const goTo = (hash: string): void => {
  window.history.replaceState(null, '', hash)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  for (const stop of stops) stop()
  stops = []
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('the address the app was opened with', () => {
  it('is taken out of the bar and kept until somebody asks', async () => {
    const { onAddress } = await startAt('#/new?text=One%0ATwo')
    expect(inBar()).toBe('/app?x=1')
    const heard = vi.fn()
    onAddress(heard)
    expect(heard.mock.calls).toEqual([['#/new?text=One%0ATwo']])
    // It is told once.
    const again = vi.fn()
    onAddress(again)
    expect(again).not.toHaveBeenCalled()
  })

  it('comes later as well, from the bar and from the desktop app', async () => {
    const { onAddress } = await startAt('')
    // Before anybody listens.
    say('#/daily')
    say({ not: 'an address' })
    const heard = vi.fn()
    const stop = onAddress(heard)
    goTo('#/search?q=a')
    expect(inBar()).toBe('/app?x=1')
    say('#/open?path=A')
    expect(heard.mock.calls.flat()).toEqual(['#/daily', '#/search?q=a', '#/open?path=A'])
    stop()
    say('#/safe')
    expect(heard).toHaveBeenCalledTimes(3)
    // What nobody heard is kept for the next.
    onAddress(heard)
    expect(heard).toHaveBeenLastCalledWith('#/safe')
  })

  it('does not fill the memory while nobody listens', async () => {
    const { onAddress } = await startAt('#/daily')
    for (let count = 0; count < 1000; count += 1) say(`#/new?text=${count}`)
    const heard = vi.fn()
    onAddress(heard)
    expect(heard).toHaveBeenCalledTimes(10)
    expect(heard).toHaveBeenNthCalledWith(1, '#/daily')
  })

  it('leaves what is no address alone: a heading, a token, the marker of the desktop app', async () => {
    for (const hash of [`#${slugifyHeading('Plans / costs')}`, '#some-heading', '#token=abc', '#client']) {
      const { onAddress } = await startAt(hash)
      const heard = vi.fn()
      onAddress(heard)
      goTo(hash)
      expect(inBar()).toBe(`/app?x=1${hash}`)
      expect(heard).not.toHaveBeenCalled()
    }
  })

  it('is taken away and not told in a frame', async () => {
    for (const top of [() => ({}) as Window, () => { throw new Error('Not yours to see.') }]) {
      vi.spyOn(window, 'top', 'get').mockImplementation(top)
      const { onAddress, startedSafe } = await startAt('#/safe')
      const heard = vi.fn()
      onAddress(heard)
      goTo('#/new?text=x')
      say('#/new?text=y')
      expect(inBar()).toBe('/app?x=1')
      expect(heard).not.toHaveBeenCalled()
      expect(startedSafe()).toBe(false)
    }
  })

  it('says whether this window started without its own look', async () => {
    expect((await startAt('#/safe')).startedSafe()).toBe(true)
    expect((await startAt('#/safe?x=1')).startedSafe()).toBe(true)
    expect((await startAt('#/safest')).startedSafe()).toBe(false)
    const { startedSafe } = await startAt('')
    goTo('#/safe')
    expect(startedSafe()).toBe(false)
  })

  it('is told where the bar cannot be changed', async () => {
    window.history.replaceState(null, '', '/app#/daily')
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => { throw new Error('No.') })
    vi.resetModules()
    const { onAddress, takeStartAddress } = await import('./startAddress')
    takeStartAddress()
    const heard = vi.fn()
    onAddress(heard)
    expect(heard).toHaveBeenCalledWith('#/daily')
  })

  it('never pairs this device, whatever is in it', () => {
    for (const hash of ['#/new?token=x', '#/?token=x', '#/open?path=a&token=x&client']) {
      const location = { hash, href: `http://127.0.0.1:4898/${hash}`, origin: 'http://127.0.0.1:4898', pathname: '/', search: '' } as Location
      const history = { replaceState: vi.fn() } as unknown as History
      expect(takeHandoffConnection(location, history)).toBeNull()
      expect(takeClientMarker(location, history)).toBe(false)
      expect(history.replaceState).not.toHaveBeenCalled()
    }
  })
})
