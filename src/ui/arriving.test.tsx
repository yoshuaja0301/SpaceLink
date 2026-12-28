/**
 * What the app does while an AI, or another device, changes many notes in one
 * go. The index of the links is built every so often then (`whenArrived`), so
 * for a moment it does not know what has just come. Nothing that is done in that
 * moment may go by it, and nothing that is drawn may stay as it was drawn then.
 */
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildIndex, resolveLinkTarget } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, indexNow, linkResolver, useAppStore } from '../state/store'
import type { Note, NotePath, VaultAdapter } from '../types'
import BookmarksSection from './BookmarksSection'
import { fileOf } from './bookmarking'
import { Editor } from './Editor'
import { noteAt, openTarget, ownerIn } from './noteLinks'
import OutgoingLinks from './OutgoingLinks'
import { noteNamed } from './outside/act'
import { isOutdated, makeReader, sourceNow } from './publish/source'
import type { Seen } from './publish/source'
import { RelatedNotes } from './RelatedNotes'
import { askForTagToRename } from './renameTag'
import { useReview } from './reviewState'
import { TaskBoard } from './TaskBoard'
import { TaskForm } from './TaskForm'
import { lookAgain, watch } from './useGuardian'

/** How often the index was built: what is drawn may not have it built for itself. */
const builds = vi.hoisted(() => ({ count: 0 }))
vi.mock('../core/graph/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/graph/index')>()
  return {
    ...actual,
    buildIndex: (notes: Map<NotePath, Note>) => {
      builds.count += 1
      return actual.buildIndex(notes)
    },
  }
})

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map(({ message }) => message)
const textOf = (path: NotePath): string => store().notes.get(path)!.content
/** Where a link leads by the notes as they are, however the store came to them. */
const leads = (target: string, from: NotePath): NotePath | null => resolveLinkTarget(target, from, buildIndex(store().notes))

const pass = (ms = 0): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

async function open(files: Record<NotePath, string>, more: Partial<VaultAdapter> = {}): Promise<void> {
  await store().openVault(Object.assign(createMemoryVault(files), more))
  await pass(10_000)
  useAppStore.setState({ toasts: [] })
}

async function arrive(path: NotePath, text: string): Promise<void> {
  await act(async () => {
    await store().adapter!.write(path, text)
    await store().applyVaultChange({ type: 'upsert', path })
  })
}
let others = 0
/** These come right behind another change, so that the index in the store does not know of them. */
async function arriveBehind(files: Record<NotePath, string>): Promise<void> {
  await arrive(`Fresh/${(others += 1)}.md`, 'x\n')
  for (const [path, text] of Object.entries(files)) await arrive(path, text)
  expect(store().index).not.toEqual(buildIndex(store().notes))
}

const rangeProto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] }
if (typeof rangeProto.getClientRects !== 'function') rangeProto.getClientRects = () => []

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('what is done while changes arrive', () => {
  it('opens the note a link leads to, with a heading and without', async () => {
    await open({ 'Work/Home.md': 'x\n', 'Other/Plan.md': '# A\n\n# B\n' })
    await arriveBehind({ 'Work/Plan.md': '# A\n\n# B\n' })
    expect(noteAt('Plan', 'Work/Home.md')?.path).toBe('Work/Plan.md')
    openTarget('Plan#B', 'Work/Home.md', false)
    expect(store().activeTab()?.path).toBe('Work/Plan.md')
  })

  it('knows which note an embed shows that has just come', async () => {
    await open({ 'Work/Home.md': '![[Plan]]\n', 'Other/Plan.md': 'x\n' })
    await arriveBehind({ 'Work/Plan.md': '- [ ] x\n' })
    const embed = document.createElement('div')
    embed.className = 'embed'
    embed.dataset.href = 'Plan'
    expect(ownerIn(embed, 'Work/Home.md')).toBe('Work/Plan.md')
  })

  it('finds what a link from outside and a bookmark name', async () => {
    await open({ 'A.md': 'x\n' })
    await arriveBehind({ 'Folder/New.md': 'x\n' })
    expect(noteNamed('New')).toBe('Folder/New.md')
    expect(fileOf('New')).toBe('Folder/New.md')
  })

  it('links a name to the note it was pressed for, and not to a nearer one of that name', async () => {
    await open({ 'Work/Home.md': 'We follow the Roadmap here.\n', 'Other/Roadmap.md': 'x\n' })
    render(<OutgoingLinks path="Work/Home.md" />)
    const button = screen.getByRole('button', { name: /^Link .*Roadmap/ })
    await arriveBehind({ 'Work/Roadmap.md': 'x\n' })
    fireEvent.click(button)
    await pass(1_000)
    const [, target] = /\[\[([^\]|]+)/.exec(textOf('Work/Home.md'))!
    expect(leads(target!, 'Work/Home.md')).toBe('Other/Roadmap.md')
  })

  it('names a note that has just come among those without a link', async () => {
    await open({ 'Work/Home.md': 'We follow the Roadmap here.\n' })
    render(<OutgoingLinks path="Work/Home.md" />)
    await arriveBehind({ 'Work/Roadmap.md': 'x\n' })
    await pass(10_000)
    expect(screen.getByRole('button', { name: /^Link .*Roadmap/ })).toBeTruthy()
  })

  it('copies a link that leads to the related note', async () => {
    const hits = [{ path: 'Other/Plan.md', score: 0.9, text: 'x', line: 1, heading: null, hash: '' }]
    const answer = async () => ({ hits, complete: true })
    const ready = { state: 'ready', done: 2, total: 2 }
    const meaning = { state: async () => ready, turn: async () => ready, search: answer, related: answer, holds: () => true, watch: () => () => {} }
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    await open({ 'Work/Home.md': 'x\n', 'Other/Plan.md': 'x\n' }, { meaning } as never)
    render(<RelatedNotes path="Work/Home.md" />)
    await pass(5_000)
    const button = screen.getByRole('button', { name: 'Copy a link to Plan' })
    await arriveBehind({ 'Work/Plan.md': 'x\n' })
    fireEvent.click(button)
    await pass()
    vi.unstubAllGlobals()
    expect(leads(writeText.mock.calls[0]![0].slice(2, -2), 'Work/Home.md')).toBe('Other/Plan.md')
  })

  it('renames a tag that has just come', async () => {
    await open({ 'A.md': 'x\n' })
    await arriveBehind({ 'New.md': 'x #fresh\n' })
    const askText = vi.fn(async () => null as string | null).mockResolvedValueOnce('fresh')
    useAppStore.setState({ askText })
    void askForTagToRename()
    await pass()
    expect(toasts()).toEqual([])
    expect(askText).toHaveBeenCalledTimes(2)
  })

  it('makes a website whose links lead to the notes that are in it', async () => {
    await open({ 'A.md': '[[New]]\n' })
    await arriveBehind({ 'New.md': 'x\n' })
    const { notes, index } = sourceNow(makeReader())
    expect(notes.has('New.md')).toBe(true)
    expect(resolveLinkTarget('New', 'A.md', index)).toBe('New.md')
  })

  it('says of a website that it is of other notes when a name leads to another note now', async () => {
    await open({ 'Site/A.md': '[[Plan]]\n', 'B.md': 'x\n' })
    const source = sourceNow(makeReader())
    const seen = { source, plan: { pages: [{ from: 'Site/A.md' }], optedOut: [], files: [] } } as unknown as Seen
    await arrive('B.md', 'y\n')
    expect(isOutdated(seen, store())).toBe(false)
    await arrive('B.md', '---\naliases: [Plan]\n---\n')
    expect(isOutdated(seen, store())).toBe(true)
  })

  it('looks for a heading in the note that has just come, and not in another of that name', async () => {
    await open({ 'Other/Plan.md': '# A\n' })
    const leave = watch()
    await arriveBehind({ 'Work/Plan.md': '# B\n', 'Work/Home.md': '[[Plan#B]]\n' })
    void lookAgain()
    await pass(100)
    const { report } = useReview.getState()
    leave()
    expect(report!.checked).toBe(4)
    expect(report!.findings.map(({ text }) => text)).toEqual([])
  })
})

const TASK = (title: string): string => `---\ntype: task\ntitle: ${title}\nstatus: open\n---\n`

describe('a task while changes arrive', () => {
  it('needs the one that was chosen, and not a nearer one of that name', async () => {
    await open({ 'Memory/Tasks/Mine.md': TASK('Mine'), 'Other/Paint.md': TASK('Paint') })
    render(<TaskForm request={{ path: 'Memory/Tasks/Mine.md' }} onClose={() => {}} />)
    await pass()
    await arriveBehind({ 'Memory/Tasks/Paint.md': 'x\n' })
    fireEvent.change(screen.getByLabelText('Has to wait for'), { target: { value: 'Paint' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await pass(1_000)
    const [, target] = /\[\[([^\]|]+)/.exec(textOf('Memory/Tasks/Mine.md'))!
    expect(linkResolver(buildIndex(store().notes))(target!, 'Memory/Tasks/Mine.md')).toBe('Other/Paint.md')
  })

  it('opens the note of its project', async () => {
    await open({ 'Memory/Tasks/Mine.md': `${TASK('Mine').replace('status', 'project: House\nstatus')}`, 'Zoo/House.md': 'x\n' })
    render(<TaskBoard />)
    await pass()
    await arriveBehind({ 'House.md': 'x\n' })
    fireEvent.click(screen.getByRole('button', { name: /House/ }))
    expect(store().activeTab()?.path).toBe('House.md')
  })
})

describe('what is drawn while changes arrive', () => {
  const HOME = 'A [[Late note]].\n\n![[Late embed]]\n\n> [!note]\n> In a box: [[Late note]]\n\n![[Outer]]\n\nEnd\n'
  const LATE = { 'Work/Late note.md': 'x\n', 'Work/Late embed.md': 'Embedded words.\n' }
  let page: HTMLElement

  async function edit(): Promise<void> {
    await open({ 'Home.md': HOME, 'Outer.md': 'Outer says [[Late note]].\n' })
    store().openPath('Home.md')
    page = render(<Editor path="Home.md" paneId={store().activePaneId} />).container
    // The cursor is on the last line, so that nothing shows as it is written.
    act(() => EditorView.findFromDOM(page.querySelector<HTMLElement>('.cm-editor')!)!.dispatch({ selection: { anchor: HOME.length - 2 } }))
    await pass(1_000)
  }
  const unresolved = () => page.querySelectorAll('.cm-wikilink-unresolved, .internal-link.is-unresolved').length

  it('shows the links and embeds of the open note once their notes are there', async () => {
    await edit()
    expect(unresolved()).toBe(4)
    await arriveBehind(LATE)
    await pass(2_000)
    expect(unresolved()).toBe(0)
    expect(page.textContent).toContain('Embedded words.')
  })

  it('and as missing again once they are gone', async () => {
    await edit()
    await arriveBehind(LATE)
    await pass(2_000)
    await arrive('Fresh/again.md', 'x\n')
    for (const path of Object.keys(LATE)) {
      await act(async () => {
        await store().adapter!.remove(path)
        await store().applyVaultChange({ type: 'remove', path })
      })
    }
    await pass(2_000)
    expect(unresolved()).toBe(4)
    expect(page.textContent).not.toContain('Embedded words.')
  })

  it('shows a bookmark as there once its note is', async () => {
    await open({ 'Bookmarks.md': '- [[Late note]]\n' })
    render(<BookmarksSection />)
    expect(screen.queryByText('Not in this vault')).toBeTruthy()
    await arriveBehind(LATE)
    await pass(2_000)
    expect(screen.queryByText('Not in this vault')).toBeNull()
  })

  it('has no index built for itself, neither while they come nor at every key', async () => {
    await edit()
    await open({ 'Home.md': HOME, 'Bookmarks.md': '- [[Late note]]\n' })
    render(<BookmarksSection />)
    render(<OutgoingLinks path="Home.md" />)
    builds.count = 0
    for (let place = 0; place < 30; place += 1) await arrive(`Many/${place}.md`, `[[${place + 1}]]\n`)
    expect(builds.count).toBeLessThan(3)
    await pass(10_000)
    builds.count = 0
    const view = EditorView.findFromDOM(page.querySelector<HTMLElement>('.cm-editor')!)!
    for (const key of 'a few words') act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: key }, userEvent: 'input.type' }))
    expect(builds.count).toBe(0)
  })
})

it('the index of this moment is the one of the notes there are', async () => {
  await open({ 'A.md': '[[New]]\n' })
  await arriveBehind({ 'New.md': 'x\n' })
  expect(indexNow()).toEqual(buildIndex(store().notes))
  await pass(1_000)
  expect(store().index).toEqual(buildIndex(store().notes))
})
