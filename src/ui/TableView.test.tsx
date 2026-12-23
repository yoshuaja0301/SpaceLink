/**
 * The table view, driven as somebody would drive it.
 *
 * The core decisions — columns, ordering, comparison — are tested without a DOM
 * next to the code that makes them. These are about the parts only the
 * component owns: that a cell writes to the right note's frontmatter and to no
 * other, that sorting a column is reachable from a header, and that opening a
 * row opens the note.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { emptyIndex } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import type { AppState } from '../state/store'
import { makeNote, useAppStore } from '../state/store'
import type { Note, NotePath } from '../types'
import { TableView, tableAsBase } from './TableView'

const PANE_ID = 'pane-a'
const PRISTINE = useAppStore.getState() as AppState

const VAULT: Record<string, string> = {
  'Projects/Alpha.md': '---\nstatus: doing\nowner: me\ndue: 3\n---\n# Alpha\n',
  'Projects/Beta.md': '---\nstatus: done\nowner: you\n---\n# Beta\n',
  'Projects/Deep/Gamma.md': '---\nstatus: doing\n---\n# Gamma\n',
  'Elsewhere/Other.md': '---\nstatus: doing\n---\n# Other\n',
}

beforeEach(() => {
  const notes = new Map<NotePath, Note>()
  for (const [path, content] of Object.entries(VAULT)) {
    notes.set(path as NotePath, makeNote(path as NotePath, content, 0))
  }
  useAppStore.setState(
    {
      ...PRISTINE,
      notes,
      attachments: [],
      index: emptyIndex(),
      adapter: null,
      dirty: new Set(),
      saving: new Set(),
      toasts: [],
      panes: [{ id: PANE_ID, tabs: [], activeTabId: null }],
      activePaneId: PANE_ID,
    },
    true,
  )
})

afterEach(cleanup)

function show(folder = 'Projects'): void {
  render(<TableView folder={folder} paneId={PANE_ID} />)
}

/** The note's text as the store now holds it. */
function text(path: string): string {
  return useAppStore.getState().notes.get(path as NotePath)?.content ?? ''
}

/** Row names, in the order the table shows them. */
function rowNames(): string[] {
  return [...document.querySelectorAll('tbody tr th button')].map((cell) => cell.textContent ?? '')
}

describe('a folder as a table', () => {
  it('shows the notes under the folder and a column for each property', () => {
    show()
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma'])
    const headers = [...document.querySelectorAll('thead th')].map((cell) => cell.textContent ?? '')
    expect(headers).toEqual(['Name', 'status', 'owner', 'due'])
    // A note in a different folder is not in this table.
    expect(rowNames()).not.toContain('Other')
  })

  it('writes an edited cell into that note, and into no other', () => {
    // Deliberately not the first note in the vault: a cell that wrote to
    // whichever note came first would pass a test that edited that one.
    show()
    const alpha = text('Projects/Alpha.md')
    const gamma = text('Projects/Deep/Gamma.md')
    act(() => {
      fireEvent.change(screen.getByLabelText('status of Beta'), { target: { value: 'doing' } })
      fireEvent.blur(screen.getByLabelText('status of Beta'))
    })
    expect(text('Projects/Beta.md')).toBe('---\nstatus: doing\nowner: you\n---\n# Beta\n')
    expect(text('Projects/Alpha.md'), 'another note was written').toBe(alpha)
    expect(text('Projects/Deep/Gamma.md'), 'another note was written').toBe(gamma)
  })

  it('keeps the kind of value the property already had', () => {
    show()
    act(() => {
      fireEvent.change(screen.getByLabelText('due of Alpha'), { target: { value: '10' } })
      fireEvent.blur(screen.getByLabelText('due of Alpha'))
    })
    // A number, not the string "10" — which would sort after "9".
    expect(text('Projects/Alpha.md')).toContain('due: 10\n')
  })

  it('keeps what it does not understand in the note of an edited cell', () => {
    const path = 'Projects/Alpha.md' as NotePath
    const note = '---\n# mine\nstatus: doing\nDue date: soon\ngeo:\n  lat: 1.5\nratings: [1, 2]\n---\n# Alpha\n'
    act(() => {
      useAppStore.setState({ notes: new Map(useAppStore.getState().notes).set(path, makeNote(path, note, 0)) })
    })
    show()
    act(() => {
      fireEvent.change(screen.getByLabelText('status of Alpha'), { target: { value: 'done' } })
      fireEvent.blur(screen.getByLabelText('status of Alpha'))
    })
    expect(text(path)).toBe(note.replace('doing', 'done'))
    const geo = screen.getByLabelText('geo of Alpha') as HTMLInputElement
    expect([geo.value, geo.readOnly, geo.title]).toEqual([
      'lat: 1.5',
      true,
      'This property has several levels. Edit it in the text of the note.',
    ])
    expect((screen.getByLabelText('geo of Beta') as HTMLInputElement).readOnly).toBe(false)
  })

  it('says why an edit was refused, and puts the cell back', () => {
    const path = 'Projects/Alpha.md' as NotePath
    const note = '---\nstatus: doing\njust a line\n---\n# Alpha\n'
    act(() => {
      useAppStore.setState({ notes: new Map(useAppStore.getState().notes).set(path, makeNote(path, note, 0)) })
    })
    show()
    const cell = screen.getByLabelText('status of Alpha') as HTMLInputElement
    act(() => {
      fireEvent.change(cell, { target: { value: 'done' } })
      fireEvent.blur(cell)
    })
    expect(text(path)).toBe(note)
    expect(cell.value).toBe('doing')
    expect(useAppStore.getState().toasts.map((toast) => [toast.kind, toast.message])).toEqual([
      [
        'error',
        'These properties are written in a way SpaceLink cannot change safely. Edit them in the text of the note.',
      ],
    ])
  })

  it('goes by the text of the note where what was read of it is older', () => {
    // The parse of a very long note waits for a pause in the typing.
    const path = 'Projects/Alpha.md' as NotePath
    const content = '---\nstatus: |\n  one\n  two\nowner: me\ndue: 3\n---\n# Alpha\n'
    act(() => {
      const older = useAppStore.getState().notes.get(path)!
      useAppStore.setState({ notes: new Map(useAppStore.getState().notes).set(path, { ...older, content }) })
    })
    show()
    const cell = screen.getByLabelText('status of Alpha') as HTMLInputElement
    act(() => {
      fireEvent.change(cell, { target: { value: 'done' } })
      fireEvent.blur(cell)
    })
    expect(text(path)).toBe(content)
    expect(useAppStore.getState().toasts).toHaveLength(1)
  })

  it('adds a property to a note that did not have it', () => {
    // Gamma has no owner. The column exists because its neighbours do, and
    // filling the cell has to create the property rather than do nothing.
    show()
    act(() => {
      fireEvent.change(screen.getByLabelText('owner of Gamma'), { target: { value: 'them' } })
      fireEvent.blur(screen.getByLabelText('owner of Gamma'))
    })
    expect(text('Projects/Deep/Gamma.md')).toBe('---\nstatus: doing\nowner: them\n---\n# Gamma\n')
  })

  it('writes nothing when a cell is abandoned with Escape, or left after a change from elsewhere', () => {
    show()
    const cell = screen.getByLabelText('status of Alpha') as HTMLInputElement
    act(() => cell.focus())
    act(() => {
      fireEvent.change(cell, { target: { value: 'half ty' } })
    })
    act(() => {
      fireEvent.keyDown(cell, { key: 'Escape' })
    })
    expect(document.activeElement).not.toBe(cell)
    expect(text('Projects/Alpha.md')).toBe(VAULT['Projects/Alpha.md'])
    expect(cell.value).toBe('doing')

    act(() => cell.focus())
    const elsewhere = VAULT['Projects/Alpha.md']!.replace('doing', 'done')
    const notes = new Map(useAppStore.getState().notes)
    notes.set('Projects/Alpha.md' as NotePath, makeNote('Projects/Alpha.md' as NotePath, elsewhere, 1))
    act(() => useAppStore.setState({ notes }))
    act(() => cell.blur())
    expect(text('Projects/Alpha.md')).toBe(elsewhere)
    expect(cell.value).toBe('done')
  })

  it('leaves the note alone when a cell is left as it was', () => {
    // Not merely "writes the same bytes": going through the writer at all
    // would tidy the block — `status:    doing` becomes `status: doing` — so a
    // note somebody only looked at would come back reformatted. The note here
    // is spelled awkwardly on purpose.
    const path = 'Projects/Alpha.md' as NotePath
    const awkward = '---\nstatus:    doing\nowner: me\ndue: 3\n---\n# Alpha\n'
    act(() => {
      useAppStore.setState({
        notes: new Map(useAppStore.getState().notes).set(path, makeNote(path, awkward, 0)),
      })
    })
    show()
    act(() => {
      fireEvent.blur(screen.getByLabelText('status of Alpha'))
    })
    expect(text('Projects/Alpha.md')).toBe(awkward)
  })

  it('sorts by a column, and turns the sort around on a second click', () => {
    show()
    const owner = screen.getByRole('button', { name: /^owner/ })
    act(() => {
      fireEvent.click(owner)
    })
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma'])
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^owner/ }))
    })
    // Reversed among the notes that have an owner; Gamma has none, so it stays
    // last either way.
    expect(rowNames()).toEqual(['Beta', 'Alpha', 'Gamma'])
  })

  it('says which way a column is sorted, for anyone not looking at the arrow', () => {
    show()
    const header = () => screen.getByRole('columnheader', { name: /status/ })
    expect(header().getAttribute('aria-sort')).toBe('none')
    act(() => {
      fireEvent.click(within(header()).getByRole('button'))
    })
    expect(header().getAttribute('aria-sort')).toBe('ascending')
    act(() => {
      fireEvent.click(within(header()).getByRole('button'))
    })
    expect(header().getAttribute('aria-sort')).toBe('descending')
  })

  it('filters on the name and on any value, and says how many are left', () => {
    show()
    const filter = screen.getByLabelText('Filter the table')
    act(() => {
      fireEvent.change(filter, { target: { value: 'done' } })
    })
    expect(rowNames()).toEqual(['Beta'])
    expect(screen.getByText('1 of 3 notes')).toBeTruthy()

    act(() => {
      fireEvent.change(filter, { target: { value: 'zzz' } })
    })
    expect(rowNames()).toEqual([])
    expect(screen.getByText(/Nothing matches/)).toBeTruthy()
  })

  it('opens the note when its name is clicked', () => {
    show()
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Beta' }))
    })
    const pane = useAppStore.getState().panes.find((one) => one.id === PANE_ID)!
    expect(pane.tabs.map((tab) => tab.path)).toContain('Projects/Beta.md')
  })

  it('says so for a folder with nothing in it', () => {
    show('Empty')
    expect(screen.getByText('No notes in this folder yet.')).toBeTruthy()
    expect(document.querySelector('table')).toBeNull()
  })

  it('takes the whole vault for the root', () => {
    show('')
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma', 'Other'])
    expect(screen.getByText('All notes')).toBeTruthy()
  })

  it('drops a sort whose column has gone', () => {
    // The last note using a property loses it, the column disappears, and a
    // table still sorted by it would be ordered by something not on screen.
    show()
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^due/ }))
    })
    expect(screen.getByRole('columnheader', { name: /due/ }).getAttribute('aria-sort')).toBe('ascending')

    act(() => {
      useAppStore.getState().setNoteContent(
        'Projects/Alpha.md' as NotePath,
        '---\nstatus: doing\nowner: me\n---\n# Alpha\n',
      )
    })
    expect(screen.queryByRole('columnheader', { name: /due/ })).toBeNull()
    expect(rowNames()).toEqual(['Alpha', 'Beta', 'Gamma'])
    // And the table says what it *is* sorted by. Left pointing at a column
    // nobody can see, no header claims the sort at all — and the property
    // coming back, on an undo, would silently re-sort the table.
    expect(screen.getByRole('columnheader', { name: /Name/ }).getAttribute('aria-sort')).toBe('ascending')
  })
})

describe('a table as a base', () => {
  it('has the notes of the folder, the columns and the sort', () => {
    expect(parse(tableAsBase('Projects/Deep', ['status', 'due'], { key: 'due', direction: 'desc' }))).toEqual({
      filters: { and: ['file.inFolder("Projects/Deep")', 'file.ext == "md"'] },
      views: [
        {
          type: 'table',
          name: 'Table',
          order: ['file.name', 'note.status', 'note.due'],
          sort: [{ property: 'note.due', direction: 'DESC' }],
        },
      ],
    })
  })

  it('has all notes for the top of the vault, and no sort when there is none', () => {
    const base = parse(tableAsBase('', [], null))
    expect(base.filters).toEqual({ and: ['file.ext == "md"'] })
    expect(base.views[0]).not.toHaveProperty('sort')
  })

  it.each(['a: b', 'x #y', '"quoted"', "it's", '- dash', 'yes ', 'tab\there', 'Größe', 'back\\slash', '[list]', '日本'])(
    'keeps a name with signs in it: %s',
    (name) => {
      const base = parse(tableAsBase(name, [name], { key: name, direction: 'asc' }))
      expect(base.filters.and[0]).toBe(`file.inFolder(${JSON.stringify(name)})`)
      expect(base.views[0].order).toEqual(['file.name', `note.${name}`])
      expect(base.views[0].sort[0].property).toBe(`note.${name}`)
    },
  )

  it('is made with one click, and opened', async () => {
    const vault = createMemoryVault(VAULT)
    await useAppStore.getState().openVault(vault)
    render(<TableView folder="Projects" paneId={useAppStore.getState().activePaneId} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save as a base' }))
    })
    expect(parse(await vault.read('Projects/Projects.base')).views[0].order).toEqual([
      'file.name',
      'note.status',
      'note.owner',
      'note.due',
    ])
    expect(useAppStore.getState().activeTab()).toMatchObject({ kind: 'base', path: 'Projects/Projects.base' })
  })

  it('cannot be made in a vault that is read-only', async () => {
    await useAppStore.getState().openVault(createMemoryVault(VAULT, { writable: false }))
    render(<TableView folder="Projects" paneId={useAppStore.getState().activePaneId} />)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Save as a base' })
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('This vault is read-only.')
  })
})
