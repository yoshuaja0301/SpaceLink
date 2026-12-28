/**
 * SpaceLink — the side panels that are folded away to make room, and come back
 * when it is not needed any more. For the person they are open: a layout that is
 * saved meanwhile has them open too.
 */
import type { SidebarPanel } from '../types'

export interface Folded {
  left: SidebarPanel
  right: boolean
}

export const NOTHING_FOLDED: Folded = { left: null, right: false }

let folded = NOTHING_FOLDED

export const foldedPanels = (): Folded => folded

export function setFoldedPanels(now: Partial<Folded>): void {
  folded = { ...folded, ...now }
}
