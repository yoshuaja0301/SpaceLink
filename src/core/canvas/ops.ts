/**
 * SpaceLink — changes to a canvas.
 *
 * Each takes a model and gives a new one, which shares every card and arrow
 * that stayed the same. A change that changes nothing gives back the model it
 * got, so a caller can tell and makes no step to undo.
 */
import { boundsOf, boxOf, isInside, middleOf, nodesById } from './geometry'
import type { Box } from './geometry'
import { kindOf, MOST_EDGES, MOST_NODES, newCanvasId } from './types'
import type { CanvasEdge, CanvasModel, CanvasNode } from './types'

/** Ids of cards. Not any `Iterable`: a single id would pass for one, letter by letter. */
export type Ids = readonly string[] | ReadonlySet<string>

const setOf = (ids: Ids): ReadonlySet<string> => (ids instanceof Set ? ids : new Set(ids as readonly string[]))

/** Whether there is room for this many more; a canvas past the limits could not be opened again. */
export function hasRoom(model: CanvasModel, nodes = 1, edges = 0): boolean {
  return model.nodes.length + nodes <= MOST_NODES && model.edges.length + edges <= MOST_EDGES
}

const PLACE: readonly string[] = ['x', 'y', 'width', 'height']

/** `item` with the changes in it; the same one when they change nothing. `undefined` takes a key away. */
function changed<T extends CanvasNode | CanvasEdge>(
  item: T,
  change: Readonly<Record<string, unknown>>,
  places: readonly string[],
): T {
  const entries = Object.entries(change).filter(([key, value]) => {
    // An arrow finds its card by the id, and undo and merging find both.
    if (key === 'id') return false
    // A place that is no number would make the whole file unreadable.
    if (places.includes(key) && !Number.isFinite(value)) return false
    return value === undefined ? Object.hasOwn(item, key) : item[key] !== value
  })
  if (entries.length === 0) return item
  const rounded = entries.map(([key, value]) => [key, places.includes(key) ? whole(value) : value])
  const next = { ...item, ...Object.fromEntries(rounded) } as T
  for (const [key, value] of entries) if (value === undefined) delete (next as Record<string, unknown>)[key]
  return next
}

/** The format knows whole pixels only. `+ 0` makes a zero of a minus zero. */
const whole = (value: unknown): unknown => (typeof value === 'number' ? Math.round(value) + 0 : value)

/** The model with other nodes, or itself if every one is the one it was. */
function withNodes(model: CanvasModel, nodes: CanvasNode[]): CanvasModel {
  const same = nodes.length === model.nodes.length && nodes.every((node, index) => node === model.nodes[index])
  return same ? model : { ...model, nodes }
}

/** A new card in front of the others; a new group in front of the groups, but behind the cards. */
export function addNode(model: CanvasModel, node: CanvasNode): CanvasModel {
  if (!hasRoom(model) || nodesById(model.nodes).has(node.id)) return model
  if (!PLACE.every((key) => Number.isFinite(node[key]))) return model
  const added = roundedNode(node)
  if (kindOf(node) !== 'group') return { ...model, nodes: [...model.nodes, added] }
  const card = model.nodes.findIndex((other) => kindOf(other) !== 'group')
  return { ...model, nodes: model.nodes.toSpliced(card === -1 ? model.nodes.length : card, 0, added) }
}

function roundedNode(node: CanvasNode): CanvasNode {
  const [x, y, width, height] = [node.x, node.y, node.width, node.height].map((value) => Math.round(value) + 0)
  return { ...node, x: x!, y: y!, width: width!, height: height! }
}

export type NodeChange = Partial<Omit<CanvasNode, 'id'>> & Record<string, unknown>

/** Changes keys of cards. A key set to `undefined` is taken out of the file. */
export function updateNodes(
  model: CanvasModel,
  ids: Ids,
  change: NodeChange | ((node: CanvasNode) => NodeChange),
): CanvasModel {
  const chosen = setOf(ids)
  return withNodes(
    model,
    model.nodes.map((node) =>
      chosen.has(node.id) ? changed(node, typeof change === 'function' ? change(node) : change, PLACE) : node,
    ),
  )
}

/**
 * The ids, and those of everything in the groups among them. A card is in a
 * group when its middle is; the file says nothing else about it. A group is in
 * another only if it is the smaller one too, or a group would carry off the one
 * around it whenever their middles are near.
 */
export function withMembers(model: CanvasModel, ids: Ids): ReadonlySet<string> {
  const chosen = setOf(ids)
  const groups = model.nodes.filter((node) => chosen.has(node.id) && kindOf(node) === 'group')
  if (groups.length === 0) return chosen
  const { inside } = gather(
    groups,
    model.nodes.filter((node) => !chosen.has(node.id)),
  )
  return new Set([...chosen, ...inside.map((node) => node.id)])
}

/**
 * Those of `nodes` that are in one of the groups, or in a group in there. What
 * is found is not looked at again, so many groups in each other stay quick.
 */
function gather(
  groups: readonly CanvasNode[],
  nodes: readonly CanvasNode[],
): { inside: CanvasNode[]; rest: readonly CanvasNode[] } {
  const open = [...groups]
  const inside: CanvasNode[] = []
  let rest = nodes
  for (let group = open.pop(); group && rest.length > 0; group = open.pop()) {
    const around = boxOf(group)
    const left: CanvasNode[] = []
    for (const node of rest) {
      if (!belongsTo(node, around)) left.push(node)
      else {
        inside.push(node)
        if (kindOf(node) === 'group') open.push(node)
      }
    }
    rest = left
  }
  return { inside, rest }
}

const areaOf = (box: Box): number => box.width * box.height

function belongsTo(node: CanvasNode, group: Box): boolean {
  const box = boxOf(node)
  return isInside(middleOf(box), group) && (kindOf(node) !== 'group' || areaOf(box) < areaOf(group))
}

/** Moves cards, and with a group what is in it. For a drag: always from the model at its start. */
export function moveNodes(model: CanvasModel, ids: Ids, dx: number, dy: number): CanvasModel {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return model
  return updateNodes(model, withMembers(model, ids), (node) => {
    const { x, y } = boxOf(node)
    return { x: x + dx, y: y + dy }
  })
}

export function resizeNode(model: CanvasModel, id: string, box: Box): CanvasModel {
  const { x, y, width, height } = box
  return updateNodes(model, [id], { x, y, width, height })
}

/** Takes cards out, with the arrows from and to them. The cards in a group stay. */
export function removeNodes(model: CanvasModel, ids: Ids): CanvasModel {
  const gone = setOf(ids)
  const nodes = model.nodes.filter((node) => !gone.has(node.id))
  if (nodes.length === model.nodes.length) return model
  // Only for cards that were there: an arrow to nothing is somebody else's and stays.
  const was = nodesById(model.nodes)
  const lost = (id: string): boolean => gone.has(id) && was.has(id)
  return { ...model, nodes, edges: model.edges.filter((edge) => !lost(edge.fromNode) && !lost(edge.toNode)) }
}

/** Cards with what is in their groups and the arrows between them: what is copied, also to another canvas. */
export function partOf(model: CanvasModel, ids: Ids): CanvasModel {
  const chosen = withMembers(model, ids)
  return {
    nodes: model.nodes.filter((node) => chosen.has(node.id)),
    edges: model.edges.filter((edge) => chosen.has(edge.fromNode) && chosen.has(edge.toNode)),
  }
}

/** Puts in a part with new ids, moved by so much. `ids` are those of the new cards. */
export function addPart(model: CanvasModel, part: CanvasModel, dx = 0, dy = 0): { model: CanvasModel; ids: string[] } {
  if (part.nodes.length === 0 || !hasRoom(model, part.nodes.length, part.edges.length)) return { model, ids: [] }
  const fresh = new Map(part.nodes.map((node) => [node.id, newCanvasId()]))
  const nodes = part.nodes.map((node) => {
    const { x, y } = boxOf(node)
    return roundedNode({ ...node, id: fresh.get(node.id)!, x: x + dx, y: y + dy })
  })
  const edges = part.edges.flatMap((edge) => {
    const [fromNode, toNode] = [fresh.get(edge.fromNode), fresh.get(edge.toNode)]
    return fromNode && toNode ? [{ ...edge, id: newCanvasId(), fromNode, toNode }] : []
  })
  return {
    model: { ...model, nodes: [...model.nodes, ...nodes], edges: [...model.edges, ...edges] },
    ids: nodes.map((node) => node.id),
  }
}

export const duplicateNodes = (model: CanvasModel, ids: Ids, dx = 20, dy = 20): { model: CanvasModel; ids: string[] } =>
  addPart(model, partOf(model, ids), dx, dy)

function sorted(model: CanvasModel, ids: Ids, front: boolean): CanvasModel {
  const chosen = setOf(ids)
  const moved = model.nodes.filter((node) => chosen.has(node.id))
  const rest = model.nodes.filter((node) => !chosen.has(node.id))
  return withNodes(model, front ? [...rest, ...moved] : [...moved, ...rest])
}

/** To the front, in the order they had among themselves. */
export const raise = (model: CanvasModel, ids: Ids): CanvasModel => sorted(model, ids, true)

/** To the back. */
export const lower = (model: CanvasModel, ids: Ids): CanvasModel => sorted(model, ids, false)

/** Space between a group and its cards; above there is room for the name. */
const AROUND = 20
const ABOVE = 40

/** A group around cards, just behind the first of them. */
export function groupNodes(model: CanvasModel, ids: Ids, id = newCanvasId()): CanvasModel {
  const chosen = setOf(ids)
  const bounds = boundsOf(model.nodes.filter((node) => chosen.has(node.id)))
  if (!bounds || !hasRoom(model) || nodesById(model.nodes).has(id)) return model
  const group = roundedNode({
    id,
    type: 'group',
    x: bounds.x - AROUND,
    y: bounds.y - ABOVE,
    width: bounds.width + 2 * AROUND,
    height: bounds.height + AROUND + ABOVE,
  })
  const at = model.nodes.findIndex((node) => chosen.has(node.id))
  return { ...model, nodes: model.nodes.toSpliced(at, 0, group) }
}

/** Takes the groups among the ids away, and leaves what is in them. */
export function ungroup(model: CanvasModel, ids: Ids): CanvasModel {
  const chosen = setOf(ids)
  const groups = model.nodes.filter((node) => chosen.has(node.id) && kindOf(node) === 'group')
  return removeNodes(
    model,
    groups.map((node) => node.id),
  )
}

/** An arrow between two cards that are there. */
export function addEdge(model: CanvasModel, edge: CanvasEdge): CanvasModel {
  const nodes = nodesById(model.nodes)
  if (!hasRoom(model, 0, 1) || !nodes.has(edge.fromNode) || !nodes.has(edge.toNode)) return model
  if (edge.fromNode === edge.toNode || model.edges.some((other) => other.id === edge.id)) return model
  return { ...model, edges: [...model.edges, edge] }
}

export type EdgeChange = Partial<Omit<CanvasEdge, 'id'>> & Record<string, unknown>

export function updateEdge(model: CanvasModel, id: string, change: EdgeChange): CanvasModel {
  const at = model.edges.findIndex((edge) => edge.id === id)
  const edge = model.edges[at]
  if (!edge) return model
  const next = changed(edge, change, [])
  return next === edge ? model : { ...model, edges: model.edges.with(at, next) }
}

export function removeEdge(model: CanvasModel, id: string): CanvasModel {
  const edges = model.edges.filter((edge) => edge.id !== id)
  return edges.length === model.edges.length ? model : { ...model, edges }
}

interface One {
  box: Box
  /** The ids of all that goes with it. */
  members: readonly string[]
}

/** The chosen cards that are not in a chosen group: a group and its cards are placed as one. */
function onesToPlace(model: CanvasModel, ids: Ids): One[] {
  const chosen = setOf(ids)
  const size = (node: CanvasNode): number => areaOf(boxOf(node))
  // The largest first: a group can only be in a larger one.
  const groups = model.nodes
    .filter((node) => chosen.has(node.id) && kindOf(node) === 'group')
    .sort((a, b) => size(b) - size(a))
  const taken = new Set<string>()
  const ones: One[] = []
  let rest: readonly CanvasNode[] = model.nodes
  for (const group of groups) {
    if (taken.has(group.id)) continue
    const found = gather(
      [group],
      rest.filter((node) => node !== group),
    )
    rest = found.rest
    const members = [group.id, ...found.inside.map((node) => node.id)]
    for (const id of members) taken.add(id)
    ones.push({ box: boxOf(group), members })
  }
  for (const node of rest)
    if (chosen.has(node.id) && !taken.has(node.id)) ones.push({ box: boxOf(node), members: [node.id] })
  return ones
}

/** Moves each of them by a step of its own. */
function placed(
  model: CanvasModel,
  steps: readonly { members: readonly string[]; dx: number; dy: number }[],
): CanvasModel {
  const stepOf = new Map<string, { dx: number; dy: number }>()
  for (const { members, dx, dy } of steps) for (const id of members) stepOf.set(id, { dx, dy })
  return withNodes(
    model,
    model.nodes.map((node) => {
      const step = stepOf.get(node.id)
      if (!step || (step.dx === 0 && step.dy === 0)) return node
      const { x, y } = boxOf(node)
      return changed(node, { x: x + step.dx, y: y + step.dy }, PLACE)
    }),
  )
}

export type Alignment = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom'

/** Lines cards up with the box around all of them. */
export function align(model: CanvasModel, ids: Ids, to: Alignment): CanvasModel {
  const ones = onesToPlace(model, ids)
  const bounds = boundsOf(ones.map(({ box }) => box))
  if (!bounds || ones.length < 2) return model
  const share = to === 'left' || to === 'top' ? 0 : to === 'right' || to === 'bottom' ? 1 : 0.5
  const across = to === 'left' || to === 'centre' || to === 'right'
  return placed(
    model,
    ones.map(({ box, members }) => ({
      members,
      dx: across ? Math.round(bounds.x + share * (bounds.width - box.width) - box.x) : 0,
      dy: across ? 0 : Math.round(bounds.y + share * (bounds.height - box.height) - box.y),
    })),
  )
}

/** The same space between cards, one after the other. The first and the last stay. */
export function distribute(model: CanvasModel, ids: Ids, how: 'across' | 'down'): CanvasModel {
  const ones = onesToPlace(model, ids)
  if (ones.length < 3) return model
  const start = (box: Box): number => (how === 'across' ? box.x : box.y)
  const size = (box: Box): number => (how === 'across' ? box.width : box.height)
  ones.sort((a, b) => start(a.box) - start(b.box))
  const [first, last] = [ones[0]!.box, ones.at(-1)!.box]
  const filled = ones.reduce((sum, { box }) => sum + size(box), 0)
  const space = (start(last) + size(last) - start(first) - filled) / (ones.length - 1)
  let at = start(first)
  const steps = ones.map(({ box, members }) => {
    const by = Math.round(at - start(box))
    at += size(box) + space
    return { members, dx: how === 'across' ? by : 0, dy: how === 'across' ? 0 : by }
  })
  return placed(model, steps)
}

/** Lets cards follow a file that got another path, and groups the picture behind them. */
export function replaceFile(model: CanvasModel, from: string, to: string): CanvasModel {
  return withNodes(
    model,
    model.nodes.map((node) => {
      const key = kindOf(node) === 'file' ? 'file' : kindOf(node) === 'group' ? 'background' : null
      return key && node[key] === from ? changed(node, { [key]: to }, PLACE) : node
    }),
  )
}

// Undo.

/** The models before and after the one that shows, the nearest last. */
export interface Steps {
  readonly past: readonly CanvasModel[]
  readonly future: readonly CanvasModel[]
  /** What the last step was, if more of the same belongs to it. */
  readonly tag?: string
}

const MOST_STEPS = 100

export const NO_STEPS: Steps = { past: [], future: [] }

/**
 * Notes a change from `before` to `after`. Changes with the same `tag` one after
 * the other are one step: a text is not undone letter by letter.
 */
export function recorded(steps: Steps, before: CanvasModel, after: CanvasModel, tag?: string): Steps {
  if (before === after) return steps
  if (tag !== undefined && tag === steps.tag && steps.past.length > 0) return { past: steps.past, future: [], tag }
  return { past: [...steps.past, before].slice(-MOST_STEPS), future: [], tag }
}

/** The model before the last step; null when there is none. */
export function undo(steps: Steps, now: CanvasModel): { model: CanvasModel; steps: Steps } | null {
  const model = steps.past.at(-1)
  return model ? { model, steps: { past: steps.past.slice(0, -1), future: [...steps.future, now] } } : null
}

export function redo(steps: Steps, now: CanvasModel): { model: CanvasModel; steps: Steps } | null {
  const model = steps.future.at(-1)
  return model ? { model, steps: { past: [...steps.past, now], future: steps.future.slice(0, -1) } } : null
}
