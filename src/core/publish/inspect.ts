/**
 * SpaceLink — which files may go on a website, and which tell more than they show.
 */
import { extensionOf } from '../vault/paths'

const set = (names: string): ReadonlySet<string> => new Set(names.split(' '))

/**
 * What a browser or a server would run. The policy in our pages does not hold
 * for a file that is opened by itself. More than the obvious ones: `.xsl` runs
 * scripts in some browsers, and a server may take `.php` for a program.
 */
const RUNS = set(
  'html htm xhtml xht shtml mhtml mht hta xml xsl xslt js mjs cjs css svgz swf jar wasm php phtml phar asp aspx jsp cgi pl htaccess ' +
    'php3 php4 php5 php7 php8 pht phps shtm stm asa asax ashx asmx cer cfm cfc jspx rdf rss atom mml',
)

/** Shown as what they are, whatever is in them. */
const KNOWN = set(
  'png jpg jpeg gif webp avif bmp ico heic heif tif tiff mp3 wav ogg oga opus m4a flac aac mp4 m4v mov webm mkv ogv avi pdf zip gz 7z ' +
    'txt csv tsv md json docx xlsx pptx odt ods odp epub ttf otf woff woff2',
)

/** Pictures that cameras write the place into. */
const PHOTOS = set('jpg jpeg heic heif tif tiff avif webp png')

/** In a hidden folder, `.trash` or `.git`. The vaults know none; should one do so some day, nothing of it is published. */
export const isOutOfSight = (path: string): boolean => path.split('/').some((part) => part.startsWith('.'))

export const runsInBrowser = (path: string): boolean => RUNS.has(extensionOf(path))
/** Whether a link names a file and not a note. `Node.js` is a note until there is one of that name. */
export function isFileName(target: string): boolean {
  const extension = extensionOf(target.replace(/[#^|].*/s, '').trim())
  return extension !== 'md' && (KNOWN.has(extension) || /^(?:svg|canvas|base)$/.test(extension))
}
export const isDrawing = (path: string): boolean => extensionOf(path) === 'svg'
export const isPhoto = (path: string): boolean => PHOTOS.has(extensionOf(path))

/** For a file whose name says nothing to a browser: whether it might be opened as a page all the same. */
export const isUnknown = (path: string): boolean => !KNOWN.has(extensionOf(path)) && !isDrawing(path)
export const PAGE_START = 1024
/** A browser takes a file that begins with a tag for a page, and also one that says it is in an unusual alphabet. */
export function beginsLikePage(start: Uint8Array): boolean {
  if ((start[0] === 0xff && start[1] === 0xfe) || (start[0] === 0xfe && start[1] === 0xff)) return true
  return /^(?:\u00ef\u00bb\u00bf)?[\s\0]*</.test(new TextDecoder('latin1').decode(start.subarray(0, PAGE_START)))
}

/**
 * As much of a photo as `mayTellPlace` looks at. A JPEG begins with what is
 * told about it, and a TIFF says where that is. In the others it may come last.
 */
export const photoPart = (path: string): number | undefined =>
  /^(?:jpe?g|tiff?)$/.test(extensionOf(path)) ? 64 * 1024 : undefined
/** A larger drawing is not looked through, and so stays out. */
export const MAX_DRAWING = 5 * 1024 * 1024

/**
 * True for a drawing that is only that: nothing in it runs, and it asks nobody
 * for anything. What cannot be read, or says that it is written in an unusual
 * alphabet, is not one: a browser might read something else in it.
 */
export function isStillDrawing(text: string): boolean {
  if (text.length > MAX_DRAWING) return false
  // Names for text of its own, and sheets and other instructions to who reads it.
  if (/<!(?:ENTITY|ATTLIST)|<!DOCTYPE[^>]*\[/i.test(text)) return false
  if (/<\?(?!xml\s)/i.test(text)) return false
  const alphabet = /^\ufeff?\s*<\?xml[^>]*?encoding\s*=\s*["']([^"']*)/i.exec(text)?.[1]
  if (alphabet !== undefined && !/^(?:utf-8|us-ascii|ascii)$/i.test(alphabet)) return false

  const page = new DOMParser().parseFromString(text, 'image/svg+xml')
  if (page.documentElement.localName !== 'svg' || page.querySelector('parsererror')) return false
  for (const element of page.querySelectorAll('*')) {
    if (element.namespaceURI !== 'http://www.w3.org/2000/svg') {
      // What drawing programs note for themselves is no part of the picture, but HTML would be.
      if (/html|MathML/i.test(element.namespaceURI ?? '')) return false
    }
    if (/^(?:script|foreignObject|style|handler|listener|iframe|embed|object|audio|video)$/i.test(element.localName)) return false
    for (const { localName, value } of element.attributes) {
      const name = localName.toLowerCase()
      if (name.startsWith('on') || name === 'style' || name === 'base') return false
      if ((name === 'href' || name === 'src') && !/^\s*#/.test(value)) return false
      // An animation could put such an attribute there later.
      if (name === 'attributename' && /^\s*(?:on|(?:\w+:)?href|style|src)/i.test(value)) return false
      for (const [, inside] of value.matchAll(/url\(\s*["']?\s*([^"')]*)/gi)) if (!inside!.startsWith('#')) return false
      // `\75rl(…)` is `url(…)` too.
      if (value.includes('\\')) return false
    }
  }
  return true
}

/**
 * Whether the start of a photo has a part that says where it was taken. The
 * place stands behind the number 0x8825 in a list that begins like a TIFF file,
 * wherever in the photo that lies.
 */
export function mayTellPlace(start: Uint8Array, path = ''): boolean {
  const view = new DataView(start.buffer, start.byteOffset, start.byteLength)
  const { length } = start
  for (let at = 0; at + 8 <= length; at += 1) {
    const little = start[at] === 0x49 && start[at + 1] === 0x49 && start[at + 2] === 42 && start[at + 3] === 0
    if (!little && !(start[at] === 0x4d && start[at + 1] === 0x4d && start[at + 2] === 0 && start[at + 3] === 42)) continue
    const list = at + view.getUint32(at + 4, little)
    if (list + 2 > length) {
      // The list of a TIFF often comes after the picture, where nobody has looked.
      if (at === 0 && /\.tiff?$/i.test(path)) return true
      continue
    }
    const end = Math.min(list + 2 + 12 * view.getUint16(list, little), length - 1)
    for (let entry = list + 2; entry < end; entry += 12) if (view.getUint16(entry, little) === 0x8825) return true
  }
  // Some programs write the place as text as well.
  return new TextDecoder('latin1').decode(start).includes('GPSLatitude')
}
