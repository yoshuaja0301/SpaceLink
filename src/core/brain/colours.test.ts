/** The colours of the brain, and how far apart they are to the eye. */
import { describe, expect, it } from 'vitest'

import { BRIGHT, MEMORY_COLOUR, REGION_TONES, WAITS, colourOf, toneOf } from './colours'
import type { Look } from './colours'
import { YOU } from './lights'
import type { Who } from './lights'
import { MEMORY_TONE, TONES } from './regions'

const LOOKS: Look[] = ['dark', 'light']

/** A colour as the eye has it: lightness, red against green, yellow against blue. */
function labOf(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const part = parseInt(hex.slice(i, i + 2), 16) / 255
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)
  const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047)
  const y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
  const z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
function apart(one: string, other: string): number {
  const [a, b] = [labOf(one), labOf(other)]
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}
/** The two that look most alike. */
const nearest = (some: readonly string[], others: readonly string[]): number =>
  Math.min(...some.flatMap((one) => others.filter((other) => other !== one).map((other) => apart(one, other))))

const app = (id: string, name: string): Who => ({ key: `ai:${id}`, kind: 'ai', name })
const person = (id: string, name = id): Who => ({ key: `person:account:${id}`, kind: 'person', name })

describe.each(LOOKS)('in the %s look', (look) => {
  it('nobody who does something looks like a folder', () => {
    expect(nearest(REGION_TONES[look], BRIGHT[look])).toBeGreaterThanOrEqual(25)
  })

  it('nobody who does something looks like the memory, and no folder does', () => {
    expect(nearest([MEMORY_COLOUR[look]], BRIGHT[look])).toBeGreaterThanOrEqual(25)
    expect(nearest([MEMORY_COLOUR[look]], REGION_TONES[look])).toBeGreaterThanOrEqual(20)
    expect(toneOf(MEMORY_TONE, look)).toBe(MEMORY_COLOUR[look])
  })

  it('nobody looks like somebody else, nor like what waits', () => {
    expect(new Set(BRIGHT[look]).size).toBe(BRIGHT[look].length)
    expect(nearest(BRIGHT[look], BRIGHT[look])).toBeGreaterThanOrEqual(24)
  })

  it('has a tone for each number a region can have, all of them different', () => {
    const tones = Array.from({ length: TONES }, (_, tone) => toneOf(tone, look))
    expect(new Set(tones).size).toBe(TONES)
    for (const tone of tones) expect(tone).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('knows the apps by their id or their name, however they came', () => {
    const [claude, chatgpt, gemini] = [app('claude-code', 'Claude Code'), app('codex', 'ChatGPT Codex'), app('gemini-cli', 'Gemini')].map((who) => colourOf(who, look))
    expect(new Set([claude, chatgpt, gemini, colourOf({ key: YOU, kind: 'person', name: 'You' }, look), WAITS[look]]).size).toBe(5)
    expect(colourOf(app('claude-desktop', 'Claude'), look)).toBe(claude)
    expect(colourOf(app('key:k-93', 'Claude on the laptop'), look)).toBe(claude)
    expect(colourOf(app('antigravity', 'Gemini Antigravity'), look)).toBe(gemini)
  })

  it('gives everybody else one of eight, always the same, and never one of the others', () => {
    const seen = new Set(Array.from({ length: 400 }, (_, i) => colourOf(i % 2 ? person(`p${i}`) : app(`app-${i}`, `App ${i}`), look)))
    expect(seen.size).toBe(8)
    for (const colour of seen) expect(BRIGHT[look].indexOf(colour)).toBeGreaterThanOrEqual(5)
    expect(colourOf(person('ana'), look)).toBe(colourOf(person('ana', 'Ana B.'), look))
    // A person may be called like an app.
    expect(seen).toContain(colourOf(person('c', 'Claude'), look))
  })

  it('is grey for programs outside and for nobody', () => {
    const grey = colourOf(null, look)
    expect(colourOf({ key: 'outside', kind: 'outside', name: 'Outside SpaceLink' }, look)).toBe(grey)
    expect(BRIGHT[look]).not.toContain(grey)
  })
})
