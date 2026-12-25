/**
 * SpaceLink — the links in the cards of a canvas follow what they lead to, when
 * it gets another name or another folder. The rule is that for notes: `follow`.
 */
import type { NotePath } from '../../types'
import { follow } from '../graph/follow'
import { endsOf, followAll } from '../graph/moves'
import type { Known, Move } from '../graph/moves'
import { updateNodes } from './ops'
import { kindOf, textIn } from './types'
import type { CanvasModel } from './types'

export { knownBefore } from '../graph/moves'
export type { Known, Move } from '../graph/moves'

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

/**
 * `relinkCards` for a round of many canvases: what they share is made once.
 * `haveFollowed`: the links in this canvas are those of its new place already.
 */
export function relinker(
  moves: readonly Move[],
  before: Known,
  after: Known,
): (model: CanvasModel, canvas: NotePath, haveFollowed?: boolean) => CanvasModel {
  const ends = endsOf(moves)
  const cameFrom = new Map([...ends].map(([from, to]) => [to, from]))
  const how = followAll(ends, before, after)

  return (model, canvas, haveFollowed = false) => {
    if (ends.size === 0) return model
    const old = haveFollowed ? canvas : (cameFrom.get(canvas) ?? canvas)
    const texts = new Map<string, string>()
    for (const node of model.nodes) {
      if (kindOf(node) !== 'text') continue
      const text = textIn(node, 'text')
      const next = follow(text, old, canvas, how).text
      if (next !== text) texts.set(node.id, next)
    }
    return texts.size === 0 ? model : updateNodes(model, [...texts.keys()], ({ id }) => ({ text: texts.get(id)! }))
  }
}
