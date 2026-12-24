import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { BacklinksPanel } from './BacklinksPanel'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

const card = (id: string, more: object) => ({ id, x: 0, y: 0, width: 200, height: 100, ...more })
const canvasOf = (...nodes: object[]): string => JSON.stringify({ nodes, edges: [] })
const FILES = {
  'Plan.md': '# Plan',
  'Home.md': '[[Plan]]',
  'Boards/Launch.canvas': canvasOf(
    card('one', { type: 'file', file: 'Plan.md', subpath: '#Goals' }),
    card('two', { type: 'text', text: 'First\nAsk about [[Plan|the plan]] today' }),
  ),
  'Other.canvas': canvasOf(card('three', { type: 'text', text: '[[Home]]' })),
}

let epoch = 0
beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS, vaultEpoch: (epoch += 100) }, true)
})
afterEach(cleanup)

async function show(path: string, files: Record<string, string> = FILES, more: Partial<VaultAdapter> = {}): Promise<void> {
  await store().openVault(Object.assign(createMemoryVault(files), more))
  render(<BacklinksPanel path={path} />)
}
const section = () => screen.findByRole('button', { name: /^In canvases/ }).then((button) => button.closest('section')!)
const linked = () => screen.getByRole('button', { name: /^Linked mentions/ }).querySelector('.tag-count')!.textContent

it('shows the cards that lead here, counts them at the top, and goes to one', async () => {
  await show('Plan.md')
  const part = within(await section())
  expect(part.getByRole('button', { name: /^In canvases/ }).textContent).toContain('2')
  expect(part.getByRole('button', { name: /^Launch/ }).textContent).toBe('Launch2')
  const cards = part.getAllByTitle('Go to this card')
  expect(cards.map((one) => one.textContent)).toEqual(['Shown on a card #Goals', 'Ask about [[Plan|the plan]] today'])
  expect(cards[1]!.querySelector('mark')!.textContent).toBe('[[Plan|the plan]]')
  await vi.waitFor(() => expect(linked()).toBe('3'))

  fireEvent.click(cards[1]!)
  expect(store().activeTab()).toMatchObject({ kind: 'canvas', path: 'Boards/Launch.canvas', subpath: 'two' })
})

it('is not there without a card, and the number is that of the notes again', async () => {
  await show('Plan.md')
  await section()
  await vi.waitFor(() => expect(linked()).toBe('3'))
  act(() => useAppStore.setState({ attachments: [] }))
  expect(screen.queryByRole('button', { name: /^In canvases/ })).toBeNull()
  expect(linked()).toBe('1')
})

it('says so when only canvases link here', async () => {
  await show('Home.md')
  await section()
  expect(await screen.findByText('No note links here, only canvases.')).toBeTruthy()
})

it('says what it could not look through', async () => {
  const vault = createMemoryVault({ ...FILES, 'Big.canvas': ' '.repeat(5 * 1024 * 1024 + 1) })
  const read = async (path: string): Promise<string> => (path === 'Other.canvas' ? Promise.reject(new Error('offline')) : vault.read(path))
  await store().openVault({ ...vault, read })
  render(<BacklinksPanel path="Plan.md" />)
  expect(within(await section()).getByText('1 canvas is too large to look through.')).toBeTruthy()
  expect(screen.getByText('1 canvas could not be read. Check the connection and open this list again.')).toBeTruthy()
})

it('stays closed when it was closed', async () => {
  await show('Plan.md')
  fireEvent.click(within(await section()).getByRole('button', { name: /^In canvases/ }))
  cleanup()
  render(<BacklinksPanel path="Plan.md" />)
  expect(within(await section()).getByRole('button', { name: /^In canvases/ }).getAttribute('aria-expanded')).toBe('false')
})
