/** A light that nothing caused would be a lie: there is one way in, and it takes what really happened. */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { expect, it } from 'vitest'

const here = join(process.cwd(), 'src/ui/brain')
const sources = readdirSync(here)
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.|^test/.test(name))
  .map((name) => ({ name, text: readFileSync(join(here, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '') }))

const callers = (word: string) => sources.flatMap(({ name, text }) => [...text.matchAll(new RegExp(`[\\w!?.]*\\.${word}\\(`, 'g'))].map(([call]) => `${name}: ${call}`))

it('nothing lights a neuron or sends a spark except what happened', () => {
  // Inside, only `happen` does it.
  const lit = sources.find(({ name }) => name === 'lit.ts')!.text
  const parts = lit.split(/\n {2}(?=[a-zA-Z*])/)
  for (const word of ['glow', 'run']) {
    expect(lit).toContain(`private ${word}(`)
    expect(parts.filter((part) => part.includes(`this.${word}(`)).map((part) => /^(?:private )?(\w+)/.exec(part)![1])).toEqual(['happen'])
    expect(callers(word).filter((call) => !call.startsWith('lit.ts'))).toEqual([])
  }
})

it('and only the picture passes on what it was told, which only comes from the list of what happened', () => {
  const all = callers('happen').filter((call) => !call.startsWith('lit.ts'))
  expect(all.filter((call) => call.startsWith('scene.ts'))).toEqual(['scene.ts: lit.happen('])
  for (const call of all) expect(call).toMatch(/^(scene|useBrain)\.ts/)
})
