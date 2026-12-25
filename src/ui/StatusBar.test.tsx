import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { setSelected } from './editor/selected'
import { StatusBar } from './StatusBar'

const store = () => useAppStore.getState()

beforeEach(async () => {
  await store().openVault(createMemoryVault({ 'Note.md': 'one two three four five six' }))
  store().openPath('Note.md')
  render(<StatusBar />)
})
afterEach(() => {
  setSelected(store().activePaneId, [])
  cleanup()
})

it('says how many of the words are selected, over all pieces, and all of them again afterwards', () => {
  expect(screen.getByText('6 words')).toBeTruthy()
  act(() => setSelected(store().activePaneId, ['one two']))
  expect(screen.getByText('2 of 6 words').title).toBe('')
  act(() => setSelected(store().activePaneId, ['one two', 'five']))
  expect(screen.getByText('3 of 6 words').title).toBe('Selected in 2 places')
  act(() => setSelected(store().activePaneId, []))
  expect(screen.getByText('6 words')).toBeTruthy()
})

it('says nothing of what is selected in another pane', () => {
  act(() => setSelected('another', ['one two']))
  expect(screen.getByText('6 words')).toBeTruthy()
  setSelected('another', [])
})
