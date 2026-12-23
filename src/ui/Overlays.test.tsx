import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lazy } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Overlay, OverlayProps } from './Overlays'
import { Overlays } from './Overlays'

afterEach(cleanup)

function Dialog({ detail, onClose }: OverlayProps): React.JSX.Element {
  return (
    <div role="dialog">
      <span>{(detail as { path: string }).path}</span>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  )
}

const say = (path: string): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new CustomEvent('spacelink:test-dialog', { detail: { path } }))
  })

describe('Overlays', () => {
  it('loads a dialog when it is asked for, with what it was asked', async () => {
    const load = vi.fn(async () => ({ default: Dialog }))
    const overlays: Overlay[] = [{ event: 'spacelink:test-dialog', view: lazy(load) }]
    render(<Overlays overlays={overlays} />)
    expect(load).not.toHaveBeenCalled()

    // The first event is the one that loads it, and must not be lost to it.
    await say('A.md')
    expect((await screen.findByRole('dialog')).textContent).toContain('A.md')
    await say('B.md')
    expect(screen.getByRole('dialog').textContent).toContain('B.md')
    expect(load).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('hears nothing any more once it is gone', async () => {
    const load = vi.fn(async () => ({ default: Dialog }))
    const { unmount } = render(<Overlays overlays={[{ event: 'spacelink:test-dialog', view: lazy(load) }]} />)
    unmount()
    await say('A.md')
    expect(load).not.toHaveBeenCalled()
  })
})
