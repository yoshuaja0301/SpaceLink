/**
 * SpaceLink — "it has arrived". Formulas, the colours of code and diagrams are
 * fetched or drawn after the text around them. Until then a page shows their
 * source; when one is there, whoever shows a page draws it again.
 */

const listeners = new Set<() => void>()
let arrived = 0

/** Calls `listener` whenever something a page may be waiting for has arrived. Gives back what ends it. */
export function onPartReady(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** How often that was. Another number than at the last drawing means: draw again. */
export const partsReady = (): number => arrived

export function partReady(): void {
  arrived += 1
  // Copied first: a listener may end itself meanwhile.
  for (const listener of [...listeners]) listener()
}
