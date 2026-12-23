/**
 * SpaceLink — the summaries under a column: the fourteen every base has.
 *
 * Values of the wrong kind are passed over, so one `unknown` among the prices
 * does not spoil their sum. With no value left there is nothing to say, except
 * for a count, which is then 0.
 */
import type { Value } from './types'
import { dateMinusDate, isEmpty, isKind, isNumeric, kindOf, textOf } from './values'

export type SummaryKind = 'any' | 'number' | 'date' | 'checkbox'

/** The names as the file has them, and what each works on. */
export const SUMMARIES: readonly { name: string; kinds: readonly SummaryKind[] }[] = [
  { name: 'Average', kinds: ['number'] },
  { name: 'Min', kinds: ['number'] },
  { name: 'Max', kinds: ['number'] },
  { name: 'Sum', kinds: ['number'] },
  { name: 'Range', kinds: ['number', 'date'] },
  { name: 'Median', kinds: ['number'] },
  { name: 'Stddev', kinds: ['number'] },
  { name: 'Earliest', kinds: ['date'] },
  { name: 'Latest', kinds: ['date'] },
  { name: 'Checked', kinds: ['checkbox'] },
  { name: 'Unchecked', kinds: ['checkbox'] },
  { name: 'Empty', kinds: ['any'] },
  { name: 'Filled', kinds: ['any'] },
  { name: 'Unique', kinds: ['any'] },
]

/** 0.1 and 0.2 make 0.3 here: the last digits a computer cannot keep are left off. */
const tidy = (value: number): number => Number(value.toPrecision(15))

const sum = (numbers: readonly number[]): number => numbers.reduce((total, one) => total + one, 0)
const lowest = (numbers: readonly number[]): number => numbers.reduce((a, b) => Math.min(a, b))
const highest = (numbers: readonly number[]): number => numbers.reduce((a, b) => Math.max(a, b))

function median(numbers: readonly number[]): number {
  const sorted = [...numbers].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** Of the whole, not of a sample: the notes shown are all there are. */
function deviation(numbers: readonly number[]): number {
  const mean = sum(numbers) / numbers.length
  return Math.sqrt(sum(numbers.map((one) => (one - mean) ** 2)) / numbers.length)
}

const NUMBERS: Readonly<Record<string, (numbers: readonly number[]) => number>> = {
  Average: (numbers) => sum(numbers) / numbers.length,
  Min: lowest,
  Max: highest,
  Sum: sum,
  Range: (numbers) => highest(numbers) - lowest(numbers),
  Median: median,
  Stddev: deviation,
}

/** One of `SUMMARIES` over the values of a column; undefined when there is none of that name. */
export function summarize(name: string, values: readonly Value[]): Value | undefined {
  const count = (test: (value: Value) => boolean): number => values.filter(test).length
  switch (name) {
    case 'Checked':
      return count((value) => value === true)
    case 'Unchecked':
      return count((value) => value === false)
    case 'Empty':
      return count(isEmpty)
    case 'Filled':
      return count((value) => !isEmpty(value))
    case 'Unique':
      // The number 3 and the text "3" look the same and are not.
      return new Set(values.filter((value) => !isEmpty(value)).map((value) => `${kindOf(value)} ${textOf(value)}`)).size
  }

  // A formula that ends in `toFixed(2)` gives texts, and those columns are the ones people sum up.
  const numbers = values
    .filter((value) => typeof value === 'number' || (typeof value === 'string' && isNumeric(value)))
    .map(Number)
    .filter(Number.isFinite)
  const compute = Object.hasOwn(NUMBERS, name) ? NUMBERS[name] : undefined
  if (compute && numbers.length > 0) return tidy(compute(numbers))
  if (compute && name !== 'Range') return null
  if (name !== 'Earliest' && name !== 'Latest' && name !== 'Range') return undefined

  const dates = values.filter((value) => isKind(value, 'date'))
  if (dates.length === 0) return null
  const earliest = dates.reduce((a, b) => (b.at < a.at ? b : a))
  const latest = dates.reduce((a, b) => (b.at > a.at ? b : a))
  if (name === 'Earliest') return earliest
  if (name === 'Latest') return latest
  return dateMinusDate(latest, earliest)
}
