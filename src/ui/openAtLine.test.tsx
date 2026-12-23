import { cleanup, fireEvent, render } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { BacklinksPanel } from './BacklinksPanel'
import { SearchPanel } from './SearchPanel'

const PRISTINE = useAppStore.getState()
const HIDDEN = 'Hidden.md'

const FILES = {
  'Home.md': '# Home',
  [HIDDEN]: 'one\ntwo\nthe zebra of [[Home]]\n',
}

/** A pane as the workspace draws it, with a view in it that hears of lines from now on. */
function draw(view: string, seen: unknown[], pane = useAppStore.getState().activePaneId): void {
  const box = document.createElement('section')
  box.dataset.paneId = pane
  box.innerHTML = `<div class="${view}"></div>`
  document.body.append(box)
  window.addEventListener('spacelink:reveal-line', (event) => seen.push((event as CustomEvent).detail), { signal: gone.signal })
}
let gone: AbortController

beforeEach(async () => {
  gone = new AbortController()
  useAppStore.setState(PRISTINE, true)
  await useAppStore.getState().openVault(createMemoryVault(FILES))
  useAppStore.setState({ searchQuery: 'zebra', sidebarPanel: 'search' })
  vi.useFakeTimers()
})
afterEach(() => {
  gone.abort()
  cleanup()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const clickHit = (): void => {
  const { container } = render(<SearchPanel />)
  fireEvent.click(container.querySelector('.search-match')!)
}
const clickBacklink = (): void => {
  const { container } = render(<BacklinksPanel path="Home.md" />)
  fireEvent.click(container.querySelector('.backlink-context')!)
}
const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))

describe('a line that is asked for while the editor is still being loaded', () => {
  it.each([
    ['a search hit', clickHit],
    ['a backlink', clickBacklink],
  ])('is gone to once the editor is there, from %s', (_from, click) => {
    click()
    expect(useAppStore.getState().activeTab()).toMatchObject({ path: HIDDEN, mode: 'edit' })
    wait(2_000)
    const seen: unknown[] = []
    draw('cm-editor', seen)
    wait(100)
    expect(seen).toEqual([{ path: HIDDEN, line: 2 }])
    // And once only: whoever scrolls on is not taken back.
    wait(10_000)
    expect(seen).toHaveLength(1)
  })

  it('waits for the editor beside a preview that is there already, and beside another pane', () => {
    const { activePaneId, setViewMode } = useAppStore.getState()
    useAppStore.getState().openPath('Home.md')
    setViewMode('split')
    draw('markdown-preview', [], activePaneId)
    draw('cm-editor', [], 'another-pane')
    clickHit()
    wait(1_000)
    const seen: unknown[] = []
    draw('cm-editor', seen)
    wait(100)
    expect(seen).toEqual([{ path: HIDDEN, line: 2 }])
  })

  it('is forgotten when the reader goes elsewhere meanwhile', () => {
    clickHit()
    wait(100)
    act(() => useAppStore.getState().openPath('Home.md'))
    wait(100)
    act(() => useAppStore.getState().openPath(HIDDEN))
    const seen: unknown[] = []
    draw('cm-editor', seen)
    wait(1_000)
    expect(seen).toEqual([])
  })
})
