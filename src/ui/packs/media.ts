/**
 * SpaceLink — files that are neither notes, bases nor canvases, in a tab of
 * their own: pictures, PDFs, sounds, films and texts. The view is fetched when
 * the first one is opened; media in a note is drawn by `LiveEmbeds`.
 */
import { plainName } from '../../state/store'
import { fetched } from '../lazy'
import type { Pack, PackTab } from './types'

// `fetched` has its own `Suspense`, and unlike `lazy` tries again after a failure.
const FileTab = fetched('file', () => import('../FileView')) as unknown as PackTab['view']

export const media: Pack = {
  tabs: { file: { title: (tab) => plainName(tab.path ?? ''), icon: 'file', view: FileTab } },
}
