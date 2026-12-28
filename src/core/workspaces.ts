/**
 * SpaceLink — the layouts kept in this browser, each under a name.
 *
 * One is an entry of JSON in the list `workspaces` (vaultLists.ts). What is read
 * back is checked in full: another version may have written it, or a hand. An
 * entry that cannot be read is not shown, and it is not thrown away either.
 */
import type { SidebarPanel, TabKind, ViewMode, WorkspaceLayout } from '../types'
import { mended } from './panes'
import { KINDS } from './tabKinds'

export const MAX_WORKSPACES = 50
export const MAX_NAME = 80

export interface NamedLayout {
  name: string
  layout: WorkspaceLayout
}

// As records, so that a new one cannot be forgotten here.
const MODES: Record<ViewMode, true> = { edit: true, preview: true, split: true }
const PANELS: Record<Exclude<SidebarPanel, null>, true> = { files: true, search: true, tags: true, starred: true }

type Loose = Record<string, unknown>
const isObject = (value: unknown): value is Loose => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const isWidth = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isOneOf = (known: object, value: unknown): boolean => typeof value === 'string' && Object.hasOwn(known, value)

type LayoutTab = WorkspaceLayout['panes'][number]['tabs'][number]

function readTab(value: unknown): LayoutTab | null {
  if (!isObject(value)) return null
  const { kind, path, subpath, mode, pinned } = value
  if (!isOneOf(KINDS, kind) || !isOneOf(MODES, mode) || (path !== null && typeof path !== 'string')) return null
  return {
    kind: kind as TabKind,
    path,
    mode: mode as ViewMode,
    pinned: pinned === true,
    ...(typeof subpath === 'string' && { subpath }),
  }
}

/** What a pane without a tab shows. */
const BLANK: LayoutTab = { kind: 'note', path: null, mode: 'edit', pinned: false }

/** The tabs that can be shown, and which of them is in front: the next one, where the one in front cannot. */
function shown(tabs: LayoutTab[], active: number): Pick<WorkspaceLayout['panes'][number], 'tabs' | 'active'> {
  const left = tabs.filter(({ kind }) => KINDS[kind])
  if (left.length === tabs.length) return { tabs, active }
  if (left.length === 0) return { tabs: [BLANK], active: 0 }
  const before = tabs.slice(0, active).filter(({ kind }) => KINDS[kind]).length
  return { tabs: left, active: Math.min(before, left.length - 1) }
}

/**
 * Panes as they were stored, or null when one of them cannot be read. A tab
 * whose view this version does not have is left out, and the others are there.
 */
export function readPanes(value: unknown): WorkspaceLayout['panes'] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const panes: WorkspaceLayout['panes'] = []
  for (const pane of value as unknown[]) {
    if (!isObject(pane) || !Array.isArray(pane.tabs)) return null
    const tabs = pane.tabs.map(readTab)
    if (tabs.includes(null)) return null
    panes.push({ ...shown(tabs as LayoutTab[], isCount(pane.active) ? pane.active : 0), ...(pane.under === true && { under: true }) })
  }
  return mended(panes)
}

function readLayout(value: unknown): WorkspaceLayout | null {
  if (!isObject(value)) return null
  const { widths, heights, sidebar, rightSidebar, activePane } = value
  const panes = readPanes(value.panes)
  if (panes === null) return null
  if (!isObject(sidebar) || !isWidth(sidebar.width) || !(sidebar.panel === null || isOneOf(PANELS, sidebar.panel))) return null
  if (!isObject(rightSidebar) || !isWidth(rightSidebar.width) || typeof rightSidebar.tab !== 'string') return null
  return {
    panes,
    activePane: isCount(activePane) ? activePane : 0,
    widths: Array.isArray(widths) && widths.every(isWidth) ? widths : [],
    ...(Array.isArray(heights) && heights.length > 0 && heights.every(isWidth) && { heights }),
    sidebar: { panel: sidebar.panel as SidebarPanel, width: sidebar.width },
    rightSidebar: { open: rightSidebar.open === true, width: rightSidebar.width, tab: rightSidebar.tab },
  }
}

function readEntry(entry: string): NamedLayout | null {
  try {
    const value: unknown = JSON.parse(entry)
    if (!isObject(value) || typeof value.name !== 'string' || value.name.trim() === '') return null
    const layout = readLayout(value.layout)
    return layout && { name: value.name, layout }
  } catch {
    return null
  }
}

/** Whether two names are one to a reader. */
export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Each entry as it is shown, in its place. Two can have one name: a version that
 * cannot read an entry does not find it when the same name is saved again. The
 * later one is shown with a number, so that each can be opened and deleted.
 */
function readAll(entries: readonly string[]): (NamedLayout | null)[] {
  const all = entries.map(readEntry)
  all.forEach((one, at) => {
    if (one === null || !all.slice(0, at).some((other) => other && sameName(other.name, one.name))) return
    let name = one.name
    for (let nth = 2; all.some((other) => other && sameName(other.name, name)); nth += 1) {
      name = `${one.name.trim().slice(0, MAX_NAME - 4)} ${nth}`
    }
    all[at] = { ...one, name }
  })
  return all
}

/** The entries under the names they are shown with, or the later of two would be called like the first once that is gone. */
function underTheirNames(entries: readonly string[], shown: readonly (NamedLayout | null)[]): string[] {
  return entries.map((entry, at) => {
    const name = shown[at]?.name
    return name === undefined || name === readEntry(entry)?.name ? entry : JSON.stringify({ ...(JSON.parse(entry) as Loose), name })
  })
}

/** Those that can be read, as they were saved. */
export const workspacesIn = (entries: readonly string[]): NamedLayout[] => readAll(entries).filter((one): one is NamedLayout => one !== null)

/** The list with `layout` under `name`, in the place of the one that had the name; null when there is no room for another. */
export function withWorkspace(entries: readonly string[], name: string, layout: WorkspaceLayout): string[] | null {
  const entry = JSON.stringify({ name: name.trim().slice(0, MAX_NAME), layout })
  const shown = readAll(entries)
  const kept = underTheirNames(entries, shown)
  const at = shown.findIndex((one) => one !== null && sameName(one.name, name))
  if (at !== -1) return kept.map((one, index) => (index === at ? entry : one))
  return entries.length >= MAX_WORKSPACES ? null : [...kept, entry]
}

export function withoutWorkspace(entries: readonly string[], name: string): string[] {
  const shown = readAll(entries)
  return underTheirNames(entries, shown).filter((_, at) => !sameName(shown[at]?.name ?? '', name))
}
