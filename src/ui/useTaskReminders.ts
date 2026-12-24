/**
 * SpaceLink — says when something the person has to do is due.
 *
 * There is no server that would do it, so it is the page that looks at the
 * clock, and nothing is said while no page is open. What passed meanwhile is
 * said at the next start: once a day how many are overdue, and each task once
 * for each due date, in whichever tab of the browser comes first.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'

import { checkboxes, isForPerson } from '../core/tasks'
import type { Due } from '../core/tasks'
import { firstTime } from '../core/vaultLists'
import { useAppStore } from '../state/store'
import { nextOf, useBoard, useWakeAt } from './useBoard'
import { openAtLine } from './openAtLine'
import { dateOf } from './taskWords'

/** How many reminders this device remembers to have given. */
const REMEMBERED = 500
/** More than this at a time, as after a night's sleep of the computer, are said as one. */
const ONE_BY_ONE = 3

export interface Reminder {
  id: string
  text: string
  /** What the button says, and does. */
  label: 'Open' | 'Open tasks'
  open(): void
}

interface Item {
  key: string
  title: string
  due: Due
  open(): void
}

const store = () => useAppStore.getState()
const openTasks = (): void => store().openView('tasks')

/** Whether this browser can show a notification of the system, and may. */
export const notificationsAllowed = (): boolean =>
  typeof Notification === 'function' && window.isSecureContext && Notification.permission === 'granted'

function notify({ id, text, open }: Reminder): void {
  if (!store().settings.taskNotifications || !notificationsAllowed()) return
  const options = { body: text, tag: id }
  try {
    const shown = new Notification('SpaceLink', options)
    shown.onclick = () => {
      window.focus()
      shown.close()
      open()
    }
  } catch {
    // Chrome on Android has them shown by the service worker only.
    void navigator.serviceWorker
      ?.getRegistration()
      .then((worker) => worker?.showNotification('SpaceLink', options))
      .catch(() => {})
  }
}

const some = (number: number): string => (number === 1 ? '1 task is' : `${number.toLocaleString('en')} tasks are`)

/** What the person is to be told of: tasks for them or for anyone, and checkboxes, with a due date. */
function useItems(): Item[] {
  const { tasks, me } = useBoard()
  // Nobody waits for this one while they type.
  const notes = useDeferredValue(useAppStore((state) => state.notes))
  const boxes = useMemo(() => checkboxes(notes), [notes])
  return useMemo(
    () => [
      ...tasks.flatMap(({ path, title, status, owner, due }) =>
        due === null || status === 'done' || status === 'cancelled' || (owner !== null && !isForPerson(owner, me))
          ? []
          : [{ key: `${path} ${due.date} ${due.time ?? ''}`, title, due, open: () => store().openPath(path) }],
      ),
      ...boxes.flatMap(({ path, line, text, due }) =>
        due === null ? [] : [{ key: `${path} ${text}`, title: text, due, open: () => openAtLine(path, line) }],
      ),
    ],
    [tasks, me, boxes],
  )
}

export function useTaskReminders(): { reminders: readonly Reminder[]; dismiss(id: string): void } {
  const items = useItems()
  const { now } = useBoard()
  const on = useAppStore((state) => state.settings.taskReminders)
  const ready = useAppStore((state) => state.adapter !== null && !state.loading)
  const epoch = useAppStore((state) => state.vaultEpoch)
  useWakeAt(on ? nextOf(items.map(({ due }) => due.at), now) : Infinity)

  const [given, setGiven] = useState<readonly Reminder[]>([])
  /** When it last looked, and at which vault. */
  const last = useRef<{ epoch: number; now: number } | null>(null)
  // This runs after every letter typed. A state set each time, even to what it
  // was, is an update inside the last one, and React throws after fifty.
  const there = useRef(given)
  there.current = given
  useEffect(() => {
    if (!on || !ready) {
      last.current = null
      if (there.current.length > 0) setGiven([])
      return
    }
    const before = last.current?.epoch === epoch ? last.current.now : null
    last.current = { epoch, now }
    const names = store().listsOf
    const passed = items.filter(({ due }) => due.at <= now)
    const midnight = new Date(now).setHours(0, 0, 0, 0)
    const startOfDay = before === null || before < midnight
    // A day that is over is said with the others that are; a time is said when it comes.
    const since = passed.filter(({ due }) => due.time !== null && due.at > (before ?? midnight - 1))
    const fresh = new Set(firstTime('tasksReminded', names, since.map(({ key }) => key), REMEMBERED))
    const said: Reminder[] = []
    if (startOfDay && passed.length > 0 && firstTime('tasksReminded', names, [`overdue ${dateOf(now)}`], REMEMBERED).length > 0) {
      said.push({ id: 'overdue', text: `${some(passed.length)} overdue.`, label: 'Open tasks', open: openTasks })
    } else if (fresh.size > ONE_BY_ONE) {
      said.push({ id: `due ${now}`, text: `${some(fresh.size)} due now.`, label: 'Open tasks', open: openTasks })
    } else {
      for (const { key, title, open } of since) {
        if (fresh.has(key)) said.push({ id: key, text: `Due now: ${title}`, label: 'Open', open })
      }
    }
    said.forEach(notify)
    if (said.length === 0 && (before !== null || there.current.length === 0)) return
    setGiven((all) => {
      const kept = before === null ? [] : all
      return [...kept.filter(({ id }) => !said.some((one) => one.id === id)), ...said]
    })
  }, [items, now, on, ready, epoch])

  const dismiss = useCallback((id: string) => setGiven((there) => there.filter((one) => one.id !== id)), [])
  // Done or put off meanwhile: there is nothing to remind of any more.
  const reminders = useMemo(() => {
    const open = new Set(items.filter(({ due }) => due.at <= now).map(({ key }) => key))
    return given.filter(({ id, label }) => (label === 'Open' ? open.has(id) : open.size > 0))
  }, [given, items, now])
  return { reminders, dismiss }
}
