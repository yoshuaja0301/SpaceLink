/**
 * No recording is lost. Each test is a day on one device: its storage and its
 * locks stay, and the windows, each with modules of its own, come and go.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { VaultAdapter } from '../../types'

/* ---- the device ------------------------------------------------------------ */

type Rows = Map<string, unknown>

/** What the storage answers instead of keeping a piece. */
let storageFails: 'full' | 'broken' | 'silent' | null = null
let stored: { files: Rows; meta: Rows }

class FakeRange {
  constructor(
    readonly lower: string,
    readonly upper: string,
  ) {}
  static bound = (lower: string, upper: string): FakeRange => new FakeRange(lower, upper)
  has = (key: string): boolean => key >= this.lower && key <= this.upper
}

/** Requests in order, one after the other, and all or nothing. */
function fakeTransaction(): unknown {
  const before = { files: new Map(stored.files), meta: new Map(stored.meta) }
  const transaction = {
    error: null as Error | null,
    oncomplete: null as (() => void) | null,
    onabort: null as (() => void) | null,
    objectStore: (name: 'files' | 'meta') => {
      const rows = stored[name]
      const keys = (range?: FakeRange): string[] => [...rows.keys()].sort().filter((key) => !range || range.has(key))
      return {
        get: (key: string) => ask(() => structuredClone(rows.get(key))),
        getAll: (range?: FakeRange) => ask(() => keys(range).map((key) => structuredClone(rows.get(key)))),
        getAllKeys: (range?: FakeRange) => ask(() => keys(range)),
        put: (value: unknown, key: string) =>
          ask(() => {
            if (name === 'files' && storageFails) {
              const error = new Error('No room')
              error.name = storageFails === 'full' ? 'QuotaExceededError' : 'UnknownError'
              throw error
            }
            rows.set(key, structuredClone(value))
          }),
        delete: (key: string | FakeRange) =>
          ask(() => (typeof key === 'string' ? [key] : keys(key)).forEach((one) => rows.delete(one))),
      }
    },
  }
  let open = 0
  let over = false
  const ask = (work: () => unknown): object => {
    const request = { result: undefined as unknown, onsuccess: null as (() => void) | null }
    open += 1
    queueMicrotask(() => {
      if (over || storageFails === 'silent') return
      try {
        request.result = work()
        request.onsuccess?.()
      } catch (error) {
        over = true
        stored = before
        transaction.error = error as Error
        queueMicrotask(() => transaction.onabort?.())
        return
      }
      open -= 1
      if (open === 0) {
        over = true
        queueMicrotask(() => transaction.oncomplete?.())
      }
    })
    return request
  }
  return transaction
}

const fakeStorage = {
  open: () => {
    const request = { result: { transaction: fakeTransaction }, onsuccess: null as (() => void) | null }
    queueMicrotask(() => request.onsuccess?.())
    return request
  },
}

const held = new Set<string>()
const fakeLocks = {
  request: async (name: string, _options: object, work: (lock: object | null) => unknown) => {
    if (held.has(name)) return work(null)
    held.add(name)
    try {
      return await work({ name })
    } finally {
      held.delete(name)
    }
  },
  query: async () => ({ held: [...held].map((name) => ({ name })) }),
}

/** What the microphone of this device does next. */
let refuses: string | null = null
let recorders: FakeRecorder[] = []
const track = Object.assign(new EventTarget(), { stop: vi.fn(), muted: false })

class FakeRecorder extends EventTarget {
  static isTypeSupported = (kind: string): boolean => kind === 'audio/webm;codecs=opus'
  state = 'inactive'
  /** Recorded and not given away yet. */
  private rest = ''
  constructor(
    readonly stream: object,
    readonly options: object,
  ) {
    super()
    recorders.push(this)
  }
  hear(sound: string): void {
    if (this.state === 'recording') this.rest += sound
  }
  /** As every five seconds. */
  requestData(): void {
    const event = Object.assign(new Event('dataavailable'), { data: new Blob([this.rest]) })
    this.rest = ''
    this.dispatchEvent(event)
  }
  start = (): void => void (this.state = 'recording')
  pause = (): void => void (this.state = 'paused')
  resume = (): void => void (this.state = 'recording')
  stop(): void {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.requestData()
      this.dispatchEvent(new Event('stop'))
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: new Date(2026, 11, 24, 14, 3, 12) })
  localStorage.clear()
  stored = { files: new Map(), meta: new Map() }
  storageFails = null
  refuses = null
  recorders = []
  held.clear()
  track.stop.mockClear()
  vi.stubGlobal('indexedDB', fakeStorage)
  vi.stubGlobal('IDBKeyRange', FakeRange)
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        if (refuses) throw Object.assign(new Error('no'), { name: refuses })
        return { getTracks: () => [track], getAudioTracks: () => [track] }
      }),
    },
  })
})
afterEach(() => {
  leave()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/* ---- its windows ------------------------------------------------------------- */

// `namesOf` and `signedOutHere` ask who signed in, which here is written on the vault itself.
const outside = vi.hoisted(() => ({
  signedOut: new Set<unknown>(),
  /** `https://notes.example|me` is an account there, and `https://notes.example#rina` whoever has that key. */
  whose: (adapter: { kind: string; name: string } | null) => {
    if (adapter?.kind !== 'remote') return null
    const [url = '', email] = adapter.name.split('|')
    const [server = '', key] = url.split('#')
    return { server, email, key }
  },
}))
vi.mock('../../core/vaultLists', async (original) => ({
  ...(await original<typeof import('../../core/vaultLists')>()),
  // The key is not in it, as it is not in the real one.
  namesOf: (adapter: VaultAdapter) => [`${adapter.kind}:${adapter.name.replace(/#.*/, '')}`],
}))
vi.mock('../../core/vault/remoteVault', async (original) => ({
  ...(await original<typeof import('../../core/vault/remoteVault')>()),
  signedOutHere: (adapter: VaultAdapter | null) => outside.signedOut.has(adapter),
  connectionOf: (adapter: VaultAdapter | null) => {
    const whose = outside.whose(adapter)
    return whose && { url: whose.server, token: '', ...(whose.email === undefined ? {} : { email: whose.email }) }
  },
  serverSays: (adapter: VaultAdapter | null) => {
    const key = outside.whose(adapter)?.key
    return { features: [], ...(key === undefined ? {} : { you: { kind: 'person', id: key, name: key } }) }
  },
}))

type Window = typeof import('./record') & {
  store: () => ReturnType<(typeof import('../../state/store'))['useAppStore']['getState']>
  waiting: () => string[]
}

let unwatch = (): void => {}
let leaving: (() => void)[] = []

/** What outlives a window: the files of the vault. */
const FILES = { 'Home.md': '# Home\n', 'Other.md': 'Other\n' }

async function openWindow(vault: VaultAdapter | null, { note = 'Home.md' } = {}): Promise<Window> {
  vi.resetModules()
  const { useAppStore } = await import('../../state/store')
  const recorder = await import('./record')
  if (vault) await useAppStore.getState().openVault(vault)
  if (vault && note) useAppStore.getState().openPath(note)
  unwatch = recorder.watch()
  leaving.push(unwatch)
  await settle()
  return {
    ...recorder,
    store: useAppStore.getState,
    waiting: () => recorder.useRecorder.getState().waiting.map(({ state, why }) => (why ? `${state}: ${why}` : state)),
  }
}

/** However the windows went: their locks and their timers go with them, and nothing is said to anybody. */
function leave(): void {
  cleanup()
  for (const off of leaving) off()
  leaving = []
  vi.clearAllTimers()
  held.clear()
}

const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => void setTimeout(resolve, 20)))

async function newVault(name = 'Notes', kind: VaultAdapter['kind'] = 'browser'): Promise<VaultAdapter> {
  const { createMemoryVault } = await import('../../core/vault/memoryVault')
  return Object.assign(Object.create(createMemoryVault(FILES)) as VaultAdapter, { name, kind })
}

/** Speaks for `seconds`, and gives a piece every five. */
async function speak(words: string, seconds = 5): Promise<void> {
  const recorder = recorders.at(-1)!
  recorder.hear(words)
  vi.advanceTimersByTime(seconds * 1000)
  recorder.requestData()
  await settle()
}

const textOf = async (vault: VaultAdapter, path: string): Promise<string> => (await vault.readBinary(path)).text()
const filesOf = async (vault: VaultAdapter): Promise<string[]> =>
  (await vault.list()).map(({ path }) => path).filter((path) => path.includes('Recording')).sort()
const toasts = (window: Window): string[] => window.store().toasts.map(({ message }) => message)

const EMBED = '![[Recording 2026-12-24 14.03.12.webm]]'

/* ---- the tests ----------------------------------------------------------------- */

describe('a recording', () => {
  it('goes into the note it began in, and leaves this device', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    expect(recorders[0]!.options).toEqual({ mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 64_000 })
    await speak('one ')
    await speak('two ')
    expect(stored.files.size).toBe(2)
    // Somewhere else meanwhile.
    window.store().openPath('Other.md')
    recorders[0]!.hear('three')
    await window.end()
    await settle()

    const [file] = await filesOf(vault)
    expect(file).toContain('Recording 2026-12-24 14.03.12.webm')
    expect(await textOf(vault, file!)).toBe('one two three')
    expect(await vault.read('Home.md')).toBe(`# Home\n\n${EMBED}\n`)
    expect(await vault.read('Other.md')).toBe('Other\n')
    expect([stored.files.size, stored.meta.size, held.size]).toEqual([0, 0, 0])
    expect(track.stop).toHaveBeenCalled()
    expect(toasts(window)).toContain('Kept the recording as "Recording 2026-12-24 14.03.12.webm".')
    expect(window.store().toasts.some(({ kind }) => kind === 'error')).toBe(false)
  })

  it('is as long as what was recorded, without the pauses', async () => {
    const window = await openWindow(await newVault())
    await window.record()
    await speak('one', 5)
    vi.advanceTimersByTime(2000)
    recorders[0]!.hear(' two')
    window.pause()
    // What was said before the pause is safe at once.
    await settle()
    expect(stored.files.size).toBe(2)
    vi.advanceTimersByTime(60_000)
    expect(window.progress()!.total).toBe(7000)
    window.resume()
    vi.advanceTimersByTime(3000)
    await window.end()
    expect(window.useRecorder.getState().said).toMatch(/^Kept the recording/)
  })

  it('follows its note when that gets another name', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    await window.store().renameNote('Home.md', 'House.md')
    await window.end()
    await settle()
    expect(await vault.read('House.md')).toContain(EMBED)
  })

  it('is only a file where there is no note, or the note is gone', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    await window.store().deleteNote('Home.md')
    await window.end()
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect(window.useRecorder.getState().kept).toMatchObject({ why: 'The note it began in is not there any more.' })
    expect(stored.meta.size).toBe(0)
  })

  it('is thrown away only after a yes, and goes on until then', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    let throwing = window.throwAwayLive()
    window.store().resolveDialog(null)
    await throwing
    expect(window.isRecording()).toBe(true)

    throwing = window.throwAwayLive()
    window.store().resolveDialog(true)
    await throwing
    await settle()
    expect([window.isRecording(), stored.files.size, stored.meta.size]).toEqual([false, 0, 0])
    expect(await filesOf(vault)).toEqual([])
    expect(track.stop).toHaveBeenCalled()
  })
})

describe('before it begins', () => {
  it.each([
    ['NotAllowedError', 'SpaceLink may not use the microphone. Allow it in your browser and try again.'],
    ['NotFoundError', 'No microphone was found.'],
    ['NotReadableError', 'The microphone could not be used. Another program may have it.'],
  ])('says why there is no sound: %s', async (name, sentence) => {
    refuses = name
    const window = await openWindow(await newVault())
    await window.record()
    expect(toasts(window)).toContain(sentence)
    expect(window.isRecording()).toBe(false)
    // The next press asks again.
    refuses = null
    await window.record()
    expect(window.isRecording()).toBe(true)
  })

  it('says so at an address without a microphone', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    vi.stubGlobal('isSecureContext', false)
    const window = await openWindow(await newVault())
    await window.record()
    expect(toasts(window)).toContain('Your browser gives the microphone only to https addresses.')
  })

  it('says so in the app on Linux', async () => {
    vi.stubGlobal('MediaRecorder', undefined)
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')
    const window = await openWindow(await newVault())
    await window.record()
    expect(toasts(window)).toContain('Recording does not work in this app on Linux. Use your browser.')
  })

  it('asks for the microphone only where the file may be kept', async () => {
    const vault = await newVault()
    const access = await vi.importActual<typeof import('../../core/vault/access')>('../../core/vault/access')
    const whyNotMake = vi.fn(() => 'You are not allowed to make files in "attachments".')
    vi.doMock('../../core/vault/access', () => ({ ...access, whyNotMake }))
    const window = await openWindow(vault)
    await window.record()
    expect(toasts(window)).toEqual(['You are not allowed to make files in "attachments".'])
    expect(whyNotMake).toHaveBeenCalledWith(vault, expect.stringContaining('/Recording 2026'), 'files')
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    vi.doUnmock('../../core/vault/access')
  })
})

describe('after a crash', () => {
  async function crash(vault: VaultAdapter): Promise<void> {
    const window = await openWindow(vault)
    await window.record()
    await speak('one ', 300)
    await speak('two', 420)
    leave()
  }

  it('is offered with its length, and kept', async () => {
    const vault = await newVault()
    await crash(vault)
    const window = await openWindow(vault, { note: 'Other.md' })
    expect(window.useRecorder.getState().waiting).toMatchObject([{ ms: 720_000, state: 'cut' }])
    // Nothing happens by itself: nobody said that it is wanted.
    expect(await filesOf(vault)).toEqual([])

    await window.keep(window.useRecorder.getState().waiting[0]!.id)
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one two')
    expect(await vault.read('Home.md')).toContain(EMBED)
    expect(window.waiting()).toEqual([])
    expect([stored.files.size, stored.meta.size]).toEqual([0, 0])
  })

  it('is thrown away only after a yes', async () => {
    const vault = await newVault()
    await crash(vault)
    const window = await openWindow(vault)
    const [one] = window.useRecorder.getState().waiting
    let throwing = window.throwAway(one!.id)
    await settle()
    window.store().resolveDialog(null)
    await throwing
    expect(window.waiting()).toEqual(['cut'])
    throwing = window.throwAway(one!.id)
    await settle()
    window.store().resolveDialog(true)
    await throwing
    expect(window.waiting()).toEqual([])
    expect([stored.files.size, stored.meta.size]).toEqual([0, 0])
  })

  it('right after the file arrived, the file is not there twice', async () => {
    const vault = await newVault()
    const first = await openWindow(vault)
    await first.record()
    await speak('one two')
    // The vault has it, and the window is gone before it heard so.
    const write = vault.writeBinary.bind(vault)
    vault.writeBinary = async (...args) => {
      await write(...args)
      await new Promise(() => {})
    }
    void first.end()
    await settle()
    leave()
    delete (vault as Partial<VaultAdapter>).writeBinary
    expect(await filesOf(vault)).toHaveLength(1)

    // It was stopped, so it goes on by itself.
    const window = await openWindow(vault)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect(await vault.read('Home.md')).toContain(EMBED)
    expect(window.waiting()).toEqual([])
    expect(stored.meta.size).toBe(0)
  })
})

describe('a save that fails', () => {
  it('keeps it here, says so, and tries again', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    vault.writeBinary = () => Promise.reject(new Error('The server is away.'))
    await window.record()
    await speak('one')
    await window.end()
    await settle()
    expect(window.waiting()).toEqual(['failed'])
    expect(window.useRecorder.getState().said).toBe('Could not save the recording. It is kept on this device.')
    expect([stored.files.size, stored.meta.size]).toEqual([1, 1])
    expect(await vault.read('Home.md')).toBe('# Home\n')

    // Also after a reload, there by itself.
    leave()
    const next = await openWindow(vault)
    expect(next.waiting()).toEqual(['failed'])
    delete (vault as Partial<VaultAdapter>).writeBinary
    await next.keep(next.useRecorder.getState().waiting[0]!.id)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect(await vault.read('Home.md')).toContain(EMBED)
    expect(stored.meta.size).toBe(0)
  })

  it('goes on by itself when the connection is back', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    vault.writeBinary = () => Promise.reject(new Error('The server is away.'))
    await window.record()
    await speak('one')
    await window.end()
    await settle()
    delete (vault as Partial<VaultAdapter>).writeBinary
    globalThis.dispatchEvent(new Event('online'))
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect(window.waiting()).toEqual([])
  })

  it('offers what is too large for the server as a download', async () => {
    const vault = await newVault('Notes', 'remote')
    await (await openWindow(vault)).record()
    await speak('one')
    leave()
    const [[id, take]] = [...stored.meta] as [[string, object]]
    stored.meta.set(id, { ...take, bytes: 40 * 1024 * 1024 })
    const next = await openWindow(vault)
    await next.keep(id)
    await settle()
    expect(next.waiting()).toEqual(['failed: It is larger than the 32 MB the server takes. Download it to keep it.'])
    expect(await filesOf(vault)).toEqual([])
    const given: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      given.push(blob as Blob)
      return 'blob:x'
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await next.download(id)
    expect(await given[0]!.text()).toBe('one')
    // Whether the browser kept it is not known, so it stays.
    expect(stored.meta.size).toBe(1)
  })
})

describe('no more room', () => {
  it('stops it, and keeps all of it', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one ')
    storageFails = 'full'
    await speak('two ')
    await settle()
    expect(window.isRecording()).toBe(false)
    expect(toasts(window)).toContain('There is no more room on this device. The recording was stopped and kept.')
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one two ')
  })

  it('goes on in memory where nothing can be kept, and says so', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    storageFails = 'broken'
    await window.record()
    await speak('one ')
    expect(window.useRecorder.getState().live).toMatchObject({ safe: false })
    const closing = new Event('beforeunload', { cancelable: true })
    globalThis.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(true)
    // It is there again: what was left out goes there too.
    storageFails = null
    await speak('two ')
    expect(window.useRecorder.getState().live).toMatchObject({ safe: true })
    expect(stored.files.size).toBe(2)
    storageFails = 'broken'
    recorders[0]!.hear('three')
    await window.end()
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one two three')
  })
})

describe('a storage that never answers', () => {
  it('holds nothing up: what is in memory is saved', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    storageFails = 'silent'
    await window.record()
    await speak('one ')
    await speak('two ')
    recorders[0]!.hear('three')
    // For five seconds it is waited for, twice.
    void window.end()
    await vi.waitFor(async () => expect(await filesOf(vault)).toHaveLength(1), 20_000)
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one two three')
  }, 30_000)
})

describe('another vault', () => {
  it('does not stop it, and it waits for its own', async () => {
    const vault = await newVault()
    const other = await newVault('Work')
    const window = await openWindow(vault)
    await window.record()
    await speak('one ')
    await window.store().openVault(other)
    await speak('two')
    const { live } = window.useRecorder.getState()
    expect(window.isElsewhere(live!.names, other)).toBe(true)
    await window.end()
    await settle()
    expect(await filesOf(other)).toEqual([])
    expect(window.waiting()).toEqual([])
    expect(toasts(window)).toContain('The recording is kept on this device. It goes into its vault when you open that again.')

    // There after a reload as well, and by itself.
    leave()
    const next = await openWindow(other)
    expect(next.waiting()).toEqual([])
    await next.store().openVault(vault)
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one two')
    expect(await vault.read('Home.md')).toContain(EMBED)
    expect(await filesOf(other)).toEqual([])
  })

  it('opened while it is sent gets none of it, and the first has it once', async () => {
    const vault = await newVault()
    const other = await newVault('Work')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    let arrive = (): void => {}
    const write = vault.writeBinary.bind(vault)
    vault.writeBinary = async (...args) => {
      await new Promise<void>((resolve) => (arrive = resolve))
      await write(...args)
    }
    const ending = window.end()
    await settle()
    await window.store().openVault(other)
    arrive()
    await ending
    await settle()
    expect(stored.meta.size).toBe(1)
    expect(await other.read('Home.md')).toBe('# Home\n')
    expect(window.useRecorder.getState().kept).toBeNull()
    delete (vault as Partial<VaultAdapter>).writeBinary

    await window.store().openVault(vault)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect(await vault.read('Home.md')).toContain(EMBED)
    expect(stored.meta.size).toBe(0)
  })
})

describe('another account', () => {
  it('sees nothing of it', async () => {
    const mine = await newVault('https://notes.example|me', 'remote')
    const theirs = await newVault('https://notes.example|them', 'remote')
    const window = await openWindow(mine)
    await window.record()
    await speak('one')
    leave()
    const next = await openWindow(theirs)
    expect(next.useRecorder.getState()).toMatchObject({ waiting: [], live: null, saving: 0, said: '' })
    await next.store().openVault(mine)
    await settle()
    expect(next.waiting()).toEqual(['cut'])
    // And nothing of it stays on the screen for the next one.
    await next.store().openVault(theirs)
    await settle()
    expect(next.waiting()).toEqual([])
  })

  it('signing out stops it, and it is there after signing in again', async () => {
    const vault = await newVault('https://notes.example|me', 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    outside.signedOut.add(vault)
    vi.advanceTimersByTime(1000)
    await settle()
    expect(window.isRecording()).toBe(false)
    expect(track.stop).toHaveBeenCalled()
    expect(await filesOf(vault)).toEqual([])
    expect(window.waiting()).toEqual([])
    expect(toasts(window)[0]).toContain('It goes into your vault when you sign in again.')
    // Somebody else, meanwhile, finds nothing.
    await window.store().openVault(await newVault('https://notes.example|them', 'remote'))
    await settle()
    expect(window.useRecorder.getState()).toMatchObject({ waiting: [], live: null })
    // A new session is another adapter.
    const again = Object.assign(Object.create(vault) as VaultAdapter, {})
    await window.store().openVault(again)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
  })
})

describe.each([
  ['with an account', 'https://notes.example|me', 'https://notes.example|them'],
  ['with a key', 'https://notes.example#rina', 'https://notes.example#budi'],
])('somebody who signs in over it, %s', (_, me, them) => {
  /** Everything of the recorder that is on the screen or read out. */
  const seen = async (window: Window): Promise<string> => {
    const { RecorderBar } = await import('./RecorderBar')
    const { container, unmount } = render(<RecorderBar />)
    const text = container.textContent ?? ''
    unmount()
    return [text, ...toasts(window), window.store().dialog?.title ?? ''].join('')
  }

  it('ends it at once, though the one before is signed out only after that, and is told nothing', async () => {
    const vault = await newVault(me, 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    await window.store().openVault(await newVault(them, 'remote'))
    // Or the first words of the next one would be in it.
    expect(window.isRecording()).toBe(false)
    expect(await seen(window)).toBe('')
    outside.signedOut.add(vault)
    vi.advanceTimersByTime(1000)
    await settle()
    expect(await seen(window)).toBe('')
    expect(window.waiting()).toEqual([])
    expect(stored.meta.size).toBe(1)
    await window.store().openVault(Object.assign(Object.create(vault) as VaultAdapter, {}))
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one')
  })

  it('does not see what was said to the one before, a moment later', async () => {
    const vault = await newVault(me, 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    outside.signedOut.add(vault)
    vi.advanceTimersByTime(1000)
    await settle()
    expect(await seen(window)).toContain('The recording was stopped')
    await window.store().openVault(await newVault(them, 'remote'))
    expect(await seen(window)).toBe('')
  })

  it('is not offered the sound that is only in memory, and the one before gets it later', async () => {
    storageFails = 'broken'
    const vault = await newVault(me, 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    await window.store().openVault(await newVault(them, 'remote'))
    await settle()
    expect(await seen(window)).toBe('')
    await window.store().openVault(Object.assign(Object.create(vault) as VaultAdapter, {}))
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('one')
  })

  it('finds nothing after a reload', async () => {
    const vault = await newVault(me, 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    leave()
    const next = await openWindow(await newVault(them, 'remote'))
    expect(next.waiting()).toEqual([])
    expect(await seen(next)).toBe('')
    leave()
    expect((await openWindow(vault)).waiting()).toEqual(['cut'])
  })
})

describe('a second window', () => {
  it('does not offer what the first one records', async () => {
    const vault = await newVault()
    const first = await openWindow(vault)
    await first.record()
    await speak('one')
    const second = await openWindow(vault)
    expect(second.waiting()).toEqual([])
    await second.look()
    expect(second.waiting()).toEqual([])
    // The first is gone.
    held.clear()
    await second.look()
    expect(second.waiting()).toEqual(['cut'])
  })

  it('knows by its last sign of life, without locks', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
    const vault = await newVault()
    const first = await openWindow(vault)
    await first.record()
    await speak('one')
    first.pause()
    // It pauses for long, and says that it is alive.
    vi.advanceTimersByTime(60_000)
    await settle()
    const second = await openWindow(vault)
    expect(second.waiting()).toEqual([])
    const now = Date.now()
    leave()
    vi.setSystemTime(now + 31_000)
    const third = await openWindow(vault)
    expect(third.waiting()).toEqual(['cut'])
  })

  it('does not save it as well', async () => {
    const vault = await newVault()
    const first = await openWindow(vault)
    vault.writeBinary = () => Promise.reject(new Error('The server is away.'))
    await first.record()
    await speak('one')
    await first.end()
    await settle()
    delete (vault as Partial<VaultAdapter>).writeBinary
    const second = await openWindow(vault)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    // The first still shows it, and presses.
    expect(first.waiting()).toEqual(['failed'])
    await first.keep(first.useRecorder.getState().waiting[0]!.id)
    await settle()
    expect(await filesOf(vault)).toHaveLength(1)
    expect([first.waiting(), second.waiting()]).toEqual([[], []])
    expect((await vault.read('Home.md')).split(EMBED)).toHaveLength(2)
  })
})

describe('a long one', () => {
  it('goes on in a second file before the server would refuse the first', async () => {
    const vault = await newVault('Notes', 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    // Fifty minutes at once, as far as the count goes.
    const recorder = recorders[0]!
    vi.advanceTimersByTime(50 * 60_000)
    const blob = new Blob(['two'])
    Object.defineProperty(blob, 'size', { value: 31 * 1024 * 1024 })
    recorder.dispatchEvent(Object.assign(new Event('dataavailable'), { data: blob }))
    await settle()
    expect(recorders).toHaveLength(2)
    expect(window.isRecording()).toBe(true)
    expect(track.stop).not.toHaveBeenCalled()
    await settle()
    expect(await textOf(vault, (await filesOf(vault))[0]!)).toBe('onetwo')

    await speak('three')
    expect(window.progress()!.total).toBe(50 * 60_000 + 10_000)
    await window.end()
    await settle()
    const files = await filesOf(vault)
    expect(files).toHaveLength(2)
    expect(await Promise.all(files.map((file) => textOf(vault, file)))).toEqual(['onetwo', 'three'])
    expect((await vault.read('Home.md')).match(/(?<=!\[\[)Recording.*webm/g)).toEqual([...files].sort().map((file) => file.split('/').at(-1)))
  })

  it('stands in the note in the order it was spoken, also when the first file takes longer to arrive', async () => {
    const vault = await newVault('Notes', 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    let arrive = (): void => {}
    const write = vault.writeBinary.bind(vault)
    vault.writeBinary = async (...args) => {
      delete (vault as Partial<VaultAdapter>).writeBinary
      await new Promise<void>((resolve) => (arrive = resolve))
      await write(...args)
    }
    vi.advanceTimersByTime(60_000)
    const blob = new Blob(['two'])
    Object.defineProperty(blob, 'size', { value: 32 * 1024 * 1024 - 400 * 1024 })
    recorders[0]!.dispatchEvent(Object.assign(new Event('dataavailable'), { data: blob }))
    await settle()
    await speak('three')
    const ending = window.end()
    await settle()
    expect(await vault.read('Home.md')).toBe('# Home\n')
    arrive()
    await ending
    await settle()
    const [first, second] = (await vault.read('Home.md')).match(/(?<=!\[\[)Recording.*webm/g)!
    expect([await textOf(vault, `attachments/${first}`), await textOf(vault, `attachments/${second}`)]).toEqual(['onetwo', 'three'])
  })

  it('that is stopped in the pause in which the first file became full says nothing of an empty one', async () => {
    const vault = await newVault('Notes', 'remote')
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    const rest = new Blob(['two'])
    Object.defineProperty(rest, 'size', { value: 32 * 1024 * 1024 - 400 * 1024 })
    // What there is comes at the pause.
    recorders[0]!.requestData = function () {
      this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: rest }))
      this.requestData = FakeRecorder.prototype.requestData
    }
    window.pause()
    await settle()
    expect(recorders).toHaveLength(2)
    expect(recorders[1]!.state).toBe('paused')
    await window.end()
    await settle()
    expect((await filesOf(vault)).length).toBe(1)
    expect((await vault.read('Home.md')).match(/!\[\[Recording/g)).toHaveLength(1)
    expect(toasts(window)).not.toContain('Nothing was recorded.')
    expect([stored.files.size, stored.meta.size, held.size]).toEqual([0, 0, 0])
  })

  it('stops after four hours, and is kept', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one', 4 * 3600)
    await settle()
    expect(window.isRecording()).toBe(false)
    expect(toasts(window)).toContain('The recording was stopped after 4 hours, and kept.')
    expect(await filesOf(vault)).toHaveLength(1)
  })

  it('is kept when the microphone is taken away', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    await window.record()
    await speak('one')
    recorders[0]!.stop()
    await settle()
    expect(window.isRecording()).toBe(false)
    expect(toasts(window)).toContain('The microphone stopped. What was recorded is kept.')
    expect(await filesOf(vault)).toHaveLength(1)
  })
})

describe('the bar', () => {
  it('says what runs, and the names of its buttons do not change by themselves', async () => {
    const vault = await newVault()
    const window = await openWindow(vault)
    unwatch()
    const { RecorderBar } = await import('./RecorderBar')
    render(<RecorderBar />)
    expect(screen.queryByRole('region')).toBeNull()
    await act(() => window.record())
    await act(async () => void vi.advanceTimersByTime(42_000))
    const clock = document.querySelector('.recorder-clock')!
    expect([clock.textContent, clock.getAttribute('aria-hidden')]).toEqual(['00:42', 'true'])
    const stop = screen.getByRole('button', { name: 'Stop and keep' })
    fireEvent.focus(stop)
    expect(stop.getAttribute('aria-label')).toBe('Stop and keep, 42 seconds')
    await act(async () => void vi.advanceTimersByTime(5000))
    expect(stop.getAttribute('aria-label')).toBe('Stop and keep, 42 seconds')
    expect(screen.getByRole('status').textContent).toBe('Recording started')

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(screen.getByText('Paused')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(screen.getByRole('button', { name: /^Stop and keep/ }))
    await act(async () => {})
    expect(screen.getByRole('status').textContent).toBe('Recording stopped, 47 seconds')
    await settle()
  })
})
