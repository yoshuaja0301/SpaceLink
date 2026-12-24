import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blocksOf } from './blocks'
import { normal } from './ids'
import { readReview } from './reviewNote'
import { notesOf } from './testing/notes'

/** The cases the memory of the AI apps is tested with too (src/review.rs), so that both read and write the same `Review.md`. */
const TESTS = join(process.cwd(), 'crates/spacelink-memory/tests')
const shared = <T>(name: string): T => JSON.parse(readFileSync(join(TESTS, name), 'utf8')) as T

interface Line {
  why: string
  line: string
  entry: { id: string; ticked: boolean; by: string | null; verdict: string | null; why: string; links: string[] } | null
}

interface Filed {
  why: string
  before: string
  filings: { id: string; verdict: string; why: string; places: string }[]
  by: string
  after: string
  filed: string[]
}

describe('Review.md, as the memory server writes it', () => {
  it('has the same ids of pairs on both sides', () => {
    expect(shared('pair-ids.json')).toEqual(JSON.parse(readFileSync(join(process.cwd(), 'src/core/guardian/pair-ids.json'), 'utf8')))
  })

  it.each(shared<Line[]>('review/lines.json'))('reads a line: $why', ({ line, entry }) => {
    const [read] = readReview(line).entries
    const found = read && { id: read.id, ticked: read.isTicked, by: read.by, verdict: read.verdict, why: read.why, links: read.links }
    expect(found ?? null).toEqual(entry)
  })

  it.each(shared<Filed[]>('review/filed.json'))('reads what was filed: $why', ({ before, after, filings, by, filed }) => {
    const { entries, settled, fine } = readReview(after)
    expect(entries.length - readReview(before).entries.length).toBe(filed.length)
    for (const id of filed) {
      const { verdict, why, places } = filings.find((one) => one.id === id)!
      const entry = entries.find((one) => one.id === id)!
      expect(entry.by).toBe(by || 'An AI app')
      expect(entry.verdict).toBe(verdict === 'fine' ? null : verdict)
      expect(entry.why).toBe(why)
      expect(entry.links.map((link) => `[[${link}]]`).join(' ')).toBe(places)
      expect([settled.has(id), fine.has(id)]).toEqual([verdict === 'fine', verdict === 'fine'])
    }
  })

  // The id of a pair is made of its lines: one that is read another way is shown again though it was judged.
  it.each(shared<{ why: string; note: string; said: string[] }[]>('review/statements.json'))('has the same statements: $why', ({ note, said }) => {
    // The app takes the line ends of Windows for its own when it reads a note.
    const [one] = [...notesOf({ 'Memory/A.md': note.replaceAll('\r\n', '\n') }).values()]
    const found = blocksOf(one!)
      .filter(({ kind, settled }) => kind !== 'heading' && !settled)
      .flatMap((block) => (block.kind === 'item' || block.lines.length === 1 ? [block.text] : block.lines.every((line) => /: | = /.test(line)) ? block.lines : []))
    expect(found.map(normal)).toEqual(said.map(normal))
  })
})
