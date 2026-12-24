/** What the review adds to the shell: a button with a dot, a tab, two commands, and the runner behind them. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { weekAt } from '../../core/guardian/week'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { Ribbon } from '../Ribbon'
import { Workspace } from '../Workspace'
import { useReview } from '../reviewState'
import { review } from './review'

// The tab is fetched when it is opened, which takes more than a second on a busy machine.
configure({ asyncUtilTimeout: 10_000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const Background = review.background!
const FILES = { 'Home.md': '# Home\n## Prices\n', 'A.md': 'See [[Home#Prizes]].\n' }
const command = (title: string) => review.commands!({} as never).find((one) => one.title === title)!

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  // Nobody waits here for a quiet moment.
  vi.stubGlobal('requestIdleCallback', (run: IdleRequestCallback) => setTimeout(() => run({ didTimeout: false, timeRemaining: () => 10 }), 0))
  vi.stubGlobal('cancelIdleCallback', (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the review in the shell', () => {
  it('has a dot until what is new was looked at', async () => {
    await store().openVault(createMemoryVault(FILES))
    render(
      <>
        <Ribbon onOpenSettings={() => {}} />
        <Workspace />
        <Background />
      </>,
    )
    expect(screen.getByRole('button', { name: 'Review' }).querySelector('.ribbon-badge')).toBeNull()
    const button = await screen.findByRole('button', { name: 'Review, something new' })
    expect(button.querySelector('.ribbon-badge.is-dot')).toBeTruthy()
    fireEvent.click(button)
    expect(await screen.findByText(/has no heading "Prizes"/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Review' })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' }).querySelector('.ribbon-badge')).toBeNull())
  })

  it('looks at nothing while no vault is open, and forgets what it found with the vault', async () => {
    render(<Background />)
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))))
    expect(useReview.getState().report).toBeNull()
    await act(async () => void (await store().openVault(createMemoryVault(FILES))))
    await waitFor(() => expect(useReview.getState().report?.checked).toBe(2))
    act(() => useAppStore.setState(PRISTINE, true))
    expect(useReview.getState()).toMatchObject({ report: null, isNew: false })
  })

  it('has commands, and none to write where nothing can be written', async () => {
    const enabled = (): string[] => review.commands!({} as never).filter((one) => one.enabled!()).map((one) => one.title)
    expect(enabled()).toEqual([])
    await store().openVault(createMemoryVault({}, { writable: false }))
    expect(enabled()).toEqual(['Open review'])
    await store().openVault(createMemoryVault(FILES))
    expect(enabled()).toEqual(['Open review', "Write this week's review note"])
    void command('Open review').run()
    expect(store().activeTab()?.kind).toBe('review')
    // Without the runner behind the app, too: it was not fetched yet.
    await command("Write this week's review note").run()
    expect(store().activeTab()?.path).toBe(`Memory/Review/${weekAt(Date.now()).name}.md`)
  })
})
