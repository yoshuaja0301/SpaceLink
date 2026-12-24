import { parseNote } from '../markdown/parse'
import type { Note } from '../../types'
import { blocksOf, plain, quoteOf } from './blocks'

const read = (content: string): string[] => {
  const note = { path: 'A.md', name: 'A', content, lineEnding: '\n', mtime: 0, parsed: parseNote(content, 'A.md') } as Note
  return blocksOf(note).map(({ line, kind, text, settled }) => `${line} ${kind}${settled ? ' settled' : ''}: ${text}`)
}

describe('blocksOf', () => {
  it('counts lines from the start of the note, properties included', () => {
    expect(read('---\na: 1\n---\n# Title\n\nOne\ntwo\n\n- three')).toEqual(['4 heading: Title', '6 text: One two', '9 item: three'])
  })

  it('leaves out code, quotes, tables and comments', () => {
    const text = '```\n- code\n```\n\n    - far in\n\n> said\n\n| a |\n| - |\n\n<!-- off\n- off\n-->\n%%\n- off\n%%\n- on'
    expect(read(text)).toEqual(['18 item: on'])
  })

  it('takes what stands below a ticked or struck item as settled', () => {
    expect(read('- [x] a\n  - b\n- ~~c~~\n  - d\n- [ ] e\n- f ~~g~~')).toEqual([
      '1 item settled: a', '2 item settled: b', '4 item settled: d', '5 item: e', '6 item: f',
    ])
  })

  it('reads an unclosed fence and an unclosed comment as an editor does', () => {
    expect(read('a\n\n<!-- b\n\nc')).toEqual(['1 text: a', '3 text: <!-- b', '5 text: c'])
    expect(read('a\n```\nb')).toEqual(['1 text: a'])
  })
})

it('shows a text without its marks', () => {
  expect(plain('**Port**: `80` in [[Home|the *house*]], [site](https://a.b) and snake_case')).toBe(
    'Port: 80 in the house, site and snake_case',
  )
})

it('cuts a quote between letters, not within one', () => {
  expect(quoteOf(`${'a'.repeat(299)}🚀`)).toBe(`${'a'.repeat(299)}…`)
})
