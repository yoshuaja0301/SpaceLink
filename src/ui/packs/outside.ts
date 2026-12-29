/**
 * SpaceLink — what comes from outside the app: links into it, pages of the web
 * and what a phone shares. This holds the names and the ways in; the rest is
 * fetched when it is first used.
 */
import { useEffect } from 'react'

import { useAppStore } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { dialogComing } from '../ask'
import type { CommandSpec } from '../commands'
import { copyText } from '../copyText'
import { fetched } from '../lazy'
import { add, asked, onAsked } from '../outside/queue'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

const ClipSettings = fetched(null, () => import('../outside/ClipSettings'))

async function withAct(run: (act: typeof import('../outside/act')) => Promise<void>): Promise<void> {
  try {
    await run(await import('../outside/act'))
  } catch {
    // The address is kept, and asked about once more after a reload.
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

function Background(): null {
  // Anew for another vault: what waits may be for whoever opened that one.
  const adapter = useAppStore((state) => state.adapter)
  useEffect(() => {
    if (adapter === null) return
    const next = (): void => {
      if (asked().length > 0) void withAct((act) => act.next())
    }
    const stop = onAsked(next)
    if (asked().length > 0) void withAct((act) => act.start())
    // What a phone shared and nobody has answered, or what the server got when no worker took it.
    const isShare = /\/share$/.test(window.location.pathname)
    void Promise.resolve(isShare || globalThis.caches?.has('spacelink-shared'))
      .catch(() => false)
      .then((isThere) => {
        if (isThere) void withAct((act) => act.lookForShared())
      })
    return stop
  }, [adapter])
  return null
}

/* ---- links to a note ------------------------------------------------------ */

/** What `readAddress` refuses in a path: a link with it would lead nowhere. */
const NOT_IN_A_LINK = /\.\.|\\|(?:^|\/)\s*\.|^\s|\s$|^.{1001}/

/**
 * The address of a file in this vault. `127.0.0.1` means nothing outside the
 * desktop app, and a folder or this browser's own notes are not at any address,
 * so the link says which vault it means.
 *
 * Written here and not with `writeAddress`: a browser lets a page copy only
 * while it answers a click, and fetching that first can take too long.
 */
export function linkTo(path: NotePath): string | null {
  if (NOT_IN_A_LINK.test(path)) return null
  const { adapter, vaultName } = store()
  const part = (name: string, value: string): string =>
    `${name}=${encodeURIComponent(value).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)}`
  const base = 'isTauri' in window ? 'spacelink://' : `${window.location.origin}${window.location.pathname}#/`
  return `${base}open?${part('path', path)}${adapter?.kind === 'remote' ? '' : `&${part('vault', vaultName)}`}`
}

async function copyLink(path: NotePath): Promise<void> {
  const link = linkTo(path)
  if (link === null) return store().pushToast('A link cannot hold this name. Rename it first: no dot at the start, and no two dots in a row.', 'info')
  if (!(await copyText(link))) {
    await store().askText('Copy this link', link, { confirmLabel: 'Done', inputLabel: 'Link' })
    return
  }
  const where = 'isTauri' in window
    ? 'It opens in SpaceLink on a computer.'
    : store().adapter?.kind === 'remote'
      ? 'It opens for those who can sign in here.'
      : 'It opens in this browser, with this vault.'
  store().pushToast(`Copied the link. ${where}`, 'success')
}

const fileOf = (tab: Pick<Tab, 'kind' | 'path'> | null): NotePath | null => (tab && tab.kind !== 'table' ? tab.path : null)

const linkItem = (path: NotePath | null): ContextMenuItem[] =>
  path === null
    ? []
    : [{ id: 'copy-app-link', label: `Copy link to this ${/\.md$/i.test(path) ? 'note' : 'file'}`, icon: 'link', onSelect: () => void copyLink(path) }]

function saveFromWeb(): void {
  dialogComing(Promise.all([import('../outside/act'), import('../outside/SaveDialog')]))
  add('#/clip')
}

const commands = (): CommandSpec[] => [
  { id: 'outside:save-web', title: 'Save from the web', section: 'File', enabled: () => store().adapter !== null, run: saveFromWeb },
  {
    id: 'outside:copy-link',
    title: 'Copy link to this note',
    section: 'Navigation',
    enabled: () => fileOf(store().activeTab()) !== null,
    run: () => copyLink(fileOf(store().activeTab())!),
  },
]

export const outside: Pack = {
  commands,
  fileMenu: (node) => linkItem(node.path),
  tabMenu: (tab) => linkItem(fileOf(tab)),
  settings: [{ title: 'From the web', view: ClipSettings }],
  background: Background,
}
