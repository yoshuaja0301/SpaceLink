import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { DiffView, diffParts } from './DiffView'

const text = (count: number): string[] => Array.from({ length: count }, (_, index) => `line ${index + 1}`)
const lines = (): string[] => [...document.querySelectorAll('.diff-line')].map((line) => line.textContent ?? '')

afterEach(cleanup)

describe('DiffView', () => {
  it('shows a changed line with its sign and its word, and only a few lines around it', () => {
    const old = text(20)
    const now = old.with(9, 'line ten')
    render(<DiffView before={`${old.join('\n')}\n`} after={`${now.join('\n')}\n`} />)
    expect(lines()).toEqual(['line 7', 'line 8', 'line 9', '−Removed: line 10', '+Added: line ten', 'line 11', 'line 12', 'line 13'])
    expect([...document.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['10', 'ten'])
    fireEvent.click(screen.getByRole('button', { name: 'Show 6 lines that stayed the same' }))
    expect(lines().slice(0, 7)).toEqual(text(7))
  })

  it('shows a gap of one line rather than a button for it', () => {
    const old = text(9)
    expect(diffParts(old.join('\n'), old.with(0, 'x').with(8, 'y').join('\n')).some((part) => 'skipped' in part)).toBe(false)
  })

  it('says so when only the line endings are others, or nothing is', () => {
    const { rerender } = render(<DiffView before={'a\r\nb\r\n'} after={'a\nb\n'} />)
    expect(screen.getByText('Only the way lines end was changed. The words are the same.')).toBeTruthy()
    rerender(<DiffView before="a" after="a" />)
    expect(screen.getByText('The text is the same.')).toBeTruthy()
    rerender(<DiffView before={null} after="" />)
    expect(screen.getByText('The text is empty.')).toBeTruthy()
  })

  it('shows the text as it is when nobody knows what was before', () => {
    render(<DiffView before={null} after={'a\n\nb\n'} />)
    expect(screen.getByRole('group', { name: 'The text after this change' })).toBeTruthy()
    expect(lines()).toEqual(['a', ' ', 'b'])
  })

  it('draws the rest of a very long one when it is asked for', () => {
    render(<DiffView before="" after={text(1000).join('\n')} />)
    expect(lines()).toHaveLength(600)
    fireEvent.click(screen.getByRole('button', { name: 'Show 400 more lines' }))
    expect(lines()).toHaveLength(1000)
  })
})
