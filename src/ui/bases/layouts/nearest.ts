/** SpaceLink — which card an arrow key goes to, by where the cards stand on the screen. */

export interface Box {
  left: number
  top: number
  width: number
}

export type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'
export const isArrow = (key: string): key is Arrow => /^Arrow(?:Left|Right|Up|Down)$/.test(key)

/**
 * Left and right go through the cards in their order, over the end of a line
 * as well. Up and down go to the next line, to the card most nearly above or
 * below. -1 when there is none.
 */
export function nearest(boxes: readonly Box[], at: number, key: Arrow): number {
  const here = boxes[at]
  if (!here) return -1
  if (key === 'ArrowLeft') return at - 1
  if (key === 'ArrowRight') return at + 1 < boxes.length ? at + 1 : -1
  const way = key === 'ArrowDown' ? 1 : -1
  const middle = (box: Box): number => box.left + box.width / 2
  let best = -1
  boxes.forEach((box, nth) => {
    const away = (box.top - here.top) * way
    if (away <= 1) return
    const now = boxes[best]
    const least = now ? (now.top - here.top) * way : Infinity
    if (away < least - 1) best = nth
    else if (away <= least + 1 && now && Math.abs(middle(box) - middle(here)) < Math.abs(middle(now) - middle(here))) best = nth
  })
  return best
}
