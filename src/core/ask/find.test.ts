import { describe, expect, it } from 'vitest'

import type { Found, Note, NotePath } from '../../types'
import { buildIndex } from '../graph'
import { inspectNow, type Finding, type Place, type Report } from '../guardian'
import { parseNote } from '../markdown/parse'
import { bestOf, dayOf, findPassages, MOST_OF_A_NOTE, MOST_PASSAGES, searchedFor, searchesFor, type FindInput } from './find'
import { alike, fold, wordsOf } from './words'

const NOW = Date.UTC(2026, 11, 27)
const DAY = 86_400_000

function noteOf(path: NotePath, content: string, mtime = NOW - 90 * DAY): Note {
  return { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime, parsed: parseNote(content, path) }
}
/** The same numbers every time, from 0 up to 1. */
function dice(seed: number): () => number {
  let state = seed
  return () => (state = (state * 48271) % 2147483647) / 2147483647
}
const vaultOf = (texts: Record<NotePath, string>): Map<NotePath, Note> => new Map(Object.entries(texts).map(([path, text]) => [path, noteOf(path, text)]))

function find(question: string, notes: Map<NotePath, Note> | Record<NotePath, string>, more: Partial<FindInput> = {}): Found {
  const vault = notes instanceof Map ? notes : vaultOf(notes)
  const steps = findPassages({ question, notes: vault, index: buildIndex(vault), now: NOW, ...more })
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
const pathsOf = ({ passages }: Found): NotePath[] => passages.map(({ path }) => path)

describe('finding passages by words', () => {
  it('finds the section that answers, with where it is', () => {
    const found = find('why did we choose Rust?', {
      'Projects/Decisions.md': '# Decisions\n\n## Colours\n\nDark green.\n\n## Language of the server\n\nWe chose Rust on 12 March 2025.\nGo was second.\n',
      'Garden.md': 'Tomatoes need sun.',
    })
    expect(found.passages).toEqual([
      {
        path: 'Projects/Decisions.md', from: 9, to: 10, headings: ['Decisions', 'Language of the server'],
        text: 'We chose Rust on 12 March 2025.\nGo was second.', day: '2026-09-28', score: expect.any(Number), as: 'match',
      },
    ])
    expect(found).toMatchObject({ close: true, looked: 2, replaced: [], disagree: [] })
  })

  it('finds a word with its endings, without its accents and in the name of the note', () => {
    const notes = { 'Kopi.md': 'Kopinya disimpan di rak.', 'Café.md': 'Open until nine.', 'Lain.md': 'Tidak ada.' }
    expect(pathsOf(find('di mana saya simpan kopi?', notes))).toEqual(['Kopi.md'])
    expect(pathsOf(find('is the cafe open?', notes))).toEqual(['Café.md'])
  })

  it('finds a word that stands with a hyphen in the note and without one in the question, and the other way round', () => {
    expect(pathsOf(find('wifi', { 'A.md': 'The wi-fi is slow.' }))).toEqual(['A.md'])
    expect(pathsOf(find('wi-fi', { 'A.md': 'The wifi is slow.' }))).toEqual(['A.md'])
  })

  it('finds a word by a part of it and a number only as it is', () => {
    expect(pathsOf(find('sepakat', { 'A.md': 'Kesepakatan kita.', 'B.md': 'Nothing.' }))).toEqual(['A.md'])
    expect(pathsOf(find('2026', { 'A.md': 'In 20261 no.', 'B.md': 'In 2026 yes.' }))).toEqual(['B.md'])
    expect(pathsOf(find('chatgpt', { 'A.md': 'We tried GPT.' }))).toEqual(['A.md'])
  })

  it('finds every word the ranking knows, whatever the first look goes by', () => {
    const next = dice(7)
    const letters = 'abcé1'
    const word = (): string => Array.from({ length: 1 + Math.floor(next() * 11) }, () => letters[Math.floor(next() * next() * letters.length)]).join('')
    let both = 0
    const pairs = [['perpanjangan', 'panjang'], ['disimpan', 'simpan'], ['international', 'internation'], ['kopi', 'kopinya'], ['東京', '東京都'], ['chatgpt', 'gpt']]
    for (let nth = 0; nth < 6_000; nth += 1) {
      const [asked = word(), known] = pairs[nth] ?? []
      // Every other one is made of the first, or hardly any would be alike.
      const part = nth % 2 ? asked.slice(Math.floor(next() * 3), 3 + Math.floor(next() * 9)) : ''
      const written = known ?? part + (part === '' || next() < 0.5 ? word() : '')
      // As a word in between, so that nothing else can answer.
      const isAlike = wordsOf(written).some((one) => alike(fold(asked), one) > 0)
      both += Number(isAlike)
      if (isAlike !== find(asked, { 'X.md': `zzz ${written} zzz` }).passages.length > 0) throw new Error(`${asked} and ${written}: ${isAlike}`)
    }
    expect(both).toBeGreaterThan(500)
  })

  it('finds a note whose name is made of common words when the question names it', () => {
    const notes = { 'To do.md': 'Call the bank.', 'Other.md': 'Nothing.' }
    expect(pathsOf(find('what is on my to do list?', notes))).toEqual(['To do.md'])
    expect(pathsOf(find('what do we do to the list?', notes))).toEqual([])
  })

  it('gives nothing for a question without words, and says so', () => {
    expect(find('???', { 'A.md': 'Something.' })).toMatchObject({ passages: [], close: false, looked: 1 })
    expect(find('zebra', { 'A.md': 'Something.' })).toMatchObject({ passages: [], close: false })
    expect(find('zebra', {})).toMatchObject({ passages: [], close: false, looked: 0 })
  })

  it('puts what covers all of the question first', () => {
    const notes = { 'A.md': 'server server server server server', 'B.md': 'The server is hosted in Jakarta.', 'C.md': 'Something else.' }
    expect(pathsOf(find('where is the server hosted?', notes))[0]).toBe('B.md')
  })

  it('puts the newer of two that say the same first', () => {
    const notes = new Map([
      ['Old.md', noteOf('Old.md', 'The port is 80.', NOW - 400 * DAY)],
      ['New.md', noteOf('New.md', 'The port is 81.', NOW - DAY)],
      ['Z.md', noteOf('Z.md', 'Nothing.')],
    ])
    expect(pathsOf(find('which port?', notes))).toEqual(['New.md', 'Old.md'])
  })

  it(`gives at most ${MOST_OF_A_NOTE} of a note and ${MOST_PASSAGES} in all, the best first`, () => {
    const texts: Record<NotePath, string> = {}
    for (let nth = 0; nth < 20; nth += 1) texts[`N${nth}.md`] = Array.from({ length: 6 }, (_, at) => `## Part ${at}\n\nThe price of apples ${nth}.`).join('\n\n')
    const { passages } = find('price of apples', texts)
    expect(passages).toHaveLength(MOST_PASSAGES)
    for (const path of new Set(passages.map((one) => one.path))) expect(passages.filter((one) => one.path === path).length).toBeLessThanOrEqual(MOST_OF_A_NOTE)
    expect(passages.map(({ score }) => score)).toEqual(passages.map(({ score }) => score).sort((a, b) => b - a))
  })

  it('finds a word in the middle of a very long note, and one across the place where it is looked through in parts', () => {
    const filler = 'lorem ipsum dolor sit amet '.repeat(20_000)
    for (const before of [39_997, 199_997, 200_000]) {
      expect(pathsOf(find('zebra', { 'Long.md': `${filler.slice(0, before)} zebra ${filler}` }))).toEqual(['Long.md'])
    }
  })
})

describe('looking through much', () => {
  /** What is found, and for each step how many notes it went on to. */
  function steppedThrough(notes: Map<NotePath, Note>, question: string): { found: Found; begun: number[] } {
    const index = buildIndex(notes)
    let count = 0
    const counted = new Map(notes)
    counted.values = function* () {
      for (const note of notes.values()) {
        count += 1
        yield note
      }
      return undefined
    } as typeof counted.values
    const steps = findPassages({ question, notes: counted, index, now: NOW })
    const begun: number[] = []
    for (;;) {
      const before = count
      const step = steps.next()
      begun.push(count - before)
      if (step.done) return { found: step.value, begun }
    }
  }

  it('lets the page draw after every note of ten thousand', () => {
    const notes = new Map<NotePath, Note>()
    for (let nth = 0; nth < 10_000; nth += 1) {
      const path = `Folder ${nth % 50}/Note ${nth}.md`
      notes.set(path, noteOf(path, nth === 7_000 ? '# Hosting\n\nThe server is hosted in Jakarta.' : `# Note ${nth}\n\nThe server and a word about ${nth}.`))
    }
    const { found, begun } = steppedThrough(notes, 'where is the server hosted?')
    expect(found.looked).toBe(10_000)
    expect(found.passages[0]!.path).toBe('Folder 0/Note 7000.md')
    expect(begun.reduce((sum, one) => sum + one, 0)).toBe(10_000)
    expect(Math.max(...begun)).toBe(1)
  }, 60_000)

  it('lets it draw in the middle of a note as long as a book, however that is written', () => {
    const line = 'The server is hosted in Jakarta, and here is more about it. '
    const long = 1_200_000 / line.length
    for (const text of [`${line}\n`.repeat(long), line.repeat(long), `## Part\n\n${line}\n\n`.repeat(long)]) {
      const { begun } = steppedThrough(vaultOf({ 'Book.md': text }), 'where is the server hosted?')
      expect(begun.length).toBeGreaterThan(25)
    }
  }, 60_000)
})

describe('which notes are looked through', () => {
  const texts = {
    'Work/Plan.md': 'The budget is 90 juta.',
    'Workshop/Plan.md': 'The budget is 80 juta.',
    'Answers/Budget.md': '---\ntype: answer\n---\n# What is the budget?\n\nThe budget is 70 juta.',
    'Memory/Review.md': '# Review\n\n- The budget: two notes disagree.',
    'Templates/Budget.md': 'The budget is {{amount}}.',
    'Vorlagen/Budget.md': 'The budget is {{amount}}.',
  }

  it('leaves out saved answers, templates and what only quotes other notes', () => {
    const found = find('what is the budget?', texts, { templates: 'Vorlagen' })
    expect(pathsOf(found).sort()).toEqual(['Work/Plan.md', 'Workshop/Plan.md'])
    expect(found.looked).toBe(2)
  })

  it('keeps a note that is only named after templates', () => {
    expect(pathsOf(find('budget', { 'Ideas/Budget template.md': 'The budget has four columns.' }))).toEqual(['Ideas/Budget template.md'])
  })

  it('stays in the folder', () => {
    const found = find('what is the budget?', texts, { folder: 'Work' })
    expect(pathsOf(found)).toEqual(['Work/Plan.md'])
    expect(found.looked).toBe(1)
  })
})

describe('a question that goes on from another one', () => {
  it('is found together with it when it says too little itself', () => {
    const notes = { 'A.md': 'The launch of Nusa is on 1 August.', 'B.md': 'Lunch at noon.' }
    expect(pathsOf(find('and when?', notes))).toEqual([])
    expect(pathsOf(find('and when?', notes, { before: 'what about the launch of Nusa?' }))[0]).toBe('A.md')
  })

  it('stands for itself when it has three words of its own', () => {
    expect(searchedFor('and when?', 'the launch of Nusa')).toBe('and when?\nthe launch of Nusa')
    expect(searchedFor('dan kapan?', 'peluncuran Nusa')).toBe('dan kapan?\npeluncuran Nusa')
    expect(searchedFor('who fixed the leaking roof?', 'the launch of Nusa')).toBe('who fixed the leaking roof?')
    expect(searchedFor('and when?')).toBe('and when?')
  })

  it('is found by its own words when it is short and about something else', () => {
    const notes = {
      'Router.md': 'The wifi password is on the back of the router.',
      'Nusa.md': 'We chose Rust for the server of the shop, because the program is small.',
      'Shop.md': 'Every branch opens at nine.',
      'Atlas.md': 'The old program was slow in Makassar.',
    }
    const before = 'why did we choose Rust for the server of the shop when the old program in Makassar was slow?'
    const alone = find('wifi password?', notes)
    expect(pathsOf(alone)[0]).toBe('Router.md')
    const after = find('wifi password?', notes, { before })
    expect(pathsOf(after)).toContain('Router.md')
    expect(after.close).toBe(true)
    // With search by meaning more of the words have to be there, and they are those of the question itself.
    expect(find('wifi password?', notes, { before, meaning: [{ path: 'Shop.md', score: 0.1 }] }).close).toBe(true)
  })

  it('is looked for by its meaning both alone and with the one before it, and the better of the two counts', () => {
    expect(searchesFor('wifi password?', 'why Rust?')).toEqual(['wifi password?', 'wifi password?\nwhy Rust?'])
    expect(searchesFor('and when?', 'why Rust?')).toEqual(['and when?\nwhy Rust?'])
    expect(searchesFor('who fixed the leaking roof?', 'why Rust?')).toEqual(['who fixed the leaking roof?'])
    expect(searchesFor('wifi password?')).toEqual(['wifi password?'])
    const [a, b, c] = [{ path: 'A.md', score: 0.5, line: 1 }, { path: 'A.md', score: 0.7, line: 9 }, { path: 'B.md', score: 0.6 }]
    expect(bestOf([[a], [c, b]])).toEqual([b, c])
    expect(bestOf([])).toEqual([])
  })
})

describe('finding with search by meaning', () => {
  const notes = {
    'Car.md': '# Car\n\n## Tyres\n\nNew in May.\n\n## Garage\n\nBengkel Jaya, open on Saturday.\n',
    'Trip.md': 'The car broke down near Bandung.',
  }

  it('finds what has none of the words, at the line it is told', () => {
    const { passages, close } = find('who repairs my vehicle?', notes, { meaning: [{ path: 'Car.md', score: 0.6, line: 9 }] })
    expect(passages).toMatchObject([{ path: 'Car.md', from: 9, to: 9, headings: ['Car', 'Garage'], score: 0.6 }])
    expect(close).toBe(true)
  })

  it('takes the section below for a line that is a heading', () => {
    expect(find('vehicle', notes, { meaning: [{ path: 'Car.md', score: 0.6, line: 7 }] }).passages).toMatchObject([{ from: 9 }])
  })

  it('adds a little for the words, and gives the other passages of the note less', () => {
    const { passages } = find('garage', notes, { meaning: [{ path: 'Car.md', score: 0.5, line: 5 }, { path: 'Trip.md', score: 0.49, line: 1 }] })
    expect(passages.map(({ path, from }) => [path, from])).toEqual([['Car.md', 5], ['Trip.md', 1], ['Car.md', 9]].sort((a, b) => scoreOf(b) - scoreOf(a)))
    function scoreOf([path, from]: (string | number)[]): number {
      return passages.find((one) => one.path === path && one.from === from)!.score
    }
    expect(scoreOf(['Car.md', 5])).toBe(0.5)
    expect(scoreOf(['Car.md', 9])).toBeGreaterThan(0.45)
    expect(scoreOf(['Car.md', 9])).toBeLessThan(0.55)
  })

  it('does not go by the line of another version of the note', () => {
    const meaning = [{ path: 'Car.md', score: 0.6, line: 9, hash: 'old' }]
    const [first] = find('vehicle', notes, { meaning, holds: () => false }).passages
    expect(first).toMatchObject({ path: 'Car.md', from: 5 })
    expect(first!.score).toBeCloseTo(0.55)
    // A word tells which passage it is.
    expect(find('garage', notes, { meaning, holds: () => false }).passages[0]).toMatchObject({ from: 9 })
    expect(find('vehicle', notes, { meaning, holds: (text, hash) => text === notes['Car.md'] && hash === 'old' }).passages).toMatchObject([{ from: 9, score: 0.6 }])
  })

  it('does not find a note that is gone, or one that is left out', () => {
    const meaning = [{ path: 'Gone.md', score: 0.9, line: 1 }, { path: 'Templates/T.md', score: 0.9, line: 1 }]
    expect(find('vehicle', { ...notes, 'Templates/T.md': 'x' }, { meaning })).toMatchObject({ passages: [], close: false })
  })

  it('says that nothing comes close when neither the meaning nor the words do', () => {
    const near = (question: string, score: number): boolean => find(question, notes, { meaning: [{ path: 'Car.md', score, line: 5 }] }).close
    expect(near('how to tune a piano', 0.15)).toBe(false)
    // A question in other words than the note has: why the bread was so heavy, and there it says what made it dense.
    expect(near('how to tune a piano', 0.22)).toBe(true)
    expect(near('garage', 0.1)).toBe(true)
  })
})

describe('what goes with what was found', () => {
  it('gives the last places to notes that are linked with the best ones', () => {
    const texts: Record<NotePath, string> = {
      'Best.md': 'Hosting of the Nusa server. See [[Beside]].',
      'Beside.md': `${'A long story about many other things, and none of it matters here. '.repeat(12)} The hosting is paid in June.`,
      'Behind.md': `[[Best]] ${'Again a long story about many other things that say nothing here. '.repeat(12)} Hosting.`,
      'No word.md': '[[Best]]',
    }
    for (let nth = 0; nth < 14; nth += 1) texts[`Other ${nth}.md`] = 'Hosting of the server.'
    const { passages } = find('hosting of the Nusa server', texts)
    expect(passages).toHaveLength(MOST_PASSAGES)
    expect(passages.slice(-2).map(({ path, as }) => [path, as]).sort()).toEqual([['Behind.md', 'linked'], ['Beside.md', 'linked']])
    expect(passages.slice(0, -2).every(({ as }) => as === 'match')).toBe(true)
  })

  const FACTS = {
    'Memory/Website.md': '# Website\n\n## Then\n\n- 2026-02-11 (Claude): Port: 8080\n\n## Now\n\n- 2026-06-30 (Claude): Port: 9090\n',
    'Plan.md': '# Plan\n\nThe launch is in May.\n',
    'Notes/Call.md': '# Call\n\nWe start in August.\n',
  }
  const reportOf = (...findings: { rule: Finding['rule']; places: Place[] }[]): Report => ({
    findings: findings.map((one, nth) => ({ id: `r-${nth}`, by: null, text: '', ...one })),
    judgedFine: [], checked: Object.keys(FACTS).length, review: null, folder: 'Memory',
  })

  it('says which of two replaced the other, the newer one first', () => {
    // Far enough apart to be two passages.
    const between = Array.from({ length: 12 }, (_, nth) => `- 2026-03-${10 + nth} (Claude): Page ${nth} got ${'another long sentence about what is on it '.repeat(3)}`)
    const facts = vaultOf({ 'Memory/Website.md': ['# Website', '', '- 2026-02-11 (Claude): Port: 8080', ...between, '- 2026-06-30 (Claude): Port: 9090', ''].join('\n') })
    const report = inspectNow({ notes: facts, index: buildIndex(facts), now: NOW })
    expect(report.findings.map(({ rule }) => rule)).toEqual(['same-key'])
    const { passages, replaced, disagree } = find('which port?', facts, { report })
    const [newer, older] = replaced[0]!
    expect(replaced).toHaveLength(1)
    expect(disagree).toEqual([])
    expect(passages[newer - 1]!.text).toContain('9090')
    expect(passages[older - 1]!.text).toContain('8080')
  })

  it('brings the other side along, right behind the one that was found', () => {
    const report = reportOf({ rule: 'contradiction', places: [{ path: 'Notes/Call.md', line: 1, quote: '' }, { path: 'Plan.md', line: 1, quote: '' }] })
    const { passages, replaced, disagree } = find('when is the launch?', FACTS, { report })
    expect(passages.map(({ path, as }) => [path, as])).toEqual([['Plan.md', 'match'], ['Notes/Call.md', 'other-side']])
    expect(passages[1]!.score).toBe(passages[0]!.score)
    expect({ replaced, disagree }).toEqual({ replaced: [], disagree: [[1, 2]] })
  })

  it('brings no other side out of a note that is not asked about', () => {
    const sideIn = (path: NotePath, text: string, more: Partial<FindInput> = {}): Found => {
      const report = reportOf({ rule: 'contradiction', places: [{ path, line: 1, quote: '' }, { path: 'Work/Plan.md', line: 1, quote: '' }] })
      return find('when is the launch?', { 'Work/Plan.md': '# Plan\n\nThe launch is in May.\n', [path]: text }, { report, ...more })
    }
    const text = '# Call\n\nWe start in August.\n'
    expect(pathsOf(sideIn('Private/Call.md', text))).toEqual(['Work/Plan.md', 'Private/Call.md'])
    for (const found of [
      sideIn('Private/Call.md', text, { folder: 'Work' }),
      sideIn('Templates/Call.md', text),
      sideIn('Vorlagen/Call.md', text, { templates: 'Vorlagen' }),
      sideIn('Answers/Call.md', `---\ntype: answer\n---\n${text}`),
    ]) expect(found).toMatchObject({ passages: [{ path: 'Work/Plan.md' }], replaced: [], disagree: [] })
  })

  it('goes by the days of the notes when an app says that one is out of date', () => {
    const notes = vaultOf({ ...FACTS, 'Notes/Call 2026-07-01.md': '# Call\n\nWe start in August.\n' })
    const pair = (rule: Finding['rule'], a: NotePath, b: NotePath): Found =>
      find('when is the launch?', notes, { report: reportOf({ rule, places: [{ path: a, line: 1, quote: '' }, { path: b, line: 1, quote: '' }] }) })
    // Plan.md was changed in September, the call is of July.
    expect(pair('outdated', 'Notes/Call 2026-07-01.md', 'Plan.md').replaced).toEqual([[1, 2]])
    expect(pair('contradiction', 'Notes/Call 2026-07-01.md', 'Plan.md')).toMatchObject({ replaced: [], disagree: [[1, 2]] })
  })

  it('says nothing of two that the guardian names in long notes without a line, or in one passage', () => {
    const report = reportOf(
      { rule: 'contradiction', places: [{ path: 'Memory/Website.md', line: 1, quote: '' }, { path: 'Plan.md', line: 1, quote: '' }] },
      { rule: 'same-key', places: [{ path: 'Plan.md', line: 3, quote: 'a' }, { path: 'Plan.md', line: 3, quote: 'b' }] },
      { rule: 'broken-link', places: [{ path: 'Plan.md', line: 3, quote: 'a' }, { path: 'Notes/Call.md', line: 3, quote: 'b' }] },
      { rule: 'contradiction', places: [{ path: 'Plan.md', line: 3, quote: 'a' }, { path: 'Gone.md', line: 3, quote: 'b' }] },
    )
    expect(find('when is the launch?', FACTS, { report })).toMatchObject({ passages: [{ path: 'Plan.md' }], replaced: [], disagree: [] })
  })

  it('stays within its numbers when a full list gets another side', () => {
    const texts: Record<NotePath, string> = { 'Best.md': 'Launch launch launch in May.', 'Side.md': 'We start in August.' }
    for (let nth = 0; nth < 20; nth += 1) texts[`Other ${nth}.md`] = 'About the launch.'
    const report = reportOf({ rule: 'contradiction', places: [{ path: 'Side.md', line: 1, quote: '' }, { path: 'Best.md', line: 1, quote: '' }] })
    const { passages, disagree } = find('launch', texts, { report })
    expect(passages).toHaveLength(MOST_PASSAGES)
    const [one, other] = disagree[0]!
    expect([passages[one - 1]!.path, passages[other - 1]!.path]).toEqual(['Best.md', 'Side.md'])
    expect(other).toBe(one + 1)
  })
})

describe('the day of a note', () => {
  it('is what its properties say, or its name, or when it was changed', () => {
    expect(dayOf(noteOf('A.md', '---\nupdated: 2026-03-04\ncreated: 2025-01-01\n---\nx'))).toBe('2026-03-04')
    expect(dayOf(noteOf('A.md', '---\ndate: 2026-02-10T09:00\nupdated: 2026-03-04\n---\nx'))).toBe('2026-02-10')
    expect(dayOf(noteOf('A.md', '---\ndate: soon\ncreated: 2025-01-01\n---\nx'))).toBe('2025-01-01')
    expect(dayOf(noteOf('Call 2026-13-40 and 2026-05-14.md', 'x'))).toBe('2026-05-14')
    expect(dayOf(noteOf('A 12026-05-14.md', 'x', Date.UTC(2026, 5, 1, 23, 59)))).toBe('2026-06-01')
  })
})
