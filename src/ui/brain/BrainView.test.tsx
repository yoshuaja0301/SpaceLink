/** What stands around the picture of the neurons, and the list that takes its place. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Brain } from '../../core/brain/places'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { useAppStore } from '../../state/store'
import type { CitedNote, NotePath } from '../../types'
import { currentLayout, openLayout } from '../layout'
import { showInBrain } from '../packs/brain'
import { NOTHING_ASKED, useAsk } from '../useAsk'
import BrainView, { foundIn } from './BrainView'
import type { Scene } from './scene'
import { ANNA, CLAUDE, CODEX, TestVault, testScene } from './testVault'
import { choicesOf } from './useBrain'

configure({ asyncUtilTimeout: 5_000 })

const made = vi.hoisted(() => ({ scene: null as unknown, blind: false, slow: null as Promise<void> | null, late: null as Promise<void> | null, started: 0, aims: [] as unknown[] }))
vi.mock('./scene', () => ({
  openScene: async (root: HTMLElement, aim: unknown) => {
    made.started += 1
    made.aims.push(aim)
    await made.late
    if (made.blind) return null
    // Where the keys are for the picture.
    const stage = Object.assign(document.createElement('div'), { tabIndex: 0, className: 'brain-stage' })
    root.replaceChildren(stage)
    return made.scene
  },
  fetchFlat: async () => {},
}))
/** One region for each folder, and the links as they are given. */
vi.mock('./maker', () => ({
  startMaker: () => ({
    brain: async ({ paths, links }: Pick<Brain, 'paths' | 'links'>) => {
      await made.slow
      const names = [...new Set(paths.map((path) => (path.includes('/') ? path.split('/')[0]! : 'Not in a folder')))]
      const region = paths.map((path) => names.indexOf(path.includes('/') ? path.split('/')[0]! : 'Not in a folder'))
      return { paths, links, region, regions: names.map((name, place) => ({ key: name, name, count: region.filter((one) => one === place).length })) }
    },
    stop: () => {},
  }),
}))

const reach = vi.hoisted(() => ({ since: null as number | null }))
vi.mock('../../core/vault/remoteVault', async (real) => ({ ...(await real<object>()), awaySince: () => reach.since, watchReach: () => () => {} }))

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const SEED = {
  'Home.md': '# Home\n\n[[Plan]] and [[Budget]]\n',
  'Work/Plan.md': '# Plan\n\n[[Budget]]\n',
  'Work/Budget.md': '# Budget\n',
  'Work/Old plan.md': '# Old plan\n',
}

let vault: TestVault
let scene: ReturnType<typeof testScene>
const names = () => store().listsOf
async function open(seed: Record<NotePath, string> = SEED, options?: { hasHistory?: boolean }): Promise<void> {
  vault = new TestVault(seed, options)
  await store().openVault(vault.adapter)
  store().openView('brain')
}
const view = async (): Promise<HTMLElement> => {
  render(<BrainView paneId={store().activePaneId} />)
  const region = await screen.findByRole('region', { name: 'Neurons' })
  // The list comes a moment later than the rest.
  await act(async () => void (await import('./BrainList')))
  return region
}
const press = (key: string, at: Element = screen.getByRole('region', { name: 'Neurons' }), more = {}): void => void fireEvent.keyDown(at, { key, ...more })
const choose = (...given: Parameters<Scene['onChoose']>): void => act(() => scene.onChoose(...given))
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const systemSays = (query: string): void => {
  vi.stubGlobal('matchMedia', (asked: string) => ({ matches: asked.includes(query), addEventListener: () => {}, removeEventListener: () => {} }))
}

beforeEach(() => {
  localStorage.clear()
  // The help comes by itself once on each device: most tests are of a later day.
  saveVaultList('brain', [], ['lights'])
  useAppStore.setState(PRISTINE, true)
  useAsk.setState(NOTHING_ASKED)
  scene = testScene()
  reach.since = null
  Object.assign(made, { scene, blind: false, slow: null, late: null, started: 0, aims: [] })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('before there is something to see', () => {
  it('says that the notes are put in their places, and then no longer', async () => {
    let done = (): void => {}
    made.slow = new Promise((resolve) => (done = resolve))
    await open()
    await view()
    expect(screen.getByText('Putting your notes in their places…')).toBeTruthy()
    await act(async () => done())
    expect(screen.queryByText('Putting your notes in their places…')).toBeNull()
    expect(scene.asked).toContain('brain of 4')
  })

  it('an empty vault says so, and its first note is made here', async () => {
    await open({})
    await view()
    const words = screen.getByText('There are no notes yet. The first one becomes the first neuron.')
    // Above it one sees what will be there: a neuron, only as an outline.
    expect(words.previousElementSibling?.classList).toContain('brain-outline')
    expect(screen.queryByRole('search')).toBeNull()
    fireEvent.click(button('New note'))
    await vi.waitFor(() => expect(store().notes.size).toBe(1))
  })
})

describe('the picture', () => {
  it('is told how to look, to stand still where the system wants no motion, and is ended with the tab', async () => {
    systemSays('reduced-motion')
    useAppStore.setState({ settings: { ...store().settings, theme: 'light' } })
    await open()
    await view()
    expect(scene.asked).toEqual(expect.arrayContaining(['light', 'still', 'rests']))
    cleanup()
    expect(scene.asked.at(-1)).toBe('stop')
  })

  it('is seen from where one was, after the list too', async () => {
    await open()
    await view()
    await vi.waitFor(() => expect(made.aims).toEqual([null]))
    press('l')
    await screen.findByRole('heading', { name: 'What happened' })
    press('l')
    await vi.waitFor(() => expect(made.aims).toHaveLength(2))
    // Asked of the first picture right before it went.
    expect(made.aims[1]).toMatchObject({ yaw: scene.asked.indexOf('stop') })
  })

  it('that cannot be drawn leaves the list, and no button to go back', async () => {
    made.blind = true
    await open()
    await view()
    expect(await screen.findByRole('heading', { name: 'What happened' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show the neurons' })).toBeNull()
    press('l')
    expect(screen.getByRole('heading', { name: 'What happened' })).toBeTruthy()
  })
})

describe('the picture that comes late', () => {
  it('is ended when the tab is gone by then', async () => {
    let done = (): void => {}
    made.late = new Promise((resolve) => (done = resolve))
    await open()
    await view()
    await vi.waitFor(() => expect(made.started).toBe(1))
    cleanup()
    expect(scene.asked).toEqual([])
    await act(async () => done())
    expect(scene.asked).toEqual(['stop'])
  })

  it('takes the keys, but not from somebody who writes elsewhere by then', async () => {
    const begin = async (): Promise<() => Promise<void>> => {
      let done = (): void => {}
      made.late = new Promise((resolve) => (done = resolve))
      await view()
      return async () => act(async () => done())
    }
    await open()
    const come = await begin()
    await come()
    expect(document.activeElement?.className).toBe('brain-stage')
    cleanup()
    const field = document.body.appendChild(document.createElement('textarea'))
    try {
      const comes = await begin()
      field.focus()
      await comes()
      expect(document.querySelector('.brain-stage')).toBeTruthy()
      expect(document.activeElement).toBe(field)
    } finally {
      field.remove()
    }
  })
})

describe('the panels beside it', () => {
  let width = 0
  let tell = (): void => {}
  const shows = () => ({ left: store().sidebarPanel, right: store().rightSidebarOpen })
  /** As wide as the panels leave it in a window of 820. */
  const measure = (wide = 820): void => {
    vi.stubGlobal('innerWidth', wide)
    width = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 900))
    const room = (): void => {
      const { left, right } = shows()
      width = wide - 48 - (left === null ? 0 : 260) - (right ? 300 : 0)
    }
    room()
    vi.stubGlobal('ResizeObserver', class {
      constructor(done: () => void) {
        tell = () => act(() => (room(), done()))
      }
      observe = (): void => {}
      disconnect = (): void => {}
    })
  }
  /** The room is told of until nothing changes it any more. */
  const settle = (): void => {
    for (let had = ''; had !== JSON.stringify(shows()); ) {
      had = JSON.stringify(shows())
      tell()
    }
  }
  afterEach(() => vi.restoreAllMocks())

  it('make way where there is little room, and come back when it is left', async () => {
    measure()
    await open()
    await view()
    settle()
    expect(shows()).toEqual({ left: null, right: false })
    cleanup()
    expect(shows()).toEqual({ left: 'files', right: true })
  })

  it('and only the right one where that is enough, and none where there is room', async () => {
    measure(1024)
    await open()
    await view()
    settle()
    expect(shows()).toEqual({ left: 'files', right: false })
    cleanup()
    measure(1440)
    await view()
    settle()
    expect(shows()).toEqual({ left: 'files', right: true })
  })

  it('stay as they are when they are opened or closed by hand meanwhile', async () => {
    measure()
    await open()
    await view()
    settle()
    act(() => store().toggleRightSidebar(true))
    act(() => store().setSidebarPanel('tags'))
    settle()
    expect(shows()).toEqual({ left: 'tags', right: true })
    act(() => store().toggleRightSidebar(false))
    act(() => store().setSidebarPanel('tags'))
    settle()
    cleanup()
    expect(shows()).toEqual({ left: null, right: false })
  })

  it('are saved in a layout as they were chosen, and not as the brain folded them', async () => {
    measure()
    await open()
    await view()
    settle()
    expect(shows()).toEqual({ left: null, right: false })
    const saved = currentLayout()
    expect([saved.sidebar.panel, saved.rightSidebar.open]).toEqual(['files', true])
    // Closed by hand is chosen.
    act(() => store().setSidebarPanel('files'))
    act(() => store().setSidebarPanel('files'))
    expect(currentLayout().sidebar.panel).toBeNull()
    cleanup()
    expect([currentLayout().sidebar.panel, currentLayout().rightSidebar.open]).toEqual([null, true])
  })

  it('are as a layout has them that is opened while the brain is there', async () => {
    measure()
    await open()
    const closed = { ...currentLayout(), sidebar: { panel: null, width: 260 }, rightSidebar: { ...currentLayout().rightSidebar, open: false } }
    await view()
    settle()
    await act(async () => void (await openLayout(closed)))
    cleanup()
    expect(shows()).toEqual({ left: null, right: false })
  })

  it('stay folded when another tab with the brain is left, which did not fold them', async () => {
    measure()
    await open()
    await view()
    settle()
    const other = render(<BrainView paneId={store().activePaneId} />)
    other.unmount()
    expect(shows()).toEqual({ left: null, right: false })
    expect(currentLayout().sidebar.panel).toBe('files')
    cleanup()
    expect(shows()).toEqual({ left: 'files', right: true })
  })

  it('stay beside two panes, which share the room, and on a phone, where they lie over it', async () => {
    measure()
    await open()
    store().splitPane()
    await view()
    settle()
    expect(shows()).toEqual({ left: 'files', right: true })
    cleanup()
    systemSays('max-width: 800px')
    useAppStore.setState({ panes: store().panes.slice(0, 1), activePaneId: store().panes[0]!.id })
    await view()
    settle()
    expect(shows()).toEqual({ left: 'files', right: true })
  })
})

describe('the keys', () => {
  const stage = (): Element => document.querySelector('.brain-stage')!
  /** Pressed with the keys: it has them first. */
  const go = (name: string): void => {
    button(name).focus()
    fireEvent.click(button(name))
  }
  const seen = (how: 'hidden' | 'visible'): void => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(how)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
  }
  afterEach(() => vi.restoreAllMocks())

  it('go on in the picture when the card of a note is closed, with its button or with Escape in it', async () => {
    await open()
    await view()
    choose('Work/Plan.md', 'no')
    go('Close')
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull()
    expect(document.activeElement).toBe(stage())
    choose('Work/Plan.md', 'no')
    button('Open').focus()
    press('Escape', button('Open'))
    expect(document.activeElement).toBe(stage())
  })

  it('and when the help is closed that came by itself, and when what is played is stopped', async () => {
    localStorage.clear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await open()
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md', { time: Date.now() - 1_000, quiet: true })
    await view()
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_000)))
    go('Close')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(stage())
    await screen.findByRole('button', { name: 'Stop' })
    go('Stop')
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(document.activeElement).toBe(stage())
  })

  it('and when what was missed is shown, or not', async () => {
    await open()
    await view()
    const miss = async (...paths: NotePath[]): Promise<void> => {
      seen('hidden')
      await act(async () => paths.forEach((path) => vault.entry(CLAUDE, 'edit', path)))
      seen('visible')
    }
    await miss('Work/Plan.md')
    expect(screen.getByText('While you were away: 1 change')).toBeTruthy()
    go('Not now')
    expect(document.activeElement).toBe(stage())
    await miss('Home.md')
    go('Show it')
    expect(document.activeElement).toBe(stage())
    go('Stop')
    await miss('Work/Budget.md', 'Work/Old plan.md')
    go('Show them')
    expect(document.activeElement).toBe(stage())
  })

  it('and the card that goes and the next one do so also where scrolling answers with a promise, as in new browsers', async () => {
    const seen: unknown[] = []
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen.push(this.className)
      return Promise.resolve() as never
    }
    try {
      await open()
      await view()
      choose('Work/Plan.md', 'no')
      choose('Home.md', 'no')
      expect(screen.getByRole('region', { name: 'Home' })).toBeTruthy()
      choose(null, 'no')
      expect(screen.queryByRole('region', { name: 'Home' })).toBeNull()
      expect(seen).toHaveLength(2)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })

  it('stay with whoever has them elsewhere', async () => {
    await open()
    await view()
    choose('Work/Plan.md', 'no')
    button('Open').focus()
    const field = document.body.appendChild(document.createElement('textarea'))
    try {
      field.focus()
      choose(null, 'no')
      expect(document.activeElement).toBe(field)
    } finally {
      field.remove()
    }
  })

  it('are the same with Caps Lock', async () => {
    await open()
    await view()
    press('L', stage())
    expect(screen.getByRole('heading', { name: 'What happened' })).toBeTruthy()
  })
})

describe('one note', () => {
  it('that is chosen has a card with what is known of it, and is read out', async () => {
    await open()
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md', { quiet: true })
    await view()
    choose('Work/Plan.md', 'no')
    const card = screen.getByRole('region', { name: 'Plan' })
    expect(card.textContent).toContain('Work · 2 links')
    expect(await within(card).findByText(/^Last changed by Claude Code, today \d\d:\d\d$/)).toBeTruthy()
    expect(screen.getByText('Plan, Work, 2 links.')).toBeTruthy()
    // What happens to it meanwhile is on the card as well.
    vault.entry(ANNA, 'edit', 'Work/Plan.md')
    expect(await within(card).findByText(/^Last changed by Anna, today/)).toBeTruthy()
    press('Escape')
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull()
    expect(scene.asked.at(-1)).toBe('choose null')
  })

  it('without a history has the time of the file and no name', async () => {
    await open(SEED, { hasHistory: false })
    await view()
    choose('Work/Plan.md', 'no')
    expect(screen.getByRole('region', { name: 'Plan' }).textContent).toMatch(/Last changed \d/)
    expect(screen.queryByRole('region', { name: 'Today' })).toBeNull()
  })

  it('is opened here, in a new tab or in the pane beside', async () => {
    await open()
    await view()
    const pane = store().activePaneId
    choose('Work/Plan.md', 'no')
    fireEvent.click(button('Open to the side'))
    expect(store().panes).toHaveLength(2)
    expect(store().activeNote()?.path).toBe('Work/Plan.md')
    choose('Work/Budget.md', 'new')
    expect(store().panes[0]!.tabs.map(({ kind }) => kind)).toEqual(['note', 'brain', 'note'])
    act(() => store().setActivePane(pane))
    choose('Work/Budget.md', 'no')
    fireEvent.click(button('Open'))
    expect(store().panes).toHaveLength(2)
    expect(store().activeNote()?.path).toBe('Work/Budget.md')
  })

  it('stays chosen under a new name, and is let go when it is deleted', async () => {
    await open()
    await view()
    choose('Work/Plan.md', 'no')
    await act(async () => void (await store().renameNote('Work/Plan.md', 'Work/Idea.md')))
    expect(screen.getByRole('region', { name: 'Idea' })).toBeTruthy()
    await act(async () => store().applyVaultChange({ type: 'remove', path: 'Work/Idea.md' }))
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Idea' })).toBeNull())
  })

  it('asked for from outside is chosen and turned to, also when the brain is not there yet', async () => {
    await open()
    saveVaultList('brain', names(), ['{"list":true}'])
    showInBrain('Work/Plan.md')
    await view()
    expect(await screen.findByRole('region', { name: 'Plan' })).toBeTruthy()
    // The card is there a moment before the picture is told.
    await waitFor(() => expect(scene.asked).toContain('turn to Work/Plan.md'))
    showInBrain('Home.md')
    expect(await screen.findByRole('region', { name: 'Home' })).toBeTruthy()
    await waitFor(() => expect(scene.asked).toContain('turn to Home.md'))
  })
})

describe('one folder', () => {
  const pressed = (folder: string): void => {
    scene.chosen = folder
    choose(null, 'no')
  }
  const last = () => scene.asked.filter((one) => one.startsWith('choose')).at(-1)

  it('that is chosen stays so whatever comes, also after a note, is read out with its keys, and is let go with Escape', async () => {
    await open()
    await view()
    choose('Work/Plan.md', 'no')
    pressed('Work')
    expect(last()).toBe('choose Work')
    expect(screen.getByText('Work, 3 notes. Alt and the arrows move it.')).toBeTruthy()
    // Moving it makes another network, and so does anybody who writes a note.
    await act(async () => vault.write(ANNA, 'Work/New.md', ''))
    await screen.findByText('Work, 4 notes. Alt and the arrows move it.')
    expect(last()).toBe('choose Work')
    press('Escape')
    expect(last()).toBe('choose null')
  })

  it('is let go for a note, and does not come back when that is closed', async () => {
    await open()
    await view()
    pressed('Work')
    act(() => showInBrain('Home.md'))
    await screen.findByRole('region', { name: 'Home' })
    fireEvent.click(button('Close'))
    expect(last()).toBe('choose null')
  })
})

describe('two brains side by side', () => {
  it('a note is shown in the one in the pane that is used', async () => {
    await open()
    const left = store().activePaneId
    store().splitPane()
    const right = store().activePaneId
    store().openView('brain')
    render(
      <>
        <BrainView paneId={left} />
        <BrainView paneId={right} />
      </>,
    )
    await act(async () => void (await import('./BrainList')))
    showInBrain('Work/Plan.md')
    const card = await screen.findByRole('region', { name: 'Plan' })
    expect(screen.getAllByRole('region', { name: 'Neurons' }).map((brain) => brain.contains(card))).toEqual([false, true])
  })
})

describe('the search', () => {
  it('finds notes with every word in their name, whatever the capitals and accents', () => {
    const paths = ['A/Old plan.md', 'B/Plan.md', 'C/Méthode.md', 'Plan/Other.md']
    expect(foundIn(paths, 'plan')).toEqual(['B/Plan.md', 'A/Old plan.md'])
    expect(foundIn(paths, 'PLAN old')).toEqual(['A/Old plan.md'])
    expect(foundIn(paths, 'methode')).toEqual(['C/Méthode.md'])
    expect(foundIn(paths, '  ')).toEqual([])
  })

  it('lights what is found, turns to it when the typing pauses, and opens the first with Enter', async () => {
    await open()
    await view()
    press('/')
    const field = screen.getByRole('searchbox', { name: 'Find a note, or ask' })
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'plan' } })
    expect(scene.asked).toContain('find Work/Plan.md,Work/Old plan.md')
    expect(scene.asked).not.toContain('turn to Work/Plan.md')
    await vi.waitFor(() => expect(scene.asked).toContain('turn to Work/Plan.md'))
    expect(screen.getAllByText('2 notes. Enter opens "Plan".').length).toBeGreaterThan(0)
    // The letters are those of the word that is typed.
    press('l', field)
    expect(screen.queryByRole('heading', { name: 'What happened' })).toBeNull()
    fireEvent.submit(field)
    expect(store().activeNote()?.path).toBe('Work/Plan.md')
  })

  it('turns to it once more when the same is searched again, and not while it only goes on', async () => {
    await open()
    await view()
    const turned = () => scene.asked.filter((one) => one.startsWith('turn to ')).length
    const field = screen.getByRole('searchbox')
    fireEvent.change(field, { target: { value: 'plan' } })
    await vi.waitFor(() => expect(turned()).toBe(1))
    await act(async () => void (await vault.write(ANNA, 'Work/Plan B.md', '# Plan B\n')))
    await act(async () => void (await new Promise((done) => setTimeout(done, 600))))
    expect(turned()).toBe(1)
    press('Escape', field)
    fireEvent.change(field, { target: { value: 'plan' } })
    await vi.waitFor(() => expect(turned()).toBe(2))
  })

  it('that finds nothing says so, and Escape ends it', async () => {
    await open()
    await view()
    const field = screen.getByRole('searchbox')
    fireEvent.change(field, { target: { value: 'zebra' } })
    expect(screen.getAllByText('No note has this in its name. Ask your notes instead.').length).toBeGreaterThan(0)
    press('Escape', field)
    expect((field as HTMLInputElement).value).toBe('')
    expect(scene.asked.at(-1)).toBe('find ')
  })
})

describe('a question from the field', () => {
  const typed = (text: string): HTMLElement => {
    const field = screen.getByRole('searchbox')
    fireEvent.change(field, { target: { value: text } })
    return field
  }
  const kinds = () => store().panes.map(({ tabs, activeTabId }) => tabs.find(({ id }) => id === activeTabId)?.kind)
  const question = () => useAsk.getState().open?.question

  it('is asked beside the brain, and leaves the field empty', async () => {
    await open()
    await view()
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull()
    const field = typed(' What about the budget? ')
    fireEvent.click(button('Ask'))
    expect((field as HTMLInputElement).value).toBe('')
    expect(kinds()).toEqual(['brain', 'ask'])
    await waitFor(() => expect(question()).toBe('What about the budget?'))
  })

  it('is asked with a key as well, and Enter alone opens the note that is found', async () => {
    await open()
    await view()
    const field = typed('plan')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(kinds()).toEqual(['brain'])
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(question()).toBe('plan'))
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(kinds()).toEqual(['brain', 'ask'])
  })

  it('comes beside the brain it was typed into, also when the other pane is the active one', async () => {
    await open()
    store().splitPane()
    const [first, second] = store().panes
    store().openPath('Home.md', { paneId: second!.id })
    store().setActivePane(second!.id)
    render(<BrainView paneId={first!.id} />)
    await screen.findByRole('region', { name: 'Neurons' })
    typed('what about the budget')
    fireEvent.click(button('Ask'))
    expect(kinds()).toEqual(['brain', 'ask'])
  })

  it('is about all notes, though the conversation that is open is about a folder', async () => {
    useAsk.setState({ folder: 'Work' })
    await open()
    await view()
    typed('what about the budget')
    // Opening a vault begins anew.
    await act(async () => void (await import('../asking')))
    useAsk.setState({ folder: 'Work' })
    fireEvent.click(button('Ask'))
    await waitFor(() => expect(question()).toBe('what about the budget'))
    expect(useAsk.getState().folder).toBeNull()
  })
})

describe('the notes an answer rests on', () => {
  const cite = (...paths: NotePath[]): void => act(() => useAsk.setState(({ cited }) => ({ cited: paths.map((path, at): CitedNote => cited[at] ?? { path, number: at + 1, at: 0 }) })))
  const told = () => scene.asked.filter((one) => one.startsWith('sources')).at(-1)
  const chips = () => within(screen.getByRole('region', { name: 'Sources, lit in Neurons' })).getAllByRole('button').map((one) => one.getAttribute('aria-label'))

  it('light up one after the other, stand beside the brain with their numbers, and a press turns it to one', async () => {
    await open()
    await view()
    expect(told()).toBe('sources ')
    cite('Work/Plan.md')
    expect(told()).toBe('sources 1 Work/Plan.md')
    cite('Work/Plan.md', 'Work/Budget.md', 'Work/Plan.md', 'Work/Plan.md')
    expect(told()).toBe('sources 1 Work/Plan.md,2 Work/Budget.md,3 Work/Plan.md,4 Work/Plan.md')
    expect(chips()).toEqual(['Put out the lights of the sources', 'Sources 1, 3 and 4, Plan', 'Source 2, Budget'])
    fireEvent.click(button('Source 2, Budget'))
    expect(scene.asked).toContain('turn to Work/Budget.md')
    cite()
    expect(told()).toBe('sources ')
    expect(screen.queryByRole('region', { name: 'Sources, lit in Neurons' })).toBeNull()
  })

  it('are there as well when the brain is opened only then', async () => {
    cite('Work/Plan.md')
    await open()
    cite('Work/Plan.md')
    await view()
    await waitFor(() => expect(told()).toBe('sources 1 Work/Plan.md'))
  })

  it('are put out with Escape, stay out while more of that answer comes, and are lit by the next one', async () => {
    await open()
    await view()
    cite('Work/Plan.md')
    choose('Home.md', 'no')
    press('Escape')
    expect(told()).toBe('sources 1 Work/Plan.md')
    press('Escape')
    expect(told()).toBe('sources ')
    cite('Work/Plan.md', 'Work/Budget.md')
    expect(told()).toBe('sources ')
    cite()
    cite('Work/Budget.md')
    expect(told()).toBe('sources 1 Work/Budget.md')
    fireEvent.click(button('Put out the lights of the sources'))
    expect(told()).toBe('sources ')
  })

  it('make way for a search', async () => {
    await open()
    await view()
    cite('Work/Plan.md')
    await screen.findByRole('region', { name: 'Sources, lit in Neurons' })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'old' } })
    expect(screen.queryByRole('region', { name: 'Sources, lit in Neurons' })).toBeNull()
  })

  it('are in the list too, and lead to the notes there', async () => {
    await open()
    await view()
    press('l')
    cite('Work/Plan.md', 'Work/Budget.md', 'Work/Plan.md')
    const [section] = screen.getAllByRole('heading', { name: 'Sources' })
    expect([...section!.parentElement!.querySelectorAll('li')].map((one) => one.textContent)).toEqual(['Sources 1 and 3: Plan', 'Source 2: Budget'])
    fireEvent.click(within(section!.parentElement!).getByRole('link', { name: 'Budget' }))
    expect(store().activeNote()?.path).toBe('Work/Budget.md')
  })
})

describe('what happened today', () => {
  const morning = async (): Promise<void> => {
    await open()
    const now = Date.now()
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md', { time: now - 2_000, quiet: true })
    vault.entry(CODEX, 'edit', 'Work/Budget.md', { time: now - 1_000, quiet: true })
  }

  it('is played once when the brain is opened, and has who it was with the last they did', async () => {
    await morning()
    await view()
    expect(await screen.findByText(/^Earlier today, .* Claude Code changed "Plan"\.$/)).toBeTruthy()
    const today = screen.getByRole('region', { name: 'Today' })
    expect(within(today).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Codex CLI\d\d:\d\dchanged "Budget"$/),
      expect.stringMatching(/^Claude Code\d\d:\d\dchanged "Plan"$/),
    ])
    fireEvent.click(button('Stop'))
    expect(screen.queryByText(/^Earlier today, /)).toBeNull()
    fireEvent.click(within(today).getByRole('button', { name: /^Codex CLI/ }))
    expect(scene.asked).toContain('turn to Work/Budget.md')
    // Opened again within the hour it is quiet.
    cleanup()
    scene.lit.length = 0
    await view()
    expect(screen.queryByText(/^Earlier today, /)).toBeNull()
    expect(scene.lit).toEqual([])
    press(' ')
    expect(screen.getByText(/^Earlier today, /)).toBeTruthy()
  })

  it('is only said, and not played, where nothing is to move', async () => {
    systemSays('reduced-motion')
    await morning()
    await view()
    expect(scene.lit).toEqual([])
    expect(screen.getByRole('status').textContent).toBe('Earlier today: 2 changes by Claude Code and Codex CLI. Press l for the list.')
    // And nobody is told how to get to the list who is there.
    press('l')
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('is only said while the battery is low', async () => {
    const battery = { charging: false, level: 0.1 }
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as object, { getBattery: async () => battery }))
    await morning()
    await view()
    expect(screen.getByRole('status').textContent).toMatch(/^Earlier today: 2 changes/)
    expect(scene.lit).toEqual([])
    expect(screen.queryByText(/^Earlier today, /)).toBeNull()
    // With enough of it, it is played.
    cleanup()
    battery.level = 0.9
    saveVaultList('brain', names(), ['{}'])
    await view()
    expect(await screen.findByText(/^Earlier today, /)).toBeTruthy()
  })

  it('is played when it was played last in an hour that is still to come, as the clock was put back', async () => {
    await morning()
    saveVaultList('brain', names(), [JSON.stringify({ played: Date.now() + 7_200_000 })])
    await view()
    expect(await screen.findByText(/^Earlier today, /)).toBeTruthy()
  })

  it('is of yesterday once it is midnight, without anything else happening', async () => {
    vi.useFakeTimers({ now: new Date(2026, 4, 12, 23, 59, 0), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    saveVaultList('brain', [], ['lights'])
    await open()
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md', { time: Date.now() - 2_000, quiet: true })
    render(<BrainView paneId={store().activePaneId} />)
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
    const today = (): HTMLElement => screen.getByRole('region', { name: 'Today' })
    expect(within(today()).getAllByRole('listitem')).toHaveLength(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(31_000)))
    expect(within(today()).queryAllByRole('listitem')).toHaveLength(0)
    expect(today().textContent).toContain('Nothing has changed yet.')
  })

  it('can be played again also when nothing had happened before the tab was opened', async () => {
    await open()
    await view()
    press(' ')
    expect(scene.lit).toEqual([])
    fireEvent.click(button('More choices'))
    expect(screen.getByRole('menuitem', { name: /Play today again/ }).getAttribute('aria-disabled')).toBe('true')
    press('Escape', screen.getByRole('menuitem', { name: /Play today again/ }))
    await act(async () => void (await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nNow.\n')))
    scene.lit.length = 0
    fireEvent.click(button('More choices'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Play today again' }))
    expect(screen.getByText(/^Earlier today, .* Claude Code changed "Plan"\.$/)).toBeTruthy()
    expect(scene.lit).toEqual([expect.objectContaining({ note: 'Work/Plan.md', word: 'changed', earlier: true })])
  })

  it('has what happens now at the top, with nothing invented for others', async () => {
    await morning()
    await view()
    await act(async () => void (await vault.write(ANNA, 'Home.md', '# Home\n')))
    const rows = within(screen.getByRole('region', { name: 'Today' })).getAllByRole('listitem')
    expect(rows[0]!.textContent).toMatch(/^Anna.*changed "Home"$/)
    expect(rows).toHaveLength(3)
  })
})

describe('what else is on the screen', () => {
  it('is how much waits for the reader, and the way there', async () => {
    await open()
    await view()
    expect(screen.queryByText(/for you$/)).toBeNull()
    act(() => useAppStore.setState({ waitingCount: 1 }))
    expect(button('1 waits for you')).toBeTruthy()
    act(() => useAppStore.setState({ waitingCount: 2 }))
    fireEvent.click(button('2 wait for you'))
    expect(store().activeTab()?.kind).toBe('changes')
  })

  it('is since when the server is away, also for whoever only hears it, with the day when it is another one', async () => {
    const heard = (): string[] => [...document.querySelectorAll('[aria-live]')].map((one) => one.textContent!)
    reach.since = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
    await open()
    const region = await view()
    // What is said stands in something that was there before.
    const spoken = [...document.querySelectorAll('[aria-live]')].at(-1)!
    expect(await screen.findAllByText('Not connected since 00:00.')).toHaveLength(2)
    expect(region.className).toContain('is-away')
    expect(spoken.isConnected && heard().includes('Not connected since 00:00.')).toBe(true)
    cleanup()
    reach.since -= 60_000
    await view()
    expect(await screen.findAllByText('Not connected since yesterday 23:59.')).toHaveLength(2)
  })

  it('is one row of buttons whose name is right for the picture and for the list', async () => {
    await open()
    await view()
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'All neurons' })).toBeTruthy()
    press('l')
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Show the neurons' })).toBeTruthy()
  })
})

describe('the list', () => {
  const happened = (): string[] => [...document.querySelectorAll('.brain-happened li')].map((row) => row.textContent!.replace(/^\d\d:\d\d/, ''))

  it('has what was lit, in sentences whose names lead to the notes that are there', async () => {
    await open()
    await view()
    await act(async () => void (await vault.write(CLAUDE, 'Work/Budget.md', '# Budget\n\n900\n')))
    await act(async () => void (await vault.remove(CODEX, 'Work/Old plan.md')))
    press('l')
    expect(choicesOf(names()).list).toBe(true)
    expect(happened()).toEqual(['Codex CLI deleted "Old plan".', 'Claude Code changed "Budget".'])
    expect(scene.lit).toHaveLength(2)
    expect(screen.queryByRole('link', { name: 'Old plan' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('link', { name: 'Budget' }), { key: 'Enter' })
    expect(store().activeNote()?.path).toBe('Work/Budget.md')
  })

  it('says many of one app in one sentence, and goes on without a picture', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `Many/Note ${i}.md`)
    await open({ ...SEED, ...Object.fromEntries(many.map((path) => [path, '# Note\n'])) })
    saveVaultList('brain', names(), ['{"list":true}'])
    await view()
    expect(made.started).toBe(0)
    await act(async () => {
      for (const path of many) vault.entry(CLAUDE, 'edit', path)
    })
    expect(happened()).toHaveLength(1)
    expect(happened()[0]).toMatch(/^Claude Code changed \d+ notes\.$/)
    press('l')
    await vi.waitFor(() => expect(made.started).toBe(1))
  })

  it('has the folders with their notes, and opens at the small ones when their name was pressed', async () => {
    await open()
    await view()
    act(() => scene.onOthers())
    expect(screen.getByText('4 notes, 3 links')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Plan' })).toBeNull()
    // A name stands for itself: with one that is written from the right, the number would be on its other side.
    const work = screen.getByText('Work', { selector: 'summary bdi' }).closest('details')!
    work.open = true
    fireEvent(work, new Event('toggle'))
    expect(within(work).getAllByRole('link').map((row) => row.textContent)).toEqual(['Budget', 'Old plan', 'Plan'])
  })

  it('has only what is found while something is searched for', async () => {
    await open()
    await view()
    press('l')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'old' } })
    expect(screen.getAllByRole('heading').map((one) => one.textContent)).toEqual(['Found'])
    expect(screen.getAllByRole('link').map((one) => one.textContent)).toEqual(['Old plan'])
  })

  it('ends with how many more there are, and the way to them', async () => {
    const many = Array.from({ length: 130 }, (_, i) => `Many/Note ${i}.md`)
    await open(Object.fromEntries(many.map((path) => [path, '# Note\n'])))
    const now = Date.now()
    many.forEach((path, i) => vault.entry(i % 2 ? CLAUDE : CODEX, 'edit', path, { time: now - 130 + i, quiet: true }))
    saveVaultList('brain', names(), ['{"list":true}'])
    await view()
    expect(await screen.findByRole('heading', { name: /^(Earlier today|Yesterday)$/ })).toBeTruthy()
    expect(happened()).toHaveLength(101)
    expect(happened().at(-1)).toBe('30 more in Changes')
    fireEvent.click(screen.getByRole('link', { name: '30 more in Changes' }))
    expect(store().activeTab()?.kind).toBe('changes')
  })

  it('has more notes of a folder when they are asked for, and the keys go on at the first of them', async () => {
    const many = Array.from({ length: 230 }, (_, i) => `Many/Note ${1_000 + i}.md`)
    await open(Object.fromEntries(many.map((path) => [path, '# Note\n'])))
    saveVaultList('brain', names(), ['{"list":true}'])
    await view()
    const folder = (await screen.findByText('Many', { selector: 'summary bdi' })).closest('details')!
    folder.open = true
    fireEvent(folder, new Event('toggle'))
    expect(within(folder).getAllByRole('link')).toHaveLength(200)
    button('Show 30 more').focus()
    fireEvent.click(button('Show 30 more'))
    expect(within(folder).getAllByRole('link')).toHaveLength(230)
    expect(document.activeElement?.textContent).toBe('Note 1200')
  })

  it('says that what happened before could not be read', async () => {
    await open()
    vault.mute = true
    await view()
    press('l')
    expect(screen.getByText('What happened before could not be read.')).toBeTruthy()
  })
})

describe('the help', () => {
  const looksAt = async (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const help = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'What do the lights mean?' })
  const begin = async (): Promise<void> => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await open()
    render(<BrainView paneId={store().activePaneId} />)
    await looksAt(0)
  }

  it('comes by itself once, after the brain was looked at, says that the glow means nothing, and closes with Escape', async () => {
    await begin()
    expect(scene.asked).toContain('brain of 4')
    await looksAt(3_900)
    expect(help()).toBeNull()
    await looksAt(200)
    expect(help()!.textContent).toContain('The slow glow along the arms means nothing. A coloured light is something that happened.')
    expect(help()!.contains(document.activeElement)).toBe(false)
    // The keys may still be where the brain was opened from.
    press('Escape', document.body)
    expect(help()).toBeNull()
    cleanup()
    render(<BrainView paneId={store().activePaneId} />)
    await looksAt(10_000)
    expect(help()).toBeNull()
    fireEvent.click(button('What do the lights mean?'))
    expect(document.activeElement).toBe(help())
    press('Escape', help()!)
    expect(document.activeElement).toBe(button('What do the lights mean?'))
  })

  it('does not come over a note that was chosen, and not where it was asked for already', async () => {
    await begin()
    await looksAt(2_000)
    choose('Work/Plan.md', 'no')
    await looksAt(10_000)
    expect(help()).toBeNull()
    press('Escape')
    await looksAt(3_900)
    expect(help()).toBeNull()
    fireEvent.click(button('What do the lights mean?'))
    press('Escape', help()!)
    await looksAt(10_000)
    expect(help()).toBeNull()
  })

  it('has only its first sentences when it came by itself, and the rest behind a button', async () => {
    await begin()
    await looksAt(4_100)
    expect(help()!.classList.contains('is-short')).toBe(true)
    // By which the picture knows that it is to make room.
    expect(help()!.hasAttribute('data-stays')).toBe(true)
    button('More').focus()
    fireEvent.click(button('More'))
    expect(help()!.classList.contains('is-short')).toBe(false)
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    expect(document.activeElement).toBe(help())
    press('Escape', help()!)
    fireEvent.click(button('What do the lights mean?'))
    expect(help()!.classList.contains('is-short')).toBe(false)
    expect(help()!.hasAttribute('data-stays')).toBe(false)
  })

  it('says what a neuron is, and the keys where there are some, and the fingers where there are none', async () => {
    await open()
    await view()
    fireEvent.click(button('What do the lights mean?'))
    expect(help()!.textContent).toContain('Each note is a neuron, and each folder a large one')
    expect(help()!.textContent).toContain('scroll to come nearer')
    expect(help()!.textContent).toContain('take one and pull. A note swings back, and a folder stays where you put it')
    expect(help()!.textContent).toContain('With keys: arrows turn them, n and p go from note to note, Enter opens one, f goes to its folder, Alt and arrows move that, 0 shows all of them, l is the list.')
    cleanup()
    systemSays('pointer: coarse')
    await view()
    fireEvent.click(button('What do the lights mean?'))
    expect(help()!.textContent).toContain('use two fingers to come nearer')
    expect(help()!.textContent).toContain('hold one for a moment, and pull')
    expect(help()!.textContent).not.toContain('With keys')
  })
})

describe('the menu', () => {
  it('is walked with the keys, and what is switched is kept and seen at once', async () => {
    await open()
    await view()
    fireEvent.click(button('More choices'))
    const menu = screen.getByRole('menu')
    const [turn, still, say] = within(menu).getAllByRole('menuitemcheckbox') as [HTMLElement, HTMLElement, HTMLElement]
    expect(document.activeElement).toBe(turn)
    press('ArrowDown', turn)
    expect(document.activeElement).toBe(still)
    fireEvent.click(still)
    expect(still.getAttribute('aria-checked')).toBe('true')
    expect(turn.getAttribute('aria-disabled')).toBe('true')
    expect(scene.asked.slice(-2)).toEqual(['still', 'rests'])
    fireEvent.click(say)
    expect(choicesOf(names())).toMatchObject({ still: true, say: false })
    press('End', say)
    const play = within(menu).getByRole('menuitem', { name: 'Play today again' })
    expect(document.activeElement).toBe(play)
    // There is nothing of today yet.
    fireEvent.click(play)
    expect(screen.getByRole('menu')).toBeTruthy()
    // Escape is for the menu, and not for the note that is chosen.
    choose('Home.md', 'no')
    press('Escape', play)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button('More choices'))
    expect(screen.getByRole('region', { name: 'Home' })).toBeTruthy()
  })

  it('puts the folders back, and says so only where somebody moved one', async () => {
    await open()
    await view()
    const back = () => screen.queryByRole('menuitem', { name: /^Put the folders back/ })
    fireEvent.click(button('More choices'))
    expect(back()).toBeNull()
    act(() => scene.onMoved('Work', [1, 0, 0]))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Put the folders back/ }))
    expect(scene.asked).toContain('free')
    expect(loadVaultList('brainFolders', names())).toEqual([])
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(button('More choices'))
    expect(back()).toBeNull()
  })
})

it('speaks of neurons only, wherever one can read or hear it', async () => {
  localStorage.clear()
  await open()
  const holder = await view()
  const said = (): string => [holder.textContent, ...[...holder.querySelectorAll('*'), holder].flatMap((one) => ['title', 'aria-label', 'placeholder'].map((name) => one.getAttribute(name)))].join('\n')
  act(() => scene.onMoved('Work', [1, 0, 0]))
  choose('Home.md', 'no')
  fireEvent.click(button('More choices'))
  expect(said()).toContain('Put the folders back')
  expect(said()).not.toMatch(/brain/i)
  fireEvent.click(button('What do the lights mean?'))
  expect((await screen.findByRole('dialog')).textContent).toContain('Moving neurons changes nothing in your notes.')
  expect(said()).not.toMatch(/brain/i)
  press('l')
  expect(await screen.findByRole('button', { name: 'Show the neurons' })).toBeTruthy()
  expect(said()).not.toMatch(/brain/i)
})
