/**
 * SpaceLink — what a feature adds to the app shell.
 *
 * A feature gives its commands, menu items, buttons and tabs here, and the
 * shell draws them in the one place each belongs. So a feature never edits the
 * ribbon or the tab strip, and two features never meet in one file.
 *
 * A pack is part of the first download, so it holds labels and small functions
 * only: its views are loaded with `lazy()`, and the types it takes from the
 * shell are imported as types.
 */
import type { ComponentType, LazyExoticComponent } from 'react'

import type { Tab, TabKind } from '../../types'
import type { CommandContext, CommandSpec } from '../commands'
import type { ExplorerFileNode, ExplorerFolderNode } from '../FileExplorer'
import type { IconName } from '../Icon'
import type { ContextMenuItem } from '../useContextMenu'

export interface PackButton {
  icon: IconName
  /** The whole label, with what the badge says: "Tasks, 2 need you". */
  label: string
  /** A number to show, or a dot. 0 shows nothing. */
  badge?: number | 'dot'
  run(): void
}

export interface PackStatus {
  text: string
  title?: string
  /** Shown on a phone too, where the bar holds little. */
  onPhones?: boolean
  run(): void
}

export interface PackTab {
  title(tab: Tab): string
  icon: IconName
  /** A base or a canvas in `edit` mode is shown as text by the shell, and not by this. */
  view: LazyExoticComponent<ComponentType<{ tab: Tab; paneId: string }>>
}

export interface PackPanel {
  id: string
  label: string
  /** A hook: whether the tab is there now. */
  useShown(): boolean
  /** It has something to say of a canvas too; the others are about notes. */
  onCanvas?: boolean
  view: ComponentType
}

export interface PackSettings {
  title: string
  view: ComponentType
  /** A hook: whether the section is there now. Always, without it. */
  useShown?(): boolean
}

export interface Pack {
  commands?(context: CommandContext): CommandSpec[]
  /** Above the line before "Rename". */
  fileMenu?(node: ExplorerFileNode): ContextMenuItem[]
  folderMenu?(node: ExplorerFolderNode): ContextMenuItem[]
  tabMenu?(tab: Tab): ContextMenuItem[]
  /** Buttons beside the field of the search, about what is searched for now. */
  searchActions?(query: string): ContextMenuItem[]
  /** Hooks: called on every render, in a fixed order. null: not shown. */
  useRibbon?(): PackButton[] | null
  useStatus?(): PackStatus[] | null
  tabs?: Partial<Record<TabKind, PackTab>>
  /** Tabs of the right sidebar, after "Info". */
  sidebar?: PackPanel[]
  settings?: PackSettings[]
  /** Always mounted: reminders, clocks, toasts. Draws nothing, or a dialog. */
  background?: ComponentType
}
