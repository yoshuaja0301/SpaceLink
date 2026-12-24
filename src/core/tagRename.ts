/**
 * SpaceLink — a tag that gets another name, in every note at once.
 *
 * What can be told without a vault or a screen: whether the name can be a tag,
 * which notes would change, how one note is changed and changed back, and the
 * sentences. Tags are found by the parser and nowhere else, so what it does
 * not call a tag (code, comments, links, addresses) stays as it is.
 */
import type { Note, NotePath } from '../types'
import { editProperty } from './markdown/frontmatter'
import { extractTags, parseFrontmatter, parseNote } from './markdown/parse'
import { saidRename } from './properties'
import { baseName } from './vault/paths'

export interface TagPlan {
  /** Without `#`. */
  from: string
  to: string
  rename: NotePath[]
  /** Notes that can only be read. */
  denied: NotePath[]
  /** Notes that have it in a way that cannot be changed safely. */
  unsafe: NotePath[]
  /** The tags below it, which go along: `work/plan`. */
  below: string[]
  /** Whether the new name is there already, so that both become one. */
  merges: boolean
}

/** A name as it was typed, with or without `#`. */
export const tagName = (typed: string): string => typed.trim().replace(/^#/, '')

/** Whether `tag` is `name` or a tag below it. `workshop` is not below `work`; letters match in any case. */
export const isTagOrBelow = (tag: string, name: string): boolean =>
  tag.slice(0, name.length).toLowerCase() === name.toLowerCase() && (tag.length === name.length || tag[name.length] === '/')

const swapped = (tag: string, from: string, to: string): string =>
  isTagOrBelow(tag, from) ? to + tag.slice(from.length) : tag

/** Whether a note, or a card of a canvas, has the tag or one below it. */
export const usesTag = (text: string, name: string): boolean =>
  parseNote(text, '').allTags.some((tag) => isTagOrBelow(tag, tagName(name)))

/** Why `from` cannot become `to`, as a sentence; null when it can. */
export function tagProblem(from: string, to: string): string | null {
  const name = tagName(to)
  // What counts is whether it is found again, so the parser itself is asked.
  const found = extractTags(`#${name}`, 0)
  if (found.length !== 1 || found[0]!.tag !== name) return 'This cannot be a tag. Use letters, digits, - _ and /.'
  return name === tagName(from) ? 'This is its name already.' : null
}

/* ------------------------------------------------------------------ *
 * One note
 * ------------------------------------------------------------------ */

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, at) => item === b[at])

/** Each once, by its letters in any case, as the parser keeps them. */
function once(tags: readonly string[]): string[] {
  const all = new Map<string, string>()
  for (const tag of tags) if (!all.has(tag.toLowerCase())) all.set(tag.toLowerCase(), tag)
  return [...all.values()]
}

/** The tags of a note where they stand: those in the text, then those of its properties. */
function tagsOf(text: string): string[] {
  const { tags, frontmatter } = parseNote(text, '')
  return [...tags.map(({ tag }) => tag), ...(frontmatter.tags ?? [])]
}

/**
 * `text` with each of its tags as `next` says, which gets the place of the tag
 * in `tagsOf`. The same text when none changes, null when that cannot be done
 * safely.
 */
function withTags(text: string, name: string, next: (tag: string, at: number) => string): string | null {
  const { tags, frontmatter } = parseNote(text, name)
  const wanted = tags.map(({ tag }, at) => next(tag, at))
  let out = ''
  let kept = 0
  for (const [at, { tag, start, end }] of tags.entries()) {
    if (wanted[at] === tag) continue
    if (text.slice(start, end) !== `#${tag}`) return null
    out += `${text.slice(kept, start)}#${wanted[at]}`
    kept = end
  }
  out += text.slice(kept)

  const listed = frontmatter.tags ?? []
  const wantedList = once(listed.map((tag, at) => next(tag, tags.length + at)))
  if (!sameList(listed, wantedList)) {
    const edited = withListed(out, wantedList, (tag) => {
      const at = listed.findIndex((one) => one.toLowerCase() === tag.toLowerCase())
      return at === -1 ? tag : next(listed[at]!, tags.length + at)
    })
    if (edited === null) return null
    out = edited
  }
  if (out === text) return text

  // `#a.b` and the like: the new name must be found where the old one stood, and nothing else besides.
  const now = parseNote(out, name)
  const asWanted =
    sameList(now.tags.map(({ tag }) => tag), wanted) && sameList(now.frontmatter.tags ?? [], wantedList)
  return asWanted ? out : null
}

/** `text` with these tags in its properties. They can stand under `tag` too, which counts where `tags` is not there. */
function withListed(text: string, tags: readonly string[], next: (tag: string) => string): string | null {
  const { raw, frontmatter } = parseFrontmatter(text)
  const isTags = /^(?:"tags"|'tags'|tags)[ \t]*:/m.test(raw)
  // `work, home`, which the parser gives as it stands only under `tag`.
  const words = isTags ? /^tags:[ \t]+([^\s[\]{}#"'|>&*!?-][^[\]{}#"'\r\n]*)$/m.exec(raw)?.[1]!.trim() : frontmatter.tag
  let value: string | readonly string[] = tags
  if (typeof words === 'string') {
    // It stays as it was written, unless one of them would be there twice.
    const now = words.replace(/[^,\s#]+/g, next)
    value = now.split(/[,\s]+/).filter(Boolean).length === tags.length ? now : tags.join(', ')
  }
  const { source, refused } = editProperty(text, isTags ? 'tags' : 'tag', value)
  return refused === undefined ? source : null
}

/**
 * The note with the tag, and those below it, by the new name. The same text
 * when it does not have it, and null when it does and cannot be changed safely.
 * `name`: the file name of the note.
 */
export function renameTagIn(text: string, name: string, from: string, to: string): string | null {
  const [old, now] = [tagName(from), tagName(to)]
  return withTags(text, name, (tag) => swapped(tag, old, now))
}

/**
 * The note with the old name back. `before` and `after` are its text around the
 * rename. Where nothing happened since, that is exactly `before`. Else the tag
 * goes back only while all that has the new name got it from the rename; null
 * when that cannot be told.
 */
export function undoTagIn(now: string, before: string, after: string, from: string, to: string): string | null {
  if (now === after) return before
  const [old, name] = [tagName(from), tagName(to)]
  const had = tagsOf(before)
  if (had.some((tag) => isTagOrBelow(tag, name) && swapped(tag, old, name) === tag)) return null
  const was = had.filter((tag) => swapped(tag, old, name) !== tag)
  const places = [...tagsOf(now).entries()].filter(([, tag]) => isTagOrBelow(tag, name))
  if (places.length === 0 || places.length > was.length) return null
  // While all of them are there, each gets its own letters back, `Work` as `Work`.
  const isWhole = places.length === was.length && places.every(([, tag], at) => tag === swapped(was[at]!, old, name))
  const own = new Map(places.map(([place, tag], at) => [place, isWhole ? was[at]! : swapped(tag, name, old)]))
  return withTags(now, '', (tag, place) => own.get(place) ?? tag)
}

/** Gives null for a text that is left as it is, and may be asked again for what a note holds by then. */
type Edit = (path: NotePath, text: string) => string | null

/**
 * `renameTagIn` for notes that others write as well, once in each. A save may
 * come back with what another device wrote, with the rename in it or without,
 * and where `work` becomes `work/old` the new name has the old one in it. So
 * what a note had, and what became of it, is kept: a text that shows this gets
 * only what was added since. `listed`: the notes the rename was planned with.
 */
export function tagRenamer(listed: ReadonlyMap<NotePath, Note>, from: string, to: string): Edit {
  const [old, now] = [tagName(from), tagName(to)]
  interface Seen {
    /** What the tags of the note became. */
    images: Set<string>
    /** Those it did not have, and what went for them: they tell whether a text has the rename. */
    come: Set<string>
    gone: Set<string>
  }
  const seen = new Map<NotePath, Seen>()
  const see = (known: Seen, tags: readonly string[]): void => {
    const images = tags.filter((tag) => isTagOrBelow(tag, old)).map((tag) => swapped(tag, old, now))
    for (const tag of images) known.images.add(tag)
    for (const tag of images) if (!tags.includes(tag)) known.come.add(tag)
    for (const tag of tags) if (isTagOrBelow(tag, old) && !images.includes(tag)) known.gone.add(tag)
  }

  return (path, text) => {
    let known = seen.get(path)
    if (!known) {
      known = { images: new Set(), come: new Set(), gone: new Set() }
      seen.set(path, known)
      const note = listed.get(path)
      if (note) see(known, tagsOf(note.content))
    }
    const { images, come, gone } = known
    const tags = [...new Set(tagsOf(text))]
    const isIn = come.size > 0 ? tags.some((tag) => come.has(tag)) : gone.size > 0 && !tags.some((tag) => gone.has(tag))
    // Below the new name it may have come from the rename as well.
    const isDone = (tag: string): boolean => isIn && (images.has(tag) || (isTagOrBelow(now, old) && isTagOrBelow(tag, now)))
    const after = withTags(text, baseName(path), (tag) => (isDone(tag) ? tag : swapped(tag, old, now)))
    if (after === null || after === text) return null
    see(known, isIn ? tags.filter((tag) => !isDone(tag)) : tags)
    return after
  }
}

/** `undoTagIn` in the same way: once in each note, however often a save comes back. */
export function tagUndoer(changes: ReadonlyMap<NotePath, { before: string; after: string }>, from: string, to: string): Edit {
  const sent = new Set<NotePath>()
  return (path, text) => {
    const change = changes.get(path)
    if (!change || text === change.before) return null
    if (sent.has(path)) {
      const renamed = new Set(tagsOf(change.after))
      const only = new Set(tagsOf(change.before).filter((tag) => !renamed.has(tag)))
      if (tagsOf(text).some((tag) => only.has(tag))) return null
    }
    const back = undoTagIn(text, change.before, change.after, from, to)
    if (back === null || back === text) return null
    sent.add(path)
    return back
  }
}

/* ------------------------------------------------------------------ *
 * All notes
 * ------------------------------------------------------------------ */

/** What a rename would do. Nothing is changed here. */
export function planTagRename(
  notes: ReadonlyMap<NotePath, Note>,
  from: string,
  to: string,
  mayChange: (path: NotePath) => boolean,
): TagPlan {
  const [old, now] = [tagName(from), tagName(to)]
  const plan: TagPlan = { from: old, to: now, rename: [], denied: [], unsafe: [], below: [], merges: false }
  const below = new Map<string, string>()
  for (const [path, note] of notes) {
    const { allTags } = note.parsed
    // One that goes along is not in the way of itself, as `work/old` where `work` becomes `work/old`.
    if (allTags.some((tag) => isTagOrBelow(tag, now) && !isTagOrBelow(tag, old))) plan.merges = true
    if (!allTags.some((tag) => isTagOrBelow(tag, old))) continue
    const next = renameTagIn(note.content, baseName(path), old, now)
    // It has the new spelling already.
    if (next === note.content) continue
    for (const tag of allTags) {
      if (tag.length > old.length && isTagOrBelow(tag, old) && !below.has(tag.toLowerCase())) below.set(tag.toLowerCase(), tag)
    }
    if (!mayChange(path)) plan.denied.push(path)
    else if (next === null) plan.unsafe.push(path)
    else plan.rename.push(path)
  }
  plan.below = [...below.values()].sort((a, b) => a.localeCompare(b, 'en'))
  return plan
}

/** The notes that would be left as they are. */
export const leftOfTag = (plan: TagPlan): NotePath[] => [...plan.denied, ...plan.unsafe]

const count = (number: number): string => number.toLocaleString('en')
const notesOf = (number: number): string => `${count(number)} note${number === 1 ? '' : 's'}`
const listOf = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(', ')

/**
 * The question before a rename, and what is said with it. `bases`: how many of
 * them are changed as well, and the names of those that also use the tag in
 * another way, which stays.
 */
export function askingTagRename(plan: TagPlan, bases: { changed: number; left: readonly string[] }): { title: string; message: string } {
  const { from, to, below, denied, unsafe } = plan
  const { changed, left } = bases
  const lines = [
    below.length > 0 &&
      (below.length === 1 ? `#${below[0]} goes along.` : `#${below[0]} and ${count(below.length - 1)} more below it go along.`),
    plan.merges && `"#${to}" is there already. Both become one, and only Undo can part them.`,
    denied.length > 0 && `You can read ${count(denied.length)} of them but not change ${denied.length === 1 ? 'it' : 'them'}.`,
    unsafe.length > 0 &&
      `${count(unsafe.length)} ${unsafe.length === 1 ? 'is' : 'are'} written in a way SpaceLink cannot change safely.`,
    changed > 0 &&
      `${count(changed)} base${changed === 1 ? ' uses' : 's use'} the name and ${changed === 1 ? 'is' : 'are'} changed as well.`,
    left.length > 0 && `${listOf(left)} ${left.length === 1 ? 'uses' : 'use'} it in a way that is not changed.`,
  ]
  const all = plan.rename.length + leftOfTag(plan).length
  return { title: `Rename "#${from}" to "#${to}" in ${notesOf(all)}?`, message: lines.filter(Boolean).join(' ') }
}

/** What came of it. `elsewhere`: whether a bookmark or a canvas has the tag. */
export const saidTagRename = (renamed: number, left: number, failed: number, elsewhere: boolean): string =>
  saidRename(renamed, left, failed) + (elsewhere ? ' Your bookmarks and canvases are not changed.' : '')

/** What came of Undo. `left`: the notes that were changed since. */
export const saidTagUndo = (back: number, left: number): string =>
  `${count(back)} ${back === 1 ? 'is' : 'are'} back.` +
  (left > 0
    ? ` ${count(left)} ${left === 1 ? 'was' : 'were'} changed since and ${left === 1 ? 'is left as it is' : 'are left as they are'}.`
    : '')

/** While a tag or a property is being renamed. */
export const RENAMING = 'Something else is being renamed. Try again when it is done.'
