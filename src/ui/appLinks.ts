/**
 * SpaceLink — following a `spacelink:` link, wherever it is shown. It opens
 * something, and never changes anything.
 */
import { readAppLink } from '../core/markdown/render'
import { parseQuery } from '../core/search/engine'
import { useAppStore } from '../state/store'

/** Do what the link asks. False when it is none of ours. */
export function openAppLink(link: string): boolean {
  const store = useAppStore.getState()
  const asked = readAppLink(link)
  if (asked === null) return false
  if (asked.open === 'graph') store.openView('graph')
  else if (asked.open === 'folder') store.openTable(asked.path)
  else if (parseQuery(asked.query).regexes.length === 0) searchFor(asked.query)
  // Whoever wrote the note wrote the pattern, and one such as /(a+)+$/ stops the app for minutes.
  else store.pushToast('This link holds a search pattern. SpaceLink runs those only when you type them.', 'info')
  return true
}

/** Show the search, with this in it. */
export function searchFor(query: string): void {
  const store = useAppStore.getState()
  // `setSidebarPanel` toggles, so only call it when search is not showing.
  if (store.sidebarPanel !== 'search') store.setSidebarPanel('search')
  store.setSearchQuery(query)
}
