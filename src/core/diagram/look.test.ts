import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it } from 'vitest'

import { mix, themeVariables } from './colours'
import { fromSheet, keyOf, lookNow } from './look'

const css = readFileSync('src/styles/theme.css', 'utf8')
/** As the building of the app leaves it. */
const short = css
  .replace(/\/\*[^]*?\*\//g, '')
  .replace(/\s*([{}:;,])\s*/g, '$1')
  .replace(/#(\w)\1(\w)\2(\w)\3\b/g, '#$1$2$3')
  .replace(/='dark'/g, '=dark')

const channel = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
const light = (hex: string): number =>
  [0.2126, 0.7152, 0.0722].reduce((sum, share, i) => sum + share * channel(parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255), 0)
const contrast = (a: string, b: string): number => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)

describe('the colours of a diagram', () => {
  it.each([false, true])('come from the sheet of the app, dark: %s', (isDark) => {
    const look = fromSheet(css, isDark)
    const said = new Map([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/g)].map(([, name, value]) => [value!, name!]))
    for (const value of Object.values(look.colours)) expect(said.has(value)).toBe(true)
    expect(new Set(Object.values(look.colours)).size).toBeGreaterThan(12)
    expect(fromSheet(short, isDark)).toEqual(look)
  })

  it.each([false, true])('can be read on each other, dark: %s', (isDark) => {
    const look = fromSheet(css, isDark)
    const given = themeVariables(look, 'x') as Record<string, string> & { seriesColorArray: string[]; plotColorArray: string[] }
    const { text } = look.colours
    const grounds = [given.primaryColor, given.secondaryColor, given.tertiaryColor, given.background, given.noteBkgColor, given.edgeLabelBackground, given.clusterBkg]
    for (const ground of [...grounds, ...given.seriesColorArray, ...Array.from({ length: 12 }, (_, i) => given[`cScale${i}`]!)]) {
      expect(contrast(text, ground!), ground).toBeGreaterThan(4.5)
    }
    for (let i = 0; i < 8; i += 1) expect(contrast(given[`gitBranchLabel${i}`]!, given[`git${i}`]!)).toBeGreaterThan(4.5)
  })

  it('mixes', () => {
    expect(mix('#ffffff', '#000000', 0.5)).toBe('#808080')
    expect(mix('#102030', '#ffffff', 1)).toBe('#102030')
  })
})

describe('what the page wears', () => {
  const { style } = document.documentElement
  afterEach(() => style.removeProperty('--bg-primary'))

  it('is asked for anew, and a colour that is no plain one has another in its place', () => {
    style.setProperty('--bg-primary', '#101010')
    const dark = lookNow()
    expect(dark.isDark).toBe(true)
    expect(dark.colours.paper).toBe('#101010')
    style.setProperty('--bg-primary', 'oklch(0.9 0 0)')
    const other = lookNow()
    expect(other.isDark).toBe(false)
    expect(other.colours.paper).toMatch(/^#[0-9a-f]{6}$/)
    expect(keyOf(other)).not.toBe(keyOf(dark))
  })
})
