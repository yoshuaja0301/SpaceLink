/**
 * SpaceLink — which files that are not notes the app can show, and with what.
 *
 * One list for the tab of a file and for `![[…]]` in a note, so that what can be
 * opened can be embedded too. Whether a browser can really play a sound or a
 * film shows only when it tries.
 */
import { extensionOf } from './vault/paths'

export type MediaKind = 'picture' | 'pdf' | 'audio' | 'video' | 'text'

const KINDS: Record<MediaKind, string> = {
  picture: 'png jpg jpeg gif svg webp bmp ico avif',
  pdf: 'pdf',
  audio: 'mp3 wav m4a ogg flac opus',
  video: 'mp4 webm mov mkv ogv',
  // Not HTML: it is given as a file, and never shown.
  text: 'txt csv json log css js xml yaml yml',
}

const BY_EXTENSION = new Map(
  Object.entries(KINDS).flatMap(([kind, extensions]) => extensions.split(' ').map((one) => [one, kind as MediaKind] as const)),
)

/** What `path` is shown with, by its extension; null when it cannot be shown. */
export function mediaKindOf(path: string): MediaKind | null {
  return BY_EXTENSION.get(extensionOf(path)) ?? null
}
