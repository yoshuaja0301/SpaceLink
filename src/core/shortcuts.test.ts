import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveShortcut, shortcutOf, useShortcuts } from './shortcuts'

const KEY = 'spacelink.shortcuts'
const own = () => renderHook(() => useShortcuts()).result.current

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('own shortcuts', () => {
  it('are kept, shown at once and given back', () => {
    const { result } = renderHook(() => useShortcuts())
    expect(result.current).toEqual({})
    act(() => void expect(saveShortcut('today', 'Mod+Shift+J')).toBe(true))
    act(() => void saveShortcut('graph', ''))
    expect(result.current).toEqual({ today: 'Mod+Shift+J', graph: '' })
    expect(shortcutOf('today', 'Mod+D', result.current)).toBe('Mod+Shift+J')
    expect(shortcutOf('graph', 'Mod+G', result.current)).toBeUndefined()
    expect(shortcutOf('other', 'Mod+E', result.current)).toBe('Mod+E')
    expect(shortcutOf('none', undefined, result.current)).toBeUndefined()
    act(() => void saveShortcut('today', null))
    expect(result.current).toEqual({ graph: '' })
  })

  it('are the same object until something changes', () => {
    saveShortcut('today', 'F9')
    const { result, rerender } = renderHook(() => useShortcuts())
    const before = result.current
    rerender()
    expect(result.current).toBe(before)
  })

  it('hear another window, and one that clears everything', () => {
    const { result, unmount } = renderHook(() => useShortcuts())
    const elsewhere = (key: string | null, value: string | null) =>
      act(() => {
        if (value === null) localStorage.clear()
        else localStorage.setItem(KEY, value)
        window.dispatchEvent(new StorageEvent('storage', { key }))
      })
    elsewhere(KEY, '{"today":"Alt+J"}')
    expect(result.current).toEqual({ today: 'Alt+J' })
    // What came from there is not lost by what is saved here.
    act(() => void saveShortcut('graph', 'Alt+G'))
    expect(result.current).toEqual({ today: 'Alt+J', graph: 'Alt+G' })
    elsewhere(null, null)
    expect(result.current).toEqual({})
    unmount()
  })

  it.each(['', 'null', '[]', '"Mod+J"', '7', '{', '[{"today":"Mod+J"}]'])('come to nothing from rubbish: %j', (raw) => {
    localStorage.setItem(KEY, raw)
    expect(own()).toEqual({})
    expect(saveShortcut('today', 'Mod+J')).toBe(true)
    expect(own()).toEqual({ today: 'Mod+J' })
  })

  it('leave out what is odd, and keep commands they do not know', () => {
    const stored = {
      a: 'j', b: 'Shift+J', c: 7, d: null, e: ['Mod+J'], f: 'Mod+', g: 'Mod', h: 'Mod+a b', i: `Mod+${'x'.repeat(99)}`, j: 'F25', k: 'F0', l: 'Shift+Mod+J',
      ok: 'Mod+Alt+Shift+ArrowUp', plus: 'Mod++', one: 'F1', two: 'Shift+F12', 'pack:gone': 'Alt+1', none: '',
    }
    localStorage.setItem(KEY, JSON.stringify(stored))
    expect(own()).toEqual({
      ok: 'Mod+Alt+Shift+ArrowUp', plus: 'Mod++', one: 'F1', two: 'Shift+F12', 'pack:gone': 'Alt+1', none: '',
    })
  })

  it.each(['Mod+Dead', 'Alt+Dead', 'Mod+Shift', 'Mod+Alt', 'Mod+Control', 'Mod+Alt+AltGraph', 'Mod+Process', 'Mod+Unidentified', 'J', 'Shift+J'])(
    'are not kept where they could never run anything, or would while somebody writes: %s',
    (keys) => {
      saveShortcut('today', 'Mod+J')
      expect(saveShortcut('today', keys)).toBe(false)
      expect(own()).toEqual({ today: 'Mod+J' })
      localStorage.setItem(KEY, JSON.stringify({ today: keys }))
      expect(own()).toEqual({})
    },
  )

  it('run one command each: the one that got them last', () => {
    localStorage.setItem(KEY, '{"a":"Mod+J","b":"Mod+j","c":""}')
    expect(own()).toEqual({ a: '', b: 'Mod+j', c: '' })
    saveShortcut('a', 'Mod+J')
    expect(own()).toEqual({ a: 'Mod+J', b: '', c: '' })
  })

  it('take a name as a name', () => {
    localStorage.setItem(KEY, '{"__proto__":"Mod+J","constructor":"Mod+K"}')
    const found = own()
    expect(Object.keys(found)).toEqual(['__proto__', 'constructor'])
    expect(shortcutOf('__proto__', undefined, found)).toBe('Mod+J')
    expect(shortcutOf('toString', 'Mod+E', found)).toBe('Mod+E')
    saveShortcut('__proto__', 'Mod+L')
    expect(shortcutOf('__proto__', undefined, own())).toBe('Mod+L')
    expect(({} as Record<string, unknown>)['Mod+L']).toBeUndefined()
  })

  it('are the presets where storage is refused', () => {
    saveShortcut('today', 'Mod+J')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    expect(saveShortcut('today', 'Mod+K')).toBe(false)
    expect(own()).toEqual({ today: 'Mod+J' })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('refused')
    })
    expect(own()).toEqual({})
  })
})
