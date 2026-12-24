import { buildIndex } from '../graph/index'
import { memoryFolder } from '../tasks'
import { inspectNow } from './index'
import { dismiss, filed, NEW_REVIEW, readReview, reviewNote, showAgain } from './reviewNote'
import { NOW, notesOf } from './testing/notes'
import type { Finding } from './types'

const A = 'r-90ab3344cc1d2e5f'
const B = 'p-3f9a1c2b7d4e5061'
const C = 'p-77ab10cc90de1f02'
const finding = (id = A): Finding => ({
  id, rule: 'past-date', by: null, text: '', places: [{ path: 'Work/Offers.md', line: 3, quote: '' }],
})
const TEXT = `${NEW_REVIEW}
## Found by AIs

- [ ] 2026-12-23 (Claude): contradiction: Two servers: which one? [[Memory/Website]] [[Memory/Servers]] ^${B}

## Dismissed

- [x] 2026-12-23: past-date in [[Offers]] ^${A}

## Judged fine by AIs

- [x] 2026-12-23 (Claude) [[Memory/A]] [[Memory/B]] ^${C}
`

describe('readReview', () => {
  it('reads what was filed, dismissed and judged fine', () => {
    const { entries, settled, fine } = readReview(TEXT)
    expect(entries[0]).toEqual({
      id: B, line: 10, isTicked: false, by: 'Claude', verdict: 'contradiction', why: 'Two servers: which one?',
      links: ['Memory/Website', 'Memory/Servers'],
    })
    expect([...settled]).toEqual([A, C])
    expect([...fine]).toEqual([[C, 'Claude']])
  })

  it('counts only a checkbox with an id, whatever else is written there', () => {
    const text = `- ${A}\n- [ ] ^${A}x\n- [x] note ${A}\n[x] a ^${A}\n- [x] ^r-90AB3344CC1D2E5F\n  * [X] mine ^${B}  \n- [x] ^${C}`
    expect([...readReview(text).settled]).toEqual([B])
  })

  it('is not stopped by a note made to stop it', () => {
    const text = `- [x] ${'[[a]] '.repeat(200_000)}\n${`- [ ] outdated: ${'[['.repeat(700)} ^${A}\n`.repeat(2_000)}`
    const start = performance.now()
    readReview(text)
    expect(performance.now() - start).toBeLessThan(3_000)
  })

  it.each([['links', ' [[a]] '.repeat(690)], ['spaces', `x${' '.repeat(4_900)}`]])('is not stopped by entries full of %s', (_what, much) => {
    const text = `- [ ] outdated: ${much}z ^${A}\n`.repeat(1_000)
    const start = performance.now()
    expect(readReview(text).entries[0]!.why.endsWith('z')).toBe(true)
    expect(performance.now() - start).toBeLessThan(1_500)
  })
})

describe('dismiss', () => {
  it('writes the first line of a new note as the memory server would', () => {
    expect(dismiss(finding(), NOW)(NEW_REVIEW)).toBe(`${NEW_REVIEW}\n## Dismissed\n\n- [x] 2026-12-23: past-date in [[Work/Offers]] ^${A}\n`)
  })

  it('adds below the others and leaves the rest as it is', () => {
    const next = dismiss(finding('r-0000000000000001'), NOW)(TEXT) as string
    expect(next.replace('- [x] 2026-12-23: past-date in [[Work/Offers]] ^r-0000000000000001\n', '')).toBe(TEXT)
    expect(next.indexOf('0000000000000001')).toBeLessThan(next.indexOf('## Judged fine'))
  })

  it('ticks what an AI app filed', () => {
    expect(dismiss(finding(B), NOW)(TEXT)).toBe(TEXT.replace('- [ ] 2026', '- [x] 2026'))
  })

  it('changes nothing the second time', () => {
    expect(dismiss(finding(), NOW)(TEXT)).toBeNull()
  })

  it.each([
    ['CRLF', TEXT.replaceAll('\n', '\r\n')],
    ['no line end', TEXT.trimEnd()],
    ['an empty section at the end', '# Review\n\n## Dismissed'],
    ['an empty section above another', '## Dismissed\n## Other\n\ntext\n'],
    ['nothing at all', ''],
    ['mixed line ends', '# Review\r\n\n## Dismissed\n\r\n- [x] mine\r\n\n\n## Other'],
  ])('can be undone in a note with %s', (_name, text) => {
    const one = finding('r-0000000000000001')
    const next = dismiss(one, NOW)(text) as string
    expect(readReview(next.replaceAll('\r\n', '\n')).settled.has(one.id)).toBe(true)
    expect(text.split(/\r?\n/).filter((line) => line !== '' && !next.includes(line))).toEqual([])
    const back = showAgain(one.id)(next) as string
    expect(readReview(back).settled.has(one.id)).toBe(false)
    const written = (all: string): string[] => all.split(/\r?\n/).filter((line) => line !== '' && line !== '## Dismissed')
    expect(written(back)).toEqual(written(text))
  })

  it('writes one line whatever the note is called', () => {
    const places = [{ path: `Odd ]] ^${B} [x].md`, line: 1, quote: '' }]
    const next = dismiss({ ...finding(), places }, NOW)('') as string
    expect(readReview(next).entries.map(({ id }) => id)).toEqual([A])
  })
})

describe('showAgain', () => {
  it('unticks what an AI app judged, and takes the line of a person away', () => {
    expect(showAgain(C)(TEXT)).toBe(TEXT.replace('- [x] 2026-12-23 (Claude)', '- [ ] 2026-12-23 (Claude)'))
    expect(showAgain(A)(TEXT)).not.toContain(A)
    expect(showAgain('r-0000000000000001')(TEXT)).toBeNull()
  })
})

describe('the review note in the vault', () => {
  it('is not the review of a book', () => {
    const notes = notesOf({ 'Books/Dune.md': '---\ntype: review\n---\nGood.\n- [ ] read again' })
    expect(reviewNote(notes, '')).toBeNull()
  })

  it('is found where it was moved to', () => {
    const notes = notesOf({ 'Books/Dune.md': '---\ntype: review\n---\nGood.', 'AI/Checks.md': `---\ntype: review\n---\n- [x] ^${A} ^${A}` })
    expect(reviewNote(notes, 'Memory')?.path).toBe('AI/Checks.md')
  })

  it('names the notes an AI app meant, and says nothing when one of them is gone or hidden', () => {
    const notes = { 'Memory/Review.md': TEXT, 'Memory/Website.md': 'a', 'Memory/Servers.md': 'b' }
    const shown = (texts: Record<string, string>) => filed(readReview(TEXT), 'Memory/Review.md', buildIndex(notesOf(texts)))
    expect(shown(notes)).toMatchObject([
      { id: B, rule: 'contradiction', by: 'Claude', places: [{ path: 'Memory/Website.md' }, { path: 'Memory/Servers.md' }] },
    ])
    const { 'Memory/Servers.md': _gone, ...rest } = notes
    expect(shown(rest)).toEqual([])
  })
})

it('hides what was dismissed until it says something else', () => {
  const at = (day: string, review: string) => {
    const notes = notesOf({ 'Memory/Offers.md': `The offer is valid until ${day}.`, 'Memory/Review.md': review })
    return { ...inspectNow({ notes, index: buildIndex(notes), now: NOW }), folder: memoryFolder(notes) }
  }
  const [found] = at('2026-12-01', NEW_REVIEW).findings
  const settled = dismiss(found!, NOW)(NEW_REVIEW) as string
  expect(at('2026-12-01', settled).findings).toEqual([])
  expect(at('2026-12-02', settled).findings).toHaveLength(1)
  expect(at('2026-12-01', showAgain(found!.id)(settled) as string).findings).toHaveLength(1)
})
