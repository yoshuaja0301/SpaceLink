import { describe, expect, it } from 'vitest'

import { makeNote } from '../../state/store'
import type { Move } from '../graph/moves'
import { buildIndex } from '../graph'
import { knownBefore } from '../graph/moves'
import conformance from './conformance.json'
import { relinkBase, relinkBlocks, relinkFormula, relinker, type FolderMove, type Relink } from './relink'

/** A vault as it is after `moves`: `paths` are those of before. */
function after(paths: Record<string, string> | readonly string[], moves: readonly Move[], folders: readonly FolderMove[] = []): Relink {
  const texts: Record<string, string> = Array.isArray(paths) ? Object.fromEntries((paths as string[]).map((path) => [path, 'x'])) : (paths as Record<string, string>)
  const now = new Map(Object.entries(texts))
  for (const { from, to } of moves) {
    if (!now.has(from)) continue
    now.set(to, now.get(from)!)
    now.delete(from)
  }
  const notes = new Map([...now].filter(([path]) => /\.md$/i.test(path)).map(([path, text]) => [path, makeNote(path, text, 0)]))
  const files = [...now.keys()].filter((path) => !/\.md$/i.test(path)).map((path) => ({ path }))
  return relinker(moves, folders, knownBefore(notes, files, moves), { index: buildIndex(notes), files })
}

const LIBRARY = ['Books/Dune.md', 'People/Frank Herbert.md', 'Projects/Reading.md', 'cover.png']

describe('in a formula', () => {
  const herbert = after(LIBRARY, [{ from: 'People/Frank Herbert.md', to: 'Authors/F. Herbert.md' }])
  const said = (source: string): string => relinkFormula(source, herbert)

  it('writes the note by its new name, as it was written', () => {
    expect(said('author == link("Frank Herbert")')).toBe('author == link("F. Herbert")')
    expect(said("author == link( 'People/Frank Herbert' , \"FH\")")).toBe("author == link( 'Authors/F. Herbert' , \"FH\")")
    expect(said('file("People/Frank Herbert.md").tags')).toBe('file("Authors/F. Herbert.md").tags')
    expect(said('link("[[Frank Herbert#Life|the man]]")')).toBe('link("[[F. Herbert#Life|the man]]")')
    expect(said('author == "[[Frank Herbert]]"')).toBe('author == "[[F. Herbert]]"')
    expect(said('file.hasLink("Frank Herbert") || author.linksTo("Frank Herbert")')).toBe('file.hasLink("F. Herbert") || author.linksTo("F. Herbert")')
  })

  it('leaves what only looks like a link', () => {
    for (const source of [
      'author == "Frank Herbert"',
      'title.link("Frank Herbert")',
      '"link(\\"Frank Herbert\\")"',
      'link("https://example.com/Frank Herbert")',
      'link("Frank" + " Herbert")',
      'link("Nobody")',
      'link("./Frank Herbert")',
      'link("Frank Herbert',
    ]) expect(said(source)).toBe(source)
  })

  it('writes any name so that it reads back', () => {
    const odd = after(['Plan.md'], [{ from: 'Plan.md', to: `The "big" it's.md` }])
    expect(relinkFormula('link("Plan")', odd)).toBe(`link("The \\"big\\" it's")`)
    expect(relinkFormula("link('Plan')", odd)).toBe(`link('The "big" it\\'s')`)
    // In brackets there is no way to say it.
    const bracket = after(['Plan.md'], [{ from: 'Plan.md', to: 'Plan [2].md' }])
    expect(relinkFormula('link("[[Plan]]") + link("Plan")', bracket)).toBe('link("[[Plan]]") + link("Plan [2]")')
  })

  it('writes the whole path where the name alone would lead elsewhere from some rows', () => {
    const two = after(['A/Plan.md', 'B/Idea.md'], [{ from: 'A/Plan.md', to: 'A/Idea.md' }])
    expect(relinkFormula('link("Plan")', two)).toBe('link("A/Idea")')
    // Which of two it meant depended on the row, and nobody can say.
    const both = after(['A/Plan.md', 'B/Plan.md'], [{ from: 'A/Plan.md', to: 'A/New.md' }])
    expect(relinkFormula('link("Plan")', both)).toBe('link("Plan")')
    expect(relinkFormula('link("A/Plan")', both)).toBe('link("A/New")')
  })

  it('leaves an alias, and a bare name after a move', () => {
    const alias = after({ 'Plan.md': '---\naliases: [Idea]\n---\n' }, [{ from: 'Plan.md', to: 'In/Other.md' }])
    expect(relinkFormula('link("Idea")', alias)).toBe('link("Idea")')
    const moved = after(['Plan.md'], [{ from: 'Plan.md', to: 'In/Plan.md' }])
    expect(relinkFormula('link("Plan")', moved)).toBe('link("Plan")')
  })

  it('follows a folder, those in it too, with the slashes that stood there', () => {
    const to = after(['Old/Sub/a.md', 'Older/b.md'], [{ from: 'Old/Sub/a.md', to: 'New/In/Sub/a.md' }], [{ from: 'Old', to: 'New/In' }])
    expect(relinkFormula('file.inFolder("Old") || file.inFolder("/Old/Sub/")', to)).toBe('file.inFolder("New/In") || file.inFolder("/New/In/Sub/")')
    for (const source of ['file.inFolder("Older")', 'file.inFolder("Ol")', 'file.inFolder("")', 'inFolder("Old")', 'note.inFolder == "Old"']) expect(relinkFormula(source, to)).toBe(source)
    // Moving the only note out of a folder is no new name for the folder.
    const one = after(['Inbox/a.md'], [{ from: 'Inbox/a.md', to: 'Work/a.md' }])
    expect(relinkFormula('file.inFolder("Inbox")', one)).toBe('file.inFolder("Inbox")')
  })

  // Every example of the language with a link or a folder in it.
  const examples: string[] = []
  const look = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    const { expression } = value as { expression?: unknown }
    if (typeof expression === 'string' && /\b(?:link|file|image|hasLink|linksTo|inFolder)\(["']|\[\[/.test(expression)) examples.push(expression)
    else Object.values(value).forEach(look)
  }
  look(conformance)

  it('has examples to try', () => expect(examples.length).toBeGreaterThan(35))

  it.each(examples)('keeps all else to the letter: %s', (source) => {
    const all = after(
      LIBRARY,
      [{ from: 'People/Frank Herbert.md', to: 'People/Frank Miller.md' }, { from: 'Books/Dune.md', to: 'Novels/Emma.md' }, { from: 'cover.png', to: 'front.png' }],
      [{ from: 'Books', to: 'Novels' }],
    )
    const wanted = source
      .replace(/((?:link|file|hasLink|linksTo)\("(?:\[\[)?(?:People\/)?)Frank Herbert/g, '$1Frank Miller')
      .replace('"[[Frank Herbert]]"', '"[[Frank Miller]]"')
      .replace(/((?:link|file|hasLink|linksTo)\("(?:\[\[)?)Dune/g, '$1Emma')
      .replace(/((?:link|file|hasLink|image)\(")cover/g, '$1front')
      .replace('inFolder("Books', 'inFolder("Novels')
    expect(relinkFormula(source, all)).toBe(wanted)
    expect(relinkFormula(wanted, all)).toBe(wanted)
  })
})

const BASE = `# Mine
filters:
  and:
    - author == link("Frank Herbert") # him
    - 'file.inFolder("People")'
formulas:
  who: |
    if(file.hasLink("People/Frank Herbert"),
      link("Frank Herbert"), null)
properties:
  link("Frank Herbert"):
    displayName: Frank Herbert
views:
  - type: table
    name: link("Frank Herbert")
    filters:
      or: [ 'link("Frank Herbert") == author' ]
`

describe('in a base', () => {
  const how = after(LIBRARY, [{ from: 'People/Frank Herbert.md', to: `Writers: all/Frank's.md` }], [{ from: 'People', to: 'Writers: all' }])

  it('changes the formulas and filters, and keeps comments, names and order', () => {
    expect(relinkBase(BASE, how)).toBe(`# Mine
filters:
  and:
    - author == link("Frank's") # him
    - 'file.inFolder("Writers: all")'
formulas:
  who: |
    if(file.hasLink("Writers: all/Frank's"),
      link("Frank's"), null)
properties:
  link("Frank Herbert"):
    displayName: Frank Herbert
views:
  - type: table
    name: link("Frank Herbert")
    filters:
      or: [ 'link("Frank''s") == author' ]
`)
  })

  it('gives quotes to a filter that needs them with the new name', () => {
    const next = relinkBase('filters: file.inFolder("People")\n', how)!
    expect(next).toBe('filters: "file.inFolder(\\"Writers: all\\")"\n')
  })

  it('leaves a base that cannot be read, or has no such link, to the letter', () => {
    for (const text of ['', '{', 'filters: [link("Frank Herbert")\n', '- link("Frank Herbert")', 'filters: link("Dune")\r\n', 'just link("Frank Herbert")']) {
      expect(relinkBase(text, how)).toBe(text)
    }
  })

  it('keeps line ends and the mark at the beginning', () => {
    expect(relinkBase('\uFEFFfilters: link("Frank Herbert")\r\nviews: []\r\n', how)).toBe('\uFEFFfilters: link("Frank\'s")\r\nviews: []\r\n')
  })
})

describe('in the blocks of a note', () => {
  const how = after(LIBRARY, [{ from: 'People/Frank Herbert.md', to: 'People/FH.md' }])

  it('changes blocks of a base and nothing else', () => {
    const block = 'filters: author == link("Frank Herbert")'
    const text = (now: string): string =>
      `---\na: 1\n---\nlink("Frank Herbert")\n\n\`\`\`base\n${now}\nviews: []\n\`\`\`\n\n\`\`\`js\n${block}\n\`\`\`\n\n> ~~~ base\n> ${now}\n> ~~~\n\n- a\n\n  \`\`\`base\n  ${now}\n\n  views: []\n  \`\`\`\n`
    expect(relinkBlocks(text(block), how)).toBe(text('filters: author == link("FH")'))
  })

  it('leaves a block that cannot be read', () => {
    const text = '```base\nfilters: [link("Frank Herbert")\n```\n'
    expect(relinkBlocks(text, how)).toBe(text)
  })
})
