/**
 * SpaceLink — deciding on what an AI has suggested.
 *
 * To accept is an ordinary change of the person who does it: made on the
 * version of the note it was worked out from, or not at all. What was written
 * in the note since the suggestion stays, or the reader is asked about it
 * first, with the questions of the undo.
 */
import type { Actor, ChangeEntry, ChangeMarks, NotePath, Proposal, VaultHistory } from '../types'
import { applyHunks, diffLines, endedLike } from '../core/history/diff'
import type { Hunk } from '../core/history/diff'
import { mergedText, mergeFile, opensAs, textIn } from '../core/history/merge'
import type { Merge } from '../core/history/merge'
import { followFiles } from '../core/history/changes'
import { whyNot as whyMayNot } from '../core/vault/access'
import { isMarkdown } from '../core/vault/paths'
import { isSettled } from '../core/vault/remoteVault'
import { dirname, useAppStore } from '../state/store'
import { count, nameOf, whoOf } from './changeWords'
import { formDraft, keepForm } from './taskDrafts'
import { ATTEMPTS, asksTheSame, bytesOf, failed, listAll, renameTo, retypeIn, saveTyping } from './undo'

const store = () => useAppStore.getState()

/* ---- words -------------------------------------------------------------- */

/** A suggestion as the list of changes would have it, for what groups and counts those. */
export const asEntry = ({ id, time, action, path, from, base, after, actor, session }: Proposal): ChangeEntry => ({
  id,
  time,
  action,
  path,
  ...(from === undefined ? {} : { from }),
  // As in the history: a rename changes no text.
  ...(base === undefined || action === 'rename' ? {} : { before: base }),
  ...(after === undefined ? {} : { after }),
  actor,
  ...(session === undefined ? {} : { session }),
  undone: false,
  textKept: true,
})

/** The texts of the suggestions, for what reads those of changes. */
export const textsOfSuggestions = (history: VaultHistory): Pick<VaultHistory, 'text'> => ({
  text: (id, side) => history.proposalText!(id, side === 'before' ? 'base' : 'after'),
})

/** What it wants, in a few words. */
export function wantsTo({ action, path, from = '' }: Pick<Proposal, 'action' | 'path' | 'from'>): string {
  const kind = isMarkdown(path) ? 'note' : 'file'
  if (action === 'create') return `New ${kind}`
  if (action === 'remove') return `Delete this ${kind}`
  if (action === 'edit') return 'Edit'
  return nameOf(from) === nameOf(path) ? `Move from ${dirname(from) || 'the top folder'}` : `Rename from "${nameOf(from)}"`
}

/** `Claude Code suggested a change to "Plan".` */
export function suggested({ actor, action, path, from }: Proposal): string {
  const kind = isMarkdown(path) ? 'note' : 'file'
  const what = {
    create: `a new ${kind}, "${nameOf(path)}"`,
    edit: `a change to "${nameOf(path)}"`,
    remove: `deleting "${nameOf(path)}"`,
    rename: `renaming "${nameOf(from ?? path)}"`,
  }[action]
  return `${whoOf(actor)} suggested ${what}.`
}

const changeOf = (actor: Actor, path: NotePath): string => `${whoOf(actor)}'s change to "${nameOf(path)}"`

/** Why the reader may not decide on it, or undefined when they may. Whoever asks draws again with `accessEpoch`. */
export function whyNotMine({ path, from }: Pick<Proposal, 'path' | 'from'>): string | undefined {
  const { adapter } = store()
  return (from === undefined ? null : whyMayNot(adapter, from)) ?? whyMayNot(adapter, path) ?? undefined
}

/* ---- its parts ---------------------------------------------------------- */

/**
 * The text it was made on and the one it leaves, as they are compared. A
 * program that wrote the note anew with other line endings changed no words:
 * compared to the letter, all of the note would be one part.
 */
export interface Sides {
  base: string
  after: string
  hunks: Hunk[]
}
export function sidesOf(base: string, suggestion: string): Sides {
  const after = endedLike(base, suggestion)
  return { base, after, hunks: diffLines(base, after) }
}

/* ---- accepting ---------------------------------------------------------- */

/** What the person wants of it. Without either it is all of it, as it was suggested. */
export interface Wish {
  /** Only these of its parts. */
  parts?: ReadonlySet<number>
  /** Their own text, and what the note said when they began it; null when there was no note. */
  own?: { from: string | null; text: string }
}

/** What a file holds, and the hash of that. */
export type Present = NonNullable<Awaited<ReturnType<VaultHistory['present']>>>

export type Verdict =
  /** `kept`: something was written after the suggestion, and is still there. */
  | { is: 'accepted'; path: NotePath; kept: boolean }
  /** The same lines were changed since. `now`: what the note says. */
  | { is: 'places'; merge: Merge; now: string }
  /** Changed since, and it can only be taken whole. `hash`: the version that was looked at. `now`: it, for a rename. */
  | { is: 'later'; hash: string; now?: Present }
  /** The new name is another file's by now. */
  | { is: 'taken' }
  /** The note is not there any more. */
  | { is: 'gone' }
  /** It has another name now, and the server takes this only for the old one. */
  | { is: 'renamed'; path: NotePath }
  /** Somebody else was sooner. */
  | { is: 'settled'; message: string }
  /** Not done, and nothing to ask. `away`: the server cannot be reached. `said`: the reader was told why. */
  | { is: 'stuck'; message: string; away?: boolean; said?: boolean }

export type Reply =
  | { to: 'places'; merge: Merge; theirs: ReadonlySet<number> }
  | { to: 'later'; hash: string }
  /** Make the note again. */
  | { to: 'gone' }

/** The change to make, once nothing is left to ask. `now`: what the note says; null when it is not a text, or not there. */
interface Worked {
  is: 'worked'
  data: string | Blob
  hash: string | null
  now: string | null
  kept: boolean
}

const textOf = async (blob: Blob): Promise<string | null> => textIn(await bytesOf(blob))

const nothingLeft = (): Verdict => ({
  is: 'stuck',
  message: 'Nothing of the suggestion would be left, so there is nothing to accept. Reject it instead.',
})

/** What the file is called now, when it was renamed after the suggestion was made. */
async function renamedTo(history: VaultHistory, { time, action, path, from }: Proposal): Promise<NotePath | null> {
  const since = await listAll(history, { since: time })
  const was = action === 'rename' ? from! : path
  // Oldest first, the first rename away from the name leads to the file.
  const away = [...since].sort((a, b) => (a.id < b.id ? -1 : 1)).find((entry) => entry.action === 'rename' && entry.from === was)
  if (!away) return null
  const { fileOf, nameOf: names } = followFiles(since)
  const now = names.get(fileOf.get(away.id)!)
  return now === undefined || now === was ? null : now
}

/** Work out what the note is to say, from what it says now. */
async function workOut(history: VaultHistory, proposal: Proposal, wish: Wish, reply?: Reply): Promise<Worked | Verdict> {
  const { id, action, path, base } = proposal
  const present = await history.present(path)
  if (!present && action === 'edit' && reply?.to !== 'gone') {
    const now = await renamedTo(history, proposal)
    return now === null ? { is: 'gone' } : { is: 'renamed', path: now }
  }
  const text = (side: 'base' | 'after'): Promise<Blob> => history.proposalText!(id, side)
  const hash = present?.hash ?? null
  const later = present !== null && hash !== base

  let start: string | null
  let mine: string | null
  if (wish.own) {
    start = wish.own.from ?? ''
    mine = wish.own.text
    if (!opensAs(path, mine)) return { is: 'stuck', message: `With this text "${nameOf(path)}" could not be opened any more. Nothing was accepted.` }
    if (!present) return { is: 'worked', data: mine, hash, now: null, kept: false }
  } else {
    const after = await text('after')
    // To the byte, with whatever a program would lose on the way.
    if (!wish.parts && !later) return { is: 'worked', data: after, hash, now: present ? await textOf(present.data) : null, kept: false }
    const [old, all] = [action === 'create' ? '' : await textOf(await text('base')), await textOf(after)]
    if (old === null || all === null) {
      if (reply?.to !== 'later' || reply.hash !== hash) return { is: 'later', hash: hash! }
      return { is: 'worked', data: after, hash, now: null, kept: false }
    }
    start = old
    const sides = sidesOf(old, all)
    mine = wish.parts ? applyHunks(old, sides.hunks, wish.parts) : all
    if (wish.parts && !opensAs(path, mine)) {
      return { is: 'stuck', message: `With only these parts "${nameOf(path)}" could not be opened any more. Choose others, or accept all of it.` }
    }
    if (!present) return { is: 'worked', data: mine, hash, now: null, kept: false }
  }

  const now = await textOf(present.data)
  if (now === null) {
    if (reply?.to !== 'later' || reply.hash !== hash) return { is: 'later', hash: hash! }
    return { is: 'worked', data: mine, hash, now: null, kept: false }
  }
  const merge = mergeFile(path, start, now, mine)
  const answered = reply?.to === 'places' && asksTheSame(reply.merge, merge)
  if (merge.conflicts > 0 && !answered) return { is: 'places', merge, now }
  const data = mergedText(merge, answered ? reply.theirs : undefined)
  // The same words by hand are a yes, and so is a yes given again. Choosing none of its words is none.
  if (data === now && (answered || (wish.own && mine === start))) return nothingLeft()
  return { is: 'worked', data, hash, now, kept: later && data !== mine }
}

/** One question to the vault after the other, anew for as long as the note changes under it. */
async function atRest<Done>(
  path: NotePath,
  attempt: () => Promise<Done | Verdict | 'changed'>,
): Promise<Done | Verdict> {
  const { adapter } = store()
  if (!adapter) return { is: 'stuck', message: 'Another vault was opened.' }
  try {
    for (let tries = 0; tries < ATTEMPTS; tries += 1) {
      if (!(await saveTyping(path))) {
        return { is: 'stuck', message: `"${nameOf(path)}" has unsaved changes that could not be saved yet. Nothing was accepted.` }
      }
      const done = await attempt()
      if (done !== 'changed') return done
    }
    return { is: 'stuck', message: `"${nameOf(path)}" keeps changing. Nothing was accepted. Try again in a moment.` }
  } catch (error) {
    const outcome = failed(error, adapter, 'change')
    return isSettled(outcome.message) ? { is: 'settled', message: outcome.message } : outcome
  }
}

/** Make the change it asks for. What has to be asked first comes back instead, and nothing is done. */
export function accept(history: VaultHistory, proposal: Proposal, wish: Wish = {}, reply?: Reply): Promise<Verdict> {
  const { id, action, path, from } = proposal
  const marks: ChangeMarks = { proposal: id }
  const accepted = (kept: boolean): Verdict => ({ is: 'accepted', path, kept })

  // A note that becomes another kind of file, or the other way round: the app has no such rename.
  if (action === 'rename' && isMarkdown(from!) !== isMarkdown(path)) {
    const message = `"${from}" cannot become "${path}" here: one of them is a note, and the other is not. Reject it instead.`
    return Promise.resolve({ is: 'stuck', message })
  }
  if (action === 'rename') {
    return atRest<Verdict>(from!, async () => {
      // The two names say nothing of the text that would come to the new one, and
      // the AI may write under the old one: only what was seen is renamed.
      const now = await history.present(from!)
      const seen = reply?.to === 'later' ? reply.hash : proposal.base
      if (now && now.hash !== seen) return { is: 'later', hash: now.hash, now }
      let done: Awaited<ReturnType<typeof renameTo>>
      try {
        done = await renameTo(history, from!, path, marks, now ?? { hash: '' })
      } catch (error) {
        // Refused for what came in the meantime: that is looked at first.
        const settled = isSettled(error instanceof Error ? error.message : '')
        if (!settled && ((await history.present(from!))?.hash !== now?.hash || (await history.present(path)))) return 'changed'
        throw error
      }
      switch (done) {
        case 'done':
          return accepted(false)
        case 'taken':
          return { is: 'taken' }
        case 'refused':
          return { is: 'stuck', message: `"${nameOf(from!)}" was not renamed.`, said: true }
        case 'gone': {
          const now = await renamedTo(history, proposal)
          return now === null ? { is: 'gone' } : { is: 'renamed', path: now }
        }
      }
    })
  }
  if (action === 'remove') {
    return atRest<Verdict>(path, async () => {
      const present = await history.present(path)
      if (!present) {
        const now = await renamedTo(history, proposal)
        if (now !== null) return { is: 'renamed', path: now }
        // Gone is what was wanted. The server is told, so that it does not wait any more.
        const done = await store().putBack({ kind: 'remove', path, base: { hash: proposal.base ?? '' } }, marks, retypeIn(path))
        return done === 'changed' ? { is: 'gone' } : accepted(false)
      }
      const { hash } = present
      if (hash !== proposal.base && !(reply?.to === 'later' && reply.hash === hash)) return { is: 'later', hash }
      const done = await store().putBack({ kind: 'remove', path, base: { hash } }, marks, retypeIn(path))
      return done === 'changed' ? done : accepted(false)
    })
  }
  return atRest<Verdict>(path, async () => {
    const worked = await workOut(history, proposal, wish, reply)
    if (worked.is !== 'worked') return worked
    const base = worked.hash === null ? null : { hash: worked.hash }
    const done = await store().putBack({ kind: 'write', path, data: worked.data, base }, marks, retypeIn(path))
    return done === 'changed' ? done : accepted(worked.kept)
  })
}

/** The text that accepting would leave, for the person to write in first. */
export function textToEdit(
  history: VaultHistory,
  proposal: Proposal,
  wish: Wish,
  reply?: Reply,
): Promise<{ is: 'text'; from: string | null; text: string } | Verdict> {
  return atRest<{ is: 'text'; from: string | null; text: string }>(proposal.path, async () => {
    const worked = await workOut(history, proposal, wish, reply)
    if (worked.is !== 'worked') return worked
    const text = typeof worked.data === 'string' ? worked.data : await textOf(worked.data)
    if (text === null) return { is: 'stuck', message: 'This is not a text, so it cannot be edited here.' }
    return { is: 'text', from: worked.now, text }
  })
}

export function sayAccepted({ actor }: Proposal, verdict: Verdict): void {
  const { pushToast } = store()
  if (verdict.is === 'accepted') pushToast(`Accepted ${changeOf(actor, verdict.path)}.${verdict.kept ? ' Later changes were kept.' : ''}`, 'success')
  else if (verdict.is === 'settled') pushToast(verdict.message, 'info')
}

/* ---- turning down ------------------------------------------------------- */

/** Turn it down. Null when it is settled now, by this or by somebody else; else why it is not. */
export async function reject(history: VaultHistory, { id }: Proposal, reason: string): Promise<{ message: string; away?: boolean } | { settled?: string }> {
  const { adapter } = store()
  if (!adapter) return { message: 'Another vault was opened.' }
  try {
    await history.settle!(id, 'rejected', reason.trim() || undefined)
    return {}
  } catch (error) {
    const outcome = failed(error, adapter, 'change')
    return isSettled(outcome.message) ? { settled: outcome.message } : { message: outcome.message, ...(outcome.away ? { away: true } : {}) }
  }
}

export const sayRejected = ({ actor, path }: Proposal): void => store().pushToast(`Rejected ${changeOf(actor, path)}.`, 'success')

/* ---- many --------------------------------------------------------------- */

export interface Settled {
  /** How many were accepted, or turned down. */
  done: number
  /** Left waiting, as something has to be asked first. */
  left: Proposal[]
  /** Not looked at, as it was stopped or for the reason in `message`. */
  rest: number
  message?: string
}

export interface Running {
  stopped(): boolean
  onStep(done: number): void
  /** Decided on, by this or by somebody else. */
  onSettled(id: string): void
}

/** One after the other, the oldest first: that is how the AI meant them. */
async function eachOf(
  proposals: readonly Proposal[],
  options: Running,
  decide: (proposal: Proposal) => Promise<'done' | 'left' | 'passed' | { message: string }>,
): Promise<Settled> {
  const all = [...proposals].sort((a, b) => (a.id < b.id ? -1 : 1))
  const settled: Settled = { done: 0, left: [], rest: 0 }
  const { vaultEpoch } = store()
  for (const [index, proposal] of all.entries()) {
    const over = store().vaultEpoch !== vaultEpoch
    if (over || options.stopped()) return { ...settled, rest: all.length - index, ...(over ? { message: 'Another vault was opened.' } : {}) }
    const came = await decide(proposal)
    if (typeof came === 'object') return { ...settled, rest: all.length - index, message: came.message }
    if (came === 'left') settled.left.push(proposal)
    else options.onSettled(proposal.id)
    if (came === 'done') settled.done += 1
    options.onStep(index + 1)
  }
  return settled
}

export const acceptAll = (history: VaultHistory, proposals: readonly Proposal[], options: Running): Promise<Settled> =>
  eachOf(proposals, options, async (proposal) => {
    // Somebody has begun to write their own text for it.
    if (ownTextOf(proposal.id)) return 'left'
    const verdict = await accept(history, proposal)
    if (verdict.is === 'accepted') return 'done'
    if (verdict.is === 'stuck' && verdict.away) return { message: verdict.message }
    return verdict.is === 'settled' ? 'passed' : 'left'
  })

export const rejectAll = (
  history: VaultHistory,
  proposals: readonly Proposal[],
  reason: string,
  options: Running,
): Promise<Settled> =>
  eachOf(proposals, options, async (proposal) => {
    const came = await reject(history, proposal, reason)
    if ('message' in came) return came.away ? { message: came.message } : 'left'
    return came.settled === undefined ? 'done' : 'passed'
  })

/** `Accepted 13 suggestions. 1 needs you: "Budget".` */
export function settledSentence(did: 'Accepted' | 'Rejected', { done, left, rest, message }: Settled): string {
  const said = [`${did} ${count(done, 'suggestion')}.`]
  const names = [...new Set(left.map(({ path }) => `"${nameOf(path)}"`))]
  if (names.length > 0) {
    const listed = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
    said.push(`${left.length} ${left.length === 1 ? 'needs' : 'need'} you: ${listed}.`)
  }
  if (message) said.push(message)
  if (rest > 0) said.push(`${count(rest, 'suggestion')} still ${rest === 1 ? 'waits' : 'wait'}.`)
  return said.join(' ')
}

/* ---- what is typed ------------------------------------------------------ */

/**
 * What was typed about a suggestion and is not sent yet, kept as what is typed
 * about a task is: a list that changes under it, a closed tab or a page that is
 * loaded again must not lose it.
 */
export interface OwnText {
  path: NotePath
  /** What the note said when the text was made; null when there was no note. */
  from: string | null
  /** The text that was offered. */
  made: string
  text: string
}
const OWN = 'suggestions'
export const ownTexts = (): Readonly<Record<string, OwnText>> => formDraft<Record<string, OwnText>>(OWN) ?? {}
export const ownTextOf = (id: string): OwnText | undefined => ownTexts()[id]
export function keepOwnText(id: string, own: OwnText | null): void {
  const { [id]: _, ...others } = ownTexts()
  const next = own ? { ...others, [id]: own } : others
  keepForm(OWN, Object.keys(next).length === 0 ? null : next)
}
export const reasonFor = (key: string): string => formDraft<string>(`reason:${key}`) ?? ''
export const keepReason = (key: string, reason: string): void => keepForm(`reason:${key}`, reason === '' ? null : reason)
