/**
 * A base or a canvas as text: what is typed reaches the file, and there is
 * nothing to type in for as long as it could be lost.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { documentAt, documentChanged } from '../state/documents'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { TextFileView } from './TextFileView'

const PRISTINE = useAppStore.getState()
const TEXT = 'views:\n  - type: table\n'
let vault: VaultAdapter

async function open(options: { writable?: boolean } = {}): Promise<void> {
  vault = createMemoryVault({ 'Home.md': '# Home', 'Lists/Books.base': TEXT }, options)
  await useAppStore.getState().openVault(vault)
  useAppStore.getState().openFile('Lists/Books.base')
}
const paneId = (): string => useAppStore.getState().activePaneId
const box = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text of Books' })

beforeEach(() => useAppStore.setState(PRISTINE, true))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TextFileView', () => {
  it('saves what is typed, also when it is left at once', async () => {
    await open()
    const { unmount } = render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    await waitFor(() => expect(box().value).toBe(TEXT))

    fireEvent.change(box(), { target: { value: `${TEXT}    name: Read\n` } })
    expect(documentAt('Lists/Books.base')?.dirty).toBe(true)
    unmount()
    await waitFor(async () => expect(await vault.read('Lists/Books.base')).toBe(`${TEXT}    name: Read\n`))
  })

  it('has nothing to type in before the text is there', async () => {
    await open()
    let give = (_text: string): void => {}
    const read = vi.spyOn(vault, 'read').mockImplementation(() => new Promise<string>((resolve) => (give = resolve)))
    render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    expect(screen.getByRole('status').textContent).toContain('Loading')
    expect(screen.queryByRole('textbox')).toBeNull()
    await waitFor(() => expect(read).toHaveBeenCalled())
    await act(async () => give(TEXT))
    await waitFor(() => expect(box().value).toBe(TEXT))
  })

  it('shows the text of a read-only vault, and says that it cannot be changed', async () => {
    await open({ writable: false })
    render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    await waitFor(() => expect(box().value).toBe(TEXT))
    expect(box().readOnly).toBe(true)
    expect(screen.getByText('This vault is read-only.')).toBeTruthy()
  })

  it('leaves the caret at its words when the file is changed elsewhere', async () => {
    await open()
    render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    await waitFor(() => expect(box().value).toBe(TEXT))
    box().focus()
    const at = TEXT.indexOf('table')
    box().setSelectionRange(at, at + 5)

    await vault.write('Lists/Books.base', `# Read\n${TEXT}    name: All\n`)
    await act(() => documentChanged({ type: 'upsert', path: 'Lists/Books.base' }))
    expect(box().value).toBe(`# Read\n${TEXT}    name: All\n`)
    expect(box().value.slice(box().selectionStart, box().selectionEnd)).toBe('table')
  })

  it('says that a file is gone', async () => {
    await open()
    render(<TextFileView path="Lists/Gone.base" paneId={paneId()} />)
    expect(await screen.findByText('“Gone” is not in this vault any more')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('says why a file did not open, and tries again when asked', async () => {
    await open()
    const read = vi.spyOn(vault, 'read').mockRejectedValue(new Error('The disk is asleep'))
    render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    expect((await screen.findByRole('alert')).textContent).toContain('The disk is asleep')

    read.mockRestore()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(box().value).toBe(TEXT))
  })

  it('names the line that cannot be read, and leads to the text', async () => {
    await open()
    const problem = { line: 3, message: 'A colon is missing' }
    render(<TextFileView path="Lists/Books.base" paneId={paneId()} problem={problem} />)
    expect(screen.getByText('“Books” could not be read')).toBeTruthy()
    expect(screen.getByText('Line 3: A colon is missing')).toBeTruthy()
    expect(screen.getByText('Nothing in the file has been changed.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Edit as text' }))
    expect(useAppStore.getState().activeTab()?.mode).toBe('edit')
  })

  it('leads back to the view, if there is one', async () => {
    await open()
    useAppStore.getState().setViewMode('edit')
    const { rerender } = render(<TextFileView path="Lists/Books.base" paneId={paneId()} />)
    expect(screen.queryByRole('button', { name: 'Show the base' })).toBeNull()
    rerender(<TextFileView path="Lists/Books.base" paneId={paneId()} hasView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show the base' }))
    expect(useAppStore.getState().activeTab()?.mode).toBe('preview')
  })
})
