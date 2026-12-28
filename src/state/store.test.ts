/// <reference types="node" />
/**
 * Tests for the central store — vault loading, autosave, the rename/link
 * rewrite, and the tab/pane invariants the whole workspace depends on.
 *
 * Node's types are pulled in for this file because a few tests run the store
 * against a real sync server, where what matters is which version each save
 * is checked against — something only the real adapter and server decide.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Blob as NodeBlob } from 'node:buffer'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { createSyncServer } from '../../server/index.mjs'

import type { Note, NotePath, Pane, VaultAdapter, VaultChange } from '../types'
import { buildIndex, resolveLinkTarget } from '../core/graph/index'
import { KINDS } from '../core/tabKinds'
import { createDemoVault } from '../core/vault/demoVault'
import { createMemoryVault } from '../core/vault/memoryVault'
import { createRemoteVault, RemoteConflict, RemoteDeleteConflict } from '../core/vault/remoteVault'
import type { AppState, ViewKind } from './store'
import { documentAt, openDocument, saveDocument, setDocumentText } from './documents'
import {
  DEFAULT_SETTINGS,
  LAST_VAULT_KEY,
  basename,
  clearRecentSearchesOfOpenVault,
  dirname,
  folderOfNewNotes,
  formatDate,
  joinPath,
  linksFollow,
  makeNote,
  rewriteLinksTo,
  sanitizeFileName,
  useAppStore,
} from './store'

/**
 * How often the store rebuilt the whole-vault index. Counted at the module
 * boundary because the point of the debounce is *how many* rebuilds happen,
 * not how long one takes — a wall-clock assertion would only be flaky.
 */
const indexBuilds = vi.hoisted(() => ({ count: 0, takes: () => {} }))

vi.mock('../core/graph/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/graph/index')>()
  return {
    ...actual,
    buildIndex: (notes: Map<NotePath, Note>) => {
      indexBuilds.count += 1
      indexBuilds.takes()
      return actual.buildIndex(notes)
    },
  }
})

const PRISTINE = useAppStore.getState()

const SEED: Record<NotePath, string> = {
  'Start Here.md': '# Start Here\n\nSee [[Concepts/Zettelkasten]] and [[Atomic Notes]].\n',
  'Concepts/Zettelkasten.md': '---\ntitle: Zettelkasten\naliases: [Slip-box]\ntags: [concept]\n---\n\nLinks to [[Atomic Notes]].\n',
  'Concepts/Atomic Notes.md': '# Atomic Notes\n\nBack to [[Zettelkasten]].\n',
  'Daily/2026-01-15.md': '# 2026-01-15\n\n- [ ] read [[Zettelkasten]]\n',
}

async function openSeededVault(seed: Record<NotePath, string> = SEED): Promise<void> {
  await useAppStore.getState().openVault(createMemoryVault({ ...seed }, { name: 'Test vault' }))
}

/**
 * Boot a *fresh* copy of the store module against the given persisted starred
 * value. State restored from `localStorage` is read at import time, so a store
 * that is already imported can never exercise it.
 */
async function bootStore(starred: string | null): Promise<AppState> {
  if (starred === null) localStorage.removeItem('spacelink.starred')
  else localStorage.setItem('spacelink.starred', starred)
  vi.resetModules()
  const fresh = await import('./store')
  return fresh.useAppStore.getState()
}

/** What a fresh copy of the store has starred once the seeded vault is opened in it, as after a reload. */
async function starredAfterReload(): Promise<NotePath[]> {
  vi.resetModules()
  const fresh = (await import('./store')).useAppStore
  await fresh.getState().openVault(createMemoryVault({ ...SEED }, { name: 'Test vault' }))
  return fresh.getState().starred
}

/** The pane the store considers active. */
function pane(): Pane {
  return useAppStore.getState().activePane()
}

beforeEach(() => {
  useAppStore.setState(
    {
      ...PRISTINE,
      notes: new Map(),
      attachments: [],
      dirty: new Set(),
      saving: new Set(),
      panes: PRISTINE.panes.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, kind: 'note', path: null })) })),
      recent: [],
      starred: [],
      toasts: [],
    },
    true,
  )
  vi.useRealTimers()
  localStorage.clear()
})

describe('path helpers', () => {
  it('splits and joins vault paths', () => {
    expect(basename('Concepts/Zettelkasten.md')).toBe('Zettelkasten')
    expect(basename('image.png')).toBe('image.png')
    expect(dirname('Concepts/Zettelkasten.md')).toBe('Concepts')
    expect(dirname('Start Here.md')).toBe('')
    expect(joinPath('', 'a.md')).toBe('a.md')
    expect(joinPath('Daily/', 'a.md')).toBe('Daily/a.md')
  })

  it('strips characters a filesystem or a wiki link would choke on', () => {
    expect(sanitizeFileName('My/Note: draft #1?')).toBe('MyNote draft 1')
    expect(sanitizeFileName('   ')).toBe('Untitled')
    expect(sanitizeFileName('a'.repeat(300))).toHaveLength(120)
  })

  it('formats dates without touching the locale', () => {
    const date = new Date(2026, 0, 5, 9, 7, 3)
    expect(formatDate('YYYY-MM-DD', date)).toBe('2026-01-05')
    expect(formatDate('YYYY/MMM/DD HH:mm', date)).toBe('2026/Jan/05 09:07')
    expect(formatDate('DDDD', date)).toBe('Monday')
    expect(formatDate('dddd ddd DDD', date)).toBe('Monday Mon Mon')
  })
})

/** A vault of `path -> content`, parsed and indexed the way the store holds it. */
function vault(files: Record<NotePath, string>): { notes: Map<NotePath, Note>; index: ReturnType<typeof buildIndex> } {
  const notes = new Map<NotePath, Note>()
  for (const [path, content] of Object.entries(files)) notes.set(path, makeNote(path, content, 0))
  return { notes, index: buildIndex(notes) }
}

describe('rewriteLinksTo', () => {
  it('retargets every form of the link and leaves the rest alone', () => {
    const { notes, index } = vault({
      'Old.md': '# Old\n',
      'Older.md': '# Older\n',
      'Hub.md': 'a [[Old]] b [[Old|alias]] c [[Old#Head]] d ![[Old]] e [[Older]] f [[old]] g [[Old#^abc123|see]]',
    })
    expect(rewriteLinksTo(notes.get('Hub.md')!, 'Old.md', 'New.md', index)).toBe(
      'a [[New]] b [[New|alias]] c [[New#Head]] d ![[New]] e [[Older]] f [[New]] g [[New#^abc123|see]]',
    )
  })

  it('is a no-op when the path does not change', () => {
    const { notes, index } = vault({ 'Old.md': '# Old\n', 'Hub.md': '[[Old]]' })
    expect(rewriteLinksTo(notes.get('Hub.md')!, 'Old.md', 'Old.md', index)).toBe('[[Old]]')
  })

  it('leaves a homonym that resolved to a different note alone', () => {
    // `[[Foo]]` in Baz/ resolves to Baz/Foo.md — its own folder wins — so
    // renaming Bar/Foo.md must not silently repoint it.
    const { notes, index } = vault({
      'Bar/Foo.md': '# Foo\n',
      'Baz/Foo.md': '# Foo\n',
      'Baz/Other.md': 'see [[Foo]]\n',
    })
    expect(rewriteLinksTo(notes.get('Baz/Other.md')!, 'Bar/Foo.md', 'Bar/Renamed.md', index)).toBe('see [[Foo]]\n')
  })

  it('rewrites a path-form link in path form', () => {
    const { notes, index } = vault({ 'Bar/Foo.md': '# Foo\n', 'Top.md': 'see [[Bar/Foo]] and [[Bar/Foo.md|x]]\n' })
    expect(rewriteLinksTo(notes.get('Top.md')!, 'Bar/Foo.md', 'Bar/Renamed.md', index)).toBe(
      'see [[Bar/Renamed]] and [[Bar/Renamed.md|x]]\n',
    )
  })

  it('never touches a link inside a code fence or an inline code span', () => {
    const source = 'real [[Old]]\n\n```\n[[Old]]\n```\n\nand `[[Old]]` too\n'
    const { notes, index } = vault({ 'Old.md': '# Old\n', 'Doc.md': source })
    expect(rewriteLinksTo(notes.get('Doc.md')!, 'Old.md', 'New.md', index)).toBe(
      'real [[New]]\n\n```\n[[Old]]\n```\n\nand `[[Old]]` too\n',
    )
  })

  it('leaves a link written as an alias to the resolver', () => {
    const { notes, index } = vault({
      'Old.md': '---\naliases: [Slip-box]\n---\n\n# Old\n',
      'Hub.md': 'see [[Slip-box]]\n',
    })
    expect(rewriteLinksTo(notes.get('Hub.md')!, 'Old.md', 'New.md', index)).toBe('see [[Slip-box]]\n')
  })
})

describe('openVault', () => {
  it('loads notes, indexes them and lands on a sensible first note', async () => {
    await openSeededVault()
    const state = useAppStore.getState()
    expect(state.notes.size).toBe(4)
    expect(state.vaultName).toBe('Test vault')
    expect(state.loading).toBe(false)
    expect(state.index.outgoing.get('Start Here.md')).toHaveLength(2)
    // "Start Here" wins the home-note heuristic.
    expect(state.activeTab()?.path).toBe('Start Here.md')
  })

  it('asks a backend for the whole vault at once when it can do that', async () => {
    const files: Record<NotePath, string> = {}
    for (let i = 0; i < 600; i += 1) files[`Note ${i}.md`] = `# Note ${i}\n\nbody ${i}\n`
    const adapter = createMemoryVault(files, { name: 'Bulk' })

    let reads = 0
    const oneAtATime = adapter.read.bind(adapter)
    adapter.read = async (path) => {
      reads += 1
      return oneAtATime(path)
    }
    adapter.readAll = async function* readAll() {
      // Two batches, so the batching path is the one under test.
      const paths = Object.keys(files)
      yield new Map(paths.slice(0, 400).map((p) => [p, files[p]!]))
      yield new Map(paths.slice(400).map((p) => [p, files[p]!]))
    }

    await useAppStore.getState().openVault(adapter)

    expect(useAppStore.getState().notes.size).toBe(600)
    expect(useAppStore.getState().notes.get('Note 599.md')?.content).toContain('body 599')
    // The whole point: not one request per note.
    expect(reads).toBe(0)
  })

  it('counts the notes as they land, and stops counting once they have', async () => {
    const files: Record<NotePath, string> = {}
    for (let i = 0; i < 300; i += 1) files[`Note ${i}.md`] = `# Note ${i}\n`
    const adapter = createMemoryVault(files, { name: 'Counted' })
    const seen: (number | null)[] = []
    const unsubscribe = useAppStore.subscribe((state) => {
      const at = state.loadingProgress ? state.loadingProgress.done : null
      if (seen.at(-1) !== at) seen.push(at)
    })

    adapter.readAll = async function* readAll() {
      const paths = Object.keys(files)
      yield new Map(paths.slice(0, 100).map((p) => [p, files[p]!]))
      yield new Map(paths.slice(100, 200).map((p) => [p, files[p]!]))
      yield new Map(paths.slice(200).map((p) => [p, files[p]!]))
    }

    await useAppStore.getState().openVault(adapter)
    unsubscribe()

    expect(seen.filter((at) => at !== null)).toEqual([0, 100, 200, 300])
    // Cleared when the vault is open, so the splash does not linger.
    expect(useAppStore.getState().loadingProgress).toBeNull()
  })

  it('still opens a backend that can only be read a note at a time', async () => {
    const files: Record<NotePath, string> = {}
    for (let i = 0; i < 600; i += 1) files[`Note ${i}.md`] = `# Note ${i}\n\nbody ${i}\n`
    const adapter = createMemoryVault(files, { name: 'One by one' })
    expect(adapter.readAll).toBeUndefined()

    await useAppStore.getState().openVault(adapter)

    expect(useAppStore.getState().notes.size).toBe(600)
    expect(useAppStore.getState().notes.get('Note 42.md')?.content).toContain('body 42')
  })

  it('reports a failure instead of leaving the app half-loaded', async () => {
    const broken = createMemoryVault({})
    broken.list = () => Promise.reject(new Error('disk on fire'))
    await useAppStore.getState().openVault(broken)
    expect(useAppStore.getState().error).toBe('disk on fire')
    expect(useAppStore.getState().loading).toBe(false)
  })

  it('leaves the open vault entirely alone when the new one fails to load', async () => {
    await openSeededVault()
    const current = useAppStore.getState().adapter!
    const writes: NotePath[] = []
    const broken = createMemoryVault({ 'Journal.md': 'my real notes\n' }, { name: 'Broken' })
    broken.read = () => Promise.reject(new Error('NotReadableError'))
    broken.write = async (path) => {
      writes.push(path)
    }

    await useAppStore.getState().openVault(broken)

    const state = useAppStore.getState()
    expect(state.error).toBe('NotReadableError')
    // Adapter, name and notes all still describe the vault that is open.
    expect(state.adapter).toBe(current)
    expect(state.vaultName).toBe('Test vault')
    expect(state.notes.has('Start Here.md')).toBe(true)

    // …so the next save goes to that vault, not through the adapter that failed.
    state.setNoteContent('Start Here.md', '# Start Here\n\nstill the old vault\n')
    await useAppStore.getState().saveNote('Start Here.md')
    expect(await current.read('Start Here.md')).toContain('still the old vault')
    expect(writes).toEqual([])
  })

  it('does not write the outgoing vault’s buffer through the incoming adapter', async () => {
    vi.useFakeTimers()
    await openSeededVault({ 'Welcome.md': 'SECRET FROM OLD VAULT\n' })
    useAppStore.getState().updateSettings({ autosaveDelay: 200 })
    const previous = useAppStore.getState().adapter!
    useAppStore.getState().setNoteContent('Welcome.md', 'SECRET FROM OLD VAULT\nand more\n')

    // A directory walk takes a while; the autosave debounce would fire during it.
    const next = createMemoryVault({ 'Welcome.md': 'MY REAL NOTES ON DISK\n' }, { name: 'On disk' })
    const list = next.list.bind(next)
    next.list = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return list()
    }

    const opening = useAppStore.getState().openVault(next)
    await vi.advanceTimersByTimeAsync(600)
    await opening

    expect(await next.read('Welcome.md')).toBe('MY REAL NOTES ON DISK\n')
    // The pending edit was flushed to the vault it belongs to, not discarded.
    expect(await previous.read('Welcome.md')).toBe('SECRET FROM OLD VAULT\nand more\n')
    expect(useAppStore.getState().notes.get('Welcome.md')!.content).toBe('MY REAL NOTES ON DISK\n')
    expect(useAppStore.getState().dirty.size).toBe(0)
  })

  it('blanks tabs and recents the new vault has no note for', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')

    await useAppStore.getState().openVault(createMemoryVault({ 'Readme.md': '# Readme\n' }, { name: 'Other' }))

    const state = useAppStore.getState()
    expect(state.panes.flatMap((p) => p.tabs).some((t) => t.path === 'Concepts/Zettelkasten.md')).toBe(false)
    expect(state.recent).not.toContain('Concepts/Zettelkasten.md')
    // With the stale tab blanked, the home-note heuristic runs again.
    expect(state.activeTab()?.path).toBe('Readme.md')
  })

  it('keeps a tab whose note the new vault still has', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')
    await useAppStore.getState().reloadVault()
    expect(useAppStore.getState().activeTab()?.path).toBe('Concepts/Zettelkasten.md')
    expect(useAppStore.getState().recent).toContain('Concepts/Zettelkasten.md')
  })

  it('flushes unsaved edits to the old vault before reloading over them', async () => {
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().setNoteContent('Start Here.md', '# Start Here\n\ntwo unsaved paragraphs\n')

    await useAppStore.getState().reloadVault()

    expect(await adapter.read('Start Here.md')).toContain('two unsaved paragraphs')
    expect(useAppStore.getState().notes.get('Start Here.md')!.content).toContain('two unsaved paragraphs')
    expect(useAppStore.getState().dirty.size).toBe(0)
  })

  it('warns by name about edits it could not flush instead of dropping them silently', async () => {
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    adapter.write = () => Promise.reject(new Error('quota exceeded'))
    useAppStore.getState().setNoteContent('Start Here.md', '# Start Here\n\nunsaved\n')

    await useAppStore.getState().reloadVault()

    const toast = useAppStore.getState().toasts.find((t) => t.message.includes('could not be saved before loading'))
    expect(toast?.kind).toBe('error')
    expect(toast?.message).toContain('Start Here.md')
  })
})

describe('typing in a note that is expensive to parse', () => {
  /** Big enough that parsing it costs real time — the same shape as a long journal. */
  const HUGE = ['# Journal', '', ...Array.from({ length: 14_000 }, (_, i) => `${i}. A line that links [[Hub]] and tags #jurnal.`), ''].join('\n')

  const seedHuge = async (): Promise<void> => {
    const adapter = createMemoryVault(
      { 'Hub.md': '# Hub\n', 'Target.md': '# Target\n', 'Journal.md': HUGE },
      { name: 'Heavy' },
    )
    await useAppStore.getState().openVault(adapter)
    // One keystroke to learn what this note costs to parse. Nothing is deferred
    // until it has been parsed once — there is nothing to go on before that.
    useAppStore.getState().setNoteContent('Journal.md', `${HUGE}\n`)
  }

  /** A note's `parsed` is replaced wholesale by a parse, so its identity says whether one happened. */
  const parsedOf = (path: NotePath): unknown => useAppStore.getState().notes.get(path)!.parsed

  it('stops reparsing the whole note on every keystroke once it proves slow', async () => {
    await seedHuge()

    let content = `${HUGE}\n`
    const afterFirst = parsedOf('Journal.md')

    for (let i = 0; i < 30; i += 1) {
      content += 'x'
      useAppStore.getState().setNoteContent('Journal.md', content)
    }

    // The rest of the burst reuses it rather than parsing 600 KB thirty times.
    expect(parsedOf('Journal.md')).toBe(afterFirst)
    // The text itself is never behind: it is what gets saved.
    expect(useAppStore.getState().notes.get('Journal.md')!.content).toBe(content)
  })

  it('catches the parse up once the typing stops', async () => {
    // The clock the deferral measures itself against is left real: a frozen
    // `performance.now()` reports every parse as free, and the store then
    // (correctly, but uninterestingly) never defers one.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    await seedHuge()

    const content = `${HUGE}\n## A brand new heading\n`
    useAppStore.getState().setNoteContent('Journal.md', content)

    // Mid-burst the outline has not noticed the heading yet…
    const headings = useAppStore.getState().notes.get('Journal.md')!.parsed.headings
    expect(headings.some((h) => h.text === 'A brand new heading')).toBe(false)

    await vi.advanceTimersByTimeAsync(400)

    // …and once the typing settles, it has.
    expect(
      useAppStore.getState().notes.get('Journal.md')!.parsed.headings.some((h) => h.text === 'A brand new heading'),
    ).toBe(true)
    vi.useRealTimers()
  })

  it('never hands out an index built on a parse that is behind', async () => {
    await seedHuge()

    useAppStore.getState().setNoteContent('Journal.md', `${HUGE}\nAnd now [[Target]].\n`)

    // Asked for right now, mid-burst: the answer has to be the true one, even
    // though the note's own `parsed` has not caught up yet.
    expect(useAppStore.getState().backlinksFor('Target.md')).toHaveLength(1)
  })

  it('writes the text that was typed, not the text that was last parsed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    await seedHuge()
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().updateSettings({ autosaveDelay: 300 })

    const content = `${HUGE}\nthe very last thing typed\n`
    useAppStore.getState().setNoteContent('Journal.md', content)
    await vi.advanceTimersByTimeAsync(500)

    expect(await adapter.read('Journal.md')).toBe(content)
    vi.useRealTimers()
  })

  it('leaves ordinary notes parsing on every keystroke', async () => {
    await openSeededVault()

    const seen = new Set<unknown>()
    for (const typed of ['a', 'ab', 'abc', 'abcd']) {
      useAppStore.getState().setNoteContent('Start Here.md', `# Start Here\n\n${typed}\n`)
      seen.add(parsedOf('Start Here.md'))
    }

    // Four keystrokes, four parses: a note this size is not worth deferring,
    // and nothing about it lags, not even for a frame.
    expect(seen.size).toBe(4)
    expect(useAppStore.getState().notes.get('Start Here.md')!.parsed.body).toContain('abcd')
  })
})

describe('editing and autosave', () => {
  it('marks a note dirty, reindexes it, and writes it through after the delay', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    useAppStore.getState().updateSettings({ autosaveDelay: 500 })
    const adapter = useAppStore.getState().adapter!

    useAppStore.getState().setNoteContent('Start Here.md', '# Start Here\n\nNow links [[Daily/2026-01-15]].\n')

    expect(useAppStore.getState().dirty.has('Start Here.md')).toBe(true)
    // The index rebuild is debounced now (rebuilding it is O(whole vault), and
    // typing must not pay that per keystroke), so `state.index` can lag the text
    // by one window. Anything that must be correct *now* goes through the
    // store's selectors, which build the pending index on demand.
    expect(useAppStore.getState().backlinksFor('Daily/2026-01-15.md')).toHaveLength(1)
    expect(await adapter.read('Start Here.md')).toContain('[[Concepts/Zettelkasten]]')

    await vi.advanceTimersByTimeAsync(600)
    expect(await adapter.read('Start Here.md')).toContain('[[Daily/2026-01-15]]')
    expect(useAppStore.getState().dirty.has('Start Here.md')).toBe(false)
    // …and the committed index has caught up well inside that window.
    expect(useAppStore.getState().index.incoming.get('Daily/2026-01-15.md')).toHaveLength(1)
  })

  it('does not rebuild the link index while prose is being typed', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    const base = useAppStore.getState().notes.get('Start Here.md')!.content
    const before = indexBuilds.count

    for (const typed of ['t', 'th', 'the', 'the ', 'the z']) {
      useAppStore.getState().setNoteContent('Start Here.md', `${base}${typed}\n`)
    }

    // Typing prose changes no link, so the whole-vault index is untouched…
    expect(useAppStore.getState().notes.get('Start Here.md')!.content).toContain('the z')
    expect(indexBuilds.count).toBe(before)

    // …and one rebuild — not one per keystroke — catches up the line and
    // context each link is recorded at.
    await vi.advanceTimersByTimeAsync(300)
    expect(indexBuilds.count).toBe(before + 1)
    expect(useAppStore.getState().index.outgoing.get('Start Here.md')).toHaveLength(2)
  })

  it('rebuilds once per burst, not per keystroke, while a link is typed', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    const base = '# Start Here\n\nSee [[Concepts/Zettelkasten]] and [[Atomic Notes]].\n\n'
    const before = indexBuilds.count

    // Auto-closed brackets: every keystroke completes a different link, so
    // every one of them changes what this note contributes to the index.
    for (const typed of ['[[D]]', '[[Da]]', '[[Dai]]', '[[Daily/2026-01-1]]', '[[Daily/2026-01-15]]']) {
      useAppStore.getState().setNoteContent('Start Here.md', `${base}${typed}\n`)
    }

    // The first keystroke of the burst lands outside it and is committed at
    // once; the four after it coalesce into the trailing rebuild.
    expect(indexBuilds.count).toBe(before + 1)
    await vi.advanceTimersByTimeAsync(300)
    expect(indexBuilds.count).toBe(before + 2)

    const outgoing = useAppStore.getState().index.outgoing.get('Start Here.md')!
    expect(outgoing.map((edge) => edge.to)).toContain('Daily/2026-01-15.md')
  })

  it('commits a discrete edit to the index at once, even mid-burst elsewhere', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    // Someone is typing in one note…
    useAppStore.getState().setNoteContent('Daily/2026-01-15.md', '# 2026-01-15\n\n- [ ] read [[Zettelkasten]] again\n')

    // …while a deliberate edit lands in another: linking an unlinked mention,
    // a paste, a scripted rewrite. Panels keyed on `index` must see that one
    // without waiting out the typing debounce.
    useAppStore.getState().setNoteContent('Concepts/Atomic Notes.md', '# Atomic Notes\n\nBack to [[Start Here]].\n')
    expect(useAppStore.getState().index.incoming.get('Start Here.md')).toHaveLength(1)
  })

  it('keeps a note dirty when the user types while its write is in flight', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    const write = adapter.write.bind(adapter)
    let release = (): void => {}
    const inFlight = new Promise<void>((resolve) => {
      release = resolve
    })
    adapter.write = async (path, content) => {
      await inFlight
      await write(path, content)
    }

    useAppStore.getState().setNoteContent('Start Here.md', 'v1')
    const saving = useAppStore.getState().saveNote('Start Here.md')
    useAppStore.getState().setNoteContent('Start Here.md', 'v2 IMPORTANT UNSAVED')
    release()
    await saving

    const state = useAppStore.getState()
    expect(await adapter.read('Start Here.md')).toBe('v1')
    expect(state.notes.get('Start Here.md')!.content).toBe('v2 IMPORTANT UNSAVED')
    // The write that landed only carried `v1`, so `v2` is still unsaved — and
    // the unload guard keys off exactly this flag.
    expect(state.dirty.has('Start Here.md')).toBe(true)
  })

  it('does not write through an adapter the vault switched away from', async () => {
    await openSeededVault()
    const previous = useAppStore.getState().adapter!
    const other = createMemoryVault({}, { name: 'Other' })
    // Stand in for a vault swap landing between the save starting and its write:
    // zustand runs subscribers synchronously, so this fires from inside `set`.
    const stop = useAppStore.subscribe((s) => {
      if (s.saving.has('Start Here.md') && s.adapter === previous) useAppStore.setState({ adapter: other })
    })
    useAppStore.getState().setNoteContent('Start Here.md', '# Start Here\n\nold vault text\n')
    await useAppStore.getState().saveNote('Start Here.md')
    stop()

    expect(await previous.read('Start Here.md')).not.toContain('old vault text')
    expect(useAppStore.getState().saving.size).toBe(0)
  })

  it('ignores a write that does not change anything', async () => {
    await openSeededVault()
    const before = useAppStore.getState().notes.get('Start Here.md')
    useAppStore.getState().setNoteContent('Start Here.md', before!.content)
    expect(useAppStore.getState().notes.get('Start Here.md')).toBe(before)
    expect(useAppStore.getState().dirty.size).toBe(0)
  })

  it('surfaces a failed save instead of claiming success', async () => {
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    adapter.write = () => Promise.reject(new Error('quota exceeded'))

    useAppStore.getState().setNoteContent('Start Here.md', 'changed')
    await useAppStore.getState().saveNote('Start Here.md')

    const state = useAppStore.getState()
    expect(state.dirty.has('Start Here.md')).toBe(true)
    expect(state.saving.has('Start Here.md')).toBe(false)
    expect(state.toasts.at(-1)?.kind).toBe('error')
  })
})

describe('createNote', () => {
  it('appends .md and never overwrites an existing note', async () => {
    await openSeededVault()
    const first = await useAppStore.getState().createNote('Notes/Idea')
    const second = await useAppStore.getState().createNote('Notes/Idea')
    expect(first).toBe('Notes/Idea.md')
    expect(second).toBe('Notes/Idea 1.md')
    expect(useAppStore.getState().notes.size).toBe(6)
  })

  it('keeps a note whose first write failed dirty so it is retried', async () => {
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    adapter.write = () => Promise.reject(new Error('QuotaExceededError'))

    const path = await useAppStore.getState().createNote('Important Idea.md', '# Important Idea\n\nseed')
    if (path === null) throw new Error('not made')

    const state = useAppStore.getState()
    expect(state.notes.has(path)).toBe(true)
    // Not on disk, so it must not be presented as saved: `saveAll` and the
    // unload flush both work off `dirty`.
    expect(state.dirty.has(path)).toBe(true)
    expect(state.toasts.at(-1)?.kind).toBe('error')
  })
})

describe('renameNote', () => {
  it('moves the note and rewrites every link that pointed at it', async () => {
    await openSeededVault()
    await useAppStore.getState().renameNote('Concepts/Zettelkasten.md', 'Concepts/Slip Box.md')

    const state = useAppStore.getState()
    expect(state.notes.has('Concepts/Zettelkasten.md')).toBe(false)
    expect(state.notes.get('Concepts/Slip Box.md')).toBeDefined()
    expect(state.notes.get('Daily/2026-01-15.md')!.content).toContain('[[Slip Box]]')
    // A link written with a folder prefix resolved to the renamed note as much
    // as a bare one did, so it is rewritten too — in path form. Leaving it as
    // `[[Concepts/Zettelkasten]]` (the old behaviour) left a dead link behind.
    expect(state.notes.get('Start Here.md')!.content).toContain('[[Concepts/Slip Box]]')
    expect(state.index.unresolved.size).toBe(0)
  })

  it('only rewrites links that actually resolved to the renamed note', async () => {
    await openSeededVault({
      'Bar/Foo.md': '# Foo\n',
      'Baz/Foo.md': '# Foo\n',
      'Baz/Other.md': 'see [[Foo]]\n',
      'Top.md': 'see [[Bar/Foo]]\n',
      'Doc.md': 'documented as:\n\n```\n[[Foo]]\n```\n',
    })
    const adapter = useAppStore.getState().adapter!

    await useAppStore.getState().renameNote('Bar/Foo.md', 'Bar/Renamed.md')

    const state = useAppStore.getState()
    // A homonym in another folder kept its own target…
    expect(state.notes.get('Baz/Other.md')!.content).toBe('see [[Foo]]\n')
    expect(await adapter.read('Baz/Other.md')).toBe('see [[Foo]]\n')
    // …the path-form link that did point here followed the rename…
    expect(state.notes.get('Top.md')!.content).toBe('see [[Bar/Renamed]]\n')
    // …and documentation inside a code fence is not markup to rewrite.
    expect(state.notes.get('Doc.md')!.content).toContain('```\n[[Foo]]\n```')
    expect(state.backlinksFor('Baz/Foo.md').map((g) => g.source)).toEqual(['Baz/Other.md'])
  })

  it('refuses to clobber an existing note', async () => {
    await openSeededVault()
    await useAppStore.getState().renameNote('Concepts/Zettelkasten.md', 'Concepts/Atomic Notes.md')
    const state = useAppStore.getState()
    expect(state.notes.has('Concepts/Zettelkasten.md')).toBe(true)
    expect(state.toasts.at(-1)?.kind).toBe('error')
  })

  it('carries open tabs, stars and recents across the rename', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')
    useAppStore.getState().toggleStar('Concepts/Zettelkasten.md')
    await useAppStore.getState().renameNote('Concepts/Zettelkasten.md', 'Concepts/Slip Box.md')

    const state = useAppStore.getState()
    expect(state.activeTab()?.path).toBe('Concepts/Slip Box.md')
    expect(state.starred).toContain('Concepts/Slip Box.md')
    expect(state.recent).toContain('Concepts/Slip Box.md')
  })
})

describe('deleteNote', () => {
  it('removes the note everywhere it was referenced by the workspace', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')
    useAppStore.getState().toggleStar('Concepts/Zettelkasten.md')
    await useAppStore.getState().deleteNote('Concepts/Zettelkasten.md')

    const state = useAppStore.getState()
    expect(state.notes.has('Concepts/Zettelkasten.md')).toBe(false)
    expect(state.starred).not.toContain('Concepts/Zettelkasten.md')
    expect(state.recent).not.toContain('Concepts/Zettelkasten.md')
    expect(state.panes.flatMap((p) => p.tabs).some((t) => t.path === 'Concepts/Zettelkasten.md')).toBe(false)
    // The link that pointed at it is now unresolved rather than dangling.
    expect(state.index.outgoing.get('Start Here.md')!.some((e) => e.to === null)).toBe(true)
  })

  it('does not claim success, or forget the note, when the remove fails', async () => {
    await openSeededVault()
    const adapter = useAppStore.getState().adapter!
    adapter.remove = () => Promise.reject(new Error('NoModificationAllowedError'))

    await useAppStore.getState().deleteNote('Concepts/Zettelkasten.md')

    const state = useAppStore.getState()
    // The file is still in the vault, so the workspace must still show it.
    expect(await adapter.exists('Concepts/Zettelkasten.md')).toBe(true)
    expect(state.notes.has('Concepts/Zettelkasten.md')).toBe(true)
    expect(state.toasts.some((t) => t.message.startsWith('Deleted'))).toBe(false)
    expect(state.toasts.at(-1)?.kind).toBe('error')
  })
})

describe('starred persistence', () => {
  it('survives a reload as an array rather than an object', async () => {
    await openSeededVault()
    useAppStore.getState().toggleStar('Concepts/Zettelkasten.md')

    const starred = await starredAfterReload()

    expect(Array.isArray(starred)).toBe(true)
    expect(starred).toEqual(['Concepts/Zettelkasten.md'])
    expect(starred.includes('Concepts/Zettelkasten.md')).toBe(true)
    expect([...starred]).toEqual(['Concepts/Zettelkasten.md'])
  })

  it('falls back to an empty list for a corrupt or legacy value', async () => {
    // What the object-spreading loader used to hand back, and what a hand-edited
    // or half-written entry looks like.
    expect((await bootStore('{"0":"A.md"}')).starred).toEqual([])
    expect((await bootStore('"A.md"')).starred).toEqual([])
    expect((await bootStore('not json')).starred).toEqual([])
    expect((await bootStore('[1, "A.md", null]')).starred).toEqual(['A.md'])
    expect((await bootStore('[]')).starred).toEqual([])
  })

  it('still merges an object-shaped setting over the defaults', async () => {
    localStorage.setItem('spacelink.settings', JSON.stringify({ fontSize: 22 }))
    expect((await bootStore(null)).settings.fontSize).toBe(22)
    expect((await bootStore(null)).settings.dailyNoteFormat).toBe('YYYY-MM-DD')

    localStorage.setItem('spacelink.settings', JSON.stringify(['nonsense']))
    expect((await bootStore(null)).settings.fontSize).toBe(16)
  })

  it('is written back when a delete or a rename changes it', async () => {
    await openSeededVault()
    useAppStore.getState().toggleStar('Concepts/Zettelkasten.md')

    await useAppStore.getState().renameNote('Concepts/Zettelkasten.md', 'Concepts/Slip Box.md')
    expect(await starredAfterReload()).toEqual(['Concepts/Slip Box.md'])

    await useAppStore.getState().deleteNote('Concepts/Slip Box.md')
    expect(await starredAfterReload()).toEqual([])
  })
})

describe('tabs and panes', () => {
  it('reuses the active tab but respects a pinned one', async () => {
    await openSeededVault()
    const store = useAppStore.getState()
    store.openPath('Concepts/Zettelkasten.md')
    expect(pane().tabs).toHaveLength(1)

    useAppStore.getState().togglePinTab(pane().id, pane().activeTabId!)
    useAppStore.getState().openPath('Concepts/Atomic Notes.md')
    expect(pane().tabs).toHaveLength(2)
    expect(pane().tabs[0]!.path).toBe('Concepts/Zettelkasten.md')
  })

  it('focuses an already-open note instead of opening it twice', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md', { newTab: true })
    useAppStore.getState().openPath('Concepts/Atomic Notes.md', { newTab: true })
    const count = pane().tabs.length
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')
    expect(pane().tabs).toHaveLength(count)
    expect(useAppStore.getState().activeTab()?.path).toBe('Concepts/Zettelkasten.md')
  })

  it('does not inherit a graph tab’s placeholder mode when opening a note', async () => {
    await openSeededVault()
    useAppStore.getState().setViewMode('edit')
    useAppStore.getState().openView('graph')
    expect(useAppStore.getState().activeTab()?.kind).toBe('graph')

    useAppStore.getState().openPath('Concepts/Atomic Notes.md')
    expect(useAppStore.getState().activeTab()?.mode).toBe('edit')
  })

  it('gives each folder its own table tab, and reuses it', async () => {
    // Two folders are two tables. Matching on the kind alone — the way the
    // graph and the search tabs are matched — would reuse one for the other,
    // which looks like the table silently changing what it was showing.
    await openSeededVault()
    useAppStore.getState().openTable('Concepts')
    const first = useAppStore.getState().activeTab()
    expect(first?.kind).toBe('table')
    expect(first?.path).toBe('Concepts')

    useAppStore.getState().openTable('Concepts')
    expect(useAppStore.getState().activeTab()?.id, 'a second tab for the same folder').toBe(first?.id)

    useAppStore.getState().openTable('Journal')
    const second = useAppStore.getState().activeTab()
    expect(second?.path).toBe('Journal')
    expect(second?.id).not.toBe(first?.id)
    expect(pane().tabs.filter((tab) => tab.kind === 'table')).toHaveLength(2)
  })

  it('always leaves the last pane with at least one tab', async () => {
    await openSeededVault()
    const id = pane().id
    for (const tab of [...pane().tabs]) useAppStore.getState().closeTab(id, tab.id)
    expect(useAppStore.getState().panes).toHaveLength(1)
    expect(pane().tabs).toHaveLength(1)
    expect(pane().activeTabId).toBe(pane().tabs[0]!.id)
  })

  it('keeps activeTabId pointing at a tab that still exists', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md', { newTab: true })
    useAppStore.getState().openPath('Concepts/Atomic Notes.md', { newTab: true })
    const id = pane().id
    const active = pane().activeTabId!
    useAppStore.getState().closeTab(id, active)
    expect(pane().tabs.some((t) => t.id === pane().activeTabId)).toBe(true)
  })

  it('moves a tab between panes without losing or duplicating it', async () => {
    await openSeededVault()
    useAppStore.getState().openPath('Concepts/Zettelkasten.md')
    useAppStore.getState().splitPane()
    const [left, right] = useAppStore.getState().panes
    const moving = left!.tabs[0]!.id

    useAppStore.getState().moveTab(left!.id, moving, right!.id, 0)

    const panes = useAppStore.getState().panes
    const all = panes.flatMap((p) => p.tabs.map((t) => t.id))
    expect(new Set(all).size).toBe(all.length)
    expect(all).toContain(moving)
    for (const p of panes) {
      expect(p.tabs.some((t) => t.id === p.activeTabId)).toBe(true)
    }
  })

  it('cycles edit → split → preview', async () => {
    await openSeededVault()
    useAppStore.getState().setViewMode('edit')
    useAppStore.getState().cycleViewMode()
    expect(useAppStore.getState().activeTab()?.mode).toBe('split')
    useAppStore.getState().cycleViewMode()
    expect(useAppStore.getState().activeTab()?.mode).toBe('preview')
    useAppStore.getState().cycleViewMode()
    expect(useAppStore.getState().activeTab()?.mode).toBe('edit')
  })
})

describe('openLink', () => {
  it('navigates to an existing note', async () => {
    await openSeededVault()
    await useAppStore.getState().openLink('Atomic Notes', 'Start Here.md')
    expect(useAppStore.getState().activeTab()?.path).toBe('Concepts/Atomic Notes.md')
  })

  it('creates the note next to its source when the link is unresolved', async () => {
    await openSeededVault()
    await useAppStore.getState().openLink('Brand New', 'Concepts/Zettelkasten.md')
    const state = useAppStore.getState()
    expect(state.notes.has('Concepts/Brand New.md')).toBe(true)
    expect(state.activeTab()?.path).toBe('Concepts/Brand New.md')
    expect(state.activeTab()?.mode).toBe('edit')
  })

  /** What clicking `target` in Start Here did: the notes it made, and what the reader was told. */
  async function click(target: string, files: Record<NotePath, string> = {}): Promise<{ made: NotePath[]; told: string[] }> {
    await openSeededVault({ ...SEED, ...files })
    const before = new Set(useAppStore.getState().notes.keys())
    await useAppStore.getState().openLink(target, 'Start Here.md')
    const { notes, toasts, adapter } = useAppStore.getState()
    const stored = (await adapter!.list()).filter((file) => file.isMarkdown).map((file) => file.path)
    expect(stored.sort()).toEqual([...notes.keys()].sort())
    return { made: [...notes.keys()].filter((path) => !before.has(path)), told: toasts.map((toast) => toast.message) }
  }

  it.each([
    ['Report.pdf', 'Report.pdf'],
    ['Docs/Report.pdf', 'Report.pdf'],
    ['Report.pdf#page=3', 'Report.pdf'],
    ['Report.pdf|the report', 'Report.pdf'],
    ['Photo.PNG', 'Photo.PNG'],
    ['Plan.canvas', 'Plan.canvas'],
    ['Books.base', 'Books.base'],
  ])('makes no note for a link to a file that is not there: %s', async (target, name) => {
    expect(await click(target)).toEqual({ made: [], told: [`"${name}" is not in this vault.`] })
    expect(useAppStore.getState().activeTab()?.path).toBe('Start Here.md')
  })

  it.each([
    ['Report.pdf', 'Docs/Report.pdf'],
    ['docs/report.pdf', 'Docs/Report.pdf'],
    ['Plan.canvas', 'Plan.canvas'],
    // An extension the app does not know, and names that only the listing tells from a note's.
    ['Budget.xlsx', 'Docs/Budget.xlsx'],
    ['main.js', 'code/main.js'],
    ['Docs/C# notes.pdf', 'Docs/C# notes.pdf'],
  ])('opens the file a link leads to: %s', async (target, path) => {
    expect(await click(target, { [path]: 'x' })).toEqual({ made: [], told: [] })
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: path.endsWith('.canvas') ? 'canvas' : 'file', path })
  })

  it.each([
    ['Report.pdf#page=3', 'Docs/Report.pdf', 'page=3'],
    ['Report.pdf#page=3|page three', 'Docs/Report.pdf', 'page=3'],
    ['Books.base#To read', 'Books.base', 'To read'],
    ['Report.pdf', 'Docs/Report.pdf', undefined],
  ])('opens the part of the file it asks for: %s', async (target, path, subpath) => {
    await click(target, { [path]: 'x' })
    const tab = useAppStore.getState().activeTab()
    expect(tab?.path).toBe(path)
    expect(tab?.subpath).toBe(subpath)
  })

  it('opens the exact path, then the file of the same folder, then the nearest to the root', async () => {
    const files = ['a.pdf', 'Concepts/a.pdf', 'Concepts/b.pdf', 'b/deep/b.pdf', 'z/c.pdf', 'z/deep/c.pdf', 'x/img/d.png', 'd.png']
    await openSeededVault({ ...SEED, ...Object.fromEntries(files.map((path) => [path, 'x'])) })
    for (const [target, path] of [
      ['a.pdf', 'a.pdf'],
      ['Concepts/a.pdf', 'Concepts/a.pdf'],
      ['b.pdf', 'Concepts/b.pdf'],
      ['c.pdf', 'z/c.pdf'],
      ['img/d.png', 'x/img/d.png'],
      ['../z/deep/c.pdf', 'z/deep/c.pdf'],
      ['./b.pdf', 'Concepts/b.pdf'],
    ] as const) {
      await useAppStore.getState().openLink(target, 'Concepts/Zettelkasten.md')
      expect([target, useAppStore.getState().activeTab()?.path]).toEqual([target, path])
    }
  })

  it.each(['v1.2 plan', 'Node.js', 'Release 2.0', 'Dr. Who', 'example.com'])(
    'still makes a note whose name has a dot: %s',
    async (name) => {
      expect(await click(name)).toEqual({ made: [`${name}.md`], told: [`Created ${name}.md`] })
      expect(useAppStore.getState().activeTab()?.path).toBe(`${name}.md`)
    },
  )

  it.each(['../Docs/Report.pdf', '../../Later.md', '../Zettelkasten', '/../Later'])(
    'neither makes nor opens a note for a link that leaves the vault: %s',
    async (target) => {
      expect(await click(target)).toEqual({ made: [], told: ['This link leads out of this vault.'] })
      expect(useAppStore.getState().activeTab()?.path).toBe('Start Here.md')
    },
  )

  it.each([
    ['Later.md', 'Later.md'],
    ['Later.MD#Some part', 'Later.md'],
    ['Later#Some part', 'Later.md'],
    ['Later^id', 'Later.md'],
    ['Plans/Later', 'Plans/Later.md'],
    ['Plans/2027/Later.md', 'Plans/2027/Later.md'],
    ['concepts/Later', 'Concepts/Later.md'],
    ['./Later.md', 'Later.md'],
  ])('makes the note that the link leads to: %s', async (target, path) => {
    expect(await click(target)).toEqual({ made: [path], told: [`Created ${path}`] })
    expect(useAppStore.getState().notes.get(path)?.content).toBe('# Later\n\n')
    // The next click opens it, and does not make one more.
    await useAppStore.getState().openLink(target, 'Start Here.md')
    expect(useAppStore.getState().toasts).toHaveLength(1)
  })

  it('takes a path that goes up from the folder of the note', async () => {
    await openSeededVault()
    await useAppStore.getState().openLink('../Plans/Later.md', 'Concepts/Zettelkasten.md')
    expect(useAppStore.getState().activeTab()?.path).toBe('Plans/Later.md')
  })

  it('still makes a note named like a file without an extension', async () => {
    expect((await click('License', { 'code/LICENSE': 'x' })).made).toEqual(['License.md'])
  })
})

describe('backlink selectors', () => {
  it('groups incoming links by source note', async () => {
    await openSeededVault()
    const groups = useAppStore.getState().backlinksFor('Concepts/Atomic Notes.md')
    expect(groups.map((g) => g.source).sort()).toEqual(['Concepts/Zettelkasten.md', 'Start Here.md'])
    expect(groups[0]!.edges[0]!.context).toBeTruthy()
  })

  it('lists resolved outgoing links only', async () => {
    await openSeededVault()
    await useAppStore.getState().deleteNote('Concepts/Atomic Notes.md')
    const outgoing = useAppStore.getState().outgoingFor('Start Here.md')
    expect(outgoing.map((g) => g.source)).toEqual(['Concepts/Zettelkasten.md'])
  })
})

describe('the last vault kind is remembered', () => {
  it('records the kind of a vault that loaded successfully', async () => {
    localStorage.removeItem(LAST_VAULT_KEY)
    await openSeededVault()
    expect(JSON.parse(localStorage.getItem(LAST_VAULT_KEY)!)).toEqual({ kind: 'demo' })
  })

  it('does not record a vault that failed to load', async () => {
    await openSeededVault()
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'demo' }))
    const broken = createMemoryVault({})
    Object.defineProperty(broken, 'kind', { value: 'browser' })
    broken.list = () => Promise.reject(new Error('no storage'))
    await useAppStore.getState().openVault(broken)
    expect(JSON.parse(localStorage.getItem(LAST_VAULT_KEY)!)).toEqual({ kind: 'demo' })
  })
})

describe('a fallback vault does not overwrite the remembered choice', () => {
  it('leaves the recorded kind alone when remember is false', async () => {
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'directory' }))
    // The boot fallback: a folder that could not be reopened this time must
    // still be the vault reopened next time.
    await useAppStore.getState().openVault(createMemoryVault(SEED, { name: 'Demo' }), { remember: false })
    expect(useAppStore.getState().notes.size).toBe(4)
    expect(JSON.parse(localStorage.getItem(LAST_VAULT_KEY)!)).toEqual({ kind: 'directory' })
  })

  it('still records a vault the user picked deliberately', async () => {
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'directory' }))
    await openSeededVault()
    expect(JSON.parse(localStorage.getItem(LAST_VAULT_KEY)!)).toEqual({ kind: 'demo' })
  })
})

describe('line endings survive editing', () => {
  const CRLF = '# Rapat\r\n\r\nDitulis di Windows.\r\n'

  it('normalises to \\n in memory but remembers what the file uses', async () => {
    await useAppStore.getState().openVault(createMemoryVault({ 'Rapat.md': CRLF }, { name: 'CRLF' }))
    const note = useAppStore.getState().notes.get('Rapat.md')!
    expect(note.lineEnding).toBe('\r\n')
    // Everything downstream — offsets, search, the editor — works in \n.
    expect(note.content).toBe('# Rapat\n\nDitulis di Windows.\n')
    expect(note.content).not.toMatch(/\r/)
  })

  it('writes the file back with its own line endings', async () => {
    vi.useFakeTimers()
    try {
      const adapter = createMemoryVault({ 'Rapat.md': CRLF }, { name: 'CRLF' })
      await useAppStore.getState().openVault(adapter)
      useAppStore.getState().updateSettings({ autosaveDelay: 300 })

      const note = useAppStore.getState().notes.get('Rapat.md')!
      useAppStore.getState().setNoteContent('Rapat.md', `${note.content}\nBaris baru.\n`)
      await vi.advanceTimersByTimeAsync(500)

      const onDisk = await adapter.read('Rapat.md')
      expect(onDisk).toBe('# Rapat\r\n\r\nDitulis di Windows.\r\n\r\nBaris baru.\r\n')
      expect(onDisk).not.toMatch(/[^\r]\n/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves an LF file alone', async () => {
    vi.useFakeTimers()
    try {
      const adapter = createMemoryVault({ 'Catatan.md': '# Catatan\n\nUnix.\n' }, { name: 'LF' })
      await useAppStore.getState().openVault(adapter)
      useAppStore.getState().updateSettings({ autosaveDelay: 300 })
      expect(useAppStore.getState().notes.get('Catatan.md')!.lineEnding).toBe('\n')

      useAppStore.getState().setNoteContent('Catatan.md', '# Catatan\n\nUnix.\nDitambah.\n')
      await vi.advanceTimersByTimeAsync(500)
      expect(await adapter.read('Catatan.md')).toBe('# Catatan\n\nUnix.\nDitambah.\n')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the file’s endings through a rename that rewrites links', async () => {
    const adapter = createMemoryVault(
      { 'A.md': '# A\r\n\r\nLihat [[B]].\r\n', 'B.md': '# B\r\n' },
      { name: 'CRLF' },
    )
    await useAppStore.getState().openVault(adapter)
    await useAppStore.getState().renameNote('B.md', 'C.md')

    expect(useAppStore.getState().notes.get('A.md')!.lineEnding).toBe('\r\n')
    expect(await adapter.read('A.md')).toBe('# A\r\n\r\nLihat [[C]].\r\n')
    expect(await adapter.read('C.md')).toBe('# B\r\n')
  })
})

describe('the places of new files', () => {
  const store = (): AppState => useAppStore.getState()
  const png = (name: string): File => new File([new Uint8Array([1])], name, { type: 'image/png' })

  beforeEach(async () => {
    await store().openVault(createMemoryVault({ 'Top.md': 'a', 'Work/Plan.md': 'b', 'Home/List.md': 'c' }, { name: 'Places' }))
    store().updateSettings({ newNoteFolder: 'Inbox' })
    store().openPath('Work/Plan.md')
  })
  afterEach(() => store().updateSettings(DEFAULT_SETTINGS))

  it('are the chosen folders, unless the settings say otherwise', async () => {
    expect(folderOfNewNotes(store())).toBe('Inbox')
    expect(await store().createNoteFromTitle('One')).toBe('Inbox/One.md')
    expect((await store().attachFile(png('a.png'), 'Work/Plan.md'))?.path).toBe('attachments/a.png')
  })

  it('are beside the file in front, and a folder that was asked for goes before', async () => {
    store().updateSettings({ newNotePlace: 'beside' })
    expect(folderOfNewNotes(store())).toBe('Work')
    expect(await store().createNoteFromTitle('Two', 'Home')).toBe('Home/Two.md')
    // That one is open now.
    expect(await store().createNoteFromTitle('Three')).toBe('Home/Three.md')
    store().openTable('Work')
    expect(folderOfNewNotes(store())).toBe('Inbox')
  })

  it('follow the note a file is put into, and not the one in front', async () => {
    store().updateSettings({ attachmentPlace: 'under', attachmentFolder: 'files' })
    expect((await store().attachFile(png('a.png')))?.path).toBe('Work/files/a.png')
    expect((await store().attachFile(png('b.png'), 'Home/List.md'))?.path).toBe('Home/files/b.png')
    expect((await store().attachFile(png('c.png'), null))?.path).toBe('files/c.png')
    store().updateSettings({ attachmentPlace: 'beside' })
    expect((await store().attachFile(png('d.png'), 'Top.md'))?.path).toBe('d.png')
  })
})

describe('attaching a file', () => {
  const png = (): File => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' })

  it('writes the bytes and answers with what to type in the note', async () => {
    await openSeededVault()
    const attached = await useAppStore.getState().attachFile(png())

    expect(attached?.path).toMatch(/^attachments\/Pasted image \d{14}\.png$/)
    expect(attached?.embed).toBe(`![[${attached!.path.slice('attachments/'.length)}]]`)

    // Read it back off the vault, not out of the store's own bookkeeping.
    const bytes = new Uint8Array(await (await useAppStore.getState().adapter!.readBinary(attached!.path)).arrayBuffer())
    expect([...bytes]).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('lists it, which is what makes the embed resolve', async () => {
    await openSeededVault()
    const attached = await useAppStore.getState().attachFile(png())
    expect(useAppStore.getState().attachments.map((file) => file.path)).toContain(attached!.path)
  })

  it('honours the configured folder, including the vault root', async () => {
    await openSeededVault()
    useAppStore.getState().updateSettings({ attachmentFolder: 'files/pictures' })
    expect((await useAppStore.getState().attachFile(png()))?.path).toMatch(/^files\/pictures\//)

    useAppStore.getState().updateSettings({ attachmentFolder: '' })
    // The root is the case that used to be impossible twice over: `||` turned
    // an empty folder back into the default, and `normalizePath` threw on an
    // empty path. No slash in the result is the whole assertion — the ` 1` is
    // the vault-wide name rule doing its job, since both pastes in this test
    // land on the same second.
    const atRoot = (await useAppStore.getState().attachFile(png()))?.path
    expect(atRoot).toMatch(/^Pasted image \d{14}( \d+)?\.png$/)
    expect(atRoot).not.toContain('/')
  })

  it('never overwrites a file that is already there', async () => {
    await openSeededVault()
    const first = await useAppStore.getState().attachFile(new File([new Uint8Array([1])], 'chart.png', { type: 'image/png' }))
    const second = await useAppStore.getState().attachFile(new File([new Uint8Array([2])], 'chart.png', { type: 'image/png' }))

    expect(second?.path).not.toBe(first?.path)
    const bytes = new Uint8Array(await (await useAppStore.getState().adapter!.readBinary(first!.path)).arrayBuffer())
    expect([...bytes]).toEqual([1])
  })

  it('says so rather than failing quietly on a read-only vault', async () => {
    // The demo vault is writable, so a genuinely read-only one is needed here.
    await useAppStore.getState().openVault(createMemoryVault({ 'a.md': 'A' }, { name: 'Docs', writable: false }))
    expect(useAppStore.getState().adapter?.writable).toBe(false)

    expect(await useAppStore.getState().attachFile(png())).toBeNull()
    const toast = useAppStore.getState().toasts.at(-1)
    expect(toast?.kind).toBe('error')
    expect(toast?.message).toMatch(/read-only/i)
  })
})


describe('renaming and moving: what a link is left pointing at', () => {
  /** The links a note carries, as written. */
  const written = (path: NotePath): string[] =>
    [...(useAppStore.getState().notes.get(path)?.content ?? '').matchAll(/\[\[([^\]]*)\]\]/g)].map((m) => m[1]!)
  const resolves = (target: string, from: NotePath): NotePath | null =>
    resolveLinkTarget(target, from, useAppStore.getState().index)

  it('rewrites the links a note makes to itself', async () => {
    // These were skipped outright — the loop stepped over the note being
    // renamed — so [[Note]], [[Note#Top]] and [[Note|me]] inside Note.md all
    // dangled the moment it became New.md.
    await openSeededVault({ 'Note.md': '# Note\n\nSee [[Note]], [[Note#Top]] and [[Note|me]].\n' })
    await useAppStore.getState().renameNote('Note.md', 'New.md')

    expect(useAppStore.getState().notes.get('New.md')?.content).toBe('# Note\n\nSee [[New]], [[New#Top]] and [[New|me]].\n')
    expect(await useAppStore.getState().adapter!.read('New.md')).toBe('# Note\n\nSee [[New]], [[New#Top]] and [[New|me]].\n')
    expect(useAppStore.getState().index.unresolved.size).toBe(0)
  })

  it('keeps a bare link on the note that moved, not on a namesake it now falls back to', async () => {
    // [[Note]] from Ref.md meant the root Note.md. Move that into zzz/ and a
    // bare [[Note]] would resolve to a/Note.md instead — the shortest path
    // wins — so the link is written as a path, the one spelling that cannot
    // be misread.
    await openSeededVault({ 'Note.md': '# root\n', 'a/Note.md': '# other\n', 'Ref.md': 'see [[Note]]\n' })
    expect(resolves('Note', 'Ref.md')).toBe('Note.md')

    await useAppStore.getState().renameNote('Note.md', 'zzz/Note.md')

    const [link] = written('Ref.md')
    expect(resolves(link!, 'Ref.md')).toBe('zzz/Note.md')
    expect(useAppStore.getState().index.incoming.get('zzz/Note.md')?.map((edge) => edge.from)).toEqual(['Ref.md'])
  })

  it('leaves a bare link bare when it still lands on the moved note', async () => {
    // No namesake anywhere: the spelling the person chose is kept.
    await openSeededVault({ 'Note.md': '# root\n', 'Ref.md': 'see [[Note]]\n' })
    await useAppStore.getState().renameNote('Note.md', 'zzz/Note.md')
    expect(written('Ref.md')).toEqual(['Note'])
    expect(resolves('Note', 'Ref.md')).toBe('zzz/Note.md')
  })

  it('keeps a moved note’s own bare links pointing where they did', async () => {
    // From inside sub/, [[Sibling]] is the sibling next door. From the root
    // it would be the root’s Sibling.md — a different note — so the link is
    // re-anchored to the one it always meant.
    await openSeededVault({ 'sub/Note.md': 'see [[Sibling]]\n', 'sub/Sibling.md': '# local\n', 'Sibling.md': '# root\n' })
    expect(resolves('Sibling', 'sub/Note.md')).toBe('sub/Sibling.md')

    await useAppStore.getState().renameNote('sub/Note.md', 'Note.md')

    const [link] = written('Note.md')
    expect(resolves(link!, 'Note.md')).toBe('sub/Sibling.md')
    expect(useAppStore.getState().index.outgoing.get('Note.md')?.map((edge) => edge.to)).toEqual(['sub/Sibling.md'])
  })

  for (const form of ['./f/Note', '/f/Note', 'f\\Note', 'x/Note']) {
    it(`follows the rename when the link was written [[${form}]]`, async () => {
      // The resolver accepts all of these for f/Note.md; the rewrite used to
      // recognise only the exact spellings it expected, and left the rest
      // pointing at a file that no longer existed.
      await openSeededVault({ 'f/Note.md': '# Note\n', 'Ref.md': `see [[${form}]]\n` })
      expect(resolves(form, 'Ref.md')).toBe('f/Note.md')

      await useAppStore.getState().renameNote('f/Note.md', 'g/New.md')

      const [link] = written('Ref.md')
      expect(resolves(link!, 'Ref.md')).toBe('g/New.md')
      expect(useAppStore.getState().index.unresolved.size).toBe(0)
    })
  }

  it('does not touch an alias that happens to resolve to the renamed note', async () => {
    await openSeededVault({
      'Note.md': '---\naliases: [Nickname]\n---\n\n# Note\n',
      'Ref.md': 'see [[Nickname]] and [[Note]]\n',
    })
    await useAppStore.getState().renameNote('Note.md', 'New.md')
    // The alias still belongs to the note; only the name changed.
    expect(written('Ref.md')).toEqual(['Nickname', 'New'])
  })

  describe('while a big note has a deferred parse', () => {
    // A note big enough that parsing it costs more than the per-keystroke
    // budget, so the store defers its reparse while typing — leaving
    // `parsed.links` describing text that is no longer there.
    const FILLER = Array.from({ length: 14_000 }, (_, i) => `${i}. A plain line of journal prose without any links at all.`).join('\n') + '\n'
    // After 101 characters are inserted at the top, the stale link offsets
    // land on the prose word "xHubyyy" instead of on `[[Hub]]`.
    const PROSE = 'z'.repeat(10) + 'xHubyyy' + 'w'.repeat(89) + '\n'
    const JOURNAL = FILLER + PROSE + 'See [[Hub]].\n'

    async function seedAndDeferParse(): Promise<void> {
      await openSeededVault({ 'Journal.md': JOURNAL, 'Hub.md': '# Hub\n' })
      // First keystroke: parsed and timed, and it proves expensive.
      useAppStore.getState().setNoteContent('Journal.md', JOURNAL + 'x')
      // Second keystroke, before the settle: the parse is deferred, so
      // `parsed.links` still carries offsets for the old text.
      useAppStore.getState().setNoteContent('Journal.md', 'A'.repeat(100) + '\n' + JOURNAL + 'x')
      const note = useAppStore.getState().notes.get('Journal.md')!
      expect(note.content.startsWith('AAAA')).toBe(true)
      expect(note.parsed.links[0]!.start).toBeLessThan(FILLER.length + PROSE.length + 10)
    }

    it('never splices the new name into prose at the stale offsets', async () => {
      await seedAndDeferParse()
      await useAppStore.getState().renameNote('Hub.md', 'Hub2.md')
      const tail = useAppStore.getState().notes.get('Journal.md')!.content.slice(-140)
      // This is what it used to do: "xHubyyy" three lines up became "xHub2yyy".
      expect(tail).not.toContain('xHub2yyy')
    })

    it('still rewrites the link that really pointed at the renamed note', async () => {
      await seedAndDeferParse()
      await useAppStore.getState().renameNote('Hub.md', 'Hub2.md')
      const tail = useAppStore.getState().notes.get('Journal.md')!.content.slice(-140)
      expect(tail).toContain('[[Hub2]]')
      expect(useAppStore.getState().index.unresolved.size).toBe(0)
    })
  })
})


describe('where an edit can be lost, and now is not', () => {
  /** Make the adapter's write wait until told, so a save can be caught in flight. */
  function holdWrites(adapter: VaultAdapter): { release: () => void; failWith?: (error: Error) => void } {
    const raw = adapter.write.bind(adapter)
    let release = (): void => {}
    let failure: Error | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    adapter.write = async (path, content) => {
      await gate
      if (failure) throw failure
      await raw(path, content)
    }
    return { release, failWith: (error) => { failure = error } }
  }

  it('a remote rename of a note with an unsaved edit still gets that edit written', async () => {
    await openSeededVault({ 'A.md': 'original\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().setNoteContent('A.md', 'original\nUNSAVED EDIT\n')

    // Another device renamed the file; the server already moved it and now
    // says so. The edit moves with the note — and so must its dirty flag, or
    // saveAll and the unload flush look for A.md, find nothing, and drop it.
    await adapter.rename('A.md', 'Renamed.md')
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'A.md', to: 'Renamed.md' })
    // Nobody calls saveAll here: the rename itself has to get the edit written.
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    expect(await adapter.read('Renamed.md')).toContain('UNSAVED EDIT')
    expect(useAppStore.getState().saving.size).toBe(0)
  })

  it('a remote rename while a save is in flight ends with nothing left "saving" and no file at the old name', async () => {
    await openSeededVault({ 'A.md': 'original\n' })
    const adapter = useAppStore.getState().adapter!
    const gate = holdWrites(adapter)
    useAppStore.getState().setNoteContent('A.md', 'original\nEDIT\n')
    const inFlight = useAppStore.getState().saveNote('A.md')

    await adapter.rename('A.md', 'Renamed.md')
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'A.md', to: 'Renamed.md' })
    gate.release()
    await inFlight
    await vi.waitFor(() => expect(useAppStore.getState().saving.size).toBe(0))

    // The old write finished after the rename: it must neither resurrect the
    // old file nor leave "Saving…" showing forever for the new one.
    expect({ old: await adapter.exists('A.md'), renamed: await adapter.read('Renamed.md'), dirty: [...useAppStore.getState().dirty] }).toEqual({
      old: false,
      renamed: 'original\nEDIT\n',
      dirty: [],
    })
  })

  it('a remote rename keeps the persisted starred list pointing at the new name', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    useAppStore.getState().toggleStar('A.md')
    await useAppStore.getState().adapter!.rename('A.md', 'B.md')
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'A.md', to: 'B.md' })
    expect(useAppStore.getState().starred).toEqual(['B.md'])
    expect(JSON.parse(localStorage.getItem('spacelink.starred@demo:Test vault')!)).toEqual(['B.md'])
  })

  it('a sign-in refused while only watching is told to the reader, as a refused save is', async () => {
    // The remote adapter says this when the server stops accepting its
    // credential. A reader who never saves would otherwise never hear it,
    // while the notes on screen silently stopped updating.
    await openSeededVault({ 'A.md': 'a\n' })
    await useAppStore.getState().applyVaultChange({ type: 'refused', message: 'That sign-in is no longer valid. Sign in again.' })
    const toast = useAppStore.getState().toasts.at(-1)
    expect(toast?.kind).toBe('error')
    expect(toast?.message).toContain('That sign-in is no longer valid. Sign in again.')
    expect(toast?.message).toContain('Connect to a server')
    expect(useAppStore.getState().notes.has('A.md')).toBe(true)
  })

  it('a remote delete blanks the tab, so keystrokes are not swallowed by a note that is gone', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().openPath('A.md')
    expect(useAppStore.getState().activeTab()?.path).toBe('A.md')

    await adapter.remove('A.md')
    await useAppStore.getState().applyVaultChange({ type: 'remove', path: 'A.md' })

    useAppStore.getState().setNoteContent('A.md', 'typed after the remote delete\n')
    const state = useAppStore.getState()
    expect({ tab: state.activeTab()?.path ?? null, dirty: [...state.dirty], has: state.notes.has('A.md') }).toEqual({
      tab: null,
      dirty: [],
      has: false,
    })
  })

  it('a remote delete of a note with an unsaved edit keeps the edit, and the next save puts the file back', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().setNoteContent('A.md', 'a\nUNSAVED\n')

    await adapter.remove('A.md')
    await useAppStore.getState().applyVaultChange({ type: 'remove', path: 'A.md' })

    // The other device's delete does not take this device's unsaved text with
    // it: the note stays, still marked, and the reader is told.
    const state = useAppStore.getState()
    expect({ has: state.notes.has('A.md'), dirty: state.dirty.has('A.md'), tab: state.activeTab()?.path }).toEqual({
      has: true,
      dirty: true,
      tab: 'A.md',
    })
    expect(state.toasts.some((toast) => toast.message.includes('changed elsewhere'))).toBe(true)
    await useAppStore.getState().saveAll()
    expect(await adapter.read('A.md')).toBe('a\nUNSAVED\n')
  })

  it('⌘S on a clean note, then a remote rename mid-write, does not leave the new name "Saving…" forever', async () => {
    await openSeededVault({ 'A.md': 'clean\n' })
    const adapter = useAppStore.getState().adapter!
    const gate = holdWrites(adapter)
    // The Save command does not check the flag: a clean note can be mid-write.
    const inFlight = useAppStore.getState().saveNote('A.md')
    expect(useAppStore.getState().saving.has('A.md')).toBe(true)

    await adapter.rename('A.md', 'Renamed.md')
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'A.md', to: 'Renamed.md' })
    gate.release()
    await inFlight

    // Nothing is dirty, so no save runs for the new name — and nothing must be
    // waiting for one: the tab's dot and the status bar both read this set.
    expect([...useAppStore.getState().saving]).toEqual([])
  })

  it('two autosaves landing out of order leave the newest text on disk, not the oldest', async () => {
    vi.useFakeTimers()
    await openSeededVault({ 'A.md': 'v0\n' })
    useAppStore.getState().updateSettings({ autosaveDelay: 200 })
    const adapter = useAppStore.getState().adapter!
    const raw = adapter.write.bind(adapter)
    // A backend where an earlier request can finish after a later one.
    adapter.write = (path, content) =>
      new Promise<void>((resolve) => {
        setTimeout(() => void raw(path, content).then(resolve), content.includes('v1') ? 1_000 : 100)
      })

    useAppStore.getState().setNoteContent('A.md', 'v1\n')
    await vi.advanceTimersByTimeAsync(250) // save #1 starts, slow
    useAppStore.getState().setNoteContent('A.md', 'v2\n')
    await vi.advanceTimersByTimeAsync(250) // save #2 starts, fast, lands
    await vi.advanceTimersByTimeAsync(2_000) // #1 lands last — and is noticed

    const state = useAppStore.getState()
    expect({ onDisk: await adapter.read('A.md'), dirty: state.dirty.has('A.md'), saving: state.saving.size }).toEqual({
      onDisk: 'v2\n',
      dirty: false,
      saving: 0,
    })
  })

  it('deleting a note while its save is in flight does not bring the file back', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    const gate = holdWrites(adapter)

    useAppStore.getState().setNoteContent('A.md', 'a\nmore\n')
    const saving = useAppStore.getState().saveNote('A.md')
    await useAppStore.getState().deleteNote('A.md')
    expect(useAppStore.getState().notes.has('A.md')).toBe(false)
    gate.release()
    await saving

    expect(await adapter.exists('A.md')).toBe(false)
  })

  it('createNote never writes over a file that is on disk but unknown to the store', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    // Created by another program while the app was open: a directory vault
    // has no change feed, so the store never heard of it.
    await adapter.write('Ideas.md', 'IMPORTANT NOTES WRITTEN OUTSIDE THE APP\n')

    const made = await useAppStore.getState().createNote('Ideas')

    expect(await adapter.read('Ideas.md')).toContain('IMPORTANT NOTES WRITTEN OUTSIDE THE APP')
    expect(made).toBe('Ideas 1.md')
  })

  it('openDailyNote opens today’s note when it exists only on disk, rather than replacing it', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    const today = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const path = `Daily/${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.md`
    await adapter.write(path, '# today\n\nWRITTEN FROM ANOTHER APP\n')

    await useAppStore.getState().openDailyNote()

    expect(await adapter.read(path)).toContain('WRITTEN FROM ANOTHER APP')
    expect(useAppStore.getState().notes.get(path)?.content).toContain('WRITTEN FROM ANOTHER APP')
    expect(useAppStore.getState().activeTab()?.path).toBe(path)
  })

  it('an edit typed while the next vault is being listed still reaches the vault it belongs to', async () => {
    vi.useFakeTimers()
    await openSeededVault({ 'Welcome.md': 'old vault text\n' })
    const previous = useAppStore.getState().adapter!
    const next = createMemoryVault({ 'Other.md': 'x\n' }, { name: 'On disk' })
    const list = next.list.bind(next)
    next.list = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return list()
    }

    const opening = useAppStore.getState().openVault(next)
    await vi.advanceTimersByTimeAsync(50) // saveAll done; list() still walking
    useAppStore.getState().setNoteContent('Welcome.md', 'old vault text\nTYPED DURING SWITCH\n')
    await vi.advanceTimersByTimeAsync(2_000)
    await opening

    expect(await previous.read('Welcome.md')).toBe('old vault text\nTYPED DURING SWITCH\n')
    expect(useAppStore.getState().toasts.some((toast) => toast.kind === 'error')).toBe(false)
  })

  it('an edit that cannot be flushed before the switch is at least reported, not dropped in silence', async () => {
    vi.useFakeTimers()
    await openSeededVault({ 'Welcome.md': 'old vault text\n' })
    const previous = useAppStore.getState().adapter!
    const next = createMemoryVault({ 'Other.md': 'x\n' }, { name: 'On disk' })
    const list = next.list.bind(next)
    next.list = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return list()
    }

    const opening = useAppStore.getState().openVault(next)
    await vi.advanceTimersByTimeAsync(50)
    previous.write = async () => {
      throw new Error('disk full')
    }
    useAppStore.getState().setNoteContent('Welcome.md', 'old vault text\nTYPED DURING SWITCH\n')
    await vi.advanceTimersByTimeAsync(2_000)
    await opening

    expect(useAppStore.getState().toasts.some((toast) => toast.kind === 'error' && toast.message.includes('Welcome.md'))).toBe(true)
    expect(useAppStore.getState().adapter).toBe(next)
  })

  describe('a big note whose parse is deferred', () => {
    const HUGE = ['# Journal', '', ...Array.from({ length: 14_000 }, (_, i) => `${i}. A line that links [[Hub]] and tags #jurnal.`), ''].join('\n')

    it('still gets its parse and the index settled after createNote', async () => {
      // performance.now stays real, so the parse can prove itself slow.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
      await openSeededVault({ 'Journal.md': HUGE, 'Hub.md': '# Hub\n' })
      useAppStore.getState().setNoteContent('Journal.md', HUGE + 'x') // timed: proves slow
      const parsedBefore = useAppStore.getState().notes.get('Journal.md')!.parsed
      useAppStore.getState().setNoteContent('Journal.md', HUGE + 'x\n[[Brand New Link]]\n') // deferred
      expect(useAppStore.getState().notes.get('Journal.md')!.parsed).toBe(parsedBefore)

      // createNote used to clear the "still owes a parse" set while the note
      // was still stale, so the link typed above was never seen by anything.
      await useAppStore.getState().createNote('Scratch.md')
      await vi.advanceTimersByTimeAsync(2_000)

      const state = useAppStore.getState()
      expect(state.notes.get('Journal.md')!.parsed.links.some((link) => link.target === 'Brand New Link')).toBe(true)
      expect(state.index.unresolved.has('brand new link')).toBe(true)
    })

    it('still gets its parse and the index settled after deleteNote', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
      await openSeededVault({ 'Journal.md': HUGE, 'Hub.md': '# Hub\n', 'Gone.md': 'bye\n' })
      useAppStore.getState().setNoteContent('Journal.md', HUGE + 'x') // timed: proves slow
      const parsedBefore = useAppStore.getState().notes.get('Journal.md')!.parsed
      useAppStore.getState().setNoteContent('Journal.md', HUGE + 'x\n[[Brand New Link]]\n') // deferred
      expect(useAppStore.getState().notes.get('Journal.md')!.parsed).toBe(parsedBefore)

      await useAppStore.getState().deleteNote('Gone.md')
      await vi.advanceTimersByTimeAsync(2_000)

      const state = useAppStore.getState()
      expect(state.notes.has('Gone.md')).toBe(false)
      expect(state.notes.get('Journal.md')!.parsed.links.some((link) => link.target === 'Brand New Link')).toBe(true)
      expect(state.index.unresolved.has('brand new link')).toBe(true)
    })
  })
})

describe('changes from other devices that land while this one is busy', () => {
  /** A change feed on a memory vault, as the sync server's adapter has one. */
  function withFeed(adapter: VaultAdapter): {
    emit: (change: VaultChange) => void
    listening: () => number
    subscriptions: () => { subscribed: number; unsubscribed: number }
  } {
    const listeners = new Set<(change: VaultChange) => void>()
    let subscribed = 0
    let unsubscribed = 0
    adapter.watch = (listener) => {
      subscribed += 1
      listeners.add(listener)
      return () => {
        unsubscribed += 1
        listeners.delete(listener)
      }
    }
    return {
      emit: (change) => {
        for (const listener of [...listeners]) listener(change)
      },
      listening: () => listeners.size,
      subscriptions: () => ({ subscribed, unsubscribed }),
    }
  }

  /** Count what the store asks the adapter to list and read. */
  function countReads(adapter: VaultAdapter): { lists: number; reads: string[] } {
    const counts = { lists: 0, reads: [] as string[] }
    const list = adapter.list.bind(adapter)
    const read = adapter.read.bind(adapter)
    adapter.list = async () => {
      counts.lists += 1
      return list()
    }
    adapter.read = async (path) => {
      counts.reads.push(path)
      return read(path)
    }
    return counts
  }

  /** The conflict copy the store holds for `stem`, if any. */
  function copyOf(stem: string): NotePath | undefined {
    return [...useAppStore.getState().notes.keys()].find((path) => path.startsWith(`${stem} (conflict `))
  }

  it('an attachment saved on another device is listed without reloading the vault', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    const counts = countReads(adapter)
    useAppStore.getState().setNoteContent('A.md', 'a\ntyped, not saved yet\n')

    await adapter.writeBinary('pics/pasted.png', new Blob(['png bytes'], { type: 'image/png' }))
    await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'pics/pasted.png' })

    const state = useAppStore.getState()
    expect({
      lists: counts.lists,
      reads: counts.reads,
      attachments: state.attachments.map((file) => file.path),
      typed: state.notes.get('A.md')?.content,
      dirty: [...state.dirty],
      loading: state.loading,
    }).toEqual({
      lists: 0,
      reads: [],
      attachments: ['pics/pasted.png'],
      typed: 'a\ntyped, not saved yet\n',
      dirty: ['A.md'],
      loading: false,
    })
  })

  it('an attachment deleted or renamed on another device leaves the listing, or moves in it', async () => {
    const adapter = createMemoryVault({ 'A.md': 'a\n' }, { name: 'Test vault' })
    await adapter.writeBinary('old.png', new Blob(['x'], { type: 'image/png' }))
    await adapter.writeBinary('gone.png', new Blob(['y'], { type: 'image/png' }))
    await useAppStore.getState().openVault(adapter)
    const counts = countReads(adapter)

    await useAppStore.getState().applyVaultChange({ type: 'remove', path: 'gone.png' })
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'old.png', to: 'pics/new.png' })

    expect({ attachments: useAppStore.getState().attachments.map((file) => file.path), lists: counts.lists }).toEqual({
      attachments: ['pics/new.png'],
      lists: 0,
    })
  })

  it('an attachment change does not close and reopen the change feed', async () => {
    const adapter = createMemoryVault({ 'A.md': 'a\n' }, { name: 'Test vault' })
    const feed = withFeed(adapter)
    await useAppStore.getState().openVault(adapter)

    feed.emit({ type: 'upsert', path: 'pasted.png' })
    await vi.waitFor(() => expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual(['pasted.png']))

    expect(feed.subscriptions()).toEqual({ subscribed: 1, unsubscribed: 0 })
  })

  it('reloading the same vault keeps its change feed open', async () => {
    const adapter = createMemoryVault({ 'A.md': 'a\n' }, { name: 'Test vault' })
    const feed = withFeed(adapter)
    await useAppStore.getState().openVault(adapter)
    await useAppStore.getState().reloadVault()
    expect({ ...feed.subscriptions(), listening: feed.listening() }).toEqual({ subscribed: 1, unsubscribed: 0, listening: 1 })
  })

  it('reloading keeps text typed while the vault is being read, and saves it once the reload is done', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let typed = false
    adapter.read = async (path) => {
      const text = await read(path)
      if (!typed) {
        typed = true
        useAppStore.getState().setNoteContent('A.md', 'a\nTYPED DURING RELOAD\n')
      }
      return text
    }

    await useAppStore.getState().reloadVault()

    expect(useAppStore.getState().notes.get('A.md')?.content).toBe('a\nTYPED DURING RELOAD\n')
    await vi.waitFor(async () => expect(await read('A.md')).toBe('a\nTYPED DURING RELOAD\n'))
    await vi.waitFor(() => expect([...useAppStore.getState().dirty]).toEqual([]))
  })

  it('reloading does not put back the text of a note whose save landed while the vault was being read', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let saved = false
    adapter.read = async (path) => {
      const text = await read(path)
      // A's line has been read: typed and saved after it, as an autosave does.
      if (path === 'A.md' && !saved) {
        saved = true
        useAppStore.getState().setNoteContent('A.md', 'a\nSAVED DURING RELOAD\n')
        await useAppStore.getState().saveNote('A.md')
      }
      return text
    }

    await useAppStore.getState().reloadVault()

    expect(useAppStore.getState().notes.get('A.md')?.content).toBe('a\nSAVED DURING RELOAD\n')
  })

  it('a live change applied while the vault is being reloaded is not replaced by the older text read before it', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let changed = false
    adapter.read = async (path) => {
      const text = await read(path)
      if (path === 'B.md' && !changed) {
        // A has already been read for the reload. Another device saves it now,
        // and the change feed delivers that while the reload is still running.
        changed = true
        await adapter.write('A.md', 'a\nFROM ANOTHER DEVICE\n')
        await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'A.md' })
      }
      return text
    }

    await useAppStore.getState().reloadVault()

    expect(useAppStore.getState().notes.get('A.md')?.content).toBe('a\nFROM ANOTHER DEVICE\n')
  })

  it('does not list what came and went elsewhere while the vault was being reloaded', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    // Made on another device, and in the listing this reload starts with.
    await adapter.write('Brief.md', 'brief\n')
    await adapter.write('brief.canvas', '{}')
    const read = adapter.read.bind(adapter)
    let went = false
    adapter.read = async (path) => {
      const text = await read(path)
      if (path === 'Brief.md' && !went) {
        went = true
        for (const name of ['Brief.md', 'brief.canvas']) {
          await adapter.remove(name)
          await useAppStore.getState().applyVaultChange({ type: 'remove', path: name })
        }
      }
      return text
    }

    await useAppStore.getState().reloadVault()

    await vi.waitFor(() => {
      const state = useAppStore.getState()
      expect([[...state.notes.keys()], state.attachments.map((file) => file.path)]).toEqual([['A.md'], []])
    })
  })

  it('reloading over an unsaved edit to a note changed elsewhere keeps the edit as a conflict copy', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let raced = false
    adapter.read = async (path) => {
      if (path === 'A.md' && !raced) {
        // Another device saves A, and the reader types in A, while the reload
        // is on its way to reading it: the vault now holds a version the
        // unsaved edit was not made on.
        raced = true
        await adapter.write('A.md', 'a\nFROM ANOTHER DEVICE\n')
        useAppStore.getState().setNoteContent('A.md', 'a\nTYPED HERE\n')
      }
      return read(path)
    }

    await useAppStore.getState().reloadVault()

    const copy = copyOf('A')
    expect(copy).toBeDefined()
    const state = useAppStore.getState()
    expect({
      original: state.notes.get('A.md')?.content,
      originalDirty: state.dirty.has('A.md'),
      copy: state.notes.get(copy!)?.content,
      tab: state.activeTab()?.path,
    }).toEqual({ original: 'a\nFROM ANOTHER DEVICE\n', originalDirty: false, copy: 'a\nTYPED HERE\n', tab: copy })
    expect(state.toasts.some((toast) => toast.message.includes('edited on another device'))).toBe(true)
    await vi.waitFor(async () => expect(await read(copy!)).toBe('a\nTYPED HERE\n'))
    expect(await read('A.md')).toBe('a\nFROM ANOTHER DEVICE\n')
  })

  it('a keystroke made while a change from another device is being read is kept, as a conflict copy', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reading = false
    adapter.read = async (path) => {
      reading = true
      await gate
      return read(path)
    }

    await adapter.write('A.md', 'a\nFROM ANOTHER DEVICE\n')
    const applying = useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'A.md' })
    await vi.waitFor(() => expect(reading).toBe(true))
    useAppStore.getState().setNoteContent('A.md', 'a\nTYPED DURING THE READ\n')
    release()
    await applying

    const copy = copyOf('A')
    expect(copy).toBeDefined()
    const state = useAppStore.getState()
    expect({
      original: state.notes.get('A.md')?.content,
      originalDirty: state.dirty.has('A.md'),
      copy: state.notes.get(copy!)?.content,
      tab: state.activeTab()?.path,
    }).toEqual({ original: 'a\nFROM ANOTHER DEVICE\n', originalDirty: false, copy: 'a\nTYPED DURING THE READ\n', tab: copy })
    await vi.waitFor(async () => expect(await read(copy!)).toBe('a\nTYPED DURING THE READ\n'))
  })

  it('a conflict copy the store names for a note with a very long name still fits on the disk', async () => {
    // A file name has a limit, 255 bytes on every common file system. A copy
    // named by tacking the suffix onto a stem already near it could never be
    // written, and the typed text would then live only in this window.
    const stem = 'é'.repeat(120) // 240 bytes
    const long = `${stem}.md`
    await openSeededVault({ [long]: 'a\n' })
    useAppStore.getState().openPath(long)
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reading = false
    adapter.read = async (path) => {
      reading = true
      await gate
      return read(path)
    }

    await adapter.write(long, 'a\nFROM ANOTHER DEVICE\n')
    const applying = useAppStore.getState().applyVaultChange({ type: 'upsert', path: long })
    await vi.waitFor(() => expect(reading).toBe(true))
    useAppStore.getState().setNoteContent(long, 'a\nTYPED DURING THE READ\n')
    release()
    await applying

    const copy = [...useAppStore.getState().notes.keys()].find((path) => path.includes('(conflict '))
    expect(copy).toBeDefined()
    expect(new TextEncoder().encode(copy!).length).toBeLessThanOrEqual(255)
    expect(copy!.startsWith('é')).toBe(true)
    expect(useAppStore.getState().notes.get(copy!)?.content).toBe('a\nTYPED DURING THE READ\n')
  })

  it('a keystroke made while a change that left the note as it was is being read stays where it was typed', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reading = false
    adapter.read = async (path) => {
      reading = true
      await gate
      return read(path)
    }

    const applying = useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'A.md' })
    await vi.waitFor(() => expect(reading).toBe(true))
    useAppStore.getState().setNoteContent('A.md', 'a\nTYPED\n')
    release()
    await applying

    const state = useAppStore.getState()
    expect({ text: state.notes.get('A.md')?.content, dirty: [...state.dirty], copy: copyOf('A') ?? null, tab: state.activeTab()?.path }).toEqual({
      text: 'a\nTYPED\n',
      dirty: ['A.md'],
      copy: null,
      tab: 'A.md',
    })
  })

  it('a note deleted on another device after it was announced changed leaves the store too', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    await adapter.remove('A.md')
    await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'A.md' })
    expect(useAppStore.getState().notes.has('A.md')).toBe(false)
  })

  it('a note that cannot be read for another reason is left alone', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    adapter.read = async () => {
      throw new Error('Could not reach the server')
    }
    await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'A.md' })
    expect(useAppStore.getState().notes.get('A.md')?.content).toBe('a\n')
  })

  it('a delete refused because the note changed elsewhere keeps the note, shows the newer version, and says so', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    await adapter.write('A.md', 'a\nNEWER, FROM ANOTHER DEVICE\n')
    adapter.remove = async (path) => {
      throw new RemoteDeleteConflict(path)
    }

    await useAppStore.getState().deleteNote('A.md')

    const state = useAppStore.getState()
    expect({ text: state.notes.get('A.md')?.content, tab: state.activeTab()?.path, dirty: [...state.dirty] }).toEqual({
      text: 'a\nNEWER, FROM ANOTHER DEVICE\n',
      tab: 'A.md',
      dirty: [],
    })
    expect(state.toasts.at(-1)?.message).toContain('so it was not deleted')
    expect(state.toasts.some((toast) => toast.message.startsWith('Deleted'))).toBe(false)
  })

  it('a delete refused over an unsaved edit keeps the edit', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    useAppStore.getState().setNoteContent('A.md', 'a\nUNSAVED\n')
    await adapter.write('A.md', 'a\nNEWER, FROM ANOTHER DEVICE\n')
    adapter.remove = async (path) => {
      throw new RemoteDeleteConflict(path)
    }

    await useAppStore.getState().deleteNote('A.md')

    expect({ text: useAppStore.getState().notes.get('A.md')?.content, dirty: [...useAppStore.getState().dirty] }).toEqual({
      text: 'a\nUNSAVED\n',
      dirty: ['A.md'],
    })
  })

  it('a sign-in refused while watching stops the store following the vault', async () => {
    const adapter = createMemoryVault({ 'A.md': 'a\n' }, { name: 'Test vault' })
    const feed = withFeed(adapter)
    await useAppStore.getState().openVault(adapter)

    feed.emit({ type: 'refused', message: 'That sign-in is no longer valid. Sign in again.' })
    await vi.waitFor(() => expect(useAppStore.getState().toasts.some((toast) => toast.kind === 'error')).toBe(true))

    expect(feed.listening()).toBe(0)
  })

  /**
   * A write that fails the way the sync adapter's does when the note changed
   * elsewhere: the server keeps its version, this device's goes into a copy,
   * and the copy is announced.
   */
  function refuseNextWrite(adapter: VaultAdapter): { release: () => void; copyPath: NotePath } {
    const raw = adapter.write.bind(adapter)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const copyPath = 'A (conflict 2026-12-21 10-00-00 abcd).md'
    let refused = false
    adapter.write = async (path, content) => {
      if (refused) return raw(path, content)
      refused = true
      await gate
      await raw(copyPath, content)
      void useAppStore.getState().applyVaultChange({ type: 'upsert', path: copyPath })
      throw new RemoteConflict(path, copyPath, content)
    }
    return { release, copyPath }
  }

  it('a conflict on a remote rename while the save was in flight makes no copy and tells nobody of a conflict', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    const refusal = refuseNextWrite(adapter)
    useAppStore.getState().setNoteContent('A.md', 'a\nEDIT\n')
    const saving = useAppStore.getState().saveNote('A.md')

    await adapter.rename('A.md', 'Start.md')
    await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'A.md', to: 'Start.md' })
    refusal.release()
    await saving
    await vi.waitFor(() => expect(useAppStore.getState().saving.size).toBe(0))
    await new Promise((resolve) => setTimeout(resolve, 20))

    const state = useAppStore.getState()
    expect({
      notes: [...state.notes.keys()].sort(),
      copyOnDisk: await adapter.exists(refusal.copyPath),
      start: await adapter.read('Start.md'),
      conflictToast: state.toasts.some((toast) => toast.message.includes('edited on another device')),
    }).toEqual({ notes: ['Start.md'], copyOnDisk: false, start: 'a\nEDIT\n', conflictToast: false })
  })

  it('a conflict on a note deleted elsewhere while the save was in flight leaves no ghost of it', async () => {
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    const adapter = useAppStore.getState().adapter!
    const refusal = refuseNextWrite(adapter)
    useAppStore.getState().setNoteContent('A.md', 'a\nEDIT\n')
    const saving = useAppStore.getState().saveNote('A.md')

    await adapter.remove('A.md')
    await useAppStore.getState().applyVaultChange({ type: 'remove', path: 'A.md' })
    refusal.release()
    await saving

    await vi.waitFor(() => expect(useAppStore.getState().notes.get(refusal.copyPath)?.content).toBe('a\nEDIT\n'))
    expect(useAppStore.getState().notes.has('A.md')).toBe(false)
  })

  it('after a conflict where the reader kept typing, the latest text goes to the copy and the tabs follow it', async () => {
    await openSeededVault({ 'A.md': 'base\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    await adapter.write('A.md', 'SERVER VERSION\n')
    const refusal = refuseNextWrite(adapter)

    useAppStore.getState().setNoteContent('A.md', 'v1\n')
    const saving = useAppStore.getState().saveNote('A.md')
    useAppStore.getState().setNoteContent('A.md', 'v1\nTYPED DURING SAVE\n')
    refusal.release()
    await saving

    // The original is the other device's version again, and nothing of this
    // device's is pending against it; everything typed is in the copy, which
    // is where the reader goes on typing.
    let state = useAppStore.getState()
    expect({
      original: state.notes.get('A.md')?.content,
      originalDirty: state.dirty.has('A.md'),
      copy: state.notes.get(refusal.copyPath)?.content,
      tab: state.activeTab()?.path,
    }).toEqual({
      original: 'SERVER VERSION\n',
      originalDirty: false,
      copy: 'v1\nTYPED DURING SAVE\n',
      tab: refusal.copyPath,
    })
    await vi.waitFor(async () => expect(await read(refusal.copyPath)).toBe('v1\nTYPED DURING SAVE\n'))
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    useAppStore.getState().setNoteContent(refusal.copyPath, 'v1\nTYPED DURING SAVE\nand on\n')
    await useAppStore.getState().saveAll()
    state = useAppStore.getState()
    expect({ original: await read('A.md'), copy: await read(refusal.copyPath), dirty: [...state.dirty] }).toEqual({
      original: 'SERVER VERSION\n',
      copy: 'v1\nTYPED DURING SAVE\nand on\n',
      dirty: [],
    })
  })

  it('a second refused save of the same note does not put the version from the other device into its copy', async () => {
    await openSeededVault({ 'A.md': 'base\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    const raw = adapter.write.bind(adapter)
    const read = adapter.read.bind(adapter)
    await raw('A.md', 'SERVER VERSION\n')
    // Two saves of A in flight at once, as an autosave that fires while the
    // previous one is still on its way makes; the server refuses both.
    const gates: (() => void)[] = []
    let refusals = 0
    adapter.write = async (path, content) => {
      if (path !== 'A.md') return raw(path, content)
      refusals += 1
      const copy = `A (conflict 2026-12-21 10-00-0${refusals} abcd).md`
      await new Promise<void>((resolve) => gates.push(resolve))
      await raw(copy, content)
      void useAppStore.getState().applyVaultChange({ type: 'upsert', path: copy })
      throw new RemoteConflict(path, copy, content)
    }

    useAppStore.getState().setNoteContent('A.md', 'v1\n')
    const first = useAppStore.getState().saveNote('A.md')
    useAppStore.getState().setNoteContent('A.md', 'v1\nv2\n')
    const second = useAppStore.getState().saveNote('A.md')
    await vi.waitFor(() => expect(gates.length).toBe(2))
    gates[0]!()
    await first
    gates[1]!()
    await second
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    expect({
      original: await read('A.md'),
      first: await read('A (conflict 2026-12-21 10-00-01 abcd).md'),
      second: await read('A (conflict 2026-12-21 10-00-02 abcd).md'),
      shown: useAppStore.getState().notes.get('A.md')?.content,
    }).toEqual({ original: 'SERVER VERSION\n', first: 'v1\nv2\n', second: 'v1\nv2\n', shown: 'SERVER VERSION\n' })
  })

  it('after a conflict with nothing typed since, the original shows the version from the other device and the tab stays on it', async () => {
    await openSeededVault({ 'A.md': 'base\n' })
    useAppStore.getState().openPath('A.md')
    const adapter = useAppStore.getState().adapter!
    await adapter.write('A.md', 'SERVER VERSION\n')
    const refusal = refuseNextWrite(adapter)

    useAppStore.getState().setNoteContent('A.md', 'v1\n')
    const saving = useAppStore.getState().saveNote('A.md')
    refusal.release()
    await saving
    await vi.waitFor(() => expect(useAppStore.getState().notes.get(refusal.copyPath)?.content).toBe('v1\n'))

    const state = useAppStore.getState()
    expect({ original: state.notes.get('A.md')?.content, dirty: [...state.dirty], tab: state.activeTab()?.path }).toEqual({
      original: 'SERVER VERSION\n',
      dirty: [],
      tab: 'A.md',
    })
  })
})

describe('two devices on a real sync server', () => {
  const TOKEN = 'c'.repeat(43)
  let vault: string
  let listener: Server
  let origin: string
  let stopWatching: AbortController
  let stopServing: () => Promise<void>

  beforeAll(async () => {
    vault = await mkdtemp(join(tmpdir(), 'spacelink-store-'))
    const sync = createSyncServer({ vault, token: TOKEN, distDir: join(vault, '__no_dist__') })
    listener = createServer((request, response) => void sync.handle(request, response))
    stopServing = () => sync.stopServing(listener)
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', () => resolve()))
    const address = listener.address()
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    stopWatching = new AbortController()
    void sync.startWatching(stopWatching.signal)
  })

  afterAll(async () => {
    stopWatching.abort()
    await stopServing()
    await rm(vault, { recursive: true, force: true })
  })

  beforeEach(async () => {
    for (const name of await readdir(vault)) await rm(join(vault, name), { recursive: true, force: true })
    await writeFile(join(vault, 'Home.md'), 'line one\n')
  })

  /** Every note on the server's disk, by name. */
  async function onDisk(): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    for (const name of (await readdir(vault)).filter((entry) => entry.endsWith('.md')).sort()) {
      files[name] = await readFile(join(vault, name), 'utf8')
    }
    return files
  }

  /** Open the vault as this device, with Home.md in the active tab. */
  async function openAsThisDevice(): Promise<void> {
    await useAppStore.getState().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    useAppStore.getState().openPath('Home.md')
  }

  it('a conflict where the reader kept typing during the save loses neither version, and the reader types on in the copy', async () => {
    await openAsThisDevice()
    const other = await createRemoteVault({ url: origin, token: TOKEN })

    useAppStore.getState().setNoteContent('Home.md', 'line one\nA1\n')
    await other.write('Home.md', 'line one\nB VERSION\n')
    const saving = useAppStore.getState().saveNote('Home.md')
    // Typed while the refused save is on its way.
    useAppStore.getState().setNoteContent('Home.md', 'line one\nA1\nA2\n')
    await saving
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    const copy = useAppStore.getState().activeTab()?.path ?? ''
    expect(copy).toMatch(/^Home \(conflict .+\)\.md$/)
    useAppStore.getState().setNoteContent(copy, 'line one\nA1\nA2\nA3\n')
    await useAppStore.getState().saveAll()

    const state = useAppStore.getState()
    expect({ disk: await onDisk(), shown: state.notes.get('Home.md')?.content, dirty: [...state.dirty] }).toEqual({
      disk: { [copy]: 'line one\nA1\nA2\nA3\n', 'Home.md': 'line one\nB VERSION\n' },
      shown: 'line one\nB VERSION\n',
      dirty: [],
    })
  })

  it('a keystroke made while a save from another device is being read is kept, and that save is not written over', async () => {
    await openAsThisDevice()
    const other = await createRemoteVault({ url: origin, token: TOKEN })

    await other.write('Home.md', 'line one\nB LINE\n')
    const applying = useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'Home.md' })
    // The read of the other device's version is on its way.
    useAppStore.getState().setNoteContent('Home.md', 'line one\nTYPED HERE\n')
    await applying
    await useAppStore.getState().saveAll()
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    const disk = await onDisk()
    const copies = Object.keys(disk).filter((name) => name.startsWith('Home (conflict '))
    expect({ home: disk['Home.md'], copies: copies.map((name) => disk[name]) }).toEqual({
      home: 'line one\nB LINE\n',
      copies: ['line one\nTYPED HERE\n'],
    })
  })

  it('a rename refused because another device took the name puts the note back, and never writes over that device’s note', async () => {
    await writeFile(join(vault, 'Untitled.md'), '# Untitled\n\nmy draft\n')
    await writeFile(join(vault, 'Index.md'), 'See [[Untitled]].\n')
    await openAsThisDevice()
    useAppStore.getState().openPath('Untitled.md')
    // Made on another device a moment ago; this one has not heard yet.
    const other = await createRemoteVault({ url: origin, token: TOKEN })
    await other.write('Budget.md', '# Budget\n\nan hour of work on another PC\n')

    await useAppStore.getState().renameNote('Untitled.md', 'Budget.md')
    const after = useAppStore.getState()
    expect({
      notes: [...after.notes.keys()].sort(),
      dirty: [...after.dirty],
      tab: after.activeTab()?.path,
      index: after.notes.get('Index.md')?.content,
      toast: after.toasts.some((toast) => /could not rename/i.test(toast.message)),
    }).toEqual({
      notes: ['Home.md', 'Index.md', 'Untitled.md'],
      dirty: [],
      tab: 'Untitled.md',
      index: 'See [[Untitled]].\n',
      toast: true,
    })

    // The reader types on, in the note they still have.
    useAppStore.getState().setNoteContent('Untitled.md', '# Untitled\n\nmy draft\nmore\n')
    await useAppStore.getState().saveAll()
    expect(await onDisk()).toEqual({
      'Budget.md': '# Budget\n\nan hour of work on another PC\n',
      'Home.md': 'line one\n',
      'Index.md': 'See [[Untitled]].\n',
      'Untitled.md': '# Untitled\n\nmy draft\nmore\n',
    })
  })

  it('a rename made while the note’s save is still on its way neither makes a copy nor blocks a new note under the old name', async () => {
    await writeFile(join(vault, 'Draft.md'), '# Draft\n')
    await openAsThisDevice()
    const realFetch = globalThis.fetch
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let puts = 0
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT' && ++puts === 1) await held
      return response
    }
    try {
      useAppStore.getState().setNoteContent('Draft.md', '# Draft\n\ntyped\n')
      const saving = useAppStore.getState().saveNote('Draft.md')
      // The save has landed; only its answer is held back. The reader types
      // on, then renames the note.
      await vi.waitFor(async () => expect(await readFile(join(vault, 'Draft.md'), 'utf8')).toBe('# Draft\n\ntyped\n'))
      useAppStore.getState().setNoteContent('Draft.md', '# Draft\n\ntyped\nand more\n')
      const renaming = useAppStore.getState().renameNote('Draft.md', 'Plan.md')
      setTimeout(release, 50)
      await saving
      await renaming
    } finally {
      release()
      globalThis.fetch = realFetch
    }
    await vi.waitFor(() => expect(useAppStore.getState().saving.size).toBe(0))
    await useAppStore.getState().createNote('Draft.md', '# Draft\n\nbrand new note\n')
    await useAppStore.getState().saveAll()

    const state = useAppStore.getState()
    expect({ disk: await onDisk(), dirty: [...state.dirty], tab: state.activeTab()?.path }).toEqual({
      disk: {
        'Draft.md': '# Draft\n\nbrand new note\n',
        'Home.md': 'line one\n',
        'Plan.md': '# Draft\n\ntyped\nand more\n',
      },
      dirty: [],
      tab: 'Home.md',
    })
  })

  it('two reads of one note that come back out of order leave the newer version shown, and the next edit is saved on it', async () => {
    await openAsThisDevice()
    const other = await createRemoteVault({ url: origin, token: TOKEN })
    await other.list()
    const realFetch = globalThis.fetch
    let reads = 0
    let releaseFirst: () => void = () => {}
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if ((init?.method ?? 'GET') === 'GET' && String(input).includes('/api/file?') && ++reads === 1) await firstHeld
      return response
    }
    try {
      await other.write('Home.md', 'line one\nv1\n')
      const first = useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'Home.md' })
      await vi.waitFor(() => expect(reads).toBe(1))
      await other.write('Home.md', 'line one\nv1\nv2\n')
      await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'Home.md' })
      expect(useAppStore.getState().notes.get('Home.md')?.content).toBe('line one\nv1\nv2\n')
      // The first read's answer comes back last, on a slower connection.
      releaseFirst()
      await first
    } finally {
      releaseFirst()
      globalThis.fetch = realFetch
    }
    expect(useAppStore.getState().notes.get('Home.md')?.content).toBe('line one\nv1\nv2\n')

    useAppStore.getState().setNoteContent('Home.md', 'line one\nv1\nv2\ntyped here\n')
    await useAppStore.getState().saveAll()
    expect({ disk: await onDisk(), toasts: useAppStore.getState().toasts.map((toast) => toast.message) }).toEqual({
      disk: { 'Home.md': 'line one\nv1\nv2\ntyped here\n' },
      toasts: [],
    })
  })

  it('an edit and a rename made back to back on another device leave the new name showing the edited text', async () => {
    // PC A saves an edit to Draft and renames it to Final. This device starts
    // reading Draft for the edit, the rename arrives before the read is back,
    // and the read of Draft then finds nothing. The store moved its older text
    // to Final and nothing read Final again: it showed the old text for good,
    // and the reader's next edit became a conflict copy.
    await writeFile(join(vault, 'Draft.md'), 'v1\n')
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      await openAsThisDevice()
      const other = await createRemoteVault({ url: origin, token: TOKEN })
      await other.list()
      await other.write('Draft.md', 'v1\nv2 paragraph written on PC A\n')
      await other.rename('Draft.md', 'Final.md')
      const say = (change: object): void =>
        streams[0]?.onmessage?.({ data: JSON.stringify({ ...change, origin: 'pc-a' }) })
      say({ type: 'upsert', path: 'Draft.md' })
      say({ type: 'rename', from: 'Draft.md', to: 'Final.md' })
      await vi.waitFor(() =>
        expect(useAppStore.getState().notes.get('Final.md')?.content).toBe('v1\nv2 paragraph written on PC A\n'),
      )

      useAppStore.getState().setNoteContent('Final.md', 'v1\nv2 paragraph written on PC A\ntyped here\n')
      await useAppStore.getState().saveAll()
      expect({ disk: await onDisk(), notes: [...useAppStore.getState().notes.keys()].sort() }).toEqual({
        disk: { 'Final.md': 'v1\nv2 paragraph written on PC A\ntyped here\n', 'Home.md': 'line one\n' },
        notes: ['Final.md', 'Home.md'],
      })
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })

  it('a rename from another device of a note this one never got still brings the note in under its new name', async () => {
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      await openAsThisDevice()
      const other = await createRemoteVault({ url: origin, token: TOKEN })
      await other.list()
      await other.write('Scratch.md', 'made and renamed at once\n')
      await other.rename('Scratch.md', 'Kept.md')
      // The upsert for Scratch was missed (its read failed); only the rename
      // arrives.
      streams[0]?.onmessage?.({ data: JSON.stringify({ type: 'rename', from: 'Scratch.md', to: 'Kept.md', origin: 'pc-a' }) })
      await vi.waitFor(() => expect(useAppStore.getState().notes.get('Kept.md')?.content).toBe('made and renamed at once\n'))
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })

  it('an attachment named like one another device added a moment ago gets a name of its own, and the other is kept', async () => {
    await openAsThisDevice()
    useAppStore.setState({ settings: { ...useAppStore.getState().settings, attachmentFolder: 'attachments' } })
    const other = await createRemoteVault({ url: origin, token: TOKEN })
    await other.list()
    await other.writeBinary('attachments/IMG_0001.jpg', new NodeBlob(['photo from PC A']) as unknown as Blob)

    const photo = Object.assign(new NodeBlob(['photo from PC B'], { type: 'image/jpeg' }), { name: 'IMG_0001.jpg' })
    const attached = await useAppStore.getState().attachFile(photo as unknown as File)

    expect(attached?.path).toBeDefined()
    expect(attached?.path).not.toBe('attachments/IMG_0001.jpg')
    expect({
      theirs: await readFile(join(vault, 'attachments', 'IMG_0001.jpg'), 'utf8'),
      mine: await readFile(join(vault, attached!.path), 'utf8'),
      listed: useAppStore.getState().attachments.map((file) => file.path).sort(),
    }).toEqual({
      theirs: 'photo from PC A',
      mine: 'photo from PC B',
      listed: [attached!.path, 'attachments/IMG_0001.jpg'].sort(),
    })
  })

  /** A second server on the same vault folder — the same PC at another address — and how to stop it. */
  async function anotherAddress(): Promise<{ origin: string; stop: () => Promise<void> }> {
    const sync = createSyncServer({ vault, token: TOKEN, distDir: join(vault, '__no_dist__') })
    const second = createServer((request, response) => void sync.handle(request, response))
    await new Promise<void>((resolve) => second.listen(0, '127.0.0.1', () => resolve()))
    const address = second.address()
    return {
      origin: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`,
      stop: () =>
        new Promise<void>((resolve) => {
          second.closeAllConnections()
          second.close(() => resolve())
        }),
    }
  }

  it('saves a canvas on the version it was read from, joins two edits, and leaves no copy', async () => {
    const plan = join(vault, 'Plan.canvas')
    await writeFile(plan, 'a\r\n')
    await useAppStore.getState().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    const canvases = async (): Promise<string[]> => (await readdir(vault)).filter((name) => name.endsWith('.canvas'))
    const merge = (base: string, mine: string, theirs: string): string | null =>
      mine.startsWith(base) && theirs.startsWith(base) ? theirs + mine.slice(base.length) : null
    const leave = openDocument('Plan.canvas', merge)
    await vi.waitFor(() => expect(documentAt('Plan.canvas')?.status).toBe('ready'))

    setDocumentText('Plan.canvas', 'a\nb\n')
    await saveDocument('Plan.canvas')
    setDocumentText('Plan.canvas', 'a\nb\nc\n')
    await saveDocument('Plan.canvas')
    expect(await readFile(plan, 'utf8')).toBe('a\r\nb\r\nc\r\n')
    expect(await canvases()).toEqual(['Plan.canvas'])

    // Another program was first, and this device has not heard of it.
    setDocumentText('Plan.canvas', 'a\nb\nc\nmine\n')
    await writeFile(plan, 'a\r\nb\r\nc\r\ntheirs\r\n')
    await saveDocument('Plan.canvas')
    await vi.waitFor(async () => {
      expect(await readFile(plan, 'utf8')).toBe('a\r\nb\r\nc\r\ntheirs\r\nmine\r\n')
      expect(await canvases()).toEqual(['Plan.canvas'])
    })
    expect(documentAt('Plan.canvas')).toMatchObject({ text: 'a\nb\nc\ntheirs\nmine\n', dirty: false })
    leave()
  })

  it('changes a note that another program has just written to, without a conflict copy', async () => {
    await useAppStore.getState().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    await writeFile(join(vault, 'Home.md'), 'line one\ntheirs\n')
    const change = useAppStore.getState().changeNote('Home.md', (text) => text.replace('line one', 'line 1'))
    expect(await change).toBe('saved')
    expect(await onDisk()).toEqual({ 'Home.md': 'line 1\ntheirs\n' })
    expect(useAppStore.getState().notes.get('Home.md')?.content).toBe('line 1\ntheirs\n')
  })

  it('reconnecting at another address keeps an edit that could not be saved while the first was unreachable', async () => {
    // Connected over Tailscale; the link drops; the reader types on and the
    // save fails with "your notes are safe". They reconnect over the LAN
    // address of the same PC — and the new vault was published with nothing
    // unsaved, so the paragraph typed offline was gone from memory and disk.
    const tailscale = await anotherAddress()
    await useAppStore.getState().openVault(await createRemoteVault({ url: tailscale.origin, token: TOKEN }))
    useAppStore.getState().openPath('Home.md')
    await tailscale.stop()
    useAppStore.getState().setNoteContent('Home.md', 'line one\nparagraph typed while offline\n')
    await useAppStore.getState().saveNote('Home.md')
    expect(useAppStore.getState().dirty.has('Home.md')).toBe(true)

    await useAppStore.getState().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))
    expect({
      shown: useAppStore.getState().notes.get('Home.md')?.content,
      disk: await onDisk(),
    }).toEqual({
      shown: 'line one\nparagraph typed while offline\n',
      disk: { 'Home.md': 'line one\nparagraph typed while offline\n' },
    })
  })

  it('reconnecting at another address keeps an unsaved edit as a copy when the note changed elsewhere meanwhile', async () => {
    const tailscale = await anotherAddress()
    await useAppStore.getState().openVault(await createRemoteVault({ url: tailscale.origin, token: TOKEN }))
    useAppStore.getState().openPath('Home.md')
    await tailscale.stop()
    useAppStore.getState().setNoteContent('Home.md', 'line one\nparagraph typed while offline\n')
    await useAppStore.getState().saveNote('Home.md')
    const other = await createRemoteVault({ url: origin, token: TOKEN })
    await other.list()
    await other.write('Home.md', 'line one\nedited on the desktop\n')

    await useAppStore.getState().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))
    const disk = await onDisk()
    const copies = Object.keys(disk).filter((name) => name.startsWith('Home (conflict '))
    expect({ home: disk['Home.md'], copies: copies.map((name) => disk[name]) }).toEqual({
      home: 'line one\nedited on the desktop\n',
      copies: ['line one\nparagraph typed while offline\n'],
    })
  })

  it('a note created while the server is out of reach does not later replace the same note made on another device', async () => {
    await openAsThisDevice()
    const other = await createRemoteVault({ url: origin, token: TOKEN })
    const realFetch = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('network is down'))
    try {
      await useAppStore.getState().createNote('2026-12-22.md', '# 2026-12-22\n\n')
    } finally {
      globalThis.fetch = realFetch
    }
    expect(useAppStore.getState().dirty.has('2026-12-22.md')).toBe(true)
    await other.write('2026-12-22.md', '# 2026-12-22\n\nstand-up notes typed on the desktop\n')

    useAppStore.getState().setNoteContent('2026-12-22.md', '# 2026-12-22\n\nlaptop line\n')
    await useAppStore.getState().saveAll()
    await vi.waitFor(() => expect(useAppStore.getState().dirty.size).toBe(0))

    const disk = await onDisk()
    const copies = Object.keys(disk).filter((name) => name.startsWith('2026-12-22 (conflict '))
    expect({ note: disk['2026-12-22.md'], copies: copies.map((name) => disk[name]) }).toEqual({
      note: '# 2026-12-22\n\nstand-up notes typed on the desktop\n',
      copies: ['# 2026-12-22\n\nlaptop line\n'],
    })
  })
})

describe('a new note whose name is taken while the disk is asked about it', () => {
  it('goes under the next name, and the text of the other is kept', async () => {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    const exists = adapter.exists.bind(adapter)
    adapter.exists = async (path) => {
      const answer = await exists(path)
      if (path === 'Idea.md') {
        await adapter.write('Idea.md', 'theirs\n')
        await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'Idea.md' })
      }
      return answer
    }
    expect(await useAppStore.getState().createNote('Idea.md', 'mine\n')).toBe('Idea 1.md')
    expect([await adapter.read('Idea.md'), await adapter.read('Idea 1.md')]).toEqual(['theirs\n', 'mine\n'])
  })
})

describe('a toast that is already on screen', () => {
  it('is not shown again beside itself', () => {
    // A device whose sign-in was revoked fails every autosave the same way.
    // Measured: five typing pauses, four identical "sign in again" toasts
    // stacked at once, with anything else worth reading buried under them.
    const { pushToast } = useAppStore.getState()
    pushToast('Could not save Home.md: That sign-in is no longer valid. Sign in again.', 'error')
    pushToast('Could not save Home.md: That sign-in is no longer valid. Sign in again.', 'error')
    pushToast('Could not save Home.md: That sign-in is no longer valid. Sign in again.', 'error')
    expect(useAppStore.getState().toasts.map((toast) => toast.message)).toEqual([
      'Could not save Home.md: That sign-in is no longer valid. Sign in again.',
    ])
  })

  it('does not swallow a different message, or the same words in a different kind', () => {
    const { pushToast } = useAppStore.getState()
    pushToast('Saved', 'success')
    pushToast('Deleted Home.md', 'info')
    pushToast('Saved', 'error')
    expect(useAppStore.getState().toasts.map((toast) => `${toast.kind}:${toast.message}`)).toEqual([
      'success:Saved',
      'info:Deleted Home.md',
      'error:Saved',
    ])
  })

  it('may be shown again once it has gone', () => {
    // The point is repetition on screen, not a message being said only once
    // ever: a second failure ten seconds later is news again.
    const { pushToast, dismissToast } = useAppStore.getState()
    pushToast('Could not save Home.md', 'error')
    const [first] = useAppStore.getState().toasts
    dismissToast(first!.id)
    pushToast('Could not save Home.md', 'error')
    expect(useAppStore.getState().toasts.map((toast) => toast.message)).toEqual(['Could not save Home.md'])
  })
})

describe('many changes from elsewhere in one go', () => {
  const names = Array.from({ length: 60 }, (_, place) => `Many/${place}.md`)
  const arrive = async (path: NotePath, text: string) => {
    await useAppStore.getState().adapter!.write(path, text)
    await useAppStore.getState().applyVaultChange({ type: 'upsert', path })
  }
  const linked = (path: NotePath) => useAppStore.getState().index.outgoing.get(path)?.map(({ to }) => to)

  beforeEach(async () => {
    vi.useFakeTimers()
    await openSeededVault({ 'A.md': 'a\n', 'B.md': 'b\n' })
    await vi.advanceTimersByTimeAsync(10_000)
    indexBuilds.count = 0
  })
  afterEach(() => {
    indexBuilds.takes = () => {}
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('one that comes by itself is in the index at once', async () => {
    await arrive('A.md', '[[B]]\n')
    expect(linked('A.md')).toEqual(['B.md'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(indexBuilds.count).toBe(1)
  })

  it('have the index built a few times and not for each, and all are in it soon after', async () => {
    for (const path of names) await arrive(path, '[[B]]\n')
    expect(useAppStore.getState().notes.size).toBe(62)
    expect(indexBuilds.count).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(names.map(linked)).toEqual(names.map(() => ['B.md']))
    expect(indexBuilds.count).toBe(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(indexBuilds.count).toBe(2)
  })

  it('are in it while they are still coming', async () => {
    for (const path of names) {
      await arrive(path, '[[B]]\n')
      await vi.advanceTimersByTimeAsync(50)
    }
    // Of three seconds of changes only the last few are not in it.
    expect(names.slice(0, 50).map(linked)).toEqual(names.slice(0, 50).map(() => ['B.md']))
    expect(indexBuilds.count).toBeLessThan(15)
  })

  it('are known at once to whoever needs to know now', async () => {
    for (const path of names) await arrive(path, '[[B]]\n')
    expect(useAppStore.getState().backlinksFor('B.md')).toHaveLength(60)
    await useAppStore.getState().applyVaultChange({ type: 'remove', path: names[0]! })
    expect(useAppStore.getState().backlinksFor('B.md')).toHaveLength(59)
  })

  it('are in it also when something is typed among them', async () => {
    await arrive('Many/0.md', '[[B]]\n')
    await arrive('Many/1.md', '[[B]]\n')
    useAppStore.getState().setNoteContent('A.md', 'a few words\n')
    await arrive('Many/2.md', '[[B]]\n')
    useAppStore.getState().setNoteContent('A.md', 'a few words, and a link: [[B]]\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(['Many/0.md', 'Many/1.md', 'Many/2.md', 'A.md'].map(linked)).toEqual([['B.md'], ['B.md'], ['B.md'], ['B.md']])
  })

  it('leave the page more time when the vault is so big that the index takes long', async () => {
    let spent = 0
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + spent)
    indexBuilds.takes = () => (spent += 500)
    for (const path of names) {
      await arrive(path, '[[B]]\n')
      await vi.advanceTimersByTimeAsync(50)
    }
    // Three seconds of changes: at once, and then every two seconds.
    expect(indexBuilds.count).toBe(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(names.map(linked)).toEqual(names.map(() => ['B.md']))
    expect(indexBuilds.count).toBe(3)
  })

  describe('while they are coming', () => {
    const store = () => useAppStore.getState()
    const textOf = (path: NotePath): string | undefined => store().notes.get(path)?.content
    /** These come behind another one, so that the index in the store does not know of them. */
    const behind = async (files: Record<NotePath, string>): Promise<void> => {
      await arrive('First.md', 'x\n')
      for (const [path, text] of Object.entries(files)) await arrive(path, text)
      expect(store().index).not.toEqual(buildIndex(store().notes))
    }

    it('a rename takes along the links that have just come', async () => {
      await behind({ 'New.md': 'x\n', 'C.md': '[[New]]\n' })
      await store().renameNote('New.md', 'Newer.md')
      expect(textOf('C.md')).toBe('[[Newer]]\n')
    })

    it('a link opens the note it leads to now, and makes none that has just come', async () => {
      await behind({ 'Work/B.md': 'x\n', 'Work/New.md': 'x\n' })
      await store().openLink('B', 'Work/Home.md')
      expect(store().activeTab()?.path).toBe('Work/B.md')
      await store().openLink('New', 'A.md')
      expect(store().activeTab()?.path).toBe('Work/New.md')
      expect([...store().notes.keys()].filter((path) => path.endsWith('New.md'))).toEqual(['Work/New.md'])
    })

    it('links that follow a move go on leading there, though a note of that name has just come', async () => {
      await openSeededVault({ 'Old/Home.md': '[[Plan]]\n', 'New/Plan.md': 'x\n' })
      await vi.advanceTimersByTimeAsync(10_000)
      await behind({ 'Plan.md': 'x\n' })
      await linksFollow([{ from: 'Old/Plan.md', to: 'New/Plan.md', joined: false }])
      const [, target] = /\[\[(.+)\]\]/.exec(textOf('Old/Home.md')!)!
      expect(resolveLinkTarget(target!, 'Old/Home.md', buildIndex(store().notes))).toBe('New/Plan.md')
    })

    it('a file that is renamed keeps the links of a note that has just come, and has its name', async () => {
      await openSeededVault({ 'C.md': 'See [[plan.pdf]].\n', 'plan.pdf': 'x' })
      await vi.advanceTimersByTimeAsync(10_000)
      await behind({ 'plan.pdf.md': 'x\n' })
      expect(await store().renameFile('plan.pdf', 'other.pdf')).toBe(true)
      expect(textOf('C.md')).toBe('See [[plan.pdf]].\n')
    })

    it('one that goes again is in no link', async () => {
      await behind({ 'New.md': 'x\n', 'C.md': '[[New]]\n' })
      await store().adapter!.remove('New.md')
      await store().applyVaultChange({ type: 'remove', path: 'New.md' })
      await store().openLink('New', 'C.md')
      expect(store().activeTab()?.path).toBe('New.md')
      expect(store().toasts.map(({ message }) => message)).toContain('Created New.md')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(linked('C.md')).toEqual(['New.md'])
    })
  })

  it('are read a few at a time, or the answers would keep the page from everything else', async () => {
    const store = () => useAppStore.getState()
    /** The vault answers when it is told to. */
    const hold = (): (() => void)[] => {
      const adapter = store().adapter!
      const real = adapter.read.bind(adapter)
      const answers: (() => void)[] = []
      vi.spyOn(adapter, 'read').mockImplementation(async (path) => {
        await new Promise<void>((go) => answers.push(go))
        return real(path)
      })
      return answers
    }
    const all = Array.from({ length: 100 }, (_, i) => `Many/${i}.md`)
    for (const path of all) await store().adapter!.write(path, `${path}\n`)
    const answers = hold()
    const done = Promise.all(all.map((path) => store().applyVaultChange({ type: 'upsert', path })))
    await vi.advanceTimersByTimeAsync(10)
    expect(answers.length).toBeGreaterThan(5)
    expect(answers.length).toBeLessThan(40)
    // Each answer lets the next one ask.
    const first = answers.length
    answers[0]!()
    await vi.advanceTimersByTimeAsync(10)
    expect(answers).toHaveLength(first + 1)

    // This vault does not answer any more. Another one does not wait for it.
    const slow = store().adapter!
    await openSeededVault({ 'A.md': 'x\n' })
    await vi.advanceTimersByTimeAsync(10_000)
    await arrive('Here.md', 'x\n')
    expect(store().notes.has('Here.md')).toBe(true)

    for (let i = 1; i < all.length; i++) {
      answers[i]!()
      await vi.advanceTimersByTimeAsync(1)
    }
    await done
    expect(vi.mocked(slow.read)).toHaveBeenCalledTimes(all.length)
    // Nor does what comes late from there get into it.
    expect(store().notes.has(all[50]!)).toBe(false)
  })

  it('all arrive in the end, however many they are, also when some cannot be read', async () => {
    const store = () => useAppStore.getState()
    const adapter = store().adapter!
    const all = Array.from({ length: 200 }, (_, i) => `Many/${i}.md`)
    for (const path of all) await adapter.write(path, `${path}\n`)
    const real = adapter.read.bind(adapter)
    vi.spyOn(adapter, 'read').mockImplementation(async (path) => {
      if (/\/\d?7\.md$/.test(path)) throw new Error('away')
      return real(path)
    })
    await Promise.all(all.map((path) => store().applyVaultChange({ type: 'upsert', path })))
    expect(all.filter((path) => !store().notes.has(path))).toEqual(all.filter((path) => /\/\d?7\.md$/.test(path)))
  })

  it('end the same as if the index were built at every one', async () => {
    /** A run of changes, the same for the same `seed`, and what the notes are then. */
    const run = async (seed: number, waits: number): Promise<Record<string, string>> => {
      let last = seed
      const next = (below: number): number => (last = (last * 48_271) % 2_147_483_647) % below
      const folders = ['', 'Work/', 'Ideas/']
      const name = (): string => `${folders[next(3)]}N${next(6)}.md`
      const text = (): string => `${next(4) === 0 ? `---\naliases: [N${next(6)}]\n---\n` : ''}[[N${next(6)}]] ![[${folders[next(3)]}N${next(6)}]]\n`
      useAppStore.setState({ ...PRISTINE, askConfirm: async () => true }, true)
      await openSeededVault(Object.fromEntries(Array.from({ length: 8 }, () => [name(), text()])))
      await vi.advanceTimersByTimeAsync(10_000)
      for (let step = 0; step < 40; step += 1) {
        const [what, to, words] = [next(10), name(), text()]
        const paths = [...store().notes.keys()].sort()
        const some = paths[next(paths.length)]!
        if (what < 6) await arrive(to, words)
        else if (what < 8) await store().renameNote(some, to).catch(() => {})
        else if (what < 9) await store().openLink(to.replace(/.*\/|\.md$/g, ''), some)
        else if (paths.length > 1) await store().deleteNote(some)
        await vi.advanceTimersByTimeAsync(waits)
      }
      await vi.advanceTimersByTimeAsync(10_000)
      expect(store().index).toEqual(buildIndex(store().notes))
      return Object.fromEntries([...store().notes].map(([path, { content }]) => [path, content]).sort(([a], [b]) => (a! < b! ? -1 : 1)))
    }
    const store = () => useAppStore.getState()
    for (let seed = 1; seed <= 12; seed += 1) expect(await run(seed, 20), `run ${seed}`).toEqual(await run(seed, 5_000))
  })
})

describe('a slow read of an announced note', () => {
  /** Reads answer when told to, with what the file held when they were asked for. */
  async function slowReads(): Promise<{ adapter: VaultAdapter; answers: Array<() => void> }> {
    await openSeededVault({ 'A.md': 'a\n' })
    const adapter = useAppStore.getState().adapter!
    const read = adapter.read.bind(adapter)
    const answers: Array<() => void> = []
    adapter.read = async (path) => {
      const found = await read(path).then(
        (text) => () => text,
        (error: unknown) => () => {
          throw error
        },
      )
      await new Promise<void>((resolve) => answers.push(resolve))
      return found()
    }
    return { adapter, answers }
  }
  const announce = (change: VaultChange): Promise<void> => useAppStore.getState().applyVaultChange(change)

  it('does not bring back a note deleted there meanwhile', async () => {
    const { adapter, answers } = await slowReads()
    await adapter.write('New.md', 'new\n')
    const reading = announce({ type: 'upsert', path: 'New.md' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    await adapter.remove('New.md')
    await announce({ type: 'remove', path: 'New.md' })
    answers[0]!()
    await reading
    expect(useAppStore.getState().notes.has('New.md')).toBe(false)
  })

  it('does not bring back a note deleted here meanwhile', async () => {
    const { answers } = await slowReads()
    const reading = announce({ type: 'upsert', path: 'A.md' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    await useAppStore.getState().deleteNote('A.md')
    answers[0]!()
    await reading
    expect(useAppStore.getState().notes.has('A.md')).toBe(false)
  })

  it('that finds it gone does not keep a newer one from showing it', async () => {
    const { adapter, answers } = await slowReads()
    const first = announce({ type: 'upsert', path: 'New.md' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    await adapter.write('New.md', 'new\n')
    const second = announce({ type: 'upsert', path: 'New.md' })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[0]!()
    await first
    answers[1]!()
    await second
    expect(useAppStore.getState().notes.get('New.md')?.content).toBe('new\n')
  })
})

/* ------------------------------------------------------------------ *
 * Another vault opened in the same window
 * ------------------------------------------------------------------ */

/** Lets a promise be answered when the test says so. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = (): void => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

describe('what belongs to one vault only', () => {
  const store = (): AppState => useAppStore.getState()
  const vault = (name: string, notes: Record<NotePath, string> = { 'Home.md': `# ${name}\n` }): VaultAdapter =>
    createMemoryVault(notes, { name })

  it('counts another vault as another, and not a reload or the same one opened again', async () => {
    await store().openVault(vault('Anna'))
    const { vaultEpoch } = store()
    await store().reloadVault()
    expect(store().vaultEpoch).toBe(vaultEpoch)
    await store().openVault({ ...vault('Anna'), sameVault: async () => true })
    expect(store().vaultEpoch).toBe(vaultEpoch)
    await store().openVault(vault('Ben'))
    expect(store().vaultEpoch).toBe(vaultEpoch + 1)
  })

  it('does not show the next vault what was starred and searched for in the last', async () => {
    await store().openVault(vault('Anna'))
    store().toggleStar('Home.md')
    store().setSearchQuery('divorce')
    await store().reloadVault()
    expect(store().searchQuery).toBe('divorce')

    await store().openVault(vault('Ben'))
    expect(store().starred).toEqual([])
    expect(store().searchQuery).toBe('')
    store().toggleStar('Bens.md')

    await store().openVault(vault('Anna'))
    expect(store().starred).toEqual(['Home.md'])
  })

  it('keeps what is starred for the vault of the reader when only the demo could be opened', async () => {
    localStorage.setItem('spacelink.starred', '["Home.md"]')
    localStorage.setItem('spacelink.vault', '{"kind":"remote"}')
    await store().openVault(createDemoVault(), { remember: false })
    expect(store().starred).toEqual([])
    await store().openVault(vault('Anna'))
    expect(store().starred).toEqual(['Home.md'])
    await store().openVault(vault('Ben'))
    expect(store().starred).toEqual([])
  })

  it('gives a reader who keeps to the demo theirs there', async () => {
    localStorage.setItem('spacelink.starred', '["Home.md"]')
    localStorage.setItem('spacelink.vault', '{"kind":"demo"}')
    await store().openVault(createDemoVault(), { remember: false })
    expect(store().starred).toEqual(['Home.md'])
  })

  it('forgets on signing out what was searched for, and not what is starred', async () => {
    await store().openVault(vault('Ben'))
    localStorage.setItem('spacelink.recentSearches@demo:Ben', '["bread"]')
    await store().openVault(vault('Anna'))
    store().toggleStar('Home.md')
    localStorage.setItem('spacelink.recentSearches@demo:Anna', '["divorce"]')
    clearRecentSearchesOfOpenVault()
    expect(JSON.stringify({ ...localStorage })).not.toContain('divorce')
    expect(localStorage.getItem('spacelink.recentSearches@demo:Ben')).toBe('["bread"]')
    expect(store().starred).toEqual(['Home.md'])
    expect(localStorage.getItem('spacelink.starred@demo:Anna')).toBe('["Home.md"]')
  })
})

describe('a note on its way when another vault is opened', () => {
  const store = (): AppState => useAppStore.getState()

  /** Anna's vault, which says whether a name is free only once `answer` is open; and Ben's. */
  async function slowAnna(): Promise<{ anna: VaultAdapter; ben: VaultAdapter; answer: ReturnType<typeof gate> }> {
    const anna = createMemoryVault({ 'Home.md': '# Anna\n' }, { name: 'Anna' })
    const ben = createMemoryVault({ 'Home.md': '# Ben\n' }, { name: 'Ben' })
    const answer = gate()
    const { exists } = anna
    anna.exists = async (path) => {
      await answer.opened
      return exists(path)
    }
    await store().openVault(anna)
    return { anna, ben, answer }
  }

  const files = async (adapter: VaultAdapter): Promise<string[]> => (await adapter.list()).map((file) => file.path)

  const WAYS: [string, () => Promise<unknown>][] = [
    ['a new note', () => store().createNoteFromTitle('Idea')],
    ['a daily note', () => store().openDailyNote()],
    ['a link to a note that is not there', () => store().openLink('Idea', 'Home.md')],
  ]
  it.each(WAYS)('%s is made in neither, not opened, and the reader is told', async (_what, make) => {
    const { anna, ben, answer } = await slowAnna()
    const making = make()
    await store().openVault(ben)
    answer.open()
    await making

    expect(await files(ben)).toEqual(['Home.md'])
    expect(await files(anna)).toEqual(['Home.md'])
    expect([...store().notes.keys()]).toEqual(['Home.md'])
    expect(store().activeTab()?.path).toBe('Home.md')
    expect(store().toasts.map((toast) => toast.message).join()).toMatch(/^Another vault was opened, so ".+" was not made\./)
  })

  it.each(WAYS)('%s is made and opened when it is the same vault, connected to anew', async (_what, make) => {
    const { anna, answer } = await slowAnna()
    // The same files by another connection, and the old one can say nothing more.
    const again: VaultAdapter = { ...anna, exists: async (path) => (await files(anna)).includes(path), sameVault: async () => true }
    const old = anna.exists
    anna.exists = async (path) => {
      await old(path)
      throw new Error('the connection has ended')
    }
    const making = make()
    await store().openVault(again)
    answer.open()
    await making

    const made = (await files(anna)).filter((path) => path !== 'Home.md')
    expect(made).toHaveLength(1)
    expect(store().activeTab()?.path).toBe(made[0])
    expect(store().dirty.size).toBe(0)
    expect(store().toasts.map((toast) => toast.message).join()).not.toMatch(/Another vault/)
  })

  it('takes a name that turns out to be taken only on the new connection for taken', async () => {
    const { anna, answer } = await slowAnna()
    const there = '# Made elsewhere\n'
    const again: VaultAdapter = { ...anna, exists: async (path) => path === 'Idea.md' || path === 'Home.md', sameVault: async () => true }
    const making = store().createNoteFromTitle('Idea')
    await store().openVault(again)
    await anna.write('Idea.md', there)
    answer.open()
    expect(await making).toBe('Idea 1.md')
    expect(await anna.read('Idea.md')).toBe(there)
  })

  it('a picture reaches the note when it is the same vault, connected to anew', async () => {
    const { anna } = await slowAnna()
    const sent = gate()
    const { writeBinary } = anna
    anna.writeBinary = async (...args) => {
      await sent.opened
      return writeBinary(...args)
    }
    const again: VaultAdapter = { ...anna, sameVault: async () => true }
    const attaching = store().attachFile(new File(['x'], 'cat.png', { type: 'image/png' }))
    await store().openVault(again)
    sent.open()
    expect((await attaching)?.path).toMatch(/cat\.png$/)
    expect(store().toasts.map((toast) => toast.message).join()).not.toMatch(/another vault/i)
  })

  it('a save refused after that is not called lost, and the reader is told of its copy', async () => {
    vi.useFakeTimers()
    try {
      const anna = createMemoryVault({ 'Home.md': '# Anna\n', 'Also.md': '' }, { name: 'Anna' })
      await store().openVault(anna)
      const kept = '"Home" was edited on another device. Your version was kept as "Home (conflict)".'
      // As the sync adapter does it: asked for once more, it is the same save.
      const refused = (error: Error): Promise<void> =>
        new Promise((_resolve, reject) => setTimeout(() => reject(error), 8_000))
      const saves: Record<string, Promise<void>> = {}
      anna.write = (path) =>
        (saves[path] ??= refused(
          path === 'Home.md' ? Object.assign(new Error(kept), { name: 'RemoteConflict' }) : new Error('The disk is full.'),
        ))
      store().setNoteContent('Home.md', '# Anna\n\nmine\n')
      store().setNoteContent('Also.md', 'mine as well\n')
      const opening = store().openVault(createMemoryVault({ 'Home.md': '# Ben\n' }, { name: 'Ben' }))
      await vi.advanceTimersByTimeAsync(7_000)
      await opening
      expect(store().toasts).toEqual([])
      await vi.advanceTimersByTimeAsync(1_500)
      expect(store().toasts.map((toast) => toast.message)).toEqual([
        kept,
        'Unsaved changes in Also.md could not be saved before loading the vault',
      ])
      expect(store().dialog?.message).toContain('The changes in Also.md could not be saved')
      expect(store().notes.get('Home.md')?.content).toBe('# Ben\n')
      store().resolveDialog(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('createNote says that it made none', async () => {
    const { ben, answer } = await slowAnna()
    const making = store().createNote('Idea')
    await store().openVault(ben)
    answer.open()
    expect(await making).toBeNull()
  })

  it('today\'s note read from the last vault is not shown in the next', async () => {
    const { anna, ben, answer } = await slowAnna()
    const today = `Daily/${formatDate('YYYY-MM-DD', new Date())}.md`
    await anna.write(today, 'my secret\n', null)
    const opening = store().openDailyNote()
    await store().openVault(ben)
    answer.open()
    await opening
    expect([...store().notes.keys()]).toEqual(['Home.md'])
  })

  it.each([
    ['attached', () => store().attachFile(new File(['x'], 'plan.png', { type: 'image/png' })), null],
    ['restored', () => store().restoreAttachments([['plan.png', new Blob(['x'])], ['two.png', new Blob(['y'])]]), 1],
  ] as [string, () => Promise<unknown>, unknown][])(
    'a file being %s is not listed in the vault opened since',
    async (_what, write, answered) => {
      const { anna, ben } = await slowAnna()
      const answer = gate()
      const { writeBinary } = anna
      anna.writeBinary = async (path, data, base) => {
        await answer.opened
        return writeBinary(path, data, base)
      }
      const writing = write()
      await store().openVault(ben)
      answer.open()
      expect(await writing).toEqual(answered)
      expect(store().attachments).toEqual([])
      expect((await files(anna)).filter((path) => path.endsWith('.png'))).toHaveLength(1)
      expect(await files(ben)).toEqual(['Home.md'])
    },
  )
})

/* ------------------------------------------------------------------ *
 * Files that are not notes, and small changes
 * ------------------------------------------------------------------ */

const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)
const listed = (): NotePath[] => useAppStore.getState().attachments.map((file) => file.path)

describe('openFile', () => {
  it('opens each kind in its own tab, and one that is open again', async () => {
    await openSeededVault({ ...SEED, 'Books.base': 'x', 'Plan.canvas': 'x', 'a.pdf': 'x' })
    const { openFile } = useAppStore.getState()
    openFile('Books.base', { newTab: true, subpath: 'To read' })
    openFile('Plan.canvas', { newTab: true })
    openFile('a.pdf', { newTab: true, subpath: 'page=3' })
    openFile('Concepts/Zettelkasten.md', { newTab: true })
    expect(pane().tabs.map(({ kind, path, subpath }) => [kind, path, subpath])).toEqual([
      ['note', 'Start Here.md', undefined],
      ['base', 'Books.base', 'To read'],
      ['canvas', 'Plan.canvas', undefined],
      ['file', 'a.pdf', 'page=3'],
      ['note', 'Concepts/Zettelkasten.md', undefined],
    ])
    openFile('a.pdf')
    expect(useAppStore.getState().activeTab()).toMatchObject({ path: 'a.pdf', subpath: 'page=3' })
    openFile('a.pdf', { subpath: 'page=9' })
    expect(pane().tabs).toHaveLength(5)
    expect(useAppStore.getState().activeTab()?.subpath).toBe('page=9')
    // The part goes along into a second pane, and not to another file.
    useAppStore.getState().splitPane()
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'file', path: 'a.pdf', subpath: 'page=9' })
    openFile('Plan.canvas')
    expect(useAppStore.getState().activeTab()?.subpath).toBeUndefined()
    useAppStore.getState().openPath('Start Here.md')
    expect(useAppStore.getState().activeTab()).toEqual(expect.objectContaining({ kind: 'note', mode: 'edit' }))
  })

  it('leaves a pinned tab, and no tab on a file the next vault does not have', async () => {
    await openSeededVault({ ...SEED, 'a.pdf': 'x', 'b.pdf': 'x' })
    const { openFile, togglePinTab } = useAppStore.getState()
    openFile('a.pdf')
    togglePinTab(pane().id, pane().activeTabId!)
    openFile('b.pdf')
    expect(pane().tabs.map((tab) => tab.path)).toEqual(['a.pdf', 'b.pdf'])
    await openSeededVault({ ...SEED, 'b.pdf': 'y' })
    expect(pane().tabs.map(({ kind, path }) => [kind, path])).toEqual([
      ['note', null],
      ['file', 'b.pdf'],
    ])
  })
})

describe('openView', () => {
  it('opens every view of the whole vault once, and none that needs a file', async () => {
    await openSeededVault()
    const { openView } = useAppStore.getState()
    for (const kind of ['graph', 'search', 'changes', 'tasks', 'review', 'changes', 'base', 'canvas', 'file'] as const) openView(kind)
    expect(pane().tabs.map((tab) => tab.kind)).toEqual(['note', 'graph', 'search', 'changes', 'tasks', 'review'])
    // Read again, the vault is still shown the same way.
    await useAppStore.getState().reloadVault()
    expect(useAppStore.getState().activeTab()?.kind).toBe('changes')
  })

  it('opens nothing for a kind that has no view yet, and leaves what is open as it is', async () => {
    await openSeededVault()
    const { openView } = useAppStore.getState()
    openView('graph')
    const { panes } = useAppStore.getState()
    for (const kind of Object.keys(KINDS) as ViewKind[]) if (!KINDS[kind]) openView(kind)
    expect(useAppStore.getState().panes).toBe(panes)
  })
})

describe('editNotes', () => {
  it('changes many notes with one build of the index, and saves each', async () => {
    vi.useFakeTimers()
    await openSeededVault()
    const { adapter, editNotes } = useAppStore.getState()
    const before = indexBuilds.count
    editNotes(
      new Map([
        ['Start Here.md', '# Start\n\n#one\n'],
        ['Concepts/Atomic Notes.md', '# Atomic\n\n#one\n'],
        ['Daily/2026-01-15.md', SEED['Daily/2026-01-15.md']!],
        ['Nowhere.md', 'x'],
      ]),
    )
    expect(indexBuilds.count).toBe(before + 1)
    const state = useAppStore.getState()
    expect([...state.dirty]).toEqual(['Start Here.md', 'Concepts/Atomic Notes.md'])
    expect(state.index.tags.get('one')).toHaveLength(2)
    const write = vi.spyOn(adapter!, 'write')
    await vi.advanceTimersByTimeAsync(1000)
    expect(write.mock.calls).toEqual([
      ['Start Here.md', '# Start\n\n#one\n', SEED['Start Here.md']],
      ['Concepts/Atomic Notes.md', '# Atomic\n\n#one\n', SEED['Concepts/Atomic Notes.md']],
    ])
    expect(useAppStore.getState().dirty.size).toBe(0)
  })
})

describe('renameFile', () => {
  const FILES = {
    ...SEED,
    'img/a.png': 'x',
    'b.png': 'x',
    'Links.md': '![[a.png|100]] [[img/a.png#x]] [[b.png]] `[[a.png]]` [[a]] ![pic](img/a.png)\n',
  }

  it('moves the file, its tab and the links to it', async () => {
    await openSeededVault(FILES)
    useAppStore.getState().openFile('img/a.png')
    expect(await useAppStore.getState().renameFile('img/a.png', 'pics/new name.png')).toBe(true)
    const { adapter, notes, dirty } = useAppStore.getState()
    expect(listed()).toEqual(['b.png', 'pics/new name.png'])
    expect(await adapter!.exists('pics/new name.png')).toBe(true)
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'file', path: 'pics/new name.png' })
    const text = '![[new name.png|100]] [[pics/new name.png#x]] [[b.png]] `[[a.png]]` [[a]] ![pic](pics/new%20name.png)\n'
    expect(notes.get('Links.md')?.content).toBe(text)
    expect(await adapter!.read('Links.md')).toBe(text)
    expect(dirty.size).toBe(0)
    expect(toasts()).toEqual(['Updated the links to new name.png in 1 note'])
  })

  it('writes a bare link as a path when the name alone would find another file', async () => {
    await openSeededVault({ ...FILES, 'other/c.png': 'x' })
    await useAppStore.getState().renameFile('b.png', 'much/deeper/c.png')
    expect(useAppStore.getState().notes.get('Links.md')?.content).toContain('[[much/deeper/c.png]]')
  })

  it('refuses a name in use, in any case, and says why the vault refused', async () => {
    await openSeededVault(FILES)
    expect(await useAppStore.getState().renameFile('img/a.png', 'B.png')).toBe(false)
    expect(toasts()).toEqual(['A file named b.png already exists'])
    // Its own name in another case is free.
    expect(await useAppStore.getState().renameFile('b.png', 'B.png')).toBe(true)
    const { adapter } = useAppStore.getState()
    await adapter!.write('unheard.png', 'x')
    expect(await useAppStore.getState().renameFile('B.png', 'unheard.png')).toBe(false)
    expect(toasts().at(-1)).toMatch(/^Could not rename: .*already exists/)
    await vi.waitFor(() => expect(listed()).toEqual(['B.png', 'img/a.png', 'unheard.png']))
    expect(useAppStore.getState().notes.get('Links.md')?.content).toContain('[[B.png]]')
  })
})

describe('deleteFile', () => {
  it('removes the file, its entry and its tabs', async () => {
    await openSeededVault({ ...SEED, 'a.png': 'x' })
    useAppStore.getState().openFile('a.png')
    expect(await useAppStore.getState().deleteFile('a.png')).toBe(true)
    expect(listed()).toEqual([])
    expect(await useAppStore.getState().adapter!.exists('a.png')).toBe(false)
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'note', path: null })
  })

  it('keeps it when the vault does, and says why', async () => {
    await openSeededVault({ ...SEED, 'Plan.canvas': 'x' })
    const { adapter } = useAppStore.getState()
    const remove = vi.spyOn(adapter!, 'remove').mockRejectedValue(new RemoteDeleteConflict('Plan.canvas'))
    expect(await useAppStore.getState().deleteFile('Plan.canvas', 'x')).toBe(false)
    expect(remove).toHaveBeenCalledWith('Plan.canvas', 'x')
    expect(listed()).toEqual(['Plan.canvas'])
    expect(toasts()).toEqual([new RemoteDeleteConflict('Plan.canvas').message])
  })
})

describe('createTextFile', () => {
  it('takes the first free name, here and in the vault', async () => {
    await openSeededVault({ ...SEED, 'Books.base': 'x' })
    const { adapter, createTextFile } = useAppStore.getState()
    await adapter!.write('books 1.base', 'unheard of')
    await adapter!.write('Books 2.base', 'unheard of')
    expect(await createTextFile('Books.base', 'views:\n')).toBe('Books 1.base')
    expect(await createTextFile('Books.base', 'views:\n')).toBe('Books 3.base')
    expect(await adapter!.read('Books 3.base')).toBe('views:\n')
    expect(await adapter!.read('Books 2.base')).toBe('unheard of')
    expect(listed()).toEqual(['Books 1.base', 'Books 3.base', 'Books.base'])
  })

  it('asks the vault to make it only when there is none', async () => {
    const adapter = createMemoryVault({ ...SEED }, { name: 'Test vault' })
    const change = vi.fn<NonNullable<VaultAdapter['change']>>().mockResolvedValueOnce('changed').mockResolvedValue('saved')
    await useAppStore.getState().openVault(Object.assign(adapter, { change }))
    expect(await useAppStore.getState().createTextFile('a/Plan.canvas', '{}')).toBe('a/Plan 1.canvas')
    expect(change.mock.calls[0]![0]).toEqual({ kind: 'write', path: 'a/Plan.canvas', data: '{}', base: null })
  })

  it('says so when it cannot be made', async () => {
    await useAppStore.getState().openVault(createMemoryVault({ ...SEED }, { name: 'Test vault', writable: false }))
    expect(await useAppStore.getState().createTextFile('Plan.canvas', '{}')).toBeNull()
    expect(toasts()).toEqual(['The Test vault vault is read-only, so "Plan.canvas" was not made'])
  })
})

describe('a file changed on another device', () => {
  it('takes its tabs along when it is renamed, and closes them when it is deleted', async () => {
    await openSeededVault({ ...SEED, 'a.pdf': 'x' })
    const { applyVaultChange, openFile } = useAppStore.getState()
    openFile('a.pdf', { subpath: 'page=2' })
    await applyVaultChange({ type: 'rename', from: 'a.pdf', to: 'b/c.pdf' })
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'file', path: 'b/c.pdf', subpath: 'page=2' })
    expect(listed()).toEqual(['b/c.pdf'])
    await applyVaultChange({ type: 'remove', path: 'b/c.pdf' })
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'note', path: null })
    expect(listed()).toEqual([])
  })

  it('is a note once it is called one', async () => {
    await openSeededVault({ ...SEED, 'a.txt': 'x' })
    const { adapter, applyVaultChange } = useAppStore.getState()
    await adapter!.rename('a.txt', 'a.md')
    await applyVaultChange({ type: 'rename', from: 'a.txt', to: 'a.md' })
    expect(listed()).toEqual([])
    expect(useAppStore.getState().notes.get('a.md')?.content).toBe('x')
  })
})

describe('changeNote', () => {
  const TASKS = 'Tasks.md'
  const tick = (text: string): string | null => (text.includes('- [ ] one') ? text.replace('- [ ] one', '- [x] one') : null)

  /** `withChange`: with an adapter that has `change`, or with the store's own way for the others. */
  async function openTasks(withChange: boolean, text = '- [ ] one\r\n- [ ] two\r\n'): Promise<VaultAdapter> {
    const adapter = createMemoryVault({ ...SEED, [TASKS]: text }, { name: 'Test vault' })
    if (withChange) {
      adapter.change = async (op) => {
        if (op.kind !== 'write') throw new Error('not asked for')
        if ((await adapter.read(op.path)) !== op.base) return 'changed'
        await adapter.write(op.path, op.data as string)
        return 'saved'
      }
    }
    await useAppStore.getState().openVault(adapter)
    return adapter
  }

  it.each([true, false])('changes the file and what is on the screen (adapter.change: %s)', async (withChange) => {
    const adapter = await openTasks(withChange)
    const { revision } = useAppStore.getState()
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('saved')
    expect(await adapter.read(TASKS)).toBe('- [x] one\r\n- [ ] two\r\n')
    const state = useAppStore.getState()
    expect(state.notes.get(TASKS)?.content).toBe('- [x] one\n- [ ] two\n')
    expect(state.notes.get(TASKS)?.lineEnding).toBe('\r\n')
    expect(state.dirty.size).toBe(0)
    expect(state.revision).toBe(revision + 1)
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('unchanged')
    expect(toasts()).toEqual([])
  })

  it.each([true, false])('is made on what the vault holds by then, again and again (adapter.change: %s)', async (withChange) => {
    const adapter = await openTasks(withChange)
    let edits = 0
    const change = useAppStore.getState().changeNote(TASKS, (text) => {
      // Another device writes a line right after each of the first reads.
      edits += 1
      if (edits <= 3) void adapter.write(TASKS, `${text}line ${edits}\n`.replace(/\n/g, '\r\n'))
      return tick(text)
    })
    expect(await change).toBe('saved')
    expect(edits).toBe(4)
    expect(await adapter.read(TASKS)).toBe('- [x] one\r\n- [ ] two\r\nline 1\r\nline 2\r\nline 3\r\n')
    expect((await adapter.list()).some((file) => file.path.includes('conflict'))).toBe(false)
  })

  it('leaves no conflict copy when a sync vault without `change` refuses the write', async () => {
    const adapter = await openTasks(false)
    const write = adapter.write.bind(adapter)
    let refused = 0
    adapter.write = async (path, text, base) => {
      if ((refused += 1) > 1) return write(path, text, base)
      await write(TASKS, '- [ ] one\r\ntheirs\r\n')
      await write('Tasks (conflict).md', text)
      throw new RemoteConflict(TASKS, 'Tasks (conflict).md', text)
    }
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('saved')
    expect(await adapter.read(TASKS)).toBe('- [x] one\r\ntheirs\r\n')
    expect(await adapter.exists('Tasks (conflict).md')).toBe(false)
  })

  it('gives up on a note that keeps changing', async () => {
    const adapter = await openTasks(true)
    adapter.change = vi.fn(async () => 'changed' as const)
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('failed')
    expect(adapter.change).toHaveBeenCalledTimes(5)
    expect(toasts()).toEqual(['Could not change "Tasks". It keeps changing. Try again in a moment.'])
    expect(useAppStore.getState().notes.get(TASKS)?.content).toContain('- [ ] one')
  })

  it('goes with what is typed and not saved yet', async () => {
    const adapter = await openTasks(true)
    const change = vi.spyOn(adapter as Required<Pick<VaultAdapter, 'change'>>, 'change')
    useAppStore.getState().setNoteContent(TASKS, '- [ ] one\n- [ ] two\ntyped\n')
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('saved')
    expect(change).not.toHaveBeenCalled()
    expect(await adapter.read(TASKS)).toBe('- [x] one\r\n- [ ] two\r\ntyped\r\n')
    expect(useAppStore.getState().dirty.size).toBe(0)
  })

  it('and with what is typed while it is being written', async () => {
    const adapter = await openTasks(true)
    const change = adapter.change!
    adapter.change = async (op) => {
      const answer = await change(op)
      useAppStore.getState().setNoteContent(TASKS, '- [ ] one\n- [ ] two\ntyped\n')
      return answer
    }
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('saved')
    expect(useAppStore.getState().notes.get(TASKS)?.content).toBe('- [x] one\n- [ ] two\ntyped\n')
    const write = vi.spyOn(adapter, 'write')
    await useAppStore.getState().saveNote(TASKS)
    expect(write).toHaveBeenCalledWith(TASKS, '- [x] one\r\n- [ ] two\r\ntyped\r\n', '- [x] one\n- [ ] two\n')
  })

  it('holds a save asked for meanwhile until its own text is in the note', async () => {
    const adapter = await openTasks(true)
    const change = adapter.change!
    let go = (): void => {}
    const held = new Promise<void>((resolve) => (go = resolve))
    adapter.change = async (op) => {
      const answer = await change(op)
      await held
      return answer
    }
    const write = vi.spyOn(adapter, 'write')
    const changing = useAppStore.getState().changeNote(TASKS, tick)
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    useAppStore.getState().setNoteContent(TASKS, '- [ ] one\n- [ ] two\ntyped\n')
    const saving = useAppStore.getState().saveNote(TASKS)
    await new Promise((resolve) => setTimeout(resolve, 5))
    go()
    expect(await changing).toBe('saved')
    await saving
    // Made on the text from before the change, a sync server would refuse it.
    expect(write.mock.calls.slice(1)).toEqual([[TASKS, '- [x] one\r\n- [ ] two\r\ntyped\r\n', '- [x] one\n- [ ] two\n']])
    expect(useAppStore.getState().dirty.size).toBe(0)
  })

  it('takes a note off the screen that turns out to be gone, and its tab', async () => {
    const adapter = await openTasks(true)
    useAppStore.getState().openPath(TASKS)
    await adapter.remove(TASKS)
    expect(await useAppStore.getState().changeNote(TASKS, tick)).toBe('missing')
    await vi.waitFor(() => expect(useAppStore.getState().notes.has(TASKS)).toBe(false))
    expect(useAppStore.getState().activeTab()?.path ?? null).toBeNull()
  })

  it.each(['rename', 'delete'] as const)('is followed by a %s asked for while it is being written', async (what) => {
    const adapter = await openTasks(false)
    const write = adapter.write.bind(adapter)
    let go = (): void => {}
    const held = new Promise<void>((resolve) => (go = resolve))
    adapter.write = async (...args) => {
      await held
      await write(...args)
    }
    const change = useAppStore.getState().changeNote(TASKS, tick)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const { renameNote, deleteNote } = useAppStore.getState()
    const then = what === 'rename' ? renameNote(TASKS, 'Done.md') : deleteNote(TASKS)
    go()
    expect(await change).toBe('saved')
    await then
    expect(await adapter.exists(TASKS)).toBe(false)
    if (what === 'rename') {
      expect(await adapter.read('Done.md')).toBe('- [x] one\r\n- [ ] two\r\n')
      await vi.waitFor(() => expect(useAppStore.getState().notes.get('Done.md')?.content).toBe('- [x] one\n- [ ] two\n'))
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(useAppStore.getState().notes.has(TASKS)).toBe(false)
    expect(await adapter.exists('Done.md')).toBe(what === 'rename')
  })

  it('makes twenty changes asked for at once', async () => {
    const adapter = await openTasks(false, 'n:0\n')
    const add = (text: string): string => text.replace(/\d+/, (n) => String(Number(n) + 1))
    const answers = await Promise.all(Array.from({ length: 20 }, () => useAppStore.getState().changeNote(TASKS, add)))
    expect(new Set(answers)).toEqual(new Set(['saved']))
    expect(await adapter.read(TASKS)).toBe('n:20\n')
  })

  it('says a refusal, and why it failed, and nothing for a note that is not there', async () => {
    const adapter = await openTasks(true)
    const { changeNote } = useAppStore.getState()
    expect(await changeNote(TASKS, () => ({ refused: 'That line is locked.' }))).toBe('refused')
    expect(await changeNote('Nowhere.md', tick)).toBe('missing')
    expect(toasts()).toEqual(['That line is locked.'])
    adapter.change = async () => {
      throw new Error('Could not reach http://pc.')
    }
    expect(await changeNote(TASKS, tick)).toBe('failed')
    expect(toasts().at(-1)).toBe('Could not change "Tasks". The server cannot be reached; nothing was lost.')
    adapter.change = async () => {
      throw new Error('You may only read here.')
    }
    expect(await changeNote(TASKS, tick)).toBe('failed')
    expect(toasts().at(-1)).toBe('Could not change "Tasks": You may only read here.')
    expect(await adapter.read(TASKS)).toContain('- [ ] one')
  })
})

describe('renameNote with marks', () => {
  it('goes through adapter.change, and is undone when the name is taken', async () => {
    const adapter = createMemoryVault({ ...SEED }, { name: 'Test vault' })
    const change = vi.fn<NonNullable<VaultAdapter['change']>>(async (op) => {
      if (op.kind === 'rename') await adapter.rename(op.from, op.to)
      return 'saved'
    })
    await useAppStore.getState().openVault(Object.assign(adapter, { change }))
    await useAppStore.getState().renameNote('Concepts/Atomic Notes.md', 'Atoms.md', { undo: ['1'] })
    expect(change).toHaveBeenCalledWith({ kind: 'rename', from: 'Concepts/Atomic Notes.md', to: 'Atoms.md' }, { undo: ['1'] })
    expect(await adapter.exists('Atoms.md')).toBe(true)
    change.mockResolvedValue('changed')
    await useAppStore.getState().renameNote('Atoms.md', 'Taken.md', { undo: ['2'] })
    expect(useAppStore.getState().notes.has('Atoms.md')).toBe(true)
    expect(toasts().at(-1)).toMatch(/^Could not rename: "Taken.md" already exists/)
  })
})

describe('the Changes tab and what an undo writes', () => {
  const retype = (): null => null
  const store = () => useAppStore.getState()
  async function openWritable(write = vi.fn(async (): Promise<{ hash: string } | 'changed'> => ({ hash: 'new' }))): Promise<typeof write> {
    const adapter = createMemoryVault({ 'Plan.md': 'by the AI', 'Home.md': '[[Plan]]' })
    Object.assign(adapter, { change: write })
    await store().openVault(adapter)
    return write
  }

  it('is told what to show each time it is asked for, also the same twice', async () => {
    await openWritable()
    store().openChanges({ path: 'Plan.md' })
    const first = store().changesFocus!
    expect(store().activeTab()?.kind).toBe('changes')
    expect(first).toMatchObject({ path: 'Plan.md' })
    store().openChanges({ path: 'Plan.md' })
    expect(store().changesFocus!.seq).toBeGreaterThan(first.seq)
    await openWritable()
    expect(store().changesFocus).toBeNull()
  })

  it('is not written over a text that is not saved', async () => {
    const write = await openWritable()
    store().setNoteContent('Plan.md', 'typed')
    expect(await store().putBack({ kind: 'write', path: 'Plan.md', data: 'old', base: { hash: 'x' } }, {}, retype)).toBe('changed')
    expect(write).not.toHaveBeenCalled()
    expect(store().notes.get('Plan.md')?.content).toBe('typed')
  })

  it('leaves the note as it is when the file was another one by then', async () => {
    await openWritable(vi.fn(async () => 'changed' as const))
    expect(await store().putBack({ kind: 'write', path: 'Plan.md', data: 'old', base: { hash: 'x' } }, {}, retype)).toBe('changed')
    expect(store().notes.get('Plan.md')?.content).toBe('by the AI')
  })

  it('says whether a note was renamed', async () => {
    await openWritable()
    expect(await store().renameNote('Plan.md', 'Home.md')).toBe(false)
    expect(await store().renameNote('Plan.md', 'Ideas.md')).toBe(true)
    expect(store().notes.get('Home.md')?.content).toBe('[[Ideas]]')
  })
})
