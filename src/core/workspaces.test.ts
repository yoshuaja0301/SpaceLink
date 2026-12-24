import { describe, expect, it } from 'vitest'

import type { WorkspaceLayout } from '../types'
import { MAX_WORKSPACES, withWorkspace, withoutWorkspace, workspacesIn } from './workspaces'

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

  it('makes up for small things that are wrong', () => {
    const odd = { ...LAYOUT, widths: ['a'], activePane: -1, extra: 1, panes: [{ tabs: [{ kind: 'note', path: 'A.md', mode: 'edit', id: 'x' }], active: 'z' }] }
    expect(workspacesIn([JSON.stringify({ name: 'a', layout: odd })])[0]!.layout).toMatchObject({
      widths: [],
      activePane: 0,
      panes: [{ tabs: [{ kind: 'note', path: 'A.md', mode: 'edit', pinned: false }], active: 0 }],
    })
  })
})
