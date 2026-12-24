/** SpaceLink — whether a note is about to be printed: then all in it is drawn, also what is far from the screen. */

let printing = false
const listeners = new Set<() => void>()

export const isPrinting = (): boolean => printing

export function setPrinting(now: boolean): void {
  printing = now
  for (const listener of [...listeners]) listener()
}

export function onPrinting(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
