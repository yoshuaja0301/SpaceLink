/**
 * SpaceLink — where diagrams are drawn: beside the page, so that a text that
 * keeps Mermaid busy without end can be stopped by ending this.
 */
import { drawDiagram } from './draw'
import type { Order, Outcome } from './draw'

/** `null` says that the drawing begins now. */
export type Answer = Outcome | null

const scope = self as unknown as { onmessage: ((event: { data: Order }) => void) | null; postMessage(answer: Answer): void }

scope.onmessage = async ({ data }) => scope.postMessage(await drawDiagram(data, () => scope.postMessage(null)))
