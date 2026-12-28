import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../state/store'
import { openAppLink } from './appLinks'

describe('a link into the app', () => {
  beforeEach(() => useAppStore.setState({ searchQuery: '', toasts: [], sidebarPanel: 'files' }))

  it('searches for words', async () => {
    expect(openAppLink(`spacelink:search?q=${encodeURIComponent('tag:plan a/b')}`)).toBe(true)
    await vi.waitFor(() => expect(useAppStore.getState().searchQuery).toBe('tag:plan a/b'))
    expect(useAppStore.getState().sidebarPanel).toBe('search')
  })

  it('opens the views of all notes', () => {
    expect(openAppLink('spacelink:brain')).toBe(true)
    expect(useAppStore.getState().activeTab()?.kind).toBe('brain')
    expect(openAppLink('spacelink:graph')).toBe(true)
    expect(useAppStore.getState().activeTab()?.kind).toBe('graph')
    expect(useAppStore.getState().searchQuery).toBe('')
  })

  it('does not run a pattern somebody wrote into a note', async () => {
    expect(openAppLink(`spacelink:search?q=${encodeURIComponent('plan /(a+)+$/')}`)).toBe(true)
    await vi.waitFor(() =>
      expect(useAppStore.getState().toasts.at(-1)?.message).toBe(
        'This link holds a search pattern. SpaceLink runs those only when you type them.',
      ),
    )
    expect(useAppStore.getState().searchQuery).toBe('')
  })
})
