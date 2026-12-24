/** SpaceLink — opens the task board at one card, wherever that is on it. */
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'

const EVENT = 'spacelink:show-task'

/** What the board is to show, until it has: it may have to be fetched first. */
let asked: NotePath | null = null

export function showTask(path: NotePath): void {
  asked = path
  useAppStore.getState().openView('tasks')
  window.dispatchEvent(new Event(EVENT))
}

/** Has `show` called for each task that is to be shown, also one asked for before the board was there. */
export function whenAsked(show: (path: NotePath) => void): () => void {
  const look = (): void => {
    if (asked === null) return
    const path = asked
    asked = null
    show(path)
  }
  look()
  window.addEventListener(EVENT, look)
  return () => window.removeEventListener(EVENT, look)
}
