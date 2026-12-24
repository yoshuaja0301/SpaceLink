/** SpaceLink — the arrows of a canvas: one drawing behind the cards, and their labels. */
import type { JSX } from 'react'
import { memo } from 'react'

import { boundsOf, boxOf, edgeShape, touches } from '../../core/canvas/geometry'
import type { Box, EdgeShape } from '../../core/canvas/geometry'
import { colorOf, textIn } from '../../core/canvas/types'
import type { CanvasEdge, CanvasNode } from '../../core/canvas/types'
import { colorProps } from './CanvasCard'
import { CardEditor } from './CardEditor'

/** How far a curve may reach out of the two cards it joins. */
const BEND = 200

export function edgesNear(
  edges: readonly CanvasEdge[],
  nodes: ReadonlyMap<string, CanvasNode>,
  area: Box,
): readonly CanvasEdge[] {
  const wide = { x: area.x - BEND, y: area.y - BEND, width: area.width + 2 * BEND, height: area.height + 2 * BEND }
  return edges.filter((edge) => {
    const [from, to] = [nodes.get(edge.fromNode), nodes.get(edge.toNode)]
    return from && to && touches(boundsOf([boxOf(from), boxOf(to)])!, wide)
  })
}

export const Arrow = ({ shape }: { shape: EdgeShape }): JSX.Element => (
  <>
    <path className="canvas-edge-line" d={shape.path} />
    {[shape.heads.from, shape.heads.to].map((head, index) => head && <polygon key={index} className="canvas-edge-head" points={head.map(({ x, y }) => `${x},${y}`).join(' ')} />)}
  </>
)

interface EdgeProps {
  edge: CanvasEdge
  /** Its two cards, so that it is drawn again when they move and not otherwise. */
  from: CanvasNode
  to: CanvasNode
  chosen: boolean
}

const shapeOf = ({ edge, from, to }: Pick<EdgeProps, 'edge' | 'from' | 'to'>): EdgeShape =>
  edgeShape(edge, new Map([[from.id, from], [to.id, to]]))!

const Edge = memo(function Edge({ chosen, ...props }: EdgeProps): JSX.Element {
  const shape = shapeOf(props)
  const color = colorProps(colorOf(props.edge))
  return (
    <g className={`canvas-edge${color.className}${chosen ? ' is-chosen' : ''}`} style={color.style} data-edge={props.edge.id}>
      {/* A line is hard to hit, so a wide one that nobody sees lies over it. */}
      <path className="canvas-edge-reach" d={shape.path} />
      <Arrow shape={shape} />
    </g>
  )
})

interface LabelProps extends EdgeProps {
  editing: boolean
  cards: number
  onText(id: string, text: string, was: string): void
  onEnd(): void
}

const Label = memo(function Label({ editing, cards, onText, onEnd, chosen, ...props }: LabelProps): JSX.Element {
  const { middle } = shapeOf(props)
  const label = textIn(props.edge, 'label')
  const color = colorProps(colorOf(props.edge))
  return (
    <div
      className={`canvas-edge-label${color.className}${chosen ? ' is-chosen' : ''}`}
      style={{ transform: `translate(${middle.x}px, ${middle.y}px) translate(-50%, -50%)`, ...color.style }}
      data-edge={props.edge.id}
    >
      {editing ? (
        <CardEditor line value={label} cards={cards} label="Label of the arrow" onWrite={(text, was) => onText(props.edge.id, text, was)} onEnd={onEnd} />
      ) : (
        label
      )}
    </div>
  )
})

export interface CanvasEdgesProps {
  edges: readonly CanvasEdge[]
  nodes: ReadonlyMap<string, CanvasNode>
  chosen: string | null
  editing: string | null
  far: boolean
  cards: number
  onText(id: string, text: string, was: string): void
  onEnd(): void
}

export function CanvasEdges({ edges, nodes, chosen, editing, far, cards, onText, onEnd }: CanvasEdgesProps): JSX.Element {
  const ends = (edge: CanvasEdge): EdgeProps => ({
    edge,
    from: nodes.get(edge.fromNode)!,
    to: nodes.get(edge.toNode)!,
    chosen: edge.id === chosen,
  })
  return (
    <>
      <svg className="canvas-edges" width="1" height="1" aria-hidden="true" focusable="false">
        {edges.map((edge) => (
          <Edge key={edge.id} {...ends(edge)} />
        ))}
      </svg>
      {edges.map(
        (edge) =>
          (edge.id === editing || (!far && textIn(edge, 'label') !== '')) && (
            <Label key={edge.id} {...ends(edge)} editing={edge.id === editing} cards={cards} onText={onText} onEnd={onEnd} />
          ),
      )}
    </>
  )
}
