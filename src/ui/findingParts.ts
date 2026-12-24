/**
 * The bookmarks, the properties, what can be done with a tag, the links out of a
 * note and those of canvases to it, fetched when one of them is first shown or
 * used. As one file: with a file for each, what the app has to know about them
 * at the start took it over its budget (`e2e/09-bundle.mjs`).
 */
export { default as BookmarksSection } from './BookmarksSection'
export * as bookmarking from './bookmarking'
export { default as CanvasMentions } from './CanvasMentions'
export { default as OutgoingLinks } from './OutgoingLinks'
export { default as PropertiesSection } from './PropertiesSection'
export { default as TagTools } from './TagTools'
export { askForTagToRename } from './renameTag'
