import { describe, expect, it } from 'vitest'
import { renameTagInBase, renameTagInFormula, usesTagOtherwise } from './baseTags'

describe('in a formula', () => {
  const now = (source: string): string => renameTagInFormula(source, 'work', 'job')

  it.each([
    ['file.hasTag("work")', 'file.hasTag("job")'],
    [`file.hasTag('work', "#Work/plan", "home")`, `file.hasTag('job', "#job/plan", "home")`],
    ['!file.hasTag("work") && file.name != "work"', '!file.hasTag("job") && file.name != "work"'],
    ['file.tags.contains("work")', 'file.tags.contains("job")'],
    ['tags.containsAny("work", "x") || note.tags.containsAll("work")', 'tags.containsAny("job", "x") || note.tags.containsAll("job")'],
    ['file.tags == "work"', 'file.tags == "job"'],
    ['file.tags[0] != "#work"', 'file.tags[0] != "#job"'],
    ['"work" == file.tags[0]', '"job" == file.tags[0]'],
    ['if(file.hasTag("work"), "work", file.tags.length)', 'if(file.hasTag("job"), "work", file.tags.length)'],
    ['this.file.hasTag( "work" )', 'this.file.hasTag( "job" )'],
    ['note["tags"].contains("work")', 'note["tags"].contains("job")'],
    ['"work" == note["tags"][0]', '"job" == note["tags"][0]'],
    ['note["name"].contains("work")', 'note["name"].contains("work")'],
  ])('%s', (source, wanted) => expect(now(source)).toBe(wanted))

  it.each([
    'file.hasTag("workshop")',
    'status == "work"',
    'other.tags.contains("work")',
    'x.contains("work")',
    'file.hasProperty("work")',
    'file.hasTag(if(x, "work", "home"))',
    'file.hasTag("\\u0077ork")',
    '{tags: "work"}',
    'file.hasTag("work',
  ])('leaves %s', (source) => expect(now(source)).toBe(source))
})

const BASE = `# Mine
filters:
  and:
    - file.hasTag("work") # those
    - 'file.hasTag(''work/plan'')'
    - or: ["file.tags.contains(\\"work\\")", status == "work"]
formulas:
  long: |
    if(file.hasTag("work"),
      "work", "no")
  folded: >-
    file.hasTag("a",
    "work")
properties:
  work:
    displayName: work
views:
  - type: table
    name: work
    filters: "!file.hasTag('work')"
    order: [work, file.name]
`

describe('in a base', () => {
  const now = (text: string, from = 'work', to = 'job'): string | null => renameTagInBase(text, from, to)

  it('changes the word where it is asked for, and nothing around it', () => {
    expect(now(BASE)).toBe(`# Mine
filters:
  and:
    - file.hasTag("job") # those
    - 'file.hasTag(''job/plan'')'
    - or: ["file.tags.contains(\\"job\\")", status == "work"]
formulas:
  long: |
    if(file.hasTag("job"),
      "work", "no")
  folded: >-
    file.hasTag("a",
    "job")
properties:
  work:
    displayName: work
views:
  - type: table
    name: work
    filters: "!file.hasTag('job')"
    order: [work, file.name]
`)
  })

  it('goes back to what it was', () => {
    expect(now(now(BASE)!, 'job', 'work')).toBe(BASE)
  })

  it('keeps line ends and the mark at the start', () => {
    expect(now('\uFEFFfilters: file.hasTag("work")\r\nviews: []\r\n')).toBe('\uFEFFfilters: file.hasTag("job")\r\nviews: []\r\n')
  })

  it('is the same text where the tag is not used, or it is no base', () => {
    for (const text of ['', 'filters: file.hasTag("workshop")\n', 'filters: status == "work"\n', 'filters: [file.hasTag("work"\n', '- tag\n']) {
      expect(now(text)).toBe(text)
    }
  })

  it('leaves one where the word is spelled in another way', () => {
    expect(now('filters: "file.hasTag(\\"\\x77ork\\")"\n')).toBeNull()
  })

  it('changes what an alias stands for once', () => {
    expect(now('formulas:\n  a: &one file.hasTag("work")\n  b: *one\n')).toBe('formulas:\n  a: &one file.hasTag("job")\n  b: *one\n')
  })

  it('tells which use it in another way', () => {
    expect(usesTagOtherwise(BASE, 'work')).toBe(true)
    expect(usesTagOtherwise('formulas:\n  a: file.tags.join(" ") == "work"\n', '#work')).toBe(true)
    expect(usesTagOtherwise('filters: file.hasTag("work")\nformulas:\n  a: status == "work"\n', 'work')).toBe(false)
    expect(usesTagOtherwise('nothing: [', 'work')).toBe(false)
  })

  it('ends soon for one made to be slow', () => {
    const start = performance.now()
    now(`formulas:\n${Array.from({ length: 100 }, (_, at) => `  f${at}: file.hasTag(${'"work", '.repeat(1_200)}"work")\n`).join('')}`)
    now(`formulas:\n${Array.from({ length: 50 }, (_, at) => `  f${at}: ${'file.hasTag('.repeat(800)}\n`).join('')}`)
    expect(performance.now() - start).toBeLessThan(6_000)
  })
})
