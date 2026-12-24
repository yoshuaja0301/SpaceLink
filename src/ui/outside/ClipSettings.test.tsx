import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { loadVaultList } from '../../core/vaultLists'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../../state/store'
import { ClipSettings } from './ClipSettings'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
  await act(() => store().openVault(createMemoryVault({ 'Clips/Old/A.md': 'a', 'Shut/B.md': 'b' })))
  Object.assign(store().adapter!, { accessOf: (path: string) => (path.startsWith('Shut') ? 'read' : 'write') })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('gives a bookmark that names this server, and a click on it only says what to do', () => {
  render(<ClipSettings />)
  const link = screen.getByRole('link', { name: 'Save to SpaceLink' })
  expect(decodeURIComponent(link.getAttribute('href')!)).toContain(`${location.origin}/`)
  expect(fireEvent.click(link)).toBe(false)
  expect(store().toasts.map((toast) => toast.message)).toEqual(['Drag this to your bookmarks bar.'])
})

it('gives one for the desktop app in there', () => {
  vi.stubGlobal('isTauri', true)
  render(<ClipSettings />)
  expect(decodeURIComponent(screen.getByRole('link').getAttribute('href')!)).toContain('spacelink://clip?')
})

it('remembers the folder for saved pages, of those something can be made in', () => {
  render(<ClipSettings />)
  const field = screen.getByLabelText('Folder for saved pages') as HTMLSelectElement
  expect([...field.options].map((one) => one.text)).toEqual(['Same as new notes', 'Vault root', 'Clips', 'Clips/Old'])
  fireEvent.change(field, { target: { value: 'Clips' } })
  expect(field.value).toBe('Clips')
  expect(loadVaultList('clips', store().listsOf)).toEqual(['Clips'])
  fireEvent.change(field, { target: { value: '\0' } })
  expect(loadVaultList('clips', store().listsOf)).toEqual([])
})
