/** SpaceLink — small sentences the dialog that makes a website puts together. */
import type { PrivateLink, SitePlan } from '../../core/publish/plan'

export const counted = (count: number, one: string, many = `${one}s`): string => `${count.toLocaleString('en')} ${count === 1 ? one : many}`

const KB = 1024
const MB = 1024 * KB

/** `about 8 MB`: how large it gets is known to within a few bytes for each page. */
export const about = (size: number): string =>
  size < 100 * KB ? 'less than 0.1 MB' : `about ${size < 10 * MB ? (size / MB).toFixed(1) : Math.round(size / MB).toLocaleString('en')} MB`

/** `41 pages, 12 files, about 8 MB` */
export const sumOf = ({ pages, files, size }: Pick<SitePlan, 'pages' | 'files' | 'size'>): string =>
  [counted(pages.length, 'page'), ...(files.length > 0 ? [counted(files.length, 'file')] : []), about(size)].join(', ')

/** `2 notes and 1 file are linked but not published` */
export function linkedNotPublished(links: readonly PrivateLink[]): string {
  const files = links.filter(({ isFile }) => isFile).length
  const notes = links.length - files
  const both = [...(notes > 0 ? [counted(notes, 'note')] : []), ...(files > 0 ? [counted(files, 'file')] : [])]
  return `${both.join(' and ')} ${links.length === 1 ? 'is' : 'are'} linked but not published`
}

/** The path of a note as it is read, from the folder that is published on. */
export const inside = (path: string, folder: string): string =>
  (folder !== '' && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path).replace(/\.md$/i, '')
