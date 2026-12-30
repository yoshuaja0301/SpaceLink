import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode, act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useAppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'
import { DialogHost } from './DialogHost'

const PRISTINE = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState({ ...PRISTINE, dialog: null }, true)
})
afterEach(cleanup)

function Palette(): React.JSX.Element | null {
  return useAppStore((state) => state.palette !== null) ? <CommandPalette /> : null
}

describe('DialogHost', () => {
  it('renders nothing until something asks a question', () => {
    const { container } = render(<DialogHost />)
    expect(container.firstChild).toBeNull()
  })

  it('resolves askText with the typed answer', async () => {
    render(<DialogHost />)
    let answer: string | null | undefined
    await act(async () => {
      void useAppStore.getState().askText('Rename note', 'Old name', { inputLabel: 'New name' }).then((value) => { answer = value })
    })

    const field = screen.getByLabelText('New name') as HTMLInputElement
    expect(field.value).toBe('Old name')

    await act(async () => {
      fireEvent.change(field, { target: { value: 'New name' } })
      fireEvent.submit(field.closest('form')!)
    })

    expect(answer).toBe('New name')
    expect(useAppStore.getState().dialog).toBeNull()
  })

  it('resolves askText with null when cancelled', async () => {
    render(<DialogHost />)
    let answer: string | null | undefined = 'untouched'
    await act(async () => {
      void useAppStore.getState().askText('Rename note', 'Old', { inputLabel: 'New name' }).then((value) => { answer = value })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(answer).toBeNull()
  })

  it('will not submit an empty name', async () => {
    render(<DialogHost />)
    await act(async () => {
      void useAppStore.getState().askText('Rename note', 'Old', { inputLabel: 'New name' })
    })
    const field = screen.getByLabelText('New name')
    await act(async () => {
      fireEvent.change(field, { target: { value: '   ' } })
    })
    expect((screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true)
    expect(useAppStore.getState().dialog).not.toBeNull()
  })

  it('stays open and says why, until what was typed can be taken', async () => {
    render(<DialogHost />)
    let answer: string | null | undefined
    await act(async () => {
      void useAppStore.getState().askText('In which folder?', 'Answers', { whyNot: (typed) => (typed === '..' ? 'There can be no folder with this name.' : null) }).then((value) => { answer = value })
    })
    const field = screen.getByLabelText('Name')
    const type = (value: string) => act(async () => void fireEvent.change(field, { target: { value } }))
    const send = () => act(async () => void fireEvent.submit(field.closest('form')!))
    await type(' .. ')
    await send()
    expect(answer).toBeUndefined()
    expect(screen.getByRole('alert').textContent).toBe('There can be no folder with this name.')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await type('Asked')
    expect(screen.queryByRole('alert')).toBeNull()
    await send()
    expect(answer).toBe('Asked')
  })

  it('resolves askConfirm true only when confirmed', async () => {
    render(<DialogHost />)
    let yes: boolean | undefined
    await act(async () => {
      void useAppStore.getState().askConfirm('Delete "A"?', { message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true })
        .then((value) => { yes = value })
    })
    expect(screen.getByText('This cannot be undone.')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    })
    expect(yes).toBe(true)

    let no: boolean | undefined
    await act(async () => {
      void useAppStore.getState().askConfirm('Delete "B"?').then((value) => { no = value })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(no).toBe(false)
  })

  it('gives the focus back to where it was before the question', async () => {
    render(
      <>
        <button type="button">Before</button>
        <DialogHost />
      </>,
    )
    const { askConfirm, askText, resolveDialog } = useAppStore.getState()
    for (const ask of [() => askConfirm('Delete?', {}), () => askText('Rename note', 'Old name')]) {
      screen.getByRole('button', { name: 'Before' }).focus()
      await act(async () => void ask())
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
      await act(async () => resolveDialog(null))
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Before' }))
    }
  })

  it('has the caret in the field of a question, and no yes under a key that is still down', async () => {
    render(<DialogHost />, { wrapper: StrictMode })
    const { askConfirm, askText } = useAppStore.getState()
    await act(async () => void askText('Rename file', 'Old name', { inputLabel: 'New name' }))
    expect(document.activeElement).toBe(screen.getByLabelText('New name'))
    await act(async () => void askConfirm('Delete "B"?'))
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
  })

  it('has the caret in the field when the palette asked for it, with the name to type over', async () => {
    render(
      <>
        <textarea aria-label="Note" />
        <Palette />
        <DialogHost />
      </>,
    )
    const note = screen.getByLabelText('Note')
    note.focus()
    const { askText, resolveDialog, setPalette } = useAppStore.getState()
    await act(async () => setPalette('commands'))
    expect(document.activeElement).toBe(screen.getByRole('combobox'))
    // As the palette runs a command: it closes, and the question comes with that.
    await act(async () => {
      setPalette(null)
      void askText('Rename note', 'Old name', { inputLabel: 'New name' })
    })
    const field = screen.getByLabelText<HTMLInputElement>('New name')
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Old name'.length])
    await act(async () => resolveDialog(null))
    expect(document.activeElement).toBe(note)
  })

  it('leaves what is typed alone when the field gets the focus again', async () => {
    render(<DialogHost />)
    const { askText, resolveDialog } = useAppStore.getState()
    await act(async () => void askText('Rename note', 'Old name', { inputLabel: 'New name' }))
    const field = screen.getByLabelText<HTMLInputElement>('New name')
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Old name'.length])
    fireEvent.change(field, { target: { value: 'Alpha' } })
    field.setSelectionRange(5, 5)
    // As when one goes to another program and comes back.
    field.blur()
    field.focus()
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 5])
    // The next question has its text to type over again.
    await act(async () => resolveDialog(null))
    await act(async () => void askText('Rename note', 'Alpha', { inputLabel: 'New name' }))
    const next = screen.getByLabelText<HTMLInputElement>('New name')
    expect([next.selectionStart, next.selectionEnd]).toEqual([0, 'Alpha'.length])
  })

  it('keeps Tab in the dialog where the browser has no name for Shift+Tab', async () => {
    render(<DialogHost />)
    await act(async () => void useAppStore.getState().askText('Rename note', 'Old name'))
    const close = screen.getByRole('button', { name: 'Close' })
    close.focus()
    // What WebKit on Linux sends.
    fireEvent.keyDown(close, { key: 'Unidentified', code: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename' }))
  })

  it('settles a pending question when a second one opens', async () => {
    render(<DialogHost />)
    let first: string | null | undefined = 'untouched'
    await act(async () => {
      void useAppStore.getState().askText('First', 'a').then((value) => { first = value })
    })
    await act(async () => {
      void useAppStore.getState().askText('Second', 'b')
    })
    expect(first).toBeNull()
    expect(useAppStore.getState().dialog?.title).toBe('Second')
  })
})
