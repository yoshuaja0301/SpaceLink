/**
 * SpaceLink — the colours of the network. Regions have quiet ones. The bright
 * ones belong to those who do something, and amber to what waits for the
 * reader. The accent of the theme is not here: it is read where it is used.
 *
 * They were chosen by how far apart they look, and a test keeps them there:
 * whoever does something is never taken for a folder, nor for somebody else.
 */
import { YOU } from './lights'
import type { Who } from './lights'
import { hash } from './numbers'

export type Look = 'dark' | 'light'

/** One colour in each look. */
type Pair = Record<Look, string>

/** What waits for the reader. */
export const WAITS: Pair = { dark: '#ffc04d', light: '#b06a00' }

const GREY: Pair = { dark: '#9a97a8', light: '#77748a' }

/** In the order of `Region.tone`. */
export const REGION_TONES: Record<Look, readonly string[]> = {
  dark: ['#b78b91', '#d0a89a', '#a69377', '#adb493', '#7c9e87', '#87bab6', '#6c9dac', '#99b3d1', '#9792b2', '#c8a7bf'],
  light: ['#ac8087', '#c59d8f', '#9b896c', '#a2a989', '#72937d', '#7cafab', '#6293a1', '#8ea8c5', '#8d88a7', '#bd9cb4'],
}

/** The memory has no colour of a folder: it is almost white, and on paper almost ink. */
export const MEMORY_COLOUR: Pair = { dark: '#e6dff5', light: '#474059' }

const YOURS: Pair = { dark: '#d59bff', light: '#8d35cc' }

/** The apps many people have, by what is in their id or their name. */
const APPS: readonly { of: RegExp; colour: Pair }[] = [
  { of: /claude/, colour: { dark: '#ff9566', light: '#c9501c' } },
  { of: /codex|chatgpt|openai/, colour: { dark: '#3fe3a4', light: '#0a8a5b' } },
  { of: /gemini|antigravity/, colour: { dark: '#5fb4ff', light: '#1668d8' } },
]

/** For all other apps and people, by a number made of their key: rose, yellow, lime, green, cyan, blue, magenta, pink. */
const OTHERS: Record<Look, readonly string[]> = {
  dark: ['#ff6f86', '#e8e04a', '#a4e04a', '#3ad84a', '#35dff0', '#7a7cff', '#ff62e0', '#ff9dd0'],
  light: ['#b3123f', '#6e5c00', '#6a8a00', '#1c6e12', '#00628f', '#3a30e0', '#d322b8', '#8f2a6a'],
}

/** All that is bright, but the grey: for the test that holds them apart. */
export const BRIGHT: Record<Look, readonly string[]> = {
  dark: [WAITS.dark, YOURS.dark, ...APPS.map(({ colour }) => colour.dark), ...OTHERS.dark],
  light: [WAITS.light, YOURS.light, ...APPS.map(({ colour }) => colour.light), ...OTHERS.light],
}

/** The colour of a region, by its `tone`: those of the folders, and after them the one of the memory. */
export const toneOf = (tone: number, look: Look): string => REGION_TONES[look][tone] ?? MEMORY_COLOUR[look]

/** The colour of whoever did something. Grey where nobody said who, and for programs outside. */
export function colourOf(who: Who | null, look: Look): string {
  if (who === null || who.kind === 'outside') return GREY[look]
  if (who.key === YOU) return YOURS[look]
  // Somebody may be called like an app.
  const app = who.kind === 'ai' ? APPS.find(({ of }) => of.test(`${who.key} ${who.name}`.toLowerCase())) : undefined
  if (app) return app.colour[look]
  const others = OTHERS[look]
  return others[hash(who.key, 1) % others.length]!
}
