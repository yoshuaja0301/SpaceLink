/**
 * SpaceLink — a key for each file that stays the same when the file gets
 * another name.
 *
 * What is drawn with the path as its key is drawn anew when another device or
 * an AI renames the file, and somebody who was typing in it loses the field,
 * the caret and what is typed next. With this key it goes on.
 */
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'

const keys = new Map<NotePath, string>()
const names = new Map<string, NotePath>()
let count = 0

/** The key of the file that is called `path` now. */
export const keyOf = (path: NotePath): string => keys.get(path) ?? path

/** What the file with this key is called now. */
export const nameOfKey = (key: string): NotePath => names.get(key) ?? key

// In the store, and not in a component: two renames can come between two drawings.
useAppStore.subscribe((state, before) => {
  if (state.renamed === before.renamed || !state.renamed) return
  const { from, to } = state.renamed
  const key = keyOf(from)
  keys.set(to, key)
  names.set(key, to)
  // Whatever takes the old name next is another file.
  const next = `${from} ${(count += 1)}`
  keys.set(from, next)
  names.set(next, from)
})
