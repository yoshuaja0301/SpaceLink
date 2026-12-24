/** `docs/OWN-LOOK.md` promises names. They have to be there, and none of the theme may be missing. */
import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { checkCss } from '../../core/ownCss'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const guide = read('../../../docs/OWN-LOOK.md')

it('names every variable of the theme, and none that is not there', () => {
  const inTheme = new Set(read('../../styles/theme.css').match(/^\s+--[\w-]+(?=:)/gm)!.map((name) => name.trim()))
  const named = new Set(guide.match(/--[a-z][\w-]*/g))
  // "`--space-1` to `--space-8`"
  for (const step of [2, 3, 4, 5, 6, 7]) named.add(`--space-${step}`)
  expect([...inTheme].filter((name) => !named.has(name))).toEqual([])
  expect([...named].filter((name) => !inTheme.has(name))).toEqual([])
})

it('names parts of the window that the app draws', () => {
  const drawn = ['Ribbon', 'StarredPanel', 'RightSidebar', 'Workspace', 'TabBar', 'Preview', 'StatusBar']
    .map((name) => read(`../${name}.tsx`))
    .join('\n')
  const parts = guide.slice(guide.indexOf('### Parts of the window'), guide.indexOf('## Your own keys')).match(/(?<=`)\.[a-z-]+/g)!
  expect(new Set(parts).size).toBe(8)
  for (const part of new Set(parts)) expect(drawn).toMatch(new RegExp(`className="(?:[^"]* )?${part.slice(1)}[ "]`))
})

it('shows only CSS that is taken', () => {
  const samples = [...guide.matchAll(/```css\n([^]*?)```/g)].map((match) => match[1]!)
  expect(samples).toHaveLength(2)
  for (const css of samples) expect(checkCss(css)).toMatchObject({ ok: true })
})
