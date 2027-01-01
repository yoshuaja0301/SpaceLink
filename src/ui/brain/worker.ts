/** SpaceLink — makes the network beside the page, so that nothing on the screen stops meanwhile. */
import { brainOf } from '../../core/brain/places'
import type { Brain, BrainInput } from '../../core/brain/places'

export type Asked = BrainInput
export interface Told {
  brain: Brain
}

/** The memory behind all lists of numbers in it, each once: it is handed over and not copied. */
export function buffersOf(value: unknown, found = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) found.add(value.buffer)
  } else if (Array.isArray(value)) {
    // Names and numbers have nothing to hand over, and there are thousands of them.
    for (const one of value) if (typeof one === 'object') buffersOf(one, found)
  } else if (value !== null && typeof value === 'object') {
    for (const one of Object.values(value)) buffersOf(one, found)
  }
  return [...found]
}

/** Makes what is asked for, and tells it. */
export function answer(tell: (told: Told, hand: ArrayBuffer[]) => void): (asked: Asked) => void {
  return (asked) => {
    const brain = brainOf(asked)
    // What came with the question stays with whoever asked, and so does what the network has of it.
    tell({ brain }, buffersOf(brain).filter((one) => one !== asked.links.buffer))
  }
}

const scope = globalThis as unknown as { document?: unknown; onmessage: ((event: MessageEvent<Asked>) => void) | null; postMessage(message: Told, hand: ArrayBuffer[]): void }
if (scope.document === undefined) {
  const hear = answer((told, hand) => scope.postMessage(told, hand))
  scope.onmessage = ({ data }) => hear(data)
}
