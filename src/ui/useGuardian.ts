/**
 * SpaceLink — has the guardian look at the notes, without anybody noticing.
 *
 * All notes are looked at once the vault is open, and again when they have been
 * left alone for half a minute, or a second while the review is on the screen.
 * What was read of a note is kept with it, so only the first look is long. It
 * is done in slices, between which the page can draw and take what is typed.
 */
import { useEffect } from 'react'

import { inspect, type HasFile, type Report } from '../core/guardian'
import { loadVaultList, saveVaultList } from '../core/vaultLists'
import { indexNow, useAppStore } from '../state/store'
import type { Note, NotePath, VaultFile } from '../types'
import { buildAttachmentIndex, resolveAttachment } from './useRenderContext'
import { NOT_LOOKED, useReview } from './reviewState'
import { useNow } from './useBoard'

/** How long nothing is to have changed, in ms. */
const QUIET = 30_000
/** The same while somebody looks at the review. */
const QUIET_ON_SCREEN = 1_000
/** Who types without a pause for longer than this is not waited for. */
const LONGEST = 5 * 60_000
/** When a slice ends, in ms. The step it is in then may take 3 more: with 8 the page still draws 60 times a second. */
const SLICE = 5
/** The same while nobody sees the page: its timers come once a second then. */
const SLICE_HIDDEN = 50

const store = () => useAppStore.getState()

/* ---- when ---------------------------------------------------------------- */

interface Looked {
  notes: ReadonlyMap<NotePath, Note>
  files: readonly VaultFile[]
}

/** How many ask for it: the background of the app, and the review while it is open. */
let users = 0
let onScreen = 0
let leave: (() => void) | null = null

let timer: ReturnType<typeof setTimeout> | undefined
/** What the last look was at. */
let looked: Looked | null = null
/** The vault that look was in, and the rights the person had there. */
let epoch = -1
let rights = 0
/** Since when there is something it has not seen. */
let since: number | null = null
/** The look that is going on. */
let current: object | null = null
/** Whether the next one is to follow it at once. */
let isDue = false
/** Told once a look that began after they asked is over. */
let waiting: (() => void)[] = []

function forget(): void {
  clearTimeout(timer)
  timer = undefined
  looked = null
  since = null
  current = null
  isDue = false
  waiting.splice(0).forEach((tell) => tell())
  useReview.setState(NOT_LOOKED)
}

function plan(wait: number): void {
  since ??= Date.now()
  clearTimeout(timer)
  const most = waiting.length > 0 ? 0 : Math.min(wait, since + LONGEST - Date.now())
  timer = setTimeout(() => void look(), Math.max(0, most))
}

/** After each change of the store, so after each letter. */
function notice(): void {
  const { adapter, loading, notes, attachments, vaultEpoch, accessEpoch } = store()
  // With other rights, too: what was found may name a note this person is not to know of any more.
  if (vaultEpoch !== epoch || accessEpoch !== rights || adapter === null) {
    if (epoch !== -1) forget()
    epoch = adapter === null ? -1 : vaultEpoch
    rights = accessEpoch
  }
  if (adapter === null || loading) return
  if (looked === null) {
    if (since === null) plan(0)
  } else if (looked.notes !== notes || looked.files !== attachments) {
    // A note that is gone is not to be talked about for long.
    plan(onScreen > 0 || notes.size < looked.notes.size ? QUIET_ON_SCREEN : QUIET)
    // It is planned from the last change on, and not from this one.
    looked = { notes, files: attachments }
  }
}

/** Has the notes looked at now. Resolves once that is done, or cannot be. */
export function lookAgain(): Promise<void> {
  if (users === 0 || store().adapter === null) return Promise.resolve()
  const done = new Promise<void>((resolve) => void waiting.push(resolve))
  plan(0)
  return done
}

/* ---- the look -------------------------------------------------------------- */

const isHidden = (): boolean => document.visibilityState === 'hidden'

/** Waits until the page has time; answers for how long, in ms. */
const pause = (): Promise<number> =>
  new Promise((resolve) => {
    if (isHidden()) setTimeout(() => resolve(SLICE_HIDDEN), 0)
    // Safari has no `requestIdleCallback`.
    else if (typeof requestIdleCallback !== 'function') setTimeout(() => resolve(SLICE), 4)
    else {
      const idle = (deadline: IdleDeadline): void =>
        resolve(deadline.didTimeout ? SLICE : Math.min(SLICE, Math.max(1, deadline.timeRemaining())))
      requestIdleCallback(idle, { timeout: 250 })
    }
  })

function findFile(files: readonly VaultFile[]): HasFile {
  const index = buildAttachmentIndex([...files])
  return (target, from) => resolveAttachment(target, from, index) !== null
}

async function look(): Promise<void> {
  // The one that is going on is of what the notes were: this comes right after it.
  if (current !== null) {
    isDue = true
    return
  }
  const { loading, notes, attachments } = store()
  since = null
  // Read anew just now: `notice` has all of it looked at when that is over.
  if (loading) {
    looked = null
    return
  }
  looked = { notes, files: attachments }
  const index = indexNow()
  const me = (current = {})
  const told = waiting.splice(0)
  try {
    const at = Date.now()
    const first = await pause()
    let ends = performance.now() + first
    const steps = inspect({ notes, index, now: at, hasFile: findFile(attachments) })
    for (;;) {
      const step = steps.next()
      if (step.done) {
        if (current === me) show(step.value, at)
        break
      }
      if (performance.now() < ends) continue
      const time = await pause()
      if (current !== me) break
      ends = performance.now() + time
    }
  } catch (error) {
    console.error(error)
    if (current === me) useReview.setState({ failed: error instanceof Error ? error.message : String(error) })
  } finally {
    told.forEach((tell) => tell())
    // Else it was of another vault, or nobody asks any more.
    if (current === me) {
      current = null
      if (isDue) {
        isDue = false
        void look()
      }
    }
  }
}

/* ---- what is new ------------------------------------------------------------ */

/** What this browser would not store, for as long as the page is open. */
let seenHere: { epoch: number; ids: readonly string[] } | null = null

const seenIds = (): Set<string> =>
  new Set([...loadVaultList('reviewSeen', store().listsOf), ...(seenHere?.epoch === epoch ? seenHere.ids : [])])

function show(report: Report, at: number): void {
  const seen = seenIds()
  useReview.setState({ report, at, failed: null, isNew: report.findings.some(({ id }) => !seen.has(id)) })
  if (onScreen > 0) markSeen()
}

/** The person has it before them. Only what is there now is remembered, so the list does not grow for ever. */
function markSeen(): void {
  const { report, isNew } = useReview.getState()
  if (report === null) return
  const ids = report.findings.map(({ id }) => id)
  seenHere = saveVaultList('reviewSeen', store().listsOf, ids) ? null : { epoch, ids }
  if (isNew) useReview.setState({ isNew: false })
}

/* ---- for whoever wants it ----------------------------------------------------- */

/** Has the notes looked at for as long as somebody watches. */
export function watch(): () => void {
  users += 1
  if (users === 1) {
    leave = useAppStore.subscribe(notice)
    notice()
  }
  return () => {
    users -= 1
    if (users > 0) return
    leave?.()
    leave = null
    forget()
    epoch = -1
  }
}

const dayOf = (time: number): string => new Date(time).toDateString()

/** `isShown`: the review is on the screen. */
export function useGuardian(isShown = false): void {
  useEffect(watch, [])
  useEffect(() => {
    if (!isShown) return undefined
    onScreen += 1
    markSeen()
    if (since !== null && looked !== null) plan(QUIET_ON_SCREEN)
    return () => {
      onScreen -= 1
    }
  }, [isShown])

  // Another day, other things are overdue. Not at once: a computer that wakes has old notes for a moment.
  const now = useNow()
  useEffect(() => {
    const { report, at } = useReview.getState()
    if (report !== null && dayOf(now) !== dayOf(at)) plan(QUIET)
  }, [now])
}
