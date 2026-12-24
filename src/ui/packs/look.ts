/**
 * SpaceLink — a look and keys of your own. This holds the names, the ways in and
 * where the agreed look is kept; checking it, putting it on and the settings are
 * fetched when there is something to show.
 */
import type { ReactElement } from 'react'
import { createElement, useEffect, useState } from 'react'

import { startedSafe } from '../../core/startAddress'
import { useAppStore } from '../../state/store'
import { SAFE_EVENT } from '../ask'
import type { CommandSpec } from '../commands'
import { fetched } from '../lazy'
import type { Pack } from './types'

const Wearer = fetched<{ raw: string | null; safe: boolean }>(null, () => import('../look/Wearer'))
const LookSettings = fetched(null, () => import('../look/LookSettings'))
const ShortcutSettings = fetched(null, () => import('../shortcuts/ShortcutSettings'))

/** Something else is stored. `detail`: somebody has just chosen it here, so it holds in a window that started without. */
export const LOOK_STORED = 'spacelink:look-stored'
export const sayStored = (chosen: boolean): void => void window.dispatchEvent(new CustomEvent(LOOK_STORED, { detail: chosen }))

export const lookKeys = (): string[] => useAppStore.getState().listsOf.map((name) => `spacelink.look@${name}`)

/** What is stored of the look agreed to for the open vault on this device (`look/agreed.ts` reads it and writes it). */
export function storedLook(): string | null {
  try {
    for (const key of lookKeys()) {
      const raw = localStorage.getItem(key)
      if (raw !== null) return raw
    }
  } catch {
    // Storage is refused here: the plain look.
  }
  return null
}

/** For good. Nothing is fetched for this: it is a way out. */
export function turnLookOff(): void {
  for (const key of lookKeys()) localStorage.removeItem(key)
  sayStored(true)
  useAppStore.getState().pushToast('Your own look is off.', 'success')
}

const commands = (): CommandSpec[] => [
  { id: 'look:off', title: 'Turn my own look off', section: 'View', enabled: () => storedLook() !== null, run: turnLookOff },
]

/** The look goes on where one is agreed to, and `#/safe` is answered. For everybody else nothing is fetched. */
function Background(): ReactElement | null {
  // Another vault, another look.
  useAppStore((state) => state.listsOf)
  const [safe, setSafe] = useState(startedSafe)
  const [, look] = useState(0)
  useEffect(() => {
    const again = (event: Event): void => {
      if ((event as CustomEvent).detail === true) setSafe(false)
      look((count) => count + 1)
    }
    const off = (): void => setSafe(true)
    window.addEventListener(LOOK_STORED, again)
    // Another window of this browser.
    window.addEventListener('storage', again)
    window.addEventListener(SAFE_EVENT, off)
    return () => {
      window.removeEventListener(LOOK_STORED, again)
      window.removeEventListener('storage', again)
      window.removeEventListener(SAFE_EVENT, off)
    }
  }, [])
  const raw = storedLook()
  return raw !== null || safe ? createElement(Wearer, { raw, safe }) : null
}

export const look: Pack = {
  commands,
  settings: [
    { title: 'Your own look', view: LookSettings },
    { title: 'Keyboard shortcuts', view: ShortcutSettings },
  ],
  background: Background,
}
