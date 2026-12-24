import { mergedText, mergeFile } from '../history/merge'
import { below, pick, randomFrom } from '../history/testing'
import { mergeReview } from './mergeReview'
import { NEW_REVIEW, dismiss, readReview, showAgain } from './reviewNote'

const id = (nth: number): string => `p-${String(nth).padStart(16, '0')}`
const filing = (nth: number, by = 'One', isTicked = false): string => `- [${isTicked ? 'x' : ' '}] 2026-12-24 (${by}): contradiction: Reason ${nth}. [[A${nth}]] [[B${nth}]] ^${id(nth)}`
const note = (...lines: string[]): string => `${NEW_REVIEW}\n## Found by AIs\n\n${lines.map((line) => `${line}\n`).join('')}`
/** What `mergeFile` makes of it, or null when it asks. */
const joined = (base: string, ours: string, theirs: string): string | null => {
  const merge = mergeFile('Memory/Review.md', base, ours, theirs)
  return merge.conflicts > 0 ? null : mergedText(merge)
}

describe('two changes to the review note', () => {
  it('keeps what both filed at the same place', () => {
    const base = note(filing(1))
    expect(joined(base, note(filing(1), filing(2)), note(filing(1), filing(3, 'Two')))).toBe(note(filing(1), filing(2), filing(3, 'Two')))
  })

  it('keeps what both filed when each would have made the note', () => {
    expect(joined('', note(filing(1)), note(filing(2, 'Two')))).toBe(note(filing(1), filing(2, 'Two')))
    const fine = `## Judged fine by AIs\n\n- [x] 2026-12-24 (Two) [[C]] [[D]] ^${id(9)}\n`
    expect(joined('', note(filing(1)), `${NEW_REVIEW}\n${fine}`)).toBe(`${note(filing(1))}\n${fine}`)
  })

  it('does not take back what the person settled in the meantime', () => {
    const settled = note(filing(1, 'One', true), filing(2, 'One', true))
    expect(joined('', settled, note(filing(1), filing(3)))).toBe(note(filing(1, 'One', true), filing(2, 'One', true), filing(3)))
    const again = joined('', settled, note(filing(1, 'Two')))!
    expect(readReview(again).settled).toEqual(new Set([id(1), id(2)]))
  })

  it('leaves what the person wrote, and the line ends', () => {
    const ours = `${note(filing(1)).replace('# Review\n', '# Review\n\nMine: ask Ben first.\n')}\nAnd this below.\n`.replaceAll('\n', '\r\n')
    const merged = joined('', ours, note(filing(2)))!
    expect(merged).toContain('Mine: ask Ben first.\r\n')
    expect(merged).toContain('And this below.\r\n')
    expect(merged.match(/(?<!\r)\n/)).toBeNull()
    expect(readReview(merged.replaceAll('\r\n', '\n')).entries.map((entry) => entry.id)).toEqual([id(1), id(2)])
  })

  it('takes one filing back and leaves the one after it', () => {
    const [before, after] = [note(filing(1)), note(filing(1), filing(2))]
    expect(joined(after, note(filing(1), filing(2), filing(3)), before)).toBe(note(filing(1), filing(3)))
    // The first one brought its section with it.
    expect(joined(before, after, NEW_REVIEW)).toBe(note(filing(2)))
  })

  it('asks when a finding that is to go was settled since, or another text was changed as well', () => {
    expect(joined(note(filing(1)), note(filing(1, 'One', true)), NEW_REVIEW)).toBeNull()
    expect(joined('', note(filing(1)), `${note(filing(2))}\nWords of an AI.\n`)).toBeNull()
    expect(joined(note(filing(1), 'Old words'), note(filing(1), 'Old words', filing(2)), note(filing(1), filing(3)))).toBeNull()
    expect(joined('', 'one\n', 'two\n')).toBeNull()
  })

  it('has every finding of both, whatever they did at once', () => {
    const random = randomFrom(20261224)
    for (let round = 0; round < 3_000; round += 1) {
      const start = Array.from({ length: below(random, 5) }, (_, nth) => filing(nth, 'One', random() < 0.4))
      const base = start.length === 0 && random() < 0.5 ? '' : note(...start)
      // The person settles and shows again; an AI app only adds.
      let ours = base === '' ? NEW_REVIEW : base
      for (let nth = below(random, 4); nth > 0; nth -= 1) {
        const which = id(below(random, 7))
        const edit = random() < 0.6 ? dismiss({ id: which, rule: 'outdated', text: '', places: [{ path: 'A.md', line: 1, quote: '' }], names: [] } as never, 0) : showAgain(which)
        const said = edit(ours)
        if (typeof said === 'string') ours = said
      }
      const mine = Array.from({ length: below(random, 3) }, (_, nth) => filing(10 + nth))
      const other = Array.from({ length: 1 + below(random, 3) }, (_, nth) => filing(pick(random, [10, 20]) + nth, pick(random, ['One', 'Two'])))
      const add = (text: string, lines: string[]): string => lines.reduce((all, line) => mergeReview('', all, `${NEW_REVIEW}\n## Found by AIs\n\n${line}\n`)!, text)
      ours = add(ours, mine)
      const theirs = add(base === '' ? NEW_REVIEW : base, other)
      const merged = mergeReview(base, ours, theirs)
      expect(merged).not.toBeNull()
      const [now, was, wanted] = [readReview(merged!), readReview(ours), readReview(theirs)]
      expect(new Set(now.entries.map((entry) => entry.id))).toEqual(new Set([...was.entries, ...wanted.entries].map((entry) => entry.id).filter((one) => was.entries.some((entry) => entry.id === one) || !readReview(base).entries.some((entry) => entry.id === one))))
      expect(now.settled).toEqual(was.settled)
      // Once more changes nothing.
      expect(mergeReview(base, merged!, theirs)).toBe(merged)
    }
  })

  it('is quick with thousands of findings', () => {
    const many = note(...Array.from({ length: 5_000 }, (_, nth) => filing(nth)))
    const began = performance.now()
    expect(joined(many, `${many}${filing(6_001)}\n`, `${many}${filing(6_002)}\n`)).toBe(`${many}${filing(6_001)}\n${filing(6_002)}\n`)
    expect(performance.now() - began).toBeLessThan(1_500)
  })
})
