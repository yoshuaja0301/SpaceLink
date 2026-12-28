/**
 * SpaceLink — a change in words: who, when, what, and to which file. The
 * History tab, the Changes tab and the undo dialog all say it the same way.
 */
import type { Actor, ChangeEntry, NotePath } from '../types'
import { endOf, sameActor } from '../core/history/changes'
import { named } from '../core/names'
import { serverSays } from '../core/vault/remoteVault'
import { isMarkdown } from '../core/vault/paths'
import { dirname, plainName, useAppStore } from '../state/store'

/** Whether a change was made by whoever reads this. */
export function isYou(actor: Actor): boolean {
  const { you } = serverSays(useAppStore.getState().adapter)
  return you !== undefined && sameActor(actor, you)
}

/** `You`, `Claude Code`, `Outside SpaceLink`. */
export const whoOf = (actor: Actor): string => (isYou(actor) ? 'You' : named(actor.name, actor.kind))

/** The same inside a sentence: `you`. */
export const whoIn = (actor: Actor): string => (isYou(actor) ? 'you' : named(actor.name, actor.kind))

/** `Undid Claude Code's change to "Plan".` */
export function undidIt(actor: Actor, name: string): string {
  if (actor.kind === 'outside') return `Undid the change made to "${name}" outside SpaceLink.`
  return `Undid ${isYou(actor) ? 'your' : `${whoIn(actor)}'s`} change to "${name}".`
}

/** `Claude Code made it`, at the end of a sentence. */
export function madeIt(actor: Actor): string {
  if (actor.kind === 'outside') return 'it was made outside SpaceLink'
  return `${whoIn(actor)} made it`
}

/** What a file is called on the screen: a note without its `.md`, any other file with its ending. */
export const nameOf = (path: NotePath): string => plainName(path)

/** A number with its word: `1 note`, `7 notes`. */
export const count = (number: number, word: string): string =>
  `${number.toLocaleString('en')} ${word}${number === 1 ? '' : 's'}`

/* ---- when ------------------------------------------------------------- */

const two = (number: number): string => String(number).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `14:02` */
export function clockOf(time: number): string {
  const at = new Date(time)
  return `${two(at.getHours())}:${two(at.getMinutes())}`
}

/** `today`, `yesterday`, `12 Dec`, `12 Dec 2024`. */
export function dayOf(time: number, now = Date.now()): string {
  const at = new Date(time)
  const today = new Date(now)
  if (at.toDateString() === today.toDateString()) return 'today'
  // By the calendar and not 24 hours back: a day may have 23 or 25.
  const before = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (at.toDateString() === before.toDateString()) return 'yesterday'
  const day = `${at.getDate()} ${MONTHS[at.getMonth()]}`
  return at.getFullYear() === today.getFullYear() ? day : `${day} ${at.getFullYear()}`
}

/** `today 13:40–14:02`; over midnight both days are said. */
export function stretchOf(from: number, to: number, now = Date.now()): string {
  const [day, last] = [dayOf(from, now), dayOf(to, now)]
  if (day !== last) return `${day} ${clockOf(from)} – ${last} ${clockOf(to)}`
  return clockOf(from) === clockOf(to) ? `${day} ${clockOf(from)}` : `${day} ${clockOf(from)}–${clockOf(to)}`
}

/** When an entry was made, as its row says it: of today only the time. */
export const whenOf = (entry: ChangeEntry, now = Date.now()): string =>
  stretchOf(entry.time, endOf(entry), now).replace(/^today /, '')

/* ---- what ------------------------------------------------------------- */

/** What was done, in a few words: `Edited, 38 saves`. */
export function whatOf(entry: ChangeEntry): string {
  if (entry.undoes?.length) return entry.undoes.length === 1 ? 'Undid a change' : `Undid ${entry.undoes.length} changes`
  if (entry.restores !== undefined) return 'Put an old version back'
  switch (entry.action) {
    case 'create':
      return 'Created'
    case 'remove':
      return 'Deleted'
    case 'rename': {
      const from = entry.from ?? ''
      if (nameOf(from) !== nameOf(entry.path)) return `Renamed from "${nameOf(from)}"`
      return `Moved from ${dirname(from) || 'the top folder'}`
    }
    case 'edit': {
      const did = entry.actor.kind === 'outside' ? 'Changed' : 'Edited'
      return (entry.saves ?? 1) > 1 ? `${did}, ${entry.saves} saves` : did
    }
  }
}

/** Why the text from before `entry` is not there, or undefined when it is. */
export function lostBefore(entry: ChangeEntry): string | undefined {
  if (entry.textKept || entry.action === 'create' || entry.action === 'rename') return undefined
  return entry.before === undefined || entry.noBefore !== undefined
    ? 'The text from before this change is not known.'
    : 'That version is no longer kept.'
}

/** The same as the end of a row: ` · the text before is not known`. */
export function lostInRow(entry: ChangeEntry): string {
  if (lostBefore(entry) === undefined) return ''
  if (entry.noBefore === 'too-big') return ' · too big to keep the text before'
  return entry.before === undefined || entry.noBefore !== undefined
    ? ' · the text before is not known'
    : ' · the text before is no longer kept'
}

/** Whether a file has lines that can be compared. Asked before its bytes are fetched. */
const TEXTS = new Set(['base', 'canvas', 'txt', 'json', 'csv', 'css', 'js', 'html', 'svg', 'yaml', 'yml', 'xml', 'tex', 'bib'])
export const mayBeText = (path: NotePath): boolean =>
  isMarkdown(path) || TEXTS.has(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
