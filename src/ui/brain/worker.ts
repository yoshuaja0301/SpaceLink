/** SpaceLink — makes the brain beside the page, so that nothing on the screen stops meanwhile. */
import { brainOf } from '../../core/brain/places'
import type { Brain, BrainInput } from '../../core/brain/places'
import { brainShape } from '../../core/brain/shape'
import type { Shape } from '../../core/brain/shape'

/** Null: only the shape is asked for. */
export type Asked = BrainInput | null
export type Told = { shape: Shape } | { brain: Brain }

/** The memory behind all lists of numbers in it, each once: it is handed over and not copied. */
export function buffersOf(value: unknown, found = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) found.add(value.buffer)
  } else if (Array.isArray(value)) {
    // Lists of names, regions and numbers have nothing to hand over, except the lists of the triangles.
    for (const one of value) if (ArrayBuffer.isView(one)) buffersOf(one, found)
  } else if (value !== null && typeof value === 'object') {
    for (const one of Object.values(value)) buffersOf(one, found)
  }
  return [...found]
}

/** Hears what is asked for. The shape is made once and stays here: each brain is made with it. */
export function answer(tell: (told: Told, hand: ArrayBuffer[]) => void): (asked: Asked) => void {
  let shape: Shape | null = null
  return (asked) => {
    shape ??= brainShape(5)
    if (asked === null) return tell({ shape }, [])
    const brain = brainOf(shape, asked)
    tell({ brain }, buffersOf(brain))
  }
}

const scope = globalThis as unknown as { document?: unknown; onmessage: ((event: MessageEvent<Asked>) => void) | null; postMessage(message: Told, hand: ArrayBuffer[]): void }
if (scope.document === undefined) {
  const hear = answer((told, hand) => scope.postMessage(told, hand))
  scope.onmessage = ({ data }) => hear(data)
}
