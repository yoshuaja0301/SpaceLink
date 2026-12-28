/**
 * SpaceLink — the comments of a note or a canvas as the panel needs them, and
 * what is done to one from the screen. The format is `core/comments.ts`; here is
 * only where a comment stands, whose turn it is, and what is kept meanwhile.
 *
 * On a canvas a comment is a yellow card beside the one it is about, with an
 * arrow without a head, just as `spacelink-memory` makes it for an AI app
 * (`crates/spacelink-memory/src/canvas`). Its text is the same as in a note.
 */
import { boxOf, isInside, middleOf, nodesById, touches } from '../core/canvas/geometry'
import type { Box } from '../core/canvas/geometry'
import { addEdge, addNode, removeNodes, updateNodes } from '../core/canvas/ops'
import { kindOf, newCanvasId, textIn } from '../core/canvas/types'
import type { CanvasEdge, CanvasModel, CanvasNode } from '../core/canvas/types'
import { aboutWords, addComment, answerComment, commentNow, entryTime, readComments, removeComment, restoreComment, sourceOf } from '../core/comments'
import type { Comment, Entry } from '../core/comments'
import { otherName } from '../core/names'
import { isForPerson } from '../core/tasks'
import type { TextEdit } from '../core/tasks'
import { plainName, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { heightFor, roomFor } from './canvas/comments'
import { isLocked } from './canvas/lock'
import { changeCanvas } from './canvas/useCanvasDocument'
import { byPlace, nameOf } from './canvas/words'
import { draftOf, setDraft } from './CommentsPanelDrafts'
import { changeNote, forgetChange } from './CommentsPanelWaiting'
import type { NoteChange } from './CommentsPanelWaiting'

const store = () => useAppStore.getState()

/* ---- reading ------------------------------------------------------------- */

/** A comment where it stands. */
export interface Placed {
  /** What it is told from others by: its first entry and what it is about (`CommentsPanelRows`). */
  key: string
  comment: Comment
  /** The words it is about; empty when there are none. */
  about: string
  /** Where they are: a line of the note from 1, or a card. */
  at: number | string
  /** The card whose text the comment is in. */
  card?: string
}

const keyOf = ({ about, entries: [first] }: Comment, card = ''): string => JSON.stringify([card, first!.name, first!.time, first!.text, about])

/** Two that begin the same, in one text, are still two. */
function eachWithItsOwnKey(placed: Placed[]): Placed[] {
  const times = new Map<string, number>()
  return placed.map((one) => {
    const nth = times.get(one.key) ?? 0
    times.set(one.key, nth + 1)
    return nth === 0 ? one : { ...one, key: `${one.key} ${nth}` }
  })
}

/** The first line of what a comment stands under: above it, past the other comments there. */
function lineAbove(lines: readonly string[], all: readonly Comment[], comment: Comment): number {
  if (comment.about === '') return comment.line
  let line = comment.line - 1
  for (;;) {
    while (line > 0 && /^[\s>]*$/.test(lines[line - 1]!)) line -= 1
    const other = all.find((one) => one.line <= line && line <= one.end)
    if (!other) break
    line = other.line - 1
  }
  return Math.max(1, line - comment.about.split('\n').length + 1)
}

export function commentsOfNote(text: string): Placed[] {
  const all = readComments(text)
  if (all.length === 0) return []
  const lines = text.split('\n')
  return eachWithItsOwnKey(all.map((comment) => ({ key: keyOf(comment), comment, about: aboutWords(comment.about), at: lineAbove(lines, all, comment) })))
}

export function commentsOfCanvas(model: CanvasModel): Placed[] {
  const nodes = nodesById(model.nodes)
  const placed = byPlace(model.nodes).flatMap((node) => {
    if (kindOf(node) !== 'text') return []
    return readComments(textIn(node, 'text')).map((comment): Placed => {
      const placed = { key: keyOf(comment, node.id), comment, card: node.id }
      if (comment.about !== '') return { ...placed, about: aboutWords(comment.about), at: node.id }
      const arrow = model.edges.find((edge) => edge.fromNode === node.id) ?? model.edges.find((edge) => edge.toNode === node.id)
      const other = arrow && nodes.get(arrow.fromNode === node.id ? arrow.toNode : arrow.fromNode)
      return { ...placed, about: other ? nameOf(other) : '', at: other?.id ?? node.id }
    })
  })
  return eachWithItsOwnKey(placed)
}

/* ---- whose turn it is ---------------------------------------------------- */

/** Whether `me` wrote what is signed with `name`. `User` is a name like others: who has no other signs with it. */
export const isBy = (name: string, me: string | null): boolean => me !== null && name.toLowerCase() === me.toLowerCase()

export interface Turn {
  yours: boolean
  words: string
}

/**
 * Who has to say something now, told by the last entry as an AI app tells it. A
 * name in it is text that anybody can write, so this is a help for the eye only.
 * `me` is null for somebody who cannot answer: nothing waits for them.
 */
export function turnOf({ entries }: Comment, me: string | null): Turn {
  const isMe = (name: string): boolean => isBy(name, me)
  const last = entries.at(-1)!
  const first = entries[0]!
  const asked = /(?:^|\s)@([\p{L}\p{N}][\p{L}\p{N}_-]*)/u.exec(last.text)?.[1]
  if (isMe(last.name)) return { yours: false, words: asked && !isForPerson(asked, me!) ? `Waits for ${otherName(asked)}` : 'Waits for an answer' }
  if (asked) return me !== null && isForPerson(asked, me) ? { yours: true, words: 'Waits for you' } : { yours: false, words: `Waits for ${otherName(asked)}` }
  if (isMe(first.name)) return { yours: true, words: 'Answered' }
  const isIn = entries.some((entry) => isMe(entry.name))
  // Somebody else was answered: it is for them to go on.
  if (!isIn && last.name !== first.name) return { yours: false, words: `Waits for ${otherName(first.name) || 'an answer'}` }
  return me === null ? { yours: false, words: 'Waits for an answer' } : { yours: true, words: 'Waits for you' }
}

/* ---- when ----------------------------------------------------------------- */

/** The time of an entry, which has no zone; null for one that is no time. */
export function timeOf(time: string): Date | null {
  const at = new Date(time.replace(' ', 'T'))
  return time === '' || Number.isNaN(at.getTime()) ? null : at
}

/* ---- changing ------------------------------------------------------------- */

const GONE = 'This comment is not there any more.'
export const LOCKED = 'This canvas is locked. Unlock it in its menu first.'
const FULL = 'This canvas is full. Take a card away first.'

/** On a grid of 20, and 40 away from what is there: as an AI app places its cards. */
const [GRID, GAP] = [20, 40]
const up = (value: number): number => Math.ceil(value / GRID) * GRID
const down = (value: number): number => Math.floor(value / GRID) * GRID
const WIDTH = 260

/** Beside `near`: right, below, left or above, and else further to the right. */
export function placeBeside(near: Box, size: { width: number; height: number }, model: CanvasModel): Box {
  const isTaken = (spot: Box): Box | undefined =>
    model.nodes.map((node) => ({ box: boxOf(node), group: kindOf(node) === 'group' })).find(
      ({ box, group }) =>
        touches(box, spot) &&
        // A frame around both is not in the way: the new card is in it as well.
        !(group && isInside(middleOf(near), box) && isInside(spot, box) && isInside({ x: spot.x + spot.width, y: spot.y + spot.height }, box)),
    )?.box
  const [x, y] = [down(near.x), down(near.y)]
  const right = { x: up(near.x + near.width + GAP), y, ...size }
  const spots = [
    right,
    { x, y: up(near.y + near.height + GAP), ...size },
    { x: down(near.x - GAP - size.width), y, ...size },
    { x, y: down(near.y - GAP - size.height), ...size },
  ]
  const free = spots.find((spot) => !isTaken(spot))
  if (free) return free
  for (let spot = right; ; ) {
    const other = isTaken(spot)
    if (!other) return spot
    spot = { ...spot, x: up(Math.max(other.x + other.width, spot.x) + GAP) }
  }
}

/** The card made as high as its text needs, down to what is below it, and the frame it is in with it. */
function withHeight(model: CanvasModel, node: CanvasNode, text: string): CanvasModel {
  const box = boxOf(node)
  const height = Math.min(roomFor(box, model.nodes), heightFor(text, 800))
  const next = updateNodes(model, [node.id], { text, ...(height > box.height ? { height } : {}) })
  if (height <= box.height) return next
  const frames = model.nodes.filter((other) => kindOf(other) === 'group' && isInside(middleOf(box), boxOf(other)))
  const [frame] = frames.toSorted((a, b) => a.width * a.height - b.width * b.height)
  return frame ? updateNodes(next, [frame.id], { height: Math.max(frame.height, box.y + height + GRID - frame.y) }) : next
}

interface Refused {
  refused: string
}
const isRefused = (next: CanvasModel | Refused): next is Refused => !('nodes' in next)

/** What went wrong has been said by the time this is false. */
function changeModel(path: NotePath, change: (model: CanvasModel) => CanvasModel | Refused): boolean {
  let refused = isLocked(path) ? LOCKED : 'You can read this canvas but not change it.'
  const isDone =
    refused !== LOCKED &&
    changeCanvas(path, (model) => {
      const next = change(model)
      if (isRefused(next)) {
        refused = next.refused
        return model
      }
      refused = ''
      return next
    })
  if (refused === '' && isDone) return true
  // What could not be written has been said there.
  if (refused !== '') store().pushToast(refused, 'error')
  return false
}

/** `edit` on the text of a card. A card with nothing left in it goes, with its arrows. */
const changeCard = (path: NotePath, id: string, edit: TextEdit): boolean =>
  changeModel(path, (model) => {
    const node = nodesById(model.nodes).get(id)
    if (!node || kindOf(node) !== 'text') return { refused: GONE }
    const next = edit(textIn(node, 'text'))
    if (next === null) return model
    if (typeof next !== 'string') return next
    return next.trim() === '' ? removeNodes(model, [id]) : withHeight(model, node, next)
  })

const now = (name: string, text: string): Entry => ({ name, time: entryTime(Date.now()), text })

/** Keeps what could not be written, in the list "Not sent" of the panel, and says so. */
function keepWords(path: NotePath, key: string, text: string, why: string): void {
  const had = draftOf(path, key)
  setDraft(path, key, had === '' || had === text ? text : `${had}\n\n${text}`)
  store().pushToast(`${why} What you wrote is kept in the comments of "${plainName(path)}".`, 'error')
}

/** Whether the answer is there now. What went wrong has been said. `key`: where it is kept if it cannot be made later. */
export async function answer(path: NotePath, { key, comment, card }: Placed, name: string, text: string): Promise<boolean> {
  const entry = now(name, text)
  const edit = answerComment(comment, entry)
  if (card !== undefined) return changeCard(path, card, edit)
  /** As it is read back: what is typed is made plain in places. */
  const [, said] = readComments(answered(entry))[0]!.entries
  return changeNote(path, {
    edit,
    isIn: (note) => commentNow(note, comment)?.entries.some((one) => said && one.name === said.name && one.time === said.time && one.text === said.text) ?? false,
    missed: (at, _why, unsaved) => keepWords(at, key, text, unsaved ? 'Your answer could not be saved.' : 'Your answer could not be added: the comment is not there any more.'),
  })
}

export async function commentOnNote(path: NotePath, line: number, about: string, name: string, text: string, words = ''): Promise<boolean> {
  const edit = addComment(line, about, now(name, `${words} ${text}`.trim()))
  return changeNote(path, {
    edit,
    isIn: (note) => edit(note) === null,
    missed: (at, _why, unsaved) => keepWords(at, newKey(about, words), text, unsaved ? 'Your comment could not be saved.' : 'Your comment could not be added: the paragraph was changed meanwhile.'),
  })
}

/** Under which name what is typed for a new comment is kept. */
export const newKey = (about: string, words = ''): string => `new ${about} ${words}`

/** A comment with `entry` as its only answer. */
function answered(entry: Entry): string {
  const made = addComment(1, 'x', { ...entry, text: 'x' })('x') as string
  return answerComment(readComments(made)[0]!, entry)(made) as string
}

/** The text of a card that is a comment and nothing else. */
function newText(entry: Entry): string {
  // Written by the same code as in a note, under a word that is then taken away.
  const made = addComment(1, 'x', entry)('x')
  return typeof made === 'string' ? made.slice(1).trimStart() : ''
}

/** A comment on a card, or an answer when the card is a comment itself. */
export function commentOnCard(path: NotePath, id: string, name: string, text: string): boolean {
  const entry = now(name, text)
  const said = newText(entry)
  const [card, arrow] = [newCanvasId(), newCanvasId()]
  return changeModel(path, (model) => {
    const about = nodesById(model.nodes).get(id)
    if (!about) return { refused: 'This card is not there any more.' }
    const old = commentIn(about)
    if (old) {
      const next = answerComment(old, entry)(textIn(about, 'text'))
      return typeof next === 'string' ? withHeight(model, about, next) : (next ?? model)
    }
    const size = { width: WIDTH, height: heightFor(said, 400) }
    const place = placeBeside(boxOf(about), size, model)
    const next = addNode(model, { id: card, type: 'text', ...place, text: said, color: '3' })
    if (next === model) return { refused: FULL }
    return addEdge(next, { id: arrow, fromNode: card, toNode: id, toEnd: 'none' })
  })
}

/** The comment a card is, if it is one. */
export function commentIn(node: CanvasNode): Comment | null {
  if (kindOf(node) !== 'text') return null
  const [first] = readComments(textIn(node, 'text'))
  return first?.about === '' ? first : null
}

/** Takes a comment away. What puts it back, or null when it is still there, which has been said. */
export async function remove(path: NotePath, { comment, card }: Placed): Promise<(() => Promise<boolean>) | null> {
  /** The comment as it was when it went, its text, and the text without it. */
  let gone = { comment, source: '', without: '' }
  const edit: TextEdit = (text) => {
    const next = removeComment(comment)(text)
    if (typeof next === 'string') gone = { comment: commentNow(text, comment)!, source: sourceOf(text, comment), without: next }
    return next
  }
  const back: TextEdit = (text) => restoreComment(gone.comment, gone.source, gone.without)(text)

  if (card === undefined) {
    const change: NoteChange = {
      edit,
      isIn: (note) => commentNow(note, comment) === null,
      missed: (at, why) => why !== '' && store().pushToast(`A comment in "${plainName(at)}" was answered before you deleted it. It is still there.`, 'info'),
    }
    if (!(await changeNote(path, change))) return null
    return () => {
      forgetChange(change)
      return changeNote(path, { edit: back, isIn: (note) => back(note) === null, missed: (_at, why) => why !== '' && store().pushToast(why, 'error') })
    }
  }

  let taken: { node: CanvasNode; edges: CanvasEdge[] } | null = null
  const isDone = changeModel(path, (model) => {
    const node = nodesById(model.nodes).get(card)
    const next = node ? edit(textIn(node, 'text')) : null
    if (!node || next === null) return { refused: GONE }
    if (typeof next !== 'string') return next
    if (next.trim() !== '') return updateNodes(model, [card], { text: next })
    taken = { node, edges: model.edges.filter((edge) => edge.fromNode === card || edge.toNode === card) }
    return removeNodes(model, [card])
  })
  if (!isDone) return null
  return async () => {
    if (taken === null) return changeCard(path, card, back)
    const { node, edges } = taken
    // An arrow to a card that went meanwhile stays away.
    return changeModel(path, (model) => {
      const next = addNode(model, node)
      return next === model && !nodesById(model.nodes).has(card) ? { refused: FULL } : edges.reduce(addEdge, next)
    })
  }
}
