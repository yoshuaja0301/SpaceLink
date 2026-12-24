/** Search by meaning in the app: under the search, under the backlinks, and in the settings. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { MeaningHit, MeaningState, VaultMeaning } from '../types'
import { openAppLink } from './appLinks'
import { BacklinksPanel } from './BacklinksPanel'
import { DialogHost } from './DialogHost'
import { SearchPanel } from './SearchPanel'
import { SettingsModal } from './SettingsModal'
import { askedBy, askState, asWords, passageIn, plainWords } from './useMeaning'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

const READY: MeaningState = { state: 'ready', bytes: 75_647_888, from: 'huggingface.co', licence: 'MIT', mayChange: true, indexed: 5, total: 5 }
const GARAGE = '# Garage\n\nOpen till five.\n\nBengkel Pak Harto, ganti oli dan rem.\n'
const FILES: Record<string, string> = {
  'Car/Garage.md': GARAGE,
  'Tax.md': '# Tax\n\nThe vehicle papers.\n',
  'Home.md': '# Home\n\nSee [[Tax]].\n',
  'Keys.md': '# Keys\n\nUnder the mat.\n',
  'Trip.md': '# Trip\n\nThe car broke down.\n',
}

type Answer = { hits: MeaningHit[]; complete: boolean }
interface Asked<Of> {
  of: Of
  limit: number
  signal: AbortSignal
  answer(answer: Partial<Answer>): Promise<void>
  fail(): Promise<void>
}

/** A server that answers when the test says so. */
function fakeMeaning(first: MeaningState | null) {
  const searches: Asked<string>[] = []
  const related: Asked<string>[] = []
  const later = (list: Asked<string>[]) => (of: string, limit: number, signal?: AbortSignal) =>
    new Promise<Answer>((done, fail) => {
      list.push({
        of,
        limit,
        signal: signal!,
        answer: ({ hits = [], complete = true }) => act(async () => done({ hits, complete })),
        fail: () => act(async () => fail(new Error('Could not reach http://notes.test.'))),
      })
    })
  const server = {
    says: first,
    /** Set to keep the answers to `state` back. */
    held: null as Promise<void> | null,
    away: false,
    searches,
    related,
    /** Who wants to hear that the server is back. */
    waiting: new Set<() => void>(),
    comeBack: () => act(async () => {
      server.away = false
      for (const tell of server.waiting) tell()
    }),
    versions: new Map(Object.entries(FILES).map(([path, text]) => [text, `h ${path}`])),
  }
  const meaning = {
    state: vi.fn(async () => {
      const now = server.says
      await server.held
      if (server.away) throw new Error('Could not reach http://notes.test.')
      return now
    }),
    turn: vi.fn(async (_on: boolean): Promise<MeaningState> => server.says!),
    search: vi.fn(later(searches)),
    related: vi.fn(later(related)),
    holds: (text: string, hash: string) => server.versions.get(text) === hash,
    watch: (tell: () => void) => {
      server.waiting.add(tell)
      return () => void server.waiting.delete(tell)
    },
  } satisfies VaultMeaning
  return { server, meaning }
}

async function open(state: MeaningState | null = READY, files = FILES) {
  const fake = fakeMeaning(state)
  await store().openVault(Object.assign(createMemoryVault(files), { meaning: fake.meaning }))
  useAppStore.setState({ toasts: [], sidebarPanel: 'search' })
  return fake
}

/** In steps: React draws what changed only at the end of each `act`. */
async function pass(ms: number): Promise<void> {
  const step = ms > 1000 ? 50 : 10
  for (let left = ms; left >= 0; left -= step) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(step, left))))
}
const type = (text: string): void => void fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: text } })
const section = (): HTMLElement | null => screen.queryByRole('region', { name: 'Close in meaning' })
const rows = (): string[] => [...document.querySelectorAll('.meaning-hit .search-result-name')].map((name) => name.textContent!)
const status = (): string => screen.getAllByRole('status')[0]!.textContent!
const chosen = (): string | undefined => document.querySelector('[aria-current="true"]')?.textContent ?? undefined
const key = (name: string, init = {}): void => void fireEvent.keyDown(screen.getByLabelText('Search notes'), { key: name, ...init })
const hit = (path: string, score = 0.6, line?: number): MeaningHit => ({ path, score, hash: `h ${path}`, ...(line ? { line } : {}) })

beforeAll(async () => {
  await import('./meaningParts')
  await import('./findingParts')
})
beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS, searchQuery: '' }, true)
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The panel, with `query` typed and the server asked. */
async function searched(query: string, state?: MeaningState | null, files?: Record<string, string>) {
  const fake = await open(state, files)
  render(<SearchPanel />)
  type(query)
  await pass(300)
  return fake
}

describe('what is asked', () => {
  it('is plain words of three letters or more, and nothing else', () => {
    expect(plainWords('  broken   car ')).toBe('broken car')
    expect(plainWords('mobil - rusak')).toBe('mobil - rusak')
    expect(plainWords('車が故障')).toBe('車が故障')
    for (const query of ['', ' ', 'ca', '😀😀', 'tag:car', 'tag: car', '#car', 'path:Car', 'file:x y', '"broken car"', 'broken "car', '-broken car', 'car -tax', '[status]', '[status car', '[status:open] car', '/car/', '/(/ car', 'car /(/']) {
      expect(plainWords(query), query).toBeNull()
    }
  })

  it('is asked once the typing has rested, and what is on its way then is cut off', async () => {
    const { server, meaning } = await open()
    render(<SearchPanel />)
    type('ca')
    await pass(1000)
    type('car')
    await pass(200)
    // Letter after letter: `car` is not what they search for.
    for (const more of ['car bbbb', 'car bbb', 'car bb', 'car b']) {
      type(more)
      await pass(100)
    }
    await pass(190)
    expect(server.searches).toHaveLength(0)
    await pass(10)
    expect(server.searches.map(({ of }) => of)).toEqual(['car b'])
    type('car br')
    await pass(300)
    expect(server.searches[0]!.signal.aborted).toBe(true)
    expect(server.searches[1]!.of).toBe('car br')
    // A space more is the same question.
    type('car br ')
    await pass(500)
    expect(server.searches).toHaveLength(2)
    expect(meaning.state).toHaveBeenCalledTimes(1)
  })

  it('is not asked while it is off, by whoever may not turn it on nothing is said', async () => {
    const { server } = await searched('vehicle broken', { ...READY, state: 'off', mayChange: false })
    await pass(2000)
    expect(server.searches).toHaveLength(0)
    expect(screen.queryByText(/Search by meaning/)).toBeNull()
    expect(screen.getByText('No notes match that query.')).toBeTruthy()
  })

  it('changes nothing for a vault without it, or a server that says it does not know it', async () => {
    const { server } = await searched('broken vehicle', null)
    await pass(2000)
    expect(server.searches).toHaveLength(0)
    const drawn = document.querySelector('.search-panel')!.innerHTML.replace(/[\d.]+ ms/, '')
    cleanup()
    await store().openVault(createMemoryVault(FILES))
    useAppStore.setState({ searchQuery: '' })
    render(<SearchPanel />)
    type('broken vehicle')
    await pass(300)
    expect(document.querySelector('.search-panel')!.innerHTML.replace(/[\d.]+ ms/, '')).toBe(drawn)
  })
})

describe('Close in meaning', () => {
  it('comes under the notes with the words, without those, and says how many', async () => {
    const { server } = await searched('car')
    const before = status()
    expect(before).toMatch(/^2 notes · 1 match /)
    await server.searches[0]!.answer({ hits: [hit('Trip.md', 0.9), hit('Car/Garage.md', 0.8, 5), hit('Tax.md', 0.6, 3), hit('Keys.md', 0.249, 3)] })
    // `Car/Garage.md` has the word in its path. The last is too far away.
    expect(rows()).toEqual(['Tax'])
    expect(status()).toBe(`${before}, 1 close in meaning`)
    expect(within(section()!).getByText('The vehicle papers.')).toBeTruthy()
  })

  it('takes the place of the empty state, and a note can still be made', async () => {
    const { server } = await searched('workshop repair')
    expect(screen.getByText('No notes match that query.')).toBeTruthy()
    await server.searches[0]!.answer({ hits: [hit('Car/Garage.md', 0.5, 5)] })
    expect(screen.queryByText('No notes match that query.')).toBeNull()
    expect(status()).toBe('No notes with these words, 1 close in meaning')
    const create = screen.getByRole('button', { name: 'Create note named “workshop repair”' })
    expect(section()!.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('leaves it at "No notes match that query." when nothing is close', async () => {
    const { server } = await searched('workshop repair')
    await server.searches[0]!.answer({ hits: [hit('Car/Garage.md', 0.2, 5)] })
    expect(section()).toBeNull()
    expect(screen.getByText('No notes match that query.')).toBeTruthy()
    expect(status()).toMatch(/^0 notes/)
  })

  it('shows eight at most, and asks for enough to find them beside what the words found', async () => {
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, at) => [`N${at}.md`, at < 30 ? 'one word\n' : 'other\n']))
    const { server } = await searched('one word', READY, files)
    expect(server.searches[0]!.limit).toBe(46)
    await server.searches[0]!.answer({ hits: Object.keys(files).map((path) => ({ path, score: 0.7 })) })
    expect(rows()).toEqual(['N30', 'N31', 'N32', 'N33', 'N34', 'N35', 'N36', 'N37'])
  })

  it('never names a note this app does not hold, and drops one that is hidden or gone meanwhile', async () => {
    const { server } = await searched('workshop repair')
    await server.searches[0]!.answer({ hits: [hit('Secret/Plan.md', 0.9, 1), hit('Tax.md', 0.6, 3), hit('Keys.md', 0.5, 3)] })
    expect(rows()).toEqual(['Tax', 'Keys'])
    expect(document.body.innerHTML).not.toContain('Secret')
    expect(status()).toContain('2 close in meaning')
    const notes = new Map(store().notes)
    notes.delete('Tax.md')
    act(() => useAppStore.setState({ notes }))
    await pass(120)
    expect(rows()).toEqual(['Keys'])
  })

  it('forgets an answer from before the rules changed, and asks again', async () => {
    const { server } = await searched('workshop repair')
    act(() => useAppStore.setState((state) => ({ accessEpoch: state.accessEpoch + 1 })))
    await server.searches[0]!.answer({ hits: [hit('Tax.md')] })
    expect(section()).toBeNull()
    await pass(180)
    await server.searches[1]!.answer({ hits: [hit('Keys.md')] })
    expect(rows()).toEqual(['Keys'])
    act(() => useAppStore.setState((state) => ({ accessEpoch: state.accessEpoch + 1 })))
    expect(section()).toBeNull()
  })

  it('never shows an answer to another question, nor one of another vault', async () => {
    const { server } = await searched('workshop repair')
    type('papers of the house')
    await pass(300)
    await server.searches[1]!.answer({ hits: [hit('Tax.md', 0.6, 3)] })
    await server.searches[0]!.answer({ hits: [hit('Keys.md', 0.9, 3)] })
    expect(rows()).toEqual(['Tax'])
    // Typed on: what is there belongs to the words from before.
    type('papers of the garage')
    await pass(120)
    expect(section()).toBeNull()
    await pass(180)
    await server.searches[2]!.answer({ hits: [hit('Tax.md', 0.6, 3)] })
    expect(rows()).toEqual(['Tax'])
    let next!: Awaited<ReturnType<typeof open>>
    const words = store().searchQuery
    await act(async () => {
      next = await open()
      useAppStore.setState({ searchQuery: words })
    })
    expect(section()).toBeNull()
    await pass(300)
    await next.server.searches[0]!.answer({ hits: [hit('Keys.md', 0.6, 3)] })
    expect(rows()).toEqual(['Keys'])
  })

  it('says nothing when the server is out of reach, and tries again with the next words', async () => {
    const { server, meaning } = await searched('workshop repair')
    server.away = true
    await server.searches[0]!.fail()
    await pass(3000)
    expect(section()).toBeNull()
    expect(store().toasts).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(meaning.state).toHaveBeenCalledTimes(2)
    server.away = false
    type('workshop repairs')
    await pass(300)
    await server.searches[1]!.answer({ hits: [hit('Tax.md')] })
    expect(rows()).toEqual(['Tax'])
  })

  it('asks the same words again once the server is back, and only those that were not answered', async () => {
    const { server, meaning } = await searched('broken car')
    await server.searches[0]!.answer({ hits: [hit('Tax.md')] })
    await server.comeBack()
    await pass(1000)
    expect(meaning.search).toHaveBeenCalledTimes(1)

    server.away = true
    type('front door')
    await pass(300)
    await server.searches[1]!.fail()
    await pass(60_000)
    expect(meaning.search).toHaveBeenCalledTimes(2)
    await server.comeBack()
    await pass(300)
    await server.searches[2]!.answer({ hits: [hit('Keys.md')] })
    expect(rows()).toEqual(['Keys'])
    cleanup()
    expect(server.waiting.size).toBe(0)
  })

  it('hears of a server that was not there when the words were typed', async () => {
    const { server } = await open()
    server.away = true
    render(<SearchPanel />)
    type('broken car')
    await pass(300)
    expect(server.searches).toHaveLength(0)
    await server.comeBack()
    await pass(300)
    await server.searches[0]!.answer({ hits: [hit('Tax.md')] })
    expect(rows()).toEqual(['Tax'])
  })

  it('says that some may be missing while the notes are still being read, and asks again a few times', async () => {
    const { server } = await searched('workshop repair', { ...READY, state: 'building' })
    await server.searches[0]!.answer({ complete: false })
    const missing = 'Still reading your notes, so some may be missing.'
    expect(screen.getByText(missing)).toBeTruthy()
    expect(screen.getByText('No notes match that query.')).toBeTruthy()
    await pass(2000)
    await server.searches[1]!.answer({ hits: [hit('Tax.md')], complete: false })
    expect(screen.getByText(missing)).toBeTruthy()
    await pass(4000)
    await server.searches[2]!.answer({ hits: [hit('Tax.md'), hit('Keys.md')] })
    expect(rows()).toEqual(['Tax', 'Keys'])
    expect(screen.queryByText(missing)).toBeNull()
    await pass(60_000)
    expect(server.searches).toHaveLength(3)
  })

  it('does not ask for ever when some never get in', async () => {
    const { server } = await searched('workshop repair')
    for (let at = 0; at < 6; at += 1) {
      await server.searches[at]!.answer({ hits: [hit('Tax.md')], complete: false })
      await pass(60_000)
    }
    expect(server.searches).toHaveLength(6)
    expect(rows()).toEqual(['Tax'])
  })
})

describe('a search with `meaning:` in it', () => {
  const said = (): string => screen.getAllByRole('status').map((one) => one.textContent).join(' ')
  const button = (name: string): HTMLElement | null => screen.queryByRole('button', { name })

  it('asks for what is behind it, and has one list with all that is close', async () => {
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`N${at}.md`, 'Something.\n']))
    const { server } = await searched('meaning:"broken car"', READY, files)
    expect(server.searches.map(({ of, limit }) => [of, limit])).toEqual([['broken car', 200]])
    await server.searches[0]!.answer({ hits: Object.keys(files).map((path) => ({ path, score: 0.7 })) })
    expect(rows()).toHaveLength(12)
    expect(status()).toBe('12 close in meaning')
    expect(document.querySelectorAll('.search-result-name')).toHaveLength(12)
    expect(button('Bookmark this search by meaning')).toBeNull()
  })

  it('goes by the other parts as well', async () => {
    const { server } = await searched('path:Car meaning:"broken vehicle" -draft')
    expect(server.searches.map(({ of }) => of)).toEqual(['broken vehicle'])
    await server.searches[0]!.answer({ hits: [hit('Trip.md', 0.9), hit('Car/Garage.md', 0.8, 5), hit('Tax.md', 0.6, 3)] })
    expect(rows()).toEqual(['Garage'])
  })

  it('asks for any words, short ones and other languages too, and does not ask for none', async () => {
    expect(askedBy('meaning:"mobil rusak"')).toBe('mobil rusak')
    expect(askedBy('meaning:車')).toBe('車')
    expect(askedBy('meaning:')).toBeNull()
    const { server } = await searched('meaning:')
    expect(server.searches).toHaveLength(0)
    expect(document.querySelector('.meaning-none')).toBeNull()
  })

  it('says so when nothing is close', async () => {
    const { server } = await searched('meaning:"broken car"')
    expect(screen.queryByText(/^No notes/)).toBeNull()
    await server.searches[0]!.answer({ hits: [hit('Tax.md', 0.1)] })
    expect(screen.getByText('No notes are close to this in meaning.')).toBeTruthy()
  })

  it('says that it is off, and offers the settings and the words', async () => {
    const { server } = await searched('tag:x meaning:"broken car"', { ...READY, state: 'off' })
    expect(said()).toContain('This search goes by meaning, which is off. Turn it on in Settings, or search for the words.')
    expect(server.searches).toHaveLength(0)
    const opened = vi.fn()
    window.addEventListener('spacelink:open-settings', opened)
    fireEvent.click(button('Open settings')!)
    window.removeEventListener('spacelink:open-settings', opened)
    expect(opened).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Search for the words')!)
    expect(store().searchQuery).toBe('tag:x broken car')
  })

  it('does not send somebody to the settings who cannot turn it on there', async () => {
    await searched('meaning:"broken car"', { ...READY, state: 'off', mayChange: false })
    expect(said()).toContain('which is off here. You can search for the words.')
    expect(button('Open settings')).toBeNull()
    cleanup()
    // Nor in a vault without it.
    await store().openVault(createMemoryVault(FILES))
    useAppStore.setState({ searchQuery: '' })
    render(<SearchPanel />)
    type('meaning:"broken car"')
    await pass(300)
    expect(said()).toContain('which is off here.')
    expect(button('Search for the words')).toBeTruthy()
  })

  it('says that the server cannot be reached, and finds once it is back', async () => {
    const { server } = await open()
    server.away = true
    render(<SearchPanel />)
    type('meaning:"broken car"')
    await pass(300)
    const away = 'This search needs the server, which cannot be reached now.'
    expect(said()).toContain(away)
    await server.comeBack()
    await pass(300)
    expect(said()).not.toContain(away)
    server.away = true
    await server.searches[0]!.fail()
    expect(said()).toContain(away)
  })

  it('says when it is being made ready or does not work', async () => {
    await searched('meaning:"broken car"', { ...READY, state: 'downloading' })
    expect(said()).toContain('still being made ready')
    cleanup()
    useAppStore.setState({ searchQuery: '' })
    await searched('meaning:"broken car"', { ...READY, state: 'failed' })
    expect(said()).toContain('does not work now')
  })

  it('becomes a search for the words, with quotes where they are needed', () => {
    expect(asWords('path:Car meaning:"broken car" -draft')).toBe('path:Car broken car -draft')
    expect(asWords('meaning:car')).toBe('car')
    expect(asWords('meaning:"tag:car and more"')).toBe('"tag:car and more"')
    expect(asWords('-x Meaning:"broken car')).toBe('-x broken car')
    // One inside something else is not the one that counts, and stays.
    expect(asWords('"the meaning:of life" meaning:car')).toBe('"the meaning:of life" car')
    expect(asWords('/a meaning:b/ meaning:car')).toBe('/a meaning:b/ car')
    expect(asWords('[status:"a meaning:b"] meaning:car')).toBe('[status:"a meaning:b"] car')
    expect(asWords('path:"a meaning:b" meaning:car')).toBe('path:"a meaning:b" car')
    expect(asWords('meaning:"" meaning:car')).toBe('meaning:"" car')
  })

  it('is bookmarked from the list of a search for words', async () => {
    const { server } = await searched('broken vehicle')
    expect(button('Bookmark this search by meaning')).toBeNull()
    await server.searches[0]!.answer({ hits: [hit('Tax.md', 0.6, 3)] })
    fireEvent.click(button('Bookmark this search by meaning')!)
    await pass(100)
    const link = /\]\((.*)\)/.exec(store().notes.get('Bookmarks.md')!.content)![1]!
    // Opened later, it asks for the same.
    type('')
    act(() => void openAppLink(link))
    await pass(300)
    expect(store().searchQuery).toBe('meaning:"broken vehicle"')
    expect(server.searches.at(-1)!.of).toBe('broken vehicle')
  })
})

describe('the place in a note', () => {
  const LINE = 'Bengkel Pak Harto, ganti oli dan rem.'
  const find = async () => {
    const fake = await searched('workshop repair')
    await fake.server.searches[0]!.answer({ hits: [hit('Car/Garage.md', 0.6, 5)] })
    return fake
  }
  const edit = async (text: string): Promise<void> => {
    act(() => store().setNoteContent('Car/Garage.md', text))
    await pass(120)
  }

  it('is opened by a click and in a new tab with the usual key', async () => {
    const lines: unknown[] = []
    const heard = (event: Event): void => void lines.push((event as CustomEvent).detail)
    window.addEventListener('spacelink:reveal-line', heard)
    await find()
    fireEvent.click(screen.getByText(LINE))
    expect(store().activeTab()?.path).toBe('Car/Garage.md')
    expect(lines[0]).toEqual({ path: 'Car/Garage.md', line: 4 })
    act(() => store().openPath('Keys.md'))
    const before = store().activePane().tabs.length
    fireEvent.click(screen.getByText(LINE), { ctrlKey: true })
    expect(store().activePane().tabs.length).toBe(before + 1)
    window.removeEventListener('spacelink:reveal-line', heard)
  })

  it('follows its text when the note is edited, and is let go when that is gone', async () => {
    await find()
    await edit(GARAGE.replace('# Garage\n', '# Garage\n\nOne more line.\n'))
    expect(screen.getByTitle('Car/Garage.md, line 7')).toBeTruthy()
    await edit(GARAGE.replace(LINE, 'Bengkel lain.'))
    expect(screen.queryByText(LINE)).toBeNull()
    expect(screen.queryByText('Bengkel lain.')).toBeNull()
    expect(rows()).toEqual(['Garage'])
    fireEvent.click(document.querySelector('.meaning-hit')!)
    expect(store().activeTab()?.path).toBe('Car/Garage.md')
  })

  it('is not guessed in another version than the server read, and is there once that has come', async () => {
    const { server } = await searched('workshop repair')
    await server.searches[0]!.answer({ hits: [{ path: 'Car/Garage.md', score: 0.6, line: 1, hash: 'later' }, { path: 'Tax.md', score: 0.5, line: 40, hash: 'h Tax.md' }] })
    expect(rows()).toEqual(['Garage', 'Tax'])
    expect(document.querySelector('.meaning-hit-line')).toBeNull()
    server.versions.set('New words.\n', 'later')
    await edit('New words.\n')
    expect(screen.getByText('New words.')).toBeTruthy()
  })

  it('is found on the nearest line that says the same', () => {
    expect(passageIn('a\nb\na\nc\na', { line: 4, text: 'a' })).toEqual({ line: 3, text: 'a' })
    expect(passageIn('x\na', { line: 1, text: 'a' })).toEqual({ line: 2, text: 'a' })
    expect(passageIn('x', { line: 1, text: 'a' })).toBeNull()
  })

  it('is cut to 200 characters, and no character in half', async () => {
    const long = `- ${'😀'.repeat(400)}`
    const { server } = await searched('workshop repair', READY, { 'Long.md': long })
    await server.searches[0]!.answer({ hits: [{ path: 'Long.md', score: 0.6, line: 1 }] })
    const text = document.querySelector('.meaning-hit-line')!.textContent!
    expect([...text]).toHaveLength(201)
    expect(text.endsWith('😀…')).toBe(true)
  })
})

describe('the keys', () => {
  it('go through both lists, and Enter opens the note at its place', async () => {
    const { server } = await searched('car')
    await server.searches[0]!.answer({ hits: [hit('Tax.md', 0.6, 3), hit('Keys.md', 0.5)] })
    const total = document.querySelectorAll('.search-result-title, .search-match, .meaning-hit').length
    for (let at = 0; at < total + 3; at += 1) key('ArrowDown')
    expect(chosen()).toBe('KeysKeys.md')
    key('ArrowUp')
    expect(chosen()).toBe('TaxTax.mdThe vehicle papers.')
    const lines: unknown[] = []
    const heard = (event: Event): void => void lines.push((event as CustomEvent).detail)
    window.addEventListener('spacelink:reveal-line', heard)
    key('Enter')
    window.removeEventListener('spacelink:reveal-line', heard)
    expect(store().activeTab()?.path).toBe('Tax.md')
    expect(lines[0]).toEqual({ path: 'Tax.md', line: 2 })
    key('Escape')
    expect(store().searchQuery).toBe('')
  })

  it('stay on the row they are on when an answer comes late, or once more in another order', async () => {
    const { server } = await searched('car')
    key('ArrowDown')
    const before = chosen()
    await server.searches[0]!.answer({ hits: [hit('Tax.md', 0.6, 3)], complete: false })
    expect(chosen()).toBe(before)
    for (let at = 0; at < 9; at += 1) key('ArrowDown')
    expect(chosen()).toContain('Tax')
    await pass(2000)
    await server.searches[1]!.answer({ hits: [hit('Keys.md', 0.9), hit('Tax.md', 0.6, 3)] })
    expect(rows()).toEqual(['Keys', 'Tax'])
    expect(chosen()).toContain('Tax')
  })

  it('do not open a row that is not there any more', async () => {
    const { server } = await searched('workshop repair')
    await server.searches[0]!.answer({ hits: [hit('Tax.md')] })
    type('nothing like it')
    await pass(120)
    key('Enter')
    expect(store().activeTab()?.path).toBe('Home.md')
  })
})

describe('Related notes', () => {
  const panel = () => screen.queryByRole('button', { name: /^Related notes/ })
  const names = (): string[] => [...document.querySelectorAll('.meaning-related .nav-item-title')].map((name) => name.textContent!)
  const show = async (state?: MeaningState | null, path = 'Home.md') => {
    const fake = await open(state)
    const view = render(<BacklinksPanel path={path} />)
    await pass(0)
    return { ...fake, view }
  }

  it('are the closest notes that are not linked either way', async () => {
    const { server } = await show()
    expect(server.related).toHaveLength(0)
    await pass(500)
    expect(server.related[0]!.of).toBe('Home.md')
    expect(screen.getByText('Looking for notes close to this one…')).toBeTruthy()
    await server.related[0]!.answer({ hits: [hit('Tax.md', 0.9), hit('Car/Garage.md', 0.5), hit('Hidden.md', 0.4), hit('Keys.md', 0.3), hit('Trip.md', 0.29)] })
    expect(names()).toEqual(['Garage Car', 'Keys'])
    expect(panel()!.textContent).toBe('Related notes2')
    expect(document.body.innerHTML).not.toContain('Hidden')
    cleanup()
    // From the other side of the link as well.
    render(<BacklinksPanel path="Tax.md" />)
    await pass(500)
    await server.related[1]!.answer({ hits: [hit('Home.md', 0.9), hit('Keys.md', 0.5)] })
    expect(names()).toEqual(['Keys'])
  })

  it('open, in a new tab as well, and give a link without touching the note', async () => {
    const copied = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: copied } }))
    const { server } = await show()
    await pass(500)
    await server.related[0]!.answer({ hits: [hit('Car/Garage.md', 0.5)] })
    fireEvent.click(screen.getByRole('button', { name: 'Copy a link to Garage' }))
    await pass(0)
    expect(copied).toHaveBeenCalledWith('[[Garage]]')
    expect(store().toasts.map((toast) => toast.message)).toEqual(['Link copied.'])
    expect(store().notes.get('Home.md')!.content).toBe(FILES['Home.md'])
    fireEvent.click(screen.getByTitle('Car/Garage.md'))
    expect(store().activeTab()?.path).toBe('Car/Garage.md')
    vi.unstubAllGlobals()
  })

  it('are asked again 3 s after the note was saved, and stand until then', async () => {
    const { server } = await show()
    await pass(500)
    await server.related[0]!.answer({ hits: [hit('Keys.md', 0.5)] })
    act(() => store().setNoteContent('Home.md', '# Home\n\nThe garage.\n'))
    expect(store().dirty.has('Home.md')).toBe(true)
    await pass(DEFAULT_SETTINGS.autosaveDelay + 50)
    expect(store().dirty.has('Home.md')).toBe(false)
    expect(names()).toEqual(['Keys'])
    await pass(2900)
    expect(server.related).toHaveLength(1)
    await pass(150)
    expect(server.related).toHaveLength(2)
    expect(names()).toEqual(['Keys'])
    await server.related[1]!.answer({ hits: [hit('Car/Garage.md', 0.5)] })
    expect(names()).toEqual(['Garage Car'])
  })

  it('never belong to the note before', async () => {
    const { server, view } = await show()
    await pass(500)
    view.rerender(<BacklinksPanel path="Keys.md" />)
    await server.related[0]!.answer({ hits: [hit('Trip.md', 0.9)] })
    expect(names()).toEqual([])
    await pass(500)
    await server.related[1]!.answer({ hits: [hit('Tax.md', 0.9)] })
    expect(names()).toEqual(['Tax'])
    view.rerender(<BacklinksPanel path="Trip.md" />)
    expect(names()).toEqual([])
  })

  it('say when there are none, and not before the server knows', async () => {
    const { server } = await show({ ...READY, state: 'building' })
    await pass(500)
    await server.related[0]!.answer({ complete: false })
    expect(screen.queryByText('No other note is close to this one.')).toBeNull()
    expect(screen.getByText('Still reading your notes, so some may be missing.')).toBeTruthy()
    await pass(2000)
    await server.related[1]!.answer({})
    expect(screen.getByText('No other note is close to this one.')).toBeTruthy()
  })

  it('are not there while it is off, unknown or out of reach', async () => {
    for (const state of [null, { ...READY, state: 'off' as const }, { ...READY, state: 'failed' as const, error: 'x' }, { ...READY, state: 'downloading' as const }]) {
      const { server } = await show(state)
      await pass(2000)
      expect(panel()).toBeNull()
      expect(server.related).toHaveLength(0)
      cleanup()
    }
    const { server } = await show()
    await pass(500)
    await server.related[0]!.fail()
    expect(panel()).toBeNull()
    expect(store().toasts).toEqual([])
  })

  it('are not asked for while the section is closed, which can be opened again', async () => {
    const { server } = await show()
    fireEvent.click(panel()!)
    await pass(1000)
    expect(server.related).toHaveLength(0)
    cleanup()
    const next = await show()
    await pass(1000)
    expect(next.server.related).toHaveLength(0)
    fireEvent.click(panel()!)
    await pass(500)
    expect(next.server.related).toHaveLength(1)
  })
})

describe('the settings', () => {
  const region = (): HTMLElement => screen.getByRole('region', { name: 'Search by meaning' })
  const button = (name: string): HTMLElement => within(region()).getByRole('button', { name })
  const show = async (state: MeaningState | null) => {
    const fake = await open(state)
    render(
      <>
        <SettingsModal open onClose={() => {}} />
        <DialogHost />
      </>,
    )
    await pass(0)
    return fake
  }

  it('have no section for a vault without it', async () => {
    await store().openVault(createMemoryVault(FILES))
    render(<SettingsModal open onClose={() => {}} />)
    await pass(0)
    expect(screen.queryByRole('region', { name: 'Search by meaning' })).toBeNull()
  })

  it('say what it does and what is fetched before it is turned on, and follow it to the end', async () => {
    const { server, meaning } = await show({ ...READY, state: 'off', indexed: undefined, total: undefined })
    expect(region().textContent).toContain('Your server fetches a language model once: 76 MB from huggingface.co. After that it works without internet. Your notes and searches never leave your server.')
    await pass(5000)
    expect(meaning.state).toHaveBeenCalledTimes(1)
    server.says = { ...READY, state: 'downloading', received: 31_900_000 }
    const turnOn = button('Turn on')
    turnOn.focus()
    fireEvent.click(turnOn)
    await pass(0)
    expect(meaning.turn).toHaveBeenCalledWith(true)
    expect(region().textContent).toContain('Fetching the language model: 31 of 76 MB.')
    expect(within(region()).getByRole('progressbar')).toHaveProperty('value', 31_900_000)
    // The button that had the focus is the one that stops it.
    expect(document.activeElement).toBe(button('Stop'))
    server.says = { ...READY, state: 'building', indexed: 1200, total: 5120 }
    await pass(1000)
    expect(region().textContent).toContain('Reading your notes: 1,200 of 5,120.')
    server.says = { ...READY, indexed: 5120, total: 5120 }
    await pass(1000)
    expect(region().textContent).toContain('On. 5,120 notes can be found by meaning.')
    expect(within(region()).getByRole('status').textContent).toBe('Search by meaning is on.')
    const calls = meaning.state.mock.calls.length
    await pass(10_000)
    expect(meaning.state).toHaveBeenCalledTimes(calls)
  })

  it('ask before the model is deleted', async () => {
    const { server, meaning } = await show(READY)
    fireEvent.click(button('Turn off'))
    await pass(0)
    const dialog = screen.getByRole('dialog', { name: 'Turn off search by meaning?' })
    expect(dialog.textContent).toContain('The model (76 MB) is deleted from the server. Your notes are not touched.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await pass(0)
    expect(meaning.turn).not.toHaveBeenCalled()
    server.says = { ...READY, state: 'off' }
    fireEvent.click(button('Turn off'))
    await pass(0)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Turn off search by meaning?' })).getByRole('button', { name: 'Turn off' }))
    await pass(0)
    expect(meaning.turn).toHaveBeenCalledWith(false)
    expect(button('Turn on')).toBeTruthy()
  })

  it('are not fooled by an answer that was on its way when it was turned on', async () => {
    const { server, meaning } = await show({ ...READY, state: 'off' })
    let release!: () => void
    server.held = new Promise((done) => (release = done))
    void askState(meaning)
    server.says = { ...READY, state: 'downloading', received: 0 }
    fireEvent.click(button('Turn on'))
    await pass(0)
    expect(button('Stop')).toBeTruthy()
    server.held = null
    release()
    await pass(0)
    expect(button('Stop')).toBeTruthy()
  })

  it('say why it does not work, in the words of the server', async () => {
    const failed: MeaningState = { ...READY, state: 'failed', error: 'There is not enough room on the disk for the model (76 MB).' }
    const { meaning } = await show(failed)
    expect(region().textContent).toContain(failed.error)
    meaning.turn.mockRejectedValueOnce(new Error('The server is stopping. The change was not made; try again in a moment.'))
    fireEvent.click(button('Try again'))
    await pass(0)
    expect(meaning.turn).toHaveBeenCalledWith(true)
    expect(within(region()).getByRole('alert').textContent).toBe('The server is stopping. The change was not made; try again in a moment.')
  })

  it('have no button for anybody but the owner, and no numbers for whoever may not read every note', async () => {
    const guest = { ...READY, mayChange: false, indexed: undefined, total: undefined }
    await show({ ...guest, state: 'off' })
    expect(region().textContent).toContain('The owner of this server can turn it on.')
    expect(within(region()).queryByRole('button')).toBeNull()
    cleanup()
    await show(guest)
    expect(region().textContent).toContain('On. Your notes can be found by meaning.')
    cleanup()
    await show({ ...guest, state: 'building' })
    expect(region().textContent).toContain('Reading your notes.')
    expect(within(region()).queryByRole('button')).toBeNull()
  })

  it('say when the server does not answer, or does not know it', async () => {
    const fake = await open(READY)
    fake.server.away = true
    render(<SettingsModal open onClose={() => {}} />)
    await pass(0)
    expect(region().textContent).toContain('Your server did not answer.')
    cleanup()
    await show(null)
    expect(region().textContent).toContain('This server does not know search by meaning.')
  })

  it('are offered by a search without a result, and come straight to it', async () => {
    const { server } = await searched('workshop repair', { ...READY, state: 'off' })
    const opened = vi.fn()
    window.addEventListener('spacelink:open-settings', opened)
    fireEvent.click(screen.getByRole('button', { name: 'Turn on in Settings' }))
    window.removeEventListener('spacelink:open-settings', opened)
    expect(opened).toHaveBeenCalledTimes(1)
    render(<SettingsModal open onClose={() => {}} />)
    await pass(10)
    expect(document.activeElement).toBe(button('Turn on'))
    // Not where the words found something.
    type('car')
    await pass(300)
    expect(screen.queryByRole('button', { name: 'Turn on in Settings' })).toBeNull()
    expect(server.searches).toHaveLength(0)
  })
})
