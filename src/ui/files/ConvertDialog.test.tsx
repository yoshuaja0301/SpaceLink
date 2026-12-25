import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import ConvertDialog from './ConvertDialog'
import { putConversionAway } from './convertNotes'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const FILES = {
  'A.md': '^^one^^ and #two words#\n\n`^^code^^`\n',
  'In/B.md': '::two::\n',
  'In/C.md': 'plain\n',
  'Shut/D.md': '^^three^^\n',
}

async function show(folder = '', more: Partial<VaultAdapter> = {}) {
  const vault = Object.assign(createMemoryVault(FILES), more)
  await act(() => store().openVault(vault))
  const onClose = vi.fn()
  const { unmount } = render(<ConvertDialog detail={{ folder }} onClose={onClose} />)
  await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull())
  return { vault, unmount }
}
const tick = (name: string | RegExp): HTMLInputElement => screen.getByRole('checkbox', { name })
const convertButton = (): HTMLButtonElement => screen.getByRole('button', { name: /^Convert/ })

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  putConversionAway()
})
afterEach(cleanup)

it('shows what it found with nothing ticked, and changes nothing by itself', async () => {
  const { vault } = await show()
  expect(tick(/Marked text/).checked).toBe(false)
  expect(tick(/Tags of several words/).checked).toBe(false)
  expect(screen.queryByRole('checkbox', { name: /To-dos/ })).toBeNull()
  expect(convertButton().disabled).toBe(true)
  expect(await vault.read('A.md')).toBe(FILES['A.md'])
})

it('converts what is ticked, as one undo', async () => {
  const { vault } = await show()
  fireEvent.click(tick(/Marked text/))
  // Its notes are shown, each with its own tick and what will change.
  expect(tick('A').checked).toBe(true)
  expect(screen.getByText('==one==')).toBeTruthy()
  fireEvent.click(tick('D'))
  expect(tick(/Marked text/).indeterminate).toBe(true)
  expect(convertButton().textContent).toBe('Convert 2 notes')
  await act(async () => fireEvent.click(convertButton()))
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('2 notes were converted.'))
  expect(await vault.read('A.md')).toBe('==one== and #two words#\n\n`^^code^^`\n')
  expect(await vault.read('In/B.md')).toBe('==two==\n')
  expect(await vault.read('Shut/D.md')).toBe(FILES['Shut/D.md'])
  // What is left is offered still.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Show 1 note: Marked text' })).toBeTruthy())

  // Written in since: that is not taken away.
  await act(async () => {
    store().editNotes(new Map([['In/B.md', '==two== more\n']]))
    await store().saveNote('In/B.md')
  })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('1 note is as it was. 1 was changed since and stays as it is.'))
  expect(await vault.read('A.md')).toBe(FILES['A.md'])
  expect(await vault.read('In/B.md')).toBe('==two== more\n')
})

it('leaves a note alone that says something else than what was looked at', async () => {
  const { vault } = await show('In')
  fireEvent.click(tick(/Marked text/))
  await vault.write('In/B.md', '::two:: and ::three::\n')
  await act(async () => fireEvent.click(convertButton()))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('No note was converted. 1 was changed meanwhile and stays as it is.'))
  expect(await vault.read('In/B.md')).toBe('::two:: and ::three::\n')
})

it('looks only in the folder it is asked for, and can be undone after it was closed', async () => {
  const { vault, unmount } = await show('In')
  fireEvent.click(tick(/Marked text/))
  expect(screen.queryByRole('checkbox', { name: 'A' })).toBeNull()
  await act(async () => fireEvent.click(convertButton()))
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('1 note was converted.'))
  unmount()
  render(<ConvertDialog detail={{ folder: '' }} onClose={vi.fn()} />)
  await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Undo' })))
  await waitFor(async () => expect(await vault.read('In/B.md')).toBe(FILES['In/B.md']))
})

it('bars a note one may only read, and says why', async () => {
  await show('', { accessOf: (path) => (path.startsWith('Shut/') ? 'read' : 'write') })
  fireEvent.click(tick(/Marked text/))
  const shut = tick(/^D/)
  expect(shut.disabled).toBe(true)
  expect(shut.checked).toBe(false)
  expect(screen.getByText('You can read this note but not change it.')).toBeTruthy()
  expect(convertButton().textContent).toBe('Convert 2 notes')
})

it('says so when there is nothing', async () => {
  await act(() => store().openVault(createMemoryVault({ 'A.md': 'x' })))
  render(<ConvertDialog detail={{ folder: '' }} onClose={vi.fn()} />)
  expect(await screen.findByText('Nothing to convert.')).toBeTruthy()
})
