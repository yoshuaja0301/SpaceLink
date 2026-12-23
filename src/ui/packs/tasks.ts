/**
 * SpaceLink — the tasks the person and their AI apps share. This holds the
 * names, the number that says how many need the person, and the ways in; the
 * board, the form and the reminders are fetched when they are first used.
 */
import { Fragment, Suspense, createElement, lazy, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useAppStore } from '../../state/store'
import type { CommandSpec } from '../commands'
import { Guard } from '../Guard'
import { TASK_FORM_EVENT, askForTask, useBoard } from '../useBoard'
import type { TaskFormRequest } from '../useBoard'
import type { Pack } from './types'

const store = () => useAppStore.getState()

const TaskForm = lazy(() => import('../TaskForm'))
const TaskReminders = lazy(() => import('../TaskReminders'))
const TaskSettings = lazy(() => import('../settings/TaskSettings'))

const open = (): void => store().openView('tasks')
/** `2 need you`, `1 needs you`. */
const needYou = (number: number): string => (number === 1 ? 'needs you' : 'need you')

const commands = (): CommandSpec[] => [
  { id: 'tasks:open', title: 'Open tasks', section: 'View', enabled: () => store().adapter !== null, run: open },
  { id: 'tasks:new', title: 'New task', section: 'File', enabled: () => store().adapter?.writable === true, run: () => askForTask() },
]

/** The reminders, and the form for whoever asks for it: over the board, or over a note. */
function Background(): ReactElement {
  const there = useAppStore((state) => state.adapter !== null)
  const [request, setRequest] = useState<TaskFormRequest | null>(null)
  useEffect(() => {
    // What is being typed in a form that is open is not thrown away for another.
    const ask = (event: Event): void => setRequest((now) => now ?? (event as CustomEvent<TaskFormRequest>).detail)
    window.addEventListener(TASK_FORM_EVENT, ask)
    return () => window.removeEventListener(TASK_FORM_EVENT, ask)
  }, [])
  return createElement(
    Fragment,
    null,
    there &&
      createElement(Guard, { quiet: true, children: createElement(Suspense, { fallback: null }, createElement(TaskReminders)) }),
    request &&
      createElement(Guard, {
        quiet: true,
        onError: (reason: string) => {
          store().pushToast(`Could not show the form. ${reason}`, 'error')
          setRequest(null)
        },
        children: createElement(
          Suspense,
          { fallback: null },
          createElement(TaskForm, { request, onClose: () => setRequest(null) }),
        ),
      }),
  )
}

export const tasks: Pack = {
  commands,
  useRibbon() {
    const { attention } = useBoard().board
    const label = attention === 0 ? 'Tasks' : `Tasks, ${attention.toLocaleString('en')} ${needYou(attention)}`
    return [{ icon: 'tasks', label, badge: attention, run: open }]
  },
  useStatus() {
    const { attention } = useBoard().board
    if (attention === 0) return null
    return [{ text: `${attention.toLocaleString('en')} task${attention === 1 ? '' : 's'} ${needYou(attention)}`, run: open }]
  },
  tabs: { tasks: { title: () => 'Tasks', icon: 'tasks', view: lazy(() => import('../TaskBoard')) } },
  settings: [
    {
      title: 'Tasks and review',
      view: () => createElement(Suspense, { fallback: null }, createElement(TaskSettings)),
    },
  ],
  background: Background,
}
