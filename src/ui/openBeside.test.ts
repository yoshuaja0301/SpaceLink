import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { openBeside } from './openBeside'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const kinds = () => store().panes.map(({ tabs }) => tabs.map(({ kind, path }) => path ?? kind))
const active = () => store().panes.findIndex(({ id }) => id === store().activePaneId)

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await store().openVault(createMemoryVault({ 'Home.md': '# Home', 'Plan.md': 'Plan.' }))
  store().openPath('Home.md')
})
afterEach(() => vi.unstubAllGlobals())

it('opens a view in a new pane, with nothing else in it', () => {
  openBeside('ask')
  expect(kinds()).toEqual([['Home.md'], ['ask']])
  expect(active()).toBe(1)
})

it('goes to the pane it is in already, and opens no second one', () => {
  openBeside('ask')
  store().setActivePane(store().panes[0]!.id)
  openBeside('ask')
  expect(kinds()).toEqual([['Home.md'], ['ask']])
  expect(active()).toBe(1)
})

it('takes the other pane when there is one, beside what it holds', () => {
  store().splitPane()
  store().openPath('Plan.md')
  store().setActivePane(store().panes[0]!.id)
  openBeside('brain')
  expect(kinds()[0]).toEqual(['Home.md'])
  expect(kinds()[1]).toContain('brain')
  expect(kinds()[1]).toContain('Plan.md')
})

it('comes to the front on a phone', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') }))
  openBeside('ask')
  expect(store().panes).toHaveLength(1)
  expect(kinds()[0]).toContain('ask')
})
