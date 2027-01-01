/** A light that nothing caused would be a lie: there is one way in, and it takes what really happened. */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { expect, it } from 'vitest'

const here = join(process.cwd(), 'src/ui/brain')
const sources = readdirSync(here)
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.|^test/.test(name))
  .map((name) => ({ name, text: readFileSync(join(here, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '') }))

const callers = (word: string) => sources.flatMap(({ name, text }) => [...text.matchAll(new RegExp(`[\\w!?.]*\\.${word}\\(`, 'g'))].map(([call]) => `${name}: ${call}`))

const lit = sources.find(({ name }) => name === 'lit.ts')!.text
const parts = lit.split(/\n {2}(?=[a-zA-Z*])/)
/** The parts of it in which this is written. */
const where = (what: string) => parts.filter((part) => part.includes(what)).map((part) => /^(?:private )?(\w+)/.exec(part)![1])

it('nothing lights a neuron or sends a spark except what happened', () => {
  // Inside, only `happen` does it. A light that is on its way comes on when it is there: `advance` sees to that.
  for (const [word, by] of [['glow', ['happen']], ['run', ['happen']], ['shine', ['glow', 'advance']]] as const) {
    expect(lit).toContain(`private ${word}(`)
    expect(where(`this.${word}(`)).toEqual(by)
    expect(callers(word).filter((call) => !call.startsWith('lit.ts'))).toEqual([])
  }
})

it('nor does anything else get onto the way to being lit', () => {
  const ways = { later: ['run'], pulses: ['run'], rings: ['happen', 'advance'], threads: ['happen'] }
  for (const [list, by] of Object.entries(ways)) {
    expect(where(`this.${list}.push(`)).toEqual(by)
    // Else a list only becomes shorter, or goes over to the next network.
    for (const [, to] of lit.matchAll(new RegExp(`this\\.${list} = (.*)`, 'g'))) expect(to).toMatch(new RegExp(`^(\\[\\]$|(bring|both)\\(this\\.${list}\\)$|this\\.${list}\\.filter\\()`))
  }
  expect(where('this.lights.set(')).toEqual(['shine'])
  expect(where('this.said.set(')).toEqual(['glow'])
  // And what comes on there is only what was on its way.
  const advance = parts.find((part) => part.startsWith('advance('))!
  expect(advance).toMatch(/const due = this\.later\.filter\(/)
  expect(advance.match(/this\.shine\(|this\.rings\.push\(/g)).toEqual(['this.rings.push(', 'this.shine('])
  expect(/\n {4}for \(const [^\n]* of due\) \{\n[\s\S]*?\n {4}\}/.exec(advance)![0]).toMatch(/this\.rings\.push\([\s\S]*this\.shine\(/)
})

it('and only the picture passes on what it was told, which only comes from the list of what happened', () => {
  const all = callers('happen').filter((call) => !call.startsWith('lit.ts'))
  expect(all.filter((call) => call.startsWith('scene.ts'))).toEqual(['scene.ts: lit.happen('])
  for (const call of all) expect(call).toMatch(/^(scene|useBrain)\.ts/)
})
