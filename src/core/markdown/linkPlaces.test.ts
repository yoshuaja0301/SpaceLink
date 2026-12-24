/**
 * Which `[name]: address` is a definition. The importer reads them by rules of its own
 * (`crates/spacelink-import/src/blocks.rs`), and `definition-cases.json` holds both to
 * the same answers. `DEFINITION_CASES=<file>` writes many more of them for it, made up at random.
 */
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import cases from './definition-cases.json'
import { plainAddress } from '../graph/paths'
import { linkPlaces } from './linkPlaces'
import { renderMarkdown } from './render'

const found = (text: string): string[] =>
  linkPlaces(text).flatMap(({ start, end, way }) => (way === 'url' ? [text.slice(start, end)] : []))

describe('a definition', () => {
  it.each(cases.map((one) => [one.text, one.found] as const))('%j', (text, wanted) => {
    expect(found(text)).toEqual(wanted)
  })
})

let seed = 5
const below = (count: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % count
}
const pick = <T,>(from: readonly T[]): T => from[below(from.length)]!

const BEFORE = ['', '', '', '', '', ' ', '   ', '    ', '\t', '> ', '>', '> > ', '>\t', '- ', '  ', '1. ', '2. ', '10) ', '-   ', '-\t', '- > ', '> - ', '* ', '-     ']
const WORDS = [
  'text', 'text', '', '', '', '# Head', '---', '===', '```', '~~~', '$$', '$$ x $$', '<div>', '</div>', '<b>', '<b>x</b>', '<!-- c', '-->', '<pre>', '</pre>',
  '[^1]: foot', '| a | b |', '| - | - |', 'a | b', '-|-', '***', '%%', '%% c %%', '"t"', "'t'", '(t)', '"t', 't"', '"" x', 'f.md', '<f g.md>', '-', '1.', '\\', '<?', '?>', '<x a="b">', '`', '    code',
]

/** A line with a definition, or what only looks like one, under a name of its own. */
function defined(nth: number): string {
  const name = pick([`L${nth}`, `L${nth}`, `L${nth}`, `L${nth} b`, `L${nth}\\]`, `^L${nth}`, `L${nth}\nb`, ' ', `[L${nth}]`])
  const address = pick(['f.md', 'f.md', 'a/f.md', '<f g.md>', '<f.md', 'f(1).md', 'f(1.md', 'f\\ g.md', '<>', '', 'javascript:x', 'https://a.b/c', '%%c%%f.md', 'f g', '`f`'])
  return `[${name}]:${pick([' ', ' ', '', '  ', '\n', '\n  ', '\t'])}${address}${pick(['', '', '', '', ' ', ' "t"', " 't' ", ' (t)', ' "t" x', ' "t', '\n"t"', '\n"t\nu"', '\n"t" x', ' words', ' ""', '\n"" x'])}`
}

const made = (): string =>
  Array.from({ length: 1 + below(8) }, (_, nth) => {
    const text = below(3) === 0 ? defined(nth) : below(4) === 0 ? pick(WORDS) + pick(WORDS) : pick(WORDS)
    return (pick(BEFORE) + text).split('\n').join(`\n${pick(['', '', pick(BEFORE)])}`)
  }).join(pick(['\n', '\n', '\n', '\r\n', '\n\n']))

describe('any text', () => {
  it('has the definitions that the reading view makes links of', () => {
    const all: { text: string; found: string[] }[] = []
    const wrong: unknown[] = []
    let count = 0
    for (let round = 0; round < Number(process.env.DEFINITION_ROUNDS ?? 2000); round += 1) {
      const text = made()
      // Those would be the properties of the note.
      if (text.startsWith('---')) continue
      const places = found(text)
      all.push({ text, found: places })
      count += places.length
      // Shown as a piece of that text, a link by its name leads where its definition says.
      // `-->` in an address is taken out of the page, and `[[L1]]` is the link meant.
      if (/%%|\[\[/.test(text) || places.some((place) => place.includes('-->'))) continue
      const names = [...new Set(text.match(/L\d+/g) ?? [])].flatMap((name) => [name, `${name} b`, `${name}\\]`])
      const shown = names.flatMap((name) => {
        const html = renderMarkdown(`[${name}]`, { currentPath: 'A.md', resolveLink: () => null, whole: text })
        const to = /<a [^>]*?data-href="([^"]*)"/.exec(html)?.[1] ?? ''
        return to === '' ? [] : [plainAddress(to.replaceAll('&quot;', '"').replaceAll('&#39;', "'"))]
      })
      const is = places.map(plainAddress).sort()
      if (is.join('\n') !== shown.sort().join('\n')) wrong.push({ text, is, shown })
    }
    if (process.env.DEFINITION_CASES) writeFileSync(process.env.DEFINITION_CASES, JSON.stringify(all))
    expect(wrong).toEqual([])
    expect(count).toBeGreaterThan(200)
  })
})
