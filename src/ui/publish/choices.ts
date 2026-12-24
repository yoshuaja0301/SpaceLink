/**
 * SpaceLink — what was chosen for the website of a folder, kept in this browser
 * for each vault, so that making it again asks for nothing twice. Which notes
 * are linked and not published is never kept: that is worked out each time.
 */
import type { SiteChoices } from '../../core/publish/plan'
import { baseName, stemOf } from '../../core/vault/paths'
import type { NotePath } from '../../types'

/** The part of the choices that a person makes. */
export type Chosen = Pick<SiteChoices, 'folder' | 'name' | 'first' | 'list' | 'outside' | 'words' | 'lang'>

/** One entry holds a few names; more folders than this nobody publishes. */
const MAX_KEPT = 50

function parsed(entry: string): Partial<Record<keyof Chosen, unknown>> | null {
  try {
    const value: unknown = JSON.parse(entry)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/** What `entries` hold for `folder`; what is missing or makes no sense in them is as `usual` has it. */
export function keptFor(entries: readonly string[], usual: Chosen): Chosen {
  const kept = entries.map(parsed).findLast((one) => one?.folder === usual.folder)
  if (!kept) return usual
  const { name, first, list, outside, words, lang } = kept
  return {
    folder: usual.folder,
    name: typeof name === 'string' && name.trim() !== '' ? name : usual.name,
    first: typeof first === 'string' || first === null ? first : usual.first,
    list: typeof list === 'boolean' ? list : usual.list,
    outside: typeof outside === 'boolean' ? outside : usual.outside,
    words: words === 'keep' || words === 'hide' ? words : usual.words,
    lang: typeof lang === 'string' ? lang : usual.lang,
  }
}

/** `entries` with what was chosen now. The folder chosen last stands last, and the oldest go when there are too many. */
export function withChosen(entries: readonly string[], chosen: Chosen): string[] {
  const { folder, name, first, list, outside, words, lang } = chosen
  const others = entries.filter((entry) => parsed(entry)?.folder !== folder)
  return [...others, JSON.stringify({ folder, name, first, list, outside, words, lang })].slice(-MAX_KEPT)
}

/** The page most people mean by the first one, if there is one right in the folder. */
export function likelyFirst(paths: readonly NotePath[], folder: string): NotePath | null {
  const start = folder === '' ? '' : `${folder}/`
  const names = ['index', 'home', 'start', baseName(folder).toLowerCase(), 'readme'].filter(Boolean)
  const found = new Map(
    paths.filter((path) => !path.slice(start.length).includes('/')).map((path) => [stemOf(path).toLowerCase(), path]),
  )
  return names.map((name) => found.get(name)).find((path) => path !== undefined) ?? null
}
