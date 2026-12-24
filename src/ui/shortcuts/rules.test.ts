import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Command } from '../../types'
import { formatShortcut, matchesShortcut, parseShortcut, resetPlatformCache } from '../useHotkeys'
import type { Where } from './rules'
import { pressed, problemWith, remarkOn } from './rules'

/** The module asks the browser once which platform it is on. */
function on(platform: 'Win32' | 'MacIntel'): void {
  vi.stubGlobal('navigator', { platform, userAgent: '' })
  resetPlatformCache()
}
beforeEach(() => on('Win32'))
afterEach(() => {
  vi.unstubAllGlobals()
  resetPlatformCache()
})

const command = (id: string, title: string, shortcut?: string): Command => ({
  id,
  title,
  section: 'File',
  shortcut: shortcut && formatShortcut(shortcut),
  run: () => undefined,
})
const why = (keys: string, where: Where = 'browser', mac = false): string | undefined =>
  problemWith(
    keys,
    'mine',
    [command('mine', 'Mine', 'Mod+J'), command('view:edit', 'Toggle edit / preview', 'Mod+E'), command('none', 'None')],
    where,
    mac,
  )?.why

const press = (key: string, code: string, down: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta' | 'altGraph', boolean>> = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', {
    key,
    code,
    ctrlKey: down.ctrl ?? false,
    altKey: down.alt ?? false,
    shiftKey: down.shift ?? false,
    metaKey: down.meta ?? false,
    modifierAltGraph: down.altGraph ?? false,
  })
  return event
}

describe('which keys a command may have', () => {
  it('takes keys that are free, and its own', () => {
    for (const keys of ['Mod+Shift+J', 'Alt+J', 'F6', 'Shift+F6', 'Mod+J', 'Mod+Alt+Left', 'Mod+Alt+Enter']) expect(why(keys)).toBeUndefined()
  })

  it('keeps the way to every command', () => {
    for (const keys of ['Mod+P', 'Mod+O', 'Mod+Shift+P']) {
      expect(why(keys)).toBe(`SpaceLink always uses "${formatShortcut(keys)}" itself.`)
      expect(why(keys, 'desktop')).toBe(`SpaceLink always uses "${formatShortcut(keys)}" itself.`)
    }
  })

  it('wants Ctrl, Alt or a function key', () => {
    for (const keys of ['J', 'Shift+J', 'Tab', 'Enter', 'Space', 'Left', 'Up', 'Shift+Enter', '7']) {
      expect(why(keys)).toBe('Use Ctrl, Alt or a function key with it.')
    }
    expect(why('J', 'browser', true)).toBe('Use Command, Option or a function key with it.')
  })

  it('leaves to a field for text what it does itself', () => {
    for (const key of ['C', 'X', 'V', 'Z', 'A']) expect(why(`Mod+${key}`, 'desktop')).toBe(`Every field for text uses "Ctrl+${key}" itself.`)
  })

  it('knows what a browser keeps, and that the desktop app has it', () => {
    const kept = ['N', 'T', 'W', 'Shift+N', 'Shift+T', 'Shift+W', 'L', 'R', ...'123456789'].map((key) => `Mod+${key}`)
    for (const keys of kept) {
      expect(why(keys)).toBe(`Your browser keeps "${formatShortcut(keys)}" for itself.`)
      expect(why(keys, 'desktop')).toBeUndefined()
    }
  })

  it('knows what the computer keeps', () => {
    expect(why('Alt+F4')).toBe('Your computer keeps "Alt+F4" for itself.')
    expect(why('Mod+Q')).toBeUndefined()
    on('MacIntel')
    expect(why('Mod+Q', 'desktop', true)).toBe('Your computer keeps "⌘Q" for itself.')
    expect(why('Alt+F4', 'desktop', true)).toBeUndefined()
  })

  it('says whose keys they are, on a Mac too', () => {
    expect(why('Mod+E')).toBe('"Ctrl+E" is used by "Toggle edit / preview".')
    on('MacIntel')
    const problem = problemWith('Mod+E', 'mine', [command('view:edit', 'Toggle edit / preview', 'Mod+E')], 'browser', true)
    expect(problem).toMatchObject({ why: '"⌘E" is used by "Toggle edit / preview".', usedBy: { id: 'view:edit' } })
  })

  it('remarks on the keys a command has', () => {
    expect(remarkOn(command('file:new-note', 'New note', 'Mod+N'), 'browser', false)).toBe('Most browsers keep this one for themselves.')
    expect(remarkOn(command('file:new-note', 'New note', 'Mod+N'), 'desktop', false)).toBeNull()
    expect(remarkOn(command('nav:go-to-file', 'Go to file', 'Mod+P'), 'browser', false)).toBe('SpaceLink always uses this one itself.')
    expect(remarkOn(command('a', 'A', 'Alt+J'), 'browser', true)).toBe('On a Mac this key also types a character.')
    expect(remarkOn(command('a', 'A', 'Alt+Left'), 'browser', true)).toBeNull()
    expect(remarkOn(command('a', 'A', 'Alt+J'), 'browser', false)).toBeNull()
    expect(remarkOn(command('a', 'A'), 'browser', true)).toBeNull()
  })
})

describe('the keys of a press', () => {
  const PRESSES: [KeyboardEvent, string][] = [
    [press('j', 'KeyJ', { ctrl: true }), 'Mod+J'],
    [press('J', 'KeyJ', { ctrl: true, shift: true }), 'Mod+Shift+J'],
    [press('j', 'KeyJ', { ctrl: true, alt: true }), 'Mod+Alt+J'],
    [press('ArrowLeft', 'ArrowLeft', { alt: true }), 'Alt+Left'],
    [press('PageUp', 'PageUp', { ctrl: true }), 'Mod+PageUp'],
    [press(' ', 'Space', { ctrl: true }), 'Mod+Space'],
    [press('+', 'BracketRight', { ctrl: true }), 'Mod++'],
    [press('F6', 'F6'), 'F6'],
    [press('ß', 'Minus', { ctrl: true }), 'Mod+ß'],
    [press('й', 'KeyQ', { ctrl: true }), 'Mod+Й'],
  ]
  it('writes them so that the same press finds them again', () => {
    for (const [event, keys] of PRESSES) {
      expect(pressed(event, 'browser', false)).toEqual({ keys })
      expect({ keys, found: matchesShortcut(event, parseShortcut(formatShortcut(keys))) }).toEqual({ keys, found: true })
    }
  })

  it('waits while only a modifier is down', () => {
    for (const key of ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']) expect(pressed(press(key, ''), 'browser', false)).toBeNull()
  })

  it('does not take a character of AltGr for Ctrl and Alt', () => {
    expect(pressed(press('ć', 'KeyC', { ctrl: true, alt: true, altGraph: true }), 'browser', false)).toEqual({
      why: 'AltGr types a character with this key. Use Ctrl, Alt or a function key with it.',
    })
    expect(pressed(press('@', 'KeyQ', { ctrl: true, alt: true, altGraph: true }), 'browser', false)).toHaveProperty('why')
  })

  it('reads Option on a Mac by the key, and leaves Control alone', () => {
    on('MacIntel')
    expect(pressed(press('∆', 'KeyJ', { alt: true }), 'browser', true)).toEqual({ keys: 'Alt+J' })
    expect(pressed(press('j', 'KeyJ', { meta: true }), 'browser', true)).toEqual({ keys: 'Mod+J' })
    expect(pressed(press('j', 'KeyJ', { ctrl: true }), 'browser', true)).toEqual({
      why: 'SpaceLink does not use the Control key on a Mac. Use Command or Option.',
    })
  })

  it('leaves the Windows key alone, and a key without a name', () => {
    expect(pressed(press('j', 'KeyJ', { meta: true }), 'browser', false)).toHaveProperty('why', expect.stringContaining('Windows key'))
    expect(pressed(press('Unidentified', '', { ctrl: true }), 'browser', false)).toHaveProperty('why', expect.stringContaining('no name'))
  })

  it('writes the letter that is on the key, also with Alt', () => {
    expect(pressed(press('z', 'KeyY', { alt: true }), 'browser', false)).toEqual({ keys: 'Alt+Z' })
    expect(pressed(press('a', 'KeyQ', { ctrl: true, alt: true, altGraph: true }), 'browser', false)).toEqual({ keys: 'Mod+Alt+A' })
  })

  it('knows the row of digits of a French and a Czech keyboard, by which a browser changes tabs', () => {
    const why = 'Your browser keeps "Ctrl+1" for itself.'
    expect(pressed(press('&', 'Digit1', { ctrl: true }), 'browser', false)).toEqual({ why })
    expect(pressed(press('+', 'Digit1', { ctrl: true }), 'browser', false)).toEqual({ why })
    expect(pressed(press('&', 'Digit1', { ctrl: true }), 'desktop', false)).toEqual({ keys: 'Mod+&' })
    // With Shift it changes no tab.
    expect(pressed(press('!', 'Digit1', { ctrl: true, shift: true }), 'browser', false)).toEqual({ keys: 'Mod+Shift+!' })
  })

  it('knows the C of a Russian keyboard, which copies as well', () => {
    expect(pressed(press('с', 'KeyC', { ctrl: true }), 'browser', false)).toEqual({ why: 'Every field for text uses "Ctrl+C" itself.' })
    expect(pressed(press('ö', 'Semicolon', { ctrl: true }), 'browser', false)).toEqual({ keys: 'Mod+Ö' })
  })
})
