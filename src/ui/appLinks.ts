/**
 * SpaceLink — following a `spacelink:` link, wherever it is shown. It opens
 * something, and never changes anything.
 */
import { readAppLink } from '../core/markdown/render'
import { useAppStore } from '../state/store'

/** Do what the link asks. False when it is none of ours. */
export function openAppLink(link: string): boolean {
  const store = useAppStore.getState()
  const asked = readAppLink(link)
  if (asked === null) return false
  if (asked.open === 'graph' || asked.open === 'brain') store.openView(asked.open)
  else if (asked.open === 'folder') store.openTable(asked.path)
  else void searchFromLink(asked.query)
  return true
}

/**
 * Search for what a link asks. Not with a pattern: whoever wrote the note or the
 * page wrote that, and one such as /(a+)+$/ stops the app for minutes.
 */
export async function searchFromLink(query: string): Promise<void> {
  // The search is no part of the first screen. What cannot be read is not run either.
  const { parseQuery } = await import('../core/search/engine').catch(() => ({ parseQuery: null }))
  if (parseQuery === null) useAppStore.getState().pushToast('The search could not be loaded. Check the connection and try again, or reload the app.', 'error')
  else if (parseQuery(query).regexes.length === 0) searchFor(query)
  else useAppStore.getState().pushToast('This link holds a search pattern. SpaceLink runs those only when you type them.', 'info')
}

/** Show the search, with this in it. */
export function searchFor(query: string): void {
  const store = useAppStore.getState()
  // `setSidebarPanel` toggles, so only call it when search is not showing.
  if (store.sidebarPanel !== 'search') store.setSidebarPanel('search')
  store.setSearchQuery(query)
}
