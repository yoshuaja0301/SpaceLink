/** SpaceLink — the canvases this browser keeps from being changed. A slip of the finger moves nothing there. */
import { useSyncExternalStore } from 'react'

import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'

const listeners = new Set<() => void>()
const listen = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const load = (): string[] => loadVaultList('canvasLocked', useAppStore.getState().listsOf)

function save(next: readonly string[]): void {
  saveVaultList('canvasLocked', useAppStore.getState().listsOf, next)
  for (const listener of [...listeners]) listener()
}

export const isLocked = (path: NotePath): boolean => load().includes(path)

export function setLocked(path: NotePath, locked: boolean): void {
  const others = load().filter((entry) => entry !== path)
  save(locked ? [...others, path] : others)
}

/** The lock goes along with a canvas that got another name. */
export function moveLock(from: NotePath, to: NotePath): void {
  if (!isLocked(from)) return
  save([...load().filter((entry) => entry !== from && entry !== to), to])
}

export const useLocked = (path: NotePath): boolean => useSyncExternalStore(listen, () => isLocked(path))
