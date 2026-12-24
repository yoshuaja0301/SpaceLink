import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { JSX } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ContextMenu } from './ContextMenu'
import { useContextMenu } from './useContextMenu'

function Harness(): JSX.Element {
  const { menu, open, close } = useContextMenu()
  return (
    <div>
      <button type="button" onContextMenu={(event) => open(event, [{ id: 'one', label: 'One' }])}>
        opener
      </button>
      <ul data-testid="list" />
      <input aria-label="elsewhere" />
      <ContextMenu menu={menu} onClose={close} />
    </div>
  )
}

function openMenu(): HTMLElement {
  render(<Harness />)
  const opener = screen.getByRole('button', { name: 'opener' })
  opener.focus()
  fireEvent.contextMenu(opener, { clientX: 5, clientY: 5 })
  expect(document.activeElement).toBe(screen.getByRole('menu'))
  return opener
}

afterEach(cleanup)

it('says why a row is greyed out', () => {
  const items = [{ id: 'rename', label: 'Rename', disabled: true, title: 'You can read this note but not change it.' }]
  render(<ContextMenu menu={{ x: 5, y: 5, items }} onClose={() => {}} />)
  expect(screen.getByRole('menuitem', { name: 'Rename' }).title).toBe('You can read this note but not change it.')
})

describe('a context menu that closes by itself', () => {
  it.each([
    ['a scroll', () => fireEvent.scroll(screen.getByTestId('list'))],
    ['a change of the window', () => fireEvent(window, new Event('resize'))],
    ['a switch to another window', () => fireEvent(window, new Event('blur'))],
    ['Tab', () => fireEvent.keyDown(document, { key: 'Tab' })],
  ])('gives the keyboard back to where it was, after %s', (_why, leave) => {
    const opener = openMenu()
    const focus = vi.spyOn(opener, 'focus')
    leave()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(opener)
    // Bringing it into view would undo the very scroll that closed the menu.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('leaves the keyboard where the reader has put it meanwhile', () => {
    openMenu()
    const elsewhere = screen.getByLabelText('elsewhere')
    elsewhere.focus()
    fireEvent.scroll(screen.getByTestId('list'))
    expect(document.activeElement).toBe(elsewhere)
  })

  it('stays while it is scrolled itself, and brings the row of the keys into view', () => {
    openMenu()
    const menu = screen.getByRole('menu')
    // A menu longer than a phone is high has a scroll of its own.
    fireEvent.scroll(menu)
    expect(screen.getByRole('menu')).toBe(menu)
    const seen = vi.fn()
    for (const row of screen.getAllByRole('menuitem')) row.scrollIntoView = () => seen(row.textContent)
    fireEvent.keyDown(document, { key: 'End' })
    expect(seen).toHaveBeenCalledWith(screen.getAllByRole('menuitem').at(-1)!.textContent)
  })
})
