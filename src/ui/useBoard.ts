/**
 * SpaceLink — the tasks of the open vault, as the board has them at this moment.
 *
 * The ribbon, the status bar, the reminders and the board all ask for the same,
 * so it is worked out once for each change of the vault, and again when a claim
 * ends or something falls due: for that there is one clock, and one timer that
 * is set to the next such moment.
 */
import { useEffect, useSyncExternalStore } from 'react'

import { boardOf, readTasks } from '../core/tasks'
import type { Board, Resolve, Task } from '../core/tasks'
import { linkResolver, personName, useAppStore } from '../state/store'
import type { Note, NotePath, VaultIndex } from '../types'

/* ---- the clock -------------------------------------------------------- */

/** Not longer than this without a look: a computer that slept wakes with its timers late. */
const LONGEST = 3_600_000

let clock = Date.now()
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
/** When whoever is on the screen wants to be told that time has passed. */
const wakes = new Map<object, number>()

function plan(): void {
  clearTimeout(timer)
  if (listeners.size === 0) return
  const next = Math.min(...[...wakes.values()].filter((moment) => moment > clock), Date.now() + LONGEST)
  timer = setTimeout(tick, Math.max(0, next - Date.now()))
}

function tick(): void {
  clock = Date.now()
  listeners.forEach((tell) => tell())
  plan()
}

const onVisible = (): void => {
  if (document.visibilityState !== 'hidden') tick()
}

function subscribe(tell: () => void): () => void {
  if (listeners.size === 0) {
    clock = Date.now()
    document.addEventListener('visibilitychange', onVisible)
  }
  listeners.add(tell)
  plan()
  return () => {
    listeners.delete(tell)
    plan()
    if (listeners.size === 0) document.removeEventListener('visibilitychange', onVisible)
  }
}

function read(): number {
  // It stood still for as long as nobody looked.
  if (listeners.size === 0 && Math.abs(Date.now() - clock) > 1_000) clock = Date.now()
  return clock
}

/** The time, as it was at the last moment something changed by it. */
export const useNow = (): number => useSyncExternalStore(subscribe, read)

/** Has `useNow` give a new time once `moment` has come. */
export function useWakeAt(moment: number): void {
  useEffect(() => {
    const me = {}
    wakes.set(me, moment)
    plan()
    return () => {
      wakes.delete(me)
      plan()
    }
  }, [moment])
}

/** The first of `moments` that is still to come. */
export function nextOf(moments: Iterable<number | null | undefined>, now: number): number {
  let next = Infinity
  for (const moment of moments) if (moment != null && moment > now && moment < next) next = moment
  return next
}

/* ---- the board -------------------------------------------------------- */

export interface Seen {
  tasks: readonly Task[]
  board: Board
  now: number
  /** What the person at this device is called in the notes. */
  me: string
  resolve: Resolve
  /** When it will look different without a change of the vault. */
  next: number
}

let last: { notes: ReadonlyMap<NotePath, Note>; index: VaultIndex; seen: Seen } | null = null

function look(notes: ReadonlyMap<NotePath, Note>, index: VaultIndex, me: string, now: number): Seen {
  if (last && last.notes === notes && last.index === index && last.seen.me === me && last.seen.now === now) return last.seen
  const tasks = readTasks(notes)
  const resolve = linkResolver(index)
  const next = nextOf(tasks.flatMap((task) => [task.due?.at, task.claimedUntil]), now)
  last = { notes, index, seen: { tasks, board: boardOf(tasks, now, resolve, me), now, me, resolve, next } }
  return last.seen
}

export function useBoard(): Seen {
  const notes = useAppStore((state) => state.notes)
  const index = useAppStore((state) => state.index)
  const me = useAppStore((state) => personName(state.adapter))
  const seen = look(notes, index, me, useNow())
  useWakeAt(seen.next)
  return seen
}

/* ---- the form --------------------------------------------------------- */

export interface TaskFormRequest {
  /** The task to edit; a new one without it. */
  path?: NotePath
  /** Told which task it was, once it is saved. */
  done?(path: NotePath): void
}

export const TASK_FORM_EVENT = 'spacelink:task-form'

/** Opens the form, whatever is on the screen. */
export const askForTask = (request: TaskFormRequest = {}): void =>
  void window.dispatchEvent(new CustomEvent(TASK_FORM_EVENT, { detail: request }))
