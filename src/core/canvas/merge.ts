/**
 * SpaceLink — a canvas that two parties changed at once.
 *
 * Joined card by card and arrow by arrow, and within one key by key. Nothing
 * anybody wrote is dropped: where that cannot be kept, there is no result, and
 * the two versions stay beside each other as files.
 */
import { readCanvas, sameValue, textOf } from './canvasFile'
import { MOST_BYTES, MOST_EDGES, MOST_NODES } from './types'
import type { CanvasEdge, CanvasModel, CanvasNode } from './types'

type Fields = Readonly<Record<string, unknown>>

/**
 * The text of both versions in one, or null when they cannot be joined safely.
 * It is laid out as `theirs`, which is what the vault holds.
 */
export function mergeCanvas(base: string, mine: string, theirs: string): string | null {
  const [was, left, right] = [readCanvas(base), readCanvas(mine), readCanvas(theirs)]
  if (!was.ok || !left.ok || !right.ok) return null
  if (theirs === base || mine === theirs) return mine
  if (mine === base) return theirs
  const model = joinModels(was.model, left.model, right.model)
  if (!model || model.nodes.length > MOST_NODES || model.edges.length > MOST_EDGES) return null
  const text = textOf(model, theirs)
  return text.length > MOST_BYTES ? null : text
}

function joinModels(base: CanvasModel, mine: CanvasModel, theirs: CanvasModel): CanvasModel | null {
  const nodes = joinItems(base.nodes, mine.nodes, theirs.nodes, PLACES)
  const edges = joinItems(base.edges, mine.edges, theirs.edges, [])
  if (!nodes || !edges) return null
  const kept = keepEnds(nodes, edges, { base, mine, theirs })
  // The two lists are joined above; here they would only look like one changed value.
  const rest = joinFields(withoutLists(base), withoutLists(mine), withoutLists(theirs), [])
  if (!rest) return null
  return {
    ...rest,
    nodes: inOrder(kept.nodes, base.nodes, mine.nodes, theirs.nodes),
    edges: inOrder(kept.edges, base.edges, mine.edges, theirs.edges),
  }
}

const withoutLists = ({ nodes: _nodes, edges: _edges, ...rest }: CanvasModel): Fields => rest

const mapOf = <T extends CanvasNode | CanvasEdge>(items: readonly T[]): Map<string, T> =>
  new Map(items.map((item) => [item.id, item]))

/** The items of the result by id, in no order yet; null when one was changed in two ways. */
function joinItems<T extends CanvasNode | CanvasEdge>(
  base: readonly T[],
  mine: readonly T[],
  theirs: readonly T[],
  places: readonly (readonly string[])[],
): Map<string, T> | null {
  const [was, left, right] = [mapOf(base), mapOf(mine), mapOf(theirs)]
  const joined = new Map<string, T>()
  for (const id of new Set([...right.keys(), ...left.keys()])) {
    const [old, own, other] = [was.get(id), left.get(id), right.get(id)]
    let item: T | undefined
    if (own && other) {
      const fields = joinFields(old ?? {}, own, other, places)
      if (!fields) return null
      // A copy, or it would be written the way my file has it, and not as theirs.
      item = { ...fields } as T
    } else {
      // Only one side has it: new there, or gone on the other. Gone only counts if nobody worked on it.
      const only = (own ?? other)!
      item = old && sameValue(old, only) ? undefined : only
    }
    if (item) joined.set(id, item)
  }
  return joined
}

/** The keys of a place. Each group is taken from one side: half of one move and half of another is nowhere. */
const PLACES: readonly (readonly string[])[] = [
  ['x', 'y'],
  ['width', 'height'],
]

/** Key by key. Both changed the same key: mine for a place, else null. A side that is the result is given as it is. */
function joinFields(base: Fields, mine: Fields, theirs: Fields, places: readonly (readonly string[])[]): Fields | null {
  if (sameValue(base, theirs) || sameValue(mine, theirs)) return mine
  if (sameValue(base, mine)) return theirs
  const get = (from: Fields, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined)
  const isMine = (key: string): boolean => !sameValue(get(base, key), get(mine, key))
  const result = new Map(Object.entries(theirs))
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const place = places.find((group) => group.includes(key))
    if (!(place ? place.some(isMine) : isMine(key))) continue
    const [own, other] = [get(mine, key), get(theirs, key)]
    if (!place && !sameValue(own, other) && !sameValue(get(base, key), other)) return null
    if (own === undefined) result.delete(key)
    else result.set(key, own)
  }
  return Object.fromEntries(result)
}

/**
 * An arrow whose card one side took out. If the other side drew or changed that
 * arrow, the card comes back: its text would be lost with it otherwise. An
 * arrow nobody touched is still here only if the program that took the card out
 * left it, or if it led to nothing already. It is not ours to clear away: what
 * is written on it is in the files of both.
 */
function keepEnds(
  nodes: Map<string, CanvasNode>,
  edges: Map<string, CanvasEdge>,
  sides: { base: CanvasModel; mine: CanvasModel; theirs: CanvasModel },
): { nodes: Map<string, CanvasNode>; edges: Map<string, CanvasEdge> } {
  const [mine, theirs, was] = [mapOf(sides.mine.nodes), mapOf(sides.theirs.nodes), mapOf(sides.base.edges)]
  for (const [id, edge] of edges) {
    const gone = [edge.fromNode, edge.toNode].filter((end) => !nodes.has(end) && (mine.has(end) || theirs.has(end)))
    const old = was.get(id)
    if (gone.length === 0 || (old && sameValue(old, edge))) continue
    for (const end of gone) nodes.set(end, (theirs.get(end) ?? mine.get(end))!)
  }
  return { nodes, edges }
}

/**
 * Theirs, then my new ones. But the order is what lies in front: if I changed it
 * and they did not, mine leads. An item of the other side goes behind the one it
 * followed there, so a new group does not end up in front of its cards; what was
 * put in at the end stays at the end.
 */
function inOrder<T extends CanvasNode | CanvasEdge>(
  items: ReadonlyMap<string, T>,
  base: readonly T[],
  mine: readonly T[],
  theirs: readonly T[],
): T[] {
  const lead = sameOrder(base, theirs) && !sameOrder(base, mine) ? mine : theirs
  const other = lead === mine ? theirs : mine
  const order = lead.map((item) => item.id).filter((id) => items.has(id))
  const known = new Set(order)
  const START = ''
  /** What comes behind each id. No card has the id `''`. */
  const behind = new Map<string, string[]>()
  let anchor = START
  let run: string[] = []
  for (const { id } of other) {
    if (!items.has(id)) continue
    if (known.has(id)) {
      if (run.length > 0) behind.set(anchor, run)
      ;[anchor, run] = [id, []]
    } else run.push(id)
  }
  const ids = [...(behind.get(START) ?? []), ...order.flatMap((id) => [id, ...(behind.get(id) ?? [])]), ...run]
  return ids.map((id) => items.get(id)!)
}

/** Whether what is in both lists comes in the same order in them. */
function sameOrder(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  const places = new Map(a.map((item, index) => [item.id, index]))
  let last = -1
  for (const { id } of b) {
    const place = places.get(id)
    if (place === undefined) continue
    if (place < last) return false
    last = place
  }
  return true
}
