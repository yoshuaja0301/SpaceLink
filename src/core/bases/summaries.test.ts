import { describe, expect, it } from 'vitest'

import { SUMMARIES, summarize } from './summaries'
import type { Value } from './types'

const day = (date: number, time = false): Value => ({ t: 'date', at: new Date(2026, 0, date), time })

describe('the summaries every base has', () => {
  const numbers: Value[] = [2, 'unknown', 4, null, 4, 10]

  it.each([
    ['Average', 5],
    ['Min', 2],
    ['Max', 10],
    ['Sum', 20],
    ['Range', 8],
    ['Median', 4],
    ['Stddev', 3],
    ['Empty', 1],
    ['Filled', 5],
    ['Unique', 4],
  ])('%s passes over what is not of its kind', (name, gives) => {
    expect(summarize(name, numbers)).toBe(gives)
  })

  it('counts a text that is a number and nothing else, as `toFixed` gives', () => {
    const fixed: Value[] = ['6.25', '-1.25', 'unknown', '', '1e3', '0x10', 4]
    expect(summarize('Sum', fixed)).toBe(9)
    expect(summarize('Average', fixed)).toBe(3)
    expect(summarize('Range', fixed)).toBe(7.5)
    expect(summarize('Sum', ['a', '9'.repeat(400)])).toBeNull()
  })

  it('has the fifteen of the public help page, Range being two of them', () => {
    expect(SUMMARIES.flatMap((one) => one.kinds)).toHaveLength(15)
    for (const { name } of SUMMARIES) expect(summarize(name, [])).not.toBeUndefined()
    expect(summarize('Mean', [])).toBeUndefined()
    expect(summarize('constructor', [1])).toBeUndefined()
  })

  it('takes the middle of two for an even number of values', () => {
    expect(summarize('Median', [10, 1, 2, 3])).toBe(2.5)
  })

  it('works out dates', () => {
    const dates = [day(5), null, day(2), day(9)]
    expect(summarize('Earliest', dates)).toEqual(day(2))
    expect(summarize('Latest', dates)).toEqual(day(9))
    expect(summarize('Range', dates)).toEqual({ t: 'duration', ms: 7 * 86_400_000, months: 0 })
  })

  it('counts yes and no, and a missing value as neither', () => {
    expect(summarize('Checked', [true, false, null, true])).toBe(2)
    expect(summarize('Unchecked', [true, false, null, true])).toBe(1)
  })

  it('does not take 0 and no for empty', () => {
    expect(summarize('Empty', [0, false, '', null, { t: 'list', items: [] }])).toBe(3)
    expect(summarize('Filled', [0, false, '', null])).toBe(2)
  })

  it('tells the number 3 from the text 3', () => {
    expect(summarize('Unique', [3, '3', 3])).toBe(2)
  })

  it('has nothing to say of nothing, and no digits a computer made up', () => {
    for (const name of ['Average', 'Min', 'Max', 'Sum', 'Range', 'Median', 'Stddev', 'Earliest', 'Latest']) {
      expect(summarize(name, ['a', null])).toBeNull()
    }
    expect(summarize('Sum', [0.1, 0.2])).toBe(0.3)
  })

  it('takes a column of 200,000 values', () => {
    const many = Array.from({ length: 200_000 }, (_, i) => i)
    expect(summarize('Max', many)).toBe(199_999)
  })
})
