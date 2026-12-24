/** SpaceLink — the keys of a canvas: which does what, and the list of them that is shown for "?". */

export type KeyAction =
  | { do: 'next' | 'previous' | 'enter' | 'escape' | 'new' | 'arrow' | 'delete' | 'all' | 'duplicate' | 'undo' | 'redo' }
  | { do: 'show-all' | 'show-chosen' | 'show-full' | 'help' | 'menu' }
  | { do: 'move'; dx: number; dy: number }

export interface Key {
  key: string
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

const PLAIN: Readonly<Record<string, KeyAction>> = {
  Tab: { do: 'next' },
  Enter: { do: 'enter' },
  Escape: { do: 'escape' },
  n: { do: 'new' },
  c: { do: 'arrow' },
  Delete: { do: 'delete' },
  Backspace: { do: 'delete' },
  ContextMenu: { do: 'menu' },
}

/** By the place on the keyboard, as Shift and a digit gives another sign on every one. */
const SHIFTED: Readonly<Record<string, KeyAction>> = {
  Tab: { do: 'previous' },
  F10: { do: 'menu' },
  Digit0: { do: 'show-full' },
  Digit1: { do: 'show-all' },
  Digit2: { do: 'show-chosen' },
}

const WITH_MOD: Readonly<Record<string, KeyAction>> = {
  a: { do: 'all' },
  d: { do: 'duplicate' },
  z: { do: 'undo' },
  y: { do: 'redo' },
}

/** Null for a key that is not ours. Copying and pasting are events of their own. */
export function keyAction(event: Key): KeyAction | null {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  if (event.altKey) return null
  if (event.ctrlKey || event.metaKey) {
    if (event.shiftKey) return key === 'z' ? { do: 'redo' } : null
    return WITH_MOD[key] ?? null
  }
  const way = ARROWS[key]
  if (way) {
    const by = event.shiftKey ? 1 : 20
    return { do: 'move', dx: way[0] * by, dy: way[1] * by }
  }
  if (key === '?') return { do: 'help' }
  if (event.shiftKey) return SHIFTED[event.code] ?? SHIFTED[key] ?? null
  return PLAIN[key] ?? null
}

export const KEY_LIST: readonly (readonly [keys: string, what: string])[] = [
  ['Tab, Shift+Tab', 'Go to the next or the previous card'],
  ['Enter', 'Edit the card, or open what is in it'],
  ['Escape', 'Stop, then choose nothing, then Tab leaves the canvas'],
  ['N', 'New card'],
  ['C', 'Draw an arrow from the card: Tab to choose the other, Enter to draw it'],
  ['Arrow keys', 'Move the chosen cards, with Shift by one pixel'],
  ['Delete', 'Delete what is chosen'],
  ['Shift+F10', 'Menu, with everything else a card can do'],
  ['Ctrl+A', 'Choose all cards'],
  ['Ctrl+C, Ctrl+X, Ctrl+V', 'Copy, cut and paste'],
  ['Ctrl+D', 'Duplicate'],
  ['Ctrl+Z, Ctrl+Shift+Z', 'Undo and redo'],
  ['Shift+1', 'Show all'],
  ['Shift+2', 'Show what is chosen'],
  ['Shift+0', 'Full size'],
  ['Space and drag', 'Move the view'],
  ['Ctrl and the wheel', 'Zoom'],
  ['?', 'This list'],
]
