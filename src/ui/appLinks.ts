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
  else searchFromLink(asked.query)
  return true
}

/**
 * Search for what a link asks. Not with a pattern: whoever wrote the note or the
 * page wrote that, and one such as /(a+)+$/ stops the app for minutes.
 */
export function searchFromLink(query: string): void {
  if (parseQuery(query).regexes.length === 0) searchFor(query)
  else useAppStore.getState().pushToast('This link holds a search pattern. SpaceLink runs those only when you type them.', 'info')
}

/** Show the search, with this in it. */
export function searchFor(query: string): void {
  const store = useAppStore.getState()
  // `setSidebarPanel` toggles, so only call it when search is not showing.
  if (store.sidebarPanel !== 'search') store.setSidebarPanel('search')
  store.setSearchQuery(query)
}
