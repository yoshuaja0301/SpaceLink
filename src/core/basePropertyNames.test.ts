import { describe, expect, it } from 'vitest'

import { renameInBase, renameInFormula } from './basePropertyNames'

describe('in a formula', () => {
  const now = (source: string, to = 'state', from = 'status'): string => renameInFormula(source, from, to)

  it('changes the property and nothing that only looks like it', () => {
    expect(now('status == "status" && note.status != status2')).toBe('state == "status" && note.state != status2')
    expect(now('if(status, file.status, formula.status)')).toBe('if(state, file.status, formula.status)')
    expect(now(`note["status"] + this.status + this['status']`)).toBe(`note["state"] + this.state + this['state']`)
    expect(now('other.status + status.length')).toBe('other.status + state.length')
    expect(now('{status: status}')).toBe('{status: state}')
    expect(now('file.hasProperty("status") && x.contains("status")')).toBe('file.hasProperty("state") && x.contains("status")')
    expect(now('"it is status" + /status/.matches(status)')).toBe('"it is status" + /status/.matches(state)')
  })

  it('writes a name that is no word in brackets', () => {
    expect(now('status + note.status', 'my "state"')).toBe('note["my \\"state\\""] + note["my \\"state\\""]')
    expect(now('status', 'value')).toBe('note.value')
    expect(now('note["my state"] == 1', 'state', 'my state')).toBe('note["state"] == 1')
  })

  it('knows the words that mean something in some places', () => {
    expect(now('value + 1', 'price', 'value')).toBe('price + 1')
    expect(now('list.map(value + 1) + note.value', 'price', 'value')).toBe('list.map(value + 1) + note.price')
    expect(now('file.name', 'x', 'file')).toBe('file.name')
    expect(now('note.file', 'x', 'file')).toBe('note.x')
  })

  it('leaves one it cannot read', () => {
    expect(now('status = "x')).toBe('status = "x')
  })
})

const BASE = `# Mine
filters:
  and:
    - status != "done" # not those
    - 'note.status != "x"'
    - or: [status, file.size]
formulas:
  late: if(status == "open", "yes", "no")
  long: |
    status +
      " and " + other
  folded: >-
    status + "x"
summaries:
  mine: values.length
properties:
  note.status:
    displayName: State # shown
    other: kept
  status2: {}
views:
  - type: table
    name: "status"
    filters: status
    order:
      - file.name
      - status   # here
      - "note.status2"
    sort:
      - property: note.status
        direction: DESC
      - status
    groupBy: { property: 'status', direction: ASC }
    summaries:
      status: Unique
    columnSize:
      note.status: 120
  - type: spacelink-calendar
    dateProperty: note.status
    image: status
    unknown: status
`

describe('in a base', () => {
  it('changes each place, and leaves every other character', () => {
    const next = renameInBase(BASE, 'status', 'state')!
    const changed = BASE.split('\n').flatMap((line, i) => (line === next.split('\n')[i] ? [] : [[line.trim(), next.split('\n')[i]!.trim()]]))
    expect(next.split('\n')).toHaveLength(BASE.split('\n').length)
    expect(changed).toEqual([
      ['- status != "done" # not those', '- state != "done" # not those'],
      [`- 'note.status != "x"'`, `- 'note.state != "x"'`],
      ['- or: [status, file.size]', '- or: [state, file.size]'],
      ['late: if(status == "open", "yes", "no")', 'late: if(state == "open", "yes", "no")'],
      ['status +', 'state +'],
      // It is written on lines of its own from here on.
      ['folded: >-', 'folded: |-'],
      ['status + "x"', 'state + "x"'],
      ['note.status:', 'note.state:'],
      ['filters: status', 'filters: state'],
      ['- status   # here', '- state   # here'],
      ['- property: note.status', '- property: note.state'],
      ['- status', '- state'],
      ["groupBy: { property: 'status', direction: ASC }", "groupBy: { property: 'state', direction: ASC }"],
      ['status: Unique', 'state: Unique'],
      ['note.status: 120', 'note.state: 120'],
      ['dateProperty: note.status', 'dateProperty: note.state'],
      ['image: status', 'image: state'],
    ])
    expect(renameInBase(next, 'state', 'status')!.replace('|-', '>-')).toBe(BASE)
  })

  it('writes a name with quotes where it needs them', () => {
    const next = renameInBase('views:\n  - order: [status, file.name]\n    filters: status == 1\n', 'status', 'a, b: #c')!
    expect(next).toBe('views:\n  - order: ["a, b: #c", file.name]\n    filters: "note[\\"a, b: #c\\"] == 1"\n')
    expect(renameInBase('views:\n  - order: [status]\n', 'status', 'file.x')).toBe('views:\n  - order: [note.file.x]\n')
  })

  it('does not make a name twice', () => {
    const text = 'properties:\n  status: {}\n  note.state: {}\nviews:\n  - order: [status, state]\n    sort: [status]\n'
    expect(renameInBase(text, 'status', 'state')).toBe(text.replace('sort: [status]', 'sort: [state]'))
  })

  it('gives the same text where the name is not used, or the file is no base', () => {
    expect(renameInBase(BASE, 'statu', 'x')).toBe(BASE)
    for (const text of ['', 'status', 'views: [', '- status']) expect(renameInBase(text, 'status', 'x')).toBe(text)
  })

  it('keeps line endings, the mark at the start, and anchors', () => {
    expect(renameInBase('\uFEFFviews:\n  - order: &o [status]\n  - order: *o\n', 'status', 'state')).toBe(
      '\uFEFFviews:\n  - order: &o [state]\n  - order: *o\n',
    )
  })
})
