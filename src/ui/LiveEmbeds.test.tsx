import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import type { BaseEmbedProps } from './bases/BaseView'
import { Preview } from './Preview'

// The real one is somebody else's, and needs a whole vault: mostly, what it is given is what counts here.
const { BaseEmbed: RealBase } = await vi.importActual<typeof import('./bases/BaseView')>('./bases/BaseView')
let realBases = false
vi.mock('./bases/BaseView', () => ({
  BaseEmbed: (props: BaseEmbedProps) => {
    if (realBases) return <RealBase {...props} />
    if (JSON.stringify(props).includes('broken')) throw new Error('cannot be drawn')
    return (
      <a className="internal-link" data-href="Home.md" tabIndex={0}>
        {JSON.stringify(props)}
      </a>
    )
  },
}))

const PRISTINE = useAppStore.getState()
const PANE = 'pane-1'
let vault: VaultAdapter
let urls = 0

beforeEach(async () => {
  useAppStore.setState(PRISTINE, true)
  vault = createMemoryVault({ 'Home.md': '# Home', 'files/a.mp3': 'sound', 'files/b.mp3': 'other', 'files/r.pdf': '%PDF-1.7 x', 'files/X.base': 'views: []' })
  await useAppStore.getState().openVault(vault)
  URL.createObjectURL = vi.fn(() => `blob:test/${(urls += 1)}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settle = (): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, 30))))
const edit = (content: string): void => useAppStore.getState().editNotes(new Map([['Home.md', content]]))

async function show(content: string) {
  edit(content)
  const view = render(<Preview path="Home.md" paneId={PANE} />)
  await vi.waitFor(() => expect(view.container.querySelector('.file-embed')).not.toBeNull())
  await settle()
  return {
    ...view,
    write: async (next: string) => {
      act(() => edit(next))
      await settle()
    },
  }
}
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)]

describe('media in a note', () => {
  it('is drawn in its place, under the name of the file', async () => {
    const openFile = vi.spyOn(useAppStore.getState(), 'openFile')
    useAppStore.setState({ openFile })
    await show('a\n\n![[r.pdf#page=3|600x400]]\n\n![[a.mp3]]\n\nb')
    const frame = all('.live-embed iframe')[0]!
    expect(frame.getAttribute('src')).toMatch(/^blob:test\/\d+#page=3$/)
    expect(frame.closest<HTMLElement>('.file-embed-content')!.style.getPropertyValue('--embed-height')).toBe('400px')
    expect(frame.closest<HTMLElement>('.file-embed')!.style.maxWidth).toBe('600px')
    expect(screen.getByLabelText('a.mp3').tagName).toBe('AUDIO')

    fireEvent.click(screen.getByRole('button', { name: 'r.pdf' }))
    expect(openFile).toHaveBeenCalledExactlyOnceWith('files/r.pdf', { newTab: false, subpath: 'page=3' })
  })

  it('keeps its element while the note around it is written, also in the same list', async () => {
    const { write } = await show('one\n\n![[r.pdf]]\n\n- x\n- ![[a.mp3]]\n')
    const [frame] = all('iframe')
    const [player] = all('audio')
    const left = vi.fn()
    new MutationObserver((changes) => changes.forEach(({ removedNodes }) => removedNodes.forEach((node) => node.contains(frame!) && left()))).observe(
      document.body,
      { childList: true, subtree: true },
    )
    await write('one more\n\nand more\n\n![[r.pdf]]\n\n- x, too\n- ![[a.mp3]]\n\nend')
    expect(all('iframe')).toEqual([frame])
    expect(all('audio')).toEqual([player])
    // A frame that is taken out for a moment begins anew at its first page.
    expect(left).not.toHaveBeenCalled()
    expect(all('.markdown-preview')[0]!.textContent).toMatch(/one more\s*and more[^]*x, too[^]*end/)
  })

  it('is right after embeds change places, are doubled and go away', async () => {
    const { write } = await show('![[a.mp3]]\n\n![[b.mp3]]')
    const names = (): string[] => all('audio').map((one) => one.getAttribute('aria-label')!)
    await write('![[b.mp3]]\n\n![[a.mp3]]')
    expect(names()).toEqual(['b.mp3', 'a.mp3'])
    await write('![[b.mp3]]\n\n![[b.mp3]]\n\ntext')
    expect(names()).toEqual(['b.mp3', 'b.mp3'])
    await write('text')
    expect(names()).toEqual([])
    await write('text\n\n![[a.mp3]]')
    expect(names()).toEqual(['a.mp3'])
  })

  it('frees what it read once it is gone', async () => {
    const { write } = await show('![[a.mp3]]')
    const url = all('audio')[0]!.getAttribute('src')
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    await write('text')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url)
  })

  it('is read only when it comes near the screen', async () => {
    let come: (() => void) | undefined
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(told: (seen: { isIntersecting: boolean }[]) => void, options: { rootMargin: string }) {
          expect(options.rootMargin).toBe('600px 0px')
          come = () => told([{ isIntersecting: true }])
        }
        observe(): void {}
        disconnect(): void {}
      },
    )
    const read = vi.spyOn(vault, 'readBinary')
    await show('![[a.mp3]]')
    expect(read).not.toHaveBeenCalled()
    act(() => come!())
    await settle()
    expect(read).toHaveBeenCalledExactlyOnceWith('files/a.mp3')
    expect(all('audio')).toHaveLength(1)
  })

  it('gives a base its view, its text and the note it is in', async () => {
    await show('![[X.base#To read]]\n\n```base\nfilters: "a[0]>1"\n```')
    expect(all('.live-embed-body a').map((one) => JSON.parse(one.textContent!))).toEqual([
      { path: 'files/X.base', viewName: 'To read', self: 'Home.md' },
      { text: 'filters: "a[0]>1"\n', self: 'Home.md' },
    ])
  })

  it.each(['X.base', 'X.base|Books'])('goes on with a base somebody types in when it gets another name: %s', async (written) => {
    const { write } = await show(`one\n\n![[${written}]]\n\ntwo`)
    const field = all('.live-embed-body a')[0]!
    const gone = vi.fn()
    field.addEventListener('blur', gone)
    act(() => field.focus())
    let now = 'X.base'
    for (const next of ['Y.base', 'Z.base']) {
      // As another device does it: the file first, the note that shows it a moment later.
      await vault.rename(`files/${now}`, `files/${next}`)
      await act(() => useAppStore.getState().applyVaultChange({ type: 'rename', from: `files/${now}`, to: `files/${next}` }))
      await settle()
      expect(document.activeElement).toBe(field)
      await write(`one\n\n![[${written.replace('X.base', next)}]]\n\ntwo, and more`)
      expect(document.activeElement).toBe(field)
      expect(JSON.parse(field.textContent!)).toEqual({ path: `files/${next}`, self: 'Home.md' })
      expect(all('.file-embed-name').map((one) => one.textContent)).toEqual([written.includes('|') ? 'Books' : next])
      now = next
    }
    expect(gone).not.toHaveBeenCalled()
    // Whoever only looks at it is told that the note leads nowhere.
    act(() => field.blur())
    await write('one\n\n![[X.base]]')
    expect(all('.live-embed-body')).toEqual([])
  })

  it('goes on with what is typed in a cell of it, too', async () => {
    realBases = true
    try {
      await vault.write('files/X.base', 'views:\n  - type: table\n    order: [file.name, status]\n')
      await vault.write('Pay.md', '---\nstatus: open\n---\n')
      await act(async () => void (await useAppStore.getState().openVault(vault)))
      const { write } = await show('![[X.base]]')
      fireEvent.doubleClick(await screen.findByText('open', {}, { timeout: 5000 }))
      const field = all('.base-field')[0] as HTMLInputElement
      act(() => field.focus())
      await vault.rename('files/X.base', 'files/Y.base')
      await act(() => useAppStore.getState().applyVaultChange({ type: 'rename', from: 'files/X.base', to: 'files/Y.base' }))
      await settle()
      expect(document.activeElement).toBe(field)
      await write('![[Y.base]]')
      expect(document.activeElement).toBe(field)
      fireEvent.change(field, { target: { value: 'done' } })
      fireEvent.keyDown(field, { key: 'Enter' })
      await vi.waitFor(async () => expect(await vault.read('Pay.md')).toContain('status: done'))
    } finally {
      realBases = false
    }
  })

  it('leaves the links in an embed to the embed', async () => {
    const openLink = vi.fn()
    useAppStore.setState({ openLink })
    await show('![[X.base]]')
    fireEvent.click(all('.live-embed-body a')[0]!)
    expect(openLink).not.toHaveBeenCalled()
  })

  it('one that cannot be drawn takes nothing else along', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await show('before\n\n```base\nbroken\n```\n\n![[a.mp3]]')
    expect(screen.getByRole('alert').textContent).toContain('This could not be shown')
    expect(all('audio')).toHaveLength(1)
    expect(all('.markdown-preview')[0]!.textContent).toContain('before')
  })

  it('offers a file the browser cannot play as a download', async () => {
    await show('![[a.mp3]]')
    fireEvent.error(all('audio')[0]!)
    expect(screen.getByRole('status').textContent).toContain('This browser cannot play this file.')
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy()
  })
})

describe('spacelink: links in a note', () => {
  it('open the search, a folder and the graph', async () => {
    const [openTable, openView] = [vi.fn(), vi.fn()]
    useAppStore.setState({ openTable, openView, sidebarPanel: 'files' })
    edit('[s](spacelink:search?q=tag%3Aidea) [f](spacelink:folder?path=Books) [g](spacelink:graph)')
    render(<Preview path="Home.md" paneId={PANE} />)
    for (const name of ['s', 'f', 'g']) fireEvent.click(screen.getByText(name))
    await waitFor(() => expect(useAppStore.getState()).toMatchObject({ sidebarPanel: 'search', searchQuery: 'tag:idea' }))
    expect(openTable).toHaveBeenCalledExactlyOnceWith('Books')
    expect(openView).toHaveBeenCalledExactlyOnceWith('graph')
  })
})

describe('a canvas in a note', () => {
  const PLAN = JSON.stringify({
    nodes: [
      { id: 'a', type: 'text', text: '<img src="https://spy.test/a.png">', x: 0, y: 0, width: 200, height: 100 },
      { id: 'b', type: 'text', text: 'Second', x: 300, y: 0, width: 200, height: 100 },
    ],
    edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }],
  })

  it('is a picture of it that opens it, and asks no website for anything', async () => {
    await vault.write('files/Plan.canvas', PLAN)
    await act(async () => void (await useAppStore.getState().openVault(vault)))
    const openFile = vi.spyOn(useAppStore.getState(), 'openFile')
    useAppStore.setState({ openFile })
    await show('![[Plan.canvas]]')
    const button = await screen.findByRole('button', { name: 'Open files/Plan.canvas, 2 cards and 1 arrow' })
    expect(button.querySelector('svg')!.textContent).toContain('Second')
    expect(button.querySelector('image, img, a, [href]')).toBeNull()
    fireEvent.click(button)
    expect(openFile).toHaveBeenCalledTimes(1)
    expect(openFile.mock.calls[0]![0]).toBe('files/Plan.canvas')
  })
})
