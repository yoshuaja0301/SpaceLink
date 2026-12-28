import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, makeNote, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import BookmarksSection from './BookmarksSection'
import { bookmarkFile, bookmarkFolder, bookmarkSearch, editBookmarks, followFolders } from './bookmarking'
import OutgoingLinks from './OutgoingLinks'
import { finding } from './packs/finding'
import PropertiesSection from './PropertiesSection'
import { putRenameAway } from './renameProperty'
import { StarredPanel } from './StarredPanel'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const read = (path = 'Bookmarks.md'): Promise<string> => vault.read(path)

let vault: VaultAdapter

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<void> {
  vault = Object.assign(createMemoryVault(files), patch)
  await store().openVault(vault)
  useAppStore.setState({ toasts: [] })
}

const pick = (name: string): void => {
  const item = screen.getByRole('menuitem', { name })
  fireEvent.click(item)
}
const more = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name: `More for ${name}` }))
}

beforeEach(() => {
  localStorage.clear()
  putRenameAway()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})
afterEach(cleanup)

const BOOKMARKS = `# Bookmarks

My own words.

- [[Plans/Launch]]
- [[Plans/Launch#Risks|The risks]]
- [Open tasks](spacelink:search?q=%5Bstatus%3Aopen%5D)
- [[Lost]]
- Reading
  - [Papers](spacelink:folder?path=Papers)
  - [Format](https://jsoncanvas.org/)
- [Trick](javascript:alert)
`
const VAULT = { 'Bookmarks.md': BOOKMARKS, 'Plans/Launch.md': '# Launch\n\n## Risks\n', 'Papers/One.md': 'x\n', 'Other.md': 'x\n' }

describe('the bookmarks', () => {
  it('shows what is in the note, and says what is gone', async () => {
    await open(VAULT)
    render(<BookmarksSection />)
    const list = screen.getByRole('list', { name: 'Bookmarks' })
    expect(within(list).getAllByRole('listitem').map((item) => item.querySelector('.nav-item-title')!.textContent)).toEqual([
      'Launch',
      'The risks',
      'Open tasks',
      'LostNot in this vault',
      'Reading',
      'Papers',
      'Format',
      'Trick',
    ])
    expect(screen.queryByText('My own words.')).toBeNull()
    // A link it does not know leads nowhere.
    expect(screen.getByText('Trick').closest('a, button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Format' })).toHaveProperty('href', 'https://jsoncanvas.org/')

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(store().activeTab()?.path).toBe('Plans/Launch.md')
    fireEvent.click(screen.getByRole('button', { name: 'Open tasks' }))
    await waitFor(() => expect(store().searchQuery).toBe('[status:open]'))
    fireEvent.click(screen.getByRole('button', { name: 'Papers' }))
    expect(store().activeTab()).toMatchObject({ kind: 'table', path: 'Papers' })
    // Nothing was made for the one that is gone.
    expect([...store().notes.keys()].sort()).toEqual(Object.keys(VAULT).sort())
  })

  it('has the sign of the view a bookmark opens', async () => {
    await open({ 'Bookmarks.md': '- [All](spacelink:graph)\n- [Alive](spacelink:brain)\n- [Papers](spacelink:folder?path=Papers)\n- [Open](spacelink:search?q=x)\n' })
    render(<BookmarksSection />)
    const signs = screen.getAllByRole('listitem').map((item) => /icon-(\w+)/.exec(item.querySelector('.icon')!.getAttribute('class')!)![1])
    expect(signs).toEqual(['graph', 'brain', 'table', 'search'])
  })

  it('folds a group, and remembers it', async () => {
    await open(VAULT)
    const { unmount } = render(<BookmarksSection />)
    fireEvent.click(screen.getByRole('button', { name: /^Reading/ }))
    expect(screen.queryByText('Papers')).toBeNull()
    unmount()
    render(<BookmarksSection />)
    expect(screen.getByRole('button', { name: /^Reading/ }).getAttribute('aria-expanded')).toBe('false')
  })

  it('moves, groups and removes from the menu, and leaves the other words', async () => {
    await open(VAULT)
    render(<BookmarksSection />)
    more('Launch')
    expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe('true')
    pick('Move down')
    await waitFor(async () => expect(await read()).toMatch(/Risks\|The risks\]\]\n- \[\[Plans\/Launch\]\]/))
    more('Launch')
    pick('Move to group…')
    pick('Reading')
    await waitFor(async () => expect(await read()).toContain('jsoncanvas.org/)\n  - [[Plans/Launch]]\n'))
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('More for Launch'))
    more('Launch')
    pick('Move to group…')
    pick('Out of all groups')
    await waitFor(async () => expect(await read()).toContain('\n- [[Plans/Launch]]\n'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove the bookmark Lost' }))
    await waitFor(async () => expect(await read()).not.toContain('Lost'))
    expect(await read()).toContain('My own words.')

    more('Open tasks')
    pick('Move to group…')
    pick('New group…')
    await waitFor(() => expect(store().dialog?.kind).toBe('prompt'))
    await act(async () => store().resolveDialog('Work'))
    await waitFor(async () => expect(await read()).toContain('- Work\n  - [Open tasks]'))
  })

  it('moves with Alt and the arrows', async () => {
    await open(VAULT)
    render(<BookmarksSection />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'The risks' }), { key: 'ArrowUp', altKey: true })
    await waitFor(async () => expect(await read()).toMatch(/The risks\]\]\n- \[\[Plans\/Launch\]\]/))
  })

  it('makes the note with the first one, and takes a second one once', async () => {
    await open({ 'Plans/Launch.md': '# Launch\n', 'Launch.md': 'x\n' })
    await Promise.all([bookmarkFile('Plans/Launch.md'), bookmarkFolder('Plans'), bookmarkSearch('[status:open] (a)')])
    expect(await read()).toBe(
      '# Bookmarks\n\n- [[Plans/Launch]]\n- [Plans](spacelink:folder?path=Plans)\n- [\\[status:open\\] (a)](spacelink:search?q=%5Bstatus%3Aopen%5D%20%28a%29)\n',
    )
    await vault.write('Bookmarks.md', '- [[plans/launch.md]]\n')
    await bookmarkFile('Plans/Launch.md')
    expect(await read()).toBe('- [[plans/launch.md]]\n')
    expect(toasts().at(-1)).toBe('"Launch" is bookmarked already.')
  })

  it('takes no search with a pattern, which no link may run', async () => {
    await open(VAULT)
    await bookmarkSearch('plan /a+b/')
    expect(await read()).toBe(BOOKMARKS)
    expect(toasts()).toEqual(['A search pattern cannot be bookmarked.'])
  })

  it('keeps what another device added, and what is being typed', async () => {
    await open(VAULT)
    await vault.write('Bookmarks.md', `${BOOKMARKS}- [[Papers/One]]\n`)
    await bookmarkFile('Other.md')
    expect(await read()).toBe(`${BOOKMARKS}- [[Papers/One]]\n- [[Other]]\n`)
    store().setNoteContent('Bookmarks.md', `${await read()}\nTyped`)
    await editBookmarks((text) => text.replace('- [[Lost]]\n', ''))
    expect(await read()).toBe(`${BOOKMARKS.replace('- [[Lost]]\n', '')}- [[Papers/One]]\n- [[Other]]\n\nTyped`)
  })

  it('offers nothing in a vault that cannot be written', async () => {
    await open(VAULT, { writable: false })
    render(<BookmarksSection />)
    expect(screen.getByRole('button', { name: 'Add a bookmark of what is open' })).toHaveProperty('disabled', true)
    more('Launch')
    for (const name of ['Move up', 'Move down', 'Move to group…', 'Remove bookmark']) {
      expect(screen.getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true')
    }
    expect(finding.fileMenu!({ path: 'Other.md' } as never)).toEqual([])
    expect(finding.searchActions!('x')).toEqual([])
    cleanup()
    await open(VAULT, { accessOf: (path) => (path === 'Bookmarks.md' ? 'read' : 'write') })
    expect(finding.fileMenu!({ path: 'Other.md' } as never)).toEqual([])
  })

  it('does not say that something is bookmarked when the note could not be made', async () => {
    await open({ 'Other.md': 'x\n' })
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, bookmarksNote: 'Kept/Bookmarks.md' } })
    // A folder nobody told this device of: the server says no when it is asked.
    let refused = false
    vault.accessOf = (path) => (refused && path.startsWith('Kept/') ? 'none' : 'write')
    vault.write = async () => {
      refused = true
      throw new Error('You are not allowed to change this.')
    }
    await bookmarkFile('Other.md')
    expect(toasts()).toEqual(['You are not allowed to make notes in "Kept".'])
    // It was never typed, so it is no unsaved text either.
    expect(store().dirty.size).toBe(0)
  })

  it('follows a folder that got another name', async () => {
    await open(VAULT)
    await store().renameNote('Papers/One.md', 'Read/One.md')
    await followFolders([['Papers/One.md', 'Read/One.md']])
    expect(await read()).toContain('(spacelink:folder?path=Read)')
    // One file going somewhere else is no renaming of the folder it left.
    await store().renameNote('Read/One.md', 'Plans/One.md')
    await followFolders([['Read/One.md', 'Plans/One.md']])
    expect(await read()).toContain('(spacelink:folder?path=Read)')
  })

  it('stands in the panel of the stars', async () => {
    await open(VAULT)
    render(<StarredPanel />)
    expect(screen.getByText('Starred and bookmarks')).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'Bookmarks' })).toBeTruthy()
  })
})

describe('a random note', () => {
  const run = async (): Promise<void> => {
    await finding.commands!({} as never).find(({ id }) => id === 'finding:random')!.run()
  }

  it('is another one, and no template', async () => {
    await open({ 'a.md': '', 'b.md': '', 'Templates/t.md': '' })
    store().openPath('a.md')
    for (let n = 0; n < 6; n += 1) {
      const before = store().activeTab()!.path
      await run()
      expect(store().activeTab()!.path).toBe(before === 'a.md' ? 'b.md' : 'a.md')
    }
  })

  it('says when there is no other', async () => {
    await open({ 'a.md': '', 'Templates/t.md': '' })
    store().openPath('a.md')
    await run()
    expect(toasts()).toEqual(['There is no other note.'])
  })
})

describe('the properties', () => {
  const FILES = { 'a.md': '---\nstate: open\nn: 1\n---\n', 'b.md': '---\nstate: 5\nn: 2\n---\n', 'c.md': '---\nstate: x\n---\n' }

  it('lists them, sorts, searches, and finds another kind', async () => {
    await open(FILES)
    render(<PropertiesSection />)
    const names = (): (string | null)[] => screen.getAllByRole('button', { name: /, in \d+ notes?$/ }).map((row) => row.getAttribute('aria-label'))
    expect(names()).toEqual(['n, numbers, in 2 notes', 'state, text, in 3 notes'])
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'count' } })
    expect(names()[0]).toBe('state, text, in 3 notes')
    fireEvent.click(screen.getByRole('button', { name: /^state/ }))
    expect(store().searchQuery).toBe('["state"]')
    more('n')
    expect(screen.getByRole('menuitem', { name: /different kind/ }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    more('state')
    pick('Find notes where it is a different kind')
    expect(within(screen.getByRole('list', { name: 'Notes where state does not hold text' })).getAllByRole('button').map((one) => one.title)).toEqual(['b.md'])
  })

  it('renames, says what came of it, and takes it back', async () => {
    await open(FILES)
    render(<PropertiesSection />)
    more('state')
    pick('Rename everywhere…')
    await waitFor(() => expect(store().dialog?.kind).toBe('prompt'))
    await act(async () => store().resolveDialog('status'))
    await waitFor(() => expect(store().dialog?.kind).toBe('confirm'))
    await act(async () => store().resolveDialog(true))
    await screen.findByText('Renamed in 3 notes.')
    expect(await read('a.md')).toBe('---\nstatus: open\nn: 1\n---\n')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('The old name is back in 3 notes.')
    expect(await read('a.md')).toBe(FILES['a.md'])
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/old name is back/)).toBeNull()
  })

  it('does not rename in a vault that cannot be written', async () => {
    await open(FILES, { writable: false })
    render(<PropertiesSection />)
    more('state')
    expect(screen.getByRole('menuitem', { name: 'Rename everywhere…' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('links out of a note', () => {
  const FILES = { 'a.md': '[[Plan]] [[Plan]] [[Lost]] [[lost.png]]\nOther notes: Other and other.\n', 'Plan.md': '', 'Other.md': '' }

  it('shows each once, and makes what is missing', async () => {
    await open(FILES)
    render(<OutgoingLinks path="a.md" />)
    const plan = screen.getByTitle('Plan.md')
    expect(plan.textContent).toBe('Plan2')
    expect(plan.dataset).toMatchObject({ preview: 'Plan.md', previewFrom: 'a.md' })
    expect(screen.queryByRole('button', { name: 'Create lost.png' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create Lost' }))
    await waitFor(() => expect(store().notes.has('Lost.md')).toBe(true))
  })

  it('links one, or all of a note', async () => {
    await open(FILES)
    const view = render(<OutgoingLinks path="a.md" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Link Other on line 2' })[2]!)
    await waitFor(async () => expect(await read('a.md')).toContain('Other and [[Other|other]].'))
    view.unmount()
    await open(FILES)
    render(<OutgoingLinks path="a.md" />)
    fireEvent.click(screen.getByRole('button', { name: 'Link all 3 places that name Other' }))
    await waitFor(async () => expect(await read('a.md')).toContain('[[Other]] notes: [[Other]] and [[Other|other]].'))
  })

  it('looks for names only while that section is open', async () => {
    await open(FILES)
    render(<OutgoingLinks path="a.md" />)
    fireEvent.click(screen.getByRole('button', { name: /^Names of other notes/ }))
    expect(screen.queryByRole('button', { name: /^Link all/ })).toBeNull()
  })

  it('says why nothing can be linked in a note that may only be read', async () => {
    await open(FILES, { accessOf: (path) => (path === 'a.md' ? 'read' : 'write') })
    render(<OutgoingLinks path="a.md" />)
    const button = screen.getByRole('button', { name: /^Link all/ })
    expect(button).toHaveProperty('disabled', true)
    expect(button.title).toBe('You can read this note but not change it.')
  })

  it('does not write over a note that changed meanwhile', async () => {
    await open(FILES)
    render(<OutgoingLinks path="a.md" />)
    await vault.write('a.md', 'All new, Other than before.\n')
    fireEvent.click(screen.getByRole('button', { name: /^Link all/ }))
    await waitFor(() => expect(toasts()).toEqual(['"a" has changed. Look again where the name is now.']))
    expect(await read('a.md')).toBe('All new, Other than before.\n')
  })
})

describe('what moves', () => {
  it('goes along with the bookmarks note itself', async () => {
    vi.useFakeTimers()
    try {
      useAppStore.setState({ adapter: null, notes: new Map([['Bookmarks.md', makeNote('Bookmarks.md', '', 0)]]) })
      const Background = finding.background!
      render(<Background />)
      const { sayMoved } = await import('../state/store')
      useAppStore.setState({ notes: new Map([['My/Marks.md', makeNote('My/Marks.md', '', 0)]]) })
      act(() => sayMoved('Bookmarks.md', 'My/Marks.md', store().vaultEpoch))
      expect(store().settings.bookmarksNote).toBe('My/Marks.md')
    } finally {
      vi.useRealTimers()
    }
  })

  it('is followed once all files of a folder are there, by its bookmark', async () => {
    await open({ 'Bookmarks.md': '- [Papers](spacelink:folder?path=Papers)\n', 'Papers/One.md': '1\n', 'Papers/Two.md': '2\n' })
    const Background = finding.background!
    render(<Background />)
    await act(() => store().renameNote('Papers/One.md', 'Read/One.md'))
    await act(() => store().renameNote('Papers/Two.md', 'Read/Two.md'))
    await waitFor(async () => expect(await read('Bookmarks.md')).toContain('path=Read'), { timeout: 4_000 })
  }, 10_000)
})
