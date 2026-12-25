/**
 * SpaceLink — joining a note to another, and moving a part of one into another.
 *
 * Several files are changed, and any of the changes may fail: the server is
 * away, another device was at the same note. So each waits for the answer to
 * the one before it, and a text leaves its old place only once it is in the new
 * one. Wherever this stops, the text is in one of the two notes or in both.
 */
import { addressFor, follow, lastName, namesFor, PICTURE } from '../core/graph/follow'
import { buildIndex, cleanTarget, leadOf, resolveLinkTarget, spellLink } from '../core/graph/index'
import { folderOf, plainAddress } from '../core/graph/paths'
import { linkPlaces } from '../core/markdown/linkPlaces'
import { slugifyHeading, splitBlockId } from '../core/markdown/parse'
import { addText, bodyStart, cutOut, findAgain, joinNotes, joinProperties } from '../core/compose'
import type { Difference, Where } from '../core/compose'
import { textsMissing } from '../core/footnotes'
import { needsWithoutItself, renameInTask } from '../core/tasks'
import { isDenied, whyNotMake } from '../core/vault/access'
import {
  basename,
  folderOfNewNotes,
  followRename,
  joinPath,
  linkResolver,
  makeNote,
  sanitizeFileName,
  sayMoved,
  textOfNewNote,
  useAppStore,
} from '../state/store'
import type { Note, NotePath, VaultFile, VaultIndex, WikiLink } from '../types'

const store = () => useAppStore.getState()

/** A note that is there, or the name of one to make. */
export type Target = { path: NotePath } | { title: string }

/** Where the text goes: for a new note the first name that is free. */
export function pathOfTarget(target: Target): NotePath {
  if ('path' in target) return target.path
  const { notes } = store()
  const names = new Set([...notes.keys()].map((path) => path.toLowerCase()))
  const wanted = joinPath(folderOfNewNotes(store()), sanitizeFileName(target.title))
  let path = `${wanted}.md`
  for (let n = 1; names.has(path.toLowerCase()); n += 1) path = `${wanted} ${n}.md`
  return path
}

/** Done; or stopped, and why. With `again`, the same can be tried once more. */
export type Outcome = { done: true } | { done: false; message: string; again: boolean }

const stopped = (message: string, again = true): Outcome => ({ done: false, message, again })

/** Asked before anything is written: the rules may have changed while the reader was asked. */
const mayNot = (path: NotePath): string | null =>
  isDenied(store().adapter, path) ? `You can read "${basename(path)}" but not change it.` : null

/** What is there already, for a second try after one that stopped half way. */
export interface Progress {
  /** The note the text goes to. */
  wanted?: NotePath
  /** The text it was given, or was to be given. */
  sent?: string
  /** What the note had before that; left out for a new one. */
  old?: string
  /** A new note that is on the screen, whether or not the vault has it. */
  made?: NotePath
  /** Where the text is by now, as the vault has said. */
  into?: NotePath
  /** Notes whose links were changed, and that have to be saved. */
  owed?: Set<NotePath>
  /** Takes the text out again where it was put. Whether it is out. */
  undo?: () => Promise<boolean>
}

/* ---- links -------------------------------------------------------------- */

interface Links {
  before: VaultIndex
  after: VaultIndex
}

/** What gives a note its links once `from` is in `to`: for all notes one, as `from` is read for it. */
const follower = (from: NotePath, to: NotePath, { before, after }: Links): ReturnType<typeof followRename> => {
  const { notes, attachments } = store()
  const names = new Set([...namesFor(from, notes.get(from)?.parsed.frontmatter.aliases), lastName(to)])
  return followRename(from, to, before, after, attachments, names)
}

/** How a link in the note at `at` is written to lead to `path`: by its name while that finds it. */
function linkTo(path: NotePath, at: NotePath, index: VaultIndex, isEmbed = false): string {
  const find = (target: string): NotePath | null => leadOf(target, at, index, store().attachments, isEmbed && PICTURE.test(target))
  return spellLink(path, '', find, folderOf(at)) ?? path.replace(/\.md$/i, '')
}

/** `content` with another target in one of its links. */
function retarget(content: string, link: WikiLink, target: string): string {
  const written = link.target.trim()
  const raw = content.slice(link.start, link.end)
  const from = raw.indexOf('[[') + 2
  const at = written === '' ? from : raw.indexOf(written, from)
  if (from < 2 || at === -1) return content
  return content.slice(0, link.start) + raw.slice(0, at) + target + raw.slice(at + written.length) + content.slice(link.end)
}

/** From the last to the first, so that the places of those still to come stay right. */
const fromTheEnd = (note: Note): WikiLink[] => [...note.parsed.links].reverse()

/** `note` with its links to `from` leading to `to`, which has the text now. A task's own links as well. */
function relinked(note: Note, from: NotePath, to: NotePath, links: Links, moved = follower(from, to, links)): string {
  const { before, after } = links
  let content = note.content
  const name = basename(from).toLowerCase()
  // An alias still finds it, as the aliases were put together. Not when that
  // could not be done, or when another note has the same one.
  for (const link of fromTheEnd(note)) {
    if (link.target.trim() === '' || resolveLinkTarget(link.target, note.path, before) !== from) continue
    if (resolveLinkTarget(link.target, note.path, after) === to) continue
    // Its name is written anew below.
    if (basename(cleanTarget(link.target)).toLowerCase() === name) continue
    // The words that are read stay the same. Not in a table, where a `|` would end the cell.
    const line = content.slice(content.lastIndexOf('\n', link.start) + 1).split('\n', 1)[0]!
    const plain = !link.embed && link.heading === undefined && link.blockId === undefined && !line.includes('|')
    const words = plain ? `|${link.target.trim()}` : ''
    content = retarget(content, link, linkTo(to, note.path, after, link.embed) + words)
  }
  content = moved(content === note.content ? note : makeNote(note.path, content, 0), note.path).text
  return renameInTask(content, note.path, from, to, linkResolver(before), linkResolver(after))
}

/** How many links are not the same in `next`. */
function changedLinks(note: Note, next: string): number {
  if (next === note.content) return 0
  const [were, are] = [note.content, next].map((text) => linkPlaces(text).map(({ start, end }) => text.slice(start, end)))
  // Those of a task to what it needs can be written in ways that are no link elsewhere.
  return were!.filter((link, i) => link !== are![i]).length || 1
}

/**
 * A text from the note `from` as it is to stand in `to`: its links lead where
 * they did. With `gone` all of `from` moves, so what led there leads to `to`.
 */
function carried(text: string, from: NotePath, to: NotePath, links: Links, files: readonly VaultFile[], gone: boolean): string {
  // The line before it keeps a text that begins with `---` from being read as properties.
  const note = makeNote(from, `\n${text}`, 0)
  let { content } = note
  const within = (part: string): boolean =>
    part.startsWith('^')
      ? note.content.split('\n').some((line) => splitBlockId(` ${line}`).id === part.slice(1).trim())
      : note.parsed.headings.some((one) => one.slug === slugifyHeading(part))
  // `[[#Part]]` and `[x](#part)`, which say no name, of a part that stays behind.
  for (const { start, end, way } of gone ? [] : linkPlaces(content).reverse()) {
    const [said = ''] = content.slice(start, end).split('|', 1)
    const part = /^\s*#(.*)$/.exec(said)?.[1]?.replace(/\\$/, '').trim() ?? ''
    if (part === '' || within(way === 'url' ? plainAddress(part) : part)) continue
    const name = linkTo(from, to, links.after)
    const written = way === 'url' ? addressFor(/\.md$/i.test(name) ? name : `${name}.md`, '', content[start - 1] === '<') : name
    content = content.slice(0, start) + written + content.slice(start)
  }
  return leading(content, from, to, links, files, gone).slice(1)
}

/** All of a text of the note `from`, its properties too, with its links leading from `to` where they led. */
function leading(text: string, from: NotePath, to: NotePath, { before, after }: Links, files: readonly VaultFile[], gone: boolean): string {
  return follow(text, from, to, {
    before: (target, at, isPicture) => leadOf(target, at, before, files, isPicture),
    after: (target, at, isPicture) => leadOf(target, at, after, files, isPicture),
    ends: (path) => (gone && path === from ? to : path),
  }).text
}

/* ---- new notes ---------------------------------------------------------- */

/** Stands for the text while a template is filled in, so that one is found that has no place for it. */
const PLACE = '\uFDD1'

/** The text of a note called `title` that is made of `content`, a part or all of the note `fromTitle`. */
function newText(title: string, content: string, fromTitle: string): string {
  const { composerTemplate } = store().settings
  const text = content.replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
  // It has a title of its own.
  if (composerTemplate.trim() === '' && /^# /.test(text)) return `${text}\n`
  const filled = textOfNewNote(composerTemplate, title, { content: PLACE, fromTitle, newTitle: title })
  // A template that does not say where still gets all of it.
  return filled.includes(PLACE) ? filled.split(PLACE).join(text) : addText(filled, text, 'end')
}

/**
 * Make the note the text goes to, and wait until the vault has it. Why not, in
 * words, when it does not have it: the server is away, or another device had
 * just made one of that name.
 */
async function make(path: NotePath, text: () => string, progress: Progress): Promise<string | null> {
  const { adapter, vaultEpoch } = store()
  const not = `"${basename(path)}" could not be saved.`
  if (progress.made === undefined) {
    const why = whyNotMake(adapter, path)
    if (why !== null) return why
    progress.sent = text()
    const there = await store().createNote(path, progress.sent, { typed: false })
    if (there === null) return not
    progress.made = there
  } else if (store().dirty.has(progress.made)) await store().saveNote(progress.made)
  if (store().vaultEpoch !== vaultEpoch) return not
  const { notes, dirty } = store()
  if (dirty.has(progress.made)) return not
  if (notes.get(progress.made)?.content !== progress.sent) {
    progress.made = undefined
    return not
  }
  progress.into = progress.made
  return null
}

/* ---- joining a note to another ------------------------------------------ */

export interface Merge {
  from: NotePath
  target: Target
  where: Where
}

/** What the reader is told before they say yes. */
export interface MergePlan {
  /** The text of the note that goes, as it was when this was worked out. */
  text: string
  differences: Difference[]
  lost: string[]
  /** Links in other notes that are changed. */
  links: number
  /** Notes with links to it that this device may not change. */
  closed: number
}

/** The vault as it is, and as it will be once `from` is in `into`. */
function linksOf(from: NotePath, into: NotePath, joined: string, old?: string): Links {
  const { notes } = store()
  const [before, after] = [new Map(notes), new Map(notes).set(into, makeNote(into, joined, 0))]
  // It may have the names of `from` by now, and links to these did not lead to it.
  if (old === undefined) before.delete(into)
  else before.set(into, makeNote(into, old, 0))
  after.delete(from)
  return { before: buildIndex(before), after: buildIndex(after) }
}

const isTask = (note: Note): boolean => /^\s*task\s*$/i.test(String(note.parsed.frontmatter.type ?? ''))

/** The other notes that lead to `from`, each with its new text. */
function followers(from: NotePath, into: NotePath, links: Links): { note: Note; next: string }[] {
  const found: { note: Note; next: string }[] = []
  const moved = follower(from, into, links)
  for (const [path, note] of store().notes) {
    if (path === from || path === into) continue
    const next = relinked(note, from, into, links, moved)
    if (next !== note.content) found.push({ note, next })
  }
  return found
}

/** The text of `into`, which may have changed since it was looked at, with `from` in it. */
function joinedText(into: Note, from: Note, where: Where, links: Links): string {
  const { attachments } = store()
  let mine = makeNote(into.path, relinked(into, from.path, into.path, links), 0)
  // The whole note shown in itself would show nothing: a link is left.
  for (const link of fromTheEnd(mine)) {
    const whole = link.embed && link.heading === undefined && link.blockId === undefined
    if (!whole || resolveLinkTarget(link.target, into.path, links.after) !== into.path) continue
    mine = { ...mine, content: mine.content.slice(0, link.start) + mine.content.slice(link.start + 1) }
  }
  const theirs = leading(from.content, from.path, into.path, links, attachments, true)
  return needsWithoutItself(joinNotes(mine.content, theirs, where), into.path, linkResolver(links.after))
}

export function planMerge({ from, target }: Pick<Merge, 'from' | 'target'>): MergePlan | null {
  const { notes, adapter } = store()
  const source = notes.get(from)
  const isNew = !('path' in target)
  const into = isNew ? makeNote(pathOfTarget(target), '', 0) : notes.get(target.path)
  if (!source || !into) return null
  const { text, differences, lost } = isNew
    ? { text: source.content, differences: [], lost: [] }
    : joinProperties(into.content, source.content)
  const links = linksOf(from, into.path, text, isNew ? undefined : into.content)
  const other = followers(from, into.path, links)
  const own = relinked(into, from, into.path, links)
  const open = other.filter(({ note }) => !isDenied(adapter, note.path))
  const changes = [...open, ...(own === into.content ? [] : [{ note: into, next: own }])]
  return {
    text: source.content,
    differences,
    lost,
    links: changes.reduce((total, { note, next }) => total + changedLinks(note, next), 0),
    closed: other.length - open.length,
  }
}

const sameWords = (a: MergePlan, b: Pick<MergePlan, 'differences' | 'lost'>): boolean =>
  JSON.stringify([a.differences, a.lost]) === JSON.stringify([b.differences, b.lost])

/** How many notes are saved at the same time. */
const SAVES = 6

async function sixAtATime(paths: readonly NotePath[], work: (path: NotePath) => Promise<unknown>): Promise<void> {
  const left = [...paths]
  await Promise.all(
    Array.from({ length: SAVES }, async () => {
      for (let path = left.shift(); path !== undefined; path = left.shift()) await work(path)
    }),
  )
}

/** Join a note to another and delete it. `plan` is what the reader said yes to. */
export async function mergeNotes(merge: Merge, plan: MergePlan, progress: Progress): Promise<Outcome> {
  const { from, target, where } = merge
  const { vaultEpoch } = store()
  const elsewhere = (): boolean => store().vaultEpoch !== vaultEpoch
  const wanted = (progress.wanted ??= pathOfTarget(target))
  const [name, other] = [basename(from), basename(wanted)]
  const nothing = (why: string, again = true): Outcome => stopped(`Nothing was merged. ${why}`, again)
  const switched = (): Outcome => stopped('Another vault was opened, so the notes were not merged.', false)
  const kept = (into: NotePath): Outcome =>
    stopped(`"${name}" was changed meanwhile and was kept. Its earlier text is in "${basename(into)}".`, false)

  // 1. Both are in the vault as they are on the screen.
  for (const path of [from, ...('path' in target ? [target.path] : [])]) {
    if (store().dirty.has(path)) await store().saveNote(path)
    if (elsewhere()) return switched()
    if (store().dirty.has(path)) return nothing(`"${basename(path)}" could not be saved.`)
  }
  const source = store().notes.get(from)
  if (source?.content !== plan.text && progress.into !== undefined) return kept(progress.into)
  if (!source) return nothing(`"${name}" is not in this vault any more.`, false)
  if (source.content !== plan.text) return nothing(`"${name}" was changed meanwhile. Look at it before you go on.`)

  // 2. The text is in the other note, and the vault has said so.
  if (progress.into === undefined) {
    const why = mayNot(from)
    if (why !== null) return nothing(why)
    if ('path' in target) {
      let agreed = true
      const answer = await store().changeNote(wanted, (text) => {
        // Written the last time after all, though the answer did not come.
        if (text === progress.sent) return null
        const now = joinProperties(text, source.content)
        agreed = sameWords(plan, now)
        if (!agreed) return null
        progress.old = text
        progress.sent = joinedText(makeNote(wanted, text, 0), source, where, linksOf(from, wanted, now.text, text))
        return progress.sent
      })
      if (elsewhere()) return switched()
      if (answer === 'missing') return nothing(`"${other}" is not in this vault any more.`, false)
      if (!agreed) return nothing(`"${other}" was changed meanwhile. Look at the properties again.`)
      if (answer === 'failed' || answer === 'refused') return stopped(`"${other}" could not be changed. "${name}" is still there.`)
      progress.into = wanted
    } else {
      const text = (): string => {
        const links = linksOf(from, wanted, source.content)
        const content = leading(source.content, from, wanted, links, store().attachments, true)
        const at = bodyStart(content)
        const written = newText(other, content.slice(at), name)
        if (at === 0) return written
        // Its own properties as they are, and what the template has besides them.
        const properties = `${content.slice(0, at).trimEnd()}\n`
        return joinProperties(properties + written.slice(bodyStart(written)), written).text
      }
      const why = await make(wanted, text, progress)
      if (elsewhere()) return switched()
      if (why !== null) return stopped(`${why} "${name}" is still there.`)
    }
  }
  const into = progress.into ?? wanted

  // 3. What led to the note leads to the other one.
  const links = linksOf(from, into, progress.sent ?? '', progress.old)
  const follow = followers(from, into, links).filter(({ note }) => !isDenied(store().adapter, note.path))
  const typed = follow.filter(({ note }) => !isTask(note))
  const owed = (progress.owed ??= new Set())
  for (const { note } of typed) owed.add(note.path)
  store().editNotes(new Map(typed.map(({ note, next }) => [note.path, next])), true)
  const unsaved: NotePath[] = []
  const follows = (path: NotePath, text: string): string => relinked(makeNote(path, text, 0), from, into, links)
  // Made on what the vault has then, and never a conflict copy.
  const carefully = async (path: NotePath): Promise<void> => {
    const answer = await store().changeNote(path, (text) => follows(path, text))
    if (answer === 'failed' || answer === 'refused') unsaved.push(path)
  }
  await sixAtATime([...owed], async (path) => {
    if (store().dirty.has(path)) await store().saveNote(path)
    const now = store().notes.get(path)?.content
    if (store().dirty.has(path)) unsaved.push(path)
    // Refused, and it shows what another device wrote, with the old link.
    else if (now !== undefined && follows(path, now) !== now) await carefully(path)
  })
  // An AI app may be at the same task.
  await sixAtATime(follow.filter(({ note }) => isTask(note)).map(({ note }) => note.path), carefully)
  if (elsewhere()) return switched()
  if (unsaved.length > 0) {
    const which = unsaved.length === 1 ? `"${basename(unsaved[0]!)}", which links to it,` : `${unsaved.length} notes that link to it`
    return stopped(`${which} could not be saved. "${name}" was kept, and its text is in "${basename(into)}" as well.`)
  }

  // 4. Only the text that is in the other note is thrown away.
  const answer = await store().deleteNote(from, source.content)
  if (elsewhere()) return { done: true }
  if (answer === 'changed') return kept(into)
  if (answer === 'failed') {
    return stopped(`"${name}" could not be deleted and was kept. Its text is in "${basename(into)}" as well.`)
  }
  sayMoved(from, into, vaultEpoch, true)
  store().openPath(into)
  store().pushToast(`"${name}" was merged into "${basename(into)}".`, 'success')
  return { done: true }
}

/* ---- moving a part of a note -------------------------------------------- */

export interface Extract {
  path: NotePath
  /** What was selected when the dialog opened, and where it was. */
  start: number
  text: string
  target: Target
  where: Where
}

const MOVED_ON = 'The note changed meanwhile. Select the text again.'

/** Put a part of a note into another, and then leave a link, the text shown, or nothing in its place. */
export async function extractText({ path, start, text, target, where }: Extract, progress: Progress): Promise<Outcome> {
  const { vaultEpoch, settings } = store()
  const elsewhere = (): boolean => store().vaultEpoch !== vaultEpoch
  const wanted = (progress.wanted ??= pathOfTarget(target))
  const [name, other] = [basename(path), basename(wanted)]
  const switched = (): Outcome => stopped('Another vault was opened, so the text was not moved.', false)

  if (store().dirty.has(path)) await store().saveNote(path)
  if (elsewhere()) return switched()
  if (store().dirty.has(path)) return stopped(`Nothing was moved. "${name}" could not be saved.`)
  const now = store().notes.get(path)?.content ?? ''
  // Asked before anything is written.
  if (findAgain(now, start, text) === null) return stopped(MOVED_ON, false)
  const why = progress.into === undefined ? mayNot(path) : null
  if (why !== null) return stopped(`Nothing was moved. ${why}`)

  const { notes, attachments } = store()
  const index = buildIndex(notes)
  const links = { before: index, after: index }
  // The texts of its footnotes go along. They stay here too, as another mark may lead to them.
  const notesOfIt = textsMissing(text, now)
  const whole = notesOfIt === '' ? text : `${text.trimEnd()}\n\n${notesOfIt}`
  const added = carried(whole, path, wanted, links, attachments, false)
  if (progress.into === undefined) {
    if ('path' in target) {
      let had: string | undefined
      const answer = await store().changeNote(wanted, (content) => {
        if (content === progress.sent) return null
        had = content
        progress.sent = addText(content, added, where)
        return progress.sent
      })
      if (elsewhere()) return switched()
      if (answer === 'missing') return stopped(`Nothing was moved. "${other}" is not in this vault any more.`, false)
      if (answer === 'failed' || answer === 'refused') {
        return stopped(`"${other}" could not be changed. The text is still in "${name}".`)
      }
      progress.into = wanted
      const { sent } = progress
      const before = had
      if (before !== undefined) {
        progress.undo = async () => (await store().changeNote(wanted, (now) => (now === sent ? before : null))) === 'saved'
      }
    } else {
      const why = await make(wanted, () => newText(other, added, name), progress)
      if (elsewhere()) return switched()
      if (why !== null) return stopped(`${why} The text is still in "${name}".`)
      const { made, sent } = progress
      progress.undo = async () => (await store().deleteNote(made!, sent)) === 'deleted'
    }
  }
  const into = progress.into ?? wanted

  const link = `[[${linkTo(into, path, buildIndex(store().notes))}]]`
  const leave = { link, embed: `!${link}`, nothing: '' }[settings.composerLeaves] ?? link
  let found = true
  const answer = await store().changeNote(path, (content) => {
    const at = findAgain(content, start, text)
    found = at !== null
    return at === null ? null : cutOut(content, at, at + text.length, leave)
  })
  if (elsewhere()) return switched()
  if (!found || answer === 'missing') {
    const out = (await progress.undo?.()) === true
    return stopped(out ? MOVED_ON : `${MOVED_ON} "${basename(into)}" has it as it was.`, false)
  }
  if (answer === 'failed' || answer === 'refused') {
    return stopped(`The text is in "${basename(into)}" now, and still in "${name}", which could not be changed.`)
  }
  store().pushToast(`The text is in "${basename(into)}" now.`, 'success')
  return { done: true }
}
