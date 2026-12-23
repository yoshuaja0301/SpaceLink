/** What `public/sw.js` does when a notification is tapped. It is a plain script, so it is run here with a `self` of our own. */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const SOURCE = readFileSync(`${process.cwd()}/public/sw.js`, 'utf8')
const SCOPE = 'https://notes.test/app/'

interface Window {
  url: string
  visibilityState: string
  focus(): Promise<unknown>
}

const page = (url: string, visibilityState = 'hidden'): Window => ({
  url,
  visibilityState,
  focus: vi.fn(async () => {}),
})

/** Tap on a notification with these pages open. */
async function tap(windows: Window[]) {
  const listeners = new Map<string, (event: unknown) => void>()
  const openWindow = vi.fn(async () => null)
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    registration: { scope: SCOPE },
    location: { origin: 'https://notes.test' },
    clients: { matchAll: vi.fn(async () => windows), openWindow },
  }
  new Function('self', 'caches', SOURCE)(self, {})
  const close = vi.fn()
  let work: Promise<unknown> = Promise.resolve()
  listeners.get('notificationclick')?.({
    notification: { close, tag: 'Tasks/Call.md 2026-12-23 09:00' },
    waitUntil: (promise: Promise<unknown>) => (work = promise),
  })
  await work
  return { close, openWindow }
}

describe('a tap on a notification', () => {
  it('brings the app to the front', async () => {
    const app = page(`${SCOPE}#note`)
    const { close, openWindow } = await tap([app])
    expect(app.focus).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('takes the page that is on the screen, when there are several', async () => {
    const pages = [page(SCOPE), page(SCOPE, 'visible')] as const
    await tap([...pages])
    expect(pages[0].focus).not.toHaveBeenCalled()
    expect(pages[1].focus).toHaveBeenCalledOnce()
  })

  it('opens the app when no page of it is open', async () => {
    const other = page('https://notes.test/something-else/')
    const { openWindow } = await tap([other])
    expect(other.focus).not.toHaveBeenCalled()
    expect(openWindow).toHaveBeenCalledWith(SCOPE)
  })

  it('opens the app when the page cannot be brought to the front', async () => {
    const app = page(SCOPE)
    app.focus = vi.fn(async () => Promise.reject(new Error('Not allowed to focus a window.')))
    const { openWindow } = await tap([app])
    expect(openWindow).toHaveBeenCalledWith(SCOPE)
  })
})
