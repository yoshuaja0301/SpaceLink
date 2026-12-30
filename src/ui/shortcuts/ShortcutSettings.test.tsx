import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { saveShortcut } from '../../core/shortcuts'
import { useAppStore } from '../../state/store'
import { buildCommands, commandSpecs } from '../commands'
import { ShortcutSettings } from './ShortcutSettings'

const PRISTINE = useAppStore.getState()
const NEW_NOTE = 'New note'

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const own = (): unknown => JSON.parse(localStorage.getItem('spacelink.shortcuts') ?? '{}')
const row = (title: string): HTMLElement => screen.getByRole('rowheader', { name: title }).closest('tr')!
const change = (title: string): HTMLElement => screen.getByRole('button', { name: `Change the keys of "${title}"` })
const field = (): HTMLElement => screen.getByPlaceholderText('Waiting for keys…')
const press = (key: string, code: string, init: KeyboardEventInit = {}): boolean => fireEvent.keyDown(field(), { key, code, ...init })
const said = (): string => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).join(' ')

it('has a row for every command, with the keys as this platform writes them', () => {
  render(<ShortcutSettings />)
  const table = screen.getByRole('table')
  const commands = buildCommands({ activePath: null, isStarred: false })
  // All at once: to look for each by its role takes seconds with this many.
  const heads = screen.getAllByRole('rowheader')
  for (const { title, shortcut } of commands) {
    const own = heads.filter((head) => document.getElementById(head.getAttribute('aria-labelledby')!)?.textContent === title)
    expect(own, title).toHaveLength(1)
    const cell = within(own[0]!.closest('tr')!)
    if (shortcut) expect(cell.getByText(shortcut).tagName).toBe('KBD')
    else expect(cell.getByText('No keys')).toBeTruthy()
  }
  expect(table.querySelectorAll('.keys-row')).toHaveLength(commands.length)
  expect(table.textContent).not.toContain('Mod+')
})

it('finds a command by its name or its keys', () => {
  render(<ShortcutSettings />)
  const find = screen.getByLabelText('Find a command')
  fireEvent.change(find, { target: { value: 'ctrl+shift+d' } })
  expect(screen.getAllByRole('rowheader').filter((one) => one.getAttribute('scope') === 'row')).toHaveLength(1)
  fireEvent.change(find, { target: { value: 'zzz' } })
  expect(screen.getByText('No command has this name or these keys.')).toBeTruthy()
})

it('takes new keys, says so, and gives the focus back', () => {
  render(<ShortcutSettings />)
  fireEvent.click(change("Open today's daily note"))
  expect(document.activeElement).toBe(field())
  expect(said()).toContain('Waiting for keys.')
  // Only half of it.
  expect(press('Control', 'ControlLeft', { ctrlKey: true })).toBe(false)
  expect(own()).toEqual({})
  press('J', 'KeyJ', { ctrlKey: true, shiftKey: true })
  expect(own()).toEqual({ 'file:daily-note': 'Mod+Shift+J' })
  expect(within(row("Open today's daily note")).getByText('Ctrl+Shift+J')).toBeTruthy()
  expect(said()).toContain(`"Open today's daily note" has Ctrl+Shift+J now.`)
  expect(document.activeElement).toBe(change("Open today's daily note"))
  fireEvent.click(screen.getByRole('button', { name: `Reset the keys of "Open today's daily note"` }))
  expect(own()).toEqual({})
  expect(within(row("Open today's daily note")).getByText('Ctrl+Shift+D')).toBeTruthy()
})

it('ends with Escape, and takes the keys away with Backspace', () => {
  render(<ShortcutSettings />)
  fireEvent.click(change("Open today's daily note"))
  press('Escape', 'Escape')
  expect(own()).toEqual({})
  expect(screen.queryByPlaceholderText('Waiting for keys…')).toBeNull()
  fireEvent.click(change("Open today's daily note"))
  press('Backspace', 'Backspace')
  expect(own()).toEqual({ 'file:daily-note': '' })
  expect(within(row("Open today's daily note")).getByText('No keys')).toBeTruthy()
})

it('asks before it takes keys from another command', () => {
  const edit = commandSpecs({ activePath: null, isStarred: false }).find((spec) => spec.shortcut === 'Mod+E')!
  render(<ShortcutSettings />)
  fireEvent.click(change("Open today's daily note"))
  press('e', 'KeyE', { ctrlKey: true })
  expect(screen.getAllByText(`"Ctrl+E" is used by "${edit.title}".`).length).toBeGreaterThan(0)
  expect(own()).toEqual({})
  fireEvent.click(screen.getByRole('button', { name: 'Use it here instead' }))
  expect(own()).toEqual({ [edit.id]: '', 'file:daily-note': 'Mod+E' })
  expect(within(row(edit.title)).getByText('No keys')).toBeTruthy()

  // What it came with is taken now, so that is asked about as well.
  fireEvent.click(screen.getByRole('button', { name: `Reset the keys of "${edit.title}"` }))
  expect(own()).toEqual({ [edit.id]: '', 'file:daily-note': 'Mod+E' })
  fireEvent.click(screen.getByRole('button', { name: 'Use it here instead' }))
  expect(own()).toEqual({ 'file:daily-note': '' })
})

it('refuses what the app and the browser keep, and stays open', () => {
  render(<ShortcutSettings />)
  fireEvent.click(change("Open today's daily note"))
  press('p', 'KeyP', { ctrlKey: true })
  expect(said()).toContain('SpaceLink always uses "Ctrl+P" itself.')
  press('t', 'KeyT', { ctrlKey: true })
  expect(said()).toContain('Your browser keeps "Ctrl+T" for itself.')
  press('j', 'KeyJ')
  expect(said()).toContain('Use Ctrl, Alt or a function key with it.')
  expect(screen.queryByRole('button', { name: 'Use it here instead' })).toBeNull()
  expect(own()).toEqual({})
  // Not the press that opened it, which is still down.
  fireEvent.keyDown(screen.getByLabelText(`New keys for "Open today's daily note"`), { key: 'j', code: 'KeyJ', ctrlKey: true, repeat: true })
  expect(own()).toEqual({})
})

it('gives a command back what it came with, also where browsers keep it', () => {
  render(<ShortcutSettings />)
  expect(row(NEW_NOTE).textContent).toContain('Most browsers keep this one for themselves.')
  fireEvent.click(change(NEW_NOTE))
  press('Backspace', 'Backspace')
  fireEvent.click(change(NEW_NOTE))
  press('n', 'KeyN', { ctrlKey: true })
  expect(own()).toEqual({})
})

it('has no way to change the way to every command', () => {
  render(<ShortcutSettings />)
  expect(screen.queryByRole('button', { name: 'Change the keys of "Go to file"' })).toBeNull()
  expect(row('Go to file').textContent).toContain('SpaceLink always uses this one itself.')
})

it('says so when the browser keeps nothing, and leaves everything as it was', () => {
  act(() => void saveShortcut('nav:graph', 'Mod+Shift+G'))
  render(<ShortcutSettings />)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  fireEvent.click(change("Open today's daily note"))
  press('j', 'KeyJ', { ctrlKey: true, altKey: true })
  expect(said()).toContain('This browser could not keep that. Nothing was changed.')
  vi.restoreAllMocks()
  expect(own()).toEqual({ 'nav:graph': 'Mod+Shift+G' })
})
