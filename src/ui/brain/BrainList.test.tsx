/** The sentences of the list, and where the names in them lead. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Happening } from '../../core/brain/lights'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { groupsOf } from '../../core/brain/words'
import { Sentence } from './BrainList'

const PRISTINE = useAppStore.getState()
const LONG = `Work/${'A very long name of a note '.repeat(6).trim()}.md`
const claude = { key: 'ai:claude-code', kind: 'ai', name: 'Claude Code' } as const
const one = (more: Partial<Happening>): Happening => ({ word: 'changed', at: 0, who: claude, note: 'Work/Plan.md', ...more })

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await useAppStore.getState().openVault(createMemoryVault({ 'Work/Plan.md': '# Plan\n', 'Home.md': '# Home\n', [LONG]: '# Long\n' }))
})
afterEach(cleanup)

const show = (more: Partial<Happening>) => {
  const onOpen = vi.fn()
  const { container } = render(<Sentence one={one(more)} onOpen={onOpen} />)
  return { onOpen, text: container.textContent, links: screen.queryAllByRole('link').map((link) => link.textContent) }
}

it('both names of a link lead to their notes, in this tab or in a new one', () => {
  const { onOpen, text, links } = show({ word: 'link', to: 'Home.md' })
  expect(text).toBe('Claude Code linked "Plan" to "Home".')
  expect(links).toEqual(['Plan', 'Home'])
  fireEvent.click(screen.getByRole('link', { name: 'Home' }), { ctrlKey: true })
  expect(onOpen).toHaveBeenLastCalledWith('Home.md', 'new')
  fireEvent.keyDown(screen.getByRole('link', { name: 'Plan' }), { key: 'Enter' })
  expect(onOpen).toHaveBeenLastCalledWith('Work/Plan.md', 'here')
  fireEvent.keyDown(screen.getByRole('link', { name: 'Plan' }), { key: 'a' })
  expect(onOpen).toHaveBeenCalledTimes(2)
})

it('a note that is gone is named and leads nowhere, and only its new name does', () => {
  expect(show({ word: 'renamed', note: 'Work/Idea.md', to: 'Work/Plan.md' })).toMatchObject({ text: 'Claude Code renamed "Idea" to "Plan".', links: ['Plan'] })
  cleanup()
  expect(show({ word: 'removed', note: 'Work/Gone.md' })).toMatchObject({ text: 'Claude Code deleted "Gone".', links: [] })
})

it('one that only moved is named once, and that leads to where it is', () => {
  expect(show({ word: 'renamed', note: 'Old/Plan.md', to: 'Work/Plan.md' })).toMatchObject({ text: 'Claude Code moved "Plan" to "Work".', links: ['Plan'] })
  cleanup()
  // One that is gone does not take the place of the way to the other.
  expect(show({ word: 'renamed', note: 'Work/Idea.md', to: LONG }).links).toEqual(['Show the note'])
})

it('each name stands for itself, whichever way it is written, also of a note that is gone', () => {
  const { container } = render(<Sentence one={one({ word: 'link', note: 'Work/Gone.md', to: 'Home.md' })} onOpen={() => {}} />)
  expect([...container.querySelectorAll('bdi')].map((name) => name.textContent)).toEqual(['Gone', 'Home'])
})

it('a name with quotes in it, or one that is written from the right, leads to its note as well', async () => {
  await useAppStore.getState().openVault(createMemoryVault({ 'The "big" plan.md': '# Big\n', 'תוכנית.md': '# Plan\n' }))
  const { container } = render(<Sentence one={one({ word: 'link', note: 'The "big" plan.md', to: 'תוכנית.md' })} onOpen={() => {}} />)
  expect([...container.querySelectorAll('bdi [role="link"]')].map((link) => link.textContent)).toEqual(['The "big" plan', 'תוכנית'])
})

it('a name too long for the sentence has a link of its own', () => {
  const { text, links } = show({ note: LONG })
  expect(text!.length).toBeLessThan(120)
  expect(links).toHaveLength(1)
})

it('only what came in one go, of one app and of one kind, is one line', () => {
  const many = { many: true } as const
  const other = { key: 'ai:codex', kind: 'ai', name: 'Codex CLI' } as const
  const all = [one(many), one(many), one({ ...many, who: other }), one({ ...many, word: 'made' }), one({}), one({})]
  expect(groupsOf(all).map(({ length }) => length)).toEqual([2, 1, 1, 1, 1])
})
