import { describe, expect, it } from 'vitest'

import type { WorkspaceLayout } from '../types'
import { MAX_NAME, MAX_WORKSPACES, withWorkspace, withoutWorkspace, workspacesIn } from './workspaces'

const LAYOUT: WorkspaceLayout = {
  panes: [
    { tabs: [{ kind: 'note', path: 'A.md', mode: 'split', pinned: true }, { kind: 'base', path: 'B.base', subpath: 'Shelf', mode: 'preview', pinned: false }], active: 1 },
    { tabs: [{ kind: 'graph', path: null, mode: 'preview', pinned: false }], active: 0 },
  ],
  activePane: 1,
  widths: [400, 300],
  sidebar: { panel: null, width: 250 },
  rightSidebar: { open: true, width: 300, tab: 'outline' },
}

describe('the kept layouts', () => {
  it('come back as they were saved', () => {
    const entries = withWorkspace([], ' Writing ', LAYOUT)!
    expect(workspacesIn(entries)).toEqual([{ name: 'Writing', layout: LAYOUT }])
  })

  it('has one for a name, and it keeps its place', () => {
    const first = withWorkspace(withWorkspace([], 'One', LAYOUT)!, 'Two', LAYOUT)!
    const second = withWorkspace(first, 'one', { ...LAYOUT, activePane: 0 })!
    expect(workspacesIn(second).map(({ name, layout }) => [name, layout.activePane])).toEqual([['one', 0], ['Two', 1]])
    expect(workspacesIn(withoutWorkspace(second, 'ONE')).map(({ name }) => name)).toEqual(['Two'])
  })

  it('holds fifty, and then only replaces', () => {
    let entries: string[] = []
    for (let i = 0; i < MAX_WORKSPACES; i += 1) entries = withWorkspace(entries, `W${i}`, LAYOUT)!
    expect(withWorkspace(entries, 'More', LAYOUT)).toBeNull()
    expect(withWorkspace(entries, 'w3', LAYOUT)).toHaveLength(MAX_WORKSPACES)
  })

  it.each([
    ['no JSON', 'x{'],
    ['a list', '[]'],
    ['no name', JSON.stringify({ name: ' ', layout: LAYOUT })],
    ['no panes', JSON.stringify({ name: 'a', layout: { ...LAYOUT, panes: [] } })],
    ['a kind of tab that is not known', JSON.stringify({ name: 'a', layout: { ...LAYOUT, panes: [{ tabs: [{ kind: 'toString', path: null, mode: 'edit' }], active: 0 }] } })],
    ['a path that is no text', JSON.stringify({ name: 'a', layout: { ...LAYOUT, panes: [{ tabs: [{ kind: 'note', path: {}, mode: 'edit' }], active: 0 }] } })],
    ['a width that is no number', JSON.stringify({ name: 'a', layout: { ...LAYOUT, sidebar: { panel: 'files', width: 'x' } } })],
  ])('leaves out an entry with %s, and does not lose it', (_what, bad) => {
    const entries = withWorkspace([bad], 'Good', LAYOUT)!
    expect(workspacesIn(entries).map(({ name }) => name)).toEqual(['Good'])
    expect(withoutWorkspace(entries, 'Good')).toEqual([bad])
  })

  it('opens one with a tab that has no view here, without that tab, and keeps it for the version that has one', () => {
    const tab = (kind: string, path: string | null = null) => ({ kind, path, mode: 'preview', pinned: false })
    const entry = (panes: unknown): string => JSON.stringify({ name: 'Later', layout: { ...LAYOUT, panes } })
    const read = (panes: unknown) => workspacesIn([entry(panes)])[0]!.layout.panes.map(({ tabs, active }) => [tabs.map(({ kind, path }) => path ?? kind), active])

    // The one in front stays in front; where it is the one that goes, the next takes its place.
    const tabs = [tab('control'), tab('note', 'A.md'), tab('past'), tab('note', 'B.md'), tab('control')]
    expect([0, 1, 2, 3, 4].map((active) => read([{ tabs, active }])[0])).toEqual(
      [0, 0, 1, 1, 1].map((active) => [['A.md', 'B.md'], active]),
    )
    // A pane that had nothing else is still there, and empty.
    expect(read([{ tabs: [tab('past')], active: 0 }, { tabs: [tab('graph')], active: 0 }])).toEqual([[['note'], 0], [['graph'], 0]])

    const kept = entry([{ tabs, active: 2 }])
    expect(withWorkspace([kept], 'Another', LAYOUT)![0]).toBe(kept)
  })

  it('has two of one name, as an older version that could not read the first leaves them, each for itself', () => {
    const entry = (name: string, activePane: number): string => JSON.stringify({ name, layout: { ...LAYOUT, activePane }, more: 1 })
    const shown = (entries: readonly string[]) => workspacesIn(entries).map(({ name, layout }) => [name, layout.activePane])
    const two = [entry('Brain', 1), entry('brain', 0), entry('Other', 0)]
    expect(shown(two)).toEqual([['Brain', 1], ['brain 2', 0], ['Other', 0]])
    // Whichever is deleted, the other is still there, and still has the name it had.
    expect(shown(withoutWorkspace(two, 'brain 2'))).toEqual([['Brain', 1], ['Other', 0]])
    const later = withoutWorkspace(two, 'Brain')
    expect(shown(later)).toEqual([['brain 2', 0], ['Other', 0]])
    expect(JSON.parse(later[0]!)).toMatchObject({ more: 1 })
    expect(shown(withWorkspace(two, 'brain 2', LAYOUT)!)).toEqual([['Brain', 1], ['brain 2', 1], ['Other', 0]])
    expect(shown(withWorkspace(two, 'Brain', { ...LAYOUT, activePane: 0 })!)).toEqual([['Brain', 0], ['brain 2', 0], ['Other', 0]])

    // A number that is taken is passed over, and a name as long as may be keeps room for one.
    expect(shown([entry('A', 0), entry('a 2', 0), entry('A', 1), entry('A', 0)]).map(([name]) => name)).toEqual(['A', 'a 2', 'A 3', 'A 4'])
    const long = 'x'.repeat(MAX_NAME)
    const [, second] = workspacesIn([entry(long, 0), entry(long, 1)])
    expect(second!.name.length).toBeLessThanOrEqual(MAX_NAME)
    expect(withoutWorkspace([entry(long, 0), entry(long, 1)], second!.name)).toEqual([entry(long, 0)])
  })

  it('makes up for small things that are wrong', () => {
    const odd = { ...LAYOUT, widths: ['a'], activePane: -1, extra: 1, panes: [{ tabs: [{ kind: 'note', path: 'A.md', mode: 'edit', id: 'x' }], active: 'z' }] }
    expect(workspacesIn([JSON.stringify({ name: 'a', layout: odd })])[0]!.layout).toMatchObject({
      widths: [],
      activePane: 0,
      panes: [{ tabs: [{ kind: 'note', path: 'A.md', mode: 'edit', pinned: false }], active: 0 }],
    })
  })

  it('has the rows and their heights, which an older version leaves out', () => {
    const pane = LAYOUT.panes[1]!
    const rows: WorkspaceLayout = { ...LAYOUT, panes: [pane, { ...pane, under: true }, pane], widths: [400, 400, 300], heights: [200, 500, 700] }
    const [entry] = withWorkspace([], 'Rows', rows)!
    expect(workspacesIn([entry!])[0]!.layout).toEqual(rows)

    // The first pane begins a column, and a column has two.
    const odd = { ...rows, panes: [pane, pane, pane].map((one) => ({ ...one, under: true })), heights: ['a'] }
    const { layout } = workspacesIn([JSON.stringify({ name: 'a', layout: odd })])[0]!
    expect(layout.panes.map(({ under }) => under)).toEqual([undefined, true, undefined])
    expect(layout).not.toHaveProperty('heights')
  })

  it('opens one kept by 0.4 as it was', () => {
    const kept =
      '{"name":"Old","layout":{"panes":[{"tabs":[{"kind":"note","path":"A.md","mode":"edit","pinned":false}],"active":0},{"tabs":[{"kind":"note","path":"B.md","mode":"preview","pinned":false}],"active":0}],"activePane":1,"widths":[500,300],"sidebar":{"panel":"files","width":260},"rightSidebar":{"open":false,"width":300,"tab":"outline"}}}'
    expect(workspacesIn([kept])[0]!.layout).toEqual((JSON.parse(kept) as { layout: unknown }).layout)
  })
})
