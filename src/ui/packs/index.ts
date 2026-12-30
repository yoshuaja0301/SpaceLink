/**
 * SpaceLink — every feature that adds to the shell, in the order in which its
 * parts are shown. The list never changes while the app runs, so the hooks
 * below call the hooks of the packs in the same order on every render.
 */
import type { TabKind } from '../../types'
import { bases } from './bases'
import { brain } from './brain'
import { canvas } from './canvas'
import { changes } from './changes'
import { comments } from './comments'
import { editing } from './editing'
import { files } from './files'
import { finding } from './finding'
import { look } from './look'
import { meaning } from './meaning'
import { media } from './media'
import { models } from './models'
import { outside } from './outside'
import { panes } from './panes'
import { publish } from './publish'
import { questions } from './questions'
import { reading } from './reading'
import { recorder } from './recorder'
import { review } from './review'
import { tables } from './tables'
import { tasks } from './tasks'
import type { Pack, PackPanel, PackSettings, PackTab } from './types'
import { writing } from './writing'

export const packs: readonly Pack[] = [
  changes, comments, tasks, review, meaning, models, bases, media, canvas, writing, finding, brain, questions, reading, look, outside, publish,
  recorder,
  // Last, so that what they add to the menu of a file stands with "Rename" and "Delete".
  editing, tables, panes, files,
]

/**
 * The same, in the order of their buttons in the bar at the left. Those of the
 * first stand right after the graph and are always there; what there is no room
 * for goes into "More" from the end.
 */
export const packsOfBar: readonly Pack[] = [brain, questions, ...packs.filter((pack) => pack !== brain && pack !== questions)]

/** Who draws tabs of this kind, if a pack does. */
export function packTab(kind: TabKind): PackTab | undefined {
  return packs.find((pack) => pack.tabs?.[kind])?.tabs?.[kind]
}

/**
 * What every pack adds to a list. One that throws adds nothing, and the
 * commands and menus of the others are still there.
 */
export function fromPacks<Item>(ask: (pack: Pack) => readonly Item[] | null | undefined): Item[] {
  return packs.flatMap((pack) => {
    try {
      return ask(pack) ?? []
    } catch (error) {
      console.error(error)
      return []
    }
  })
}

/** The tabs of the right sidebar that are there now. */
export function usePackPanels(): PackPanel[] {
  return packs.flatMap((pack) => pack.sidebar ?? []).filter((panel) => panel.useShown())
}

export function usePackSettings(): PackSettings[] {
  return packs.flatMap((pack) => pack.settings ?? []).filter((section) => section.useShown?.() ?? true)
}
