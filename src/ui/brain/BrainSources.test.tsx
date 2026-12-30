/** The notes of an answer beside the brain: how they are named, and what a press on one does. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { BrainSources, notesOf } from './BrainSources'

afterEach(cleanup)

const cited = [
  { path: 'Work/Plan.md', number: 1, at: 0 },
  { path: 'Work/Budget.md', number: 2, at: 40 },
  { path: 'Work/Plan.md', number: 3, at: 200 },
  { path: 'Work/Plan.md', number: 4, at: 300 },
]

it('each note is there once, in the order of its first number, with all its numbers as one says them', () => {
  expect(notesOf(cited).map(({ name, numbers, words }) => [name, numbers, words])).toEqual([
    ['Plan', [1, 3, 4], 'Sources 1, 3 and 4'],
    ['Budget', [2], 'Source 2'],
  ])
  expect(notesOf(cited.slice(0, 3))[0]!.words).toBe('Sources 1 and 3')
  expect(notesOf([])).toEqual([])
})

it('a name that is written from right to left, or turns its direction, stays within its own place', () => {
  // The sign that turns what follows it around: the file could show itself as another one with it.
  const [note] = notesOf([{ path: 'Work/inv\u202Egpj.exe.md', number: 1, at: 0 }])
  expect(note!.name).not.toContain('\u202E')
  const { container } = render(<BrainSources cited={[{ path: 'Work/خطة.md', number: 1, at: 0 }]} onNote={() => {}} onClose={() => {}} />)
  expect(container.querySelector('bdi')?.textContent).toBe('خطة')
})

it('is a list of buttons that say the number and the note, and a button that puts the lights out', () => {
  const onNote = vi.fn()
  const onClose = vi.fn()
  render(<BrainSources cited={cited} onNote={onNote} onClose={onClose} />)
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Source 2, Budget' }))
  expect(onNote).toHaveBeenCalledExactlyOnceWith('Work/Budget.md')
  fireEvent.click(screen.getByRole('button', { name: 'Put out the lights of the sources' }))
  expect(onClose).toHaveBeenCalledOnce()
  // It neither says the question nor the answer.
  expect(screen.getByRole('region', { name: 'Sources, lit in the brain' }).textContent).toBe('Sources, lit in the brain1, 3, 4Plan2Budget')
})
