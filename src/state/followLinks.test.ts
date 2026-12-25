/**
 * Links of every kind follow what they lead to: `[[…]]`, `[x](…)`, `![](…)`,
 * `[name]: …` and those in the properties, on every way a note or a file gets
 * another name or folder. Each stays written the way it was.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { knownBefore, relinker } from '../core/canvas/relink'
import type { Move } from '../core/canvas/relink'
import { card } from '../core/canvas/testing'
import { leadOf } from '../core/graph/index'
import { plainAddress } from '../core/graph/paths'
import { createMemoryVault } from '../core/vault/memoryVault'
import type { NotePath } from '../types'
import { mergeNotes, planMerge } from '../ui/composeNotes'
import { useAppStore, whenMoved } from './store'

const store = () => useAppStore.getState()
const open = (files: Record<NotePath, string>) => store().openVault(createMemoryVault({ ...files }, { name: 'Moves' }))
const text = (path: NotePath): string => store().notes.get(path)!.content

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ toasts: [] })
})

/** A note with a link of every kind: to a note called `plain`, or `coded` in an address, and to a picture. */
const hub = (note: { plain: string; coded: string; angled?: string }, way: string, picture: { plain: string; coded: string }, up: string): string => `---
up: "[[${note.plain}]]"
related:
  - "[[${note.plain}#Part|words]]" # why
  - '[[${way}${note.plain}.md]]'
see: read [[${note.plain}]] first
cover: ${up}${picture.plain}
kept: [[Old]]
# "[[Old]]"
---
[[${note.plain}]], [[${way}${note.plain}]], [[${way}${note.plain}.md#Part|x]] and ![[${note.plain}#^b1]].
[a](${way}${note.coded}.md) [b](${way}${note.coded}.md#part "Its title") [c](<${way}${note.angled ?? note.plain}.md>) [d](${way}${note.coded})
![](${up}${picture.coded}) ![w|100](${up}${picture.coded} 'title') [![w](${up}${picture.coded})](${way}${note.coded}.md) ![[${picture.plain.replace(/^.*\//, '')}|50]]
[r][ref] [ref] \`[a](Old.md)\` [web](https://example.org/Old.md) [[Gone]] [g](../Gone.md)

[ref]: ${way}${note.coded}.md "Its title"

\`\`\`
[[Old]] [a](Old.md) ![](../img/old.png)
\`\`\`
`

const OLD = { plain: 'Old', coded: 'Old' }
const PIC = { plain: 'img/old.png', coded: 'img/old.png' }
const FILES = { 'W/Hub.md': hub(OLD, './', PIC, '../'), 'W/Old.md': '# Old', 'img/old.png': '1' }

describe('every kind of link', () => {
  it('follows a note that gets another name', async () => {
    await open(FILES)
    expect(await store().renameNote('W/Old.md', 'W/Größe (1).md')).toBe(true)
    expect(text('W/Hub.md')).toBe(hub({ plain: 'Größe (1)', coded: 'Größe%20%281%29' }, './', PIC, '../'))
    // And back, as an undo and a refused suggestion do it.
    expect(await store().renameNote('W/Größe (1).md', 'W/Old.md')).toBe(true)
    expect(text('W/Hub.md')).toBe(FILES['W/Hub.md'])
  })

  it('follows a file that gets another name and folder', async () => {
    await open(FILES)
    expect(await store().renameFile('img/old.png', 'W/pics/50% new.png')).toBe(true)
    const wanted = hub(OLD, './', { plain: 'pics/50% new.png', coded: 'pics/50%25%20new.png' }, './')
    expect(text('W/Hub.md')).toBe(wanted)
    expect(await store().adapter!.read('W/Hub.md')).toBe(wanted)
  })

  it('goes on leading there from a note that is moved', async () => {
    await open(FILES)
    expect(await store().renameNote('W/Hub.md', 'X/Y/Hub.md')).toBe(true)
    // `[[Old]]` still finds it.
    expect(text('X/Y/Hub.md')).toBe(hub(OLD, '../../W/', PIC, '../../'))
    expect(await store().renameNote('X/Y/Hub.md', 'W/Hub.md')).toBe(true)
    expect(text('W/Hub.md')).toBe(FILES['W/Hub.md'])
  })

  it('stays as it is when a whole folder is moved', async () => {
    const files = { 'Top/W/Hub.md': FILES['W/Hub.md'], 'Top/W/Old.md': '# Old', 'Top/img/old.png': '1' }
    await open(files)
    for (const path of ['Top/W/Hub.md', 'Top/W/Old.md']) await store().renameNote(path, path.replace('Top', 'Far/Away'))
    await store().renameFile('Top/img/old.png', 'Far/Away/img/old.png')
    expect(text('Far/Away/W/Hub.md')).toBe(FILES['W/Hub.md'])
  })

  it('follows a note that is merged into another', async () => {
    await open({ ...FILES, 'N/Plan.md': '# Plan\n' })
    const wanted = { from: 'W/Old.md', target: { path: 'N/Plan.md' }, where: 'end' as const }
    expect(await mergeNotes(wanted, planMerge(wanted)!, {})).toEqual({ done: true })
    // An embed of the whole note would show all of the other one, as it does for a part.
    expect(text('W/Hub.md')).toBe(
      hub({ plain: 'Plan', coded: 'Plan' }, '../N/', PIC, '../'),
    )
  })

  it('goes on leading there from a note that is merged into one of another folder', async () => {
    await open({ ...FILES, 'N/M/Plan.md': '# Plan\n' })
    const wanted = { from: 'W/Hub.md', target: { path: 'N/M/Plan.md' }, where: 'end' as const }
    expect(await mergeNotes(wanted, planMerge(wanted)!, {})).toEqual({ done: true })
    const [, front, body] = /^---\n([^]*?)---\n([^]*)$/.exec(hub(OLD, '../../W/', PIC, '../../'))!
    expect(text('N/M/Plan.md')).toContain(body)
    for (const line of front!.split('\n').filter((one) => /^(?:up|cover|see| {2}-)/.test(one))) expect(text('N/M/Plan.md')).toContain(line.replace(/ #.*/, ''))
  })

  it('follows in the cards of a canvas, which may be moved itself', async () => {
    await open({ 'W/Old.md': '# Old', 'img/old.png': '1' })
    const moves: Move[] = []
    const stop = whenMoved((from, to, joined) => void moves.push({ from, to, joined }))
    await store().renameNote('W/Old.md', 'N/New one.md')
    await store().renameFile('img/old.png', 'img/new.png')
    stop()
    const known = { index: store().index, files: store().attachments }
    const cards = { nodes: [card('a', 0, 0, { text: FILES['W/Hub.md'] })], edges: [] }
    const after = (canvas: string, all: Move[]) =>
      relinker(all, knownBefore(store().notes, store().attachments, all), known)(cards, canvas).nodes[0]!.text
    const [note, picture] = [{ plain: 'New one', coded: 'New%20one' }, { plain: 'img/new.png', coded: 'img/new.png' }]
    expect(after('W/Board.canvas', moves)).toBe(hub(note, '../N/', picture, '../'))
    const gone: Move[] = [...moves, { from: 'W/Board.canvas', to: 'N/P/Board.canvas', joined: false }]
    expect(after('N/P/Board.canvas', gone)).toBe(hub(note, '../', picture, '../../'))
  })

  it('leaves a link alone that a comment, code or the web has', async () => {
    const same = '%% [a](Old.md) %% `[[Old]]` <https://example.org/Old.md> \\[a](Old.md) [[Older]] [x](mailto:Old.md)\n'
    await open({ 'Hub.md': same, 'Old.md': 'x' })
    await store().renameNote('Old.md', 'New.md')
    expect(text('Hub.md')).toBe(same)
  })

  // The reading view shows each of these as the words they are.
  it.each([
    '[Anna]: Old is late',
    '[10:30]: Old.md looks fine, see the rest',
    'text\n[Bob]: Old',
    'text\n[Bob]: Old.md "Its title"',
    '[TODO]: Old "one" two',
    '> text\n[Bob]: Old',
    '- text\n[Bob]: Old',
    '| [Bob]: Old | x |\n| - | - |\n[Bob]: Old',
    '    [Bob]: Old',
    '[ ]: Old',
    '<div>\n[Bob]: Old\n</div>',
    '$$\n[Bob]: Old\n$$',
    '[^1]: words\n[Bob]: Old',
  ])('leaves the words %j alone', async (same) => {
    await open({ 'Hub.md': same, 'Old.md': 'x' })
    await store().renameNote('Old.md', 'New.md')
    expect(text('Hub.md')).toBe(same)
  })

  it.each([
    // [what is written, the new name, what is to be written]
    ['[a]: Old.md\n[b]: <Old.md> (Its title)\n[c]:\n  Old\n  "Its\n  title"', 'New.md', '[a]: New.md\n[b]: <New.md> (Its title)\n[c]:\n  New\n  "Its\n  title"'],
    ['# Head\n[a]: Old.md\ntext', 'New.md', '# Head\n[a]: New.md\ntext'],
    ['1. [a]: Old.md\n2. > [b]:\n   > Old.md', 'New.md', '1. [a]: New.md\n2. > [b]:\n   > New.md'],
    ['[a\\] b\nc]: Old.md', 'New.md', '[a\\] b\nc]: New.md'],
    // Both a definition and, for whoever wrote it, a link.
    ['[Anna]: [[Old]]\n[Bob]: [x](Old.md)', 'New.md', '[Anna]: [[New]]\n[Bob]: [x](New.md)'],
    ['[a](Old%2Emd)', 'New.md', '[a](New.md)'],
    ['[a](<Old.md>)', 'My (new) one.md', '[a](<My (new) one.md>)'],
    ['[a](/Old.md)', 'F/New.md', '[a](/F/New.md)'],
    ['[a](Old)', 'F/New.md', '[a](New)'],
    ['[a](Old.md)', 'Log: 2.md', '[a](Log%3A%202.md)'],
    ['[a](O%6Cd.md)', 'Ä.md', '[a](Ä.md)'],
    ['[ä](%C3%A4/../Old.md)', 'Ö.md', '[ä](./%C3%96.md)'],
    ['> [q]: Old.md\n> [q]', 'New.md', '> [q]: New.md\n> [q]'],
    ['| [a](Old.md) | [[Old\\|x]] |\n| - | - |', 'New.md', '| [a](New.md) | [[New\\|x]] |\n| - | - |'],
    ['---\nup: "[[Old]]"\n---\n', 'Say "it".md', '---\nup: "[[Say \\"it\\"]]"\n---\n'],
    ["---\nup: '[[Old]]'\n---\n", "It's.md", "---\nup: '[[It''s]]'\n---\n"],
    ['---\r\nup: "[[Old]]"\r\n---\r\n[a](Old.md)\r\n[[Old]]', 'New.md', '---\r\nup: "[[New]]"\r\n---\r\n[a](New.md)\r\n[[New]]'],
    ['---\nall: ["[[Old]]", "[[Old|x]]", Old]\n---\n', 'New.md', '---\nall: ["[[New]]", "[[New|x]]", Old]\n---\n'],
    // Without quotes the new name would make other properties of it.
    ['---\nup: to [[Old]]\n---\n', 'A: b.md', '---\nup: "to [[A: b]]"\n---\n'],
    ['---\nup: "x" [[Old]]\n---\n', 'A: b.md', '---\nup: "x" [[Old]]\n---\n'],
    ['---\nup:\n  - to [[Old]] and [[Old|\\"x"]]  # why\n---\n', 'A: b.md', '---\nup:\n  - "to [[A: b]] and [[A: b|\\\\\\"x\\"]]"  # why\n---\n'],
    ['---\nup: to\n  the [[Old]]\n---\n', 'A: b.md', '---\nup: to\n  the [[Old]]\n---\n'],
    ['---\nup: {a: to [[Old]]}\n---\n', 'A, b.md', '---\nup: {a: to [[Old]]}\n---\n'],
    ['---\nup: to [[Old]] # or [[Old]]\nof: "[[Old]]" # or [[Old]]\n---\n', 'A: b.md', '---\nup: "to [[A: b]]" # or [[A: b]]\nof: "[[A: b]]" # or [[A: b]]\n---\n'],
    // Where every sign is only itself.
    ['---\nup: |\n  "to [[Old]]"\nof: to [[Old]]\n---\n', 'A: "b".md', '---\nup: |\n  "to [[A: "b"]]"\nof: "to [[A: \\"b\\"]]"\n---\n'],
    // Only the path changes, however the rest is written.
    ['---\nup: "[[Old|R\\xE9sum\\xE9 \\/ \\u2014 a\\tb]] \\"c\\""\n---\n', 'Say "it".md', '---\nup: "[[Say \\"it\\"|R\\xE9sum\\xE9 \\/ \\u2014 a\\tb]] \\"c\\""\n---\n'],
    ["---\nup: '[[Old|It''s ''x'']]'\n---\n", "It's.md", "---\nup: '[[It''s|It''s ''x'']]'\n---\n"],
    ["---\nup: 'it''s [[Old]]'\n---\n", "'q': It's.md", "---\nup: 'it''s [[''q'': It''s]]'\n---\n"],
    // The rest of the line would be code, or a comment.
    ['[[Old]] [a](<Old.md>) `x`', 'a`b.md', '[[Old]] [a](<a%60b.md>) `x`'],
    ['[[Old]] [a](<Old.md>)', '%%z.md', '[[Old]] [a](<%25%25z.md>)'],
    // No link can say these, so it stays, and is right again with the old name.
    ['see [[Old]] and [a](Old.md), [[Old#Part|x]]', 'C# notes.md', 'see [[Old]] and [a](Old.md), [[Old#Part|x]]'],
    ['see [[Old]] and [a](Old.md)', 'a^b.md', 'see [[Old]] and [a](Old.md)'],
    ['see [[Old]] and [a](Old.md)', 'a|b.md', 'see [[Old]] and [a](Old.md)'],
    ['see [[Old]] and [a](Old.md)', 'a [b].md', 'see [[Old]] and [a](a%20%5Bb%5D.md)'],
    // Under such a folder its name alone finds it.
    ['see [[Old]], [[./Old|x]] and [a](Old.md) [b](/Old.md)', '#inbox/New.md', 'see [[New]], [[New|x]] and [a](New.md) [b](New.md)'],
  ])('%s, for %s', async (written, name, wanted) => {
    await open({ 'Hub.md': written, 'Old.md': 'x' })
    expect(await store().renameNote('Old.md', name)).toBe(true)
    expect(await store().adapter!.read('Hub.md')).toBe(wanted)
  })
})

describe('a folder that is renamed as one', () => {
  const all = (from: string, to: string) => (): Promise<unknown> =>
    store().moveTogether(async () => {
      for (const path of [...store().notes.keys()]) if (path.startsWith(from)) await store().renameNote(path, to + path.slice(from.length))
      for (const { path } of store().attachments) if (path.startsWith(from)) await store().renameFile(path, to + path.slice(from.length))
    })
  const files = {
    'Docs/readme.md': '---\ncover: img/p.png\n---\n![](img/p.png) ![[img/p.png]] [y](sub/y.md) [[sub/y]] [[y]] [z](./sub/../sub/y.md) [t](/Top.md) [[readme#Part]]',
    'Docs/sub/y.md': '[r](../readme.md) [[README]] [t](../../Top.md) ![](../img/p.png) [w](Docs/readme.md)',
    'Docs/img/p.png': '1',
    'Docs/A task.md': '---\ntype: task\nneeds: "[[sub/y]]"\npart_of: "[[Docs/readme]]"\n---\n',
    'Top.md': '[r](Docs/readme.md) [[y]] ![[Docs/img/p.png]] [[docs/SUB/y]]',
  }

  it('changes only what would not lead there any more', async () => {
    await open(files)
    await all('Docs/', 'Guide/')()
    expect(text('Guide/readme.md')).toBe(files['Docs/readme.md'])
    expect(text('Guide/sub/y.md')).toBe(files['Docs/sub/y.md'].replace('(Docs/', '(Guide/'))
    expect(text('Guide/A task.md')).toBe(files['Docs/A task.md'].replace('[[Docs/', '[[Guide/'))
    expect(text('Top.md')).toBe('[r](Guide/readme.md) [[y]] ![[Guide/img/p.png]] [[Guide/sub/y]]')
    expect(await store().adapter!.read('Top.md')).toBe(text('Top.md'))
    expect(store().toasts.map((toast) => toast.message)).toEqual(['Updated the links in 3 notes'])
    await all('Guide/', 'docs/')()
    expect(text('docs/readme.md')).toBe(files['Docs/readme.md'])
    await all('docs/', 'Docs/')()
    expect(text('Top.md')).toBe(files['Top.md'].replace('docs/SUB', 'Docs/sub'))
  })

  it('stays as it is too when it is moved one by one, where that can be', async () => {
    await open({ 'Docs/readme.md': '![](img/p.png)', 'Docs/img/p.png': '1' })
    await store().renameNote('Docs/readme.md', 'Guide/readme.md')
    await store().renameFile('Docs/img/p.png', 'Guide/img/p.png')
    expect(text('Guide/readme.md')).toBe('![](img/p.png)')
  })

  it('goes on after one that could not be moved', async () => {
    await open({ 'Docs/a.md': '[[Docs/b]] [[Docs/c]]', 'Docs/b.md': 'b', 'Docs/c.md': 'c', 'Guide/b.md': 'other' })
    await all('Docs/', 'Guide/')()
    expect([...store().notes.keys()].sort()).toEqual(['Docs/b.md', 'Guide/a.md', 'Guide/b.md', 'Guide/c.md'])
    expect(text('Guide/a.md')).toBe('[[Docs/b]] [[Guide/c]]')
  })
})

describe('a name that a link cannot say', () => {
  it('is not written, and the old one heals', async () => {
    const files = { 'N.md': 'see [[Plan]] and [a](Plan.md)', 'Plan.md': 'x', 'C.md': 'c' }
    await open(files)
    await store().renameNote('Plan.md', 'C# notes.md')
    expect(text('N.md')).toBe(files['N.md'])
    await store().renameNote('C# notes.md', 'Plan.md')
    expect(leadOf('Plan', 'N.md', store().index, store().attachments)).toBe('Plan.md')
  })

  it('is written for a file where it finds that, and not where it finds a note', async () => {
    await open({ 'N.md': '[[D.pdf]] ![[D.pdf]] [a](D.pdf)', 'D.pdf': '1' })
    await store().renameFile('D.pdf', 'C# z.pdf')
    expect(text('N.md')).toBe('[[C# z.pdf]] ![[C# z.pdf]] [a](C%23%20z.pdf)')
    await open({ 'N.md': '![](a%5Eb.png#part) ![[C# z.pdf#page=2]]', 'a^b.png': '1', 'C# z.pdf': '1' })
    await store().renameFile('a^b.png', 'c.png')
    await store().renameFile('C# z.pdf', 'z.pdf')
    expect(text('N.md')).toBe('![](c.png#part) ![[z.pdf#page=2]]')
    // The name alone finds the note `C`, and `./C# z.pdf` too: only the way out and in again does not.
    await open({ '#in/N.md': '[[z.pdf]]', 'C.md': 'c', 'B/z.pdf': '1' })
    await store().renameFile('B/z.pdf', '#in/C# z.pdf')
    expect(text('#in/N.md')).toBe('[[../#in/C# z.pdf]]')
    await open({ 'N.md': '[[D.pdf]] ![[D.pdf]] [a](D.pdf)', 'D.pdf': '1', 'C.md': 'c' })
    await store().renameFile('D.pdf', 'C# z.pdf')
    expect(text('N.md')).toBe('[[D.pdf]] ![[D.pdf]] [a](D.pdf)')
  })

  it('is followed where only the folder of a file has it', async () => {
    const files = { 'N.md': '---\ncover: pics/a.png\n---\n![[C#/b.png|50]] ![](C%23/b.png) [[/C#/b.png#x]]', 'pics/a.png': '1', 'C#/b.png': '1', 'A/M.md': '![[../C#/b.png]]' }
    await open(files)
    await store().renameFile('pics/a.png', '#pics/a.png')
    expect(text('N.md')).toContain('cover: "#pics/a.png"')
    await store().renameFile('#pics/a.png', 'pics/a.png')
    await store().renameFile('C#/b.png', 'D/b.png')
    // By its name it would still be found, until there is another `b.png`.
    expect(text('N.md')).toBe('---\ncover: "pics/a.png"\n---\n![[D/b.png|50]] ![](D/b.png) [[/D/b.png#x]]')
    expect(text('A/M.md')).toBe('![[../D/b.png]]')
  })

  it('leads to the note that the reading view takes from it', async () => {
    // `![[C# z.png]]` shows the note `C`, where there is one.
    await open({ 'N.md': '![[C# z.png]] [[C# z.png]] ![](C%23%20z.png)', 'C.md': 'c', 'C# z.png': '1' })
    await store().renameFile('C# z.png', 'z.png')
    expect(text('N.md')).toBe('![[C# z.png]] [[C# z.png]] ![](z.png)')
    await open({ 'N.md': '![[z.png]] ![](z.png)', 'C.md': 'c', 'z.png': '1' })
    await store().renameFile('z.png', 'C# z.png')
    expect(text('N.md')).toBe('![[z.png]] ![](C%23%20z.png)')
  })

  it('is not taken for the note the link stands in', async () => {
    await open({ 'A/x.md': 'see [[A/x]] and ![[A/p.png]]', 'A/y.md': '[a](A/x.md)', 'A/p.png': '1' })
    for (const path of ['A/x.md', 'A/y.md']) await store().renameNote(path, `#${path}`)
    await store().renameFile('A/p.png', '#A/p.png')
    expect(text('#A/x.md')).toBe('see [[x]] and ![[p.png]]')
    expect(text('#A/y.md')).toBe('[a](x.md)')
  })
})

describe('a picture in brackets', () => {
  it('gets no path that is an address of the web', async () => {
    await open({ 'N.md': '![[pics/a.png]] [[pics/a.png]]', 'pics/a.png': '1', 'a.png': '2' })
    await store().renameFile('pics/a.png', 'B: c/a.png')
    expect(text('N.md')).toBe('![[./B: c/a.png]] [[B: c/a.png]]')
  })
})

describe('a cover', () => {
  it.each([
    ['cover: pics/a.png', '#pics/a.png', 'cover: "#pics/a.png"'],
    ['cover: pics/a.png # why', '#1.png', 'cover: "#1.png" # why'],
    ['cover: "pics/a.png"', '#1.png', 'cover: "#1.png"'],
    ['cover: pics/a.png', '- a.png', 'cover: "- a.png"'],
    ['cover: pics/a.png', '&a "b".png', 'cover: "&a \\"b\\".png"'],
    ['cover: pics/a.png', "'a'.png", 'cover: "\'a\'.png"'],
    ['cover: pics/a.png', '1: b.png', 'cover: "1: b.png"'],
    // That would be an address of the web.
    ['cover: pics/a.png', 'a: b.png', 'cover: "./a: b.png"'],
    ['cover: pics/a.png', 'a #b.png', 'cover: "a #b.png"'],
    ['cover: pics/a.png', '1.5', 'cover: "1.5"'],
    ['cover: pics/a.png', 'a-b.png', 'cover: a-b.png'],
  ])('%s, for %s', async (line, name, wanted) => {
    await open({ 'N.md': `---\n${line}\n---\n`, 'pics/a.png': '1' })
    expect(await store().renameFile('pics/a.png', name)).toBe(true)
    expect(text('N.md')).toBe(`---\n${wanted}\n---\n`)
    expect(store().notes.get('N.md')!.parsed.frontmatter.cover).toBe(wanted.includes('./') ? `./${name}` : name)
  })
})

/* ------------------------------------------------------------------ *
 * Any vault, any round
 * ------------------------------------------------------------------ */

let seed = 11
const below = (count: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % count
}
const pick = <T,>(from: readonly T[]): T => from[below(from.length)]!

const FOLDERS = ['', '', 'A', 'B', 'A/B', 'A/B/C', 'Größe d']
const NOTES = ['Plan.md', 'Work.md', 'plan b.md', 'Log.2.md', "It's (1).md", '50% off.md', 'x.png.md', 'Ä & ö.md']
const OTHERS = ['x.png', 'y (2).png', 'C# n.pdf', 'z.pdf', 'Plan.canvas']
const join = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`)
const isNote = (path: string): boolean => path.endsWith('.md')

let label = 0

/** A way from the folder of `from` to `to`. */
function wayFrom(from: string, to: string): string {
  const here = from.split('/').slice(0, -1)
  const there = to.split('/')
  while (here.length > 0 && there.length > 1 && here[0] === there[0]) {
    here.shift()
    there.shift()
  }
  return `${here.map(() => '../').join('') || pick(['./', ''])}${there.join('/')}`
}

/** A link a person or another program could write in `from`, with a number to know it by. */
function written(from: string, paths: readonly string[], isProperty = false): string {
  const to = pick(paths)
  const name = to.slice(to.lastIndexOf('/') + 1)
  const whole = pick([name, name, to, `/${to}`, wayFrom(from, to), wayFrom(from, to), `Wrong/${name}`, `../Wrong/${name}`, 'Slip', 'Nowhere'])
  const target = isNote(whole) && below(2) === 0 ? whole.slice(0, -3) : whole
  label += 1
  const kind = isProperty ? 'wiki' : pick(['wiki', 'url', 'url', 'picture', 'ref'])
  const embed = pick(['', '', '!'])
  if (kind === 'wiki') return target.includes('#') ? '' : `${isProperty ? '' : embed}[[${target}${pick(['', '#Part'])}|L${label}]]`
  const coded = pick([
    target.replace(/[%# ()]/g, (sign) => encodeURIComponent(sign).replace('(', '%28').replace(')', '%29')),
    encodeURIComponent(target).replaceAll('%2F', '/').replace(/[()]/g, (sign) => (sign === '(' ? '%28' : '%29')),
    `<${target.replace(/[%#]/g, encodeURIComponent)}>`,
  ])
  const address = `${coded.replace(/>$/, '')}${pick(['', '#part'])}${coded.endsWith('>') ? '>' : ''}`
  if (kind === 'ref') return `\n\n[L${label}]: ${address}\n\n`
  return `${kind === 'picture' ? '!' : ''}[L${label}](${address}${pick(['', ' "t"'])})`
}

/** Every link with a number in a text, and what it leads to. Read by patterns of its own, and not by what is tested. */
function leads(content: string, from: string, idOf: (path: string) => string): Map<string, string | null> {
  const found = new Map<string, string | null>()
  const add = (name: string, target: string, isPicture: boolean): void => {
    const to = leadOf(target, from, store().index, store().attachments, isPicture)
    found.set(name, to === null ? null : idOf(to))
  }
  for (const [, mark, target, name] of content.matchAll(/(!?)\[\[([^[\]|]*)\|(L\d+)\]\]/g)) {
    add(name!, target!.replaceAll("''", "'"), mark === '!' && /\.png(?:#.*)?$/.test(target!))
  }
  for (const [, mark, name, angled, plain] of content.matchAll(/(!?)\[(L\d+)\](?:\(|: )(?:<([^>\n]*)>|([^\s)<]*))/g)) {
    add(name!, plainAddress(angled ?? plain!), mark === '!')
  }
  return found
}

describe('any round of renames, moves, folders and merges', () => {
  it('leaves every link leading where it led', { timeout: 300_000 }, async () => {
    let [seen, moved, merged] = [0, 0, 0]
    const rounds = Number(process.env.LINK_ROUNDS ?? 100)
    for (let round = 0; round < rounds; round += 1) {
      label = 0
      const paths = new Map<string, string>()
      for (let count = 4 + below(9); count > 0; count -= 1) {
        const path = join(pick(FOLDERS), pick(pick([NOTES, NOTES, OTHERS])))
        paths.set(path.toLowerCase(), path)
      }
      const all = [...paths.values()]
      const texts = (from: string, count: number): string => Array.from({ length: count }, () => written(from, all)).join(' and ')
      const files = Object.fromEntries(
        all.map((path) => {
          if (!isNote(path)) return [path, `file ${path}`]
          const quote = (link: string): string => (link === '' ? '1' : `'${link.replaceAll("'", "''")}'`)
          const front = [pick(['', 'aliases: [Slip]\n']), `p${label}: ${quote(written(path, all, true))}\n`, `q${label}:\n  - ${quote(written(path, all, true))}\n`].join('')
          return [path, `---\n${front}---\n${texts(path, 1 + below(6))}\n`]
        }),
      )
      await open(files)
      // No alias here: once two notes are one, nothing tells a canvas which of them had it.
      const boards = ['Board.canvas', 'A/B/Board.canvas'].map((path) => ({ path, text: texts(path, 4).replaceAll('Slip', 'Nowhere') }))
      const ids = new Map(all.map((path) => [path, path]))
      const idOf = (path: string): string => ids.get(path) ?? path

      const everything = () => {
        const found = new Map<string, string | null>()
        for (const note of store().notes.values()) for (const [name, to] of leads(note.content, note.path, idOf)) found.set(name, to)
        for (const board of boards) for (const [name, to] of leads(board.text, board.path, idOf)) found.set(name, to)
        return found
      }
      const was = everything()
      const moves: Move[] = []
      const stop = whenMoved((from, to, joined) => void moves.push({ from, to, joined }))
      const isTaken = (path: string): boolean =>
        [...store().notes.keys(), ...store().attachments.map((file) => file.path)].some((one) => one.toLowerCase() === path.toLowerCase())
      const everyPath = (): string[] => [...store().notes.keys(), ...store().attachments.map((file) => file.path)]
      const move = async (from: string, to: string): Promise<void> => {
        if (from === to || isTaken(to)) return
        expect(await (isNote(from) ? store().renameNote(from, to) : store().renameFile(from, to))).toBe(true)
        ids.set(to, ids.get(from)!)
        ids.delete(from)
        moved += 1
      }
      const became = new Map<string, string>()
      for (let steps = 1 + below(4); steps > 0; steps -= 1) {
        const from = pick(everyPath())
        const what = below(6)
        if (what === 0) {
          // A folder, one after another, as the list of files does it.
          const folder = pick(['A', 'B', 'A/B'])
          const to = pick(['C', 'Größe d/e', 'B/A', ''])
          for (const path of everyPath().filter((one) => one.startsWith(`${folder}/`))) await move(path, join(to, path.slice(folder.length + 1)))
        } else if (what === 1) {
          // There and back, as an undo does it.
          const to = join(pick(FOLDERS), pick(isNote(from) ? NOTES : OTHERS))
          if (!isTaken(to)) {
            await move(from, to)
            await move(to, from)
          }
        } else if (what === 2 && isNote(from)) {
          const into = pick([...store().notes.keys()])
          if (into === from) continue
          const wanted = { from, target: { path: into }, where: pick(['start', 'end'] as const) }
          expect(await mergeNotes(wanted, planMerge(wanted)!, {})).toEqual({ done: true })
          became.set(ids.get(from)!, ids.get(into)!)
          ids.delete(from)
          merged += 1
        } else await move(from, join(pick(FOLDERS), pick(isNote(from) ? NOTES : OTHERS.filter((one) => one.slice(-4) === from.slice(-4)))))
      }
      stop()
      const before = knownBefore(store().notes, store().attachments, moves)
      const relink = relinker(moves, before, { index: store().index, files: store().attachments })
      for (const board of boards) board.text = relink({ nodes: [card('a', 0, 0, { text: board.text })], edges: [] }, board.path).nodes[0]!.text as string

      const is = everything()
      const wanted = [...was].map(([name, to]) => {
        let end = to
        while (end !== null && became.has(end)) end = became.get(end)!
        return [name, end] as const
      })
      seen += wanted.filter(([, to]) => to !== null).length
      const wrong = wanted.filter(([name, to]) => to !== null && is.get(name) !== to).map(([name, to]) => [name, to, is.get(name)])
      expect({ wrong, files, moves, now: wrong.length === 0 ? [] : [...store().notes.values()].map((note) => [note.path, note.content]), boards }).toMatchObject({ wrong: [] })
      useAppStore.setState({ toasts: [] })
    }
    expect(seen).toBeGreaterThan(rounds * 15)
    expect(moved).toBeGreaterThan(rounds)
    expect(merged).toBeGreaterThan(rounds / 10)
  })
})

vi.setConfig({ testTimeout: 30_000 })
