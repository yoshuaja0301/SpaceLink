/** What asking the notes adds to the shell: a tab whose view comes later, and the ways to it. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../../state/store'
import { FakeModels, openNotes, owned } from '../askUnderTest'
import { NOTHING_ASKED, useAsk } from '../useAsk'
import { Ribbon } from '../Ribbon'
import { SettingsModal } from '../SettingsModal'
import { Workspace } from '../Workspace'
import { buildCommands } from '../commands'
import { packsOfBar } from '.'
import { brain } from './brain'
import { questions } from './questions'

configure({ asyncUtilTimeout: 20_000 })
vi.setConfig({ testTimeout: 30_000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const command = () => buildCommands({ activePath: null, isStarred: false }).find(({ title }) => title === 'Ask your notes')!
const field = () => screen.findByRole('textbox', { name: 'Your question' })
const asks = () => store().panes.flatMap(({ tabs }) => tabs).filter(({ kind }) => kind === 'ask').length

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  useAsk.setState(NOTHING_ASKED)
  await openNotes({ 'Home.md': '# Home\n\nThe garden.', 'Work/Plan.md': 'The garden of the plan.' })
})
afterEach(cleanup)

describe('asking the notes in the shell', () => {
  it('opens one tab with the cursor in its field, from the button and from the palette', async () => {
    render(
      <>
        <Ribbon onOpenSettings={() => {}} />
        <Workspace />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ask your notes' }))
    await waitFor(async () => expect(document.activeElement).toBe(await field()))
    expect(screen.getByRole('tab', { name: 'Ask' })).toBeTruthy()
    ;(document.activeElement as HTMLElement).blur()
    expect(command().shortcut).toBe('Ctrl+J')
    act(() => void command().run())
    expect(asks()).toBe(1)
    await waitFor(async () => expect(document.activeElement).toBe(await field()))
  })

  it('goes to the tab that is open in another pane', () => {
    const [left] = store().panes
    store().openView('ask')
    store().splitPane()
    store().openPath('Home.md')
    void command().run()
    expect(store().activePaneId).toBe(left!.id)
    expect(asks()).toBe(1)
  })

  it('is not offered without a vault', () => {
    useAppStore.setState({ adapter: null })
    expect(command().enabled!()).toBe(false)
  })

  it('has its button right after that of the brain', () => {
    expect(packsOfBar.slice(0, 2)).toEqual([brain, questions])
  })
})

describe('the ways to a question', () => {
  it('from a folder begins a conversation about it', async () => {
    const [item] = questions.folderMenu!({ path: 'Work' } as never)
    expect(item!.label).toBe('Ask about this folder…')
    item!.onSelect!()
    expect(asks()).toBe(1)
    await waitFor(() => expect(useAsk.getState().folder).toBe('Work'))
  })

  it('from the search asks at once, about all notes', async () => {
    await import('../asking')
    useAsk.setState({ folder: 'Work' })
    const [item] = questions.searchActions!('garden')
    expect(item!.label).toBe('Ask this')
    item!.onSelect!()
    expect(asks()).toBe(1)
    await waitFor(() => expect(useAsk.getState().open).toMatchObject({ question: 'garden', step: 'found' }))
    expect(useAsk.getState().folder).toBeNull()
    expect(useAsk.getState().cited.map(({ path }) => path).sort()).toEqual(['Home.md', 'Work/Plan.md'])
  })
})

describe('the AI models in the settings', () => {
  it('have a section where the server knows them, and none elsewhere', async () => {
    render(<SettingsModal open onClose={() => {}} />)
    expect(screen.queryByRole('heading', { name: 'AI models' })).toBeNull()
    cleanup()
    await openNotes({}, new FakeModels(owned()))
    render(<SettingsModal open onClose={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'AI models' })).toBeTruthy()
    expect(await screen.findByText('Off. Nothing leaves this server.')).toBeTruthy()
  })
})
