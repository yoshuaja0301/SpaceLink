/**
 * SpaceLink — the `[[links]]` in the cards of a canvas follow what they lead
 * to, when it gets another name or another folder.
 *
 * The rule is that of `rewriteLinksTo` and `rewriteFileLinks` for notes, and
 * `spellLink` says for all of them how a link is written.
 */
import { basename, resolveFileTarget } from '../../state/store'
import type { Note, NotePath, VaultIndex, WikiLink } from '../../types'
import { buildIndex, cleanTarget, resolveLinkTarget, spellLink } from '../graph/index'
import { linksInText } from './links'
import { updateNodes } from './ops'
import { kindOf, textIn } from './types'
import type { CanvasModel } from './types'

export interface Move {
  from: NotePath
  to: NotePath
  /** Whether there was one at `to` that this was put into, as `whenMoved` tells it. Left out where nobody knows. */
  joined?: boolean
}

type Files = readonly { path: NotePath }[]

/** What links could lead to at one time: the notes, and the files that are none. */
export interface Known {
  index: VaultIndex
  files: Files
}

/**
 * Where everything is after all moves, by where it was before the first; also what
 * is back where it was. The moves are in the order they were made.
 */
function endsOf(moves: readonly Move[]): Map<NotePath, NotePath> {
  /** What is at a path by now, by where it was at first. */
  const at = new Map<NotePath, NotePath[]>()
  const left = new Set<NotePath>()
  for (const { from, to, joined } of moves) {
    if (from === to) continue
    // What is made at a path that was left is new, and nothing led to it before.
    const come = at.get(from) ?? (left.has(from) ? [] : [from])
    at.delete(from)
    left.add(from)
    // Something may have been there already: a note that another is put into.
    const there = at.get(to) ?? (left.has(to) || joined === false ? [] : [to])
    for (const one of come) there.push(one)
    at.set(to, there)
  }
  const ends = new Map<NotePath, NotePath>()
  for (const [to, ones] of at) for (const from of ones) ends.set(from, to)
  return ends
}

/**
 * What there was before the moves, made of what there is now. Once for a round
 * of moves, however many canvases there are.
 *
 * A note that is at a new path is put back under its old one. It stays under the
 * new one as well if it was put into one that was there, or if nobody says
 * whether it was. Then a link whose bare name it took from another note cannot
 * be told from one that meant the note at the new path, and is left.
 */
export function knownBefore(notes: ReadonlyMap<NotePath, Note>, files: Files, moves: readonly Move[]): Known {
  const then = new Map(notes)
  const paths = new Map(files.map((file) => [file.path, file]))
  const there = new Set(files.map((file) => file.path))
  for (const { to } of moves) {
    then.delete(to)
    paths.delete(to)
  }
  for (const [from, to] of endsOf(moves)) {
    const note = notes.get(to)
    if (note) then.set(from, { ...note, path: from, name: basename(from) })
    if (there.has(to)) paths.set(from, { path: from })
  }
  return { index: buildIndex(then), files: [...paths.values()] }
}

const nameIn = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase()

/** The files by their names: a link finds only files of the name it says, so there is no need to look at the others. */
function byName(files: Files): (path: string) => Files {
  const named = new Map<string, { path: NotePath }[]>()
  for (const file of files) {
    const name = nameIn(file.path)
    const same = named.get(name)
    if (same) same.push(file)
    else named.set(name, [file])
  }
  return (path) => named.get(nameIn(path)) ?? []
}

/**
 * The canvas with the links in its text cards as they have to be after `moves`,
 * or the same model if they are right. `canvas` is where the canvas is now; if
 * it was moved itself, links that would lead elsewhere from there are written
 * out in full.
 */
export function relinkCards(
  model: CanvasModel,
  canvas: NotePath,
  moves: readonly Move[],
  before: Known,
  after: Known,
): CanvasModel {
  return relinker(moves, before, after)(model, canvas)
}

/** `relinkCards` for a round of many canvases: what they share is made once. */
export function relinker(
  moves: readonly Move[],
  before: Known,
  after: Known,
): (model: CanvasModel, canvas: NotePath) => CanvasModel {
  const ends = endsOf(moves)
  const cameFrom = new Map([...ends].map(([from, to]) => [to, from]))
  const names = new Set([...ends].flat().map(nameIn))
  const [filesThen, filesNow] = [byName(before.files), byName(after.files)]

  /** The link as it has to be now. */
  const relinked = (link: WikiLink, canvas: NotePath, old: NotePath): string => {
    const { raw, target } = link
    const note = resolveLinkTarget(target, old, before.index)
    // Most links lead to another file only if they say the name of one that moved, old or new.
    const said = cleanTarget(target)
    const mayBeFile = note === null && (canvas !== old || names.has(nameIn(said)))
    const was = mayBeFile ? resolveFileTarget(target, old, filesThen(said)) : note
    if (was === null) return raw
    const to = ends.get(was) ?? was
    const now = (target: string): NotePath | null =>
      resolveLinkTarget(target, canvas, after.index) ?? resolveFileTarget(target, canvas, filesNow(cleanTarget(target)))
    // An alias is no name of the file, and stays while it finds the note. So does the
    // name of one that did not move, unless another has taken it.
    const isNamed = to !== was && nameIn(said).replace(/\.md$/, '') === nameIn(was).replace(/\.md$/, '')
    if (!isNamed && now(target) === to) return raw
    const spelled = spellLink(to, target, now)
    // Nothing finds what this device may not see. Its new name is still the better one.
    if (spelled === null && !isNamed) return raw
    const at = raw.indexOf(target, raw.indexOf('[[') + 2)
    const written = spelled ?? (/\.md$/i.test(said) ? to : to.replace(/\.md$/i, ''))
    return raw.slice(0, at) + written + raw.slice(at + target.length)
  }

  return (model, canvas) => {
    if (ends.size === 0) return model
    const old = cameFrom.get(canvas) ?? canvas
    const known = new Map<string, string>()
    const texts = new Map<string, string>()
    for (const node of model.nodes) {
      if (kindOf(node) !== 'text') continue
      const text = textIn(node, 'text')
      const parts: string[] = []
      let at = 0
      for (const link of linksInText(text)) {
        if (link.target === '') continue
        let next = known.get(link.raw)
        if (next === undefined) known.set(link.raw, (next = relinked(link, canvas, old)))
        if (next === link.raw) continue
        parts.push(text.slice(at, link.start), next)
        at = link.end
      }
      if (parts.length > 0) texts.set(node.id, parts.join('') + text.slice(at))
    }
    return texts.size === 0 ? model : updateNodes(model, [...texts.keys()], ({ id }) => ({ text: texts.get(id)! }))
  }
}
