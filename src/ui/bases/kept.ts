/**
 * SpaceLink — what this browser remembers about a base: the view last looked
 * at and the groups that are folded. It says nothing about the file, so it is
 * not in it.
 */
import type { VaultNames } from '../../core/vaultLists'
import type { NotePath } from '../../types'

export interface Kept {
  view?: string
  collapsed: readonly string[]
}

const keyOf = (path: NotePath, vault: VaultNames): string => `spacelink.base.${path}@${vault[0] ?? ''}`

export function loadKept(path: NotePath, vault: VaultNames): Kept {
  try {
    const { view, collapsed } = JSON.parse(localStorage.getItem(keyOf(path, vault)) ?? '{}') as Record<string, unknown>
    return {
      ...(typeof view === 'string' ? { view } : {}),
      collapsed: Array.isArray(collapsed) ? collapsed.filter((id): id is string => typeof id === 'string') : [],
    }
  } catch {
    // Blocked storage, or a value changed by hand: as if nothing was kept.
    return { collapsed: [] }
  }
}

export function saveKept(path: NotePath, vault: VaultNames, kept: Kept): void {
  try {
    localStorage.setItem(keyOf(path, vault), JSON.stringify(kept))
  } catch {
    // It is remembered for as long as the tab is open.
  }
}
