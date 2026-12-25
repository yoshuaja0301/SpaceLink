/**
 * SpaceLink — Mermaid, asked for one picture. Runs in `worker.ts`, and nowhere
 * on the page: what it gives back is text, and `cleanDiagram` makes the picture
 * of it. Each kind of diagram is fetched when the first one of it is met.
 */
import { createMermaid } from '@mermaid-js/mermaid-base'

import { peopleColours, themeVariables } from './colours'
import type { Look } from './look'

/** More than a person draws. A note from somebody else may hold anything. */
export const MOST_LETTERS = 50_000
export const MOST_LINES = 500

type Plugin = Parameters<ReturnType<typeof createMermaid>['registerPlugins']>[0][number]

/** By the names Mermaid has for them. What is not here is not drawn. */
const KINDS: Record<string, { name: string; load: () => Promise<{ default: unknown }> }> = {
  'flowchart-v2': { name: 'Flowchart', load: () => import('@mermaid-js/diagram-flowchart') },
  sequence: { name: 'Sequence diagram', load: () => import('@mermaid-js/diagram-sequence') },
  classDiagram: { name: 'Class diagram', load: () => import('@mermaid-js/diagram-class') },
  stateDiagram: { name: 'State diagram', load: () => import('@mermaid-js/diagram-state') },
  er: { name: 'Entity relationship diagram', load: () => import('@mermaid-js/diagram-er') },
  gantt: { name: 'Gantt chart', load: () => import('@mermaid-js/diagram-gantt') },
  pie: { name: 'Pie chart', load: () => import('@mermaid-js/diagram-pie') },
  mindmap: { name: 'Mind map', load: () => import('@mermaid-js/diagram-mindmap') },
  timeline: { name: 'Timeline', load: () => import('@mermaid-js/diagram-timeline') },
  gitGraph: { name: 'Git graph', load: () => import('@mermaid-js/diagram-gitgraph') },
  journey: { name: 'User journey', load: () => import('@mermaid-js/diagram-journey') },
  quadrantChart: { name: 'Quadrant chart', load: () => import('@mermaid-js/diagram-quadrant') },
  xychart: { name: 'Chart', load: () => import('@mermaid-js/diagram-xychart') },
  kanban: { name: 'Board', load: () => import('@mermaid-js/diagram-kanban') },
}

export interface Order {
  text: string
  look: Look
  /** Measured with a table and drawn in a font every computer has one like: for a website. */
  isForAll?: boolean
}

/** `svg` is as Mermaid wrote it: nothing for a page. */
export type Outcome =
  | { svg: string; kind: string }
  /** `gone`: a part of the app could not be fetched, which another time may help with. */
  | { problem: 'mistake' | 'kind' | 'limit' | 'gone'; words: string; line?: number }

const mermaid = createMermaid()
const loaded = new Set<string>()

/** `onStart` is told when all is fetched and the drawing itself begins: from there on the clock runs. */
export async function drawDiagram({ text, look, isForAll = false }: Order, onStart?: () => void): Promise<Outcome> {
  if (text.length > MOST_LETTERS) return tooLarge()
  const font = isForAll ? 'Arial, Helvetica, sans-serif' : 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
  mermaid.initialize({
    securityLevel: 'stricter',
    theme: 'base',
    themeVariables: themeVariables(look, font),
    journey: { actorColours: peopleColours(look) },
    output: { cssVariables: false },
    deterministic: isForAll,
    limits: { maxSourceLength: MOST_LETTERS, maxEdges: MOST_LINES },
  })
  try {
    const kind = Object.hasOwn(KINDS, mermaid.detectType(text)) ? mermaid.detectType(text) : ''
    if (kind === '') return UNKNOWN
    if (!loaded.has(kind)) {
      try {
        await mermaid.registerPlugins([(await KINDS[kind]!.load()).default as Plugin])
      } catch {
        return { problem: 'gone', words: 'The part that draws this diagram could not be loaded.' }
      }
      loaded.add(kind)
    }
    onStart?.()
    const { svg } = await mermaid.render('d', text)
    return { svg, kind: KINDS[kind]!.name }
  } catch (error) {
    return outcomeOf(error)
  }
}

const UNKNOWN: Outcome = { problem: 'kind', words: 'This kind of diagram cannot be drawn here.' }
const tooLarge = (): Outcome => ({ problem: 'limit', words: 'This diagram is too large to be drawn here.' })

function outcomeOf(error: unknown): Outcome {
  const { code, line, shortMessage, message } = error as { code?: string; line?: number; shortMessage?: string; message?: string }
  if (code === 'UNSUPPORTED_DIAGRAM') return UNKNOWN
  if (code === 'LIMIT') return tooLarge()
  // Its first sentence, without the text it is about: that stands right below.
  const words = (shortMessage ?? message ?? String(error)).split('\n', 1)[0]!.replace(/^Error at line \d+(?:, column \d+)?:\s*/, '').slice(0, 300)
  return { problem: 'mistake', words, ...(typeof line === 'number' && { line }) }
}
