/** What `public/sw.js` does when a notification is tapped, and with what a phone shares. It is a plain script, so it is run here with a `self` of our own. */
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

/** The worker with caches of its own, and what its listeners do with an event. */
function worker(first: Record<string, Record<string, string>> = {}) {
  const stores = new Map(Object.entries(first).map(([name, entries]) => [name, new Map(Object.entries(entries))]))
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const entries = stores.get(name) ?? new Map<string, string>()
      stores.set(name, entries)
      return {
        keys: async () => [...entries.keys()].map((url) => ({ url })),
        put: async (url: string, response: Response) => void entries.set(url, await response.text()),
        delete: async (url: string) => entries.delete(url),
      }
    },
  }
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    registration: { scope: SCOPE },
    location: { origin: 'https://notes.test' },
    clients: { claim: async () => {} },
  }
  new Function('self', 'caches', SOURCE)(self, caches)
  /** What it answers, or null when the request goes to the server as it is. */
  const ask = async (request: unknown): Promise<Response | null> => {
    let answer: Promise<Response> | null = null
    listeners.get('fetch')?.({ request, respondWith: (promise: Promise<Response>) => (answer = promise) })
    return answer
  }
  const activate = async (): Promise<void> => {
    let work: Promise<unknown> = Promise.resolve()
    listeners.get('activate')?.({ waitUntil: (promise: Promise<unknown>) => (work = promise) })
    await work
  }
  return { stores, ask, activate }
}

describe('what a phone shares', () => {
  const post = (path: string, parts: Record<string, string>) => {
    const form = new FormData()
    for (const [name, value] of Object.entries(parts)) form.set(name, value)
    return { method: 'POST', url: new URL(path, SCOPE).href, formData: async () => form }
  }
  const kept = (stores: Map<string, Map<string, string>>) =>
    [...(stores.get('spacelink-shared') ?? new Map<string, string>()).values()].map((text) => JSON.parse(text) as { text: string; at: number })

  it('is kept for the app, which is shown', async () => {
    const { stores, ask } = worker()
    const answer = await ask(post('./share', { title: 'Beds', text: 'x'.repeat(150_000), url: '' }))
    expect([answer!.status, answer!.headers.get('location')]).toEqual([303, `${SCOPE}#/shared`])
    const [one] = kept(stores)
    expect([...stores.get('spacelink-shared')!.keys()]).toEqual([`${SCOPE}shared-text/${one!.at}`])
    expect(one).toMatchObject({ cut: true })
    expect(one!.text).toHaveLength(100_000)
  })

  it('never pushes out one that waits: the one too many is refused, and the app says so', async () => {
    const { stores, ask } = worker()
    const answers: (string | null)[] = []
    for (let count = 1; count <= 21; count += 1) answers.push((await ask(post('./share', { text: String(count) })))!.headers.get('location'))
    expect(kept(stores).map(({ text }) => text)).toEqual(Array.from({ length: 20 }, (_, at) => String(at + 1)))
    expect(new Set(answers.slice(0, 20))).toEqual(new Set([`${SCOPE}#/shared`]))
    expect(answers[20]).toBe(`${SCOPE}#/shared?not=full`)
  })

  it('keeps both when two come at once', async () => {
    const { stores, ask } = worker()
    await Promise.all([ask(post('./share', { text: 'one' })), ask(post('./share', { text: 'two' }))])
    expect(kept(stores).map(({ text }) => text)).toEqual(['one', 'two'])
  })

  it('says when there was nothing in it, and when there was no room', async () => {
    const { stores, ask } = worker()
    expect((await ask(post('./share', { title: ' ', text: '' })))!.headers.get('location')).toBe(`${SCOPE}#/shared?not=empty`)
    expect([...stores.keys()]).toEqual([])
    stores.set = () => {
      throw new DOMException('no', 'QuotaExceededError')
    }
    expect((await ask(post('./share', { text: 'x' })))!.headers.get('location')).toBe(`${SCOPE}#/shared?not=failed`)
  })

  it('cuts no character in two', async () => {
    const { stores, ask } = worker()
    await ask(post('./share', { text: `${'x'.repeat(99_999)}\u{1F600}` }))
    expect(kept(stores)[0]!.text).toBe('x'.repeat(99_999))
  })

  it('shows the app also when the form cannot be read', async () => {
    const { stores, ask } = worker()
    const answer = await ask({ ...post('./share', {}), formData: async () => Promise.reject(new Error('no')) })
    expect(answer!.status).toBe(303)
    expect(kept(stores)).toEqual([])
  })

  it.each(['./', './api/notes', './share/', './share?x=1', '/share'])('touches no other form: %s', async (path) => {
    const { ask } = worker()
    expect(await ask(post(path, { text: 'x' }))).toBeNull()
  })

  it('outlives a new version of the app', async () => {
    const { stores, activate } = worker({ 'spacelink-old': { a: 'a' }, 'spacelink-shared': { b: 'b' } })
    await activate()
    expect([...stores.keys()]).toEqual(['spacelink-shared'])
  })
})
