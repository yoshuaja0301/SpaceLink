import { ChangeSet, Text } from '@codemirror/state'

import { textChanges } from './textChanges'

const apply = (from: string, to: string): string =>
  ChangeSet.of(textChanges(from, to), from.length).apply(Text.of(from.split('\n'))).toString()

describe('textChanges', () => {
  it('leaves everything between two changes alone', () => {
    expect(textChanges('date: 1\n\nbody\nlast\n', 'date: 2\n\nbody\nlast\nmore\n')).toEqual([
      { from: 6, to: 7, insert: '2' },
      { from: 19, to: 19, insert: 'more\n' },
    ])
  })

  it('leaves the words between two changes in one line alone', () => {
    expect(textChanges('see [[Old]] and my words and [[Old]]', 'see [[New]] and my words and [[New]]')).toEqual([
      { from: 6, to: 9, insert: 'New' },
      { from: 31, to: 34, insert: 'New' },
    ])
  })

  it('never splits an emoji', () => {
    // The two differ only in their second half.
    expect(textChanges('a 😀 b', 'a 😁 b')).toEqual([{ from: 2, to: 4, insert: '😁' }])
  })

  it('turns any text into any other', () => {
    let seed = 7
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * below)
    }
    const pieces = ['a', 'b', ' ', '\n', '\n', 'word', '[[', ']]', '😀', '😁', 'é']
    const text = (): string => Array.from({ length: random(40) }, () => pieces[random(pieces.length)]).join('')
    for (let round = 0; round < 3000; round += 1) {
      const from = text()
      const to = random(4) === 0 ? text() : from.slice(0, random(from.length + 1)) + text() + from.slice(random(from.length + 1))
      expect(apply(from, to)).toBe(to)
    }
  })

  it('is quick about a long note rewritten from end to end', () => {
    const long = (word: string): string => Array.from({ length: 50_000 }, (_, i) => `${word} ${i}\n`).join('')
    const from = long('one')
    const to = long('two')
    const started = performance.now()
    expect(textChanges(from, to)).toHaveLength(1)
    expect(performance.now() - started).toBeLessThan(1500)
  })
})
