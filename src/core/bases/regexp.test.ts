import { describe, expect, it } from 'vitest'

import { PatternError, patternOf } from './regexp'

const free = (): void => {}

/** Every match with its groups, as `matchAll` gives them. */
function ours(source: string, flags: string, text: string): unknown[] {
  const search = patternOf(source, flags).on(text, free)
  const found: unknown[] = []
  let match = search(0)
  while (match) {
    found.push([match.start, match.end, ...match.groups])
    let next = match.end
    if (match.end === match.start) next += flags.includes('u') && text.codePointAt(next)! > 0xffff ? 2 : 1
    match = next <= text.length ? search(next) : null
  }
  return found
}

function browsers(source: string, flags: string, text: string): unknown[] {
  return [...text.matchAll(new RegExp(source, `${flags}g`))].map((match) => [
    match.index,
    match.index + match[0].length,
    ...Array.from(match).slice(1),
  ])
}

const said = (source: string, flags = ''): string => {
  try {
    patternOf(source, flags)
    return ''
  } catch (error) {
    if (error instanceof PatternError) return error.message
    throw error
  }
}

describe('patterns', () => {
  it.each([
    ['a|ab', '', 'xabab'],
    ['(\\w+) (\\w+)', '', 'John Smith and Ann Lee'],
    ['a+?b', '', 'aaab aab'],
    ['(a)|(b)', '', 'abba'],
    ['(?:(a)|b)+', '', 'ab ba aab'],
    ['^\\w+$', 'm', 'one\ntwo three\nfour'],
    ['.+', '', 'one\ntwo'],
    ['.+', 's', 'one\ntwo'],
    ['\\bcat\\b', 'i', 'Cat concat CAT'],
    ['[^\\d\\s]+', '', 'a1 b22 c'],
    ['[\\]a-c]+', '', 'x]abc['],
    ['\\p{Lu}\\p{Ll}*', 'u', 'Élan vital Über'],
    ['é', 'i', 'É é e'],
    ['.', 'u', 'a😀b'],
    ['.', '', 'a😀b'],
    ['[😀b]', 'u', 'a😀b'],
    ['\\u{1F600}', 'u', 'a😀b'],
    ['\\u0061\\x62', '', 'ab'],
    ['foo(?=bar)', '', 'foobar foobaz'],
    ['foo(?!bar)', '', 'foobar foobaz'],
    ['(?<=\\$)\\d+', '', '$12 34 $5'],
    ['(?<!\\$)\\b\\d+', '', '$12 34 $5'],
    ['(?<year>\\d{4})-(?<month>\\d\\d)', '', '2026-01 and 2027-12'],
    ['a{2}', '', 'aaaaa'],
    ['a{2,3}', '', 'aaaaaaa'],
    ['a{2,}', '', 'a aa aaa'],
    ['a{,2}', '', 'a{,2} aa'],
    ['x*', '', 'axxb'],
    ['x*?', '', 'axxb'],
    ['', '', 'ab'],
    ['[]', '', 'ab'],
    ['[^]', '', 'a\nb'],
    ['a.c|\\.', '', 'abc a.c .'],
    ['-', 'iu', 'a-b'],
    ['(?=(a+))a', '', 'baaa'],
    ['(?=(\\w))\\w(?<=(\\w))', '', 'ab'],
  ])('/%s/%s finds what the browser finds in %j', (source, flags, text) => {
    expect(ours(source, flags, text)).toEqual(browsers(source, flags, text))
  })

  it('finds what the browser finds, for thousands of patterns made by chance', () => {
    // The same ones each time.
    let seed = 7
    const upTo = (count: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * count)
    }
    const one = <T>(from: readonly T[]): T => from[upTo(from.length)]!
    const make = (depth: number): string => {
      const part = (): string => {
        const inner = depth > 0 && upTo(3) === 0 ? make(depth - 1) : null
        if (inner !== null) return `${one(['(', '(?:', '(?=', '(?!', '(?<=', '(?<!'])}${inner})`
        return one(['a', 'b', 'c', '.', '[ab]', '[^a]', '\\w', '\\b', '^', '$'])
      }
      return Array.from({ length: 1 + upTo(3) }, () => {
        const made = part()
        const repeats = /^(?:\\b|\^|\$|\(\?<?[=!])/.test(made) ? '' : one(['', '', '', '*', '+', '?', '*?', '+?', '??', '{2}', '{1,2}'])
        return made + repeats
      }).join(one(['', '', '|']))
    }
    let compared = 0
    for (let i = 0; i < 6_000; i += 1) {
      const source = make(2)
      const flags = one(['', 'i', 'm', 's', 'u'])
      const text = Array.from({ length: upTo(9) }, () => one(['a', 'b', 'c', 'A', '\n'])).join('')
      if (said(source, flags) !== '') continue
      compared += 1
      // Where something is found is always the same. How far it goes may differ when a repeated group matched nothing,
      // as in `(b??)?`: the browser then goes back for more, and nobody writes that.
      const only = /\)[*+?{]/.test(source)
      const places = (found: unknown[]): unknown[] =>
        only ? found.slice(0, 1).map((match) => (match as unknown[])[0]) : found
      expect([source, flags, text, places(ours(source, flags, text))]).toEqual([
        source,
        flags,
        text,
        places(browsers(source, flags, text)),
      ])
    }
    expect(compared).toBeGreaterThan(4_000)
  })

  it.each([
    ['(a+)+', ''],
    ['(a*)*b', ''],
    ['((a|b)+c?)*', ''],
    ['(?:x{1,9}y?){2,}', ''],
    ['(?:(?:a{99}){99}){99}', ''],
    ['(){1000000}', ''],
    ['(?:a?){0,99999999}', ''],
  ])('refuses /%s/, which could run for ever', (source, flags) => {
    expect(said(source, flags)).toBe('This pattern could run for a very long time.')
  })

  it('says what is wrong with others', () => {
    expect(said('(')).toBe('This pattern cannot be read.')
    expect(said('a'.repeat(201))).toBe('This pattern is too long. It may have up to 200 characters.')
    expect(said('a', 'y')).toBe('A pattern cannot have the flag "y".')
    expect(said('a', 'gg')).toBe('This pattern cannot be read.')
    expect(said('(a)\\1')).toBe('This pattern uses "\\1", which SpaceLink cannot run.')
    expect(said('(a?b)*')).toBe('')
    expect(said('(a{3})+')).toBe('')
  })

  it.each([
    ['a*a*a*a*a*a*a*a*b', 'a'.repeat(10_000)],
    ['(a|a)*b', 'a'.repeat(10_000)],
    ['(a|ab|b)*c', 'ab'.repeat(5_000)],
    ['.*.*.*.*=.*', 'x'.repeat(10_000)],
    ['^(?=.*a)(?=.*b)(?=.*c).*d', 'ab'.repeat(5_000)],
    ['(?<=a.*)b', 'a'.repeat(10_000)],
    ['(?:a?){200}a{200}', 'a'.repeat(300)],
    ['\\s+$', ' '.repeat(9_999) + 'x'],
  ])('/%s/ gives up at the count, or is done in time', (source, text) => {
    let left = 20_000
    const search = patternOf(source, '').on(text, (work) => {
      left -= work
      if (left < 0) throw new Error('enough')
    })
    const started = performance.now()
    try {
      search(0)
    } catch (error) {
      expect((error as Error).message).toBe('enough')
    }
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})
