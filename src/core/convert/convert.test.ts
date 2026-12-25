import { describe, expect, it } from 'vitest'

import { extractTags, parseNote } from '../markdown/parse'
import { renderInline, renderMarkdown } from '../markdown/render'
import type { RenderContext } from '../markdown/render'
import { convert, KINDS, longNames, mayHave } from './convert'
import type { Kind, Names } from './convert'

const NAMES: Names = longNames(['Zettel/202612240900 On walking.md', 'a/202612240901 One.md', 'b/202612240901 Two.md', '20261224.md', '20261224 Eve.md', 'Plan.md', '202612240902 a [b].md'])
const PLAIN = { currentPath: '', resolveLink: () => null, resolveAsset: () => null } as unknown as RenderContext
const all = new Set<Kind>(KINDS)
const to = (text: string, kinds: ReadonlySet<Kind> = all): string => convert(text, kinds, NAMES).text

describe('old properties', () => {
  it.each([
    ['alias: Frank', 'aliases:\n  - Frank'],
    ['alias: Frank, The boss', 'aliases:\n  - Frank\n  - The boss'],
    ['alias: [Frank, "a, b"]', 'aliases: [Frank, "a, b"]'],
    ['tag: work, home/day', 'tags:\n  - work\n  - home/day'],
    ['tag: work home', 'tags:\n  - work\n  - home'],
    ['tag: "#work"', 'tags:\n  - work'],
    ['cssclass: wide dark', 'cssclasses:\n  - wide\n  - dark'],
    ['cssclass:\n  - wide', 'cssclasses:\n  - wide'],
    // Nothing in it is nothing still.
    ['alias:', 'aliases:'],
  ])('%s', (from, is) => {
    const before = `---\nx: 1 # kept\n${from}\ny: 2\n---\nalias: text\n`
    const after = to(before)
    expect(after).toBe(`---\nx: 1 # kept\n${is}\ny: 2\n---\nalias: text\n`)
    for (const key of ['tags', 'aliases'] as const) expect(parseNote(after, 'n').frontmatter[key]).toEqual(parseNote(before, 'n').frontmatter[key])
  })
  it.each(['alias: a\naliases: [b]', 'alias:\n  - a: b', 'cssclass: {a: b}', 'nested:\n  alias: a'])('leaves what it cannot be sure of: %s', (block) =>
    expect(to(`---\n${block}\n---\nx\n`)).toBe(`---\n${block}\n---\nx\n`),
  )
})

describe('marks', () => {
  it.each([
    ['a ^^b c^^ d', 'a ==b c== d'],
    ['a ::b c::, d', 'a ==b c==, d'],
    ['^^see [[Plan|it]]^^', '==see [[Plan|it]]=='],
    ['^^a #[[b c]] d^^', '==a #b-c d=='],
    ['^^a ::b:: c^^', '==a ::b:: c=='],
    ['> - ::one:: and ::two::', '> - ==one== and ==two=='],
  ])('%s', (from, is) => {
    expect(to(from)).toBe(is)
    expect(renderInline(is.replace(/^> - /, ''))).toContain('<mark')
  })
  it.each([
    'std::string::npos', 'a::b:: c', 'due:: today and more:: x', ':: a ::', '^^ a ^^', '2^^3^^4', '^^a ==b== c^^', '==a ::b:: c==', '^^a\nb^^', '\\^^a^^', '| ::a | b:: |', ':::a:::', '::::',
    'x ::-::', '[[a ::b:: c]]', '[t](::b::)', '<a title="::b::">', 'https://x.org/ ::b', '%% ::b:: %%', '`::b::`', '$x ::b:: y$', '```\n::b::\n```', '    ::b::', '$$\n::b::\n$$', '<div>\n::b::\n</div>',
  ])('leaves %j', (text) => expect(to(text)).toBe(text))
})

describe('tags', () => {
  it.each([
    ['#[[work]] a', '#work a'],
    ['x #[[My long tag]].', 'x #My-long-tag.'],
    ['#two words# end', '#two-words end'],
    ['(#work/big plan#)', '(#work/big-plan)'],
  ])('%s', (from, is) => {
    expect(to(from)).toBe(is)
    expect(extractTags(is, 0)).toHaveLength(1)
  })
  it.each([
    // The link to a note that is there would be lost.
    'see #[[Plan]]', '#[[2024]]', '#[[a]]s', 'C#[[a]]', '#[[a|b]]', '#[[a#b]]', '#[[a.b]]', '# Title #', '## A b ##', '#one and #two', '#1 of a#', '[x](#a b#)', '#a  b#',
    '`#a b#`', 'a#b c#', '#one two three four five six#',
  ])('leaves %j', (text) => expect(to(text)).toBe(text))
})

describe('to-dos', () => {
  it.each([
    ['{{[[TODO]]}} buy', '- [ ] buy'],
    ['- {{[[TODO]]}} buy', '- [ ] buy'],
    ['  * {{TODO}} buy', '  * [ ] buy'],
    ['> 1. {{[[DONE]]}}buy', '> 1. [x] buy'],
    ['- {{[[DONE]]}}   ', '- [x] '],
  ])('%s', (from, is) => {
    expect(to(from)).toBe(is)
  })
  it.each(['buy {{[[TODO]]}}', '{{TODO}} a\n\n    code', '- [ ] {{[[TODO]]}} x', '{{title}}', '{{[[TODO}} x', '    {{[[TODO]]}} code', '```\n{{[[TODO]]}} x\n```'])('leaves %j', (text) => expect(to(text)).toBe(text))
})

describe('short links', () => {
  it.each([
    ['[[202612240900]]', '[[202612240900 On walking]]'],
    ['![[202612240900#A|b]]', '![[202612240900 On walking#A|b]]'],
    ['| [[202612240900\\|b]] |', '| [[202612240900 On walking\\|b]] |'],
  ])('%s', (from, is) => expect(to(from)).toBe(is))
  it.each([
    '[[202612240901]]', // two begin with it
    '[[20261224]]', // there is one of that very name
    '[[202612240902]]', // no link can hold that name
    '[[2026]]', '[[20261224090]]', '[[202612249999]]', '`[[202612240900]]`', '[x](202612240900)',
  ])('leaves %s', (text) => expect(to(text)).toBe(text))
})

const MIXED = '---\ntag: a b\n---\n# T\n\n{{[[TODO]]}} ^^x^^ #[[big tag]] #small tag# [[202612240900]]\n\n```js\n^^x^^ {{[[TODO]]}}\n```\n'

it('changes only what is asked for, and says what and where', () => {
  expect(to(MIXED, new Set(['marks']))).toBe(MIXED.replace('^^x^^ #', '==x== #'))
  expect(to(MIXED, new Set())).toBe(MIXED)
  expect(convert(MIXED, all, NAMES).found).toEqual([
    { kind: 'properties', line: 2, before: 'tag: a b', after: 'tags: a, b' },
    { kind: 'todo', line: 6, before: '{{[[TODO]]}} ^^x^^ #[[big tag]] #small tag# [[202612240900]]', after: '- [ ] ^^x^^ #[[big tag]] #small tag# [[202612240900]]' },
    { kind: 'marks', line: 6, before: '^^x^^', after: '==x==' },
    { kind: 'tags', line: 6, before: '#[[big tag]]', after: '#big-tag' },
    { kind: 'tags', line: 6, before: '#small tag#', after: '#small-tag' },
    { kind: 'names', line: 6, before: '[[202612240900]]', after: '[[202612240900 On walking]]' },
  ])
})

it('finds nothing the second time, whatever stands beside each other', () => {
  const parts = ['^^a^^', '::b c::', '#[[d e]]', '#f g#', '{{[[TODO]]}} ', '[[202612240900]]', '`^^h^^`', '$::i::$', '- ', '> ', '\n', '\n\n', ' ', '```\n', '%%', '#', '|', '==', '<b>', 'x', '    ', '1. ', '^^', '::', '#[[', ']]', '#', ' b ']
  let seed = 11
  const next = (max: number): number => (seed = (seed * 48271) % 2147483647) % max
  for (let round = 0; round < 1200; round += 1) {
    const text = Array.from({ length: 1 + next(12) }, () => parts[next(parts.length)]).join('')
    const once = to(text)
    expect(convert(once, all, NAMES).found, JSON.stringify([text, once])).toEqual([])
    // Code is the same to the letter.
    const code = (one: string): string[] => renderMarkdown(one, PLAIN).match(/<code[^>]*>[^]*?<\/code>/g) ?? []
    expect(code(once), JSON.stringify([text, once])).toEqual(code(text))
  }
}, 60_000)

it('looks closely only at notes that may have something', () => {
  expect(mayHave('# Plain\n\n[[Plan]] #tag and 2 + 2 = 4\n')).toBe(false)
  for (const text of ['^^a^^', '::a::', '#[[a]]', '#a b#', '{{TODO}}', '[[20261224]]', '---\nalias: x\n---\n']) expect(mayHave(text)).toBe(true)
})
