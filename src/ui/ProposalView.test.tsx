import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Proposal, VaultHistory } from '../types'
import { ProposalView } from './ProposalView'

const suggested = (path: string, more: Partial<Proposal> = {}): Proposal => ({ id: path, time: 1, action: 'create', path, actor: { type: 'ai', name: 'Helper' }, state: 'waiting', ...more }) as Proposal

/** What the picture of a suggestion is shown by, when its bytes came with `type`. */
async function shownBy(proposal: Proposal, bytes: string, type: string) {
  const data = new Blob([bytes], { type })
  const history = { proposalText: async () => data, present: async () => ({ data, hash: 'h' }) } as unknown as VaultHistory
  const { container, unmount } = render(<ProposalView history={history} proposal={proposal} waits onBack={vi.fn()} onDone={vi.fn()} />)
  const address = await waitFor(() => container.querySelector('img')!.src)
  return { address, unmount }
}

let made: Blob[]
beforeEach(() => {
  made = []
  URL.createObjectURL = vi.fn((blob: Blob) => `blob:app/${made.push(blob)}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(URL, 'createObjectURL')
  Reflect.deleteProperty(URL, 'revokeObjectURL')
})

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>localStorage</script></svg>'

it.each([
  ['a new file', suggested('drawing.svg')],
  ['a changed file', suggested('Drawing.SVG', { action: 'edit', base: 'h' })],
  ['another name for a file', suggested('drawing.svg', { action: 'rename', from: 'notes.txt', base: 'h' })],
])('shows a suggested SVG by an address that has no part in the app: %s', async (_, proposal) => {
  const { address, unmount } = await shownBy(proposal, SVG, 'image/svg+xml')
  expect(address).toMatch(/^data:image\/svg\+xml/)
  unmount()
  expect(made).toEqual([])
  expect(URL.revokeObjectURL).not.toHaveBeenCalled()
})

it('takes the type of a suggested picture from its name, not from what came with it', async () => {
  const { address, unmount } = await shownBy(suggested('cat.png'), '<script>1</script>', 'text/html')
  expect(address).toBe('blob:app/1')
  expect(made[0]!.type).toBe('image/png')
  unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:app/1')
})

it('says the reason that came with it in the words of the AI, as text and not as Markdown', () => {
  const history = { proposalText: async () => new Blob(['x']), present: async () => null } as unknown as VaultHistory
  const show = (proposal: Proposal) => <ProposalView history={history} proposal={proposal} waits onBack={vi.fn()} onDone={vi.fn()} />
  const { rerender } = render(show(suggested('Plan.md', { why: 'The **contract** runs until June. <b>Now</b>' })))
  expect(screen.getByText('Reason given: "The **contract** runs until June. <b>Now</b>"')).toBeTruthy()
  rerender(show(suggested('Plan.md')))
  expect(screen.queryByText(/Reason given/)).toBeNull()
})
