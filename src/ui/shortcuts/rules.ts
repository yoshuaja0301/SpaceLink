/**
 * SpaceLink — which keys somebody may give a command, and what is said about the
 * others. Keys here are as they are kept: `Mod+Alt+Shift+J`, with `Mod` for ⌘ on
 * a Mac and Ctrl elsewhere.
 */
import type { Command } from '../../types'
import { eventKey, formatShortcut, isWrittenWithAltGr, parseShortcut } from '../useHotkeys'

export interface Problem {
  /** A sentence to show. */
  why: string
  /** The command that has these keys now. They can be taken from it. */
  usedBy?: Command
}

/** The way to every command, so it cannot be lost (`PALETTE_BINDINGS` of `useHotkeys`). */
const OURS = ['Mod+P', 'Mod+O', 'Mod+Shift+P', 'Escape']
/** What every field for text does itself. */
const TEXT = ['Mod+C', 'Mod+X', 'Mod+V', 'Mod+Z', 'Mod+A', 'Mod+Shift+V', 'Mod+Shift+Z']
/** Those a page is never asked about, or that somebody would miss at once. */
const BROWSER = [
  ...['N', 'T', 'W', 'Tab'].flatMap((key) => [`Mod+${key}`, `Mod+Shift+${key}`]),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => `Mod+${digit}`),
  'Mod+L',
  'Mod+R',
]
const MAC = ['Mod+Q', 'Mod+H', 'Mod+M', 'Mod+Space', 'Mod+Tab', 'Mod+Shift+Tab', 'Mod+Alt+Escape']
const OTHERS = ['Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Alt+Space', 'Alt+Escape', 'Mod+Escape', 'Mod+Shift+Escape', 'Mod+Alt+Delete']

/** The commands whose keys are always the same. */
const FIXED = new Set(['nav:go-to-file', 'file:quick-switcher'])
export const isFixed = (id: string): boolean => FIXED.has(id)

/** One spelling for the same keys, whoever wrote them. */
const plain = (keys: string): string => {
  const { mod, alt, shift, key } = parseShortcut(keys)
  return `${mod ? 'm' : ''}${alt ? 'a' : ''}${shift ? 's' : ''} ${key}`
}
export const isSame = (a: string, b: string): boolean => plain(a) === plain(b)
const isIn = (list: readonly string[], keys: string): boolean => list.some((one) => isSame(one, keys))

export type Where = 'browser' | 'desktop'

/** Why no command can have these keys, whichever has them now. */
function refusal(keys: string, where: Where, mac: boolean): string | null {
  const shown = `"${formatShortcut(keys)}"`
  const { mod, alt, key } = parseShortcut(keys)
  if (isIn(OURS, keys)) return `SpaceLink always uses ${shown} itself.`
  if (!mod && !alt && !/^f\d+$/.test(key)) return `Use ${mac ? 'Command, Option' : 'Ctrl, Alt'} or a function key with it.`
  if (isIn(TEXT, keys)) return `Every field for text uses ${shown} itself.`
  if (isIn(mac ? MAC : OTHERS, keys)) return `Your computer keeps ${shown} for itself.`
  if (where === 'browser' && isIn(BROWSER, keys)) return `Your browser keeps ${shown} for itself.`
  return null
}

/** Why the command `id` cannot simply have `keys`, or null. `commands`: with the keys they have now. */
export function problemWith(
  keys: string,
  id: string,
  commands: readonly Command[],
  where: Where,
  mac: boolean,
): Problem | null {
  const why = refusal(keys, where, mac)
  if (why !== null) return { why }
  const usedBy = commands.find((one) => one.id !== id && one.shortcut !== undefined && isSame(one.shortcut, keys))
  if (!usedBy) return null
  return isFixed(usedBy.id)
    ? { why: `SpaceLink always uses "${formatShortcut(keys)}" itself.` }
    : { why: `"${formatShortcut(keys)}" is used by "${usedBy.title}".`, usedBy }
}

/** What there is to know about the keys a command has. */
export function remarkOn(command: Command, where: Where, mac: boolean): string | null {
  if (isFixed(command.id)) return 'SpaceLink always uses this one itself.'
  if (!command.shortcut) return null
  if (where === 'browser' && isIn(BROWSER, command.shortcut)) return 'Most browsers keep this one for themselves.'
  const { mod, alt, key } = parseShortcut(command.shortcut)
  return mac && alt && !mod && [...key].length === 1 ? 'On a Mac this key also types a character.' : null
}

/* ------------------------------------------------------------------ *
 * A press
 * ------------------------------------------------------------------ */

const MODIFIERS = new Set([
  'Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol', 'SymbolLock',
])
/** How the keys with a name are written. */
const NAMES: Readonly<Record<string, string>> = {
  ' ': 'Space', arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', pageup: 'PageUp', pagedown: 'PageDown',
}

const written = (key: string): string => {
  if (NAMES[key] !== undefined) return NAMES[key]
  const upper = key.toUpperCase()
  // `ß` has no big letter of its own: written as `SS` it would never be found again.
  if ([...key].length === 1) return upper.toLowerCase() === key ? upper : key
  return key[0]!.toUpperCase() + key.slice(1)
}

/**
 * The keys of a press, or why they cannot be used. Null while only Ctrl, Shift
 * and the like are down: the key is still to come.
 */
export function pressed(event: KeyboardEvent, where: Where, mac: boolean): { keys: string } | Problem | null {
  if (MODIFIERS.has(event.key)) return null
  if (event.altKey && isWrittenWithAltGr(event)) {
    return { why: 'AltGr types a character with this key. Use Ctrl, Alt or a function key with it.' }
  }
  if (mac ? event.ctrlKey : event.metaKey) {
    return { why: mac ? 'SpaceLink does not use the Control key on a Mac. Use Command or Option.' : 'Your computer keeps the Windows key for itself. Use Ctrl or Alt.' }
  }
  const key = eventKey(event)
  if (key === '' || /\s./.test(key)) return { why: 'This key has no name that SpaceLink knows. Use another one.' }
  const down = `${(mac ? event.metaKey : event.ctrlKey) ? 'Mod+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}`
  const [, letter, digit] = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code) ?? []
  // On a Russian or Greek keyboard Ctrl and the key of the C copy as well, and on a French or Czech
  // one Ctrl and the key of the 1 go to the first tab, though it writes `&` or `+`: the browser goes by that.
  const place = digit ?? (/^[^\0-\x7f]$/u.test(key) ? letter : undefined)
  const why = place === undefined ? null : refusal(down + place, where, mac)
  return why === null ? { keys: down + written(key) } : { why }
}
