/**
 * SpaceLink — the layouts kept in this browser, each under a name.
 *
 * One is an entry of JSON in the list `workspaces` (vaultLists.ts). What is read
 * back is checked in full: another version may have written it, or a hand. An
 * entry that cannot be read is not shown, and it is not thrown away either.
 */
import type { SidebarPanel, TabKind, ViewMode, WorkspaceLayout } from '../types'
import { mended } from './panes'

export const MAX_WORKSPACES = 50
export const MAX_NAME = 80

export interface NamedLayout {
  name: string
  layout: WorkspaceLayout
}

// As records, so that a new kind or mode cannot be forgotten here.
const KINDS: Record<TabKind, true> = {
  note: true, graph: true, search: true, table: true, base: true, canvas: true, file: true, changes: true, tasks: true, review: true,
}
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

/** Panes as they were stored, or null when one of them cannot be read. */
export function readPanes(value: unknown): WorkspaceLayout['panes'] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const panes: WorkspaceLayout['panes'] = []
  for (const pane of value as unknown[]) {
    if (!isObject(pane) || !Array.isArray(pane.tabs)) return null
    const tabs = pane.tabs.map(readTab)
    if (tabs.includes(null)) return null
    panes.push({ tabs: tabs as LayoutTab[], active: isCount(pane.active) ? pane.active : 0, ...(pane.under === true && { under: true }) })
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

/** Those that can be read, as they were saved. */
export const workspacesIn = (entries: readonly string[]): NamedLayout[] =>
  entries.map(readEntry).filter((one): one is NamedLayout => one !== null)

/** Whether two names are one to a reader. */
export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The list with `layout` under `name`, in the place of the one that had the name; null when there is no room for another. */
export function withWorkspace(entries: readonly string[], name: string, layout: WorkspaceLayout): string[] | null {
  const entry = JSON.stringify({ name: name.trim().slice(0, MAX_NAME), layout })
  const at = entries.findIndex((one) => sameName(readEntry(one)?.name ?? '', name))
  if (at !== -1) return entries.map((one, index) => (index === at ? entry : one))
  return entries.length >= MAX_WORKSPACES ? null : [...entries, entry]
}

export const withoutWorkspace = (entries: readonly string[], name: string): string[] =>
  entries.filter((one) => !sameName(readEntry(one)?.name ?? '', name))
