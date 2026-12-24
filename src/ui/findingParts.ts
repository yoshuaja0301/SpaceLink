/**
 * The bookmarks, the properties and the links out of a note, fetched when one of
 * them is first shown or used. As one file: with a file for each, what the app
 * has to know about them at the start took it over its budget (`e2e/09-bundle.mjs`).
 */
export { default as BookmarksSection } from './BookmarksSection'
export * as bookmarking from './bookmarking'
export { default as OutgoingLinks } from './OutgoingLinks'
export { default as PropertiesSection } from './PropertiesSection'
