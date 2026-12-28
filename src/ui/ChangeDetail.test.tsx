/** What is said of one change above what was changed in it. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { ChangeEntry, VaultHistory } from '../types'
import { ChangeDetail } from './ChangeDetail'

afterEach(cleanup)

const history = { list: async () => ({ entries: [], next: null }), text: async () => new Blob(['x']) } as unknown as VaultHistory
const show = (more: Partial<ChangeEntry>): void => {
  const entry = { id: '1', time: 1, action: 'rename', path: 'Plan.md', from: 'Old.md', actor: { id: 'app:helper', kind: 'ai', name: 'Helper' }, undone: false, textKept: true, ...more } as ChangeEntry
  render(<ChangeDetail history={history} entry={entry} onBack={vi.fn()} />)
}

it('says the reason that was given, as text and not as Markdown', () => {
  show({ why: 'The [contract](https://x.test) runs until June.' })
  expect(screen.getByText('Reason given: "The [contract](https://x.test) runs until June."')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
})

it('says nothing of a reason where none was given', () => {
  show({})
  expect(screen.getByRole('heading', { name: 'Plan' })).toBeTruthy()
  expect(screen.queryByText(/Reason given/)).toBeNull()
})
