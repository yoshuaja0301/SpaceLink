/**
 * SpaceLink — every kind of tab, and whether this version has a view for it.
 *
 * A kind has its name before it has its view. So what a later version kept, a
 * workspace with such a tab in it, can be read here: the tab is left out, and
 * everything else in it is opened.
 */
import type { TabKind } from '../types'

// As a record, so that a new kind cannot be forgotten here.
export const KINDS: Record<TabKind, boolean> = {
  note: true,
  graph: true,
  search: true,
  table: true,
  base: true,
  canvas: true,
  file: true,
  changes: true,
  tasks: true,
  review: true,
  brain: true,
  ask: false,
  control: false,
  past: false,
}
