/** SpaceLink — which notes are templates: those in one folder, and in the folders in it. */
import type { Note, NotePath } from '../types'

export const folderName = (folder: string): string => folder.split('/').map((name) => name.trim()).filter(Boolean).join('/')

export function templatesIn(folder: string, notes: Map<NotePath, Note>): Map<NotePath, Note> {
  const start = `${folderName(folder)}/`.toLowerCase()
  return new Map([...notes].filter(([path]) => start === '/' || path.toLowerCase().startsWith(start)))
}
