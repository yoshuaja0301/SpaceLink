/**
 * SpaceLink — reading: the card of a link, footnotes, slides and workspaces.
 * This holds the names and the ways in; what they show is fetched when it is
 * first used.
 */
import type { JSX } from 'react'
import { Suspense, createElement, lazy, useEffect, useState } from 'react'

import { isDenied } from '../../core/vault/access'
import { isMarkdown } from '../../core/vault/paths'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { PREVIEW_EVENT, openWorkspaces, startSlides } from '../ask'
import type { CommandSpec } from '../commands'
import { getActiveEditor } from '../editor/activeEditor'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

const ReadingSettings = lazy(() => import('../settings/ReadingSettings'))
const HoverLinks = lazy(() => import('../HoverLinks'))

/** What waits for a link to be rested on. It comes once the app stands: nobody points at a link before that. */
function Background(): JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 500)
    return () => clearTimeout(timer)
  }, [])
  return ready ? createElement(Suspense, { fallback: null }, createElement(HoverLinks)) : null
}

/** The note in front. */
function noteHere(): NotePath | null {
  const tab = store().activeTab()
  return tab?.kind === 'note' ? tab.path : null
}

/** Whether there is an editor with text that may be changed. */
function canType(): boolean {
  const { adapter } = store()
  const path = noteHere()
  const view = getActiveEditor()
  return view !== null && !view.state.readOnly && path !== null && adapter?.writable === true && !isDenied(adapter, path)
}

/** What it needs may be out of reach. */
async function withModule<Module>(load: () => Promise<Module>, run: (module: Module) => void): Promise<void> {
  let module: Module
  try {
    module = await load()
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
    return
  }
  run(module)
}

/** The link with the focus in the reading view, or the one the cursor of the editor is in. */
async function previewLink(): Promise<void> {
  const view = getActiveEditor()
  if (!view) return
  await withModule(
    () => import('../editor/linkHover'),
    ({ linkAtCursor }) => {
      const link = linkAtCursor(view)
      if (link) window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: link }))
      else store().pushToast('There is no link at the cursor.', 'info')
    },
  )
}

const commands = (): CommandSpec[] => [
  {
    id: 'reading:footnote',
    title: 'Insert a footnote',
    section: 'Editor',
    enabled: canType,
    run: () =>
      withModule(
        () => import('../editor/footnoteCommand'),
        ({ insertFootnote }) => {
          const view = getActiveEditor()
          if (view && canType()) insertFootnote(view)
        },
      ),
  },
  {
    id: 'reading:preview-link',
    title: 'Preview the link at the cursor',
    section: 'Editor',
    enabled: () => getActiveEditor() !== null,
    run: previewLink,
  },
  {
    id: 'reading:slides',
    title: 'Start presentation',
    section: 'View',
    enabled: () => noteHere() !== null,
    run: () => startSlides({ path: noteHere()! }),
  },
  { id: 'reading:workspaces', title: 'Workspaces', section: 'View', run: openWorkspaces },
]

const slidesItem = (path: NotePath | null): ContextMenuItem[] =>
  path && isMarkdown(path) ? [{ id: 'slides', label: 'Start presentation', icon: 'board', onSelect: () => startSlides({ path }) }] : []

export const reading: Pack = {
  commands,
  tabMenu: (tab) => (tab.kind === 'note' ? slidesItem(tab.path) : []),
  settings: [{ title: 'Reading', view: () => createElement(Suspense, { fallback: null }, createElement(ReadingSettings)) }],
  background: Background,
}
