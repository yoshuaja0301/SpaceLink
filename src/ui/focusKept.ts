/** SpaceLink — the keyboard, where what was pressed goes away with that. */
import { useEffect } from 'react'
import type { RefObject } from 'react'

/** What had the keyboard and is gone. */
export interface Gone {
  element: HTMLElement
  /** The part it stood in, of those that `parts` finds. Null when that has gone as well. */
  part: HTMLElement | null
  /** Which of the buttons with its class in that part it was, from 0. */
  at: number
}

const sameIn = (part: HTMLElement, { classList }: Element): HTMLElement[] =>
  classList.length === 0 ? [] : [...part.querySelectorAll<HTMLElement>(`button.${CSS.escape(classList[0]!)}`)]

/** Of buttons like the one that is gone the next, or the last. */
export const nextOf = ({ element, part, at }: Gone): HTMLElement | undefined => {
  const left = part ? sameIn(part, element) : []
  return left[at] ?? left.at(-1)
}

/**
 * Keeps the keyboard in `root` when what had it goes away: whoever has no mouse
 * would begin again at the top of the page. `to` says where it goes on.
 */
export function useFocusKept(root: RefObject<HTMLElement | null>, parts: string, to: (gone: Gone, root: HTMLElement) => HTMLElement | null | undefined): void {
  useEffect(() => {
    const here = root.current
    if (!here) return undefined
    let had: Gone | null = null
    const note = ({ target }: FocusEvent): void => {
      const element = target as HTMLElement
      const part = element.closest<HTMLElement>(parts)
      had = { element, part, at: part ? sameIn(part, element).indexOf(element) : -1 }
    }
    const changes = new MutationObserver(() => {
      if (!had || had.element.isConnected) return
      const gone = { ...had, part: had.part?.isConnected ? had.part : null }
      had = null
      // Not where somebody has put it meanwhile.
      if (document.activeElement === document.body) to(gone, here)?.focus({ preventScroll: true })
    })
    here.addEventListener('focusin', note)
    changes.observe(here, { childList: true, subtree: true })
    return () => {
      here.removeEventListener('focusin', note)
      changes.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- where it goes on is the same in every render
  }, [root, parts])
}
