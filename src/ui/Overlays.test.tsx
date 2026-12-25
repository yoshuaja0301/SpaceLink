import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lazy, useEffect, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../state/store'
import * as ask from './ask'
import { CommandPalette } from './CommandPalette'
import { mayTakeFocusOnMount } from './focus'
import { dialogComes, fetched } from './lazy'
import { Modal } from './Modal'
import type { Overlay, OverlayProps } from './Overlays'
import { Overlays } from './Overlays'

afterEach(cleanup)

function Dialog({ detail, onClose }: OverlayProps): React.JSX.Element {
  return (
    <div role="dialog">
      <span>{(detail as { path: string }).path}</span>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  )
}

function Palette(): React.JSX.Element | null {
  return useAppStore((state) => state.palette !== null) ? <CommandPalette /> : null
}

function LateField(): React.JSX.Element {
  const field = useRef<HTMLInputElement | null>(null)
  useEffect(() => void setTimeout(() => field.current?.focus()), [])
  return <input aria-label="Words" ref={field} />
}

const say = (path: string): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new CustomEvent('spacelink:test-dialog', { detail: { path } }))
  })

describe('Overlays', () => {
  it('loads a dialog when it is asked for, with what it was asked', async () => {
    const load = vi.fn(async () => ({ default: Dialog }))
    const overlays: Overlay[] = [{ event: 'spacelink:test-dialog', view: lazy(load) }]
    render(<Overlays overlays={overlays} />)
    expect(load).not.toHaveBeenCalled()

    // The first event is the one that loads it, and must not be lost to it.
    await say('A.md')
    expect((await screen.findByRole('dialog')).textContent).toContain('A.md')
    await say('B.md')
    expect(screen.getByRole('dialog').textContent).toContain('B.md')
    expect(load).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('fetches a dialog again when it could not be loaded the first time', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn(async () => ({ default: Dialog }))
    load.mockRejectedValueOnce(new Error('Offline.'))
    render(<Overlays overlays={[{ event: 'spacelink:test-dialog', view: fetched(null, load) }]} />)
    await say('A.md')
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await say('A.md')
    expect((await screen.findByRole('dialog')).textContent).toContain('A.md')
    error.mockRestore()
  })

  it.each([
    ['a field', () => <input aria-label="Words" autoFocus />],
    ['a bigger field', () => <textarea aria-label="Words" autoFocus />],
    ['a field that gets the focus after the dialog', LateField],
  ])('keeps what is typed for a dialog that is not there yet out of the note, and gives it to it: %s', async (_name, Field) => {
    let arrive = (): void => {}
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    const load = async () => {
      await arrived
      const Ask = ({ onClose }: OverlayProps): React.JSX.Element => (
        <Modal open title="Ask" onClose={onClose}>
          <Field />
        </Modal>
      )
      return { default: Ask }
    }
    render(
      <>
        <textarea aria-label="Note" />
        <Overlays overlays={[{ event: 'spacelink:test-dialog', view: fetched(null, load, dialogComes) }]} />
      </>,
    )
    const note = screen.getByLabelText('Note')
    note.focus()
    await say('A.md')
    const held = document.activeElement as HTMLInputElement
    expect(held).not.toBe(note)
    // An editor that is there before the dialog is asks this first.
    expect(mayTakeFocusOnMount()).toBe(false)
    fireEvent.change(held, { target: { value: 'typed ahead' } })
    await act(async () => arrive())
    const field = await screen.findByLabelText<HTMLInputElement>('Words')
    await waitFor(() => expect(field.value).toBe('typed ahead'))
    expect(document.activeElement).toBe(field)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(document.activeElement).toBe(note)
  })

  it('keeps the keys from the note also when the palette asked for the dialog', async () => {
    const overlays: Overlay[] = [{ event: 'spacelink:test-dialog', view: fetched(null, () => new Promise(() => undefined), dialogComes) }]
    render(
      <>
        <textarea aria-label="Note" />
        <Palette />
        <Overlays overlays={overlays} />
      </>,
    )
    const note = screen.getByLabelText('Note')
    note.focus()
    const { setPalette } = useAppStore.getState()
    act(() => setPalette('commands'))
    expect(document.activeElement).toBe(screen.getByRole('combobox'))
    // As the palette runs a command: it closes, and the dialog is asked for with that.
    act(() => {
      setPalette(null)
      window.dispatchEvent(new CustomEvent('spacelink:test-dialog'))
    })
    expect(document.activeElement).toBe(screen.getByLabelText('Loading', { selector: 'input' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.activeElement).toBe(note)
  })

  it('puts a dialog away with Escape before it is there', async () => {
    render(
      <>
        <textarea aria-label="Note" />
        <Overlays overlays={[{ event: 'spacelink:test-dialog', view: fetched(null, () => new Promise(() => undefined), dialogComes) }]} />
      </>,
    )
    const note = screen.getByLabelText('Note')
    note.focus()
    await say('A.md')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(note)
  })

  it('has something to hold the keys for every dialog of the app', async () => {
    render(<Overlays />)
    const { TEMPLATE_EVENT, COMPOSE_EVENT, SLIDES_EVENT, WORKSPACES_EVENT, SAVE_EVENT, WEBSITE_EVENT, LOOK_EVENT, COMMENT_EVENT, MOVE_EVENT, CONVERT_EVENT } = ask
    for (const event of [TEMPLATE_EVENT, COMPOSE_EVENT, SLIDES_EVENT, WORKSPACES_EVENT, SAVE_EVENT, WEBSITE_EVENT, LOOK_EVENT, COMMENT_EVENT, MOVE_EVENT, CONVERT_EVENT]) {
      ;(document.activeElement as HTMLElement).blur()
      act(() => void window.dispatchEvent(new CustomEvent(event)))
      expect(mayTakeFocusOnMount(), event).toBe(false)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('dialog'), event).toBeNull()
    }
  })

  it('hears nothing any more once it is gone', async () => {
    const load = vi.fn(async () => ({ default: Dialog }))
    const { unmount } = render(<Overlays overlays={[{ event: 'spacelink:test-dialog', view: lazy(load) }]} />)
    unmount()
    await say('A.md')
    expect(load).not.toHaveBeenCalled()
  })
})
