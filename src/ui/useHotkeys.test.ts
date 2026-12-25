import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

import type { Command } from '../types'
import { useAppStore } from '../state/store'
import { formatShortcut, isMacPlatform, matchesShortcut, parseShortcut, resetPlatformCache, useHotkeys } from './useHotkeys'

const PRISTINE = useAppStore.getState()

/** jsdom's `navigator.platform` is a prototype getter; an own property shadows it. */
function setPlatform(platform: string): void {
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true })
  resetPlatformCache()
}

function restorePlatform(): void {
  Reflect.deleteProperty(window.navigator, 'platform')
  resetPlatformCache()
}

function press(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function command(over: Partial<Command> = {}): Command {
  return { id: 'test', title: 'Test command', section: 'File', shortcut: 'Ctrl+S', run: vi.fn(), ...over }
}

beforeEach(() => {
  restorePlatform()
  useAppStore.setState(PRISTINE, true)
})

afterEach(() => {
  cleanup()
  restorePlatform()
  useAppStore.setState(PRISTINE, true)
})

describe('parseShortcut', () => {
  it('reads the canonical Mod+… form', () => {
    expect(parseShortcut('Mod+Shift+D')).toEqual({ mod: true, shift: true, alt: false, key: 'd' })
  })

  it('reads the Windows/Linux spelling', () => {
    expect(parseShortcut('Ctrl+Shift+D')).toEqual({ mod: true, shift: true, alt: false, key: 'd' })
  })

  it('reads Mac symbols written without separators', () => {
    expect(parseShortcut('⇧⌘D')).toEqual({ mod: true, shift: true, alt: false, key: 'd' })
    expect(parseShortcut('⌥⇧⌘D')).toEqual({ mod: true, shift: true, alt: true, key: 'd' })
    expect(parseShortcut('⌘,')).toEqual({ mod: true, shift: false, alt: false, key: ',' })
  })

  it('handles alt without the mod key', () => {
    expect(parseShortcut('Alt+Left')).toEqual({ mod: false, shift: false, alt: true, key: 'arrowleft' })
  })

  it('handles bare keys and function keys', () => {
    expect(parseShortcut('F2')).toEqual({ mod: false, shift: false, alt: false, key: 'f2' })
    expect(parseShortcut('Escape')).toEqual({ mod: false, shift: false, alt: false, key: 'escape' })
    expect(parseShortcut('Esc').key).toBe('escape')
  })

  it('keeps punctuation keys intact', () => {
    expect(parseShortcut('Mod+,').key).toBe(',')
    expect(parseShortcut('Mod+\\').key).toBe('\\')
    expect(parseShortcut('Mod+=').key).toBe('=')
    expect(parseShortcut('Mod+-').key).toBe('-')
    // A trailing '+' is the key, not a separator.
    expect(parseShortcut('Ctrl++')).toEqual({ mod: true, shift: false, alt: false, key: '+' })
  })

  it('normalises aliases and is case insensitive', () => {
    expect(parseShortcut('CTRL+SHIFT+tab')).toEqual({ mod: true, shift: true, alt: false, key: 'tab' })
    expect(parseShortcut('Option+Space')).toEqual({ mod: false, shift: false, alt: true, key: ' ' })
  })

  it('knows Shift+Tab where the browser has no name for it', () => {
    // What WebKit on Linux sends.
    const event = new KeyboardEvent('keydown', { key: 'Unidentified', code: 'Tab', shiftKey: true, ctrlKey: true })
    expect(matchesShortcut(event, parseShortcut('Ctrl+Shift+Tab'))).toBe(true)
    expect(matchesShortcut(event, parseShortcut('Ctrl+Tab'))).toBe(false)
  })

  it('yields an unmatchable shortcut for junk', () => {
    expect(parseShortcut('').key).toBe('')
    expect(parseShortcut('Ctrl+').key).toBe('')
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'a' }), parseShortcut(''))).toBe(false)
  })
})

describe('formatShortcut', () => {
  it('spells bindings out on Windows/Linux', () => {
    expect(formatShortcut('Mod+Shift+D')).toBe('Ctrl+Shift+D')
    expect(formatShortcut('Mod+\\')).toBe('Ctrl+\\')
    expect(formatShortcut('Alt+Left')).toBe('Alt+Left')
    expect(formatShortcut('F2')).toBe('F2')
  })

  it('uses the Mac symbols in Apple order', () => {
    setPlatform('MacIntel')
    expect(isMacPlatform()).toBe(true)
    expect(formatShortcut('Mod+Shift+D')).toBe('⇧⌘D')
    expect(formatShortcut('Mod+Alt+Shift+D')).toBe('⌥⇧⌘D')
    expect(formatShortcut('Mod+,')).toBe('⌘,')
    expect(formatShortcut('F2')).toBe('F2')
  })

  it('leaves a letter alone that has no big one of its own', () => {
    expect(formatShortcut('Mod+ß')).toBe('Ctrl+ß')
    expect(parseShortcut(formatShortcut('Mod+ß')).key).toBe('ß')
  })

  it('round-trips through parseShortcut on both platforms', () => {
    const canonical = parseShortcut('Mod+Shift+D')
    expect(parseShortcut(formatShortcut('Mod+Shift+D'))).toEqual(canonical)
    setPlatform('MacIntel')
    expect(parseShortcut(formatShortcut('Mod+Shift+D'))).toEqual(canonical)
  })
})

describe('matchesShortcut', () => {
  it('maps mod to Ctrl off the Mac', () => {
    const parsed = parseShortcut('Mod+P')
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }), parsed)).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p', metaKey: true }), parsed)).toBe(false)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p' }), parsed)).toBe(false)
  })

  it('maps mod to Command on the Mac', () => {
    setPlatform('MacIntel')
    const parsed = parseShortcut('Mod+P')
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p', metaKey: true }), parsed)).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }), parsed)).toBe(false)
  })

  it('requires every modifier to agree', () => {
    const plain = parseShortcut('Mod+P')
    const shifted = parseShortcut('Mod+Shift+P')
    const event = new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true })
    expect(matchesShortcut(event, plain)).toBe(false)
    expect(matchesShortcut(event, shifted)).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, altKey: true }), plain)).toBe(false)
  })

  it('ignores the shift-induced case of the key', () => {
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'D', ctrlKey: true, shiftKey: true }), parseShortcut('Mod+Shift+D'))).toBe(true)
  })

  it('falls back to the physical key when the layout reports nothing', () => {
    const event = new KeyboardEvent('keydown', { key: 'Unidentified', code: 'KeyS', ctrlKey: true })
    expect(matchesShortcut(event, parseShortcut('Mod+S'))).toBe(true)
  })

  it('matches arrows and function keys', () => {
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }), parseShortcut('Alt+Left'))).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'F2' }), parseShortcut('F2'))).toBe(true)
  })
})

describe('useHotkeys', () => {
  it('runs a matching command and claims the event', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run })]))
    const event = press({ key: 's', ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves unmatched keystrokes alone', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run })]))
    const event = press({ key: 'k', ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('skips disabled commands', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run, enabled: () => false })]))
    const event = press({ key: 's', ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('lets chorded shortcuts through while typing in an input', () => {
    // Ctrl+S has to save while the caret is in a field, otherwise the
    // shortcut is useless exactly where it matters most.
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run })]))
    const input = document.createElement('input')
    document.body.appendChild(input)

    const typed = press({ key: 's', ctrlKey: true }, input)
    expect(run).toHaveBeenCalledTimes(1)
    expect(typed.defaultPrevented).toBe(true)

    const palette = press({ key: 'p', ctrlKey: true }, input)
    expect(useAppStore.getState().palette).toBe('quickswitch')
    expect(palette.defaultPrevented).toBe(true)

    input.remove()
  })

  it('suppresses bare-key shortcuts while typing', () => {
    // F2 renames a note — but inside a field it is just a keystroke.
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run, shortcut: 'F2' })]))
    const input = document.createElement('input')
    document.body.appendChild(input)

    const typed = press({ key: 'F2' }, input)
    expect(run).not.toHaveBeenCalled()
    expect(typed.defaultPrevented).toBe(false)

    // …and still fires when focus is anywhere else.
    press({ key: 'F2' })
    expect(run).toHaveBeenCalledTimes(1)

    input.remove()
  })

  it('leaves F2 to a cell that is changed with it', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run, shortcut: 'F2' })]))
    const table = document.createElement('div')
    document.body.appendChild(table)

    press({ key: 'F2' }, table)
    expect(run).toHaveBeenCalledTimes(1)
    table.setAttribute('data-f2', '')
    expect(press({ key: 'F2' }, table).defaultPrevented).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)

    table.remove()
  })

  it('lets chorded shortcuts through inside a contenteditable surface', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run })]))
    const host = document.createElement('div')
    host.setAttribute('contenteditable', 'true')
    const inner = document.createElement('span')
    host.appendChild(inner)
    document.body.appendChild(host)

    press({ key: 's', ctrlKey: true }, inner)
    expect(run).toHaveBeenCalledTimes(1)

    host.remove()
  })

  it('suppresses a Shift-only shortcut while typing in a contenteditable', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run, shortcut: 'Shift+F3' })]))
    const host = document.createElement('div')
    host.setAttribute('contenteditable', 'true')
    document.body.appendChild(host)

    press({ key: 'F3', shiftKey: true }, host)
    expect(run).not.toHaveBeenCalled()

    host.remove()
  })

  it('binds the palette modes and Escape', () => {
    renderHook(() => useHotkeys([]))

    press({ key: 'o', ctrlKey: true })
    expect(useAppStore.getState().palette).toBe('quickswitch')

    press({ key: 'P', ctrlKey: true, shiftKey: true })
    expect(useAppStore.getState().palette).toBe('commands')

    const closing = press({ key: 'Escape' })
    expect(useAppStore.getState().palette).toBe(null)
    expect(closing.defaultPrevented).toBe(true)
  })

  it('does not claim Escape when no palette is open', () => {
    renderHook(() => useHotkeys([]))
    const event = press({ key: 'Escape' })
    expect(event.defaultPrevented).toBe(false)
  })

  it('sees the latest command list without re-subscribing', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ commands }: { commands: Command[] }) => useHotkeys(commands), {
      initialProps: { commands: [command({ run: first })] },
    })
    rerender({ commands: [command({ id: 'other', run: second })] })

    press({ key: 's', ctrlKey: true })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('reports a failing command instead of throwing at the listener', () => {
    const run = vi.fn(() => {
      throw new Error('boom')
    })
    renderHook(() => useHotkeys([command({ run })]))
    expect(() => press({ key: 's', ctrlKey: true })).not.toThrow()
    expect(useAppStore.getState().toasts.at(-1)?.message).toContain('boom')
  })

  it('removes its listener on unmount', () => {
    const run = vi.fn()
    const { unmount } = renderHook(() => useHotkeys([command({ run })]))
    unmount()
    press({ key: 's', ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('capture-phase precedence', () => {
  it('runs an app shortcut even when a nested handler would preventDefault first', () => {
    // CodeMirror binds Mod+G to "find next" and stops the event. Listening in
    // the capture phase is what keeps Ctrl+G opening the graph from the editor.
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ run, shortcut: 'Ctrl+G' })]))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const greedy = (event: KeyboardEvent): void => event.preventDefault()
    host.addEventListener('keydown', greedy)

    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }),
    )

    expect(run).toHaveBeenCalledTimes(1)

    host.removeEventListener('keydown', greedy)
    host.remove()
  })
})

describe('what the third bug hunt found', () => {
  it('matches ⌥⌘B although macOS reports the Option-layer character', () => {
    setPlatform('MacIntel')
    const run = vi.fn()
    const commands: Command[] = [command({ id: 'view:toggle-left-sidebar', shortcut: formatShortcut('Mod+Alt+B'), run })]
    expect(commands[0]!.shortcut).toBe('⌥⌘B')
    renderHook(() => useHotkeys(commands))
    press({ key: 'b', code: 'KeyB', metaKey: true, altKey: true })
    expect(run).toHaveBeenCalledTimes(1)
    // What every browser on macOS delivers for ⌥B on a US layout.
    press({ key: '∫', code: 'KeyB', metaKey: true, altKey: true })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('leaves Alt and the arrows to what moves with them, and there only', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ id: 'nav:back', shortcut: 'Alt+ArrowLeft', run }), command({ id: 'a', shortcut: 'Alt+X', run })]))
    const board = document.createElement('div')
    board.dataset.altArrows = ''
    const card = board.appendChild(document.createElement('button'))
    document.body.appendChild(board)
    press({ key: 'ArrowLeft', altKey: true }, card)
    expect(run).not.toHaveBeenCalled()
    press({ key: 'x', code: 'KeyX', altKey: true }, card)
    expect(run).toHaveBeenCalledTimes(1)
    press({ key: 'ArrowLeft', altKey: true })
    expect(run).toHaveBeenCalledTimes(2)
    board.remove()
  })

  it('lets nothing through to the commands while the palette is open', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ id: 'editor:toggle-task', shortcut: 'Ctrl+Enter', run })]))
    useAppStore.setState({ palette: 'quickswitch' })
    const input = document.createElement('input')
    document.body.appendChild(input)
    press({ key: 'Enter', ctrlKey: true }, input)
    expect(run).not.toHaveBeenCalled()
    useAppStore.setState({ palette: null })
    press({ key: 'Enter', ctrlKey: true }, input)
    // Still not: an editor command from a plain input would land in an
    // editor that is not where the caret is.
    expect(run).not.toHaveBeenCalled()
    input.remove()
  })

  it('holds back every command while the palette is open, not only editor ones', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ id: 'view:toggle-left-sidebar', shortcut: 'Ctrl+B', run })]))
    const input = document.createElement('input')
    document.body.appendChild(input)
    useAppStore.setState({ palette: 'commands' })
    press({ key: 'b', ctrlKey: true }, input)
    expect(run).not.toHaveBeenCalled()
    useAppStore.setState({ palette: null })
    press({ key: 'b', ctrlKey: true }, input)
    expect(run).toHaveBeenCalledTimes(1)
    input.remove()
  })

  it('runs an editor command from inside the editor, and any other command from an input', () => {
    const editorCommand = vi.fn()
    const other = vi.fn()
    renderHook(() =>
      useHotkeys([
        command({ id: 'editor:toggle-task', shortcut: 'Ctrl+Enter', run: editorCommand }),
        command({ id: 'view:something', shortcut: 'Ctrl+Shift+Y', run: other }),
      ]),
    )
    const editor = document.createElement('div')
    editor.className = 'cm-editor'
    const content = document.createElement('div')
    content.setAttribute('contenteditable', 'true')
    editor.appendChild(content)
    document.body.appendChild(editor)
    press({ key: 'Enter', ctrlKey: true }, content)
    expect(editorCommand).toHaveBeenCalledTimes(1)

    const input = document.createElement('input')
    document.body.appendChild(input)
    press({ key: 'y', ctrlKey: true, shiftKey: true }, input)
    expect(other).toHaveBeenCalledTimes(1)
    editor.remove()
    input.remove()
  })
})

describe('keys that are not meant for a command', () => {
  it('leaves a letter typed with AltGr alone, which Windows reports as Ctrl and Alt', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys(['Mod+Alt+C', 'Mod+Alt+\\', 'Mod+Alt+Enter', 'Mod+Alt+N'].map((shortcut) => command({ shortcut, run }))))
    const input = document.createElement('input')
    document.body.appendChild(input)
    const altGr = { ctrlKey: true, altKey: true, modifierAltGraph: true }
    for (const typed of [
      { key: 'ć', code: 'KeyC' },
      { key: '\\', code: 'Minus' },
      // An accent that waits for its letter.
      { key: 'Dead', code: 'KeyN' },
    ]) {
      expect(press({ ...typed, ...altGr }, input).defaultPrevented).toBe(false)
    }
    expect(run).not.toHaveBeenCalled()
    // Ctrl and Alt themselves run it, also where the browser takes these two for AltGr.
    press({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true }, input)
    press({ key: 'c', code: 'KeyC', ...altGr }, input)
    press({ key: 'Enter', code: 'Enter', ...altGr }, input)
    expect(run).toHaveBeenCalledTimes(3)
    input.remove()
  })

  it('still knows Option on a Mac, which Firefox reports as AltGr', () => {
    setPlatform('MacIntel')
    const event = new KeyboardEvent('keydown', { key: 'ç', code: 'KeyC', metaKey: true, altKey: true, modifierAltGraph: true })
    expect(matchesShortcut(event, parseShortcut('Mod+Alt+C'))).toBe(true)
  })

  it('goes by the letter that is on the key, also with Alt', () => {
    const fires = (shortcut: string, init: KeyboardEventInit): boolean => matchesShortcut(new KeyboardEvent('keydown', init), parseShortcut(shortcut))
    // German Z, French A and Dvorak T: none is where an American keyboard has it.
    for (const [key, code, there] of [['z', 'KeyY', 'Y'], ['a', 'KeyQ', 'Q'], ['t', 'KeyK', 'K']] as const) {
      for (const down of [{ altKey: true }, { altKey: true, ctrlKey: true }, { altKey: true, ctrlKey: true, modifierAltGraph: true }]) {
        const mod = 'ctrlKey' in down ? 'Mod+' : ''
        expect([key, fires(`${mod}Alt+${key}`, { key, code, ...down })]).toEqual([key, true])
        expect([key, fires(`${mod}Alt+${there}`, { key, code, ...down })]).toEqual([key, false])
      }
      expect(fires(`Alt+Shift+${key}`, { key: key.toUpperCase(), code, altKey: true, shiftKey: true })).toBe(true)
    }
    // A Russian one has no such letter: the place decides, as before.
    expect(fires('Mod+Alt+B', { key: 'и', code: 'KeyB', altKey: true, ctrlKey: true })).toBe(true)
  })

  it('keeps every key for an element that asks for its own', () => {
    const run = vi.fn()
    renderHook(() => useHotkeys([command({ shortcut: 'Mod+Enter', run }), command({ shortcut: 'F2', run })]))
    const dialog = document.createElement('div')
    dialog.dataset.ownKeys = ''
    const field = dialog.appendChild(document.createElement('textarea'))
    document.body.appendChild(dialog)
    for (const key of [{ key: 'Enter', ctrlKey: true }, { key: 'F2' }, { key: 'p', ctrlKey: true }]) {
      expect(press(key, field).defaultPrevented).toBe(false)
      expect(press(key, dialog).defaultPrevented).toBe(false)
    }
    expect(run).not.toHaveBeenCalled()
    expect(useAppStore.getState().palette).toBeNull()
    press({ key: 'Enter', ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
    dialog.remove()
  })
})
