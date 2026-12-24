/** The review as a person uses it: with a mouse, with keys alone, and while other devices settle the same. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { Access, VaultAdapter } from '../types'
import { ReviewPanel } from './ReviewPanel'
import { TaskBoard } from './TaskBoard'
import { useReview } from './reviewState'
import { startTestServer } from './testing/syncServer'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const text = (path: string): string | undefined => store().notes.get(path)?.content
const toasts = (): string[] => store().toasts.map(({ message }) => message)

const FILES: Record<string, string> = {
  'Home.md': '# Home\n\n## Prices\n',
  'Memory/Shop.md': '# Shop\n\n- Hosting: Hetzner\n',
  'Memory/Servers.md': '# Servers\n\n- Shop hosting: Netlify\n',
  'Plan.md': '# Plan\n\nSee [[Home#Prizes]] first.\n\n- [ ] Call the bank (due 2020-01-02)\n- [ ] Water the plants (due 2099-01-02)\n',
  'Memory/Tasks/Move.md': '---\ntype: task\nstatus: todo\nneeds: "[[Gone for good]]"\n---\n# Move the site\n',
}

/** Overdue for a year at most: the dates follow the day of the test. */
const files = (): Record<string, string> => {
  const at = new Date()
  at.setDate(at.getDate() - 3)
  const two = (part: number): string => String(part).padStart(2, '0')
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  return Object.fromEntries(Object.entries(FILES).map(([path, one]) => [path, one.replace('2020-01-02', day)]))
}

async function open(vault: VaultAdapter = createMemoryVault(files(), { name: 'Test vault' })): Promise<void> {
  await store().openVault(vault)
  store().openView('review')
  render(<ReviewPanel />)
  await waitFor(() => expect(useReview.getState().report).not.toBeNull())
}
const sentences = (): string[] => [...document.querySelectorAll('.review-text')].map((one) => one.textContent!)
const item = (part: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name: part }).closest('li')!
const HOST = /in one place and/
const LINK = /has no heading "Prizes"/
const BOX = /is not ticked: Call the bank/
const STUCK = /there is no such note/
const press = (part: string | RegExp, name: string): void => void fireEvent.click(within(item(part)).getByRole('button', { name }))
const said = (): string => document.querySelector('.review-said')!.textContent!

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the list', () => {
  it('has the findings in their groups, with the lines they are about', async () => {
    await open()
    expect(screen.getAllByRole('heading').map((one) => one.textContent)).toEqual([
      'Review', 'Two values for the same thing 1', 'Dates that have passed 1', 'Broken links 1', 'Stuck tasks 1',
    ])
    expect(within(item(HOST)).getByRole('button', { name: /^Shop\s*Hosting: Hetzner$/ })).toBeTruthy()
    expect(within(item(HOST)).getByRole('button', { name: /^Servers\s*Shop hosting: Netlify$/ })).toBeTruthy()
    expect(screen.getByText('Checked 5 notes just now.')).toBeTruthy()
  })

  it('names a place in words a screen reader can say: the note, and then the line', async () => {
    await open(createMemoryVault({ 'Memory/Shop.md': '# Shop\n\n- Hosting: Hetzner\n', 'Memory/Servers.md': '# Servers\n\n- Shop hosting: Netlify\n' }, { name: 'Test vault' }))
    expect(screen.getByRole('button', { name: 'Servers Shop hosting: Netlify' })).toBeTruthy()
  })

  it('says a line once, when the sentence quotes it already', async () => {
    await open()
    expect(within(item(BOX)).getByRole('button', { name: 'Plan' })).toBeTruthy()
    expect(within(item(LINK)).getByRole('button', { name: /^Plan\s*See \[\[Home#Prizes\]\] first\.$/ })).toBeTruthy()
  })

  it('opens the place at its line, and stays there to come back to', async () => {
    await open()
    const lines: unknown[] = []
    const hear = (event: Event): void => void lines.push((event as CustomEvent).detail)
    window.addEventListener('spacelink:reveal-line', hear)
    fireEvent.click(within(item(BOX)).getByRole('button', { name: /^Plan/ }))
    window.removeEventListener('spacelink:reveal-line', hear)
    expect(store().activeTab()).toMatchObject({ kind: 'note', path: 'Plan.md' })
    expect(lines[0]).toEqual({ path: 'Plan.md', line: 4 })
    expect(store().panes[0]!.tabs.map(({ kind }) => kind)).toContain('review')
  })

  it('says nothing of a note that is not there any more, from the moment it goes', async () => {
    await open()
    await act(async () => void (await store().applyVaultChange({ type: 'remove', path: 'Memory/Shop.md' })))
    expect(screen.queryByRole('button', { name: HOST })).toBeNull()
    expect(sentences()).toHaveLength(3)
  })

  it('says no name of a note that went, be it in "Did you mean", in what a task waits for or in what was judged fine', async () => {
    await open(createMemoryVault({
      'Home.md': '# Home\n\nSee [[Garage bil]].\n',
      'Private/Garage bill.md': '---\ntype: task\nstatus: cancelled\n---\n# Garage bill\n',
      'Memory/Tasks/Move.md': '---\ntype: task\nstatus: todo\nneeds: "[[Private/Garage bill]]"\n---\n# Move the car\n',
      'Memory/Review.md': '---\ntype: review\n---\n- [x] 2026-12-20 (Claude): the garage bill is right [[Private/Garage bill]] [[Home]] ^p-aaaaaaaaaaaaaaaa\n',
    }, { name: 'Test vault' }))
    const shown = (): string => document.querySelector('.review-page')!.textContent!
    expect(shown()).toMatch(/Did you mean "Garage bill"/)
    expect(shown()).toMatch(/Move the car.*Garage bill/)
    expect(shown()).toMatch(/the garage bill is right/)
    // Right away, and not only after the next look: it may have been hidden from this person.
    await act(async () => void (await store().applyVaultChange({ type: 'remove', path: 'Private/Garage bill.md' })))
    expect(shown()).not.toMatch(/garage bill/i)
  })

  it('says so when there is nothing, and how to have an AI app look for more', async () => {
    const write = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: write } }))
    await open(createMemoryVault({ 'Home.md': '# Home\n' }, { name: 'Test vault' }))
    expect(screen.getByText('Nothing to look at. Checked 1 note just now.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy the request' }))
    await waitFor(() => expect(said()).toContain('Copied.'))
    expect(write).toHaveBeenCalledWith('Check my notes for contradictions.')
    vi.unstubAllGlobals()
  })

  it('says how many more there are than it shows', async () => {
    const notes = Object.fromEntries(Array.from({ length: 53 }, (_one, nth) => [`N${nth}.md`, `See [[Home#Lost ${nth}]].`]))
    await open(createMemoryVault({ ...notes, 'Home.md': '# Home\n## Prices\n' }, { name: 'Test vault' }))
    expect(sentences()).toHaveLength(50)
    expect(screen.getByText('… and 3 more of these.')).toBeTruthy()
  })
})

describe('who may read what is written here', () => {
  const NOTICE = /also when they may not open the notes themselves/
  const remote = (more: Partial<VaultAdapter> = {}): VaultAdapter =>
    Object.assign(createMemoryVault(files(), { name: 'Test vault' }), { kind: 'remote' as const }, more)

  it('is said once where the vault is on a server', async () => {
    await open(remote())
    expect(screen.getAllByText(NOTICE)).toHaveLength(1)
    expect(screen.getByText(NOTICE).textContent).toBe(
      'Dismissing a finding or making a task writes the names of these notes, and lines from them, into the folder "Memory". ' +
        'Whoever may read that folder can read them there, also when they may not open the notes themselves.')
  })

  it.each([
    ['in a vault that is only here', () => createMemoryVault(files(), { name: 'Test vault' })],
    ['where nothing can be written', () => remote({ writable: false })],
    ['when there is nothing to dismiss', () => Object.assign(createMemoryVault({ 'Home.md': 'x' }, { name: 'Test vault' }), { kind: 'remote' as const })],
  ])('is not said %s', async (_name, vault) => {
    await open(vault())
    expect(screen.queryByText(NOTICE)).toBeNull()
  })
})

describe('dismissing', () => {
  it('writes it down in a review note that is made for it, and can be undone', async () => {
    await open()
    press(LINK, 'Dismiss')
    await waitFor(() => expect(said()).toContain('Dismissed.'))
    expect(screen.queryByRole('button', { name: LINK })).toBeNull()
    expect(text('Memory/Review.md')).toMatch(/## Dismissed\n\n- \[x\] \d{4}-\d\d-\d\d: broken-link in \[\[Plan\]\] \^r-[0-9a-f]{16}\n$/)
    await waitFor(() => expect(useReview.getState().report!.findings).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(sentences()).toHaveLength(4))
    expect(text('Memory/Review.md')).not.toContain('- [x]')
    expect(said()).toContain('It is back in the list.')
  })

  it('does not go on saying what was dismissed before once the next one could not be', async () => {
    const vault = createMemoryVault(files(), { name: 'Test vault' })
    await open(vault)
    press(BOX, 'Dismiss')
    await waitFor(() => expect(said()).toContain('Dismissed.'))
    vault.write = async () => {
      throw new Error('Away.')
    }
    const next = sentences()[0]!
    press(next, 'Dismiss')
    await waitFor(() => expect(store().toasts).not.toEqual([]))
    expect(sentences()).toContain(next)
    expect(said()).toBe('')
  })

  it('goes on with the next one when it is done by key, and arrows go from one to the other', async () => {
    await open()
    const all = [HOST, BOX, LINK, STUCK].map((one) => screen.getByRole('button', { name: one }))
    expect(all.map((one) => one.tabIndex)).toEqual([0, -1, -1, -1])
    all[0]!.focus()
    fireEvent.keyDown(all[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(all[1])
    fireEvent.keyDown(all[1]!, { key: 'd' })
    await waitFor(() => expect(sentences()).toHaveLength(3))
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(LINK))
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement?.textContent).toMatch(STUCK)
    fireEvent.keyDown(document.activeElement!, { key: 'D' })
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(LINK))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    fireEvent.keyDown(document.activeElement!, { key: 'd', ctrlKey: true })
    expect(sentences()).toHaveLength(2)
  })

  it('writes one line, however often it is pressed', async () => {
    await open()
    const button = within(item(LINK)).getByRole('button', { name: 'Dismiss' })
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(sentences()).toHaveLength(3))
    expect(text('Memory/Review.md')!.match(/- \[x\]/g)).toHaveLength(1)
  })

  it('is off where nothing may be written, and says why', async () => {
    await open(createMemoryVault(files(), { name: 'Test vault', writable: false }))
    const button = within(item(LINK)).getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('This vault is read-only.')
    fireEvent.keyDown(screen.getByRole('button', { name: LINK }), { key: 'd' })
    expect(sentences()).toHaveLength(4)
    expect(screen.getByText(/Nothing can be dismissed here\./)).toBeTruthy()
  })

  it.each<Access>(['read', 'propose'])('is off with the right to "%s" the memory, and what is outside can be put right', async (level) => {
    const vault = createMemoryVault(files(), { name: 'Test vault' })
    await open(Object.assign(vault, { accessOf: (path: string): Access => (path.startsWith('Memory') ? level : 'write') }))
    const state = (part: RegExp, name: string): boolean => (within(item(part)).getByRole('button', { name }) as HTMLButtonElement).disabled
    expect(state(LINK, 'Dismiss')).toBe(true)
    expect(within(item(LINK)).getByRole('button', { name: 'Dismiss' }).title).toBe('You are not allowed to make notes in "Memory".')
    expect(state(BOX, 'Tick it')).toBe(false)
  })

  it('takes a review note another device has made at the same moment', async () => {
    const server = await startTestServer(files())
    try {
      await server.open()
      store().openView('review')
      render(<ReviewPanel />)
      await waitFor(() => expect(sentences()).toHaveLength(4))
      // This window has not heard of it: no event stream here.
      await server.ai.write('Memory/Review.md', '---\ntype: review\n---\n# Mine\n\nOther words.\n')
      press(LINK, 'Dismiss')
      await waitFor(() => expect(said()).toContain('Dismissed.'))
      const disk = await server.disk()
      expect(disk['Memory/Review.md']).toMatch(/^---\ntype: review\n---\n# Mine\n\nOther words\.\n\n## Dismissed\n\n- \[x\] .*\n$/)
      expect(Object.keys(disk).filter((path) => path.includes('Review'))).toEqual(['Memory/Review.md'])
    } finally {
      cleanup()
      await server.close()
    }
  })

  it('goes from the list when another device settles it', async () => {
    await open()
    const { id } = useReview.getState().report!.findings.find(({ rule }) => rule === 'broken-link')!
    await act(async () => void (await store().createNote('Memory/Review.md', `---\ntype: review\n---\n- [x] 2026-12-23: fine ^${id}\n`)))
    await waitFor(() => expect(sentences()).toHaveLength(3), { timeout: 3_000 })
  })
})

describe('putting it right', () => {
  it('ticks a checkbox', async () => {
    await open()
    press(BOX, 'Tick it')
    await waitFor(() => expect(said()).toContain('Ticked.'))
    expect(text('Plan.md')).toContain('- [x] Call the bank')
    expect(screen.queryByRole('button', { name: BOX })).toBeNull()
    expect(text('Memory/Review.md')).toBeUndefined()
  })

  it('makes a task that says where it comes from, once, and leads to it', async () => {
    const day = files()['Plan.md']!.match(/\d{4}-\d\d-\d\d/)![0]
    await open(createMemoryVault({ 'Memory/Tax.md': `# Tax\n\n- **Pay** the November tax by ${day}.\n` }, { name: 'Test vault' }))
    press(/^This was /, 'Make a task')
    await waitFor(() => expect(said()).toContain('is on the board.'))
    const made = [...store().notes.keys()].filter((path) => path.includes('/Tasks/'))
    expect(made).toHaveLength(1)
    expect(text(made[0]!)).toContain('# Pay the November tax by')
    expect(text(made[0]!)).toContain('From [[Memory/Tax]]:\n> ')
    expect(sentences()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Show on the board' }))
    expect(store().activeTab()?.kind).toBe('tasks')
  })

  it('stops naming the task when that note goes, or is hidden from this person', async () => {
    const day = files()['Plan.md']!.match(/\d{4}-\d\d-\d\d/)![0]
    await open(createMemoryVault({ 'Memory/Tax.md': `# Tax\n\n- Pay the November tax by ${day}.\n` }, { name: 'Test vault' }))
    press(/^This was /, 'Make a task')
    await waitFor(() => expect(said()).toContain('is on the board.'))
    const path = [...store().notes.keys()].find((one) => one.includes('/Tasks/'))!
    await act(async () => void (await store().applyVaultChange({ type: 'remove', path })))
    expect(said()).toBe('')
  })

  it('makes no second task when only the dismissal had failed', async () => {
    const day = files()['Plan.md']!.match(/\d{4}-\d\d-\d\d/)![0]
    const vault = createMemoryVault({ 'Memory/Tax.md': `# Tax\n\n- Pay the November tax by ${day}.\n` }, { name: 'Test vault' })
    const write = vault.write.bind(vault)
    let isAway = true
    vault.write = async (path, ...rest) => {
      if (isAway && path === 'Memory/Review.md') throw new Error('Away.')
      return write(path, ...rest)
    }
    await open(vault)
    press(/^This was /, 'Make a task')
    await waitFor(() => expect(toasts()).toEqual(['The review note could not be made. Try again in a moment.']))
    isAway = false
    press(/^This was /, 'Make a task')
    await waitFor(() => expect(said()).toContain('is on the board.'))
    expect([...store().notes.keys()].filter((path) => path.includes('/Tasks/'))).toHaveLength(1)
  })

  it('shows two notes of one text side by side', async () => {
    const body = `${'The same words in both of these notes, long enough to be no accident. '.repeat(6)}\n`
    await open(createMemoryVault({ 'A.md': body, 'B/A copy.md': body }, { name: 'Test vault' }))
    press(/have the same text/, 'Open both')
    const at = (): (string | null | undefined)[] => store().panes.map((pane) => pane.tabs.find(({ id }) => id === pane.activeTabId)?.path)
    expect(at()).toEqual(['A.md', 'B/A copy.md'])
    expect(store().panes[1]!.tabs).toHaveLength(1)
    expect(text('A.md')).toBe(body)
  })

  it('opens both of them on a phone too, as tabs of the one pane there is room for', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), addEventListener() {}, removeEventListener() {} }))
    const body = `${'The same words in both of these notes, long enough to be no accident. '.repeat(6)}\n`
    await open(createMemoryVault({ 'A.md': body, 'B/A copy.md': body }, { name: 'Test vault' }))
    press(/have the same text/, 'Open both')
    vi.unstubAllGlobals()
    expect(store().panes).toHaveLength(1)
    expect(store().panes[0]!.tabs.map(({ path }) => path)).toEqual(expect.arrayContaining(['A.md', 'B/A copy.md']))
    expect(store().activeTab()?.path).toBe('A.md')
  })

  it('shows a task on the board, whatever is chosen there', async () => {
    await open()
    press(STUCK, 'Show on the board')
    expect(store().activeTab()?.kind).toBe('tasks')
    cleanup()
    render(<TaskBoard />)
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Move the site'))
  })
})

describe('what AI apps filed', () => {
  const PAIR = 'p-3f9a1c2b7d4e5061'
  const FINE = 'p-0000000000000001'
  const reviewed = (): Record<string, string> => ({
    ...files(),
    'Memory/Review.md': [
      '---', 'type: review', '---', '# Review', '', '## Found by AIs', '',
      `- [ ] 2026-12-23 (Claude Code): contradiction: The site runs on two servers. [[Memory/Shop]] [[Memory/Servers]] ^${PAIR}`, '',
      '## Judged fine by AIs', '',
      `- [x] 2026-12-23 (Codex): Two sites. [[Memory/Shop]] ^${FINE}`, '',
    ].join('\n'),
  })

  it('comes first, with who says it, and no hint how to ask for it', async () => {
    await open(createMemoryVault(reviewed(), { name: 'Test vault' }))
    expect(sentences()[0]).toBe('The site runs on two servers.')
    expect(within(item(/two servers/)).getByText('A contradiction, says Claude Code')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy the request' })).toBeNull()
    press(/two servers/, 'Dismiss')
    await waitFor(() => expect(said()).toContain('Dismissed.'))
    expect(text('Memory/Review.md')).toContain(`- [x] 2026-12-23 (Claude Code): contradiction: The site`)
  })

  it('can show again what an AI app judged fine', async () => {
    await open(createMemoryVault(reviewed(), { name: 'Test vault' }))
    expect(screen.getByText('Judged by Codex: Two sites.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show again' }))
    await waitFor(() => expect(screen.queryByText(/^Judged by Codex/)).toBeNull())
    expect(text('Memory/Review.md')).toContain(`- [ ] 2026-12-23 (Codex): Two sites.`)
  })
})
