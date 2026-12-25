import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { CommandPalette, KeysHeld, fetched } from './lazy'

afterEach(cleanup)

describe('a view that was fetched before it is shown', () => {
  it('is drawn at once, and fetched once', async () => {
    const load = vi.fn(async () => ({ default: ({ name }: { name: string }) => <p>{name}</p> }))
    const View = fetched<{ name: string }>('view', load)
    await View.prefetch()
    await View.prefetch()
    render(<View name="here" />)
    // No waiting: nothing stood in its place.
    expect(screen.getByText('here')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('is tried again when it could not be fetched', async () => {
    let online = false
    const View = fetched<object>('view', async () => {
      if (!online) throw new Error('offline')
      return { default: () => <p>here</p> }
    })
    await View.prefetch()
    online = true
    render(<View />)
    expect(screen.getByRole('status').textContent).toBe('Loading the view…')
    expect(await screen.findByText('here')).toBeTruthy()
  })
})

describe('the palette', () => {
  const store = () => useAppStore.getState()
  beforeEach(async () => {
    await store().openVault(createMemoryVault({ 'Home.md': '# Home' }))
  })
  afterEach(() => act(() => store().setPalette(null)))

  // Runs first of these: afterwards its code is here.
  it('keeps what is typed out of the note while it comes, and gives the focus back in the end', async () => {
    render(
      <>
        <textarea aria-label="Note" />
        <CommandPalette />
      </>,
    )
    const note = screen.getByLabelText('Note')
    note.focus()
    act(() => store().setPalette('commands'))
    expect(document.activeElement).not.toBe(note)
    fireEvent.change(document.activeElement!, { target: { value: 'spl' } })
    const input = await screen.findByRole<HTMLInputElement>('combobox')
    expect(document.activeElement).toBe(input)
    // And what was typed stands in the field, with the caret behind it.
    await waitFor(() => expect(input.value).toBe('spl'))
    expect(input.selectionStart).toBe(3)
    expect(screen.getAllByRole('option')[0]!.textContent).toMatch(/spl/i)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(store().palette).toBeNull()
    expect(document.activeElement).toBe(note)
  })

  it('gives what was typed to no other field when the part never comes', async () => {
    const View = fetched<object>('view', () => new Promise(() => undefined), <KeysHeld />)
    const { rerender } = render(<View />)
    fireEvent.change(document.activeElement!, { target: { value: 'lost' } })
    rerender(<textarea aria-label="Note" />)
    const note = screen.getByLabelText<HTMLTextAreaElement>('Note')
    note.focus()
    await act(async () => undefined)
    expect(note.value).toBe('')
  })

  it('is given nothing when it was put away with Escape', async () => {
    const onEscape = vi.fn()
    const View = fetched<object>('view', () => new Promise(() => undefined), <KeysHeld onEscape={onEscape} />)
    const { rerender } = render(<View />)
    fireEvent.change(document.activeElement!, { target: { value: 'lost' } })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalled()
    rerender(<input aria-label="Name" />)
    const field = screen.getByLabelText<HTMLInputElement>('Name')
    field.focus()
    await act(async () => undefined)
    expect(field.value).toBe('')
  })

  it('is there at once the next time', () => {
    render(<CommandPalette />)
    act(() => store().setPalette('quickswitch'))
    expect(document.activeElement).toBe(screen.getByRole('combobox'))
  })
})
