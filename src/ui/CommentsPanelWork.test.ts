/** Where a comment stands, whose turn it is, and what is done to one from the screen. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Box } from '../core/canvas/geometry'
import { arrow, card, group, modelOf } from '../core/canvas/testing'
import type { CanvasEdge, CanvasModel, CanvasNode } from '../core/canvas/types'
import { readComments } from '../core/comments'
import { createMemoryVault } from '../core/vault/memoryVault'
import { createRemoteVault } from '../core/vault/remoteVault'
import { documentAt, openDocument, saveDocument } from '../state/documents'
import { useAppStore } from '../state/store'
import { draftOf, forgetDraft, setDraft } from './CommentsPanelDrafts'
import { heightFor, roomFor, withTallComments } from './canvas/comments'
import { answer, commentIn, commentOnCard, commentOnNote, commentsOfCanvas, commentsOfNote, placeBeside, remove, timeOf, turnOf } from './CommentsPanelWork'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const PATH = 'Plan.canvas'

const said = (...entries: string[]): string => ['> [!comment] Rina, 2026-12-24 09:00', '> First.', ...entries.flatMap((one) => ['>', `> ${one}`])].join('\n')
const turn = (text: string, me: string | null = 'Rina') => turnOf(readComments(text)[0]!, me)
const toasts = (): string[] => store().toasts.map(({ message }) => message)

let release = (): void => {}
afterEach(async () => {
  if (documentAt(PATH)) await saveDocument(PATH)
  release()
  release = () => {}
})
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  useAppStore.setState(PRISTINE, true)
})

describe('where a comment stands', () => {
  it('is the line of its words, past the other comments there', () => {
    const text = ['# Opening', '', 'The bank pays,', 'and we do not.', '', said(), '', said('**Budi, 2026-12-24 10:00:** Yes.'), '', '- [ ] Call', '  > [!comment] Rina, 2026-12-24 09:00', '  > First.'].join('\n')
    const placed = commentsOfNote(text)
    expect(placed.map(({ at }) => at)).toEqual([3, 3, 14])
    expect(placed[0]!.about).toContain('The bank pays')
    expect(placed[2]!.about).toBe('Call')
    // The same words at the same time in two places are two comments.
    expect(new Set(placed.map(({ key }) => key)).size).toBe(3)
  })

  it('is the comment itself when nothing is above it', () => {
    expect(commentsOfNote(said())).toMatchObject([{ at: 1, about: '' }])
    expect(commentsOfNote('No comment here.')).toEqual([])
  })

  it('keeps its key while it is answered', () => {
    const [before] = commentsOfNote(`Words.\n\n${said()}\n`)
    const [after] = commentsOfNote(`More words.\n\nWords.\n\n${said('**Budi, 2026-12-24 10:00:** Yes.')}\n`)
    expect(after!.key).toBe(before!.key)
  })

  it('on a canvas is the card its arrow leads to, whichever way it was drawn', () => {
    const one = (edges: CanvasEdge[]): CanvasModel => ({ nodes: [card('a', 0, 0, { text: 'Rent a van' }), card('c', 300, 0, { text: said() })], edges })
    expect(commentsOfCanvas(one([arrow('e', 'c', 'a')]))).toMatchObject([{ card: 'c', at: 'a', about: 'Rent a van' }])
    expect(commentsOfCanvas(one([arrow('e', 'a', 'c')]))).toMatchObject([{ card: 'c', at: 'a', about: 'Rent a van' }])
    expect(commentsOfCanvas(one([]))).toMatchObject([{ card: 'c', at: 'c', about: '' }])
    // In the text of a longer card it is about the words there.
    expect(commentsOfCanvas({ nodes: [card('a', 0, 0, { text: `Rent a van\n\n${said()}` })], edges: [] })).toMatchObject([{ card: 'a', at: 'a', about: 'Rent a van' }])
  })
})

describe('whose turn it is', () => {
  it('goes by the last entry', () => {
    expect(turn(said())).toEqual({ yours: false, words: 'Waits for an answer' })
    expect(turn(said('**Budi, 2026-12-24 10:00:** Yes.'))).toEqual({ yours: true, words: 'Answered' })
    expect(turn(said('**Budi, 2026-12-24 10:00:** Yes.', '**Rina, 2026-12-24 11:00:** And who pays?'))).toEqual({ yours: false, words: 'Waits for an answer' })
    expect(turn(said(), 'Budi')).toEqual({ yours: true, words: 'Waits for you' })
    // Rina was answered: it is not for a third.
    expect(turn(said('**Budi, 2026-12-24 10:00:** Yes.'), 'Sari')).toEqual({ yours: false, words: 'Waits for Rina' })
  })

  it('goes by who is asked by name', () => {
    expect(turn(said('**Budi, 2026-12-24 10:00:** @Sari do you know?'))).toEqual({ yours: false, words: 'Waits for Sari' })
    expect(turn(said('**Budi, 2026-12-24 10:00:** @Sari do you know?'), 'Sari')).toEqual({ yours: true, words: 'Waits for you' })
    expect(turn(said('**Rina, 2026-12-24 10:00:** @Budi do you know?'))).toEqual({ yours: false, words: 'Waits for Budi' })
    // An address is no name.
    expect(turn(said('**Budi, 2026-12-24 10:00:** Write to you@example.com.'))).toEqual({ yours: true, words: 'Answered' })
  })

  it('is not said of somebody else as if it was the reader', () => {
    expect(turn(said('**Rina, 2026-12-24 09:05:** @You go on.')).words).toBe('Waits for You (somebody else)')
    expect(turn(said('**Budi, 2026-12-24 09:05:** Yes.').replace('Rina', 'Me'), 'Ana').words).toBe('Waits for Me (somebody else)')
  })

  it('is never that of somebody who cannot answer', () => {
    expect(turn(said(), null)).toEqual({ yours: false, words: 'Waits for an answer' })
    expect(turn(said('**Budi, 2026-12-24 10:00:** Yes.'), null)).toEqual({ yours: false, words: 'Waits for Rina' })
  })

  it('reads a time without a zone as the time here, and says when it is none', () => {
    expect(timeOf('2026-12-24 09:05')?.getHours()).toBe(9)
    expect(timeOf('')).toBeNull()
    expect(timeOf('tomorrow')).toBeNull()
  })
})

describe('the place of a new card', () => {
  const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height })
  const SIZE = { width: 100, height: 60 }
  let nth = 0
  const model = (cards: Box[], frames: Box[] = []): CanvasModel => ({
    nodes: [...frames.map(({ x, y, width, height }) => group(`g${nth++}`, x, y, width, height)), ...cards.map((one) => card(`c${nth++}`, one.x, one.y, { width: one.width, height: one.height }))],
    edges: [],
  })

  // The same cases as `crates/spacelink-memory/src/canvas/place.rs`, where AI apps have theirs from.
  it('is the first free side', () => {
    const near = box(0, 0, 200, 100)
    const cards = [near]
    for (const [x, y] of [[240, 0], [0, 140], [-140, 0], [0, -100], [380, 0], [520, 0]]) {
      const spot = placeBeside(near, SIZE, model(cards))
      expect(spot).toMatchObject({ x, y })
      cards.push(spot)
    }
    const crooked = box(3, -7, 200.5, 100)
    expect(placeBeside(crooked, SIZE, model([crooked]))).toEqual(box(260, -20, 100, 60))
  })

  it('is not across a frame', () => {
    const near = box(20, 40, 100, 60)
    const beside = (cards: Box[], frame: Box) => placeBeside(near, SIZE, model(cards, [frame]))
    expect(beside([near], box(0, 0, 400, 200)).x).toBe(160)
    expect(beside([near], box(0, 0, 200, 400))).toMatchObject({ x: 20, y: 140 })
    expect(beside([near], box(140, 0, 600, 90)).y).toBe(140)
    expect(beside([near, box(20, 140, 100, 60), box(-120, 40, 90, 60), box(20, -60, 90, 60)], box(10, 30, 220, 80))).toMatchObject({ x: 280, y: 40 })
  })

  it('is as high as its text', () => {
    expect(heightFor('Hi', 400)).toBe(60)
    expect(heightFor('word '.repeat(30), 400)).toBe(160)
    expect(heightFor('漢字'.repeat(30), 400)).toBe(140)
    expect(heightFor('a\n'.repeat(1000), 400)).toBe(400)
  })
})

describe('a card with a comment somebody else wrote more in', () => {
  const long = said(...Array.from({ length: 4 }, (_, nth) => `**Budi, 2026-12-24 1${nth}:00:** ${'word '.repeat(20)}`))

  it('is drawn as high as its text, and is left as it is in the file', () => {
    const nodes = [card('a', 0, 0), card('c', 300, 0, { text: long, width: 260, height: 60 })]
    const drawn = withTallComments(nodes)
    expect(drawn[0]).toBe(nodes[0])
    expect(drawn[1]!.height).toBe(heightFor(long, 800))
    expect(nodes[1]!.height).toBe(60)
    // The same card again, so that it is not drawn anew for nothing.
    expect(withTallComments([...nodes])[1]).toBe(drawn[1])
    expect(withTallComments([{ ...nodes[1]!, height: 700 }])[0]!.height).toBe(700)
  })

  it('does not lie over the card below, and other cards are as high as somebody made them', () => {
    const nodes = [card('c', 0, 0, { text: long, width: 260, height: 60 }), card('b', 0, 200), card('n', 600, 0, { text: `Words\n\n${long}`, width: 260, height: 60 })]
    expect(withTallComments(nodes).map(({ height }) => height)).toEqual([160, nodes[1]!.height, 60])
    expect(roomFor({ x: 0, y: 0, width: 10, height: 10 }, [])).toBe(Infinity)
    const plain = [nodes[1]!]
    expect(withTallComments(plain)).toBe(plain)
  })
})

describe('changing one', () => {
  const NOTE = 'The bank pays.\n\nAnd more.\n'
  const text = (): string => store().notes.get('Plan.md')!.content

  it('writes, answers, deletes and puts back in a note, to the letter', async () => {
    await store().openVault(createMemoryVault({ 'Plan.md': NOTE }))
    expect(await commentOnNote('Plan.md', 1, 'The bank pays.', 'Rina', 'Agreed?')).toBe(true)
    expect(text()).toMatch(/^The bank pays\.\n\n> \[!comment\] Rina, \d{4}-\d\d-\d\d \d\d:\d\d\n> Agreed\?\n\nAnd more\.\n$/)
    expect(await answer('Plan.md', commentsOfNote(text())[0]!, 'Budi', 'Yes.\n\nBy letter.')).toBe(true)
    const [one] = commentsOfNote(text())
    expect(one!.comment.entries.map((entry) => [entry.name, entry.text])).toEqual([['Rina', 'Agreed?'], ['Budi', 'Yes.\n\nBy letter.']])
    const full = text()
    const back = await remove('Plan.md', one!)
    expect(text()).toBe(NOTE)
    expect(await back!()).toBe(true)
    expect(text()).toBe(full)
  })

  it('leaves one alone that says something else by now', async () => {
    await store().openVault(createMemoryVault({ 'Plan.md': `Words.\n\n${said()}\n` }))
    const [seen] = commentsOfNote(text())
    await answer('Plan.md', seen!, 'Budi', 'Not read yet.')
    const now = text()
    expect(await remove('Plan.md', seen!)).toBeNull()
    expect(text()).toBe(now)
    expect(toasts()).toHaveLength(1)
  })

  const canvas = async (nodes: CanvasNode[], edges: CanvasEdge[] = []): Promise<void> => {
    const text = JSON.stringify({ nodes, edges })
    await store().openVault(createMemoryVault({ [PATH]: text }))
    release = openDocument(PATH)
    await vi.waitFor(() => expect(documentAt(PATH)).toMatchObject({ status: 'ready', text }))
  }
  const model = (): CanvasModel => modelOf(documentAt(PATH)!.text)

  it('puts a yellow card beside the one it is about, with an arrow without a head', async () => {
    await canvas([card('a', 0, 0)])
    expect(commentOnCard(PATH, 'a', 'Rina', 'For how long?')).toBe(true)
    const [, made] = model().nodes
    expect(made).toMatchObject({ type: 'text', x: 240, y: 0, width: 260, height: 120, color: '3' })
    expect(commentIn(made!)?.entries).toMatchObject([{ name: 'Rina', text: 'For how long?' }])
    expect(model().edges).toMatchObject([{ fromNode: made!.id, toNode: 'a', toEnd: 'none' }])
    // On that card it is an answer, in the same card, which grows with it.
    expect(commentOnCard(PATH, made!.id, 'Budi', 'Two days are enough. We can bring it back on Sunday evening, when the shop is closed.')).toBe(true)
    expect(model().nodes).toHaveLength(2)
    expect(commentIn(model().nodes[1]!)?.entries).toHaveLength(2)
    expect(Number(model().nodes[1]!.height)).toBeGreaterThan(120)
  })

  it('takes the card away with its arrows, and puts both back', async () => {
    await canvas([card('a', 0, 0), card('c', 300, 0, { text: said(), color: '3' })], [arrow('e', 'c', 'a')])
    const before = model()
    const back = await remove(PATH, commentsOfCanvas(before)[0]!)
    expect(model()).toMatchObject({ nodes: [{ id: 'a' }], edges: [] })
    expect(await back!()).toBe(true)
    expect(model()).toEqual(before)
  })

  it('leaves the words of a card that has a comment in it', async () => {
    await canvas([card('a', 0, 0, { text: `Rent a van\n\n${said()}` })])
    const before = model()
    const back = await remove(PATH, commentsOfCanvas(before)[0]!)
    expect(model().nodes[0]!.text).toBe('Rent a van')
    await back!()
    expect(model().nodes[0]!.text).toBe(before.nodes[0]!.text)
  })

  it('says that the card is gone', async () => {
    await canvas([card('a', 0, 0)])
    expect(commentOnCard(PATH, 'b', 'Rina', 'Hello')).toBe(false)
    expect(toasts()).toEqual(['This card is not there any more.'])
  })
})

describe('what was typed and not sent', () => {
  it('stays by file and comment, and goes when it was sent', async () => {
    await store().openVault(createMemoryVault({ 'A.md': 'a', 'B.md': 'b' }))
    setDraft('A.md', 'one', 'Yes')
    setDraft('A.md', 'two', 'No')
    setDraft('B.md', 'one', 'Perhaps')
    expect([draftOf('A.md', 'one'), draftOf('A.md', 'two'), draftOf('B.md', 'one'), draftOf('B.md', 'two')]).toEqual(['Yes', 'No', 'Perhaps', ''])
    // Typed on while it was sent.
    forgetDraft('A.md', 'one', 'Ye')
    expect(draftOf('A.md', 'one')).toBe('Yes')
    forgetDraft('A.md', 'one', 'Yes')
    expect(draftOf('A.md', 'one')).toBe('')
    setDraft('A.md', 'two', '')
    setDraft('B.md', 'one', '')
    expect(sessionStorage).toHaveLength(0)
  })

  it('goes along with a file that gets another name', async () => {
    await store().openVault(createMemoryVault({ 'Shop/A.md': 'a' }))
    setDraft('Shop/A.md', 'one', 'Yes')
    await store().renameNote('Shop/A.md', 'Shop/B.md')
    expect([draftOf('Shop/A.md', 'one'), draftOf('Shop/B.md', 'one')]).toEqual(['', 'Yes'])
  })

  it('is not shown to who opens the same vault with another key', async () => {
    const open = async (id: string): Promise<void> => {
      const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const { pathname } = new URL(String(input instanceof Request ? input.url : input))
        const answers: Record<string, unknown> = {
          '/api/health': { ok: true, service: 'spacelink', version: '1.0.0' },
          '/api/vault': { name: 'Family', id: 'one-folder', features: [], you: { kind: 'person', id, name: id, via: 'key' } },
          '/api/files': { files: [] },
        }
        if (pathname === '/api/bundle') return new Response('')
        return Response.json(answers[pathname] ?? {}, { status: pathname in answers ? 200 : 404 })
      })
      const failure = await store().openVault((await createRemoteVault({ url: 'http://127.0.0.1:6100', token: `slk_${id}` })) as never)
      fetched.mockRestore()
      expect(failure).toBeNull()
    }
    await open('rina')
    setDraft('A.md', 'one', 'About Budi')
    await open('budi')
    expect(draftOf('A.md', 'one')).toBe('')
    await open('rina')
    expect(draftOf('A.md', 'one')).toBe('About Budi')
  })

  it('is there while this browser stores nothing', async () => {
    await store().openVault(createMemoryVault({ 'A.md': 'a' }))
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    setDraft('A.md', 'one', 'Yes')
    expect(draftOf('A.md', 'one')).toBe('Yes')
    full.mockRestore()
    setDraft('A.md', 'one', '')
    expect(draftOf('A.md', 'one')).toBe('')
  })
})
